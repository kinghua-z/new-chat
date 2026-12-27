import { useEffect, useState } from "react";
import { Link } from "react-router-dom";

export function InstallPage() {
  const [text, setText] = useState<string | null>(null);

  useEffect(() => {
    fetch("/install.md")
      .then((r) => {
        if (!r.ok) throw new Error(String(r.status));
        return r.text();
      })
      .then(setText)
      .catch(() => setText(""));
  }, []);

  return (
    <div className="min-h-screen bg-white">
      <header className="border-b border-ink-100">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-6 py-4">
          <span className="font-mono text-sm font-bold text-ink-900">install.md</span>
          <Link
            to="/"
            className="rounded-2xl px-4 py-2 text-sm font-medium text-brand-600 hover:bg-ink-50"
          >
            ← 返回聊天
          </Link>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-6 py-8">
        <pre className="whitespace-pre-wrap font-mono text-sm leading-relaxed text-ink-800">
          {text ?? "加载中…"}
        </pre>
      </main>
    </div>
  );
}
