import type { ActiveSurfaceSnapshot } from '@/ai/types';

export type SurfaceImageSnapshot = Pick<
  ActiveSurfaceSnapshot,
  'imageBase64' | 'imageMimeType' | 'imageWidth' | 'imageHeight'
>;

function yieldToBrowser(): Promise<void> {
  if (typeof requestAnimationFrame === 'function') {
    return new Promise((resolve) => {
      requestAnimationFrame(() => resolve());
    });
  }
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

function encodeCanvasViaBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality?: number,
): Promise<Blob | null> {
  if (typeof canvas.toBlob !== 'function') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), mimeType, quality);
    } catch {
      resolve(null);
    }
  });
}

function blobToDataUrl(blob: Blob): Promise<string | null> {
  if (typeof FileReader === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve(typeof reader.result === 'string' ? reader.result : null);
    };
    reader.onerror = () => resolve(null);
    try {
      reader.readAsDataURL(blob);
    } catch {
      resolve(null);
    }
  });
}

async function encodeCanvasAsync(
  canvas: HTMLCanvasElement,
  quality: number,
  width: number,
  height: number,
): Promise<SurfaceImageSnapshot | null> {
  if (typeof canvas.toBlob === 'function') {
    const jpegBlob = await encodeCanvasViaBlob(canvas, 'image/jpeg', quality);
    const chosenBlob = jpegBlob && jpegBlob.size > 0
      ? jpegBlob
      : await encodeCanvasViaBlob(canvas, 'image/png');
    if (chosenBlob && chosenBlob.size > 0) {
      const dataUrl = await blobToDataUrl(chosenBlob);
      if (dataUrl) {
        const commaIdx = dataUrl.indexOf(',');
        const imageBase64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : '';
        if (imageBase64) {
          const isJpeg = chosenBlob.type === 'image/jpeg' || dataUrl.startsWith('data:image/jpeg');
          return {
            imageBase64,
            imageMimeType: isJpeg ? 'image/jpeg' : 'image/png',
            imageWidth: width,
            imageHeight: height,
          };
        }
      }
    }
  }

  try {
    const raw = canvas.toDataURL('image/jpeg', quality);
    const isJpeg = raw.startsWith('data:image/jpeg');
    const encoded = isJpeg ? raw : canvas.toDataURL('image/png');
    const commaIdx = encoded.indexOf(',');
    const imageBase64 = commaIdx >= 0 ? encoded.slice(commaIdx + 1) : '';
    return imageBase64
      ? {
          imageBase64,
          imageMimeType: isJpeg ? 'image/jpeg' : 'image/png',
          imageWidth: width,
          imageHeight: height,
        }
      : null;
  } catch {
    return null;
  }
}

async function toImgAsync(
  w: number,
  h: number,
  maxEdgePx: number,
  bg: string,
  quality: number,
  draw: (ctx: CanvasRenderingContext2D, scale: number, outW: number, outH: number) => boolean,
): Promise<SurfaceImageSnapshot | null> {
  if (!(w > 0 && h > 0)) return null;
  await yieldToBrowser();

  const scale = Math.min(1, Math.max(1, maxEdgePx) / Math.max(w, h));
  const out = document.createElement('canvas');
  const outW = (out.width = Math.max(1, Math.round(w * scale)));
  const outH = (out.height = Math.max(1, Math.round(h * scale)));
  try {
    const ctx = out.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = !bg || bg === 'transparent' || bg === 'rgba(0, 0, 0, 0)' ? '#fff' : bg;
    ctx.fillRect(0, 0, outW, outH);
    if (!draw(ctx, scale, outW, outH)) return null;
    return await encodeCanvasAsync(out, quality, outW, outH);
  } catch {
    return null;
  } finally {
    out.width = 0;
    out.height = 0;
  }
}

export function downscaleCanvasToJpegAsync(
  src: HTMLCanvasElement,
  maxEdgePx = 1536,
  quality = 0.85,
  bg = '#fff',
): Promise<SurfaceImageSnapshot | null> {
  return toImgAsync(src.width, src.height, maxEdgePx, bg, quality, (ctx, _scale, outW, outH) => {
    ctx.drawImage(src, 0, 0, outW, outH);
    return true;
  });
}

export async function compositeContainerCanvasesToJpegAsync(
  container: HTMLElement,
  opts?: { maxEdgePx?: number; backgroundColor?: string; quality?: number },
): Promise<SurfaceImageSnapshot | null> {
  await yieldToBrowser();
  const containerRect = container.getBoundingClientRect();
  if (!(containerRect.width > 0 && containerRect.height > 0)) return null;

  const layers: Array<{ zIndex: number; canvas: HTMLCanvasElement; rect: DOMRect }> = [];
  for (const canvas of container.querySelectorAll('canvas')) {
    const style = getComputedStyle(canvas);
    const rect = canvas.getBoundingClientRect();
    if (
      canvas.width > 0
      && canvas.height > 0
      && rect.width > 0
      && rect.height > 0
      && style.display !== 'none'
      && style.visibility === 'visible'
      && style.opacity !== '0'
    ) {
      layers.push({ zIndex: parseInt(style.zIndex, 10) || 0, canvas, rect });
    }
  }
  if (layers.length === 0) return null;
  layers.sort((a, b) => a.zIndex - b.zIndex);

  const bg = opts?.backgroundColor ?? getComputedStyle(container).backgroundColor;
  const maxEdgePx = opts?.maxEdgePx ?? 1536;
  const quality = opts?.quality ?? 0.85;
  const scale = Math.min(1, Math.max(1, maxEdgePx) / Math.max(containerRect.width, containerRect.height));
  const out = document.createElement('canvas');
  const outW = (out.width = Math.max(1, Math.round(containerRect.width * scale)));
  const outH = (out.height = Math.max(1, Math.round(containerRect.height * scale)));
  try {
    const ctx = out.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = !bg || bg === 'transparent' || bg === 'rgba(0, 0, 0, 0)' ? '#fff' : bg;
    ctx.fillRect(0, 0, outW, outH);
    let drewAny = false;
    for (const layer of layers) {
      try {
        ctx.drawImage(
          layer.canvas,
          (layer.rect.left - containerRect.left) * scale,
          (layer.rect.top - containerRect.top) * scale,
          layer.rect.width * scale,
          layer.rect.height * scale,
        );
        drewAny = true;
      } catch {
        // Ignore tainted or unready layer canvas.
      }
    }
    if (!drewAny) return null;
    return await encodeCanvasAsync(out, quality, outW, outH);
  } catch {
    return null;
  } finally {
    out.width = 0;
    out.height = 0;
  }
}
