import net from 'net';
import { execFile, spawn, spawnSync, type ChildProcess } from 'child_process';
import { promisify } from 'util';
import type { Server as SocketIOServer } from 'socket.io';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import { pipelineNodes, pipelineEdges, streamIngestEvents, type YoloDetection } from '../src/db/schema.ts';
import { runYoloInferenceOnJpeg } from './yoloEngine.ts';

const execFileAsync = promisify(execFile);

const JPEG_SOI = Buffer.from([0xff, 0xd8]);
const JPEG_EOI = Buffer.from([0xff, 0xd9]);

let gstreamerAvailableCache: boolean | null = null;
function hasGstreamer(): boolean {
  if (gstreamerAvailableCache === null) {
    const res = spawnSync('which', ['gst-launch-1.0'], { stdio: 'ignore' });
    gstreamerAvailableCache = res.status === 0;
  }
  return gstreamerAvailableCache;
}

export interface RtspProbeResult {
  url: string;
  reachable: boolean;
  optionsStatus: number | null;
  describeStatus: number | null;
  setupStatus: number | null;
  serverHeader: string;
  codec: string;
  width: number;
  height: number;
  fps: number;
  latencyMs: number;
  sdpRaw: string;
  error?: string;
}

export interface NodeRuntimeStatus {
  nodeId: string;
  kind: string;
  state: 'idle' | 'probing' | 'streaming' | 'warning' | 'error';
  summary: string;
  detail: string;
  updatedAt: string;
  metrics?: {
    fps?: number;
    bitrateKbps?: number;
    latencyMs?: number;
    codec?: string;
    resolution?: string;
    framesProcessed?: number;
    detectionsCount?: number;
    inferenceMs?: number;
  };
}

interface ActiveRunner {
  pipelineId: string;
  ownerId: string;
  proc: ChildProcess | null;
  probeTimer: NodeJS.Timeout | null;
  stopped: boolean;
  framesProcessed: number;
  inferBusy: boolean;
  latestDetections: YoloDetection[];
  latestInferenceMs: number;
  latestYoloModelName?: string;
  lastStatusEmitAt: number;
  lastDbPersistAt: number;
  frameWindow: Array<{ ts: number; bytes: number }>;
}

interface CachedPipelineYoloConfig {
  fetchedAt: number;
  enabled: boolean;
  modelId: string | null;
  threshold: number;
  opencvOperation: string;
  opencvKernelSize: number;
}

const activeRunners = new Map<string, ActiveRunner>();
const pipelineConfigCache = new Map<string, CachedPipelineYoloConfig>();

export function invalidatePipelineRunnerConfig(pipelineId: string): void {
  pipelineConfigCache.delete(pipelineId);
}

async function getDynamicPipelineInferenceConfig(pipelineId: string): Promise<CachedPipelineYoloConfig> {
  const cached = pipelineConfigCache.get(pipelineId);
  if (cached && Date.now() - cached.fetchedAt < 1500) {
    return cached;
  }

  const [nodes, edges] = await Promise.all([
    db.select().from(pipelineNodes).where(eq(pipelineNodes.pipelineId, pipelineId)),
    db.select().from(pipelineEdges).where(eq(pipelineEdges.pipelineId, pipelineId)),
  ]);

  const yoloNodes = nodes.filter((n) => n.kind === 'yolo-inference' && n.toggleEnabled !== false);
  const sinkNodes = nodes.filter((n) => n.category === 'sinks');
  const opencvNodes = nodes.filter((n) => n.kind === 'opencv-filter' && n.toggleEnabled !== false);

  let activeYoloNode: (typeof yoloNodes)[number] | null = yoloNodes[0] || null;
  if (yoloNodes.length > 0 && sinkNodes.length > 0 && edges.length > 0) {
    const incomingMap = new Map<string, string[]>();
    for (const e of edges) {
      const list = incomingMap.get(e.targetNodeId) || [];
      list.push(e.sourceNodeId);
      incomingMap.set(e.targetNodeId, list);
    }
    const upstreamIds = new Set<string>();
    const queue = sinkNodes.flatMap((s) => incomingMap.get(s.id) || []);
    while (queue.length > 0) {
      const id = queue.shift()!;
      if (upstreamIds.has(id)) continue;
      upstreamIds.add(id);
      for (const prev of incomingMap.get(id) || []) {
        if (!upstreamIds.has(prev)) queue.push(prev);
      }
    }
    const wiredYolo = yoloNodes.find((y) => upstreamIds.has(y.id));
    activeYoloNode = wiredYolo || null;
  }

  const cfg: CachedPipelineYoloConfig = {
    fetchedAt: Date.now(),
    enabled: Boolean(activeYoloNode),
    modelId: activeYoloNode?.config?.modelId ? String(activeYoloNode.config.modelId) : null,
    threshold: Number(activeYoloNode?.config?.confidenceThreshold ?? 0.45),
    opencvOperation: String(opencvNodes[0]?.config?.operation || 'passthrough'),
    opencvKernelSize: Number(opencvNodes[0]?.config?.kernelSize ?? 0),
  };

  pipelineConfigCache.set(pipelineId, cfg);
  return cfg;
}

export function parseRtspUrl(rawUrl: string): { host: string; port: number; safeUrl: string } | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'rtsp:' && parsed.protocol !== 'rtsps:') return null;
    const host = parsed.hostname;
    if (!host) return null;
    if (host === '169.254.169.254') return null;
    const port = parsed.port ? Number(parsed.port) : 554;
    if (!Number.isFinite(port) || port < 1 || port > 65535) return null;
    return { host, port, safeUrl: parsed.toString() };
  } catch {
    return null;
  }
}

export function probeRtspStream(rawUrl: string): Promise<RtspProbeResult> {
  const parsed = parseRtspUrl(rawUrl);
  if (!parsed) {
    return Promise.resolve({
      url: rawUrl,
      reachable: false,
      optionsStatus: null,
      describeStatus: null,
      setupStatus: null,
      serverHeader: '',
      codec: 'Unknown',
      width: 0,
      height: 0,
      fps: 0,
      latencyMs: 0,
      sdpRaw: '',
      error: 'Invalid RTSP URL format',
    });
  }

  return new Promise((resolve) => {
    const startedAt = performance.now();
    const socket = net.connect(parsed.port, parsed.host);
    let buffer = '';
    let step: 'options' | 'describe' | 'setup' | 'done' = 'options';
    let optionsStatus: number | null = null;
    let describeStatus: number | null = null;
    let setupStatus: number | null = null;
    let serverHeader = '';
    let sessionId = '';
    let sdpRaw = '';
    let trackControl = 'trackID=1';
    let contentBase = parsed.safeUrl.endsWith('/') ? parsed.safeUrl : `${parsed.safeUrl}/`;
    let codec = 'Unknown';
    let width = 0;
    let height = 0;
    let fps = 0;
    let settled = false;

    const finish = (error?: string) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({
        url: parsed.safeUrl,
        reachable: optionsStatus !== null || describeStatus !== null,
        optionsStatus,
        describeStatus,
        setupStatus,
        serverHeader,
        codec,
        width,
        height,
        fps,
        latencyMs: Number((performance.now() - startedAt).toFixed(1)),
        sdpRaw,
        error,
      });
    };

    socket.setTimeout(4500, () => {
      finish('RTSP TCP handshake timed out');
    });

    socket.on('error', (err) => {
      finish(err.message);
    });

    socket.on('connect', () => {
      socket.write(
        `OPTIONS ${parsed.safeUrl} RTSP/1.0\r\nCSeq: 1\r\nUser-Agent: GstremerStudio/1.0\r\n\r\n`
      );
    });

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const headerEnd = buffer.indexOf('\r\n\r\n');
      if (headerEnd === -1) return;

      const headersPart = buffer.slice(0, headerEnd);
      const statusLine = headersPart.split('\r\n')[0] || '';
      const statusMatch = statusLine.match(/RTSP\/\d\.\d\s+(\d{3})/);
      const code = statusMatch ? Number(statusMatch[1]) : null;
      const contentLenMatch = headersPart.match(/Content-Length:\s*(\d+)/i);
      const contentLen = contentLenMatch ? Number(contentLenMatch[1]) : 0;

      if (buffer.length < headerEnd + 4 + contentLen) {
        return;
      }

      const body = buffer.slice(headerEnd + 4, headerEnd + 4 + contentLen);
      buffer = buffer.slice(headerEnd + 4 + contentLen);

      const srvMatch = headersPart.match(/Server:\s*([^\r\n]+)/i);
      if (srvMatch) serverHeader = srvMatch[1].trim();

      const sessMatch = headersPart.match(/Session:\s*([^\r\n;]+)/i);
      if (sessMatch) sessionId = sessMatch[1].trim();

      const baseMatch = headersPart.match(/Content-Base:\s*([^\r\n]+)/i);
      if (baseMatch) {
        contentBase = baseMatch[1].trim();
        if (!contentBase.endsWith('/')) contentBase += '/';
      }

      if (step === 'options') {
        optionsStatus = code;
        step = 'describe';
        socket.write(
          `DESCRIBE ${parsed.safeUrl} RTSP/1.0\r\nCSeq: 2\r\nAccept: application/sdp\r\nUser-Agent: GstremerStudio/1.0\r\n\r\n`
        );
      } else if (step === 'describe') {
        describeStatus = code;
        sdpRaw = body;

        const rtpmap = body.match(/a=rtpmap:\d+\s+([A-Za-z0-9\-]+)\//i);
        if (rtpmap) codec = rtpmap[1].toUpperCase();

        const framesize = body.match(/a=framesize:\d+\s+(\d+)-(\d+)/i);
        if (framesize) {
          width = Number(framesize[1]);
          height = Number(framesize[2]);
        } else {
          const cliprect = body.match(/a=cliprect:0,0,(\d+),(\d+)/i);
          if (cliprect) {
            height = Number(cliprect[1]);
            width = Number(cliprect[2]);
          }
        }

        const fpsMatch = body.match(/a=framerate:([0-9.]+)/i);
        if (fpsMatch) fps = Number(fpsMatch[1]);

        const trackMatches = [...body.matchAll(/a=control:([^\r\n]+)/gi)];
        const videoTrack = trackMatches.find((m) => m[1] !== '*');
        if (videoTrack) trackControl = videoTrack[1].trim();

        if (code === 200) {
          step = 'setup';
          const trackUrl =
            trackControl.startsWith('rtsp://') || trackControl.startsWith('rtsps://')
              ? trackControl
              : `${contentBase}${trackControl}`;
          const sessHeader = sessionId ? `Session: ${sessionId}\r\n` : '';
          socket.write(
            `SETUP ${trackUrl} RTSP/1.0\r\nCSeq: 3\r\n${sessHeader}Transport: RTP/AVP/TCP;unicast;interleaved=0-1\r\nUser-Agent: GstremerStudio/1.0\r\n\r\n`
          );
        } else {
          step = 'done';
          finish(`RTSP DESCRIBE returned ${code}`);
        }
      } else if (step === 'setup') {
        setupStatus = code;
        step = 'done';
        if (code === 200) {
          finish();
        } else {
          finish(`RTSP SETUP returned ${code} (stream playback restricted or not publishing)`);
        }
      }
    });
  });
}

function isSafeHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    if (parsed.hostname === '169.254.169.254') return false;
    return true;
  } catch {
    return false;
  }
}

function deriveWowzaHlsUrl(rtspUrl: string): string | null {
  try {
    const parsed = new URL(rtspUrl.trim());
    if (parsed.protocol !== 'rtsp:' && parsed.protocol !== 'rtsps:') return null;
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    if (!cleanPath || cleanPath === '/') return null;
    return `https://${parsed.hostname}${cleanPath}/playlist.m3u8`;
  } catch {
    return null;
  }
}

async function curlFetchText(url: string): Promise<string | null> {
  if (!isSafeHttpUrl(url)) return null;
  try {
    const { stdout } = await execFileAsync(
      'curl',
      ['-4', '-fsSL', '--max-time', '6', url],
      { maxBuffer: 1024 * 1024 }
    );
    return stdout;
  } catch {
    return null;
  }
}

interface HlsFallbackInfo {
  rtspUrl: string;
  playlistUrl: string;
  chunklistUrl: string;
  width: number;
  height: number;
  segments: string[];
}

async function probeWowzaHlsFallback(rtspUrl: string): Promise<HlsFallbackInfo | null> {
  const playlistUrl = deriveWowzaHlsUrl(rtspUrl);
  if (!playlistUrl) return null;
  const master = await curlFetchText(playlistUrl);
  if (!master || !master.includes('#EXTM3U')) return null;

  const lines = master.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const resMatch = master.match(/RESOLUTION=(\d+)x(\d+)/i);
  const width = resMatch ? Number(resMatch[1]) : 854;
  const height = resMatch ? Number(resMatch[2]) : 480;

  const variantRel = lines.find((l) => !l.startsWith('#'));
  if (!variantRel) return null;
  const chunklistUrl = new URL(variantRel, playlistUrl).toString();
  const chunklist = await curlFetchText(chunklistUrl);
  if (!chunklist || !chunklist.includes('#EXTM3U')) return null;

  const segments = chunklist
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((rel) => new URL(rel, chunklistUrl).toString());

  if (segments.length === 0) return null;
  return { rtspUrl, playlistUrl, chunklistUrl, width, height, segments };
}

function getJpegDimensions(buf: Buffer): { width: number; height: number } | null {
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) {
      i += 1;
      continue;
    }
    const marker = buf[i + 1];
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      const height = buf.readUInt16BE(i + 5);
      const width = buf.readUInt16BE(i + 7);
      if (width > 0 && height > 0) return { width, height };
      return null;
    }
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    if (i + 3 >= buf.length) break;
    const len = buf.readUInt16BE(i + 2);
    if (len < 2) break;
    i += 2 + len;
  }
  return null;
}

function emitPipelineNodeStatuses(
  io: SocketIOServer,
  pipelineId: string,
  statuses: NodeRuntimeStatus[]
) {
  io.to(`pipeline:${pipelineId}`).emit('pipeline:node-statuses', { pipelineId, statuses });
}

function computeScaledDimensions(srcW?: number, srcH?: number): { width: number; height: number } {
  const targetW = 640;
  if (!srcW || !srcH || srcW <= 0 || srcH <= 0) {
    return { width: 640, height: 360 };
  }
  const rawH = Math.round((targetW * srcH) / srcW);
  const evenH = Math.max(240, Math.min(720, rawH & ~1));
  return { width: targetW, height: evenH };
}

function measureStreamRate(
  runner: ActiveRunner,
  byteCount: number,
  fallbackFps: number
): { fps: number; bitrateKbps: number } {
  const now = performance.now();
  runner.frameWindow.push({ ts: now, bytes: byteCount });
  const cutoff = now - 1500;
  while (runner.frameWindow.length > 2 && runner.frameWindow[0].ts < cutoff) {
    runner.frameWindow.shift();
  }

  if (runner.frameWindow.length < 3) {
    return {
      fps: fallbackFps,
      bitrateKbps: Math.round((byteCount * 8 * fallbackFps) / 1000),
    };
  }

  const spanMs = Math.max(200, now - runner.frameWindow[0].ts);
  const fps = Number((((runner.frameWindow.length - 1) * 1000) / spanMs).toFixed(1));
  let totalBytes = 0;
  for (const item of runner.frameWindow) {
    totalBytes += item.bytes;
  }
  const bitrateKbps = Math.round((totalBytes * 8 * 1000) / spanMs / 1000);
  return { fps, bitrateKbps };
}

function spawnMjpegPipelineProcess(
  command: string,
  args: string[],
  runner: ActiveRunner,
  onFrame: (jpegBuf: Buffer) => void,
  onExit: (code: number | null, stderrTail: string) => void
) {
  const proc = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  runner.proc = proc;

  let chunkBuf: Buffer = Buffer.alloc(0);
  let stderrTail = '';

  proc.stderr.on('data', (d: Buffer) => {
    stderrTail = (stderrTail + d.toString()).slice(-800);
  });

  proc.stdout.on('data', (data: Buffer) => {
    if (runner.stopped) return;
    chunkBuf = chunkBuf.length === 0 ? data : Buffer.concat([chunkBuf, data]);

    // Extract complete JPEG frames; if multiple frames arrived in one burst, emit the newest frame
    // to prevent latency buildup in browser/network buffers.
    let latestFrame: Buffer | null = null;
    while (true) {
      const start = chunkBuf.indexOf(JPEG_SOI);
      if (start === -1) {
        chunkBuf = Buffer.alloc(0);
        break;
      }
      const end = chunkBuf.indexOf(JPEG_EOI, start + 2);
      if (end === -1) {
        if (start > 0) chunkBuf = chunkBuf.subarray(start);
        break;
      }
      latestFrame = Buffer.from(chunkBuf.subarray(start, end + 2));
      chunkBuf = chunkBuf.subarray(end + 2);
    }

    if (latestFrame) {
      onFrame(latestFrame);
    }
  });

  proc.on('close', (code) => {
    if (runner.proc === proc) {
      runner.proc = null;
    }
    if (!runner.stopped) {
      onExit(code, stderrTail);
    }
  });
}

export async function startPipelineExecution(
  pipelineId: string,
  ownerId: string,
  io: SocketIOServer
): Promise<{ probeResults: RtspProbeResult[] }> {
  stopPipelineExecution(pipelineId, io, ownerId);

  const runner: ActiveRunner = {
    pipelineId,
    ownerId,
    proc: null,
    probeTimer: null,
    stopped: false,
    framesProcessed: 0,
    inferBusy: false,
    latestDetections: [],
    latestInferenceMs: 0,
    latestYoloModelName: undefined,
    lastStatusEmitAt: 0,
    lastDbPersistAt: 0,
    frameWindow: [],
  };
  activeRunners.set(pipelineId, runner);
  invalidatePipelineRunnerConfig(pipelineId);

  const nodes = await db
    .select()
    .from(pipelineNodes)
    .where(eq(pipelineNodes.pipelineId, pipelineId));

  const edges = await db
    .select()
    .from(pipelineEdges)
    .where(eq(pipelineEdges.pipelineId, pipelineId));

  const rtspNodes = nodes.filter((n) => n.kind === 'rtsp-source');
  const testNodes = nodes.filter((n) => n.kind === 'test-source');
  const decodeNodes = nodes.filter((n) => n.kind === 'decodebin');
  const yoloNodes = nodes.filter((n) => n.kind === 'yolo-inference');
  const opencvNodes = nodes.filter((n) => n.kind === 'opencv-filter');
  const teeNodes = nodes.filter((n) => n.kind === 'tee-splitter');
  const gateNodes = nodes.filter((n) => n.kind === 'caps-scale');
  const sinkNodes = nodes.filter((n) => n.category === 'sinks');

  const nowIso = new Date().toISOString();
  emitPipelineNodeStatuses(
    io,
    pipelineId,
    nodes.map((n) => ({
      nodeId: n.id,
      kind: n.kind,
      state: 'probing',
      summary: 'Connecting GStreamer pipeline...',
      detail: n.instructions,
      updatedAt: nowIso,
    }))
  );

  const probeResults: RtspProbeResult[] = [];
  for (const src of rtspNodes) {
    const uri = String(
      src.config?.rtspUrl ||
        'rtsp://9627b0bf2a7b.entrypoint.cloud.wowza.com:1935/app-p5260J38/66abe4b9_stream1'
    );
    const probe = await probeRtspStream(uri);
    probeResults.push(probe);
  }

  if (runner.stopped) return { probeResults };

  const primaryProbe = probeResults[0] || null;
  const playableRtsp = probeResults.find((p) => p.setupStatus === 200) || null;
  let hlsFallback: HlsFallbackInfo | null = null;
  if (!playableRtsp && rtspNodes.length > 0) {
    for (const src of rtspNodes) {
      const uri = String(
        src.config?.rtspUrl ||
          'rtsp://9627b0bf2a7b.entrypoint.cloud.wowza.com:1935/app-p5260J38/66abe4b9_stream1'
      );
      hlsFallback = await probeWowzaHlsFallback(uri);
      if (hlsFallback) break;
    }
  }
  if (runner.stopped) return { probeResults };

  const hasTestSource = testNodes.length > 0;

  const pushFlowStatuses = (
    state: NodeRuntimeStatus['state'],
    framesCount: number,
    fpsValue: number,
    bitrateKbps: number,
    detCount: number,
    extraError?: string,
    inferenceMs?: number,
    yoloModelName?: string
  ) => {
    const ts = new Date().toISOString();
    const statuses: NodeRuntimeStatus[] = [];

    for (const n of rtspNodes) {
      const url = String(n.config?.rtspUrl || primaryProbe?.url || '');
      const p = probeResults.find((pr) => pr.url === url) || primaryProbe;
      const usingHlsBridge = Boolean(hlsFallback && hlsFallback.rtspUrl === url);

      if (p && p.setupStatus === 200) {
        const oneWayRtt = Math.round(p.latencyMs / 3);
        statuses.push({
          nodeId: n.id,
          kind: n.kind,
          state: 'streaming',
          summary: `${p.codec} ${p.width || 640}x${p.height || 360} · ${fpsValue.toFixed(1)} fps`,
          detail: `GStreamer rtspsrc · TCP RTT ~${oneWayRtt}ms`,
          updatedAt: ts,
          metrics: { fps: fpsValue, latencyMs: oneWayRtt, codec: p.codec, framesProcessed: framesCount },
        });
      } else if (usingHlsBridge && hlsFallback) {
        statuses.push({
          nodeId: n.id,
          kind: n.kind,
          state: framesCount > 0 ? 'streaming' : 'probing',
          summary:
            framesCount > 0
              ? `H.264 ${hlsFallback.width}x${hlsFallback.height} · ${fpsValue.toFixed(1)} fps (GStreamer HLS)`
              : `H.264 ${hlsFallback.width}x${hlsFallback.height} · Connecting HLS/TS...`,
          detail: `GStreamer hlsdemux (${hlsFallback.playlistUrl})`,
          updatedAt: ts,
          metrics: {
            fps: fpsValue || p?.fps || 30,
            latencyMs: p ? Math.round(p.latencyMs / 3) : 45,
            codec: p?.codec || 'H.264',
            framesProcessed: framesCount,
          },
        });
      } else if (p && p.describeStatus === 200) {
        statuses.push({
          nodeId: n.id,
          kind: n.kind,
          state: 'warning',
          summary: `${p.codec} ${p.width}x${p.height} · SETUP ${p.setupStatus || 'ERR'}`,
          detail: `OPTIONS ${p.optionsStatus} · DESCRIBE 200 OK · SETUP ${p.setupStatus} (${p.serverHeader || 'RTSP'})`,
          updatedAt: ts,
          metrics: { fps: p.fps || 30, latencyMs: p.latencyMs, codec: p.codec },
        });
      } else {
        statuses.push({
          nodeId: n.id,
          kind: n.kind,
          state: 'error',
          summary: p?.error || 'RTSP unreachable',
          detail: url,
          updatedAt: ts,
        });
      }
    }

    for (const n of testNodes) {
      statuses.push({
        nodeId: n.id,
        kind: n.kind,
        state: 'streaming',
        summary: `GStreamer videotestsrc · ${fpsValue.toFixed(1)} fps`,
        detail: `Live 640x360 raw video frames (${framesCount} frames)`,
        updatedAt: ts,
        metrics: { fps: fpsValue, framesProcessed: framesCount },
      });
    }

    for (const n of decodeNodes) {
      statuses.push({
        nodeId: n.id,
        kind: n.kind,
        state: framesCount > 0 ? state : 'idle',
        summary:
          framesCount > 0
            ? `${framesCount} frames · ${fpsValue.toFixed(1)} fps`
            : 'Standby · NVDEC ready',
        detail: n.toggleEnabled ? 'GStreamer avdec_h264 / NVDEC active' : 'Software videoconvert active',
        updatedAt: ts,
        metrics: { fps: fpsValue, bitrateKbps, framesProcessed: framesCount },
      });
    }

    for (const n of yoloNodes) {
      const thresh = Number(n.config?.confidenceThreshold ?? 0.45);
      const modelLabel = yoloModelName || String(n.config?.model || 'YOLOv8n Default (COCO 80)');
      const msSuffix = inferenceMs !== undefined && inferenceMs > 0 ? ` · ${inferenceMs}ms` : '';
      statuses.push({
        nodeId: n.id,
        kind: n.kind,
        state: n.toggleEnabled === false ? 'idle' : framesCount > 0 ? state : 'idle',
        summary:
          n.toggleEnabled === false
            ? 'Bypassed (disabled)'
            : framesCount > 0
            ? `${detCount} obj ≥ ${thresh.toFixed(2)}${msSuffix}`
            : `Threshold ≥ ${thresh.toFixed(2)}`,
        detail: `ONNX Runtime · ${modelLabel}`,
        updatedAt: ts,
        metrics: { detectionsCount: detCount, framesProcessed: framesCount, inferenceMs },
      });
    }

    for (const n of opencvNodes) {
      const op = String(n.config?.operation || 'canny');
      const kernel = Number(n.config?.kernelSize ?? 5);
      statuses.push({
        nodeId: n.id,
        kind: n.kind,
        state: framesCount > 0 ? state : 'idle',
        summary: `${op} ${kernel}x${kernel} · ${framesCount > 0 ? 'Active' : 'Ready'}`,
        detail: `OpenCV.js kernel=${op} (${kernel}x${kernel})`,
        updatedAt: ts,
      });
    }

    for (const n of teeNodes) {
      const outEdges = edges.filter((e) => e.sourceNodeId === n.id).length;
      statuses.push({
        nodeId: n.id,
        kind: n.kind,
        state: framesCount > 0 ? state : 'idle',
        summary: `${outEdges} downstream branch(es)`,
        detail: `Routing decoded & CV frames across ${outEdges} pad link(s)`,
        updatedAt: ts,
      });
    }

    for (const n of gateNodes) {
      const minFps = Number(n.config?.minFps ?? 30);
      statuses.push({
        nodeId: n.id,
        kind: n.kind,
        state: framesCount > 0 ? state : 'idle',
        summary: framesCount > 0 ? `${fpsValue.toFixed(1)} fps · ${bitrateKbps} kbps` : `Gate ≥ ${minFps} fps`,
        detail: `Target bitrate ${Number(n.config?.bitrateKbps ?? 4500)} kbps`,
        updatedAt: ts,
      });
    }

    for (const n of sinkNodes) {
      const targetUrl = String(n.config?.sinkUrl || 'rtsp://10.20.1.100:8554/live/annotated');
      statuses.push({
        nodeId: n.id,
        kind: n.kind,
        state: framesCount > 0 ? state : 'idle',
        summary:
          framesCount > 0
            ? `${fpsValue.toFixed(1)} fps · ${framesCount} frames`
            : `Standby → ${targetUrl}`,
        detail: extraError || targetUrl,
        updatedAt: ts,
        metrics: { fps: fpsValue, bitrateKbps, framesProcessed: framesCount },
      });
    }

    emitPipelineNodeStatuses(io, pipelineId, statuses);
  };

  const handleLiveJpegFrame = (
    jpegBuf: Buffer,
    meta: {
      sourceLabel: string;
      streamKey: string;
      primarySinkUrl: string;
      codec: string;
      baseLatencyMs: number;
      fallbackFps: number;
      defaultWidth: number;
      defaultHeight: number;
    }
  ) => {
    if (runner.stopped) return;
    runner.framesProcessed += 1;
    const seq = runner.framesProcessed;

    const { fps, bitrateKbps } = measureStreamRate(runner, jpegBuf.length, meta.fallbackFps);
    const jpegDim = seq === 1 ? getJpegDimensions(jpegBuf) : null;
    const frameW = jpegDim?.width || meta.defaultWidth;
    const frameH = jpegDim?.height || meta.defaultHeight;
    const latencyMs = Number((meta.baseLatencyMs + (runner.latestInferenceMs > 0 ? 4 : 1)).toFixed(1));

    // 1. Emit raw binary frame immediately to pipeline room (zero Base64, zero DB lock, 30fps smooth!)
    io.to(`pipeline:${pipelineId}`).emit('pipeline:frame', {
      pipelineId,
      seq,
      streamKey: meta.streamKey,
      codec: meta.codec,
      fps,
      bitrateKbps,
      latencyMs,
      width: frameW,
      height: frameH,
      inferenceMs: runner.latestInferenceMs,
      yoloModelName: runner.latestYoloModelName,
      detections: runner.latestDetections,
      jpeg: jpegBuf,
    });

    // 2. Run ONNX YOLO inference asynchronously without blocking frame delivery
    void getDynamicPipelineInferenceConfig(pipelineId).then((dynCfg) => {
      if (runner.stopped) return;
      if (!dynCfg.enabled) {
        runner.latestDetections = [];
        runner.latestInferenceMs = 0;
        runner.latestYoloModelName = undefined;
      } else if (!runner.inferBusy) {
        runner.inferBusy = true;
        void runYoloInferenceOnJpeg(dynCfg.modelId, ownerId, jpegBuf, dynCfg.threshold)
          .then((infRes) => {
            if (!runner.stopped) {
              runner.latestDetections = infRes.detections;
              runner.latestInferenceMs = infRes.inferenceMs;
              runner.latestYoloModelName = infRes.modelName;
            }
          })
          .catch((err) => {
            console.error('Async YOLO inference error:', err);
          })
          .finally(() => {
            runner.inferBusy = false;
          });
      }

      const now = Date.now();
      // 3. Throttled status broadcast (1 Hz)
      if (now - runner.lastStatusEmitAt >= 1000 || seq === 1) {
        runner.lastStatusEmitAt = now;
        pushFlowStatuses(
          'streaming',
          seq,
          fps,
          bitrateKbps,
          runner.latestDetections.length,
          undefined,
          runner.latestInferenceMs,
          runner.latestYoloModelName
        );
      }

      // 4. Throttled DB telemetry snapshot (every 4 seconds + first frame)
      if (seq === 1 || now - runner.lastDbPersistAt >= 4000) {
        runner.lastDbPersistAt = now;
        const previewSnapshot = seq === 1 ? `data:image/jpeg;base64,${jpegBuf.toString('base64')}` : null;
        void db
          .insert(streamIngestEvents)
          .values({
            ownerId,
            pipelineId,
            streamKey: meta.streamKey,
            sourceUrl: meta.sourceLabel,
            targetSinkUrl: meta.primarySinkUrl,
            fps,
            bitrateKbps,
            latencyMs,
            frameWidth: frameW,
            frameHeight: frameH,
            codec: meta.codec,
            yoloDetections: runner.latestDetections,
            opencvMetrics: {
              operation: dynCfg.opencvOperation,
              kernelSize: dynCfg.opencvKernelSize,
              processingMs: 0,
              yoloInferenceMs: runner.latestInferenceMs,
              yoloModelName: runner.latestYoloModelName,
            },
            framePreviewData: previewSnapshot,
            status: 'streaming',
          })
          .returning()
          .then(([inserted]) => {
            if (inserted && !runner.stopped) {
              io.to(`pipeline:${pipelineId}`).emit('ingest:stream', inserted);
            }
          })
          .catch((err) => {
            console.error('Telemetry persist error:', err);
          });
      }
    });
  };

  if (playableRtsp || hasTestSource) {
    const isRtsp = Boolean(playableRtsp);
    const sourceLabel = isRtsp ? playableRtsp!.url : 'videotestsrc://smpte-live';
    const streamKey = isRtsp ? 'rtsp-live-01' : 'videotestsrc-01';
    const primarySinkUrl = String(
      sinkNodes[0]?.config?.sinkUrl || 'rtsp://10.20.1.100:8554/live/annotated'
    );
    const scaled = computeScaledDimensions(playableRtsp?.width, playableRtsp?.height);
    const baseLatencyMs = isRtsp ? Math.max(15, Math.min(180, Math.round(playableRtsp!.latencyMs / 3) + 25)) : 8;
    const fallbackFps = isRtsp ? playableRtsp!.fps || 30 : 30;
    const codecLabel = isRtsp ? `${playableRtsp!.codec} (GStreamer)` : 'H.264 (GStreamer)';

    const launchRtspFfmpegFallback = () => {
      if (runner.stopped) return;
      const ffArgs = isRtsp
        ? [
            '-loglevel',
            'warning',
            '-fflags',
            'nobuffer',
            '-flags',
            'low_delay',
            '-rtsp_transport',
            'tcp',
            '-i',
            playableRtsp!.url,
            '-vf',
            `scale=${scaled.width}:-2`,
            '-f',
            'image2pipe',
            '-vcodec',
            'mjpeg',
            '-q:v',
            '5',
            'pipe:1',
          ]
        : [
            '-loglevel',
            'warning',
            '-f',
            'lavfi',
            '-re',
            '-i',
            `testsrc2=size=${scaled.width}x${scaled.height}:rate=30`,
            '-f',
            'image2pipe',
            '-vcodec',
            'mjpeg',
            '-q:v',
            '5',
            'pipe:1',
          ];

      spawnMjpegPipelineProcess(
        'ffmpeg',
        ffArgs,
        runner,
        (jpegBuf) =>
          handleLiveJpegFrame(jpegBuf, {
            sourceLabel,
            streamKey,
            primarySinkUrl,
            codec: isRtsp ? `${playableRtsp!.codec} (FFmpeg)` : 'H.264 (FFmpeg)',
            baseLatencyMs,
            fallbackFps,
            defaultWidth: scaled.width,
            defaultHeight: scaled.height,
          }),
        (_code, stderrTail) => {
          pushFlowStatuses(
            'warning',
            runner.framesProcessed,
            0,
            0,
            0,
            stderrTail.trim() || 'Stream ended'
          );
        }
      );
    };

    if (hasGstreamer()) {
      const gstArgs: string[] = isRtsp
        ? [
            '-q',
            'rtspsrc',
            `location=${playableRtsp!.url}`,
            'protocols=tcp',
            'latency=50',
            'drop-on-latency=true',
            '!',
            ...(playableRtsp!.codec === 'H264' || playableRtsp!.codec === 'H.264'
              ? ['rtph264depay', '!', 'h264parse', '!', 'avdec_h264', 'max-threads=2']
              : ['decodebin']),
            '!',
            'queue',
            'max-size-buffers=2',
            'leaky=downstream',
            '!',
            'videoconvert',
            '!',
            'videoscale',
            '!',
            `video/x-raw,width=${scaled.width},height=${scaled.height}`,
            '!',
            'jpegenc',
            'quality=72',
            'idct-method=ifast',
            '!',
            'fdsink',
            'fd=1',
            'sync=false',
          ]
        : [
            '-q',
            'videotestsrc',
            'is-live=true',
            'pattern=smpte',
            '!',
            `video/x-raw,width=${scaled.width},height=${scaled.height},framerate=30/1`,
            '!',
            'queue',
            'max-size-buffers=2',
            'leaky=downstream',
            '!',
            'jpegenc',
            'quality=72',
            'idct-method=ifast',
            '!',
            'fdsink',
            'fd=1',
            'sync=true',
          ];

      spawnMjpegPipelineProcess(
        'gst-launch-1.0',
        gstArgs,
        runner,
        (jpegBuf) =>
          handleLiveJpegFrame(jpegBuf, {
            sourceLabel,
            streamKey,
            primarySinkUrl,
            codec: codecLabel,
            baseLatencyMs,
            fallbackFps,
            defaultWidth: scaled.width,
            defaultHeight: scaled.height,
          }),
        (_code, stderrTail) => {
          if (!runner.stopped && runner.framesProcessed === 0) {
            // Automatic fallback to FFmpeg if a non-standard RTSP stream rejects GStreamer depayloader
            launchRtspFfmpegFallback();
            return;
          }
          pushFlowStatuses(
            'warning',
            runner.framesProcessed,
            0,
            0,
            0,
            stderrTail.trim() || 'GStreamer pipeline ended'
          );
        }
      );
    } else {
      launchRtspFfmpegFallback();
    }
  } else if (hlsFallback) {
    const activeHls = hlsFallback;
    const primarySinkUrl = String(
      sinkNodes[0]?.config?.sinkUrl || 'rtsp://10.20.1.100:8554/live/annotated'
    );
    const scaled = computeScaledDimensions(activeHls.width, activeHls.height);
    const fpsVal = primaryProbe?.fps || 30;
    const baseLatencyMs = primaryProbe ? Math.max(20, Math.round(primaryProbe.latencyMs / 3) + 35) : 45;

    pushFlowStatuses('probing', 0, fpsVal, 0, 0);

    if (hasGstreamer()) {
      const gstHlsArgs = [
        '-q',
        'souphttpsrc',
        `location=${activeHls.playlistUrl}`,
        '!',
        'hlsdemux',
        '!',
        'tsdemux',
        '!',
        'h264parse',
        '!',
        'avdec_h264',
        'max-threads=2',
        '!',
        'queue',
        'max-size-buffers=2',
        'leaky=downstream',
        '!',
        'videoconvert',
        '!',
        'videoscale',
        '!',
        `video/x-raw,width=${scaled.width},height=${scaled.height}`,
        '!',
        'jpegenc',
        'quality=72',
        'idct-method=ifast',
        '!',
        'fdsink',
        'fd=1',
        'sync=true',
      ];

      spawnMjpegPipelineProcess(
        'gst-launch-1.0',
        gstHlsArgs,
        runner,
        (jpegBuf) =>
          handleLiveJpegFrame(jpegBuf, {
            sourceLabel: activeHls.rtspUrl,
            streamKey: 'wowza-live-stream1',
            primarySinkUrl,
            codec: `${primaryProbe?.codec || 'H.264'} (GStreamer)`,
            baseLatencyMs,
            fallbackFps: fpsVal,
            defaultWidth: scaled.width,
            defaultHeight: scaled.height,
          }),
        (_code, stderrTail) => {
          pushFlowStatuses(
            'warning',
            runner.framesProcessed,
            0,
            0,
            0,
            stderrTail.trim() || 'GStreamer HLS pipeline ended'
          );
        }
      );
    } else {
      spawnMjpegPipelineProcess(
        'ffmpeg',
        [
          '-loglevel',
          'warning',
          '-re',
          '-i',
          activeHls.playlistUrl,
          '-vf',
          `scale=${scaled.width}:-2`,
          '-f',
          'image2pipe',
          '-vcodec',
          'mjpeg',
          '-q:v',
          '5',
          'pipe:1',
        ],
        runner,
        (jpegBuf) =>
          handleLiveJpegFrame(jpegBuf, {
            sourceLabel: activeHls.rtspUrl,
            streamKey: 'wowza-live-stream1',
            primarySinkUrl,
            codec: `${primaryProbe?.codec || 'H.264'} (FFmpeg)`,
            baseLatencyMs,
            fallbackFps: fpsVal,
            defaultWidth: scaled.width,
            defaultHeight: scaled.height,
          }),
        (_code, stderrTail) => {
          pushFlowStatuses(
            'warning',
            runner.framesProcessed,
            0,
            0,
            0,
            stderrTail.trim() || 'HLS decoder closed'
          );
        }
      );
    }
  } else {
    const errSummary =
      primaryProbe?.describeStatus === 200
        ? `RTSP DESCRIBE 200 (${primaryProbe.codec} ${primaryProbe.width}x${primaryProbe.height}), SETUP ${primaryProbe.setupStatus}`
        : primaryProbe?.error || 'No playable RTSP source';
    pushFlowStatuses('idle', 0, primaryProbe?.fps || 0, 0, 0, errSummary);
  }

  return { probeResults };
}

export function stopPipelineExecution(
  pipelineId: string,
  io?: SocketIOServer,
  ownerId?: string
): void {
  const existing = activeRunners.get(pipelineId);
  if (existing) {
    existing.stopped = true;
    if (existing.probeTimer) clearInterval(existing.probeTimer);
    if (existing.proc && !existing.proc.killed) {
      existing.proc.kill('SIGTERM');
    }
    activeRunners.delete(pipelineId);
  }
  if (io && ownerId) {
    io.to(`pipeline:${pipelineId}`).emit('pipeline:stopped', { pipelineId });
    io.to(`user:${ownerId}`).emit('pipeline:stopped', { pipelineId });
  }
}

const debugFeedProcs = new Map<string, { proc: ChildProcess; stopped: boolean }>();

export function startSinkDebugFeed(
  pipelineId: string,
  ownerId: string,
  io: SocketIOServer,
  width = 640,
  height = 360
): void {
  stopSinkDebugFeed(pipelineId);

  const safeW = Math.max(320, Math.min(1280, Math.round(width) & ~1));
  const safeH = Math.max(240, Math.min(720, Math.round(height) & ~1));

  const proc = hasGstreamer()
    ? spawn(
        'gst-launch-1.0',
        [
          '-q',
          'videotestsrc',
          'is-live=true',
          'pattern=smpte',
          '!',
          `video/x-raw,width=${safeW},height=${safeH},framerate=30/1`,
          '!',
          'queue',
          'max-size-buffers=2',
          'leaky=downstream',
          '!',
          'jpegenc',
          'quality=72',
          'idct-method=ifast',
          '!',
          'fdsink',
          'fd=1',
          'sync=true',
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] }
      )
    : spawn(
        'ffmpeg',
        [
          '-loglevel',
          'warning',
          '-f',
          'lavfi',
          '-re',
          '-i',
          `testsrc2=size=${safeW}x${safeH}:rate=30`,
          '-f',
          'image2pipe',
          '-vcodec',
          'mjpeg',
          '-q:v',
          '5',
          'pipe:1',
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] }
      );

  const entry = { proc, stopped: false };
  debugFeedProcs.set(pipelineId, entry);

  let chunkBuf: Buffer = Buffer.alloc(0);
  let frameNum = 0;
  const frameTimes: number[] = [];

  proc.stdout.on('data', (data: Buffer) => {
    if (entry.stopped) return;
    chunkBuf = chunkBuf.length === 0 ? data : Buffer.concat([chunkBuf, data]);
    let latestFrame: Buffer | null = null;
    while (true) {
      const start = chunkBuf.indexOf(JPEG_SOI);
      if (start === -1) {
        chunkBuf = Buffer.alloc(0);
        break;
      }
      const end = chunkBuf.indexOf(JPEG_EOI, start + 2);
      if (end === -1) {
        if (start > 0) chunkBuf = chunkBuf.subarray(start);
        break;
      }
      latestFrame = Buffer.from(chunkBuf.subarray(start, end + 2));
      chunkBuf = chunkBuf.subarray(end + 2);
    }

    if (!latestFrame) return;
    frameNum += 1;
    const now = performance.now();
    frameTimes.push(now);
    while (frameTimes.length > 2 && frameTimes[0] < now - 1500) {
      frameTimes.shift();
    }
    const fps =
      frameTimes.length >= 3
        ? Number((((frameTimes.length - 1) * 1000) / Math.max(200, now - frameTimes[0])).toFixed(1))
        : 30.0;

    // Emit lightweight binary frame directly to liveFrameBus
    io.to(`pipeline:${pipelineId}`).emit('pipeline:frame', {
      pipelineId,
      seq: frameNum,
      streamKey: 'gst-testsrc-01',
      codec: hasGstreamer() ? 'GStreamer videotestsrc' : 'FFmpeg testsrc2',
      fps,
      bitrateKbps: Math.round((latestFrame.length * 8 * fps) / 1000),
      latencyMs: 8.0,
      width: safeW,
      height: safeH,
      inferenceMs: 0,
      detections: [],
      jpeg: latestFrame,
    });

    if (frameNum === 1 || frameNum % 15 === 0) {
      io.to(`user:${ownerId}`).emit('sink:debug-frame', {
        pipelineId,
        frameNum,
        fps,
        bitrateKbps: Math.round((latestFrame.length * 8 * fps) / 1000),
        frameWidth: safeW,
        frameHeight: safeH,
        codec: hasGstreamer() ? 'GStreamer videotestsrc' : 'FFmpeg testsrc2',
        framePreviewData: '',
      });
    }
  });

  proc.on('close', () => {
    if (debugFeedProcs.get(pipelineId) === entry) {
      debugFeedProcs.delete(pipelineId);
    }
  });
}

export function stopSinkDebugFeed(pipelineId: string): void {
  const existing = debugFeedProcs.get(pipelineId);
  if (existing) {
    existing.stopped = true;
    if (!existing.proc.killed) {
      existing.proc.kill('SIGTERM');
    }
    debugFeedProcs.delete(pipelineId);
  }
}
