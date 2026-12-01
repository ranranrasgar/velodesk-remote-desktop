use axum::extract::ws::Message;
use dashmap::DashMap;
use remote_core::{IceServerConfig, Platform, SignalingMessage};
use std::sync::Arc;
use tokio::sync::mpsc;
use uuid::Uuid;

#[derive(Clone)]
pub struct PeerHandle {
    pub conn_id: Uuid,
    pub device_id: String,
    pub device_name: String,
    pub platform: Platform,
    pub unattended_enabled: bool,
    pub tx: mpsc::UnboundedSender<Message>,
}

#[derive(Clone, Debug)]
pub struct ActiveSession {
    pub session_id: String,
    pub viewer_id: String,
    pub host_id: String,
}

#[derive(Clone)]
pub struct AppState {
    /// Device ID (9 digits) -> connected peer socket.
    pub peers: Arc<DashMap<String, PeerHandle>>,
    /// Session ID -> (viewer_id, host_id) authorization table.
    pub sessions: Arc<DashMap<String, ActiveSession>>,
    pub ice_servers: Vec<IceServerConfig>,
}

impl AppState {
    pub fn new(ice_servers: Vec<IceServerConfig>) -> Self {
        Self {
            peers: Arc::new(DashMap::new()),
            sessions: Arc::new(DashMap::new()),
            ice_servers,
        }
    }

    pub fn send_to_peer(&self, device_id: &str, msg: &SignalingMessage) -> bool {
        let Some(peer) = self.peers.get(device_id) else {
            return false;
        };
        let Ok(text) = serde_json::to_string(msg) else {
            return false;
        };
        peer.tx.send(Message::Text(text.into())).is_ok()
    }

    pub fn send_binary_to_peer(&self, device_id: &str, bytes: Vec<u8>) -> bool {
        let Some(peer) = self.peers.get(device_id) else {
            return false;
        };
        peer.tx.send(Message::Binary(bytes.into())).is_ok()
    }

    pub fn default_ice_servers_from_env() -> Vec<IceServerConfig> {
        if let Ok(raw) = std::env::var("ICE_SERVERS_JSON") {
            if let Ok(parsed) = serde_json::from_str::<Vec<IceServerConfig>>(&raw) {
                if !parsed.is_empty() {
                    return parsed;
                }
            }
        }

        let stun_url = std::env::var("STUN_URL")
            .unwrap_or_else(|_| "stun:stun.l.google.com:19302".to_string());
        let mut servers = vec![
            IceServerConfig {
                urls: vec![stun_url],
                username: None,
                credential: None,
            },
            IceServerConfig {
                urls: vec![
                    "stun:stun1.l.google.com:19302".to_string(),
                    "stun:stun.cloudflare.com:3478".to_string(),
                ],
                username: None,
                credential: None,
            },
        ];

        if let Ok(turn_url) = std::env::var("TURN_URL") {
            if !turn_url.trim().is_empty() {
                servers.push(IceServerConfig {
                    urls: vec![turn_url],
                    username: std::env::var("TURN_USER").ok(),
                    credential: std::env::var("TURN_PASS").ok(),
                });
            }
        }
        servers
    }

    pub fn unregister_connection(&self, device_id: &str, conn_id: Uuid) {
        let should_remove = self
            .peers
            .get(device_id)
            .map(|p| p.conn_id == conn_id)
            .unwrap_or(false);
        if should_remove {
            self.peers.remove(device_id);
        }

        // Notify peers in any active session involving this disconnected device.
        let affected_sessions: Vec<ActiveSession> = self
            .sessions
            .iter()
            .filter(|entry| {
                entry.value().viewer_id == device_id || entry.value().host_id == device_id
            })
            .map(|entry| entry.value().clone())
            .collect();

        for sess in affected_sessions {
            self.sessions.remove(&sess.session_id);
            let other = if sess.viewer_id == device_id {
                &sess.host_id
            } else {
                &sess.viewer_id
            };
            self.send_to_peer(
                other,
                &SignalingMessage::Disconnect {
                    session_id: sess.session_id,
                    target_id: other.clone(),
                    reason: Some("Peer disconnected from signaling server".to_string()),
                },
            );
        }
    }
}
