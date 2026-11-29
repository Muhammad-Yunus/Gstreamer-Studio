import type { YoloDetection } from '../types/pipeline.ts';

export interface LiveBinaryFramePacket {
  pipelineId: string;
  seq: number;
  streamKey: string;
  codec: string;
  fps: number;
  bitrateKbps: number;
  latencyMs: number;
  width: number;
  height: number;
  inferenceMs: number;
  yoloModelName?: string;
  detections: YoloDetection[];
  jpeg: ArrayBuffer | Uint8Array;
}

export interface DecodedLiveFrame {
  meta: Omit<LiveBinaryFramePacket, 'jpeg'>;
  bitmap: ImageBitmap;
  receivedAt: number;
}

type FrameListener = (frame: DecodedLiveFrame) => void;

interface ChannelState {
  pendingPacket: LiveBinaryFramePacket | null;
  decoding: boolean;
  latest: DecodedLiveFrame | null;
  listeners: Set<FrameListener>;
}

const channels = new Map<string, ChannelState>();

function getChannel(pipelineId: string): ChannelState {
  let ch = channels.get(pipelineId);
  if (!ch) {
    ch = {
      pendingPacket: null,
      decoding: false,
      latest: null,
      listeners: new Set(),
    };
    channels.set(pipelineId, ch);
  }
  return ch;
}

async function pumpDecode(pipelineId: string, ch: ChannelState): Promise<void> {
  if (ch.decoding) return;
  ch.decoding = true;

  try {
    while (ch.pendingPacket) {
      const packet = ch.pendingPacket;
      ch.pendingPacket = null;

      try {
        const bytes =
          packet.jpeg instanceof Uint8Array ? packet.jpeg : new Uint8Array(packet.jpeg);
        const blob = new Blob([bytes as unknown as BlobPart], { type: 'image/jpeg' });
        const bitmap = await createImageBitmap(blob);

        const prevBitmap = ch.latest?.bitmap;
        const decoded: DecodedLiveFrame = {
          meta: {
            pipelineId: packet.pipelineId,
            seq: packet.seq,
            streamKey: packet.streamKey,
            codec: packet.codec,
            fps: packet.fps,
            bitrateKbps: packet.bitrateKbps,
            latencyMs: packet.latencyMs,
            width: packet.width || bitmap.width,
            height: packet.height || bitmap.height,
            inferenceMs: packet.inferenceMs,
            yoloModelName: packet.yoloModelName,
            detections: packet.detections || [],
          },
          bitmap,
          receivedAt: performance.now(),
        };

        ch.latest = decoded;

        for (const listener of ch.listeners) {
          try {
            listener(decoded);
          } catch {
            // Keep other canvas subscribers rendering smoothly
          }
        }

        if (prevBitmap && prevBitmap !== bitmap) {
          prevBitmap.close();
        }
      } catch {
        // Ignore malformed partial JPEG packet
      }
    }
  } finally {
    ch.decoding = false;
    if (ch.pendingPacket) {
      void pumpDecode(pipelineId, ch);
    }
  }
}

export function publishLiveBinaryFrame(packet: LiveBinaryFramePacket): void {
  const ch = getChannel(packet.pipelineId);
  // Overwrite any un-decoded stale frame so latency never builds up
  ch.pendingPacket = packet;
  if (!ch.decoding) {
    void pumpDecode(packet.pipelineId, ch);
  }
}

export function subscribeLiveFrames(
  pipelineId: string,
  listener: FrameListener
): () => void {
  const ch = getChannel(pipelineId);
  ch.listeners.add(listener);
  if (ch.latest) {
    try {
      listener(ch.latest);
    } catch {
      // Ignore
    }
  }
  return () => {
    ch.listeners.delete(listener);
  };
}

export function getLatestLiveFrame(pipelineId: string): DecodedLiveFrame | null {
  return channels.get(pipelineId)?.latest || null;
}

export function clearLiveFrames(pipelineId?: string): void {
  if (pipelineId) {
    const ch = channels.get(pipelineId);
    if (ch) {
      ch.pendingPacket = null;
      ch.latest?.bitmap.close();
      ch.latest = null;
    }
    return;
  }
  for (const ch of channels.values()) {
    ch.pendingPacket = null;
    ch.latest?.bitmap.close();
    ch.latest = null;
  }
}
