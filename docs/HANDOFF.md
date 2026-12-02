# HANDOFF — VeloDesk Remote Desktop

## Status Terakhir
- **Branch aktif:** `main`
- **Commit terakhir:** `73734e1` (*chore: set default signaling URL to wss://velodesk.demoprogram.cloud/ws*)
- **Status VPS (`76.13.195.167`):**
  - Stack Docker terisolasi (`velodesk-signaling` + `velodesk-coturn`) sudah aktif dan sehat di `/opt/velodesk`.
  - Reverse proxy Nginx terisolasi + SSL Let's Encrypt aktif di `https://velodesk.demoprogram.cloud` (`wss://velodesk.demoprogram.cloud/ws`), lolos verifikasi eksternal (`/health`, `/api/ice-servers`, dan WebSocket `register` → `registered`).
- **Tugas berikutnya:**
  1. Di aplikasi VeloDesk yang sudah terpasang saat ini, ubah URL Signaling di **Pengaturan → Koneksi** ke `wss://velodesk.demoprogram.cloud/ws` dan uji koneksi beda jaringan/hotspot.
  2. (Opsional) Trigger GitHub Actions `Build VeloDesk Installers` agar installer `.exe`/`.msi`/`.dmg` baru langsung memiliki default `wss://velodesk.demoprogram.cloud/ws`.
  3. (Opsional) Jika ingin jalur WebRTC TURN (selain STUN + WSS Relay), buka port `3478` (TCP/UDP), `5349` (TCP), dan `49152-49252` (UDP) di Firewall Panel VPS.

## Riwayat Perubahan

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
