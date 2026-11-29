import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import * as ort from 'onnxruntime-node';
import * as jpeg from 'jpeg-js';
import { eq, desc, or } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import { yoloModels, type YoloDetection } from '../src/db/schema.ts';

const execFileAsync = promisify(execFile);

export const MODELS_ROOT_DIR = path.resolve(process.cwd(), 'models');
export const DEFAULT_MODELS_DIR = path.resolve(MODELS_ROOT_DIR, 'default');
export const CUSTOM_MODELS_DIR = path.resolve(MODELS_ROOT_DIR, 'custom');
export const DEFAULT_YOLO_PATH = path.resolve(DEFAULT_MODELS_DIR, 'yolov8n.onnx');
const DEFAULT_YOLO_DOWNLOAD_URL =
  'https://huggingface.co/s1777/yolo-v8n-onnx/resolve/main/yolov8n.onnx';

export const COCO_80_CLASSES: string[] = [
  'person', 'bicycle', 'car', 'motorcycle', 'airplane', 'bus', 'train', 'truck', 'boat',
  'traffic light', 'fire hydrant', 'stop sign', 'parking meter', 'bench', 'bird', 'cat',
  'dog', 'horse', 'sheep', 'cow', 'elephant', 'bear', 'zebra', 'giraffe', 'backpack',
  'umbrella', 'handbag', 'tie', 'suitcase', 'frisbee', 'skis', 'snowboard', 'sports ball',
  'kite', 'baseball bat', 'baseball glove', 'skateboard', 'surfboard', 'tennis racket',
  'bottle', 'wine glass', 'cup', 'fork', 'knife', 'spoon', 'bowl', 'banana', 'apple',
  'sandwich', 'orange', 'broccoli', 'carrot', 'hot dog', 'pizza', 'donut', 'cake',
  'chair', 'couch', 'potted plant', 'bed', 'dining table', 'toilet', 'tv', 'laptop',
  'mouse', 'remote', 'keyboard', 'cell phone', 'microwave', 'oven', 'toaster', 'sink',
  'refrigerator', 'book', 'clock', 'vase', 'scissors', 'teddy bear', 'hair drier', 'toothbrush',
];

export type YoloOutputLayout = 'yolov8-transposed' | 'yolo-anchors-first' | 'yolo-nms-e2e';

export interface YoloValidationResult {
  valid: boolean;
  architecture?: string;
  inputName?: string;
  inputShape?: Array<number | string>;
  inputType?: string;
  inputWidth?: number;
  inputHeight?: number;
  outputName?: string;
  outputShape?: Array<number | string>;
  outputType?: string;
  outputLayout?: YoloOutputLayout;
  numClasses?: number;
  classNames?: string[];
  errors: string[];
}

interface SessionMetadataEntry {
  name: string;
  isTensor?: boolean;
  type?: string;
  shape?: ReadonlyArray<number | string>;
}

export interface YoloInferenceResult {
  detections: YoloDetection[];
  inferenceMs: number;
  modelId: string;
  modelName: string;
}

const sessionCache = new Map<string, ort.InferenceSession>();
let defaultModelIdCache: string | null = null;

export function ensureModelDirs(): void {
  fs.mkdirSync(DEFAULT_MODELS_DIR, { recursive: true });
  fs.mkdirSync(CUSTOM_MODELS_DIR, { recursive: true });
}

export function resolveSafeCustomModelPath(fileName: string): string {
  ensureModelDirs();
  const safeBase = path.basename(fileName);
  const resolved = path.resolve(CUSTOM_MODELS_DIR, safeBase);
  if (!resolved.startsWith(CUSTOM_MODELS_DIR + path.sep)) {
    throw new Error('Invalid model storage path');
  }
  return resolved;
}

export function isPathInsideModelsDir(candidatePath: string): boolean {
  const resolved = path.resolve(candidatePath);
  return resolved.startsWith(MODELS_ROOT_DIR + path.sep);
}

function normalizeDim(dim: number | string | undefined): number | null {
  if (typeof dim === 'number' && Number.isFinite(dim) && dim > 0) {
    return Math.round(dim);
  }
  return null;
}

export async function validateAndInspectYoloOnnx(
  modelSource: Buffer | string,
  customClassNames?: string[]
): Promise<YoloValidationResult> {
  const errors: string[] = [];
  let session: ort.InferenceSession;

  try {
    session =
      typeof modelSource === 'string'
        ? await ort.InferenceSession.create(modelSource, { executionProviders: ['cpu'] })
        : await ort.InferenceSession.create(modelSource, { executionProviders: ['cpu'] });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      valid: false,
      errors: [`Gagal memuat file ONNX di ONNX Runtime: ${msg}`],
    };
  }

  try {
    const inputNames = session.inputNames || [];
    const outputNames = session.outputNames || [];

    if (inputNames.length === 0) {
      errors.push('Model ONNX tidak memiliki input tensor.');
    }
    if (outputNames.length === 0) {
      errors.push('Model ONNX tidak memiliki output tensor.');
    }
    if (errors.length > 0) {
      await session.release();
      return { valid: false, errors };
    }

    const inputMetaList = (session.inputMetadata || []) as unknown as SessionMetadataEntry[];
    const outputMetaList = (session.outputMetadata || []) as unknown as SessionMetadataEntry[];

    const primaryInputName = inputNames[0];
    const primaryOutputName = outputNames[0];
    const inputMeta =
      inputMetaList.find((m) => m.name === primaryInputName) || inputMetaList[0];
    const outputMeta =
      outputMetaList.find((m) => m.name === primaryOutputName) || outputMetaList[0];

    if (!inputMeta || inputMeta.isTensor === false) {
      errors.push(`Input "${primaryInputName}" bukan tensor gambar yang valid.`);
    }

    const inputType = String(inputMeta?.type || 'unknown');
    if (inputType !== 'float32') {
      errors.push(
        `Tipe data input "${primaryInputName}" harus float32 (NCHW RGB 0..1), ditemukan "${inputType}".`
      );
    }

    const rawInputShape = Array.from(inputMeta?.shape || []);
    if (rawInputShape.length !== 4) {
      errors.push(
        `Struktur input harus 4D NCHW [batch, 3, height, width], ditemukan [${rawInputShape.join(', ')}] (rank ${rawInputShape.length}).`
      );
    }

    let inputHeight = 640;
    let inputWidth = 640;

    if (rawInputShape.length === 4) {
      const batchDim = normalizeDim(rawInputShape[0]);
      const channelsDim = normalizeDim(rawInputShape[1]);
      const hDim = normalizeDim(rawInputShape[2]);
      const wDim = normalizeDim(rawInputShape[3]);

      if (batchDim !== null && batchDim !== 1) {
        errors.push(
          `Batch size input harus 1 atau dynamic (-1), ditemukan batch=${batchDim}.`
        );
      }
      if (channelsDim !== 3) {
        errors.push(
          `Channel input harus 3 (RGB), ditemukan channels=${rawInputShape[1]}. Pastikan format input model adalah NCHW [1, 3, H, W].`
        );
      }

      if (hDim !== null) {
        if (hDim < 32 || hDim > 2048) {
          errors.push(`Tinggi input tidak valid: ${hDim}px (harus antara 32..2048).`);
        } else {
          inputHeight = hDim;
        }
      }
      if (wDim !== null) {
        if (wDim < 32 || wDim > 2048) {
          errors.push(`Lebar input tidak valid: ${wDim}px (harus antara 32..2048).`);
        } else {
          inputWidth = wDim;
        }
      }
    }

    if (errors.length > 0) {
      await session.release();
      return {
        valid: false,
        inputName: primaryInputName,
        inputShape: rawInputShape,
        inputType,
        outputName: primaryOutputName,
        outputShape: outputMeta?.shape ? Array.from(outputMeta.shape) : undefined,
        errors,
      };
    }

    // Dry-run inference with dummy tensor to confirm exact concrete output dimensions
    let concreteOutputDims: number[] = [];
    let outputType = String(outputMeta?.type || 'float32');
    try {
      const dummyBuffer = new Float32Array(1 * 3 * inputHeight * inputWidth);
      const dummyTensor = new ort.Tensor('float32', dummyBuffer, [1, 3, inputHeight, inputWidth]);
      const resultMap = await session.run({ [primaryInputName]: dummyTensor });
      const outTensor = resultMap[primaryOutputName];
      if (!outTensor) {
        errors.push(`Output tensor "${primaryOutputName}" tidak dikembalikan saat dry-run.`);
      } else {
        concreteOutputDims = Array.from(outTensor.dims);
        outputType = String(outTensor.type || outputType);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`Dry-run inferensi ONNX gagal pada input [1, 3, ${inputHeight}, ${inputWidth}]: ${msg}`);
    }

    if (errors.length === 0 && outputType !== 'float32') {
      errors.push(
        `Tipe data output "${primaryOutputName}" harus float32, ditemukan "${outputType}".`
      );
    }

    // Validate YOLO Output Structure
    let outputLayout: YoloOutputLayout | undefined;
    let architecture = '';
    let numClasses = 0;

    if (errors.length === 0) {
      if (
        concreteOutputDims.length === 3 &&
        concreteOutputDims[0] === 1 &&
        concreteOutputDims[2] === 6 &&
        concreteOutputDims[1] >= 1 &&
        concreteOutputDims[1] <= 500
      ) {
        outputLayout = 'yolo-nms-e2e';
        architecture = 'YOLO End-to-End (NMS)';
        numClasses = customClassNames?.length || 80;
      } else if (
        concreteOutputDims.length === 2 &&
        concreteOutputDims[1] === 6 &&
        concreteOutputDims[0] >= 1 &&
        concreteOutputDims[0] <= 500
      ) {
        outputLayout = 'yolo-nms-e2e';
        architecture = 'YOLO End-to-End (NMS 2D)';
        numClasses = customClassNames?.length || 80;
      } else if (
        concreteOutputDims.length === 3 &&
        concreteOutputDims[0] === 1 &&
        concreteOutputDims[1] >= 5 &&
        concreteOutputDims[2] > concreteOutputDims[1] &&
        concreteOutputDims[2] >= 100
      ) {
        // Ultralytics YOLOv8 / v9 / v11 transposed: [1, 4 + numClasses, numBoxes]
        outputLayout = 'yolov8-transposed';
        numClasses = concreteOutputDims[1] - 4;
        architecture = `YOLOv8/v11 Transposed (${numClasses} classes)`;
      } else if (
        concreteOutputDims.length === 3 &&
        concreteOutputDims[0] === 1 &&
        concreteOutputDims[1] >= 500 &&
        concreteOutputDims[2] >= 6
      ) {
        // Classic YOLOv5 / YOLOv7 anchor-first: [1, numBoxes, 5 + numClasses]
        outputLayout = 'yolo-anchors-first';
        numClasses = concreteOutputDims[2] - 5;
        architecture = `YOLOv5/v7 Anchor Head (${numClasses} classes)`;
      } else {
        errors.push(
          `Struktur output tensor [${concreteOutputDims.join(', ')}] tidak dikenali sebagai YOLO detection head. Format yang didukung: [1, 4+C, N] (YOLOv8/v11), [1, N, 5+C] (YOLOv5/v7), atau [1, maxDet, 6] (YOLO+NMS).`
        );
      }

      if (outputLayout && (numClasses < 1 || numClasses > 2000)) {
        errors.push(`Jumlah class terdeteksi (${numClasses}) di luar batas valid (1..2000).`);
      }
    }

    let resolvedClasses: string[] = [];
    if (errors.length === 0 && outputLayout) {
      if (customClassNames && customClassNames.length > 0) {
        if (outputLayout !== 'yolo-nms-e2e' && customClassNames.length !== numClasses) {
          errors.push(
            `Jumlah class label (${customClassNames.length}) tidak cocok dengan output model (${numClasses} class).`
          );
        } else {
          resolvedClasses = customClassNames;
        }
      } else if (numClasses === 80) {
        resolvedClasses = [...COCO_80_CLASSES];
      } else if (numClasses === 1) {
        resolvedClasses = ['object'];
      } else {
        resolvedClasses = Array.from({ length: numClasses }, (_, i) => `class_${i}`);
      }
    }

    await session.release();

    if (errors.length > 0) {
      return {
        valid: false,
        inputName: primaryInputName,
        inputShape: rawInputShape,
        inputType,
        inputWidth,
        inputHeight,
        outputName: primaryOutputName,
        outputShape: concreteOutputDims,
        outputType,
        errors,
      };
    }

    return {
      valid: true,
      architecture,
      inputName: primaryInputName,
      inputShape: rawInputShape,
      inputType,
      inputWidth,
      inputHeight,
      outputName: primaryOutputName,
      outputShape: concreteOutputDims,
      outputType,
      outputLayout,
      numClasses,
      classNames: resolvedClasses,
      errors: [],
    };
  } catch (err) {
    try {
      await session.release();
    } catch {
      // ignore
    }
    const msg = err instanceof Error ? err.message : String(err);
    return {
      valid: false,
      errors: [`Validasi struktur ONNX gagal: ${msg}`],
    };
  }
}

export async function ensureDefaultYoloModelSeeded(): Promise<string | null> {
  ensureModelDirs();

  if (!fs.existsSync(DEFAULT_YOLO_PATH)) {
    try {
      console.log('Downloading default YOLOv8n ONNX model...');
      await execFileAsync(
        'curl',
        ['-4', '-fsSL', '-o', DEFAULT_YOLO_PATH, DEFAULT_YOLO_DOWNLOAD_URL],
        { timeout: 60000 }
      );
    } catch (err) {
      console.error('Failed to download default yolov8n.onnx:', err);
      return null;
    }
  }

  const [existing] = await db
    .select()
    .from(yoloModels)
    .where(eq(yoloModels.isDefault, true))
    .limit(1);

  if (existing && fs.existsSync(existing.storagePath)) {
    defaultModelIdCache = existing.id;
    return existing.id;
  }

  const validation = await validateAndInspectYoloOnnx(DEFAULT_YOLO_PATH, COCO_80_CLASSES);
  if (!validation.valid || !validation.outputLayout) {
    console.error('Default YOLOv8n ONNX validation failed:', validation.errors);
    return null;
  }

  const stats = fs.statSync(DEFAULT_YOLO_PATH);

  if (existing) {
    const [updated] = await db
      .update(yoloModels)
      .set({
        storagePath: DEFAULT_YOLO_PATH,
        fileName: 'yolov8n.onnx',
        architecture: validation.architecture || 'YOLOv8n COCO-80',
        inputName: validation.inputName || 'images',
        inputShape: validation.inputShape || [1, 3, 640, 640],
        inputWidth: validation.inputWidth || 640,
        inputHeight: validation.inputHeight || 640,
        outputName: validation.outputName || 'output0',
        outputShape: validation.outputShape || [1, 84, 8400],
        outputLayout: validation.outputLayout,
        numClasses: validation.numClasses || 80,
        classNames: validation.classNames || COCO_80_CLASSES,
        fileSizeBytes: stats.size,
      })
      .where(eq(yoloModels.id, existing.id))
      .returning();
    defaultModelIdCache = updated.id;
    return updated.id;
  }

  const [inserted] = await db
    .insert(yoloModels)
    .values({
      ownerId: null,
      name: 'YOLOv8n Default (COCO 80)',
      fileName: 'yolov8n.onnx',
      storagePath: DEFAULT_YOLO_PATH,
      isDefault: true,
      architecture: validation.architecture || 'YOLOv8n COCO-80',
      inputName: validation.inputName || 'images',
      inputShape: validation.inputShape || [1, 3, 640, 640],
      inputWidth: validation.inputWidth || 640,
      inputHeight: validation.inputHeight || 640,
      outputName: validation.outputName || 'output0',
      outputShape: validation.outputShape || [1, 84, 8400],
      outputLayout: validation.outputLayout,
      numClasses: validation.numClasses || 80,
      classNames: validation.classNames || COCO_80_CLASSES,
      fileSizeBytes: stats.size,
    })
    .returning();

  defaultModelIdCache = inserted.id;
  console.log(`Default YOLO ONNX model seeded: ${inserted.name} (${inserted.id})`);
  return inserted.id;
}

export async function listAccessibleYoloModels(userId: string) {
  return db
    .select()
    .from(yoloModels)
    .where(or(eq(yoloModels.isDefault, true), eq(yoloModels.ownerId, userId)))
    .orderBy(desc(yoloModels.isDefault), desc(yoloModels.createdAt));
}

export function evictCachedSession(modelId: string): void {
  const existing = sessionCache.get(modelId);
  if (existing) {
    void existing.release().catch(() => {});
    sessionCache.delete(modelId);
  }
}

async function getModelAndSession(requestedModelId?: string | null, ownerId?: string) {
  let row = null;
  if (requestedModelId) {
    const [found] = await db
      .select()
      .from(yoloModels)
      .where(eq(yoloModels.id, requestedModelId))
      .limit(1);
    if (found && (found.isDefault || !ownerId || found.ownerId === ownerId)) {
      row = found;
    }
  }

  if (!row) {
    if (!defaultModelIdCache) {
      await ensureDefaultYoloModelSeeded();
    }
    const [defRow] = await db
      .select()
      .from(yoloModels)
      .where(eq(yoloModels.isDefault, true))
      .limit(1);
    row = defRow || null;
  }

  if (!row || !fs.existsSync(row.storagePath)) {
    return null;
  }

  let session = sessionCache.get(row.id);
  if (!session) {
    session = await ort.InferenceSession.create(row.storagePath, {
      executionProviders: ['cpu'],
    });
    sessionCache.set(row.id, session);
  }

  return { row, session };
}

interface RawBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  confidence: number;
  classId: number;
}

function iou(a: RawBox, b: RawBox): number {
  const interX1 = Math.max(a.x1, b.x1);
  const interY1 = Math.max(a.y1, b.y1);
  const interX2 = Math.min(a.x2, b.x2);
  const interY2 = Math.min(a.y2, b.y2);
  const interW = Math.max(0, interX2 - interX1);
  const interH = Math.max(0, interY2 - interY1);
  const interArea = interW * interH;
  const areaA = Math.max(0, a.x2 - a.x1) * Math.max(0, a.y2 - a.y1);
  const areaB = Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1);
  const denom = areaA + areaB - interArea;
  return denom > 0 ? interArea / denom : 0;
}

function nonMaxSuppression(boxes: RawBox[], iouThreshold: number, maxDetections = 40): RawBox[] {
  const sorted = [...boxes].sort((a, b) => b.confidence - a.confidence);
  const kept: RawBox[] = [];
  const suppressed = new Uint8Array(sorted.length);

  for (let i = 0; i < sorted.length; i++) {
    if (suppressed[i]) continue;
    const cur = sorted[i];
    kept.push(cur);
    if (kept.length >= maxDetections) break;

    for (let j = i + 1; j < sorted.length; j++) {
      if (suppressed[j]) continue;
      if (sorted[j].classId !== cur.classId) continue;
      if (iou(cur, sorted[j]) > iouThreshold) {
        suppressed[j] = 1;
      }
    }
  }
  return kept;
}

function letterboxRgbaToNchwFloat32(
  rgba: Uint8Array,
  origW: number,
  origH: number,
  targetW: number,
  targetH: number
): {
  tensorData: Float32Array;
  scale: number;
  padX: number;
  padY: number;
} {
  const scale = Math.min(targetW / origW, targetH / origH);
  const newW = Math.max(1, Math.round(origW * scale));
  const newH = Math.max(1, Math.round(origH * scale));
  const padX = Math.floor((targetW - newW) / 2);
  const padY = Math.floor((targetH - newH) / 2);

  const area = targetW * targetH;
  const tensorData = new Float32Array(3 * area);
  const padVal = 114 / 255;
  tensorData.fill(padVal);

  const inv255 = 1 / 255;
  const xRatio = origW / newW;
  const yRatio = origH / newH;

  for (let dy = 0; dy < newH; dy++) {
    const sy = Math.min(origH - 1, Math.floor(dy * yRatio));
    const dstRow = (dy + padY) * targetW + padX;
    const srcRow = sy * origW;
    for (let dx = 0; dx < newW; dx++) {
      const sx = Math.min(origW - 1, Math.floor(dx * xRatio));
      const sIdx = (srcRow + sx) * 4;
      const dIdx = dstRow + dx;
      tensorData[dIdx] = rgba[sIdx] * inv255;
      tensorData[area + dIdx] = rgba[sIdx + 1] * inv255;
      tensorData[2 * area + dIdx] = rgba[sIdx + 2] * inv255;
    }
  }

  return { tensorData, scale, padX, padY };
}

export async function runYoloInferenceOnJpeg(
  modelId: string | null | undefined,
  ownerId: string | undefined,
  jpegBuffer: Buffer,
  confThreshold = 0.45,
  iouThreshold = 0.45
): Promise<YoloInferenceResult> {
  const resolved = await getModelAndSession(modelId, ownerId);
  if (!resolved) {
    return {
      detections: [],
      inferenceMs: 0,
      modelId: '',
      modelName: 'unavailable',
    };
  }

  const { row, session } = resolved;
  const started = performance.now();

  const decoded = jpeg.decode(jpegBuffer);
  const origW = decoded.width;
  const origH = decoded.height;
  const targetW = row.inputWidth || 640;
  const targetH = row.inputHeight || 640;

  const { tensorData, scale, padX, padY } = letterboxRgbaToNchwFloat32(
    decoded.data,
    origW,
    origH,
    targetW,
    targetH
  );

  const inputTensor = new ort.Tensor('float32', tensorData, [1, 3, targetH, targetW]);
  const results = await session.run({ [row.inputName]: inputTensor });
  const outputTensor = results[row.outputName];
  if (!outputTensor) {
    return {
      detections: [],
      inferenceMs: Number((performance.now() - started).toFixed(1)),
      modelId: row.id,
      modelName: row.name,
    };
  }

  const outData = outputTensor.data as Float32Array;
  const dims = outputTensor.dims;
  const rawBoxes: RawBox[] = [];
  const effectiveThresh = Math.max(0.05, Math.min(0.99, confThreshold));
  const classNames = Array.isArray(row.classNames) ? row.classNames : COCO_80_CLASSES;

  if (row.outputLayout === 'yolov8-transposed' && dims.length === 3) {
    const channels = dims[1];
    const numBoxes = dims[2];
    const numClasses = channels - 4;

    // Detect if coordinates are normalized 0..1 or pixel 0..targetW
    let coordScaleX = 1;
    let coordScaleY = 1;
    let maxSampleCoord = 0;
    const sampleStep = Math.max(1, Math.floor(numBoxes / 64));
    for (let i = 0; i < numBoxes; i += sampleStep) {
      maxSampleCoord = Math.max(
        maxSampleCoord,
        Math.abs(outData[i]),
        Math.abs(outData[numBoxes + i]),
        Math.abs(outData[2 * numBoxes + i]),
        Math.abs(outData[3 * numBoxes + i])
      );
    }
    if (maxSampleCoord > 0 && maxSampleCoord <= 2.0) {
      coordScaleX = targetW;
      coordScaleY = targetH;
    }

    for (let i = 0; i < numBoxes; i++) {
      let bestClass = -1;
      let bestScore = effectiveThresh;
      for (let c = 0; c < numClasses; c++) {
        const score = outData[(4 + c) * numBoxes + i];
        if (score >= bestScore) {
          bestScore = score;
          bestClass = c;
        }
      }
      if (bestClass === -1) continue;

      const cx = outData[i] * coordScaleX;
      const cy = outData[numBoxes + i] * coordScaleY;
      const bw = outData[2 * numBoxes + i] * coordScaleX;
      const bh = outData[3 * numBoxes + i] * coordScaleY;

      rawBoxes.push({
        x1: cx - bw / 2,
        y1: cy - bh / 2,
        x2: cx + bw / 2,
        y2: cy + bh / 2,
        confidence: bestScore,
        classId: bestClass,
      });
    }
  } else if (row.outputLayout === 'yolo-anchors-first' && dims.length === 3) {
    const numBoxes = dims[1];
    const stride = dims[2];
    const numClasses = stride - 5;

    let maxSampleCoord = 0;
    for (let i = 0; i < Math.min(64, numBoxes); i++) {
      const off = i * stride;
      maxSampleCoord = Math.max(maxSampleCoord, Math.abs(outData[off]), Math.abs(outData[off + 2]));
    }
    const coordScaleX = maxSampleCoord > 0 && maxSampleCoord <= 2.0 ? targetW : 1;
    const coordScaleY = maxSampleCoord > 0 && maxSampleCoord <= 2.0 ? targetH : 1;

    for (let i = 0; i < numBoxes; i++) {
      const off = i * stride;
      const objConf = outData[off + 4];
      if (objConf < effectiveThresh) continue;

      let bestClass = -1;
      let bestScore = effectiveThresh;
      for (let c = 0; c < numClasses; c++) {
        const clsScore = objConf * outData[off + 5 + c];
        if (clsScore >= bestScore) {
          bestScore = clsScore;
          bestClass = c;
        }
      }
      if (bestClass === -1) continue;

      const cx = outData[off] * coordScaleX;
      const cy = outData[off + 1] * coordScaleY;
      const bw = outData[off + 2] * coordScaleX;
      const bh = outData[off + 3] * coordScaleY;

      rawBoxes.push({
        x1: cx - bw / 2,
        y1: cy - bh / 2,
        x2: cx + bw / 2,
        y2: cy + bh / 2,
        confidence: bestScore,
        classId: bestClass,
      });
    }
  } else if (row.outputLayout === 'yolo-nms-e2e') {
    const numRows = dims.length === 3 ? dims[1] : dims[0];
    for (let i = 0; i < numRows; i++) {
      const off = i * 6;
      const score = outData[off + 4];
      if (score < effectiveThresh) continue;
      const clsId = Math.round(outData[off + 5]);
      const rawX1 = outData[off];
      const rawY1 = outData[off + 1];
      const rawX2 = outData[off + 2];
      const rawY2 = outData[off + 3];
      const isNorm = Math.max(rawX1, rawY1, rawX2, rawY2) <= 2.0;
      rawBoxes.push({
        x1: isNorm ? rawX1 * targetW : rawX1,
        y1: isNorm ? rawY1 * targetH : rawY1,
        x2: isNorm ? rawX2 * targetW : rawX2,
        y2: isNorm ? rawY2 * targetH : rawY2,
        confidence: score,
        classId: clsId,
      });
    }
  }

  const finalBoxes =
    row.outputLayout === 'yolo-nms-e2e'
      ? rawBoxes.slice(0, 40)
      : nonMaxSuppression(rawBoxes, iouThreshold, 40);

  const detections: YoloDetection[] = finalBoxes
    .map((b) => {
      const ux1 = Math.max(0, Math.min(origW, (b.x1 - padX) / scale));
      const uy1 = Math.max(0, Math.min(origH, (b.y1 - padY) / scale));
      const ux2 = Math.max(0, Math.min(origW, (b.x2 - padX) / scale));
      const uy2 = Math.max(0, Math.min(origH, (b.y2 - padY) / scale));
      const nx = Number((ux1 / origW).toFixed(4));
      const ny = Number((uy1 / origH).toFixed(4));
      const nw = Number(Math.max(0, (ux2 - ux1) / origW).toFixed(4));
      const nh = Number(Math.max(0, (uy2 - uy1) / origH).toFixed(4));
      const label = classNames[b.classId] || `class_${b.classId}`;
      return {
        label,
        confidence: Number(Math.min(1, b.confidence).toFixed(3)),
        bbox: [nx, ny, nw, nh] as [number, number, number, number],
      };
    })
    .filter((d) => d.bbox[2] > 0.005 && d.bbox[3] > 0.005);

  const inferenceMs = Number((performance.now() - started).toFixed(1));
  return {
    detections,
    inferenceMs,
    modelId: row.id,
    modelName: row.name,
  };
}
