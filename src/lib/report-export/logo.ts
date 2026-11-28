/**
 * The workspace logo as PNG for the report files (browser only). Logos are saved as WebP data URLs
 * (brand-extractor.ts) or are bundled images; PDF and Excel only take PNG/JPEG, so the logo is
 * redrawn on a canvas. A logo that cannot be read leaves the report without one (never fails it).
 */
export interface PngLogo {
  dataUrl: string;
  png: Uint8Array;
  width: number;
  height: number;
}

export async function logoAsPng(src: string | undefined, maxSide = 512): Promise<PngLogo | null> {
  if (!src || typeof document === "undefined") return null;
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("logo_unreadable"));
      img.src = src;
    });
    const w0 = image.naturalWidth || image.width;
    const h0 = image.naturalHeight || image.height;
    if (!w0 || !h0) return null;
    const scale = Math.min(1, maxSide / Math.max(w0, h0));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(w0 * scale));
    canvas.height = Math.max(1, Math.round(h0 * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL("image/png");
    const bin = atob(dataUrl.slice(dataUrl.indexOf(",") + 1));
    const png = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) png[i] = bin.charCodeAt(i);
    return { dataUrl, png, width: canvas.width, height: canvas.height };
  } catch {
    return null;
  }
}

/** Saves a file the browser built (Blob or bytes) under the given name. */
export function saveFile(name: string, data: Blob | Uint8Array, type: string) {
  const blob = data instanceof Blob ? data : new Blob([data as BlobPart], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
