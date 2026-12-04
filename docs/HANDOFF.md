# HANDOFF — VeloDesk Remote Desktop

## Status Terakhir
- **Branch aktif:** `main`
- **Commit terakhir:** `081aff4` (*build: update Windows release binary, installers, and dist with WSS signaling URL*)
- **Status VPS (`76.13.195.167`):**
  - Stack Docker terisolasi (`velodesk-signaling` + `velodesk-coturn`) aktif dan sehat di `/opt/velodesk`.
  - Reverse proxy Nginx terisolasi + SSL Let's Encrypt aktif di `https://velodesk.demoprogram.cloud` (`wss://velodesk.demoprogram.cloud/ws`), lolos verifikasi E2E dua peer (`/health` 200, `/api/ice-servers` 200, WebSocket `register` → `registered`, `connect_request`, dan `relay_envelope`).
  - **Port TURN (`3478` TCP/UDP & `49152-49252` UDP):** sudah dibuka di Firewall Panel VPS KVM 2 dan terverifikasi aktif dari eksternal (`TCP 3478` connected, `UDP 3478` merespons STUN Binding Success `0x101`). Port `5349` (TURNS/TLS) belum dikonfigurasi sertifikat di `turnserver.conf`, sedangkan aplikasi menggunakan `turn:76.13.195.167:3478`.
- **Status Aplikasi & Build:**
  - Konfigurasi lokal (`%APPDATA%\velodesk\device.json`) sudah menggunakan `wss://velodesk.demoprogram.cloud/ws` dan terpantau online (`online_devices: 1`).
  - Binary release lokal (`target/release/velodesk-desktop.exe`) terverifikasi mengandung `wss://velodesk.demoprogram.cloud/ws`, sudah di-commit & push (`081aff4`).
  - GitHub Actions `Build VeloDesk Installers` (#47316800943) gagal start karena akun GitHub terkunci masalah billing (`account is locked due to a billing issue`). Installer Windows terbaru tetap tersedia dari hasil build lokal.
- **Tugas berikutnya:**
  1. Uji remote desktop langsung antar 2 perangkat berbeda jaringan/hotspot menggunakan installer terbaru.
  2. (Opsional) Selesaikan status billing akun GitHub jika ingin membangun installer macOS (`.dmg`) via GitHub Actions.

## Riwayat Perubahan

### 2026-12-04 — `081aff4` `build: update Windows release binary, installers, and dist with WSS signaling URL`
- **Apa & Mengapa:** Verifikasi E2E server signaling `wss://velodesk.demoprogram.cloud/ws` (health, ice-servers, dua-peer `register`, `connect_request`, `relay_envelope`) lolos. Binary lokal terverifikasi membawa URL WSS baru, di-commit & push ke `main`, lalu workflow GitHub Actions `Build VeloDesk Installers` dipicu (run `#47316800943`). Probe port TURN `76.13.195.167` (`3478` TCP/UDP, `5349` TCP) menunjukkan timeout sehingga pembukaan port di Firewall Panel penyedia VPS masih diperlukan bila ingin TURN aktif.
- **File utama yang disentuh:** `apps/desktop/dist/*`, `apps/desktop/package-lock.json`, `target/release/velodesk-desktop.exe`, `target/release/bundle/msi/VeloDesk_0.1.0_x64_en-US.msi`, `target/release/bundle/nsis/VeloDesk_0.1.0_x64-setup.exe`, `docs/HANDOFF.md`.

### 2026-12-02 — `73734e1` `chore: set default signaling URL to wss://velodesk.demoprogram.cloud/ws`
- **Apa & Mengapa:** Infrastruktur VPS `76.13.195.167` sudah aktif via Docker (`/opt/velodesk`) dan diekspos aman lewat subdomain `velodesk.demoprogram.cloud` (Nginx reverse proxy terpisah + SSL Let's Encrypt di port `443`). Default URL di desktop & workflow build diperbarui dari `ws://76.13.195.167:8787/ws` ke `wss://velodesk.demoprogram.cloud/ws` agar terenkripsi TLS dan tidak terblokir firewall Wi-Fi/provider.
- **File utama yang disentuh:**
  - `apps/desktop/src-tauri/src/config.rs` — Default fallback `signaling_url` → `wss://velodesk.demoprogram.cloud/ws`.
  - `.github/workflows/build-installers.yml` — Default input `signaling_url` → `wss://velodesk.demoprogram.cloud/ws`.
- **Perubahan di VPS (di luar git):**
  - Pasang `docker.io` + `docker-compose-v2`, jalankan stack `/opt/velodesk/infra/coturn/docker-compose.yml` (`velodesk-signaling` + `velodesk-coturn`, network `velodesk-net`).
  - Tambah vhost terisolasi `/etc/nginx/sites-available/velodesk.demoprogram.cloud` + sertifikat SSL Certbot (auto-renew aktif).

### 2026-12-02 — `59098e4` `fix(infra): upgrade signaling Dockerfile builder to rust:1-bookworm`
- **Apa & Mengapa:** `uuid@1.29.3` membutuhkan `rustc >= 1.89.0`, sedangkan image sebelumnya `rust:1.85-bookworm`. Diubah ke `rust:1-bookworm` dengan `CARGO_BUILD_JOBS=2` agar hemat RAM di VPS bersama.
- **File utama yang disentuh:** `infra/coturn/Dockerfile.signaling`.

### 2026-12-02 — `358c44c` `infra: add isolated Docker signaling+coturn stack for VPS 76.13.195.167`
- **Apa & Mengapa:** Sebelumnya VeloDesk hanya lancar di 1 Wi-Fi/LAN karena `signaling_url` default masih `ws://127.0.0.1:8787/ws` dan belum ada stack signaling/TURN publik yang aktif. Disiapkan infrastruktur Docker terisolasi khusus VeloDesk agar aman dijalankan di VPS bersama (`76.13.195.167`) tanpa mengganggu aplikasi lain.
- **File utama yang disentuh:**
  - `infra/coturn/docker-compose.yml` — Menambahkan project name `velodesk`, network bridge terisolasi `velodesk-net`, healthcheck `/health`, dan injeksi kredensial TURN dari `.env` (tanpa secret hardcoded di git).
  - `infra/coturn/turnserver.conf` — Memindahkan `realm`, `external-ip`, dan `user` ke parameter `.env` via `docker-compose.yml`.
  - `infra/coturn/.env.example` — Template environment khusus VPS `76.13.195.167`.
  - `infra/coturn/deploy-vps.sh` — Skrip deploy otomatis yang mengecek konflik port (`8787`, `3478`, `5349`) sebelum start, membuat `.env` dengan `TURN_PASS` acak, menjalankan `docker compose up -d --build`, dan memverifikasi `/health`.
  - `apps/desktop/src-tauri/src/config.rs` — Mengubah fallback `signaling_url` dari `ws://127.0.0.1:8787/ws` ke `ws://76.13.195.167:8787/ws`.
  - `.github/workflows/build-installers.yml` — Mengisi default input `signaling_url` ke `ws://76.13.195.167:8787/ws`.
- **Hal yang belum selesai / butuh tindakan manual:**
  - SSH otomatis ke `root@76.13.195.167` gagal (`Permission denied (publickey,password)`), sehingga deploy ke VPS perlu dijalankan langsung lewat sesi SSH pengguna (atau setelah info user/SSH key diberikan).
  - Rust/Cargo tidak terpasang di PC lokal Windows, jadi binary `.exe`/`.msi` di `target/release/` belum di-rebuild (untuk tes langsung, cukup ubah URL di Pengaturan → Koneksi; untuk installer baru, push & jalankan workflow GitHub Actions).
