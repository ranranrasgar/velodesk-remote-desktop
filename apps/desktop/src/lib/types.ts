export type Platform = "windows" | "macos" | "linux" | "unknown";

export type QualityPreset = "performance" | "balanced" | "ultra";

export type MouseButtonKind = "left" | "right" | "middle" | "back" | "forward";

export type NavTab =
  | "home"
  | "remote"
  | "files"
  | "chat"
  | "snip"
  | "devices"
  | "sessions"
  | "contacts"
  | "settings";

export interface ChatMessageRecord {
  id: string;
  peer_id: string;
  peer_name: string;
  sender_id: string;
  sender_name: string;
  is_self: boolean;
  kind: "text" | "image" | "file" | string;
  text: string;
  file_name?: string | null;
  file_size?: number | null;
  mime?: string | null;
  data_url?: string | null;
  local_path?: string | null;
  ts_ms: number;
  delivered: boolean;
}

export interface ClipboardSnippet {
  id: string;
  direction: "to_remote" | "from_remote" | "copy_text";
  text: string;
  ts: number;
}

export interface DisplaySummary {
  index: number;
  name: string;
  width: number;
  height: number;
  is_primary: boolean;
}

export interface IceServerConfig {
  urls: string[];
  username?: string;
  credential?: string;
}

export interface AddressBookEntry {
  id: string;
  alias: string;
  platform: Platform;
  last_connected_at: string;
}

export interface DeviceRecord {
  id: string;
  alias: string;
  group: string;
  tags: string[];
  notes: string;
  favorite: boolean;
  platform: Platform;
  os_label: string;
  last_ip?: string | null;
  agent_version: string;
  last_connected_at: string;
}

export interface TagDef {
  name: string;
  color: string;
}

export interface SessionLogEntry {
  id: string;
  device_id: string;
  device_name: string;
  peer_ip: string;
  peer_os: string;
  operator: string;
  direction: "outgoing" | "incoming" | string;
  mode: "remote_control" | "file_transfer" | string;
  started_at_unix: number;
  duration_secs: number;
  status: "aktif" | "selesai" | "ditolak" | string;
}

export interface TransferLogEntry {
  id: string;
  file_name: string;
  direction: "upload" | "download" | string;
  peer_id: string;
  peer_name: string;
  size_bytes: number;
  status: "selesai" | "gagal" | "dibatalkan" | string;
  timestamp_unix: number;
  local_path: string;
  remote_path: string;
}

export interface AccountSettings {
  organization_name: string;
  operator_name: string;
  role_label: string;
}

export interface SecuritySettings {
  require_prompt_for_unknown: boolean;
  auto_refresh_pin_after_session: boolean;
  lock_on_session_end: boolean;
  encrypt_connection: boolean;
}

export interface NotificationSettings {
  sound_on_incoming: boolean;
  toast_on_incoming: boolean;
  toast_on_transfer_done: boolean;
}

export interface ConnectionSettings {
  remote_resolution: string;
  color_depth: string;
  low_bw_compression: boolean;
  reduce_animations: boolean;
  dim_remote_screen: boolean;
  connection_port: number;
  transport_protocol: string;
  timeout_minutes: number;
}

export interface FileTransferSettings {
  default_download_dir: string;
  overwrite_existing: boolean;
  confirm_incoming_files: boolean;
  max_file_size_mb: number;
}

export interface PermissionSettings {
  allow_control: boolean;
  allow_clipboard: boolean;
  allow_file_transfer: boolean;
  allow_system_actions: boolean;
}

export interface FullSettings {
  account: AccountSettings;
  security: SecuritySettings;
  notifications: NotificationSettings;
  connection: ConnectionSettings;
  file_transfer: FileTransferSettings;
  permissions: PermissionSettings;
}

export interface LanPeerInfo {
  device_id: string;
  formatted_id: string;
  device_name: string;
  platform: Platform;
  ip: string;
  ws_port: number;
  ws_url: string;
  unattended_enabled: boolean;
  last_seen_ms: number;
}

export interface LanStatusSnapshot {
  local_ws_url: string;
  direct_port: number;
  local_ips: string[];
  peers: LanPeerInfo[];
}

export interface HostIdentity {
  device_id: string;
  formatted_id: string;
  device_name: string;
  platform: Platform;
  os_label: string;
  pin: string;
  unattended_enabled: boolean;
  signaling_url: string;
  local_ws_url: string;
  direct_port: number;
  local_ips: string[];
  quality_preset: QualityPreset;
  max_fps: number;
  monitors: DisplaySummary[];
  address_book: AddressBookEntry[];
  devices: DeviceRecord[];
  groups: string[];
  tags: TagDef[];
  session_history: SessionLogEntry[];
  transfer_history: TransferLogEntry[];
  settings: FullSettings;
}

export interface FsEntryInfo {
  name: string;
  path: string;
  is_dir: boolean;
  size: number;
  modified_unix: number;
}

export interface DriveVolumeInfo {
  name: string;
  root_path: string;
  free_bytes: number;
  total_bytes: number;
}

export interface LocalFsListResult {
  current_path: string;
  parent_path?: string | null;
  entries: FsEntryInfo[];
  drives: DriveVolumeInfo[];
  error?: string | null;
}

export interface HostFsDownloadPayload {
  file_id: string;
  file_name: string;
  size: number;
  sha256: string;
  bytes: number[];
}

export interface HostFsActionResult {
  response_control?: ControlMessage | null;
  download_payload?: HostFsDownloadPayload | null;
}

export interface TransferQueueItem {
  id: string;
  fileName: string;
  direction: "upload" | "download";
  peerId: string;
  peerName: string;
  totalBytes: number;
  transferredBytes: number;
  speedBps: number;
  status: "menunggu" | "berjalan" | "jeda" | "selesai" | "gagal" | "dibatalkan";
  localPath: string;
  remotePath: string;
  error?: string;
}

export interface NotificationItem {
  id: string;
  title: string;
  detail: string;
  ts: number;
  kind: "info" | "success" | "warning" | "error";
  read: boolean;
}

export type SignalingMessage =
  | {
      type: "register";
      device_id: string;
      device_name: string;
      platform: Platform;
      version: string;
      unattended_enabled: boolean;
    }
  | {
      type: "registered";
      device_id: string;
      ice_servers: IceServerConfig[];
    }
  | {
      type: "connect_request";
      session_id: string;
      target_id: string;
      viewer_id: string;
      viewer_name: string;
      mode: "pin_or_password" | "interactive_prompt";
    }
  | {
      type: "connect_challenge";
      session_id: string;
      target_id: string;
      salt: string;
      nonce: string;
      unattended_available: boolean;
    }
  | {
      type: "connect_auth";
      session_id: string;
      target_id: string;
      proof: string;
    }
  | {
      type: "connect_accepted";
      session_id: string;
      target_id: string;
      host_name: string;
      host_platform: Platform;
      monitors: DisplaySummary[];
    }
  | {
      type: "connect_rejected";
      session_id: string;
      target_id: string;
      reason: string;
    }
  | {
      type: "rtc_offer";
      session_id: string;
      target_id: string;
      sdp: string;
    }
  | {
      type: "rtc_answer";
      session_id: string;
      target_id: string;
      sdp: string;
    }
  | {
      type: "rtc_ice_candidate";
      session_id: string;
      target_id: string;
      candidate: string;
      sdp_mid?: string | null;
      sdp_m_line_index?: number | null;
    }
  | {
      type: "disconnect";
      session_id: string;
      target_id: string;
      reason?: string | null;
    }
  | { type: "ping"; ts: number }
  | { type: "pong"; ts: number }
  | { type: "error"; code: string; message: string };

export type ControlMessage =
  | {
      type: "mouse_move";
      x_norm: number;
      y_norm: number;
      monitor_index: number;
    }
  | {
      type: "mouse_button";
      button: MouseButtonKind;
      pressed: boolean;
      x_norm: number;
      y_norm: number;
      monitor_index: number;
    }
  | {
      type: "mouse_wheel";
      delta_x: number;
      delta_y: number;
    }
  | {
      type: "key_event";
      code: string;
      key: string;
      pressed: boolean;
      ctrl: boolean;
      alt: boolean;
      shift: boolean;
      meta: boolean;
    }
  | { type: "release_all_keys" }
  | { type: "send_sas" }
  | { type: "select_monitor"; monitor_index: number }
  | { type: "set_quality"; preset: QualityPreset; max_fps: number }
  | { type: "request_keyframe" }
  | { type: "monitors_updated"; monitors: DisplaySummary[] }
  | { type: "clipboard_update"; text: string }
  | { type: "clipboard_pull_request"; req_id: string }
  | { type: "clipboard_pull_response"; req_id: string; text: string }
  | { type: "copy_selection_request"; req_id: string }
  | {
      type: "chat_text";
      msg_id: string;
      sender_id: string;
      sender_name: string;
      text: string;
      ts_ms: number;
    }
  | {
      type: "chat_attachment_meta";
      msg_id: string;
      sender_id: string;
      sender_name: string;
      file_id: string;
      file_name: string;
      mime: string;
      size: number;
      is_image: boolean;
      caption: string;
      ts_ms: number;
    }
  | { type: "file_offer"; file_id: string; name: string; size: number }
  | { type: "file_ack"; file_id: string; accepted: boolean; reason?: string | null }
  | { type: "file_complete"; file_id: string; sha256: string }
  | { type: "fs_list_request"; req_id: string; path?: string | null }
  | {
      type: "fs_list_response";
      req_id: string;
      current_path: string;
      parent_path?: string | null;
      entries: FsEntryInfo[];
      drives: DriveVolumeInfo[];
      error?: string | null;
    }
  | {
      type: "fs_download_request";
      req_id: string;
      remote_path: string;
      file_id: string;
    }
  | {
      type: "fs_upload_init";
      file_id: string;
      dest_dir: string;
      file_name: string;
      size: number;
    }
  | {
      type: "fs_mkdir_request";
      req_id: string;
      parent_dir: string;
      folder_name: string;
    }
  | { type: "fs_delete_request"; req_id: string; path: string }
  | { type: "fs_op_response"; req_id: string; ok: boolean; message: string }
  | {
      type: "permissions_summary";
      allow_control: boolean;
      allow_clipboard: boolean;
      allow_file_transfer: boolean;
    }
  | { type: "remote_action_request"; action: "lock_screen" }
  | { type: "cursor_shape"; shape: string }
  | { type: "audio_toggle"; enabled: boolean }
  | {
      type: "call_invite";
      call_id: string;
      with_video: boolean;
      caller_name: string;
    }
  | {
      type: "call_accept";
      call_id: string;
      with_video: boolean;
      callee_name: string;
    }
  | { type: "call_reject"; call_id: string; reason?: string | null }
  | { type: "call_end"; call_id: string }
  | { type: "call_rtc_offer"; call_id: string; sdp: string }
  | { type: "call_rtc_answer"; call_id: string; sdp: string }
  | {
      type: "call_rtc_ice";
      call_id: string;
      candidate: string;
      sdp_mid?: string | null;
      sdp_m_line_index?: number | null;
    }
  | {
      type: "call_media_state";
      call_id: string;
      mic_enabled: boolean;
      cam_enabled: boolean;
    }
  | { type: "heartbeat"; ts_ms: number }
  | { type: "heartbeat_ack"; ts_ms: number };

export type TransportRoute = "connecting" | "webrtc_p2p" | "webrtc_turn" | "ws_relay";

export interface IncomingHostSession {
  sessionId: string;
  viewerId: string;
  viewerName: string;
  authMode: "pin_or_password" | "interactive_prompt";
  status: "pending_prompt" | "authenticating" | "active";
  transportRoute: TransportRoute;
  startedAt: number;
}

export interface OutgoingViewerSession {
  sessionId: string;
  targetId: string;
  hostName: string;
  hostPlatform: Platform;
  hostIp: string;
  monitors: DisplaySummary[];
  activeMonitor: number;
  preset: QualityPreset;
  maxFps: number;
  desiredTab: "remote" | "files";
  status: "requesting" | "awaiting_pin" | "connecting" | "connected" | "closed";
  transportRoute: TransportRoute;
  rttMs: number | null;
  fps: number;
  startedAt: number;
  error?: string;
}
