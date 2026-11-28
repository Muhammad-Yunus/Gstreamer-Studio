/**
 * External Ingest Simulator Script for GstremerStudio
 *
 * Sends real HTTP POST payloads to /api/ingest/stream authenticated with x-api-key.
 * Usage:
 *   npx tsx scripts/simulate-ingest.ts --api-key=gs_live_xxx --url=http://localhost:3000
 */

const args = process.argv.slice(2);
function getArg(name: string, fallback = ''): string {
  const prefix = `--${name}=`;
  const match = args.find((a) => a.startsWith(prefix));
  return match ? match.slice(prefix.length) : fallback;
}

const API_KEY = getArg('api-key', process.env.INGEST_API_KEY || '');
const BASE_URL = getArg('url', process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '');
const INTERVAL_MS = Number(getArg('interval', '1500'));
const PIPELINE_ID = getArg('pipeline-id', '');

if (!API_KEY) {
  console.error('Error: Missing API key. Pass --api-key=gs_live_... or set INGEST_API_KEY.');
  process.exit(1);
}

const STREAMS = [
  {
    streamKey: 'wowza-stream1',
    sourceUrl: 'rtsp://9627b0bf2a7b.entrypoint.cloud.wowza.com:1935/app-p5260J38/66abe4b9_stream1',
    targetSinkUrl: 'rtsp://10.20.1.100:8554/live/annotated',
    codec: 'H.264',
    width: 864,
    height: 480,
  },
  {
    streamKey: 'cam-loading-bay-02',
    sourceUrl: 'rtsp://10.20.1.46:554/stream1',
    targetSinkUrl: 'rtsp://10.20.1.101:8554/live/cv-edges',
    codec: 'H.265',
    width: 2560,
    height: 1440,
  },
  {
    streamKey: 'cam-perimeter-03',
    sourceUrl: 'rtsp://10.20.1.47:554/main',
    targetSinkUrl: 'rtsp://10.20.1.102:8554/archive/main',
    codec: 'H.264',
    width: 1920,
    height: 1080,
  },
];

let tick = 0;

function generateSvgPreviewDataUri(streamKey: string, step: number): string {
  const boxX = 60 + Math.round(Math.sin(step * 0.45) * 40 + 40);
  const boxY = 55 + Math.round(Math.cos(step * 0.3) * 18 + 18);
  const carX = 210 - Math.round(Math.sin(step * 0.35) * 35);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="384" height="216" viewBox="0 0 384 216">
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0%" stop-color="#1e293b"/>
        <stop offset="100%" stop-color="#0f172a"/>
      </linearGradient>
    </defs>
    <rect width="384" height="216" fill="url(#bg)"/>
    <path d="M0 155 L384 142 L384 216 L0 216 Z" fill="#334155" opacity="0.6"/>
    <line x1="0" y1="168" x2="384" y2="158" stroke="#94a3b8" stroke-dasharray="10 8" stroke-width="2" opacity="0.45"/>
    <rect x="${boxX}" y="${boxY}" width="38" height="74" rx="6" fill="#64748b"/>
    <circle cx="${boxX + 19}" cy="${boxY - 8}" r="10" fill="#cbd5e1"/>
    <rect x="${carX}" y="96" width="96" height="46" rx="8" fill="#475569"/>
    <rect x="${carX + 12}" y="102" width="44" height="18" rx="3" fill="#94a3b8" opacity="0.6"/>
    <circle cx="${carX + 20}" cy="144" r="10" fill="#0f172a" stroke="#cbd5e1" stroke-width="2"/>
    <circle cx="${carX + 76}" cy="144" r="10" fill="#0f172a" stroke="#cbd5e1" stroke-width="2"/>
    <text x="14" y="24" fill="#e2e8f0" font-family="monospace" font-size="11">${streamKey} #${step}</text>
  </svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

async function sendTick() {
  const stream = STREAMS[tick % STREAMS.length];
  tick += 1;

  const phase = tick * 0.45;
  const personX = Number((0.18 + (Math.sin(phase) + 1) * 0.11).toFixed(3));
  const vehicleX = Number((0.52 - Math.sin(tick * 0.35) * 0.08).toFixed(3));

  const payload = {
    ...(PIPELINE_ID ? { pipelineId: PIPELINE_ID } : {}),
    streamKey: stream.streamKey,
    sourceUrl: stream.sourceUrl,
    targetSinkUrl: stream.targetSinkUrl,
    fps: Number((29.4 + Math.random() * 0.8).toFixed(2)),
    bitrateKbps: Math.round(4100 + Math.random() * 900),
    latencyMs: Number((34 + Math.random() * 22).toFixed(1)),
    frameWidth: stream.width,
    frameHeight: stream.height,
    codec: stream.codec,
    status: 'streaming',
    yoloDetections: [
      {
        label: 'person',
        confidence: Number((0.84 + Math.random() * 0.13).toFixed(2)),
        bbox: [personX, 0.25, 0.12, 0.38],
      },
      {
        label: 'forklift',
        confidence: Number((0.76 + Math.random() * 0.18).toFixed(2)),
        bbox: [vehicleX, 0.44, 0.25, 0.24],
      },
    ],
    opencvMetrics: {
      operation: tick % 2 === 0 ? 'canny' : 'sobel',
      edgeDensity: Number((0.14 + Math.random() * 0.12).toFixed(3)),
      motionScore: Number((0.28 + Math.random() * 0.35).toFixed(3)),
      kernelSize: 5,
      roiCount: 2,
      processingMs: Number((4.2 + Math.random() * 3.1).toFixed(2)),
    },
    framePreviewData: generateSvgPreviewDataUri(stream.streamKey, tick),
  };

  try {
    const res = await fetch(`${BASE_URL}/api/ingest/stream`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': API_KEY,
      },
      body: JSON.stringify(payload),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      console.error(`[${res.status}] Ingest rejected:`, data);
      return;
    }
    console.log(
      `[OK] #${tick} ${stream.streamKey} -> ${payload.fps} fps | ${payload.bitrateKbps} kbps | ${payload.yoloDetections.length} YOLO boxes`
    );
  } catch (err) {
    console.error('Ingest request error:', (err as Error).message);
  }
}

console.log(`Starting GstremerStudio external ingest simulator -> ${BASE_URL}/api/ingest/stream`);
void sendTick();
setInterval(() => {
  void sendTick();
}, INTERVAL_MS);
