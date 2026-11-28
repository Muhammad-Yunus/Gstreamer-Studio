import { db } from '../src/db/index.ts';
import { pipelines, pipelineNodes, pipelineEdges } from '../src/db/schema.ts';

export async function createDefaultPipelineForUser(userId: string, name = 'Live RTSP inference') {
  const [pipeline] = await db
    .insert(pipelines)
    .values({
      ownerId: userId,
      name,
      folder: 'GStreamer pipeline',
      description: 'Multi-RTSP ingestion with YOLO object inference, OpenCV.js vision processing, and multi-sink RTSP output.',
      isRunning: true,
    })
    .returning();

  const [sourceNode, decodeNode, yoloNode, opencvNode, teeNode, gateNode, sinkNode] = await db
    .insert(pipelineNodes)
    .values([
      {
        pipelineId: pipeline.id,
        kind: 'rtsp-source',
        category: 'sources',
        title: 'RTSP Source stream',
        subtitle: 'Wowza H.264 · 864x480',
        instructions: 'rtspsrc location=rtsp://9627b0bf2a7b.entrypoint.cloud.wowza.com:1935/app-p5260J38/66abe4b9_stream1 latency=100 ! rtph264depay ! h264parse',
        x: 248,
        y: 34,
        width: 220,
        toggleEnabled: true,
        isLocked: false,
        variant: 'hero-source',
        config: {
          rtspUrl: 'rtsp://9627b0bf2a7b.entrypoint.cloud.wowza.com:1935/app-p5260J38/66abe4b9_stream1',
          latencyMs: 100,
          protocols: 'tcp',
          streamsCount: 1,
        },
        actions: [
          {
            id: 'src-1',
            title: 'Wowza Cloud RTSP Stream 1',
            detail: 'rtsp://9627b0bf2a7b.entrypoint.cloud.wowza.com:1935/app-p5260J38/66abe4b9_stream1',
            endpoint: 'rtsp://9627b0bf2a7b.entrypoint.cloud.wowza.com:1935/app-p5260J38/66abe4b9_stream1',
          },
        ],
      },
      {
        pipelineId: pipeline.id,
        kind: 'decodebin',
        category: 'processing',
        title: 'GStreamer Decodebin',
        subtitle: 'Waiting external ingest',
        instructions: 'nvv4l2decoder ! nvvideoconvert ! video/x-raw(memory:NVMM),format=NV12',
        x: 238,
        y: 204,
        width: 240,
        toggleLabel: 'Hardware NVDEC',
        toggleEnabled: true,
        isLocked: false,
        variant: 'toggle-card',
        config: {
          nvdec: true,
          outputFormat: 'NV12',
        },
        actions: [
          {
            id: 'dec-1',
            title: 'Dynamic pad auto-plug',
            detail: 'Selects H.264 / H.265 / AV1 hardware decoder caps automatically.',
          },
        ],
      },
      {
        pipelineId: pipeline.id,
        kind: 'yolo-inference',
        category: 'processing',
        title: 'YOLO v8 Inference',
        subtitle: 'Person + Vehicle · 0.72',
        instructions: 'nvinfer config-file-path=yolov8s-rtsp.onnx threshold=0.72 ! nvdsosd',
        x: 68,
        y: 368,
        width: 224,
        toggleEnabled: true,
        isLocked: false,
        variant: 'branch-card',
        config: {
          model: 'yolov8s-rtsp.onnx',
          confidenceThreshold: 0.72,
          classes: ['person', 'forklift', 'truck', 'helmet'],
        },
        actions: [
          {
            id: 'yolo-1',
            title: 'Bounding box OSD overlay',
            detail: 'Draws real-time class labels and confidence scores on outgoing video frames.',
          },
        ],
      },
      {
        pipelineId: pipeline.id,
        kind: 'opencv-filter',
        category: 'processing',
        title: 'OpenCV.js Vision',
        subtitle: 'Canny + Motion ROI',
        instructions: 'opencvfilter op=canny kernel=5 ! videoconvert',
        x: 416,
        y: 368,
        width: 224,
        toggleEnabled: true,
        isLocked: false,
        variant: 'branch-card',
        config: {
          operation: 'canny',
          kernelSize: 5,
          threshold1: 60,
          threshold2: 140,
          roiTracking: true,
        },
        actions: [
          {
            id: 'cv-1',
            title: 'Canny edge & motion contour',
            detail: 'Runs browser-side OpenCV.js Sobel/Canny kernel analysis on live ingested frames.',
          },
        ],
      },
      {
        pipelineId: pipeline.id,
        kind: 'tee-splitter',
        category: 'processing',
        title: 'Multi-Stream Tee',
        subtitle: 'RTSP + WebRTC',
        instructions: 'Refer to active YOLO bounding boxes and OpenCV ROI masks when routing low-latency RTSP & WebRTC sub-streams to edge sinks.',
        x: 96,
        y: 492,
        width: 224,
        toggleEnabled: true,
        isLocked: false,
        variant: 'branch-card',
        config: {
          branchMode: 'parallel-queue',
          leakyQueue: 'downstream',
        },
        actions: [
          {
            id: 'tee-1',
            title: 'Add RTSP target branch',
            detail: 'Routes annotated NV12/BGR buffer into rtspclientsink queue.',
          },
          {
            id: 'tee-2',
            title: 'Add WebRTC peer fanout',
            detail: 'Low-latency (<180ms) H.264 stream mirror for browser monitoring.',
          },
        ],
      },
      {
        pipelineId: pipeline.id,
        kind: 'caps-scale',
        category: 'processing',
        title: 'Bitrate & Caps gate',
        subtitle: 'FPS ≥ 30 · 4.5 Mbps',
        instructions: 'videorate ! video/x-raw,framerate=30/1 ! x264enc tune=zerolatency bitrate=4500',
        x: 392,
        y: 492,
        width: 216,
        toggleEnabled: true,
        isLocked: false,
        variant: 'branch-card',
        config: {
          minFps: 30,
          bitrateKbps: 4500,
          codec: 'H.264',
        },
        actions: [
          {
            id: 'gate-1',
            title: 'Adaptive bitrate clamp',
            detail: 'Maintains constant 30fps cadence and drops stale buffered frames.',
          },
        ],
      },
      {
        pipelineId: pipeline.id,
        kind: 'rtsp-sink',
        category: 'sinks',
        title: 'Multi-RTSP Sink',
        subtitle: 'rtspclientsink · 3 targets',
        instructions: 'rtspclientsink location=rtsp://10.20.1.100:8554/live/annotated protocols=tcp',
        x: 244,
        y: 626,
        width: 228,
        toggleEnabled: true,
        isLocked: false,
        variant: 'sink-card',
        config: {
          sinkUrl: 'rtsp://10.20.1.100:8554/live/annotated',
          protocols: 'tcp',
          targets: [
            'rtsp://10.20.1.100:8554/live/annotated',
            'rtsp://10.20.1.101:8554/live/cv-edges',
            'rtsp://10.20.1.102:8554/archive/main',
          ],
        },
        actions: [
          {
            id: 'sink-1',
            title: 'Primary RTSP MediaMTX',
            detail: 'rtsp://10.20.1.100:8554/live/annotated',
            endpoint: 'rtsp://10.20.1.100:8554/live/annotated',
          },
          {
            id: 'sink-2',
            title: 'Secondary CV Edge Output',
            detail: 'rtsp://10.20.1.101:8554/live/cv-edges',
            endpoint: 'rtsp://10.20.1.101:8554/live/cv-edges',
          },
        ],
      },
    ])
    .returning();

  const edges = await db
    .insert(pipelineEdges)
    .values([
      { pipelineId: pipeline.id, sourceNodeId: sourceNode.id, targetNodeId: decodeNode.id },
      { pipelineId: pipeline.id, sourceNodeId: decodeNode.id, targetNodeId: yoloNode.id },
      { pipelineId: pipeline.id, sourceNodeId: decodeNode.id, targetNodeId: opencvNode.id },
      { pipelineId: pipeline.id, sourceNodeId: yoloNode.id, targetNodeId: teeNode.id },
      { pipelineId: pipeline.id, sourceNodeId: opencvNode.id, targetNodeId: gateNode.id },
      { pipelineId: pipeline.id, sourceNodeId: teeNode.id, targetNodeId: sinkNode.id },
      { pipelineId: pipeline.id, sourceNodeId: gateNode.id, targetNodeId: sinkNode.id },
    ])
    .returning();

  return {
    pipeline,
    nodes: [sourceNode, decodeNode, yoloNode, opencvNode, teeNode, gateNode, sinkNode],
    edges,
  };
}
