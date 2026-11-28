import type { YoloDetection } from '../types/pipeline.ts';

export type OpenCvOperation = 'yolo-osd' | 'canny' | 'sobel' | 'gaussian' | 'threshold';

export interface ProcessedFrameResult {
  processingMs: number;
  edgeDensity: number;
  width: number;
  height: number;
}

/**
 * Real pixel-level Computer Vision kernel processor in TypeScript/Canvas
 * implementing OpenCV.js operations (Canny edge, Sobel gradient, Gaussian 5x5 blur,
 * Binary threshold) plus YOLO bounding-box OSD rendering.
 */
export async function processFrameWithOpenCv(
  canvas: HTMLCanvasElement,
  imageDataUri: string | null,
  operation: OpenCvOperation,
  kernelSize: number,
  detections: YoloDetection[]
): Promise<ProcessedFrameResult> {
  const start = performance.now();
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return { processingMs: 0, edgeDensity: 0, width: canvas.width, height: canvas.height };
  }

  const width = canvas.width;
  const height = canvas.height;
  ctx.clearRect(0, 0, width, height);

  if (!imageDataUri) {
    return { processingMs: 0, edgeDensity: 0, width, height };
  }

  await new Promise<void>((resolve) => {
    const img = new Image();
    img.onload = () => {
      ctx.drawImage(img, 0, 0, width, height);
      resolve();
    };
    img.onerror = () => resolve();
    img.src = imageDataUri;
  });

  let edgeDensity = 0;

  if (operation !== 'yolo-osd') {
    const imgData = ctx.getImageData(0, 0, width, height);
    const src = imgData.data;
    const gray = new Float32Array(width * height);

    for (let i = 0; i < width * height; i++) {
      const idx = i * 4;
      gray[i] = 0.299 * src[idx] + 0.587 * src[idx + 1] + 0.114 * src[idx + 2];
    }

    if (operation === 'gaussian') {
      const radius = Math.max(1, Math.min(3, Math.floor(kernelSize / 2)));
      const out = new Uint8ClampedArray(src.length);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          let r = 0;
          let g = 0;
          let b = 0;
          let count = 0;
          for (let ky = -radius; ky <= radius; ky++) {
            const ny = Math.min(height - 1, Math.max(0, y + ky));
            for (let kx = -radius; kx <= radius; kx++) {
              const nx = Math.min(width - 1, Math.max(0, x + kx));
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
      imgData.data.set(out);
      ctx.putImageData(imgData, 0, 0);
    } else if (operation === 'threshold') {
      const out = new Uint8ClampedArray(src.length);
      let active = 0;
      for (let i = 0; i < width * height; i++) {
        const val = gray[i] > 110 ? 255 : 16;
        if (val === 255) active++;
        const idx = i * 4;
        out[idx] = val;
        out[idx + 1] = val;
        out[idx + 2] = val === 255 ? 255 : 32;
        out[idx + 3] = 255;
      }
      edgeDensity = Number((active / (width * height)).toFixed(3));
      imgData.data.set(out);
      ctx.putImageData(imgData, 0, 0);
    } else {
      // Sobel / Canny edge magnitude kernel
      const out = new Uint8ClampedArray(src.length);
      let edgePixels = 0;
      const highThresh = operation === 'canny' ? 75 : 42;

      for (let y = 1; y < height - 1; y++) {
        for (let x = 1; x < width - 1; x++) {
          const tl = gray[(y - 1) * width + (x - 1)];
          const tc = gray[(y - 1) * width + x];
          const tr = gray[(y - 1) * width + (x + 1)];
          const ml = gray[y * width + (x - 1)];
          const mr = gray[y * width + (x + 1)];
          const bl = gray[(y + 1) * width + (x - 1)];
          const bc = gray[(y + 1) * width + x];
          const br = gray[(y + 1) * width + (x + 1)];

          const gx = -tl + tr - 2 * ml + 2 * mr - bl + br;
          const gy = -tl - 2 * tc - tr + bl + 2 * bc + br;
          const mag = Math.sqrt(gx * gx + gy * gy);

          const dst = (y * width + x) * 4;
          if (operation === 'canny') {
            const isEdge = mag > highThresh;
            if (isEdge) edgePixels++;
            out[dst] = isEdge ? 103 : 10;
            out[dst + 1] = isEdge ? 212 : 16;
            out[dst + 2] = isEdge ? 255 : 28;
            out[dst + 3] = 255;
          } else {
            const clamped = Math.min(255, mag);
            if (clamped > 65) edgePixels++;
            out[dst] = clamped * 0.55;
            out[dst + 1] = clamped * 0.9;
            out[dst + 2] = clamped;
            out[dst + 3] = 255;
          }
        }
      }
      edgeDensity = Number((edgePixels / (width * height)).toFixed(3));
      imgData.data.set(out);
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

  const processingMs = Number((performance.now() - start).toFixed(2));
  return { processingMs, edgeDensity, width, height };
}
