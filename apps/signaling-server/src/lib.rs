pub mod state;

use axum::extract::ws::{Message, WebSocket};
use axum::extract::{State, WebSocketUpgrade};
use axum::response::IntoResponse;
use axum::routing::get;
use axum::{Json, Router};
use futures_util::{SinkExt, StreamExt};
use remote_core::{normalize_device_id, IceServerConfig, Platform, SignalingMessage};
use serde::Serialize;
use state::{ActiveSession, AppState, PeerHandle};
use std::sync::{Arc, RwLock};
use tokio::sync::mpsc;
use tower_http::cors::CorsLayer;
use tracing::{debug, info, warn};
use uuid::Uuid;

#[derive(Serialize)]
pub struct HealthResponse {
    pub status: &'static str,
    pub online_devices: usize,
    pub active_sessions: usize,
}

#[derive(Clone, Serialize, serde::Deserialize)]
pub struct LocalPeerMeta {
    pub device_id: String,
    pub device_name: String,
    pub platform: Platform,
    pub unattended_enabled: bool,
}

pub fn build_router(state: AppState) -> Router {
    build_router_with_meta(state, None)
}

pub fn build_router_with_meta(
    state: AppState,
    local_meta: Option<Arc<RwLock<LocalPeerMeta>>>,
) -> Router {
    let router = Router::new()
        .route("/health", get(health_handler))
        .route("/api/ice-servers", get(ice_servers_handler))
        .route("/ws", get(ws_handler))
        .layer(CorsLayer::permissive())
        .with_state(state);

    if let Some(meta) = local_meta {
        router.route(
            "/api/peer-info",
            get(move || {
                let m = meta.clone();
                async move { Json(m.read().unwrap().clone()) }
            }),
        )
    } else {
        router
    }
}

async fn health_handler(State(state): State<AppState>) -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok",
        online_devices: state.peers.len(),
        active_sessions: state.sessions.len(),
    })
}

async fn ice_servers_handler(State(state): State<AppState>) -> Json<Vec<IceServerConfig>> {
    Json(state.ice_servers.clone())
}

async fn ws_handler(ws: WebSocketUpgrade, State(state): State<AppState>) -> impl IntoResponse {
    ws.on_upgrade(move |socket| handle_socket(socket, state))
}

async fn handle_socket(socket: WebSocket, state: AppState) {
    let conn_id = Uuid::new_v4();
    let (mut ws_tx, mut ws_rx) = socket.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<Message>();

    let writer_task = tokio::spawn(async move {
        while let Some(msg) = rx.recv().await {
            if ws_tx.send(msg).await.is_err() {
                break;
            }
        }
    });

    let mut registered_device_id: Option<String> = None;

    while let Some(Ok(frame)) = ws_rx.next().await {
        match frame {
            Message::Text(text) => {
                let parsed: Result<SignalingMessage, _> = serde_json::from_str(&text);
                let msg = match parsed {
                    Ok(m) => m,
                    Err(e) => {
                        let _ = send_local_error(&tx, "bad_json", &format!("Invalid JSON: {e}"));
                        continue;
                    }
                };
                handle_signaling_message(&state, conn_id, &tx, &mut registered_device_id, msg);
            }
            Message::Binary(bytes) => {
                if let Some(sender_id) = registered_device_id.as_deref() {
                    if let Some((&sid_len, rest)) = bytes.split_first() {
                        let sid_len = sid_len as usize;
                        if rest.len() > sid_len {
                            if let Ok(session_id) = std::str::from_utf8(&rest[..sid_len]) {
                                if let Some(sess) = state.sessions.get(session_id) {
                                    let peer_id = if sess.viewer_id == sender_id {
                                        Some(sess.host_id.clone())
                                    } else if sess.host_id == sender_id {
                                        Some(sess.viewer_id.clone())
                                    } else {
                                        None
                                    };
                                    if let Some(target_id) = peer_id {
                                        state.send_binary_to_peer(&target_id, bytes.to_vec());
                                    }
                                }
                            }
                        }
                    }
                }
            }
            Message::Ping(payload) => {
                let _ = tx.send(Message::Pong(payload));
            }
            Message::Close(_) => break,
            _ => {}
        }
    }

    if let Some(device_id) = registered_device_id {
        info!(device_id = %device_id, "device disconnected");
        state.unregister_connection(&device_id, conn_id);
    }
    writer_task.abort();
}

fn handle_signaling_message(
    state: &AppState,
    conn_id: Uuid,
    tx: &mpsc::UnboundedSender<Message>,
    registered_device_id: &mut Option<String>,
    msg: SignalingMessage,
) {
    match msg {
        SignalingMessage::Register {
            device_id,
            device_name,
            platform,
            version,
            unattended_enabled,
        } => {
            let Ok(norm_id) = normalize_device_id(&device_id) else {
                let _ = send_local_error(tx, "invalid_id", "Device ID must be 9 digits");
                return;
            };
            *registered_device_id = Some(norm_id.clone());
            state.peers.insert(
                norm_id.clone(),
                PeerHandle {
                    conn_id,
                    device_id: norm_id.clone(),
                    device_name: device_name.clone(),
                    platform,
                    unattended_enabled,
                    tx: tx.clone(),
                },
            );
            info!(device_id = %norm_id, name = %device_name, version = %version, "device registered");
            let reply = SignalingMessage::Registered {
                device_id: norm_id,
                ice_servers: state.ice_servers.clone(),
            };
            if let Ok(json) = serde_json::to_string(&reply) {
                let _ = tx.send(Message::Text(json.into()));
            }
        }
        SignalingMessage::Ping { ts } => {
            if let Ok(json) = serde_json::to_string(&SignalingMessage::Pong { ts }) {
                let _ = tx.send(Message::Text(json.into()));
            }
        }
        SignalingMessage::ConnectRequest {
            session_id,
            target_id,
            viewer_id,
            viewer_name,
            mode,
        } => {
            let Some(sender_id) = registered_device_id.as_deref() else {
                let _ = send_local_error(tx, "unregistered", "Register device before connecting");
                return;
            };
            let Ok(norm_target) = normalize_device_id(&target_id) else {
                let _ = send_local_error(tx, "invalid_id", "Target Device ID must be 9 digits");
                return;
            };
            if norm_target == sender_id {
                let reject = SignalingMessage::ConnectRejected {
                    session_id,
                    target_id: sender_id.to_string(),
                    reason: "Cannot connect to your own device ID".to_string(),
                };
                if let Ok(json) = serde_json::to_string(&reject) {
                    let _ = tx.send(Message::Text(json.into()));
                }
                return;
            }
            if !state.peers.contains_key(&norm_target) {
                let reject = SignalingMessage::ConnectRejected {
                    session_id,
                    target_id: sender_id.to_string(),
                    reason: format!("Device {} is offline or unreachable", norm_target),
                };
                if let Ok(json) = serde_json::to_string(&reject) {
                    let _ = tx.send(Message::Text(json.into()));
                }
                return;
            }

            state.sessions.insert(
                session_id.clone(),
                ActiveSession {
                    session_id: session_id.clone(),
                    viewer_id: sender_id.to_string(),
                    host_id: norm_target.clone(),
                },
            );
            debug!(session_id = %session_id, viewer = %viewer_id, host = %norm_target, "session request created");
            state.send_to_peer(
                &norm_target,
                &SignalingMessage::ConnectRequest {
                    session_id,
                    target_id: norm_target.clone(),
                    viewer_id: sender_id.to_string(),
                    viewer_name,
                    mode,
                },
            );
        }
        other => {
            let Some(sender_id) = registered_device_id.as_deref() else {
                let _ = send_local_error(tx, "unregistered", "Register device first");
                return;
            };
            forward_session_message(state, sender_id, other, tx);
        }
    }
}

fn forward_session_message(
    state: &AppState,
    sender_id: &str,
    msg: SignalingMessage,
    sender_tx: &mpsc::UnboundedSender<Message>,
) {
    let (session_id, raw_target) = match &msg {
        SignalingMessage::ConnectChallenge { session_id, target_id, .. }
        | SignalingMessage::ConnectAuth { session_id, target_id, .. }
        | SignalingMessage::ConnectAccepted { session_id, target_id, .. }
        | SignalingMessage::ConnectRejected { session_id, target_id, .. }
        | SignalingMessage::RtcOffer { session_id, target_id, .. }
        | SignalingMessage::RtcAnswer { session_id, target_id, .. }
        | SignalingMessage::RtcIceCandidate { session_id, target_id, .. }
        | SignalingMessage::RelayEnvelope { session_id, target_id, .. }
        | SignalingMessage::Disconnect { session_id, target_id, .. } => {
            (session_id.clone(), target_id.clone())
        }
        _ => return,
    };

    let Ok(target_id) = normalize_device_id(&raw_target) else {
        let _ = send_local_error(sender_tx, "invalid_target", "Target ID must be 9 digits");
        return;
    };

    let authorized = state
        .sessions
        .get(&session_id)
        .map(|s| {
            (s.viewer_id == sender_id && s.host_id == target_id)
                || (s.host_id == sender_id && s.viewer_id == target_id)
        })
        .unwrap_or(false);

    if !authorized {
        warn!(session_id = %session_id, sender = %sender_id, target = %target_id, "unauthorized session forward attempt");
        let _ = send_local_error(sender_tx, "unauthorized", "Invalid or expired session");
        return;
    }

    let is_terminal = matches!(
        msg,
        SignalingMessage::ConnectRejected { .. } | SignalingMessage::Disconnect { .. }
    );
    if !state.send_to_peer(&target_id, &msg) {
        let _ = send_local_error(sender_tx, "peer_offline", "Peer is no longer connected");
    }
    if is_terminal {
        state.sessions.remove(&session_id);
    }
}

fn send_local_error(tx: &mpsc::UnboundedSender<Message>, code: &str, message: &str) -> bool {
    let err = SignalingMessage::Error {
        code: code.to_string(),
        message: message.to_string(),
    };
    serde_json::to_string(&err)
        .map(|json| tx.send(Message::Text(json.into())).is_ok())
        .unwrap_or(false)
}
