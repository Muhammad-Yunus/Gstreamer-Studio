import type { NodePaletteTemplate } from '../types/pipeline.ts';

export const PALETTE_CATEGORIES: Array<{
  id: 'sources' | 'processing' | 'sinks';
  label: string;
  items: NodePaletteTemplate[];
}> = [
  {
    id: 'sources',
    label: 'SOURCES',
    items: [
      {
        kind: 'rtsp-source',
        category: 'sources',
        label: 'RTSP Source',
        defaultTitle: 'RTSP Camera Ingest',
        defaultSubtitle: 'Wowza H.264 · 864x480',
        defaultInstructions: 'rtspsrc location=rtsp://9627b0bf2a7b.entrypoint.cloud.wowza.com:1935/app-p5260J38/66abe4b9_stream1 latency=100 ! rtph264depay ! h264parse',
        variant: 'hero-source',
        defaultConfig: {
          rtspUrl: 'rtsp://9627b0bf2a7b.entrypoint.cloud.wowza.com:1935/app-p5260J38/66abe4b9_stream1',
          latencyMs: 100,
          protocols: 'tcp',
        },
        defaultActions: [
          {
            id: 'rtsp-src-1',
            title: 'Wowza Cloud RTSP Stream',
            detail: 'TCP interleaved RTP transport with 100ms jitterbuffer latency.',
            endpoint: 'rtsp://9627b0bf2a7b.entrypoint.cloud.wowza.com:1935/app-p5260J38/66abe4b9_stream1',
          },
        ],
      },
      {
        kind: 'file-source',
        category: 'sources',
        label: 'File / URI',
        defaultTitle: 'Media File Source',
        defaultSubtitle: 'MKV / MP4 demux',
        defaultInstructions: 'filesrc location=/media/streams/input.mp4 ! qtdemux ! h264parse',
        variant: 'branch-card',
        defaultConfig: {
          uri: '/media/streams/input.mp4',
        },
        defaultActions: [
          {
            id: 'file-1',
            title: 'Loop media source',
            detail: 'Replays local container file on EOS for continuous validation.',
          },
        ],
      },
      {
        kind: 'webrtc-source',
        category: 'sources',
        label: 'WebRTC / SRT',
        defaultTitle: 'SRT / WebRTC Ingest',
        defaultSubtitle: 'Low-latency < 150ms',
        defaultInstructions: 'srtsrc uri=srt://0.0.0.0:9000 mode=listener ! tsdemux ! h264parse',
        variant: 'branch-card',
        defaultConfig: {
          signalingUrl: 'wss://edge-webrtc.local/stream',
        },
        defaultActions: [],
      },
      {
        kind: 'test-source',
        category: 'sources',
        label: 'Test Pattern',
        defaultTitle: 'Test Video Source',
        defaultSubtitle: '1080p · 30 fps',
        defaultInstructions: 'videotestsrc is-live=true pattern=ball ! video/x-raw,width=1920,height=1080,framerate=30/1',
        variant: 'branch-card',
        defaultConfig: {
          pattern: 'ball',
          fps: 30,
        },
        defaultActions: [],
      },
    ],
  },
  {
    id: 'processing',
    label: 'CV & LOGIC',
    items: [
      {
        kind: 'yolo-inference',
        category: 'processing',
        label: 'YOLO Inference',
        defaultTitle: 'YOLO v8 Inference',
        defaultSubtitle: 'YOLOv8n COCO · 0.45',
        defaultInstructions: 'nvinfer config-file-path=yolov8n.onnx threshold=0.45 ! nvdsosd',
        variant: 'branch-card',
        defaultConfig: {
          model: 'YOLOv8n Default (COCO 80)',
          confidenceThreshold: 0.45,
          classes: ['person', 'car', 'bottle', 'chair'],
        },
        defaultActions: [
          {
            id: 'yolo-osd',
            title: 'Bounding box OSD overlay',
            detail: 'Draws class labels and confidence scores onto downstream video frames.',
          },
        ],
      },
      {
        kind: 'opencv-filter',
        category: 'processing',
        label: 'OpenCV.js Vision',
        defaultTitle: 'OpenCV.js Vision',
        defaultSubtitle: 'Canny + Motion ROI',
        defaultInstructions: 'opencvfilter op=canny kernel=5 ! videoconvert',
        variant: 'branch-card',
        defaultConfig: {
          operation: 'canny',
          kernelSize: 5,
          roiTracking: true,
        },
        defaultActions: [
          {
            id: 'cv-edge',
            title: 'Canny edge & ROI mask',
            detail: 'Executes OpenCV.js edge and contour extraction on ingested frames.',
          },
        ],
      },
      {
        kind: 'decodebin',
        category: 'processing',
        label: 'Decodebin',
        defaultTitle: 'GStreamer Decodebin',
        defaultSubtitle: 'H.264 / H.265 auto-plug',
        defaultInstructions: 'nvv4l2decoder ! nvvideoconvert ! video/x-raw(memory:NVMM),format=NV12',
        variant: 'toggle-card',
        toggleLabel: 'Hardware NVDEC',
        defaultConfig: {
          nvdec: true,
        },
        defaultActions: [],
      },
      {
        kind: 'tee-splitter',
        category: 'processing',
        label: 'Tee Splitter',
        defaultTitle: 'Multi-Stream Tee',
        defaultSubtitle: 'Parallel queue fanout',
        defaultInstructions: 'tee name=stream_tee ! queue leaky=downstream',
        variant: 'branch-card',
        defaultConfig: {
          branchMode: 'parallel-queue',
        },
        defaultActions: [
          {
            id: 'tee-q',
            title: 'Add downstream queue',
            detail: 'Isolates thread boundaries per sink branch.',
          },
        ],
      },
    ],
  },
  {
    id: 'sinks',
    label: 'SINKS',
    items: [
      {
        kind: 'rtsp-sink',
        category: 'sinks',
        label: 'RTSP Sink',
        defaultTitle: 'Multi-RTSP Sink',
        defaultSubtitle: 'rtspclientsink · TCP',
        defaultInstructions: 'rtspclientsink location=rtsp://10.20.1.100:8554/live/annotated protocols=tcp',
        variant: 'sink-card',
        defaultConfig: {
          sinkUrl: 'rtsp://10.20.1.100:8554/live/annotated',
          protocols: 'tcp',
        },
        defaultActions: [
          {
            id: 'sink-rtsp-1',
            title: 'Primary RTSP MediaMTX',
            detail: 'rtsp://10.20.1.100:8554/live/annotated',
            endpoint: 'rtsp://10.20.1.100:8554/live/annotated',
          },
        ],
      },
      {
        kind: 'hls-sink',
        category: 'sinks',
        label: 'HLS / DASH',
        defaultTitle: 'HLS Segment Sink',
        defaultSubtitle: '2s CMAF segments',
        defaultInstructions: 'hlssink2 playlist-location=/var/www/hls/master.m3u8 target-duration=2',
        variant: 'sink-card',
        defaultConfig: {
          playlistPath: '/var/www/hls/master.m3u8',
        },
        defaultActions: [],
      },
      {
        kind: 'mp4-sink',
        category: 'sinks',
        label: 'MP4 Archive',
        defaultTitle: 'SplitMux Recorder',
        defaultSubtitle: '60s rolling MP4',
        defaultInstructions: 'splitmuxsink location=/recordings/cam_%05d.mp4 max-size-time=60000000000',
        variant: 'sink-card',
        defaultConfig: {
          outputPath: '/recordings/cam_%05d.mp4',
        },
        defaultActions: [],
      },
      {
        kind: 'webhook-sink',
        category: 'sinks',
        label: 'WS Telemetry',
        defaultTitle: 'Appsink Telemetry',
        defaultSubtitle: 'Socket.IO JSON emit',
        defaultInstructions: 'appsink name=telemetry_sink emit-signals=true max-buffers=4 drop=true',
        variant: 'sink-card',
        defaultConfig: {
          emitDetections: true,
        },
        defaultActions: [],
      },
    ],
  },
];

export const ALL_TEMPLATES: NodePaletteTemplate[] = PALETTE_CATEGORIES.flatMap((c) => c.items);
