<div align="center">

<img src="public/gstreamer-logo.png" alt="GstremerStudio Logo" width="84" />

# GstremerStudio

**Visual Node-Based GStreamer 1.22 Pipeline Studio for Multi-Stream RTSP Ingestion, ONNX YOLOv8 Inference, OpenCV.js Vision, and Multi-Sink Streaming**

<p>
  <img src="https://img.shields.io/badge/React-19-149eca?style=for-the-badge&logo=react&logoColor=white" alt="React 19" />
  <img src="https://img.shields.io/badge/TypeScript-5%2F7-3178c6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/GStreamer-1.22-f26522?style=for-the-badge&logo=linux&logoColor=white" alt="GStreamer 1.22" />
  <img src="https://img.shields.io/badge/ONNX%20Runtime-YOLOv8n-005ced?style=for-the-badge&logo=onnx&logoColor=white" alt="ONNX Runtime YOLOv8n" />
  <img src="https://img.shields.io/badge/Express%20%2B%20Socket.IO-Live%20WS-010101?style=for-the-badge&logo=socket.io&logoColor=white" alt="Express & Socket.IO" />
  <img src="https://img.shields.io/badge/PostgreSQL-Drizzle%20ORM-4169e1?style=for-the-badge&logo=postgresql&logoColor=white" alt="PostgreSQL & Drizzle ORM" />
  <img src="https://img.shields.io/badge/Tailwind%20CSS-v4-06b6d4?style=for-the-badge&logo=tailwindcss&logoColor=white" alt="Tailwind CSS v4" />
</p>

</div>

---

<p align="center">
  <img src="docs/Screenshot-2026-11-29-171309.png" alt="GstremerStudio — Visual Pipeline Canvas with Tee Splitter, YOLOv8 Inference, OpenCV Filter, AI Assistant, and Live Sink Preview" width="100%" />
</p>

<table>
  <tr>
    <td align="center" width="33%">
      <img src="docs/topology-matrix-cli-export.png" alt="Graph Matrix & gst-launch-1.0 CLI Export" width="100%" />
      <br />
      <sub><strong>Graph Matrix &amp; CLI Export</strong> — Live <code>gst-launch-1.0</code> pipeline builder &amp; stage matrix</sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/yolo-opencv-vision-monitor.png" alt="OpenCV.js Kernel & ONNX YOLOv8n Detection Stage" width="100%" />
      <br />
      <sub><strong>Vision &amp; YOLO Monitor</strong> — Real-time ONNX YOLOv8n boxes &amp; OpenCV.js kernels</sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/ingest-api-keys-stream.png" alt="Ingest API Keys & External Stream Telemetry" width="100%" />
      <br />
      <sub><strong>Ingest API &amp; Keys</strong> — Scoped <code>x-api-key</code> workers &amp; Socket.IO ingest telemetry</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="33%">
      <img src="docs/sink-debug-video-window.png" alt="RTSP Output Sink Debug Video Window" width="100%" />
      <br />
      <sub><strong>Sink Debug Video Window</strong> — Decoded passthrough vs. raw source frame inspection</sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/ai-pipeline-assistant-chat.png" alt="AI Pipeline Assistant Chat" width="100%" />
      <br />
      <sub><strong>AI Pipeline Assistant</strong> — Natural-language node &amp; edge wiring into existing graphs</sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/multi-rtsp-yolo-pipeline.png" alt="Multi-RTSP Retail Source & YOLO Inference Flow" width="100%" />
      <br />
      <sub><strong>Multi-RTSP &amp; YOLO Flow</strong> — Graph-aware branching with live FPS &amp; bitrate telemetry</sub>
    </td>
  </tr>
</table>

<br />

<div align="center">

### Watch Demo Video

<a href="https://www.youtube.com/watch?v=0GJ8gCFMRsA" target="_blank" rel="noopener noreferrer">
  <img src="https://img.youtube.com/vi/0GJ8gCFMRsA/maxresdefault.jpg" alt="GstremerStudio Demo Video on YouTube" width="760" />
</a>

<br />

<a href="https://www.youtube.com/watch?v=0GJ8gCFMRsA" target="_blank" rel="noopener noreferrer">
  <img src="https://img.shields.io/badge/Watch%20Demo%20on%20YouTube-FF0000?style=for-the-badge&logo=youtube&logoColor=white" alt="Watch Demo on YouTube" />
</a>

</div>

---

## Project Structure

```text
.
├── docs/                                # Documentation screenshots referenced by README.md
│   ├── Screenshot-2026-11-29-171309.png
│   ├── ai-pipeline-assistant-chat.png
│   ├── ingest-api-keys-stream.png
│   ├── multi-rtsp-yolo-pipeline.png
│   ├── sink-debug-video-window.png
│   ├── topology-matrix-cli-export.png
│   └── yolo-opencv-vision-monitor.png
├── models/
│   ├── default/
│   │   └── yolov8n.onnx                 # Default pre-seeded YOLOv8n ONNX detection model
│   └── custom/                          # User-uploaded ONNX models validated at upload time
├── public/
│   └── gstreamer-logo.png               # Tracked GStreamer emblem & favicon asset
├── scripts/
│   └── simulate-ingest.ts               # External HTTP telemetry ingest simulator CLI
├── server/
│   ├── aiPipelineAssistant.ts           # Gemini + OpenAI-compatible graph-aware pipeline planner
│   ├── auth.ts                          # JWT session cookies & x-api-key ingest authentication
│   ├── defaultPipeline.ts               # Starter RTSP -> Decode -> YOLO -> OpenCV -> Sink graph
│   ├── gstreamerBuilder.ts              # Graph-to-gst-launch-1.0 CLI compiler
│   ├── pipelineRunner.ts                # GStreamer 1.22 / FFmpeg frame pump & async YOLO scheduler
│   └── yoloEngine.ts                    # ONNX Runtime session cache, tensor validator & NMS decoder
├── src/
│   ├── components/
│   │   ├── AiPipelineChat.tsx           # Floating AI chat assistant for live canvas editing
│   │   ├── AuthScreen.tsx               # Operator login & bootstrap registration UI
│   │   ├── IngestApiView.tsx            # API key management & external ingest docs/stream log
│   │   ├── IsometricIcons.tsx           # Node glyphs & white GStreamer logo emblem
│   │   ├── LeftPalette.tsx              # Draggable GStreamer sources, CV/logic & sink catalog
│   │   ├── PipelineCanvas.tsx           # Zoomable SVG-edge & node-card workflow editor
│   │   ├── RightInspector.tsx           # Node config, ONNX model uploader & live sink preview
│   │   ├── SinkDebugWindow.tsx          # Modal live video inspector (passthrough vs. raw)
│   │   ├── TopologyMatrixView.tsx       # Compiled gst-launch-1.0 export & stage matrix view
│   │   └── VisionMonitorView.tsx        # OpenCV.js kernel filter & YOLO detection monitor
│   ├── db/
│   │   ├── index.ts                     # PostgreSQL connection pool & schema initialization
│   │   └── schema.ts                    # Drizzle ORM tables in schema `gstremer_studio`
│   ├── lib/
│   │   ├── liveFrameBus.ts              # Lock-free binary frame bus (createImageBitmap + rAF)
│   │   ├── opencvProcessor.ts           # Browser OpenCV-style kernel filters (Canny/Sobel/Blur)
│   │   ├── paletteTemplates.ts          # Node templates, caps presets & default configs
│   │   └── pipelineGraph.ts             # Graph traversal helpers & upstream source matching
│   ├── types/
│   │   └── pipeline.ts                  # Shared TypeScript interfaces for nodes, edges & telemetry
│   ├── App.tsx                          # Top-level workspace state, Socket.IO sync & routing
│   ├── index.css                        # Tailwind CSS v4 studio styling
│   └── main.tsx                         # React 19 entry point
├── drizzle.config.ts                    # Drizzle Kit configuration (`gstremer_studio` schema)
├── index.html                           # Vite HTML shell & metadata
├── metadata.json                        # App manifest & capabilities
├── package.json                         # Dependencies & build/dev/db scripts
├── server.ts                            # Unified Express HTTP + Socket.IO + Vite/dist server
├── tsconfig.json                        # TypeScript configuration
└── vite.config.ts                       # Vite + Tailwind v4 plugin configuration
```

---

## Apps & System Architecture

```mermaid
flowchart LR
    subgraph Client["React 19 Studio (Browser)"]
        Canvas["PipelineCanvas & RightInspector"]
        Monitor["VisionMonitorView & SinkDebugWindow"]
        AIUI["AiPipelineChat"]
        Bus["liveFrameBus (createImageBitmap + rAF)"]
        CV["opencvProcessor (Canny / Sobel / Gaussian / Threshold)"]
        Canvas --> Bus
        Monitor --> Bus
        Bus --> CV
    end

    subgraph Server["Express + Socket.IO Server (server.ts :3000)"]
        API["REST API (/api/pipelines, /api/models, /api/ingest)"]
        WS["Socket.IO Gateway (pipeline:* & user:* rooms)"]
        AIPlanner["aiPipelineAssistant (Gemini + OpenAI-compatible fallback)"]
    end

    subgraph Media["Media & Vision Runtime"]
        GST["GStreamer 1.22 (gst-launch-1.0 multipart JPEG)"]
        FFMPEG["FFmpeg Fallback Decoder"]
        ONNX["ONNX Runtime (yolov8n.onnx / custom ONNX)"]
        GST -->|"Multipart JPEG @ 30fps"| Runner["pipelineRunner.ts"]
        FFMPEG -.->|"Fallback"| Runner
        Runner -->|"Async latest-frame queue"| ONNX
    end

    subgraph Storage["PostgreSQL (gstremer_studio)"]
        DB[("users, api_keys, pipelines,\npipeline_nodes, pipeline_edges,\nyolo_models, stream_ingest_events")]
    end

    Client <-->|"HTTP JSON + Multipart ONNX"| API
    Client <-->|"Binary JPEG (pipeline:frame) + Events"| WS
    AIUI --> API --> AIPlanner
    Runner -->|"Binary Buffer + Detections"| WS
    API <--> DB
    External["External Edge Workers / CLI"] -->|"POST /api/ingest/stream (x-api-key)"| API
```

### Architectural Highlights

- **Real GStreamer 1.22 Pipeline Execution (`server/pipelineRunner.ts`)**: Spawns native `gst-launch-1.0` pipelines (`rtspsrc` / `uridecodebin` / `videotestsrc` -> `decodebin` -> `videoconvert` -> `videoscale` -> `jpegenc` -> `multipartmux` -> `fdsink`) with automatic FFmpeg fallback when needed, streaming live binary JPEG frames up to ~30 FPS without blocking DB writes.
- **Zero-Flicker Frame Bus (`src/lib/liveFrameBus.ts`)**: Uses `createImageBitmap()` and `requestAnimationFrame` on HTML5 `<canvas>` surfaces across node previews, the Right Inspector, the Vision Monitor, and the Sink Debug Window to prevent `<img>` base64 decode flicker.
- **Decoupled ONNX Runtime YOLOv8 Engine (`server/yoloEngine.ts`)**: Runs asynchronous object detection on the latest frame using `onnxruntime-node` (`models/default/yolov8n.onnx` preloaded), plus a custom ONNX uploader (`POST /api/models/upload`) that validates tensor input shapes (`NCHW` `[1,3,H,W]`) and output layouts (`[1,4+C,N]` / `[1,N,4+C]` / `[1,N,6]`) before saving.
- **Graph-Aware AI Pipeline Assistant (`server/aiPipelineAssistant.ts`)**: Generates and wires nodes directly onto the existing active workflow (splicing inline stages cleanly or branching via `Tee Splitter`), using `@google/genai` with automatic fallback to any OpenAI-compatible endpoint (`AI_BASE_URL`, `AI_SECRET`, `AI_MODEL`).
- **Dual Auth & External Worker Ingest (`server/auth.ts`)**: Operators sign in via HttpOnly JWT cookies (`requireUserAuth`), while external edge GStreamer workers push real-time FPS, bitrate, YOLO detections, and OpenCV metrics over `POST /api/ingest/stream` using scoped `x-api-key` tokens.

---

## Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend UI** | React 19, TypeScript, Vite 8, Tailwind CSS v4, Lucide Icons, Motion |
| **Real-Time Transport** | Socket.IO 4.8 (binary `Buffer` frame delivery + room-scoped graph sync) |
| **Media Execution** | GStreamer 1.22 (`gst-launch-1.0`, `gst-libav`, `gst-plugins-base/good/bad`), FFmpeg |
| **Computer Vision** | ONNX Runtime (`onnxruntime-node`), YOLOv8n (`yolov8n.onnx`), `jpeg-js`, HTML5 Canvas / OpenCV kernels |
| **AI Assistant** | Google GenAI SDK (`@google/genai`), OpenAI-compatible Chat Completions fallback |
| **Backend & Auth** | Node.js, Express 4, Zod validation, Multer (ONNX upload), JWT (`jsonwebtoken`), `crypto` API key hashing |
| **Database & ORM** | PostgreSQL (`pg`), Drizzle ORM (`drizzle-orm`), Drizzle Kit (`drizzle-kit`), schema `gstremer_studio` |

---

## How to Build

### 1. System Prerequisites

- **Node.js** `20+` and **npm**
- **PostgreSQL** `15+`
- **GStreamer 1.22** CLI & plugins (plus **FFmpeg** fallback):

```bash
# Ubuntu / Debian
sudo apt-get update && sudo apt-get install -y \
  gstreamer1.0-tools \
  gstreamer1.0-plugins-base \
  gstreamer1.0-plugins-good \
  gstreamer1.0-plugins-bad \
  gstreamer1.0-libav \
  ffmpeg
```

### 2. Configure Environment Variables

Copy `.env.example` to `.env` and fill in your database, auth secret, and AI provider credentials:

```bash
cp .env.example .env
```

| Variable | Description |
| :--- | :--- |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, `DB_SSL` | PostgreSQL connection settings (uses schema `gstremer_studio`) |
| `JWT_SECRET` | Secret key for signing operator session cookies |
| `APP_PORT` | HTTP / Socket.IO server port (default: `3000`) |
| `APP_URL` | Public base URL displayed in External Ingest cURL snippets |
| `GEMINI_API_KEY` | Primary API key for AI Pipeline Assistant (`@google/genai`) |
| `AI_BASE_URL`, `AI_SECRET`, `AI_MODEL` | Optional OpenAI-compatible fallback endpoint, bearer token, and model ID |

### 3. Install, Migrate & Build

```bash
# 1. Install npm dependencies
npm install

# 2. Push Drizzle schema (`gstremer_studio`) to PostgreSQL
npm run db:push

# 3. Type-check and compile the production frontend bundle (dist/)
npm run lint
npm run build
```

For local hot-reload development (`tsx server.ts` mounting Vite middleware on port `3000`):

```bash
npm run dev
```

---

## How to Deploy

### Production Server Startup

`GstremerStudio` serves both the compiled Vite bundle (`dist/`) and the Express + Socket.IO API from a single process on `0.0.0.0:${APP_PORT:-3000}`:

```bash
# 1. Ensure production env vars are exported or present in .env
export NODE_ENV=production
export APP_PORT=3000

# 2. Apply database schema migrations
npm run db:push

# 3. Build client assets into dist/
npm run build

# 4. Launch production server
npm start
```

### Deployment Checklist

- **Runtime Binaries**: Ensure `gst-launch-1.0` and `ffmpeg` are available in `$PATH` inside your container or VM image so RTSP/URI pipelines execute natively.
- **Model Storage**: Keep `models/default/yolov8n.onnx` bundled with the deployment and ensure `models/custom/` is writable (mount a persistent volume if keeping uploaded custom ONNX models across restarts).
- **WebSockets / Reverse Proxy**: If deploying behind Nginx, Caddy, or a cloud load balancer, enable WebSocket upgrades for `/socket.io` so live frame streaming (`pipeline:frame`) and graph sync connect without fallback throttling.
- **External Edge Ingest**: Generate a scoped `x-api-key` in the **Ingest API** tab and stream telemetry from remote GStreamer workers via `POST /api/ingest/stream` or test immediately with:

```bash
npx tsx scripts/simulate-ingest.ts --api-key=gs_live_YOUR_API_KEY --url=https://your-domain.example
```
