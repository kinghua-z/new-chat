interface LogoProps {
  size?: number;
  className?: string;
}

/** 品牌 Logo，与 favicon 保持一致（黄色圆角方块笑脸） */
export function Logo({ size = 40, className = "" }: LogoProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      className={className}
      role="img"
      aria-label="NewChat"
    >
      <rect width="32" height="32" rx="9" fill="#FFD666" />
      <circle cx="11" cy="13" r="2.2" fill="#262B3A" />
      <circle cx="21" cy="13" r="2.2" fill="#262B3A" />
      <path
        d="M10 21c1.8 2.4 4.2 3.6 6 3.6s4.2-1.2 6-3.6"
        stroke="#262B3A"
        strokeWidth="2.2"
        strokeLinecap="round"
        fill="none"
      />
    </svg>
  );
}
