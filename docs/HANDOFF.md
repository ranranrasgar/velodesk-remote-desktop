# HANDOFF — VeloDesk Remote Desktop

## Status Terakhir
- **Branch aktif:** `main`
- **Commit terakhir:** `358c44c` (*infra: add isolated Docker signaling+coturn stack for VPS 76.13.195.167*)
- **Status push:** Akan di-push ke `origin/main` bersama update HANDOFF ini.
- **Tugas berikutnya:**
  1. Deploy stack Docker di VPS `76.13.195.167` (di folder terpisah `/opt/velodesk`, tanpa mengganggu aplikasi lain yang sudah berjalan).
  2. Buka port firewall VPS (`8787/tcp`, `3478/tcp`, `3478/udp`, `5349/tcp`, `49152:49252/udp`).
  3. Tes koneksi beda jaringan internet dari aplikasi desktop (ubah URL di **Pengaturan → Koneksi** ke `ws://76.13.195.167:8787/ws` pada binary saat ini, atau rebuild installer baru via GitHub Actions).

## Riwayat Perubahan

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
