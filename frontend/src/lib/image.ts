/**
 * 客户端图片压缩：上传前把图缩到合理尺寸 / 体积，绕过 backend 2MB 上限，
 * 同时节省带宽和存储。非图片文件或压缩失败时返回原文件。
 *
 * 策略：
 *  - 最长边超过 MAX_EDGE 按比例缩到 MAX_EDGE
 *  - 输出格式按原图mime：jpeg / webp / png（png 含透明通道时保留 png，否则转 jpeg）
 *  - 质量从 INITIAL_QUALITY 起，若仍超过 TARGET_BYTES 则递减重试
 *  - 浏览器 <img> 解码会自动按 EXIF orientation 摆正，canvas 重绘后无需手动校正
 */

const MAX_EDGE = 2048;
const TARGET_BYTES = 800 * 1024; // 目标 ≤ 800KB
const INITIAL_QUALITY = 0.85;
const MIN_QUALITY = 0.6;
const QUALITY_STEP = 0.08;

/** 不需要压缩的类型（gif 动画重绘会丢帧；svg 是矢量） */
const SKIP_TYPES = new Set(["image/gif", "image/svg+xml"]);

export interface CompressResult {
  blob: Blob;
  /** 最终采用的 mime（可能与原 file.type 不同，例如 png → jpeg） */
  mime: string;
  /** 是否发生了压缩（尺寸/格式变化） */
  compressed: boolean;
}

async function loadImage(file: File): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    const loaded = new Promise<HTMLImageElement>((resolve, reject) => {
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("image decode failed"));
    });
    img.src = url;
    return await loaded;
  } finally {
    // 注意：revoke 在 img.onload 之后调用是安全的；提前 revoke 会导致部分浏览器解码失败
    // 延后到下一次 microtask，确保渲染完成
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

/** 按 canvas 输出 blob；toBlob 在某些场景（OffscreenCanvas 不支持时）可能返回 null */
function canvasToBlob(canvas: HTMLCanvasElement, mime: string, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("toBlob returned null"))),
      mime,
      quality
    );
  });
}

/** 是否含透明通道：粗判 mime；webp/png 都可能含 */
function supportsAlpha(mime: string): boolean {
  return mime === "image/png" || mime === "image/webp" || mime === "image/avif";
}

/**
 * 压缩图片文件。
 * - 非图片 / gif / svg：直接返回原 file
 * - 解码失败 / canvas 失败：回退原 file（不抛错，调用方照常上传）
 */
export async function compressImage(file: File): Promise<CompressResult> {
  if (!file.type.startsWith("image/") || SKIP_TYPES.has(file.type)) {
    return { blob: file, mime: file.type, compressed: false };
  }

  let img: HTMLImageElement;
  try {
    img = await loadImage(file);
  } catch {
    return { blob: file, mime: file.type, compressed: false };
  }

  const srcW = img.naturalWidth;
  const srcH = img.naturalHeight;
  if (srcW === 0 || srcH === 0) {
    return { blob: file, mime: file.type, compressed: false };
  }

  // 计算目标尺寸：最长边 ≤ MAX_EDGE，等比缩放；小于上限则保留原尺寸
  const scale = Math.min(1, MAX_EDGE / Math.max(srcW, srcH));
  const dstW = Math.max(1, Math.round(srcW * scale));
  const dstH = Math.max(1, Math.round(srcH * scale));

  // 输出 mime：保留 alpha 的格式保留，否则用 jpeg（体积更小）
  const outMime = supportsAlpha(file.type) ? file.type : "image/jpeg";

  const canvas = document.createElement("canvas");
  canvas.width = dstW;
  canvas.height = dstH;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return { blob: file, mime: file.type, compressed: false };
  }
  // jpeg 输出前先铺白底，避免透明区域变黑
  if (outMime === "image/jpeg") {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, dstW, dstH);
  }
  ctx.drawImage(img, 0, 0, dstW, dstH);

  // 质量递减直到 ≤ TARGET_BYTES 或触底
  let quality = INITIAL_QUALITY;
  let blob: Blob | null = null;
  try {
    for (;;) {
      blob = await canvasToBlob(canvas, outMime, quality);
      if (blob.size <= TARGET_BYTES || quality <= MIN_QUALITY) break;
      quality = Math.max(MIN_QUALITY, quality - QUALITY_STEP);
    }
  } catch {
    return { blob: file, mime: file.type, compressed: false };
  }

  // 如果压缩结果反而比原文件还大（小图 + 高质量重绘），用回原件
  if (blob.size >= file.size && scale === 1 && outMime === file.type) {
    return { blob: file, mime: file.type, compressed: false };
  }

  return { blob, mime: outMime, compressed: true };
}

/** 把压缩后的 Blob 包装成 File（保留文件名，按输出 mime 修正扩展名） */
export function blobToFile(blob: Blob, originalName: string, mime: string): File {
  const baseName = originalName.replace(/\.[^.]+$/, "") || "image";
  const ext =
    mime === "image/jpeg" ? ".jpg" :
    mime === "image/png" ? ".png" :
    mime === "image/webp" ? ".webp" :
    "";
  return new File([blob], `${baseName}${ext}`, { type: mime });
}
