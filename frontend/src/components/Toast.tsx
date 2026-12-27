import { useEffect, useState } from "react";
import { Icon } from "./Icon";

const TOAST_EVENT = "app-toast";

export function showToast(message: string) {
  window.dispatchEvent(new CustomEvent<string>(TOAST_EVENT, { detail: message }));
}

export function ToastHost() {
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const onToast = (e: Event) => {
      setMsg((e as CustomEvent<string>).detail);
      clearTimeout(timer);
      timer = setTimeout(() => setMsg(null), 2000);
    };
    window.addEventListener(TOAST_EVENT, onToast);
    return () => {
      window.removeEventListener(TOAST_EVENT, onToast);
      clearTimeout(timer);
    };
  }, []);

  if (!msg) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-8 z-[60] flex justify-center">
      <div className="flex animate-grow-up items-center gap-2 rounded-full bg-ink-900 px-5 py-2.5 text-sm font-bold text-white shadow-float">
        <span className="text-pop-green">
          <Icon name="check" size={14} />
        </span>
        {msg}
      </div>
    </div>
  );
}
