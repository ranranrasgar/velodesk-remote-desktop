import { unwrapRelayFrame, wrapRelayFrame } from "./packetCodec";
import type { IceServerConfig, Platform, SignalingMessage } from "./types";

export type SignalingListener = (msg: SignalingMessage) => void;
export type BinaryRelayListener = (sessionId: string, packet: Uint8Array) => void;
export type StatusListener = (status: "connecting" | "online" | "offline") => void;

export class SignalingClient {
  private ws: WebSocket | null = null;
  private url = "";
  private registerPayload: {
    device_id: string;
    device_name: string;
    platform: Platform;
    unattended_enabled: boolean;
  } | null = null;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private disposed = false;

  public iceServers: IceServerConfig[] = [
    {
      urls: [
        "stun:stun.l.google.com:19302",
        "stun:stun1.l.google.com:19302",
        "stun:stun.cloudflare.com:3478",
      ],
    },
  ];

  private msgListeners = new Set<SignalingListener>();
  private relayListeners = new Set<BinaryRelayListener>();
  private statusListeners = new Set<StatusListener>();

  onMessage(fn: SignalingListener): () => void {
    this.msgListeners.add(fn);
    return () => this.msgListeners.delete(fn);
  }

  onRelayPacket(fn: BinaryRelayListener): () => void {
    this.relayListeners.add(fn);
    return () => this.relayListeners.delete(fn);
  }

  onStatus(fn: StatusListener): () => void {
    this.statusListeners.add(fn);
    return () => this.statusListeners.delete(fn);
  }

  private emitStatus(status: "connecting" | "online" | "offline") {
    this.statusListeners.forEach((fn) => fn(status));
  }

  connect(
    url: string,
    identity: {
      device_id: string;
      device_name: string;
      platform: Platform;
      unattended_enabled: boolean;
    }
  ) {
    this.disposed = false;
    this.url = url;
    this.registerPayload = identity;
    this.openSocket();
  }

  updateIdentity(identity: {
    device_id: string;
    device_name: string;
    platform: Platform;
    unattended_enabled: boolean;
  }) {
    this.registerPayload = identity;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.send({
        type: "register",
        device_id: identity.device_id,
        device_name: identity.device_name,
        platform: identity.platform,
        version: "0.1.0",
        unattended_enabled: identity.unattended_enabled,
      });
    }
  }

  private openSocket() {
    if (this.disposed || !this.url || !this.registerPayload) return;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
    }

    this.emitStatus("connecting");
    try {
      const ws = new WebSocket(this.url);
      ws.binaryType = "arraybuffer";
      this.ws = ws;

      ws.onopen = () => {
        if (!this.registerPayload) return;
        this.send({
          type: "register",
          device_id: this.registerPayload.device_id,
          device_name: this.registerPayload.device_name,
          platform: this.registerPayload.platform,
          version: "0.1.0",
          unattended_enabled: this.registerPayload.unattended_enabled,
        });
        this.startPing();
      };

      ws.onmessage = (ev) => {
        if (typeof ev.data === "string") {
          try {
            const msg = JSON.parse(ev.data) as SignalingMessage;
            if (msg.type === "registered") {
              this.iceServers = msg.ice_servers;
              this.emitStatus("online");
            }
            this.msgListeners.forEach((fn) => fn(msg));
          } catch (err) {
            console.warn("Invalid signaling JSON:", err);
          }
        } else if (ev.data instanceof ArrayBuffer) {
          const decoded = unwrapRelayFrame(new Uint8Array(ev.data));
          if (decoded) {
            this.relayListeners.forEach((fn) =>
              fn(decoded.sessionId, decoded.packet)
            );
          }
        }
      };

      ws.onerror = () => {
        this.emitStatus("offline");
      };

      ws.onclose = () => {
        this.stopPing();
        this.emitStatus("offline");
        if (!this.disposed) {
          this.reconnectTimer = window.setTimeout(() => this.openSocket(), 2500);
        }
      };
    } catch {
      this.emitStatus("offline");
      this.reconnectTimer = window.setTimeout(() => this.openSocket(), 3000);
    }
  }

  isOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  getBufferedAmount(): number {
    return this.ws?.bufferedAmount ?? 0;
  }

  send(msg: SignalingMessage): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  sendRelayPacket(sessionId: string, packet: Uint8Array): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(wrapRelayFrame(sessionId, packet));
    return true;
  }

  private startPing() {
    this.stopPing();
    this.pingTimer = window.setInterval(() => {
      this.send({ type: "ping", ts: Date.now() });
    }, 20000);
  }

  private stopPing() {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  dispose() {
    this.disposed = true;
    this.stopPing();
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
  }
}
