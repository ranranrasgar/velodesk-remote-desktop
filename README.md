# VeloDesk — Cross-Platform Remote Desktop (Windows & macOS)

VeloDesk is a **Desktop-to-Desktop** remote desktop system built with **Rust + Tauri v2 + React/TypeScript**.

## Architecture

- **`crates/remote-core`**: Shared protocol (`SignalingMessage`, `ControlMessage`), 9-digit Desk ID formatting/validation, salted challenge-response authentication (`SHA-256` + `HMAC-SHA256`), and MTU-safe binary packet framing (`VideoChunk`, `FileChunk`, `JsonControl`).
- **`crates/capture`**: Cross-platform `ScreenCapturer` trait with native Windows (`BitBlt` + `GetDIBits` multi-monitor Per-Monitor DPI v2) and macOS (`CoreGraphics CGDisplay`) backends, fast FNV-1a frame hashing (skips unchanged frames), and adaptive JPEG compression.
- **`crates/input`**: Cross-platform `InputInjector` trait with native Windows (`SendInput` virtual desktop multi-monitor coordinates + DOM-to-VK mapping + Unicode fallback) and macOS (`CGEventPost`) backends.
- **`apps/signaling-server`**: High-concurrency Rust (`axum` + WebSocket) rendezvous & ICE signaling server with built-in binary WebSocket relay fallback.
- **`apps/desktop`**: Unified **Host + Viewer** desktop app (Tauri v2 + React + TypeScript + Tailwind CSS) using WebRTC `RTCPeerConnection` / `RTCDataChannel` P2P + automatic relay fallback, multi-monitor switcher, clipboard sync, file transfer, and unattended password support.
- **`infra/coturn`**: Docker Compose & Coturn configuration for production STUN/TURN NAT traversal.

## Quick Start (Zero-Config LAN/VPN or Cloud)

1. **Install & run the desktop app on both machines (Windows / macOS)** — no external server is required on the same Wi-Fi, LAN, or VPN (e.g. Radmin VPN / ZeroTier / Tailscale):
   - Nearby machines auto-discover each other via UDP (`21119`) and appear under **Nearby / LAN Desks** for 1-click connection.
   - Or type the remote machine's **Direct LAN/VPN IP** (port `21118`) directly into the Connect box.
2. **For Internet-wide connections (different networks)**:
   - Run the Signaling Server on a VPS/cloud (`cargo run -p signaling-server` or Docker via `infra/coturn/docker-compose.yml`).
   - Either set `Signaling Server WebSocket URL` in **Settings**, or bake it into the installer at build time using `VELODESK_SIGNALING_URL=wss://signal.yourdomain.com/ws`.

### Local Development
```bash
# Optional (for internet/cloud mode testing):
npm run signaling:dev

# Run Desktop App (Host + Viewer + built-in LAN Direct Hub):
npm run desktop:dev
```

### Build Production Installers (Windows `.exe`/`.msi` & macOS `.dmg`)
```bash
# On Windows -> target/release/bundle/nsis/*.exe and target/release/bundle/msi/*.msi
# On macOS (arm64/x64) -> target/release/bundle/dmg/*.dmg
npm run desktop:build
```

> **macOS Permissions**: On first launch as a Host on macOS, grant **Screen Recording** and **Accessibility** permissions in *System Settings → Privacy & Security* so `capture` and `input` can stream displays and inject events.

## Running Tests
```bash
cargo test --workspace --exclude velodesk-desktop
npm --prefix apps/desktop run build
```

## Production Deployment (Signaling + Coturn TURN)
```bash
cd infra/coturn
# Edit turnserver.conf & docker-compose.yml with your public domain/IP and TURN secret
docker compose up -d
```
