#!/usr/bin/env bash
set -euo pipefail

# VeloDesk Isolated Docker Deploy Script
# Safe for shared VPS: never touches other containers, web servers, or system services.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

if ! command -v docker >/dev/null 2>&1; then
  echo "[ERROR] Docker belum terpasang di VPS ini."
  exit 1
fi

if ! docker compose version >/dev/null 2>&1; then
  echo "[ERROR] Docker Compose plugin (docker compose) belum terpasang."
  exit 1
fi

# 1. Create .env with a strong random TURN_PASS on first run
if [ ! -f .env ]; then
  RAND_SECRET="$(openssl rand -hex 24 2>/dev/null || head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  cat > .env <<EOF
VPS_PUBLIC_IP=76.13.195.167
SIGNALING_PORT=8787
STUN_URL=stun:stun.l.google.com:19302
TURN_REALM=76.13.195.167
TURN_URL=turn:76.13.195.167:3478
TURN_USER=velodesk
TURN_PASS=${RAND_SECRET}
EOF
  chmod 600 .env
  echo "[OK] File .env dibuat dengan TURN_PASS acak yang aman."
else
  echo "[OK] Menggunakan file .env yang sudah ada."
fi

# Load .env
set -a
# shellcheck disable=SC1091
source .env
set +a

SIGNALING_PORT="${SIGNALING_PORT:-8787}"
VPS_PUBLIC_IP="${VPS_PUBLIC_IP:-76.13.195.167}"

# 2. Check for port conflicts with non-VeloDesk services before starting
check_port() {
  local port="$1"
  local proto="$2"
  local container_name="$3"

  # Skip check if our own container is already running and holding the port
  if docker ps --format '{{.Names}}' | grep -qx "$container_name"; then
    return 0
  fi

  if command -v ss >/dev/null 2>&1; then
    local flag="-tln"
    [ "$proto" = "udp" ] && flag="-uln"
    if ss "$flag" | awk '{print $4}' | grep -Eq "(:|\\])${port}$"; then
      echo "[ERROR] Port ${port}/${proto} sudah dipakai aplikasi lain di VPS ini!"
      echo "        Jika ini port signaling, ubah SIGNALING_PORT di ${SCRIPT_DIR}/.env lalu jalankan ulang."
      exit 1
    fi
  fi
}

echo "[INFO] Memeriksa ketersediaan port (${SIGNALING_PORT}/tcp, 3478/tcp+udp, 5349/tcp+udp)..."
check_port "$SIGNALING_PORT" tcp "velodesk-signaling"
check_port 3478 tcp "velodesk-coturn"
check_port 3478 udp "velodesk-coturn"
check_port 5349 tcp "velodesk-coturn"

# 3. Build and start only the VeloDesk stack
echo "[INFO] Membangun dan menjalankan container VeloDesk (terisolasi)..."
docker compose up -d --build

# 4. Wait and verify signaling health
echo "[INFO] Menunggu signaling server siap..."
for i in $(seq 1 20); do
  if curl -sf "http://127.0.0.1:${SIGNALING_PORT}/health" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

echo ""
echo "=== Verifikasi Health ==="
curl -sf "http://127.0.0.1:${SIGNALING_PORT}/health" && echo ""
echo ""
echo "=== Status Container VeloDesk ==="
docker compose ps

echo ""
echo "=== Selesai ==="
echo "URL Signaling WebSocket : ws://${VPS_PUBLIC_IP}:${SIGNALING_PORT}/ws"
echo "TURN Server             : turn:${VPS_PUBLIC_IP}:3478"
echo ""
echo "Jika VPS memakai UFW/Firewall, pastikan port berikut terbuka:"
echo "  sudo ufw allow ${SIGNALING_PORT}/tcp"
echo "  sudo ufw allow 3478/tcp"
echo "  sudo ufw allow 3478/udp"
echo "  sudo ufw allow 5349/tcp"
echo "  sudo ufw allow 49152:49252/udp"
