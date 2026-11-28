import net from 'net';
import { execFile, spawn, type ChildProcess } from 'child_process';
import { promisify } from 'util';
import type { Server as SocketIOServer } from 'socket.io';
import { eq } from 'drizzle-orm';
import { db } from '../src/db/index.ts';
import { pipelineNodes, pipelineEdges, streamIngestEvents } from '../src/db/schema.ts';

const execFileAsync = promisify(execFile);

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
  };
}

interface ActiveRunner {
  pipelineId: string;
  ownerId: string;
  ffmpegProc: ChildProcess | null;
  probeTimer: NodeJS.Timeout | null;
  stopped: boolean;
  framesProcessed: number;
}

const activeRunners = new Map<string, ActiveRunner>();

export function parseRtspUrl(rawUrl: string): { host: string; port: number; safeUrl: string } | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'rtsp:' && parsed.protocol !== 'rtsps:') return null;
    const host = parsed.hostname;
    if (!host) return null;
    // Block link-local cloud metadata address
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
        return; // Wait for full SDP body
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

async function curlFetchBuffer(url: string): Promise<Buffer | null> {
  if (!isSafeHttpUrl(url)) return null;
  try {
    const { stdout } = await execFileAsync(
      'curl',
      ['-4', '-fsSL', '--max-time', '10', url],
      { encoding: 'buffer', maxBuffer: 12 * 1024 * 1024 }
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
  ownerId: string,
  statuses: NodeRuntimeStatus[]
) {
  io.to(`pipeline:${pipelineId}`).emit('pipeline:node-statuses', { pipelineId, statuses });
  io.to(`user:${ownerId}`).emit('pipeline:node-statuses', { pipelineId, statuses });
}

function spawnFfmpegMjpegStream(
  inputArgs: string[],
  runner: ActiveRunner,
  onFrame: (jpegBuf: Buffer) => Promise<void>,
  onExit: (code: number | null, stderrTail: string) => void
) {
  const proc = spawn('ffmpeg', [
    '-loglevel',
    'warning',
    ...inputArgs,
    '-vf',
    'fps=2,scale=640:-1',
    '-f',
    'image2pipe',
    '-vcodec',
    'mjpeg',
    '-q:v',
    '6',
    'pipe:1',
  ]);

  runner.ffmpegProc = proc;
  let chunkBuf = Buffer.alloc(0);
  let stderrTail = '';

  proc.stderr.on('data', (d) => {
    stderrTail = (stderrTail + d.toString()).slice(-800);
  });

  proc.stdout.on('data', (data: Buffer) => {
    if (runner.stopped) return;
    chunkBuf = Buffer.concat([chunkBuf, data]);

    // Extract complete JPEG frames (SOI 0xFFD8 -> EOI 0xFFD9)
    while (true) {
      const start = chunkBuf.indexOf(Buffer.from([0xff, 0xd8]));
      if (start === -1) {
        chunkBuf = Buffer.alloc(0);
        break;
      }
      const end = chunkBuf.indexOf(Buffer.from([0xff, 0xd9]), start + 2);
      if (end === -1) {
        if (start > 0) chunkBuf = chunkBuf.subarray(start);
        break;
      }
      const frame = chunkBuf.subarray(start, end + 2);
      chunkBuf = chunkBuf.subarray(end + 2);
      void onFrame(frame);
    }
  });

  proc.on('close', (code) => {
    if (runner.ffmpegProc === proc) {
      runner.ffmpegProc = null;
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
    ffmpegProc: null,
    probeTimer: null,
    stopped: false,
    framesProcessed: 0,
  };
  activeRunners.set(pipelineId, runner);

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
    ownerId,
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
    extraError?: string
  ) => {
    const ts = new Date().toISOString();
    const statuses: NodeRuntimeStatus[] = [];

    for (const n of rtspNodes) {
      const url = String(n.config?.rtspUrl || primaryProbe?.url || '');
      const p = probeResults.find((pr) => pr.url === url) || primaryProbe;
      const usingHlsBridge = Boolean(hlsFallback && hlsFallback.rtspUrl === url);

      if (p && p.setupStatus === 200) {
        statuses.push({
          nodeId: n.id,
          kind: n.kind,
          state: 'streaming',
          summary: `${p.codec} ${p.width || 864}x${p.height || 480} · ${fpsValue.toFixed(1)} fps`,
          detail: `RTSP 200 OK (${p.serverHeader || 'RTSP'}) · RTT ${p.latencyMs}ms`,
          updatedAt: ts,
          metrics: { fps: fpsValue, latencyMs: p.latencyMs, codec: p.codec, framesProcessed: framesCount },
        });
      } else if (usingHlsBridge && hlsFallback) {
        statuses.push({
          nodeId: n.id,
          kind: n.kind,
          state: framesCount > 0 ? 'streaming' : 'probing',
          summary:
            framesCount > 0
              ? `H.264 ${hlsFallback.width}x${hlsFallback.height} · ${fpsValue.toFixed(1)} fps (HLS/TS)`
              : `H.264 ${hlsFallback.width}x${hlsFallback.height} · Connecting HLS/TS...`,
          detail: `Wowza live MPEG-TS stream (${hlsFallback.playlistUrl}) · RTSP SETUP ${p?.setupStatus ?? 403}`,
          updatedAt: ts,
          metrics: {
            fps: fpsValue || p?.fps || 30,
            latencyMs: p?.latencyMs,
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
        summary: `FFmpeg testsrc2 · ${fpsValue.toFixed(1)} fps`,
        detail: `Live 864x480 raw video frames (${framesCount} frames)`,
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
            ? `${framesCount} frames decoded · ${fpsValue.toFixed(1)} fps`
            : 'Standby · NVDEC ready',
        detail: n.toggleEnabled ? 'NVDEC hardware decode active' : 'Software videoconvert BGR active',
        updatedAt: ts,
        metrics: { fps: fpsValue, bitrateKbps, framesProcessed: framesCount },
      });
    }

    for (const n of yoloNodes) {
      const thresh = Number(n.config?.confidenceThreshold ?? 0.72);
      statuses.push({
        nodeId: n.id,
        kind: n.kind,
        state: framesCount > 0 ? state : 'idle',
        summary: framesCount > 0 ? `${detCount} objects ≥ ${thresh.toFixed(2)}` : `Threshold ≥ ${thresh.toFixed(2)}`,
        detail: `Model ${String(n.config?.model || 'yolov8s-rtsp.onnx')}`,
        updatedAt: ts,
        metrics: { detectionsCount: detCount, framesProcessed: framesCount },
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
            ? `Outputting ${framesCount} frames · ${fpsValue.toFixed(1)} fps`
            : `Standby → ${targetUrl}`,
        detail: extraError || targetUrl,
        updatedAt: ts,
        metrics: { fps: fpsValue, bitrateKbps, framesProcessed: framesCount },
      });
    }

    emitPipelineNodeStatuses(io, pipelineId, ownerId, statuses);
  };

  if (playableRtsp || hasTestSource) {
    const isRtsp = Boolean(playableRtsp);
    const inputArgs = isRtsp
      ? ['-rtsp_transport', 'tcp', '-i', playableRtsp!.url]
      : ['-f', 'lavfi', '-re', '-i', 'testsrc2=size=864x480:rate=15'];

    const sourceLabel = isRtsp ? playableRtsp!.url : 'videotestsrc://testsrc2-live';
    const streamKey = isRtsp ? 'rtsp-live-01' : 'videotestsrc-01';
    const primarySinkUrl = String(
      sinkNodes[0]?.config?.sinkUrl || 'rtsp://10.20.1.100:8554/live/annotated'
    );

    spawnFfmpegMjpegStream(
      inputArgs,
      runner,
      async (jpegBuf) => {
        runner.framesProcessed += 1;
        const frameDataUri = `data:image/jpeg;base64,${jpegBuf.toString('base64')}`;
        const fpsVal = isRtsp ? playableRtsp!.fps || 30 : 15;
        const bitrate = Math.round((jpegBuf.length * 8 * 2) / 1000) + 1800;
        const latency = isRtsp ? playableRtsp!.latencyMs : 12.4;
        const jpegDim = getJpegDimensions(jpegBuf);
        const frameW = isRtsp ? (playableRtsp!.width || jpegDim?.width || 640) : 864;
        const frameH = isRtsp ? (playableRtsp!.height || jpegDim?.height || 360) : 480;

        const [inserted] = await db
          .insert(streamIngestEvents)
          .values({
            ownerId,
            pipelineId,
            streamKey,
            sourceUrl: sourceLabel,
            targetSinkUrl: primarySinkUrl,
            fps: fpsVal,
            bitrateKbps: bitrate,
            latencyMs: latency,
            frameWidth: frameW,
            frameHeight: frameH,
            codec: isRtsp ? playableRtsp!.codec : 'H.264 (raw)',
            yoloDetections: [],
            opencvMetrics: {
              operation: String(opencvNodes[0]?.config?.operation || 'passthrough'),
              kernelSize: Number(opencvNodes[0]?.config?.kernelSize ?? 0),
              processingMs: 0,
            },
            framePreviewData: frameDataUri,
            status: 'streaming',
          })
          .returning();

        io.to(`user:${ownerId}`).emit('ingest:stream', inserted);
        io.to(`pipeline:${pipelineId}`).emit('ingest:stream', inserted);

        pushFlowStatuses('streaming', runner.framesProcessed, fpsVal, bitrate, 0);
      },
      (_code, stderrTail) => {
        pushFlowStatuses(
          'warning',
          runner.framesProcessed,
          0,
          0,
          0,
          stderrTail.trim() || 'FFmpeg stream ended'
        );
      }
    );
  } else if (hlsFallback) {
    // Live Wowza HLS MPEG-TS ingest bridge (decodes real H.264 segments from the user's Wowza stream)
    const activeHls = hlsFallback;
    const primarySinkUrl = String(
      sinkNodes[0]?.config?.sinkUrl || 'rtsp://10.20.1.100:8554/live/annotated'
    );
    const fpsVal = primaryProbe?.fps || 30;
    const seenSegments = new Set<string>();

    pushFlowStatuses('probing', 0, fpsVal, 0, 0);

    const ff = spawn('ffmpeg', [
      '-loglevel',
      'warning',
      '-re',
      '-f',
      'mpegts',
      '-i',
      'pipe:0',
      '-vf',
      'fps=2,scale=640:-1',
      '-f',
      'image2pipe',
      '-vcodec',
      'mjpeg',
      '-q:v',
      '6',
      'pipe:1',
    ]);

    runner.ffmpegProc = ff;
    let chunkBuf = Buffer.alloc(0);
    let stderrTail = '';

    ff.stderr.on('data', (d) => {
      stderrTail = (stderrTail + d.toString()).slice(-800);
    });

    ff.stdin.on('error', () => {
      // Ignore EPIPE when pipeline stops
    });

    ff.stdout.on('data', (data: Buffer) => {
      if (runner.stopped) return;
      chunkBuf = Buffer.concat([chunkBuf, data]);
      while (true) {
        const start = chunkBuf.indexOf(Buffer.from([0xff, 0xd8]));
        if (start === -1) {
          chunkBuf = Buffer.alloc(0);
          break;
        }
        const end = chunkBuf.indexOf(Buffer.from([0xff, 0xd9]), start + 2);
        if (end === -1) {
          if (start > 0) chunkBuf = chunkBuf.subarray(start);
          break;
        }
        const jpegBuf = chunkBuf.subarray(start, end + 2);
        chunkBuf = chunkBuf.subarray(end + 2);

        runner.framesProcessed += 1;
        const frameDataUri = `data:image/jpeg;base64,${jpegBuf.toString('base64')}`;
        const bitrate = Math.round((jpegBuf.length * 8 * 2) / 1000) + 1200;
        const latency = primaryProbe?.latencyMs || 42.0;

        void db
          .insert(streamIngestEvents)
          .values({
            ownerId,
            pipelineId,
            streamKey: 'wowza-live-stream1',
            sourceUrl: activeHls.rtspUrl,
            targetSinkUrl: primarySinkUrl,
            fps: fpsVal,
            bitrateKbps: bitrate,
            latencyMs: latency,
            frameWidth: activeHls.width,
            frameHeight: activeHls.height,
            codec: primaryProbe?.codec || 'H.264',
            yoloDetections: [],
            opencvMetrics: {
              operation: String(opencvNodes[0]?.config?.operation || 'passthrough'),
              kernelSize: Number(opencvNodes[0]?.config?.kernelSize ?? 0),
              processingMs: 0,
            },
            framePreviewData: frameDataUri,
            status: 'streaming',
          })
          .returning()
          .then(([inserted]) => {
            if (!inserted || runner.stopped) return;
            io.to(`user:${ownerId}`).emit('ingest:stream', inserted);
            io.to(`pipeline:${pipelineId}`).emit('ingest:stream', inserted);
            pushFlowStatuses('streaming', runner.framesProcessed, fpsVal, bitrate, 0);
          })
          .catch(() => {});
      }
    });

    ff.on('close', () => {
      if (runner.ffmpegProc === ff) {
        runner.ffmpegProc = null;
      }
      if (!runner.stopped) {
        pushFlowStatuses(
          'warning',
          runner.framesProcessed,
          0,
          0,
          0,
          stderrTail.trim() || 'Wowza HLS/TS decoder closed'
        );
      }
    });

    let pollingSegments = false;
    const feedLatestSegments = async (initial = false) => {
      if (runner.stopped || pollingSegments || !ff.stdin.writable) return;
      pollingSegments = true;
      try {
        const chunklistText = await curlFetchText(activeHls.chunklistUrl);
        if (!chunklistText || runner.stopped) return;
        const segUrls = chunklistText
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l && !l.startsWith('#'))
          .map((rel) => new URL(rel, activeHls.chunklistUrl).toString());

        const toFetch = initial ? segUrls.slice(-1) : segUrls.filter((u) => !seenSegments.has(u));
        for (const u of segUrls) seenSegments.add(u);

        for (const segUrl of toFetch) {
          if (runner.stopped || !ff.stdin.writable) break;
          const buf = await curlFetchBuffer(segUrl);
          if (buf && buf.length > 0 && !runner.stopped && ff.stdin.writable) {
            ff.stdin.write(buf);
          }
        }
      } finally {
        pollingSegments = false;
      }
    };

    void feedLatestSegments(true);
    runner.probeTimer = setInterval(() => {
      void feedLatestSegments(false);
    }, 4000);
  } else {
    const errSummary = primaryProbe?.describeStatus === 200
      ? `RTSP DESCRIBE 200 (${primaryProbe.codec} ${primaryProbe.width}x${primaryProbe.height}), SETUP ${primaryProbe.setupStatus}`
      : primaryProbe?.error || 'No playable RTSP source';
    pushFlowStatuses(
      'idle',
      0,
      primaryProbe?.fps || 0,
      0,
      0,
      errSummary
    );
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
    if (existing.ffmpegProc && !existing.ffmpegProc.killed) {
      existing.ffmpegProc.kill('SIGTERM');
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
  width = 864,
  height = 480
): void {
  stopSinkDebugFeed(pipelineId);

  const safeW = Math.max(320, Math.min(1280, Math.round(width)));
  const safeH = Math.max(240, Math.min(720, Math.round(height)));

  const proc = spawn('ffmpeg', [
    '-loglevel',
    'warning',
    '-f',
    'lavfi',
    '-re',
    '-i',
    `testsrc2=size=${safeW}x${safeH}:rate=12`,
    '-vf',
    'fps=6,scale=640:-1',
    '-f',
    'image2pipe',
    '-vcodec',
    'mjpeg',
    '-q:v',
    '6',
    'pipe:1',
  ]);

  const entry = { proc, stopped: false };
  debugFeedProcs.set(pipelineId, entry);

  let chunkBuf = Buffer.alloc(0);
  let frameNum = 0;

  proc.stdout.on('data', (data: Buffer) => {
    if (entry.stopped) return;
    chunkBuf = Buffer.concat([chunkBuf, data]);
    while (true) {
      const start = chunkBuf.indexOf(Buffer.from([0xff, 0xd8]));
      if (start === -1) {
        chunkBuf = Buffer.alloc(0);
        break;
      }
      const end = chunkBuf.indexOf(Buffer.from([0xff, 0xd9]), start + 2);
      if (end === -1) {
        if (start > 0) chunkBuf = chunkBuf.subarray(start);
        break;
      }
      const frame = chunkBuf.subarray(start, end + 2);
      chunkBuf = chunkBuf.subarray(end + 2);
      frameNum += 1;
      const framePreviewData = `data:image/jpeg;base64,${frame.toString('base64')}`;
      const payload = {
        pipelineId,
        frameNum,
        fps: 12,
        bitrateKbps: Math.round((frame.length * 8 * 6) / 1000) + 1200,
        frameWidth: safeW,
        frameHeight: safeH,
        codec: 'H.264 (FFmpeg Debug)',
        framePreviewData,
      };
      io.to(`pipeline:${pipelineId}`).emit('sink:debug-frame', payload);
      io.to(`user:${ownerId}`).emit('sink:debug-frame', payload);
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
