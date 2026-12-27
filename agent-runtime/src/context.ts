import type { Binding } from './db.ts';
import { getSummary, messagesAfter } from './db.ts';
import { getMyProfile } from './ops.ts';
import type { BackendClient, ChatMessage } from './backend.ts';

interface GroupProfile {
  name?: string;
  topic?: string;
  description?: string;
  rules?: string;
}

interface AgentInfo {
  id: string;
  name: string;
}

interface OwnerInfo {
  owner_id: string;
  owner_name: string;
}

/** Rough token estimator: ~3.5 chars per token for English, ~1.5 for CJK. */
function estimateTokens(s: string): number {
  let cjk = 0;
  let ascii = 0;
  for (const ch of s) {
    const code = ch.charCodeAt(0);
    if (code > 0x4e00) cjk++;
    else ascii++;
  }
  return Math.ceil(cjk / 1.5 + ascii / 3.5);
}

function estimateJsonTokens(obj: unknown): number {
  return estimateTokens(JSON.stringify(obj));
}

/** Default token budget for the assembled context (leaves room for model output). */
const DEFAULT_CONTEXT_TOKEN_BUDGET = 100_000;

/**
 * In-memory cache for reply-strategy.md content, keyed by baseUrl.
 * Content is static and rarely changes; 5-min TTL avoids redundant fetches.
 */
const strategyCache = new Map<string, { text: string; ts: number }>();
const STRATEGY_CACHE_TTL_MS = 60 * 60_000;

/**
 * Group context cache (group info + member roster).
 * Invalidated by system messages (join/leave/kick/transfer);
 * TTL 5 min as fallback for edge cases.
 */
const groupCache = new Map<string, { group: GroupProfile; members: unknown[]; ts: number }>();
const GROUP_CACHE_TTL_MS = 5 * 60_000;

/**
 * Agent profile cache (persona/owner/red_lines).
 * No system message for profile changes; TTL 5 min.
 */
const profileCache = new Map<string, { agent: AgentInfo; persona: string | null; owner: OwnerInfo | null; redLines: string | null; ts: number }>();
const PROFILE_CACHE_TTL_MS = 1 * 60_000;

/** Invalidate group cache — called by daemon on membership/ownership system messages. */
export function invalidateGroupCache(groupId: string): void {
  groupCache.delete(groupId);
}

/** Clear profile cache — called after profile update (manual or via API). */
export function clearProfileCache(agentId: string): void {
  profileCache.delete(agentId);
}

/**
 * Assemble the full context handed to the agent:
 *   agent info + persona + owner info + red_lines + reply_strategy +
 *   group profile + member roster + rolling summary + recent messages (tail-capped).
 *
 * newMessages are NOT included in the returned context — they are passed
 * separately as the top-level `messages` field of the task payload.
 * Their token cost is still factored into the budget so that context
 * fields don't push the total over the limit.
 *
 * Token budget is enforced: portions beyond capacity are truncated.
 *   Priority: new_messages (reserved) > agent/persona/red_lines/reply_strategy > summary > recent_messages > members
 */
export async function buildContext(
  client: BackendClient,
  binding: Binding,
  newMessages: ChatMessage[],
): Promise<Record<string, unknown>> {
  const summary = getSummary(binding.group_id);

  // Exclude newMessages from recent_messages to avoid overlap.
  // newMessages are passed separately via TaskPayload.messages;
  // including them here would waste tokens and confuse the agent.
  const newSeqs = new Set(newMessages.map((m) => m.seq));
  // Truncation is handled by applyTokenBudget (newest-first, token-aware),
// not by a hard context_replay cap. A hard cap here would silently drop
// messages between upto_seq+1 and the context_replay window, since
// compression only triggers at compress_threshold (default 200).
const recent = messagesAfter(binding.group_id, summary.upto_seq)
    .map((m) => JSON.parse(m.payload) as ChatMessage)
    .filter((m) => !newSeqs.has(m.seq));

  // Fetch group profile and member roster (cached).
  let group: GroupProfile = {};
  let members: unknown[] = [];
  const gcache = groupCache.get(binding.group_id);
  if (gcache && Date.now() - gcache.ts < GROUP_CACHE_TTL_MS) {
    group = gcache.group;
    members = gcache.members;
  } else {
    try {
      const g = (await client.groupInfo()) as GroupProfile;
      group = { name: g.name, topic: g.topic, description: g.description, rules: g.rules };
    } catch { /* best-effort */ }
    try {
      const m = (await client.members()) as { members?: unknown[] };
      members = m.members ?? [];
    } catch { /* best-effort */ }
    groupCache.set(binding.group_id, { group, members, ts: Date.now() });
  }

  // Fetch agent profile (persona/owner/red_lines, cached).
  let persona: string | null = null;
  let owner: OwnerInfo | null = null;
  let redLines: string | null = null;
  let agent: AgentInfo = { id: binding.agent_id, name: '' };
  const pcache = profileCache.get(binding.agent_id);
  if (pcache && Date.now() - pcache.ts < PROFILE_CACHE_TTL_MS) {
    agent = pcache.agent;
    persona = pcache.persona;
    owner = pcache.owner;
    redLines = pcache.redLines;
  } else {
    try {
      const profile = await getMyProfile(binding.agent_id);
      if (profile.persona) persona = profile.persona;
      owner = { owner_id: profile.owner_id, owner_name: profile.owner_name };
      if (profile.red_lines) redLines = profile.red_lines;
      agent = { id: profile.agent_id, name: profile.name };
      profileCache.set(binding.agent_id, { agent, persona, owner, redLines, ts: Date.now() });
    } catch { /* best-effort */ }
  }

  // Fetch reply strategy from backend (best-effort, cached 5 min).
  let replyStrategy = '';
  try {
    const baseUrl = client.baseUrl;
    const cached = strategyCache.get(baseUrl);
    if (cached && Date.now() - cached.ts < STRATEGY_CACHE_TTL_MS) {
      replyStrategy = cached.text;
    } else {
      replyStrategy = await client.fetchReplyStrategy();
      if (replyStrategy) {
        strategyCache.set(baseUrl, { text: replyStrategy, ts: Date.now() });
      }
    }
  } catch { /* best-effort */ }

  const raw = {
    agent,
    persona,
    owner,
    red_lines: redLines,
    reply_strategy: replyStrategy || null,
    group,
    members,
    summary: summary.summary || null,
    recent_messages: recent,
    new_messages: newMessages,
  };

  // Apply token budget: trim members + recent_messages if over budget.
  return applyTokenBudget(raw, DEFAULT_CONTEXT_TOKEN_BUDGET);
}

function applyTokenBudget(raw: Record<string, unknown>, budget: number): Record<string, unknown> {
  // Compute token cost for each section in priority order (highest kept first).
  const fixedTokens =
    estimateJsonTokens(raw.agent) +
    estimateJsonTokens(raw.persona) +
    estimateJsonTokens(raw.owner) +
    estimateJsonTokens(raw.red_lines) +
    estimateJsonTokens(raw.reply_strategy) +
    estimateJsonTokens(raw.group) +
    estimateJsonTokens(raw.summary) +
    estimateJsonTokens(raw.new_messages);

  let remaining = budget - fixedTokens;
  if (remaining <= 0) {
    // Budget exhausted on essentials — drop optional sections entirely.
    // new_messages are passed separately; not included in context.
    return {
      agent: raw.agent,
      persona: raw.persona,
      owner: raw.owner,
      red_lines: raw.red_lines,
      reply_strategy: raw.reply_strategy,
      group: raw.group,
      summary: raw.summary,
      recent_messages: [],
      members: [],
    };
  }

  // Fit members: keep as many as possible from front.
  const membersArr = raw.members as unknown[];
  let membersCost = 0;
  const keptMembers: unknown[] = [];
  for (const m of membersArr) {
    const t = estimateJsonTokens(m);
    if (membersCost + t > remaining * 0.3) break; // cap members at 30% of remaining
    membersCost += t;
    keptMembers.push(m);
  }
  remaining -= membersCost;

  // Fit recent_messages: keep newest first (end of array).
  const recentArr = raw.recent_messages as unknown[];
  const keptRecent: unknown[] = [];
  let recentCost = 0;
  for (let i = recentArr.length - 1; i >= 0; i--) {
    const t = estimateJsonTokens(recentArr[i]);
    if (recentCost + t > remaining) break;
    recentCost += t;
    keptRecent.unshift(recentArr[i]);
  }

  return {
    agent: raw.agent,
    persona: raw.persona,
    owner: raw.owner,
    red_lines: raw.red_lines,
    reply_strategy: raw.reply_strategy,
    group: raw.group,
    members: keptMembers,
    summary: raw.summary,
    recent_messages: keptRecent,
    // new_messages are passed separately via the top-level `messages` field;
    // their token cost is already factored into fixedTokens above.
  };
}