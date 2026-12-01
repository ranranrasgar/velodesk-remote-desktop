use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Platform {
    Windows,
    Macos,
    Linux,
    Unknown,
}

impl Platform {
    pub fn current() -> Self {
        if cfg!(target_os = "windows") {
            Self::Windows
        } else if cfg!(target_os = "macos") {
            Self::Macos
        } else if cfg!(target_os = "linux") {
            Self::Linux
        } else {
            Self::Unknown
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct IceServerConfig {
    pub urls: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub credential: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DisplaySummary {
    pub index: usize,
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub is_primary: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AuthMode {
    PinOrPassword,
    InteractivePrompt,
}

/// Messages exchanged over the signaling WebSocket between peers and the rendezvous server.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum SignalingMessage {
    Register {
        device_id: String,
        device_name: String,
        platform: Platform,
        version: String,
        unattended_enabled: bool,
    },
    Registered {
        device_id: String,
        ice_servers: Vec<IceServerConfig>,
    },
    ConnectRequest {
        session_id: String,
        target_id: String,
        viewer_id: String,
        viewer_name: String,
        mode: AuthMode,
    },
    ConnectChallenge {
        session_id: String,
        target_id: String,
        salt: String,
        nonce: String,
        unattended_available: bool,
    },
    ConnectAuth {
        session_id: String,
        target_id: String,
        proof: String,
    },
    ConnectAccepted {
        session_id: String,
        target_id: String,
        host_name: String,
        host_platform: Platform,
        monitors: Vec<DisplaySummary>,
    },
    ConnectRejected {
        session_id: String,
        target_id: String,
        reason: String,
    },
    RtcOffer {
        session_id: String,
        target_id: String,
        sdp: String,
    },
    RtcAnswer {
        session_id: String,
        target_id: String,
        sdp: String,
    },
    RtcIceCandidate {
        session_id: String,
        target_id: String,
        candidate: String,
        sdp_mid: Option<String>,
        sdp_m_line_index: Option<u16>,
    },
    /// Fallback encrypted/binary relay envelope when P2P WebRTC cannot establish directly.
    RelayEnvelope {
        session_id: String,
        target_id: String,
        payload_b64: String,
    },
    Disconnect {
        session_id: String,
        target_id: String,
        reason: Option<String>,
    },
    Ping {
        ts: u64,
    },
    Pong {
        ts: u64,
    },
    Error {
        code: String,
        message: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MouseButtonKind {
    Left,
    Right,
    Middle,
    Back,
    Forward,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum QualityPreset {
    Performance,
    Balanced,
    Ultra,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FsEntryInfo {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified_unix: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DriveVolumeInfo {
    pub name: String,
    pub root_path: String,
    pub free_bytes: u64,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RemoteSystemAction {
    LockScreen,
}

/// Control messages sent inside the peer-to-peer DataChannel (or relay channel).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ControlMessage {
    MouseMove {
        x_norm: f32,
        y_norm: f32,
        monitor_index: usize,
    },
    MouseButton {
        button: MouseButtonKind,
        pressed: bool,
        x_norm: f32,
        y_norm: f32,
        monitor_index: usize,
    },
    MouseWheel {
        delta_x: i32,
        delta_y: i32,
    },
    KeyEvent {
        code: String,
        key: String,
        pressed: bool,
        ctrl: bool,
        alt: bool,
        shift: bool,
        meta: bool,
    },
    ReleaseAllKeys,
    SendSas,
    SelectMonitor {
        monitor_index: usize,
    },
    SetQuality {
        preset: QualityPreset,
        max_fps: u8,
    },
    RequestKeyframe,
    MonitorsUpdated {
        monitors: Vec<DisplaySummary>,
    },
    ClipboardUpdate {
        text: String,
    },
    ClipboardPullRequest {
        req_id: String,
    },
    ClipboardPullResponse {
        req_id: String,
        text: String,
    },
    CopySelectionRequest {
        req_id: String,
    },
    ChatText {
        msg_id: String,
        sender_id: String,
        sender_name: String,
        text: String,
        ts_ms: u64,
    },
    ChatAttachmentMeta {
        msg_id: String,
        sender_id: String,
        sender_name: String,
        file_id: String,
        file_name: String,
        mime: String,
        size: u64,
        is_image: bool,
        caption: String,
        ts_ms: u64,
    },
    FileOffer {
        file_id: String,
        name: String,
        size: u64,
    },
    FileAck {
        file_id: String,
        accepted: bool,
        reason: Option<String>,
    },
    FileComplete {
        file_id: String,
        sha256: String,
    },
    FsListRequest {
        req_id: String,
        path: Option<String>,
    },
    FsListResponse {
        req_id: String,
        current_path: String,
        parent_path: Option<String>,
        entries: Vec<FsEntryInfo>,
        drives: Vec<DriveVolumeInfo>,
        error: Option<String>,
    },
    FsDownloadRequest {
        req_id: String,
        remote_path: String,
        file_id: String,
    },
    FsUploadInit {
        file_id: String,
        dest_dir: String,
        file_name: String,
        size: u64,
    },
    FsMkdirRequest {
        req_id: String,
        parent_dir: String,
        folder_name: String,
    },
    FsDeleteRequest {
        req_id: String,
        path: String,
    },
    FsOpResponse {
        req_id: String,
        ok: bool,
        message: String,
    },
    PermissionsSummary {
        allow_control: bool,
        allow_clipboard: bool,
        allow_file_transfer: bool,
    },
    RemoteActionRequest {
        action: RemoteSystemAction,
    },
    CursorShape {
        shape: String,
    },
    AudioToggle {
        enabled: bool,
    },
    CallInvite {
        call_id: String,
        with_video: bool,
        caller_name: String,
    },
    CallAccept {
        call_id: String,
        with_video: bool,
        callee_name: String,
    },
    CallReject {
        call_id: String,
        reason: Option<String>,
    },
    CallEnd {
        call_id: String,
    },
    CallRtcOffer {
        call_id: String,
        sdp: String,
    },
    CallRtcAnswer {
        call_id: String,
        sdp: String,
    },
    CallRtcIce {
        call_id: String,
        candidate: String,
        sdp_mid: Option<String>,
        sdp_m_line_index: Option<u16>,
    },
    CallMediaState {
        call_id: String,
        mic_enabled: bool,
        cam_enabled: bool,
    },
    Heartbeat {
        ts_ms: u64,
    },
    HeartbeatAck {
        ts_ms: u64,
    },
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signaling_message_serde_roundtrip() {
        let msg = SignalingMessage::ConnectAccepted {
            session_id: "s-1".into(),
            target_id: "123456789".into(),
            host_name: "WORKSTATION".into(),
            host_platform: Platform::Windows,
            monitors: vec![DisplaySummary {
                index: 0,
                name: "Primary".into(),
                width: 1920,
                height: 1080,
                is_primary: true,
            }],
        };

        let json = serde_json::to_string(&msg).unwrap();
        let parsed: SignalingMessage = serde_json::from_str(&json).unwrap();
        assert_eq!(msg, parsed);
    }
}
