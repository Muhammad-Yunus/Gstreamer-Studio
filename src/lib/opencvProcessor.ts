import type { YoloDetection } from '../types/pipeline.ts';

export type OpenCvOperation = 'yolo-osd' | 'canny' | 'sobel' | 'gaussian' | 'threshold';

export interface ProcessedFrameResult {
  processingMs: number;
  edgeDensity: number;
  width: number;
  height: number;
}

// Reusable scratch buffers to eliminate per-frame typed-array GC churn at 30 FPS
let scratchGray = new Float32Array(0);
let scratchOut = new Uint8ClampedArray(0);

function ensureScratchBuffers(pixelCount: number) {
  if (scratchGray.length < pixelCount) {
    scratchGray = new Float32Array(pixelCount);
  }
  const rgbaLen = pixelCount * 4;
  if (scratchOut.length < rgbaLen) {
    scratchOut = new Uint8ClampedArray(rgbaLen);
  }
}

function applyPixelKernelAndOsd(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  operation: OpenCvOperation,
  kernelSize: number,
  detections: YoloDetection[],
  startTime: number
): ProcessedFrameResult {
  let edgeDensity = 0;

  if (operation !== 'yolo-osd') {
    const imgData = ctx.getImageData(0, 0, width, height);
    const src = imgData.data;
    const pixelCount = width * height;
    ensureScratchBuffers(pixelCount);

    const gray = scratchGray;
    const out = scratchOut;

    for (let i = 0; i < pixelCount; i++) {
      const idx = i * 4;
      gray[i] = 0.299 * src[idx] + 0.587 * src[idx + 1] + 0.114 * src[idx + 2];
    }

    if (operation === 'gaussian') {
      const radius = Math.max(1, Math.min(2, Math.floor(kernelSize / 2)));
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          let r = 0;
          let g = 0;
          let b = 0;
          let count = 0;
          for (let ky = -radius; ky <= radius; ky++) {
            const ny = ky + y < 0 ? 0 : ky + y >= height ? height - 1 : ky + y;
            for (let kx = -radius; kx <= radius; kx++) {
              const nx = kx + x < 0 ? 0 : kx + x >= width ? width - 1 : kx + x;
              const p = (ny * width + nx) * 4;
              r += src[p];
              g += src[p + 1];
              b += src[p + 2];
              count++;
            }
          }
          const dst = (y * width + x) * 4;
          out[dst] = r / count;
          out[dst + 1] = g / count;
          out[dst + 2] = b / count;
          out[dst + 3] = 255;
        }
      }
      imgData.data.set(out.subarray(0, pixelCount * 4));
      ctx.putImageData(imgData, 0, 0);
    } else if (operation === 'threshold') {
      let active = 0;
      for (let i = 0; i < pixelCount; i++) {
        const val = gray[i] > 110 ? 255 : 16;
        if (val === 255) active++;
        const idx = i * 4;
        out[idx] = val;
        out[idx + 1] = val;
        out[idx + 2] = val === 255 ? 255 : 32;
        out[idx + 3] = 255;
      }
      edgeDensity = Number((active / pixelCount).toFixed(3));
      imgData.data.set(out.subarray(0, pixelCount * 4));
      ctx.putImageData(imgData, 0, 0);
    } else {
      // Fast L1 Sobel / Canny edge magnitude kernel (avoids expensive per-pixel Math.sqrt)
      let edgePixels = 0;
      const highThresh = operation === 'canny' ? 95 : 52;
      const isCanny = operation === 'canny';

      for (let y = 1; y < height - 1; y++) {
        const rowPrev = (y - 1) * width;
        const rowCur = y * width;
        const rowNext = (y + 1) * width;
        for (let x = 1; x < width - 1; x++) {
          const tl = gray[rowPrev + x - 1];
          const tc = gray[rowPrev + x];
          const tr = gray[rowPrev + x + 1];
          const ml = gray[rowCur + x - 1];
          const mr = gray[rowCur + x + 1];
          const bl = gray[rowNext + x - 1];
          const bc = gray[rowNext + x];
          const br = gray[rowNext + x + 1];

          const gx = -tl + tr - 2 * ml + 2 * mr - bl + br;
          const gy = -tl - 2 * tc - tr + bl + 2 * bc + br;
          const mag = (gx < 0 ? -gx : gx) + (gy < 0 ? -gy : gy);

          const dst = (rowCur + x) * 4;
          if (isCanny) {
            const isEdge = mag > highThresh;
            if (isEdge) edgePixels++;
            out[dst] = isEdge ? 103 : 10;
            out[dst + 1] = isEdge ? 212 : 16;
            out[dst + 2] = isEdge ? 255 : 28;
            out[dst + 3] = 255;
          } else {
            const clamped = mag > 255 ? 255 : mag;
            if (clamped > 75) edgePixels++;
            out[dst] = clamped * 0.55;
            out[dst + 1] = clamped * 0.9;
            out[dst + 2] = clamped;
            out[dst + 3] = 255;
          }
        }
      }
      edgeDensity = Number((edgePixels / pixelCount).toFixed(3));
      imgData.data.set(out.subarray(0, pixelCount * 4));
      ctx.putImageData(imgData, 0, 0);
    }
  }

  // Draw YOLO detection bounding boxes OSD overlay
  if (detections.length > 0) {
    ctx.lineWidth = 2;
    ctx.font = '600 11px "JetBrains Mono", monospace';
    for (const det of detections) {
      const [nx, ny, nw, nh] = det.bbox;
      const bx = Math.round(nx * width);
      const by = Math.round(ny * height);
      const bw = Math.round(nw * width);
      const bh = Math.round(nh * height);

      const isPerson = det.label.toLowerCase() === 'person';
      const stroke = isPerson ? '#67c3ff' : '#38d9a9';

      ctx.strokeStyle = stroke;
      ctx.strokeRect(bx, by, bw, bh);

      const labelText = `${det.label} ${(det.confidence * 100).toFixed(0)}%`;
      const textWidth = ctx.measureText(labelText).width;
      ctx.fillStyle = stroke;
      ctx.fillRect(bx, Math.max(0, by - 18), textWidth + 10, 18);

      ctx.fillStyle = '#0f172a';
      ctx.fillText(labelText, bx + 5, Math.max(13, by - 5));
    }
  }

  const processingMs = Number((performance.now() - startTime).toFixed(2));
  return { processingMs, edgeDensity, width, height };
}

/**
 * Synchronous zero-flicker ImageBitmap renderer for 30fps live GStreamer streams.
 */
export function drawBitmapWithOpenCv(
  canvas: HTMLCanvasElement,
  bitmap: ImageBitmap,
  operation: OpenCvOperation,
  kernelSize: number,
  detections: YoloDetection[]
): ProcessedFrameResult {
  const start = performance.now();
  const ctx = canvas.getContext('2d', { willReadFrequently: operation !== 'yolo-osd' });
  if (!ctx) {
    return { processingMs: 0, edgeDensity: 0, width: canvas.width, height: canvas.height };
  }

  const width = canvas.width;
  const height = canvas.height;
  ctx.drawImage(bitmap, 0, 0, width, height);

  return applyPixelKernelAndOsd(ctx, width, height, operation, kernelSize, detections, start);
}

/**
 * Legacy/Data-URI async frame processor (zero-flicker: draws only after image finishes decoding).
 */
export async function processFrameWithOpenCv(
  canvas: HTMLCanvasElement,
  imageDataUri: string | null,
  operation: OpenCvOperation,
  kernelSize: number,
  detections: YoloDetection[]
): Promise<ProcessedFrameResult> {
  const start = performance.now();
  const ctx = canvas.getContext('2d', { willReadFrequently: operation !== 'yolo-osd' });
  if (!ctx) {
    return { processingMs: 0, edgeDensity: 0, width: canvas.width, height: canvas.height };
  }

  const width = canvas.width;
  const height = canvas.height;

  if (!imageDataUri) {
    ctx.clearRect(0, 0, width, height);
    return { processingMs: 0, edgeDensity: 0, width, height };
  }

  const loaded = await new Promise<HTMLImageElement | null>((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = imageDataUri;
  });

  if (!loaded) {
    return { processingMs: 0, edgeDensity: 0, width, height };
  }

  ctx.drawImage(loaded, 0, 0, width, height);
  return applyPixelKernelAndOsd(ctx, width, height, operation, kernelSize, detections, start);
}
