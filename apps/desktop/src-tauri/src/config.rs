use remote_core::{generate_device_id, Platform, QualityPreset};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AddressBookEntry {
    pub id: String,
    pub alias: String,
    pub platform: Platform,
    pub last_connected_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct DeviceRecord {
    pub id: String,
    pub alias: String,
    pub group: String,
    pub tags: Vec<String>,
    pub notes: String,
    pub favorite: bool,
    pub platform: Platform,
    pub os_label: String,
    pub last_ip: Option<String>,
    pub agent_version: String,
    pub last_connected_at: String,
}

impl Default for DeviceRecord {
    fn default() -> Self {
        Self {
            id: String::new(),
            alias: "Perangkat".to_string(),
            group: "Umum".to_string(),
            tags: Vec::new(),
            notes: String::new(),
            favorite: false,
            platform: Platform::Unknown,
            os_label: "Desktop".to_string(),
            last_ip: None,
            agent_version: "v0.1.0".to_string(),
            last_connected_at: "0".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TagDef {
    pub name: String,
    pub color: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionLogEntry {
    pub id: String,
    pub device_id: String,
    pub device_name: String,
    pub peer_ip: String,
    pub peer_os: String,
    pub operator: String,
    pub direction: String, // "outgoing" | "incoming"
    pub mode: String,      // "remote_control" | "file_transfer"
    pub started_at_unix: u64,
    pub duration_secs: u64,
    pub status: String,    // "aktif" | "selesai" | "ditolak"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransferLogEntry {
    pub id: String,
    pub file_name: String,
    pub direction: String, // "upload" | "download"
    pub peer_id: String,
    pub peer_name: String,
    pub size_bytes: u64,
    pub status: String,    // "selesai" | "gagal" | "dibatalkan"
    pub timestamp_unix: u64,
    pub local_path: String,
    pub remote_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct ChatMessageRecord {
    pub id: String,
    pub peer_id: String,
    pub peer_name: String,
    pub sender_id: String,
    pub sender_name: String,
    pub is_self: bool,
    pub kind: String, // "text" | "image" | "file"
    pub text: String,
    pub file_name: Option<String>,
    pub file_size: Option<u64>,
    pub mime: Option<String>,
    pub data_url: Option<String>,
    pub local_path: Option<String>,
    pub ts_ms: u64,
    pub delivered: bool,
}

impl Default for ChatMessageRecord {
    fn default() -> Self {
        Self {
            id: String::new(),
            peer_id: String::new(),
            peer_name: String::new(),
            sender_id: String::new(),
            sender_name: String::new(),
            is_self: false,
            kind: "text".to_string(),
            text: String::new(),
            file_name: None,
            file_size: None,
            mime: None,
            data_url: None,
            local_path: None,
            ts_ms: 0,
            delivered: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AccountSettings {
    pub organization_name: String,
    pub operator_name: String,
    pub role_label: String,
}

impl Default for AccountSettings {
    fn default() -> Self {
        Self {
            organization_name: "VeloDesk Workspace".to_string(),
            operator_name: "Administrator".to_string(),
            role_label: "Professional".to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct SecuritySettings {
    pub require_prompt_for_unknown: bool,
    pub auto_refresh_pin_after_session: bool,
    pub lock_on_session_end: bool,
    pub encrypt_connection: bool,
}

impl Default for SecuritySettings {
    fn default() -> Self {
        Self {
            require_prompt_for_unknown: false,
            auto_refresh_pin_after_session: false,
            lock_on_session_end: false,
            encrypt_connection: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct NotificationSettings {
    pub sound_on_incoming: bool,
    pub toast_on_incoming: bool,
    pub toast_on_transfer_done: bool,
}

impl Default for NotificationSettings {
    fn default() -> Self {
        Self {
            sound_on_incoming: true,
            toast_on_incoming: true,
            toast_on_transfer_done: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct ConnectionSettings {
    pub remote_resolution: String, // "auto" | "1080p" | "720p"
    pub color_depth: String,       // "24bit" | "16bit"
    pub low_bw_compression: bool,
    pub reduce_animations: bool,
    pub dim_remote_screen: bool,
    pub connection_port: u16,
    pub transport_protocol: String, // "auto" | "webrtc" | "relay"
    pub timeout_minutes: u16,
}

impl Default for ConnectionSettings {
    fn default() -> Self {
        Self {
            remote_resolution: "auto".to_string(),
            color_depth: "24bit".to_string(),
            low_bw_compression: true,
            reduce_animations: false,
            dim_remote_screen: false,
            connection_port: 21118,
            transport_protocol: "auto".to_string(),
            timeout_minutes: 5,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct FileTransferSettings {
    pub default_download_dir: String,
    pub overwrite_existing: bool,
    pub confirm_incoming_files: bool,
    pub max_file_size_mb: u64,
}

impl Default for FileTransferSettings {
    fn default() -> Self {
        let dl = dirs::download_dir()
            .or_else(dirs::home_dir)
            .unwrap_or_else(|| PathBuf::from("."))
            .join("VeloDesk");
        Self {
            default_download_dir: dl.to_string_lossy().to_string(),
            overwrite_existing: false,
            confirm_incoming_files: false,
            max_file_size_mb: 1024,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct PermissionSettings {
    pub allow_control: bool,
    pub allow_clipboard: bool,
    pub allow_file_transfer: bool,
    pub allow_system_actions: bool,
}

impl Default for PermissionSettings {
    fn default() -> Self {
        Self {
            allow_control: true,
            allow_clipboard: true,
            allow_file_transfer: true,
            allow_system_actions: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct FullSettings {
    pub account: AccountSettings,
    pub security: SecuritySettings,
    pub notifications: NotificationSettings,
    pub connection: ConnectionSettings,
    pub file_transfer: FileTransferSettings,
    pub permissions: PermissionSettings,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct DeviceConfig {
    pub device_id: String,
    pub device_name: String,
    pub signaling_url: String,
    pub quality_preset: QualityPreset,
    pub max_fps: u8,
    pub unattended_salt: Option<String>,
    pub unattended_hash: Option<String>,
    pub address_book: Vec<AddressBookEntry>,
    pub devices: Vec<DeviceRecord>,
    pub groups: Vec<String>,
    pub tags: Vec<TagDef>,
    pub session_history: Vec<SessionLogEntry>,
    pub transfer_history: Vec<TransferLogEntry>,
    pub settings: FullSettings,
}

impl Default for DeviceConfig {
    fn default() -> Self {
        let host_name = std::env::var("COMPUTERNAME")
            .or_else(|_| std::env::var("HOSTNAME"))
            .unwrap_or_else(|_| "VeloDesk-PC".to_string());
        let default_sig = option_env!("VELODESK_SIGNALING_URL")
            .unwrap_or("wss://velodesk.demoprogram.cloud/ws")
            .to_string();
        Self {
            device_id: generate_device_id(),
            device_name: host_name,
            signaling_url: default_sig,
            quality_preset: QualityPreset::Balanced,
            max_fps: 30,
            unattended_salt: None,
            unattended_hash: None,
            address_book: Vec::new(),
            devices: Vec::new(),
            groups: vec![
                "Umum".to_string(),
                "Kantor".to_string(),
                "Lab Komputer".to_string(),
                "Server".to_string(),
            ],
            tags: vec![
                TagDef { name: "Penting".to_string(), color: "rose".to_string() },
                TagDef { name: "Server".to_string(), color: "blue".to_string() },
                TagDef { name: "Operasional".to_string(), color: "emerald".to_string() },
            ],
            session_history: Vec::new(),
            transfer_history: Vec::new(),
            settings: FullSettings::default(),
        }
    }
}

pub fn config_file_path() -> PathBuf {
    let base = dirs::config_dir().unwrap_or_else(|| PathBuf::from("."));
    base.join("velodesk").join("device.json")
}

pub fn load_or_create_config() -> DeviceConfig {
    let path = config_file_path();
    if let Ok(raw) = fs::read_to_string(&path) {
        if let Ok(mut cfg) = serde_json::from_str::<DeviceConfig>(&raw) {
            // Migrate any legacy address_book entries into rich DeviceRecord list.
            let mut migrated = false;
            for ab in &cfg.address_book {
                if !cfg.devices.iter().any(|d| d.id == ab.id) {
                    cfg.devices.push(DeviceRecord {
                        id: ab.id.clone(),
                        alias: ab.alias.clone(),
                        platform: ab.platform,
                        os_label: format_platform_label(ab.platform),
                        last_connected_at: ab.last_connected_at.clone(),
                        ..Default::default()
                    });
                    migrated = true;
                }
            }
            if migrated {
                let _ = save_config(&cfg);
            }
            return cfg;
        }
    }
    let cfg = DeviceConfig::default();
    let _ = save_config(&cfg);
    cfg
}

pub fn format_platform_label(platform: Platform) -> String {
    match platform {
        Platform::Windows => "Windows".to_string(),
        Platform::Macos => "macOS".to_string(),
        Platform::Linux => "Linux".to_string(),
        Platform::Unknown => "Desktop".to_string(),
    }
}

pub fn save_config(cfg: &DeviceConfig) -> Result<(), String> {
    let path = config_file_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    fs::write(path, json).map_err(|e| e.to_string())
}

pub fn chat_history_path() -> PathBuf {
    let base = dirs::config_dir().unwrap_or_else(|| PathBuf::from("."));
    base.join("velodesk").join("chat_history.json")
}

pub fn load_chat_history() -> Vec<ChatMessageRecord> {
    let path = chat_history_path();
    if let Ok(raw) = fs::read_to_string(path) {
        if let Ok(items) = serde_json::from_str::<Vec<ChatMessageRecord>>(&raw) {
            return items;
        }
    }
    Vec::new()
}

pub fn save_chat_history(items: &[ChatMessageRecord]) -> Result<(), String> {
    let path = chat_history_path();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let start = items.len().saturating_sub(250);
    let json = serde_json::to_string(&items[start..]).map_err(|e| e.to_string())?;
    fs::write(path, json).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_device_json_deserializes_with_defaults() {
        let legacy = r#"{
          "device_id": "606776243",
          "device_name": "TEST-PC",
          "signaling_url": "ws://127.0.0.1:8787/ws",
          "quality_preset": "balanced",
          "max_fps": 30,
          "unattended_salt": null,
          "unattended_hash": null,
          "address_book": []
        }"#;
        let cfg: DeviceConfig = serde_json::from_str(legacy).unwrap();
        assert_eq!(cfg.device_id, "606776243");
        assert!(cfg.settings.permissions.allow_control);
        assert_eq!(cfg.settings.connection.connection_port, 21118);
    }
}
