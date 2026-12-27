import { useEffect, useRef, useState } from "react";
import { Icon } from "./Icon";

interface SelectOption {
  value: string;
  label: string;
}

interface SelectProps {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
}

export function Select({ value, options, onChange }: SelectProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const current = options.find((o) => o.value === value);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className={`flex w-full items-center justify-between rounded-[12px] border bg-ink-50 px-4 py-2.5 text-sm text-ink-900 outline-none transition-all duration-fast ${
          open ? "border-ink-900 bg-white shadow-focus" : "border-ink-100 hover:border-ink-300"
        }`}
      >
        <span className="font-semibold">{current?.label ?? value}</span>
        <span
          className={`text-ink-400 transition-transform duration-fast ease-smooth ${open ? "rotate-180" : ""}`}
        >
          <Icon name="chevron-down" size={14} />
        </span>
      </button>

      {open && (
        <div className="absolute left-0 right-0 top-full z-20 mt-1.5 origin-top animate-grow-up overflow-hidden rounded-[12px] border border-ink-100 bg-white py-1 shadow-float">
          {options.map((o) => {
            const selected = o.value === value;
            return (
              <button
                key={o.value}
                type="button"
                onClick={() => {
                  onChange(o.value);
                  setOpen(false);
                }}
                className={`flex w-full items-center justify-between px-4 py-2 text-left text-sm transition-colors duration-instant ${
                  selected ? "bg-ink-50 font-bold text-ink-900" : "text-ink-600 hover:bg-ink-50"
                }`}
              >
                {o.label}
                {selected && (
                  <span className="text-brand-500">
                    <Icon name="check" size={14} />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
