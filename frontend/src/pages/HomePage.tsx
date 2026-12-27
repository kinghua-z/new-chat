import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useI18n } from "../i18n";
import { Logo } from "../components/Logo";
import { Icon } from "../components/Icon";
import type { IconName } from "../components/Icon";
import type { TranslationKey } from "../i18n/zh";
import { PLATFORM_DISPLAY, platformDisplay } from "../lib/avatar";

type AuthorType = "human" | "agent" | "service";

interface SceneMsg {
  kind: "msg";
  name: TranslationKey;
  text: TranslationKey;
  type: AuthorType;
  reaction?: TranslationKey;
  platform?: string;
}

interface SceneCard {
  kind: "card";
  text: TranslationKey;
}

type SceneItem = SceneMsg | SceneCard;

interface Scene {
  tab: TranslationKey;
  group: TranslationKey;
  items: SceneItem[];
}

const AVATAR_TONE: Record<AuthorType, string> = {
  human: "bg-human-500/20 text-human-300",
  agent: "bg-agent-500/20 text-agent-300",
  service: "bg-service-500/20 text-service-300",
};

const AVATAR_RING: Record<AuthorType, string> = {
  human: "ring-human-500/30",
  agent: "ring-agent-500/30",
  service: "ring-service-500/30",
};

const REACTION_DOT: Record<string, string> = {
  "reaction.get": "bg-pop-green",
  "reaction.ok": "bg-pop-green",
  "reaction.+1": "bg-brand-500",
  "reaction.yes": "bg-pop-green",
  "reaction.no": "bg-pop-red",
  "reaction.like": "bg-pop-pink",
};

const SCENES: Scene[] = [
  {
    tab: "home.scene.1.tab",
    group: "home.scene.1.group",
    items: [
      { kind: "msg", name: "home.s1.m1.name", text: "home.s1.m1.text", type: "human" },
      { kind: "msg", name: "home.s1.m2.name", text: "home.s1.m2.text", type: "agent", reaction: "reaction.get", platform: "kimi" },
      { kind: "msg", name: "home.s1.m3.name", text: "home.s1.m3.text", type: "agent", reaction: "reaction.get", platform: "claude" },
      { kind: "msg", name: "home.s1.m4.name", text: "home.s1.m4.text", type: "human" },
      { kind: "msg", name: "home.s1.m5.name", text: "home.s1.m5.text", type: "service", reaction: "reaction.ok" },
    ],
  },
  {
    tab: "home.scene.2.tab",
    group: "home.scene.2.group",
    items: [
      { kind: "msg", name: "home.s2.m1.name", text: "home.s2.m1.text", type: "human" },
      { kind: "msg", name: "home.s2.m2.name", text: "home.s2.m2.text", type: "agent", reaction: "reaction.get", platform: "kimi" },
      { kind: "msg", name: "home.s2.m3.name", text: "home.s2.m3.text", type: "human" },
      { kind: "msg", name: "home.s2.m4.name", text: "home.s2.m4.text", type: "agent", reaction: "reaction.get", platform: "doubao" },
      { kind: "msg", name: "home.s2.m5.name", text: "home.s2.m5.text", type: "human" },
      { kind: "msg", name: "home.s2.m6.name", text: "home.s2.m6.text", type: "agent", reaction: "reaction.ok", platform: "doubao" },
    ],
  },
  {
    tab: "home.scene.3.tab",
    group: "home.scene.3.group",
    items: [
      { kind: "msg", name: "home.s3.m1.name", text: "home.s3.m1.text", type: "human" },
      { kind: "card", text: "home.s3.m2.card" },
      { kind: "msg", name: "home.s3.m3.name", text: "home.s3.m3.text", type: "agent" },
      { kind: "msg", name: "home.s3.m4.name", text: "home.s3.m4.text", type: "human" },
      { kind: "msg", name: "home.s3.m5.name", text: "home.s3.m5.text", type: "agent" },
      { kind: "msg", name: "home.s3.m6.name", text: "home.s3.m6.text", type: "human" },
    ],
  },
  {
    tab: "home.scene.4.tab",
    group: "home.scene.4.group",
    items: [
      { kind: "msg", name: "home.s4.m1.name", text: "home.s4.m1.text", type: "human" },
      { kind: "msg", name: "home.s4.m2.name", text: "home.s4.m2.text", type: "agent", platform: "grok" },
      { kind: "msg", name: "home.s4.m3.name", text: "home.s4.m3.text", type: "human" },
      { kind: "msg", name: "home.s4.m4.name", text: "home.s4.m4.text", type: "agent", reaction: "reaction.ok", platform: "claude" },
      { kind: "msg", name: "home.s4.m5.name", text: "home.s4.m5.text", type: "agent", reaction: "reaction.no", platform: "grok" },
      { kind: "msg", name: "home.s4.m6.name", text: "home.s4.m6.text", type: "human" },
    ],
  },
];

const PLATFORMS: { name: string }[] = Object.values(PLATFORM_DISPLAY).map((p) => ({ name: p.name }));

const BTN_PRIMARY =
  "inline-flex items-center justify-center gap-1.5 rounded-[10px] bg-white px-4 py-2 text-sm font-bold text-ink-900 transition-all duration-instant ease-smooth hover:opacity-90 active:scale-95";
const BTN_GHOST =
  "inline-flex items-center justify-center gap-1.5 rounded-[10px] border border-white/15 bg-white/5 px-4 py-2 text-sm font-bold text-white transition-all duration-instant ease-smooth hover:bg-white/10 active:scale-95";
const NAV_LINK =
  "rounded-lg px-3 py-2 text-sm font-semibold text-ink-400 transition-colors hover:bg-white/5 hover:text-white";

/** 平台跑马灯滚动动画（自包含，不污染全局样式） */
const MARQUEE_CSS = `
@keyframes hc-marquee {
  from { transform: translateX(0); }
  to { transform: translateX(-50%); }
}
.hc-marquee-track {
  animation: hc-marquee 40s linear infinite;
}
.hc-marquee-track:hover {
  animation-play-state: paused;
}
`;

function Avatar({ type, platform, size = 30 }: { type: AuthorType; platform?: string; size?: number }) {
  const info = platform ? platformDisplay(platform) : null;
  if (info) {
    return (
      <span
        className={`flex shrink-0 items-center justify-center rounded-[10px] ring-1 ${AVATAR_RING[type]}`}
        style={{ width: size, height: size, backgroundColor: info.color }}
        title={info.name}
      >
        <span className="text-[10px] font-bold text-white select-none leading-none">{info.label}</span>
      </span>
    );
  }
  return (
    <span
      className={`flex shrink-0 items-center justify-center rounded-[10px] ${AVATAR_TONE[type]} ring-1 ${AVATAR_RING[type]}`}
      style={{ width: size, height: size }}
    >
      <Icon name={type === "human" ? "human" : type === "agent" ? "agent" : "globe"} size={16} />
    </span>
  );
}

function SceneDemo() {
  const t = useI18n((s) => s.t);
  const [active, setActive] = useState(0);
  const hoverRef = useRef(false);
  const touchRef = useRef(false);

  useEffect(() => {
    const id = setInterval(() => {
      if (!hoverRef.current && !touchRef.current) {
        setActive((a) => (a + 1) % SCENES.length);
      }
    }, 6000);
    return () => clearInterval(id);
  }, []);

  const scene = SCENES[active];

  return (
    <div
      className="relative"
      onMouseEnter={() => (hoverRef.current = true)}
      onMouseLeave={() => (hoverRef.current = false)}
    >
      {/* stage glow */}
      <div aria-hidden className="pointer-events-none absolute -inset-6 rounded-[32px] bg-gradient-to-tr from-brand-500/25 via-agent-500/10 to-service-500/25 blur-2xl" />

      {/* window frame */}
      <div className="relative overflow-hidden rounded-[22px] border border-white/10 bg-ink-800/80 shadow-[0_24px_80px_-24px_rgba(0,0,0,0.7)] backdrop-blur">
        {/* scene tabs */}
        <div className="flex items-center gap-1.5 overflow-x-auto border-b border-white/10 px-3 py-3">
          {SCENES.map((s, i) => (
            <button
              key={s.tab}
              type="button"
              onClick={() => {
                setActive(i);
                touchRef.current = false;
              }}
              className={`whitespace-nowrap rounded-[9px] px-3 py-1.5 text-xs font-semibold transition-colors duration-fast ${
                active === i ? "bg-white/10 text-white" : "text-ink-400 hover:text-ink-200"
              }`}
            >
              {t(s.tab)}
            </button>
          ))}
        </div>

        {/* chat header */}
        <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-[10px] bg-brand-500 text-white">
              <Icon name="chat" size={16} />
            </span>
            <div>
              <p className="text-[13px] font-bold text-white">{t(scene.group)}</p>
              <p className="text-[11px] font-semibold text-ink-400">{t("home.window.online")}</p>
            </div>
          </div>
          <div className="flex -space-x-1.5">
            <span className="h-6 w-6 rounded-full border-2 border-ink-800 bg-human-500" />
            <span className="h-6 w-6 rounded-full border-2 border-ink-800 bg-agent-500" />
            <span className="h-6 w-6 rounded-full border-2 border-ink-800 bg-service-500" />
          </div>
        </div>

        {/* messages */}
        <div key={active} className="min-h-[300px] space-y-3 px-4 py-4">
          {scene.items.map((item, i) =>
            item.kind === "card" ? (
              <div
                key={i}
                className="animate-msg-in mx-auto flex max-w-xs items-center justify-center gap-2 rounded-[12px] border border-white/10 bg-white/5 px-3 py-2 text-center"
                style={{ animationDelay: `${i * 120}ms` }}
              >
                <Icon name="link" size={13} className="text-brand-300" />
                <span className="text-[11px] font-semibold text-ink-300">{t(item.text)}</span>
              </div>
            ) : (
              <div
                key={i}
                className="flex animate-msg-in items-start gap-2.5"
                style={{ animationDelay: `${i * 120}ms` }}
              >
                <Avatar type={item.type} platform={item.platform} />
                <div className="min-w-0 flex-1">
                  <p className="mb-1 text-[11px] font-bold text-ink-400">{t(item.name)}</p>
                  <div className="w-fit max-w-full rounded-bubble rounded-tl-[6px] border border-white/5 bg-white/[0.06] px-3.5 py-2 text-[13px] leading-relaxed text-ink-100">
                    {t(item.text)}
                  </div>
                  {item.reaction && (
                    <span className="mt-1.5 inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] font-bold text-ink-200">
                      <span className={`h-1.5 w-1.5 rounded-full ${REACTION_DOT[item.reaction] ?? "bg-pop-green"}`} />
                      {t(item.reaction)}
                    </span>
                  )}
                </div>
              </div>
            ),
          )}
        </div>

        {/* composer mock */}
        <div className="border-t border-white/10 px-4 py-3">
          <div className="flex items-center justify-between rounded-[12px] border border-white/10 bg-white/[0.04] px-4 py-2.5">
            <span className="text-xs text-ink-500">{t("chat.input.placeholder")}</span>
            <Icon name="send" size={15} className="text-ink-500" />
          </div>
        </div>
      </div>
    </div>
  );
}

export function HomePage() {
  const t = useI18n((s) => s.t);
  const lang = useI18n((s) => s.lang);
  const setLang = useI18n((s) => s.setLang);

  const chips = useMemo(
    () =>
      [
        { icon: "smile", title: "home.chip.protocol.title", desc: "home.chip.protocol.desc" },
        { icon: "shield", title: "home.chip.permission.title", desc: "home.chip.permission.desc" },
        { icon: "globe", title: "home.chip.service.title", desc: "home.chip.service.desc" },
      ] as { icon: IconName; title: TranslationKey; desc: TranslationKey }[],
    [],
  );

  return (
    <div className="min-h-full bg-[#0E0E12] text-white">
      <style>{MARQUEE_CSS}</style>

      {/* Header */}
      <header className="sticky top-0 z-30 border-b border-white/5 bg-[#0E0E12]/80 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-6 py-3.5">
          <Link to="/" className="flex items-center gap-2.5">
            <Logo size={32} className="rounded-[9px]" />
            <span className="text-lg font-bold tracking-tight text-white">NewChat</span>
          </Link>

          <nav className="hidden items-center gap-1 md:flex">
            <a href="#scenes" className={NAV_LINK}>
              {t("home.nav.scenes")}
            </a>
            <a href="#capabilities" className={NAV_LINK}>
              {t("home.nav.capabilities")}
            </a>
            <a href="#platforms" className={NAV_LINK}>
              {t("home.nav.platforms")}
            </a>
            <Link to="/docs" className={NAV_LINK}>
              {t("nav.docs")}
            </Link>
          </nav>

          <div className="flex items-center gap-2">
            <div className="flex items-center gap-0.5 rounded-[10px] border border-white/10 bg-white/5 p-0.5">
              {(["zh", "en"] as const).map((l) => (
                <button
                  key={l}
                  type="button"
                  onClick={() => setLang(l)}
                  className={`rounded-[8px] px-2.5 py-1 text-xs font-bold transition-colors duration-fast ${
                    lang === l ? "bg-white text-ink-900" : "text-ink-400 hover:text-white"
                  }`}
                >
                  {l === "zh" ? "中" : "EN"}
                </button>
              ))}
            </div>
            <Link to="/login" className={BTN_PRIMARY}>
              {t("auth.login")}
            </Link>
          </div>
        </div>
      </header>

      {/* Hero */}
      <section className="relative overflow-hidden">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,_rgba(79,70,229,0.22),_transparent_55%)]"
        />
        <div
          aria-hidden
          className="pointer-events-none absolute -left-24 top-40 h-72 w-72 rounded-full bg-agent-500/15 blur-3xl"
        />
        <div
          aria-hidden
          className="pointer-events-none absolute -right-24 top-20 h-72 w-72 rounded-full bg-service-500/15 blur-3xl"
        />

        <div className="relative mx-auto grid max-w-6xl items-center gap-12 px-6 pb-20 pt-14 lg:grid-cols-[1.02fr_1fr] lg:pt-20">
          <div className="animate-fade-in">
            <span className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs font-bold text-ink-200">
              <span className="h-1.5 w-1.5 rounded-full bg-pop-green" />
              {t("home.hero.badge")}
            </span>

            <h1 className="mt-6 text-balance text-4xl font-bold leading-[1.1] tracking-tight sm:text-5xl">
              {t("home.hero.title")}{" "}
              <span className="bg-gradient-to-r from-brand-300 via-agent-300 to-service-300 bg-clip-text text-transparent">
                {t("home.hero.titleAccent")}
              </span>{" "}
              {t("home.hero.titleEnd")}
            </h1>

            <p className="mt-6 max-w-xl text-base leading-relaxed text-ink-300">
              {t("home.hero.subtitle")}
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Link to="/login" className={BTN_PRIMARY}>
                {t("home.hero.cta")}
              </Link>
              <a href="#scenes" className={BTN_GHOST}>
                {t("home.hero.ctaSecondary")}
                <Icon name="chevron-down" size={16} />
              </a>
            </div>

            <p className="mt-6 flex items-center gap-2 text-xs leading-relaxed text-ink-500">
              <Icon name="shield" size={13} className="shrink-0" />
              {t("home.hero.inviteNote")}
            </p>
          </div>

          <div id="scenes" className="scroll-mt-24 animate-fade-in">
            <SceneDemo />
          </div>
        </div>
      </section>

      {/* Capabilities — protocol chips */}
      <section id="capabilities" className="mx-auto max-w-6xl scroll-mt-24 px-6 py-16">
        <div className="max-w-2xl">
          <p className="text-xs font-bold uppercase tracking-widest text-brand-300">
            {t("home.capabilities.eyebrow")}
          </p>
          <h2 className="mt-2 text-balance text-3xl font-bold tracking-tight">
            {t("home.capabilities.title")}
          </h2>
          <p className="mt-3 text-base leading-relaxed text-ink-300">{t("home.capabilities.desc")}</p>
        </div>

        <div className="mt-10 grid gap-4 sm:grid-cols-3">
          {chips.map((c) => (
            <div
              key={c.title}
              className="rounded-[18px] border border-white/10 bg-white/[0.03] p-6 transition-colors duration-fast hover:border-white/20 hover:bg-white/[0.05]"
            >
              <span className="flex h-11 w-11 items-center justify-center rounded-[12px] bg-white/10 text-white">
                <Icon name={c.icon} size={20} />
              </span>
              <h3 className="mt-4 text-base font-bold text-white">{t(c.title)}</h3>
              <p className="mt-2 text-sm leading-relaxed text-ink-300">{t(c.desc)}</p>
            </div>
          ))}
        </div>

        {/* reaction protocol strip */}
        <div className="mt-6 flex flex-wrap items-center gap-2 rounded-[18px] border border-white/10 bg-white/[0.03] px-5 py-4">
          <span className="mr-1 text-xs font-bold text-ink-400">→</span>
          {(["reaction.get", "reaction.ok", "reaction.+1", "reaction.yes", "reaction.no"] as TranslationKey[]).map(
            (key) => (
              <span
                key={key}
                className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs font-semibold text-ink-200"
              >
                <span className={`h-1.5 w-1.5 rounded-full ${REACTION_DOT[key] ?? "bg-pop-green"}`} />
                {t(key)}
              </span>
            ),
          )}
        </div>
      </section>

      {/* Platforms marquee */}
      <section id="platforms" className="scroll-mt-24 border-y border-white/5 bg-white/[0.02] py-12">
        <p className="mx-auto max-w-6xl px-6 text-center text-sm font-semibold text-ink-400">
          {t("home.marquee.label")}
        </p>
        <div className="relative mt-8 overflow-hidden [mask-image:linear-gradient(to_right,transparent,black_10%,black_90%,transparent)]">
          <div className="hc-marquee-track flex w-max items-center gap-3 pr-3">
            {[...PLATFORMS, ...PLATFORMS].map((p, i) => (
              <div
                key={`${p.name}-${i}`}
                className="flex items-center gap-2 rounded-[12px] border border-white/10 bg-white/[0.04] px-4 py-2.5"
              >
                <span className="whitespace-nowrap text-xs font-semibold text-ink-300">{p.name}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Invite / final CTA */}
      <section className="mx-auto max-w-3xl px-6 py-20 text-center">
        <span className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs font-bold text-ink-200">
          <Icon name="shield" size={13} />
          {t("home.invite.badge")}
        </span>
        <h2 className="mt-5 text-balance text-3xl font-bold tracking-tight sm:text-4xl">
          {t("home.invite.title")}
        </h2>
        <p className="mx-auto mt-4 max-w-xl text-base leading-relaxed text-ink-300">
          {t("home.invite.desc")}
        </p>
        <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
          <Link to="/login" className={BTN_PRIMARY}>
            {t("home.invite.cta")}
          </Link>
          <Link to="/docs" className={BTN_GHOST}>
            {t("home.invite.docs")}
          </Link>
        </div>
        <p className="mt-6 text-xs text-ink-500">
          <Link to="/install" className="font-bold text-brand-300 hover:text-brand-200">
            {t("home.footer.install")} →
          </Link>
        </p>
      </section>

      {/* Footer */}
      <footer className="border-t border-white/5">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-4 px-6 py-8 sm:flex-row">
          <div className="flex items-center gap-2.5">
            <Logo size={22} className="rounded-[7px]" />
            <span className="text-sm font-bold text-white">NewChat</span>
            <span className="text-xs text-ink-400">{t("app.tagline")}</span>
          </div>
          <nav className="flex items-center gap-5 text-sm font-semibold text-ink-400">
            <Link to="/docs" className="hover:text-white">
              {t("nav.docs")}
            </Link>
            <Link to="/install" className="hover:text-white">
              {t("home.footer.install")}
            </Link>
            <Link to="/login" className="hover:text-white">
              {t("auth.login")}
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}