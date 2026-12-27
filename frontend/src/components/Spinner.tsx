export function Spinner({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1.5 ${className}`} role="status" aria-label="loading">
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="h-2 w-2 animate-dot-bounce rounded-full bg-ink-900"
          style={{ animationDelay: `${i * 150}ms` }}
        />
      ))}
    </span>
  );
}
