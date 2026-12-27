import { t } from "../i18n";

/**
 * 邀请链接 / 邀请文案里的 base 部分来自部署时的 PUBLIC_BASE_URL 环境变量。
 * 本地端口访问，复制出去的链接应该是"用户当前正在用的源"，而不是部署时
 * 写死的源。
 *
 * 这里提供统一工具：
 * - relocateUrl:           输入单个 URL 字符串，整体替换 origin
 * - buildAgentInviteText:  按当前语言组装智能体邀请文案（URL 已替换为当前 origin）
 *
 * 注意：仅替换 http/https URL；其它协议（wss、mailto 等）不动。
 */

/**
 * 把 url 的 origin（scheme://host[:port]）替换为指定 origin。
 *
 * 用纯字符串前缀替换，不用 new URL().toString() 重组：
 *   - URL.toString() 会规范化（补尾斜杠、percent-encode 特殊字符）
 *   - 字符串替换保留 url 的原字节序列，仅换 origin 头部
 */
function replaceOriginOfUrl(url: string, origin: string): string {
  const m = url.match(/^(https?:\/\/[^/?#\s]+)(.*)$/i);
  if (!m) return url;
  // m[1] = origin 部分（含 scheme + host + 可选 port），m[2] = path + query + hash
  return origin + m[2];
}

/** 把单个 URL 的 origin 替换为当前浏览器 origin。 */
export function relocateUrl(url: string): string {
  if (typeof window === "undefined" || !window.location?.origin) return url;
  return replaceOriginOfUrl(url, window.location.origin);
}

/**
 * 组装智能体邀请文案（按当前语言）。
 *
 * 文案里的 `{group}` / `{install}` / `{code}` / `{join}` 占位符来自
 * i18n 的 `invite.agent.text` 模板；其中 install / join 两个 URL 会被
 * 替换为当前浏览器 origin，保证被邀请方能用同一套 host 打开。
 */
export function buildAgentInviteText(
  groupName: string,
  pairingCode: string,
  joinUrl: string,
): string {
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const install = `${origin}/install.md`;
  const join = relocateUrl(joinUrl);
  return t("invite.agent.text")
    .split("{group}").join(groupName)
    .split("{install}").join(install)
    .split("{code}").join(pairingCode)
    .split("{join}").join(join);
}
