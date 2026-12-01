import type { ControlMessage } from "./types";

export const MAGIC_VIDEO_CHUNK = 0x01;
export const MAGIC_FILE_CHUNK = 0x02;
export const MAGIC_JSON_CONTROL = 0x03;
export const MAGIC_AUDIO_FRAME = 0x04;

const VIDEO_HEADER_LEN = 19;
const FILE_HEADER_LEN = 25;
const AUDIO_HEADER_LEN = 11;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export interface AssembledFrame {
  frameId: number;
  monitorIdx: number;
  encoding: number;
  width: number;
  height: number;
  x: number;
  y: number;
  bytes: Uint8Array;
}

export interface DecodedFileChunk {
  fileIdHex: string;
  offset: number;
  payload: Uint8Array;
}

export interface AudioFramePacket {
  seq: number;
  sampleRate: number;
  channels: number;
  encoding: number;
  payload: Uint8Array;
}

export type DecodedPacket =
  | {
      kind: "video_chunk";
      frameId: number;
      chunkIdx: number;
      totalChunks: number;
      monitorIdx: number;
      encoding: number;
      width: number;
      height: number;
      x: number;
      y: number;
      payload: Uint8Array;
    }
  | {
      kind: "file_chunk";
      chunk: DecodedFileChunk;
    }
  | {
      kind: "control";
      message: ControlMessage;
    }
  | {
      kind: "audio_frame";
      audio: AudioFramePacket;
    };

export function encodeJsonControl(msg: ControlMessage): Uint8Array {
  const jsonBytes = textEncoder.encode(JSON.stringify(msg));
  const out = new Uint8Array(1 + jsonBytes.length);
  out[0] = MAGIC_JSON_CONTROL;
  out.set(jsonBytes, 1);
  return out;
}

export function encodeFileChunk(
  fileIdBytes: Uint8Array,
  offset: number,
  payload: Uint8Array
): Uint8Array {
  const out = new Uint8Array(FILE_HEADER_LEN + payload.length);
  out[0] = MAGIC_FILE_CHUNK;
  out.set(fileIdBytes.subarray(0, 16), 1);
  const view = new DataView(out.buffer);
  view.setBigUint64(17, BigInt(offset), false);
  out.set(payload, FILE_HEADER_LEN);
  return out;
}

export function uuidToBytes16(hexOrUuid: string): Uint8Array {
  const clean = hexOrUuid.replace(/-/g, "").slice(0, 32).padEnd(32, "0");
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return bytes;
}

export function bytes16ToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function decodePacket(data: Uint8Array): DecodedPacket | null {
  if (data.length < 1) return null;
  const magic = data[0];
  if (magic === MAGIC_VIDEO_CHUNK) {
    if (data.length < VIDEO_HEADER_LEN) return null;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    return {
      kind: "video_chunk",
      frameId: view.getUint32(1, false),
      chunkIdx: view.getUint16(5, false),
      totalChunks: view.getUint16(7, false),
      monitorIdx: data[9],
      encoding: data[10],
      width: view.getUint16(11, false),
      height: view.getUint16(13, false),
      x: view.getUint16(15, false),
      y: view.getUint16(17, false),
      payload: data.subarray(VIDEO_HEADER_LEN),
    };
  }
  if (magic === MAGIC_FILE_CHUNK) {
    if (data.length < FILE_HEADER_LEN) return null;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const fileIdHex = bytes16ToHex(data.subarray(1, 17));
    const offset = Number(view.getBigUint64(17, false));
    return {
      kind: "file_chunk",
      chunk: {
        fileIdHex,
        offset,
        payload: data.subarray(FILE_HEADER_LEN),
      },
    };
  }
  if (magic === MAGIC_JSON_CONTROL) {
    try {
      const jsonStr = textDecoder.decode(data.subarray(1));
      const message = JSON.parse(jsonStr) as ControlMessage;
      return { kind: "control", message };
    } catch {
      return null;
    }
  }
  if (magic === MAGIC_AUDIO_FRAME) {
    if (data.length < AUDIO_HEADER_LEN) return null;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    return {
      kind: "audio_frame",
      audio: {
        seq: view.getUint32(1, false),
        sampleRate: view.getUint32(5, false),
        channels: data[9],
        encoding: data[10],
        payload: data.subarray(AUDIO_HEADER_LEN),
      },
    };
  }
  return null;
}

export function wrapRelayFrame(sessionId: string, packet: Uint8Array): Uint8Array {
  const sidBytes = textEncoder.encode(sessionId);
  const out = new Uint8Array(1 + sidBytes.length + packet.length);
  out[0] = sidBytes.length;
  out.set(sidBytes, 1);
  out.set(packet, 1 + sidBytes.length);
  return out;
}

export function unwrapRelayFrame(
  data: Uint8Array
): { sessionId: string; packet: Uint8Array } | null {
  if (data.length < 2) return null;
  const sidLen = data[0];
  if (data.length <= 1 + sidLen) return null;
  const sessionId = textDecoder.decode(data.subarray(1, 1 + sidLen));
  return {
    sessionId,
    packet: data.subarray(1 + sidLen),
  };
}

interface PendingFrame {
  frameId: number;
  monitorIdx: number;
  encoding: number;
  width: number;
  height: number;
  x: number;
  y: number;
  totalChunks: number;
  receivedCount: number;
  createdAt: number;
  chunks: Array<Uint8Array | null>;
}

/** Reassembles chunked video frames without prematurely evicting in-flight keyframes. */
export class FrameAssembler {
  private pending = new Map<number, PendingFrame>();
  private lastCompletedId = 0;

  pushChunk(
    pkt: Extract<DecodedPacket, { kind: "video_chunk" }>
  ): AssembledFrame | null {
    const inFlight = this.pending.has(pkt.frameId);
    if (
      !inFlight &&
      pkt.frameId + 8 <= this.lastCompletedId &&
      this.lastCompletedId - pkt.frameId < 1000
    ) {
      return null;
    }
    if (pkt.totalChunks === 0 || pkt.chunkIdx >= pkt.totalChunks) {
      return null;
    }

    if (pkt.totalChunks === 1) {
      if (pkt.frameId > this.lastCompletedId) {
        this.lastCompletedId = pkt.frameId;
      }
      if (pkt.encoding === 0) {
        this.pruneKeyframesOlderThan(pkt.frameId);
      } else {
        this.pruneStaleTilesOlderThan(pkt.frameId);
      }
      return {
        frameId: pkt.frameId,
        monitorIdx: pkt.monitorIdx,
        encoding: pkt.encoding,
        width: pkt.width,
        height: pkt.height,
        x: pkt.x,
        y: pkt.y,
        bytes: pkt.payload,
      };
    }

    let entry = this.pending.get(pkt.frameId);
    if (!entry) {
      entry = {
        frameId: pkt.frameId,
        monitorIdx: pkt.monitorIdx,
        encoding: pkt.encoding,
        width: pkt.width,
        height: pkt.height,
        x: pkt.x,
        y: pkt.y,
        totalChunks: pkt.totalChunks,
        receivedCount: 0,
        createdAt: Date.now(),
        chunks: new Array<Uint8Array | null>(pkt.totalChunks).fill(null),
      };
      this.pending.set(pkt.frameId, entry);
      if (this.pending.size > 24) {
        const oldest = Math.min(...this.pending.keys());
        this.pending.delete(oldest);
      }
    }

    if (entry.chunks[pkt.chunkIdx] === null) {
      entry.chunks[pkt.chunkIdx] = pkt.payload;
      entry.receivedCount += 1;
    }

    if (entry.receivedCount === entry.totalChunks) {
      this.pending.delete(pkt.frameId);
      if (pkt.frameId > this.lastCompletedId) {
        this.lastCompletedId = pkt.frameId;
      }
      if (entry.encoding === 0) {
        this.pruneKeyframesOlderThan(pkt.frameId);
      } else {
        this.pruneStaleTilesOlderThan(pkt.frameId);
      }
      let totalLen = 0;
      for (const c of entry.chunks) {
        if (c) totalLen += c.length;
      }
      const merged = new Uint8Array(totalLen);
      let offset = 0;
      for (const c of entry.chunks) {
        if (c) {
          merged.set(c, offset);
          offset += c.length;
        }
      }
      return {
        frameId: entry.frameId,
        monitorIdx: entry.monitorIdx,
        encoding: entry.encoding,
        width: entry.width,
        height: entry.height,
        x: entry.x,
        y: entry.y,
        bytes: merged,
      };
    }

    return null;
  }

  private pruneKeyframesOlderThan(frameId: number) {
    for (const [k] of this.pending) {
      if (k < frameId) {
        this.pending.delete(k);
      }
    }
  }

  private pruneStaleTilesOlderThan(frameId: number) {
    for (const [k, v] of this.pending) {
      if (v.encoding !== 0 && k + 8 < frameId) {
        this.pending.delete(k);
      }
    }
  }

  pruneExpiredIncomplete(maxAgeMs = 450): boolean {
    if (this.pending.size === 0) return false;
    const now = Date.now();
    let expired = false;
    for (const [k, v] of this.pending) {
      if (now - v.createdAt >= maxAgeMs) {
        this.pending.delete(k);
        expired = true;
      }
    }
    return expired;
  }

  reset() {
    this.pending.clear();
    this.lastCompletedId = 0;
  }
}
