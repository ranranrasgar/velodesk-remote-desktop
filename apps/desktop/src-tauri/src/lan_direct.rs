use axum::extract::ws::{Message, WebSocket};
use axum::extract::{DefaultBodyLimit, Path as AxumPath, State, WebSocketUpgrade};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::Json;
use if_addrs::IfAddr;
use remote_core::{format_device_id, Platform};
use serde::{Deserialize, Serialize};
use signaling_server::state::AppState;
use signaling_server::{build_router_with_meta, LocalPeerMeta};
use socket2::{Domain, Protocol, Socket, Type};
use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, SocketAddrV4};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::UdpSocket;
use tokio::sync::mpsc;
use tracing::{info, warn};

pub const DEFAULT_DIRECT_PORT: u16 = 21118;
pub const DISCOVERY_UDP_PORT: u16 = 21119;
const BEACON_MAGIC: &str = "VELODESK_V1";

#[derive(Debug, Clone, Serialize, Deserialize)]
struct LanBeacon {
    magic: String,
    device_id: String,
    device_name: String,
    platform: Platform,
    ws_port: u16,
    unattended_enabled: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct LanPeerInfo {
    pub device_id: String,
    pub formatted_id: String,
    pub device_name: String,
    pub platform: Platform,
    pub ip: String,
    pub ws_port: u16,
    pub ws_url: String,
    pub unattended_enabled: bool,
    pub last_seen_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct LanStatusSnapshot {
    pub local_ws_url: String,
    pub direct_port: u16,
    pub local_ips: Vec<String>,
    pub peers: Vec<LanPeerInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LanChatPacket {
    pub msg_id: String,
    pub sender_id: String,
    pub sender_name: String,
    pub target_id: String,
    pub kind: String,
    pub text: String,
    pub file_name: Option<String>,
    pub file_size: Option<u64>,
    pub mime: Option<String>,
    pub data_url: Option<String>,
    pub ts_ms: u64,
}

type StreamQueueMap = Arc<Mutex<HashMap<String, mpsc::Receiver<Vec<u8>>>>>;
type ControlTokenMap = Arc<Mutex<HashMap<String, String>>>;

/// Remote input messages received on the local control socket: `(session_id, message)`.
pub type ControlInbound = (String, remote_core::ControlMessage);

#[derive(Clone)]
struct ControlWsState {
    tokens: ControlTokenMap,
    tx: mpsc::UnboundedSender<ControlInbound>,
}

#[derive(Deserialize)]
struct ControlWsQuery {
    token: String,
}

pub struct LanDirectRuntime {
    pub direct_port: u16,
    pub local_ws_url: String,
    local_meta: Arc<RwLock<LocalPeerMeta>>,
    peers: Arc<Mutex<HashMap<String, LanPeerInfo>>>,
    stream_rxs: StreamQueueMap,
    control_tokens: ControlTokenMap,
    chat_rx: Mutex<Option<mpsc::UnboundedReceiver<LanChatPacket>>>,
    control_rx: Mutex<Option<mpsc::UnboundedReceiver<ControlInbound>>>,
}

impl LanDirectRuntime {
    pub fn start(initial_meta: LocalPeerMeta) -> Self {
        let local_meta = Arc::new(RwLock::new(initial_meta));
        let peers: Arc<Mutex<HashMap<String, LanPeerInfo>>> = Arc::new(Mutex::new(HashMap::new()));
        let stream_rxs: StreamQueueMap = Arc::new(Mutex::new(HashMap::new()));
        let control_tokens: ControlTokenMap = Arc::new(Mutex::new(HashMap::new()));
        let (chat_tx, chat_rx) = mpsc::unbounded_channel::<LanChatPacket>();
        let (control_tx, control_rx) = mpsc::unbounded_channel::<ControlInbound>();

        let (listener, direct_port) = bind_direct_tcp_listener();
        let local_ws_url = format!("ws://127.0.0.1:{direct_port}/ws");

        let meta_for_http = local_meta.clone();
        let meta_for_beacon = local_meta.clone();
        let peers_for_rx = peers.clone();
        let rxs_for_http = stream_rxs.clone();
        let control_state = ControlWsState {
            tokens: control_tokens.clone(),
            tx: control_tx,
        };

        std::thread::Builder::new()
            .name("velodesk-lan-direct".to_string())
            .spawn(move || {
                let rt = tokio::runtime::Builder::new_multi_thread()
                    .enable_all()
                    .build()
                    .expect("failed to build LAN direct tokio runtime");

                rt.block_on(async move {
                    let tcp_listener = tokio::net::TcpListener::from_std(listener)
                        .expect("failed to convert std TcpListener");
                    let app_state = AppState::new(AppState::default_ice_servers_from_env());
                    let router = build_router_with_meta(app_state, Some(meta_for_http))
                        .route(
                            "/internal-stream/{session_id}",
                            get(internal_stream_ws_handler).with_state(rxs_for_http),
                        )
                        .route(
                            "/internal-control/{session_id}",
                            get(internal_control_ws_handler).with_state(control_state),
                        )
                        .route(
                            "/api/chat",
                            post(incoming_chat_handler)
                                .layer(DefaultBodyLimit::max(16 * 1024 * 1024))
                                .with_state(chat_tx),
                        );

                    info!(port = direct_port, "VeloDesk direct peer hub listening");
                    let server_task = tokio::spawn(async move {
                        if let Err(e) = axum::serve(tcp_listener, router).await {
                            warn!("Direct peer server stopped: {e}");
                        }
                    });

                    let beacon_task = tokio::spawn(run_udp_discovery(
                        direct_port,
                        meta_for_beacon,
                        peers_for_rx,
                    ));

                    let _ = tokio::join!(server_task, beacon_task);
                });
            })
            .expect("failed to spawn LAN direct thread");

        Self {
            direct_port,
            local_ws_url,
            local_meta,
            peers,
            stream_rxs,
            control_tokens,
            chat_rx: Mutex::new(Some(chat_rx)),
            control_rx: Mutex::new(Some(control_rx)),
        }
    }

    pub fn take_chat_receiver(&self) -> Option<mpsc::UnboundedReceiver<LanChatPacket>> {
        self.chat_rx.lock().unwrap().take()
    }

    pub fn take_control_receiver(&self) -> Option<mpsc::UnboundedReceiver<ControlInbound>> {
        self.control_rx.lock().unwrap().take()
    }

    /// Issue an unguessable per-session token for the local-only input control socket.
    pub fn register_control_token(&self, session_id: &str) -> String {
        let token = uuid::Uuid::new_v4().simple().to_string();
        self.control_tokens
            .lock()
            .unwrap()
            .insert(session_id.to_string(), token.clone());
        token
    }

    pub fn unregister_control_token(&self, session_id: &str) {
        self.control_tokens.lock().unwrap().remove(session_id);
    }

    pub fn register_stream_channel(&self, session_id: &str) -> mpsc::Sender<Vec<u8>> {
        // Keep queue shallow (32 chunks ≈ 512 KiB) to prevent multi-second frame bufferbloat.
        let (tx, rx) = mpsc::channel(32);
        self.stream_rxs
            .lock()
            .unwrap()
            .insert(session_id.to_string(), rx);
        tx
    }

    pub fn unregister_stream_channel(&self, session_id: &str) {
        self.stream_rxs.lock().unwrap().remove(session_id);
    }

    pub fn update_meta(&self, meta: LocalPeerMeta) {
        *self.local_meta.write().unwrap() = meta;
    }

    pub fn snapshot(&self) -> LanStatusSnapshot {
        let now = now_ms();
        let mut guard = self.peers.lock().unwrap();
        guard.retain(|_, p| now.saturating_sub(p.last_seen_ms) <= 10_000);
        let mut peers: Vec<LanPeerInfo> = guard.values().cloned().collect();
        peers.sort_by(|a, b| a.device_name.cmp(&b.device_name));

        LanStatusSnapshot {
            local_ws_url: self.local_ws_url.clone(),
            direct_port: self.direct_port,
            local_ips: collect_local_ipv4s(),
            peers,
        }
    }
}

async fn internal_stream_ws_handler(
    ws: WebSocketUpgrade,
    AxumPath(session_id): AxumPath<String>,
    State(stream_rxs): State<StreamQueueMap>,
) -> impl IntoResponse {
    let rx = stream_rxs.lock().unwrap().remove(&session_id);
    ws.on_upgrade(move |socket| pump_internal_stream(socket, rx))
}

/// Local control socket: the host WebView forwards remote input here instead of Tauri IPC,
/// so input keeps flowing even while the host UI thread is inside a Win32 modal loop
/// (e.g. caption Minimize/Maximize/Close button tracking on the VeloDesk window itself).
async fn internal_control_ws_handler(
    ws: WebSocketUpgrade,
    AxumPath(session_id): AxumPath<String>,
    axum::extract::Query(query): axum::extract::Query<ControlWsQuery>,
    State(state): State<ControlWsState>,
) -> axum::response::Response {
    let authorized = state
        .tokens
        .lock()
        .unwrap()
        .get(&session_id)
        .map(|t| t == &query.token)
        .unwrap_or(false);
    if !authorized {
        return StatusCode::FORBIDDEN.into_response();
    }
    ws.on_upgrade(move |socket| pump_internal_control(socket, session_id, state))
        .into_response()
}

async fn pump_internal_control(mut socket: WebSocket, session_id: String, state: ControlWsState) {
    while let Some(Ok(msg)) = socket.recv().await {
        let still_valid = state.tokens.lock().unwrap().contains_key(&session_id);
        if !still_valid {
            break;
        }
        let parsed = match msg {
            Message::Text(text) => {
                serde_json::from_str::<remote_core::ControlMessage>(text.as_str()).ok()
            }
            Message::Binary(bytes) => {
                serde_json::from_slice::<remote_core::ControlMessage>(&bytes).ok()
            }
            Message::Close(_) => break,
            _ => None,
        };
        if let Some(ctrl) = parsed {
            if state.tx.send((session_id.clone(), ctrl)).is_err() {
                break;
            }
        }
    }
}

async fn incoming_chat_handler(
    State(chat_tx): State<mpsc::UnboundedSender<LanChatPacket>>,
    Json(packet): Json<LanChatPacket>,
) -> StatusCode {
    if chat_tx.send(packet).is_ok() {
        StatusCode::OK
    } else {
        StatusCode::INTERNAL_SERVER_ERROR
    }
}

pub async fn send_lan_chat_http(
    host: &str,
    port: u16,
    packet: &LanChatPacket,
) -> Result<(), String> {
    let body = serde_json::to_vec(packet).map_err(|e| e.to_string())?;
    let target_addr = format!("{host}:{port}");
    let mut stream = tokio::time::timeout(
        Duration::from_secs(4),
        tokio::net::TcpStream::connect(&target_addr),
    )
    .await
    .map_err(|_| format!("Timeout menghubungi {target_addr}"))?
    .map_err(|e| format!("Gagal terhubung ke {target_addr}: {e}"))?;

    let header = format!(
        "POST /api/chat HTTP/1.1\r\nHost: {host}:{port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream
        .write_all(header.as_bytes())
        .await
        .map_err(|e| e.to_string())?;
    stream.write_all(&body).await.map_err(|e| e.to_string())?;

    let mut resp = Vec::new();
    let _ = tokio::time::timeout(Duration::from_secs(4), stream.read_to_end(&mut resp)).await;
    let resp_str = String::from_utf8_lossy(&resp);
    if !resp_str.contains("200 OK") && !resp_str.is_empty() {
        return Err(format!("Peer menolak pesan chat: {}", resp_str.lines().next().unwrap_or("")));
    }
    Ok(())
}

async fn pump_internal_stream(mut socket: WebSocket, rx: Option<mpsc::Receiver<Vec<u8>>>) {
    let Some(mut rx) = rx else {
        let _ = socket.send(Message::Close(None)).await;
        return;
    };
    while let Some(chunk) = rx.recv().await {
        if socket.send(Message::Binary(chunk.into())).await.is_err() {
            break;
        }
    }
    let _ = socket.send(Message::Close(None)).await;
}

fn bind_direct_tcp_listener() -> (std::net::TcpListener, u16) {
    let listener = std::net::TcpListener::bind(("0.0.0.0", DEFAULT_DIRECT_PORT))
        .or_else(|_| std::net::TcpListener::bind(("0.0.0.0", 0)))
        .expect("failed to bind direct peer TCP listener");
    listener
        .set_nonblocking(true)
        .expect("failed to set nonblocking on direct listener");
    let port = listener.local_addr().unwrap().port();
    (listener, port)
}

fn bind_discovery_udp_socket() -> Option<UdpSocket> {
    let sock = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP)).ok()?;
    let _ = sock.set_reuse_address(true);
    let _ = sock.set_broadcast(true);
    let _ = sock.set_nonblocking(true);
    let addr = SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, DISCOVERY_UDP_PORT);
    if sock.bind(&addr.into()).is_err() {
        let fallback = SocketAddrV4::new(Ipv4Addr::UNSPECIFIED, 0);
        sock.bind(&fallback.into()).ok()?;
    }
    let std_udp: std::net::UdpSocket = sock.into();
    UdpSocket::from_std(std_udp).ok()
}

async fn run_udp_discovery(
    direct_port: u16,
    local_meta: Arc<RwLock<LocalPeerMeta>>,
    peers: Arc<Mutex<HashMap<String, LanPeerInfo>>>,
) {
    let Some(sock) = bind_discovery_udp_socket() else {
        warn!("Failed to bind UDP discovery socket");
        return;
    };
    let sock = Arc::new(sock);
    let tx_sock = sock.clone();
    let tx_meta = local_meta.clone();

    tokio::spawn(async move {
        // Immediate discovery burst on startup so peers appear in < 0.5s instead of waiting 2.5s.
        for delay_ms in [0u64, 250, 600] {
            if delay_ms > 0 {
                tokio::time::sleep(Duration::from_millis(delay_ms)).await;
            }
            let meta = tx_meta.read().unwrap().clone();
            let beacon = LanBeacon {
                magic: BEACON_MAGIC.to_string(),
                device_id: meta.device_id,
                device_name: meta.device_name,
                platform: meta.platform,
                ws_port: direct_port,
                unattended_enabled: meta.unattended_enabled,
            };
            if let Ok(payload) = serde_json::to_vec(&beacon) {
                for target in broadcast_targets() {
                    let _ = tx_sock.send_to(&payload, target).await;
                }
            }
        }

        let mut interval = tokio::time::interval(Duration::from_millis(2000));
        loop {
            interval.tick().await;
            let meta = tx_meta.read().unwrap().clone();
            let beacon = LanBeacon {
                magic: BEACON_MAGIC.to_string(),
                device_id: meta.device_id,
                device_name: meta.device_name,
                platform: meta.platform,
                ws_port: direct_port,
                unattended_enabled: meta.unattended_enabled,
            };
            if let Ok(payload) = serde_json::to_vec(&beacon) {
                for target in broadcast_targets() {
                    let _ = tx_sock.send_to(&payload, target).await;
                }
            }
        }
    });

    let mut buf = [0u8; 2048];
    loop {
        match sock.recv_from(&mut buf).await {
            Ok((len, src)) => {
                let Ok(beacon) = serde_json::from_slice::<LanBeacon>(&buf[..len]) else {
                    continue;
                };
                if beacon.magic != BEACON_MAGIC {
                    continue;
                }
                let self_id = local_meta.read().unwrap().device_id.clone();
                if beacon.device_id == self_id {
                    continue;
                }
                let ip = src.ip().to_string();
                let ws_url = format!("ws://{}:{}/ws", ip, beacon.ws_port);
                let info = LanPeerInfo {
                    formatted_id: format_device_id(&beacon.device_id),
                    device_id: beacon.device_id.clone(),
                    device_name: beacon.device_name,
                    platform: beacon.platform,
                    ip,
                    ws_port: beacon.ws_port,
                    ws_url,
                    unattended_enabled: beacon.unattended_enabled,
                    last_seen_ms: now_ms(),
                };
                peers.lock().unwrap().insert(beacon.device_id, info);
            }
            Err(e) => {
                warn!("UDP discovery recv error: {e}");
                tokio::time::sleep(Duration::from_millis(500)).await;
            }
        }
    }
}

pub fn collect_local_ipv4s() -> Vec<String> {
    let mut ips = Vec::new();
    if let Ok(ifaces) = if_addrs::get_if_addrs() {
        for iface in ifaces {
            if iface.is_loopback() {
                continue;
            }
            if let IfAddr::V4(v4) = iface.addr {
                if !v4.ip.is_link_local() {
                    ips.push(v4.ip.to_string());
                }
            }
        }
    }
    ips.sort();
    ips.dedup();
    ips
}

fn broadcast_targets() -> Vec<SocketAddr> {
    let mut targets = vec![SocketAddr::V4(SocketAddrV4::new(
        Ipv4Addr::BROADCAST,
        DISCOVERY_UDP_PORT,
    ))];
    if let Ok(ifaces) = if_addrs::get_if_addrs() {
        for iface in ifaces {
            if iface.is_loopback() {
                continue;
            }
            if let IfAddr::V4(v4) = iface.addr {
                if let Some(bcast) = v4.broadcast {
                    targets.push(SocketAddr::V4(SocketAddrV4::new(bcast, DISCOVERY_UDP_PORT)));
                }
            }
        }
    }
    targets.sort();
    targets.dedup();
    targets
}

/// Probe a direct IP/host:port (defaults to 21118) over TCP HTTP `/api/peer-info`
/// so users can connect by IP (e.g. Radmin VPN / LAN IP) even if UDP broadcast is filtered.
pub async fn probe_direct_peer(address: &str) -> Result<LanPeerInfo, String> {
    let trimmed = address
        .trim()
        .trim_start_matches("ws://")
        .trim_start_matches("http://")
        .split('/')
        .next()
        .unwrap_or("")
        .trim();
    if trimmed.is_empty() {
        return Err("Empty IP or host address".into());
    }

    let (host, port): (&str, u16) = if let Some((h, p_str)) = trimmed.rsplit_once(':') {
        let port = p_str
            .parse::<u16>()
            .map_err(|_| format!("Invalid port in '{trimmed}'"))?;
        (h, port)
    } else {
        (trimmed, DEFAULT_DIRECT_PORT)
    };

    let target_addr = format!("{host}:{port}");
    let mut stream = tokio::time::timeout(
        Duration::from_secs(3),
        tokio::net::TcpStream::connect(&target_addr),
    )
    .await
    .map_err(|_| format!("Timed out connecting to {target_addr}"))?
    .map_err(|e| format!("Failed connecting to {target_addr}: {e}"))?;

    let req = format!(
        "GET /api/peer-info HTTP/1.1\r\nHost: {host}:{port}\r\nConnection: close\r\n\r\n"
    );
    stream
        .write_all(req.as_bytes())
        .await
        .map_err(|e| e.to_string())?;

    let mut resp = Vec::new();
    tokio::time::timeout(Duration::from_secs(3), stream.read_to_end(&mut resp))
        .await
        .map_err(|_| "Timed out reading peer metadata".to_string())?
        .map_err(|e| e.to_string())?;

    let text = String::from_utf8_lossy(&resp);
    let body = text
        .split("\r\n\r\n")
        .nth(1)
        .ok_or_else(|| "Invalid HTTP response from peer".to_string())?;

    let meta: LocalPeerMeta =
        serde_json::from_str(body).map_err(|e| format!("Peer info parse failed: {e}"))?;
    let peer_ip = stream
        .peer_addr()
        .map(|a| match a.ip() {
            IpAddr::V4(v4) => v4.to_string(),
            IpAddr::V6(v6) => format!("[{v6}]"),
        })
        .unwrap_or_else(|_| host.to_string());

    Ok(LanPeerInfo {
        formatted_id: format_device_id(&meta.device_id),
        device_id: meta.device_id,
        device_name: meta.device_name,
        platform: meta.platform,
        ip: peer_ip.clone(),
        ws_port: port,
        ws_url: format!("ws://{peer_ip}:{port}/ws"),
        unattended_enabled: meta.unattended_enabled,
        last_seen_ms: now_ms(),
    })
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn embedded_direct_hub_serves_peer_info() {
        let runtime = LanDirectRuntime::start(LocalPeerMeta {
            device_id: "123456789".into(),
            device_name: "Test-Desktop".into(),
            platform: Platform::current(),
            unattended_enabled: true,
        });
        tokio::time::sleep(Duration::from_millis(120)).await;
        let peer = probe_direct_peer(&format!("127.0.0.1:{}", runtime.direct_port))
            .await
            .unwrap();
        assert_eq!(peer.device_id, "123456789");
        assert_eq!(peer.device_name, "Test-Desktop");
        assert!(peer.unattended_enabled);
        assert_eq!(peer.ws_port, runtime.direct_port);

        let mut rx = runtime.take_chat_receiver().unwrap();
        let pkt = LanChatPacket {
            msg_id: "m-1".into(),
            sender_id: "999888777".into(),
            sender_name: "Peer-A".into(),
            target_id: "123456789".into(),
            kind: "text".into(),
            text: "Halo LAN!".into(),
            file_name: None,
            file_size: None,
            mime: None,
            data_url: None,
            ts_ms: 1000,
        };
        send_lan_chat_http("127.0.0.1", runtime.direct_port, &pkt)
            .await
            .unwrap();
        let recv = rx.recv().await.unwrap();
        assert_eq!(recv.msg_id, "m-1");
        assert_eq!(recv.text, "Halo LAN!");
    }
}
