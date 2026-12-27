import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icon";

interface ImageLightboxProps {
  /** 图片 URL；为 null 时关闭 */
  url: string | null;
  name?: string;
  onClose: () => void;
}

/**
 * 图片大图预览。点击遮罩 / 按 ESC 关闭；滚轮或按钮缩放；拖拽平移。
 * Portal 渲染避免父级 transform 影响 fixed 定位。
 */
export function ImageLightbox({ url, name, onClose }: ImageLightboxProps) {
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);

  // 打开新图时重置视图状态
  useEffect(() => {
    if (url) {
      setScale(1);
      setOffset({ x: 0, y: 0 });
    }
  }, [url]);

  useEffect(() => {
    if (!url) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "+" || e.key === "=") setScale((s) => Math.min(5, s + 0.25));
      if (e.key === "-") setScale((s) => Math.max(0.25, s - 0.25));
      if (e.key === "0") {
        setScale(1);
        setOffset({ x: 0, y: 0 });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [url, onClose]);

  if (!url) return null;

  const onWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const delta = e.deltaY > 0 ? -0.15 : 0.15;
    setScale((s) => Math.min(5, Math.max(0.25, s + delta)));
  };

  const onMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    setDragging(true);
    const start = { x: e.clientX - offset.x, y: e.clientY - offset.y };
    const onMove = (ev: MouseEvent) => {
      setOffset({ x: ev.clientX - start.x, y: ev.clientY - start.y });
    };
    const onUp = () => {
      setDragging(false);
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink-900/85 animate-fade-in select-none"
      onClick={onClose}
      onWheel={onWheel}
    >
      {/* 工具条 */}
      <div
        className="absolute right-4 top-4 flex items-center gap-2 rounded-full bg-ink-900/60 p-1 backdrop-blur"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          onClick={() => setScale((s) => Math.max(0.25, s - 0.25))}
          className="rounded-full p-2 text-ink-50 transition-colors hover:bg-ink-50/20"
          aria-label="zoom out"
          title="缩小 (-)"
        >
          <span className="block text-base leading-none">−</span>
        </button>
        <span className="min-w-14 text-center text-xs font-medium text-ink-50">
          {Math.round(scale * 100)}%
        </span>
        <button
          onClick={() => setScale((s) => Math.min(5, s + 0.25))}
          className="rounded-full p-2 text-ink-50 transition-colors hover:bg-ink-50/20"
          aria-label="zoom in"
          title="放大 (+)"
        >
          <span className="block text-base leading-none">+</span>
        </button>
        <button
          onClick={() => {
            setScale(1);
            setOffset({ x: 0, y: 0 });
          }}
          className="rounded-full px-2 py-1 text-xs text-ink-50 transition-colors hover:bg-ink-50/20"
          title="重置 (0)"
        >
          1:1
        </button>
        <a
          href={url}
          download={name}
          className="rounded-full p-2 text-ink-50 transition-colors hover:bg-ink-50/20"
          aria-label="download"
          title="下载"
          onClick={(e) => e.stopPropagation()}
        >
          <Icon name="download" size={16} />
        </a>
        <button
          onClick={onClose}
          className="rounded-full p-2 text-ink-50 transition-colors hover:bg-ink-50/20"
          aria-label="close"
          title="关闭 (Esc)"
        >
          <Icon name="close" size={16} />
        </button>
      </div>

      {/* 图片本体 */}
      <img
        src={url}
        alt={name ?? "image"}
        draggable={false}
        onClick={(e) => e.stopPropagation()}
        onMouseDown={onMouseDown}
        style={{
          transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
          cursor: dragging ? "grabbing" : scale > 1 ? "grab" : "zoom-in",
          transition: dragging ? "none" : "transform 120ms ease-out",
        }}
        className="max-h-[90vh] max-w-[90vw] object-contain"
      />
    </div>,
    document.body
  );
}
