import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Icon } from "../components/Icon";
import { Logo } from "../components/Logo";
import { MarkdownView } from "../components/MarkdownView";
import { Spinner } from "../components/Spinner";
import { useI18n } from "../i18n";

type DocKey = "service" | "agent";

/** 系统说明文档：中英双语，静态 markdown 从 public 目录按需加载 */
const DOC_FILES: Record<DocKey, Record<"zh" | "en", string>> = {
  service: { zh: "/service.md", en: "/service.en.md" },
  agent: { zh: "/install.md", en: "/install.en.md" },
};

interface TocItem {
  id: string;
  label: string;
  level: 2 | 3;
}

/** 由标题文本生成锚点 id（保留中英文与数字，空白转连字符） */
function slugify(input: string): string {
  const slug = input
    .toLowerCase()
    .replace(/[`*_~]/g, "")
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-");
  return slug || "section";
}

export function DocsPage() {
  const t = useI18n((s) => s.t);
  const lang = useI18n((s) => s.lang);
  const setLang = useI18n((s) => s.setLang);

  const [active, setActive] = useState<DocKey>("service");
  // 按文件路径缓存正文，切换文档 / 语言时不重复请求
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [failed, setFailed] = useState<Record<string, true>>({});
  const [toc, setToc] = useState<TocItem[]>([]);
  const [activeId, setActiveId] = useState("");
  const articleRef = useRef<HTMLElement>(null);
  // 右栏正文自己的滚动容器，与左栏索引互不影响
  const scrollRef = useRef<HTMLDivElement>(null);

  const file = DOC_FILES[active][lang];
  const text = texts[file];

  // 按需加载正文
  useEffect(() => {
    if (texts[file] !== undefined || failed[file]) return;
    let cancelled = false;
    fetch(file)
      .then((r) => {
        if (!r.ok) throw new Error(String(r.status));
        return r.text();
      })
      .then((md) => {
        if (!cancelled) setTexts((prev) => ({ ...prev, [file]: md }));
      })
      .catch(() => {
        if (!cancelled) setFailed((prev) => ({ ...prev, [file]: true }));
      });
    return () => {
      cancelled = true;
    };
  }, [file, texts, failed]);

  // 正文渲染后扫描 h2/h3，生成锚点 id 与左侧索引
  useEffect(() => {
    setToc([]);
    setActiveId("");
    scrollRef.current?.scrollTo({ top: 0 });
    const root = articleRef.current;
    if (!root || text === undefined) return;
    const nodes = Array.from(root.querySelectorAll<HTMLHeadingElement>("h2, h3"));
    const seen = new Map<string, number>();
    const items: TocItem[] = [];
    for (const node of nodes) {
      const label = (node.textContent ?? "").trim();
      if (!label) continue;
      const base = slugify(label);
      const n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      const id = n > 1 ? `${base}-${n}` : base;
      node.id = id;
      items.push({ id, label, level: node.tagName === "H3" ? 3 : 2 });
    }
    setToc(items);
    setActiveId(items[0]?.id ?? "");
  }, [text]);

  // 滚动高亮：以右栏容器为基准，取最后一条越过顶部参考线的标题
  useEffect(() => {
    const container = scrollRef.current;
    if (!container || toc.length === 0) return;
    const headings = toc
      .map((item) => document.getElementById(item.id))
      .filter((el): el is HTMLElement => el !== null);
    if (headings.length === 0) return;

    const LINE = 24; // 顶部参考线偏移
    let frame = 0;
    const update = () => {
      frame = 0;
      const viewportTop = container.getBoundingClientRect().top;
      let current = headings[0].id;
      for (const el of headings) {
        if (el.getBoundingClientRect().top - viewportTop <= LINE) current = el.id;
        else break;
      }
      // 滚到底时末尾标题可能到不了参考线，直接高亮最后一节
      const atBottom =
        container.scrollTop + container.clientHeight >= container.scrollHeight - 2;
      if (atBottom) current = headings[headings.length - 1].id;
      setActiveId((prev) => (prev === current ? prev : current));
    };
    const onScroll = () => {
      if (frame === 0) frame = requestAnimationFrame(update);
    };
    update();
    container.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      container.removeEventListener("scroll", onScroll);
      if (frame !== 0) cancelAnimationFrame(frame);
    };
  }, [toc]);

  function selectDoc(key: DocKey) {
    if (key === active) return;
    setActive(key);
    scrollRef.current?.scrollTo({ top: 0 });
  }

  function jumpTo(id: string) {
    const target = document.getElementById(id);
    const container = scrollRef.current;
    if (!target || !container) return;
    // 相对右栏滚动容器计算偏移，顶部留 16px 呼吸空间
    const top =
      target.getBoundingClientRect().top -
      container.getBoundingClientRect().top +
      container.scrollTop -
      16;
    container.scrollTo({ top, behavior: "smooth" });
    setActiveId(id);
  }

  const tabs: { key: DocKey; label: string; icon: "settings" | "agent" }[] = [
    { key: "service", label: t("docs.tab.service"), icon: "settings" },
    { key: "agent", label: t("docs.tab.agent"), icon: "agent" },
  ];

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-canvas">
      <header className="z-20 shrink-0 border-b border-ink-100 bg-white/85 backdrop-blur">
        <div className="flex h-14 w-full items-center justify-between gap-4 px-6 lg:px-8">
          <div className="flex items-center gap-3">
            <Logo size={32} className="rounded-[10px]" />
            <span className="text-sm font-bold text-ink-900">{t("docs.title")}</span>
          </div>
          <div className="flex items-center gap-1">
            <button
              onClick={() => setLang(lang === "zh" ? "en" : "zh")}
              className="flex h-9 w-9 items-center justify-center rounded-[10px] text-ink-400 transition-all duration-fast ease-smooth hover:bg-ink-50 hover:text-ink-900"
              title="Language"
              aria-label="Language"
            >
              <Icon name="globe" size={17} />
            </button>
            <Link
              to="/"
              className="flex items-center gap-1.5 rounded-2xl px-3 py-1.5 text-sm font-medium text-brand-600 transition-colors duration-fast hover:bg-ink-50"
            >
              <Icon name="chat" size={15} />
              {t("docs.back")}
            </Link>
          </div>
        </div>
      </header>

      <div className="flex min-h-0 w-full flex-1 items-stretch gap-8 overflow-hidden px-6 lg:gap-12 lg:px-8">
        {/* 左栏：文档选择 + 目录索引（自身独立滚动） */}
        <aside className="hidden w-60 shrink-0 overflow-y-auto overscroll-contain py-8 pr-1 md:block lg:w-64">
          <div>
            <nav className="space-y-1">
              {tabs.map((tab) => (
                <button
                  key={tab.key}
                  onClick={() => selectDoc(tab.key)}
                  className={
                    "flex w-full items-center gap-2 rounded-[10px] px-3 py-2 text-left text-sm transition-all duration-fast ease-smooth " +
                    (active === tab.key
                      ? "bg-ink-900 font-medium text-white shadow-card"
                      : "text-ink-600 hover:bg-white hover:text-ink-900")
                  }
                >
                  <Icon name={tab.icon} size={15} />
                  {tab.label}
                </button>
              ))}
            </nav>

            {toc.length > 0 && (
              <div className="mt-7">
                <p className="mb-2 px-3 text-xs font-bold uppercase tracking-wider text-ink-400">
                  {t("docs.index")}
                </p>
                <ul className="space-y-0.5">
                  {toc.map((item) => (
                    <li key={item.id}>
                      <button
                        onClick={() => jumpTo(item.id)}
                        className={
                          "block w-full border-l-2 py-1 pr-2 text-left text-sm leading-snug transition-colors duration-fast ease-smooth " +
                          (item.level === 3 ? "pl-6 " : "pl-3 ") +
                          (activeId === item.id
                            ? "border-ink-900 font-medium text-ink-900"
                            : "border-transparent text-ink-500 hover:border-ink-300 hover:text-ink-800")
                        }
                      >
                        {item.label}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </aside>

        {/* 右栏：正文（自身独立滚动） */}
        <main
          ref={scrollRef}
          className="min-w-0 flex-1 overflow-y-auto overscroll-contain py-8"
        >
          <div className="mb-4 inline-flex rounded-[14px] border border-ink-100 bg-white p-1 shadow-card md:hidden">
            {tabs.map((tab) => (
              <button
                key={tab.key}
                onClick={() => selectDoc(tab.key)}
                className={
                  "rounded-[10px] px-4 py-1.5 text-sm font-medium transition-all duration-fast ease-smooth " +
                  (active === tab.key ? "bg-ink-900 text-white" : "text-ink-500 hover:text-ink-900")
                }
              >
                {tab.label}
              </button>
            ))}
          </div>

          <article
            ref={articleRef}
            className="rounded-bubble border border-ink-100 bg-white px-6 py-5 shadow-card md:px-8 md:py-6"
          >
            {text !== undefined ? (
              <MarkdownView source={text} />
            ) : failed[file] ? (
              <p className="py-10 text-center text-sm font-semibold text-pop-red">
                {t("docs.loadFailed")}
              </p>
            ) : (
              <div className="flex justify-center py-12">
                <Spinner />
              </div>
            )}
          </article>
        </main>
      </div>
    </div>
  );
}