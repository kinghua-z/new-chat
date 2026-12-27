import type { ButtonHTMLAttributes } from "react";

type Variant = "primary" | "secondary" | "ghost" | "danger" | "outline";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
}

const styles: Record<Variant, string> = {
  primary: "bg-ink-900 text-white hover:opacity-85 active:scale-95",
  secondary:
    "bg-ink-50 text-ink-900 border border-ink-100 hover:border-ink-900 active:scale-95",
  ghost: "bg-transparent text-ink-500 hover:text-ink-900 hover:bg-ink-50 active:scale-95",
  danger: "bg-pop-red text-white hover:opacity-88 active:scale-95",
  outline:
    "bg-white text-ink-900 border border-ink-100 hover:border-ink-900 active:scale-95",
};

export function Button({
  variant = "primary",
  className = "",
  ...props
}: ButtonProps) {
  return (
    <button
      className={`inline-flex items-center justify-center gap-1.5 rounded-[10px] px-4 py-2 text-sm font-bold transition-all duration-instant ease-smooth disabled:cursor-not-allowed disabled:opacity-40 disabled:transform-none ${styles[variant]} ${className}`}
      {...props}
    />
  );
}
