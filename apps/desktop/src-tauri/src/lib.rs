mod audio_loopback;
mod config;
mod elevation;
mod fs_ops;
mod lan_direct;

use capture::{
    capture_display_jpeg, create_capturer, current_cursor_css, CaptureTick, DisplayDescriptor,
    TileDiffEncoder,
};
use config::{
    format_platform_label, load_chat_history, load_or_create_config, save_chat_history, save_config,
    AddressBookEntry, ChatMessageRecord, DeviceConfig, DeviceRecord, FullSettings, SessionLogEntry,
    TagDef, TransferLogEntry,
};
use fs_ops::{
    create_folder, delete_path, list_directory, lock_workstation, open_local_path,
    read_file_for_transfer, reveal_local_path, save_file_to_dir, LocalFsListResult, SavedFileInfo,
};
use input::{apply_control_input, create_injector, init_input_thread, trigger_copy_shortcut};
use lan_direct::{
    probe_direct_peer, send_lan_chat_http, LanChatPacket, LanDirectRuntime, LanPeerInfo,
    LanStatusSnapshot,
};
use remote_core::{
    compute_challenge_proof, compute_salted_hash, encode_json_control, format_device_id,
    generate_nonce, generate_numeric_pin, generate_salt, normalize_device_id, split_video_frame,
    verify_challenge_proof, ControlMessage, DisplaySummary, Platform, QualityPreset,
    RemoteSystemAction, MAX_CHUNK_PAYLOAD,
};
use serde::Serialize;
use signaling_server::LocalPeerMeta;
use std::borrow::Cow;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{Emitter, Manager, State};
use tracing::warn;

#[derive(Clone, Serialize)]
struct HostIdentityResponse {
    device_id: String,
    formatted_id: String,
    device_name: String,
    platform: Platform,
    os_label: String,
    pin: String,
    unattended_enabled: bool,
    signaling_url: String,
    local_ws_url: String,
    direct_port: u16,
    local_ips: Vec<String>,
    quality_preset: QualityPreset,
    max_fps: u8,
    monitors: Vec<DisplaySummary>,
    address_book: Vec<AddressBookEntry>,
    devices: Vec<DeviceRecord>,
    groups: Vec<String>,
    tags: Vec<TagDef>,
    session_history: Vec<SessionLogEntry>,
    transfer_history: Vec<TransferLogEntry>,
    settings: FullSettings,
}

#[derive(Clone, Serialize)]
struct AuthChallengeResponse {
    salt: String,
    nonce: String,
    unattended_available: bool,
}

#[derive(Clone, Serialize)]
struct HostFsDownloadPayload {
    file_id: String,
    file_name: String,
    size: u64,
    sha256: String,
    bytes: Vec<u8>,
}

#[derive(Clone, Serialize)]
struct HostFsActionResult {
    response_control: Option<ControlMessage>,
    download_payload: Option<HostFsDownloadPayload>,
}

struct PendingChallenge {
    nonce: String,
    expected_pin_hash: String,
    expected_unattended_hash: Option<String>,
}

#[derive(Clone)]
struct StreamRuntimeOptions {
    monitor_index: usize,
    preset: QualityPreset,
    max_fps: u8,
}

struct ActiveStreamHandle {
    stop_flag: Arc<AtomicBool>,
    audio_enabled: Arc<AtomicBool>,
    options: Arc<Mutex<StreamRuntimeOptions>>,
    force_keyframe: Arc<AtomicBool>,
    mailbox: Arc<(Mutex<Option<(CaptureTick, StreamRuntimeOptions)>>, Condvar)>,
}

struct CachedDisplays {
    list: Vec<DisplayDescriptor>,
    refreshed_at: Instant,
}

enum InputWorkerJob {
    Control {
        message: ControlMessage,
        displays: Vec<DisplayDescriptor>,
        active_monitor: usize,
    },
    CopyShortcut,
    ReleaseAll,
}

fn spawn_input_worker() -> std::sync::mpsc::Sender<InputWorkerJob> {
    let (tx, rx) = std::sync::mpsc::channel::<InputWorkerJob>();
    std::thread::Builder::new()
        .name("velodesk-input-worker".to_string())
        .spawn(move || {
            init_input_thread();
            let mut injector = create_injector();
            let mut backlog = std::collections::VecDeque::new();

            while let Ok(first) = rx.recv() {
                backlog.push_back(first);
                while let Ok(more) = rx.try_recv() {
                    // Coalesce consecutive pending MouseMove events without reordering clicks/keys.
                    if let (
                        Some(InputWorkerJob::Control {
                            message: ControlMessage::MouseMove { .. },
                            ..
                        }),
                        InputWorkerJob::Control {
                            message: ControlMessage::MouseMove { .. },
                            ..
                        },
                    ) = (backlog.back(), &more)
                    {
                        backlog.pop_back();
                    }
                    backlog.push_back(more);
                }

                while let Some(job) = backlog.pop_front() {
                    match job {
                        InputWorkerJob::Control {
                            message,
                            displays,
                            active_monitor,
                        } => {
                            if let Err(e) = apply_control_input(
                                injector.as_mut(),
                                &message,
                                &displays,
                                active_monitor,
                            ) {
                                warn!("Input injection failed: {e}");
                            }
                        }
                        InputWorkerJob::CopyShortcut => {
                            let _ = trigger_copy_shortcut(injector.as_mut());
                        }
                        InputWorkerJob::ReleaseAll => {
                            let _ = injector.release_all_keys();
                        }
                    }
                }
            }
        })
        .expect("failed to spawn input worker thread");
    tx
}

struct AppRuntimeState {
    config: Mutex<DeviceConfig>,
    chat_history: Mutex<Vec<ChatMessageRecord>>,
    pin: Mutex<String>,
    challenges: Mutex<HashMap<String, PendingChallenge>>,
    streams: Mutex<HashMap<String, ActiveStreamHandle>>,
    input_tx: std::sync::mpsc::Sender<InputWorkerJob>,
    displays_cache: Mutex<CachedDisplays>,
    lan: LanDirectRuntime,
}

impl AppRuntimeState {
    fn new() -> Self {
        let cfg = load_or_create_config();
        let chat_history = load_chat_history();
        let initial_displays = create_capturer().displays().unwrap_or_default();
        let lan = LanDirectRuntime::start(LocalPeerMeta {
            device_id: cfg.device_id.clone(),
            device_name: cfg.device_name.clone(),
            platform: Platform::current(),
            unattended_enabled: cfg.unattended_hash.is_some(),
        });
        Self {
            config: Mutex::new(cfg),
            chat_history: Mutex::new(chat_history),
            pin: Mutex::new(generate_numeric_pin(6)),
            challenges: Mutex::new(HashMap::new()),
            streams: Mutex::new(HashMap::new()),
            input_tx: spawn_input_worker(),
            displays_cache: Mutex::new(CachedDisplays {
                list: initial_displays,
                refreshed_at: Instant::now(),
            }),
            lan,
        }
    }

    fn refresh_displays(&self) -> Vec<DisplayDescriptor> {
        let mut cache = self.displays_cache.lock().unwrap();
        if let Ok(fresh) = create_capturer().displays() {
            cache.list = fresh;
            cache.refreshed_at = Instant::now();
        }
        cache.list.clone()
    }

    fn cached_displays(&self) -> Vec<DisplayDescriptor> {
        const DISPLAY_INPUT_CACHE_TTL: Duration = Duration::from_secs(3);
        let cache = self.displays_cache.lock().unwrap();
        if !cache.list.is_empty() && cache.refreshed_at.elapsed() < DISPLAY_INPUT_CACHE_TTL {
            return cache.list.clone();
        }
        drop(cache);
        self.refresh_displays()
    }

    fn sync_lan_meta(&self, cfg: &DeviceConfig) {
        self.lan.update_meta(LocalPeerMeta {
            device_id: cfg.device_id.clone(),
            device_name: cfg.device_name.clone(),
            platform: Platform::current(),
            unattended_enabled: cfg.unattended_hash.is_some(),
        });
    }

    fn build_identity_response(&self) -> HostIdentityResponse {
        let cfg = self.config.lock().unwrap().clone();
        let pin = self.pin.lock().unwrap().clone();
        let displays = self.refresh_displays();
        let lan_snap = self.lan.snapshot();
        let plat = Platform::current();

        HostIdentityResponse {
            formatted_id: format_device_id(&cfg.device_id),
            device_id: cfg.device_id,
            device_name: cfg.device_name,
            platform: plat,
            os_label: format_platform_label(plat),
            pin,
            unattended_enabled: cfg.unattended_hash.is_some(),
            signaling_url: cfg.signaling_url,
            local_ws_url: lan_snap.local_ws_url,
            direct_port: lan_snap.direct_port,
            local_ips: lan_snap.local_ips,
            quality_preset: cfg.quality_preset,
            max_fps: cfg.max_fps,
            monitors: displays.into_iter().map(|d| d.summary).collect(),
            address_book: cfg.address_book,
            devices: cfg.devices,
            groups: cfg.groups,
            tags: cfg.tags,
            session_history: cfg.session_history,
            transfer_history: cfg.transfer_history,
            settings: cfg.settings,
        }
    }
}

#[tauri::command]
fn get_host_identity(state: State<'_, AppRuntimeState>) -> HostIdentityResponse {
    state.build_identity_response()
}

#[tauri::command]
fn get_lan_status(state: State<'_, AppRuntimeState>) -> LanStatusSnapshot {
    state.lan.snapshot()
}

#[tauri::command]
async fn resolve_direct_ip_peer(address: String) -> Result<LanPeerInfo, String> {
    probe_direct_peer(&address).await
}

#[tauri::command]
fn refresh_pin(state: State<'_, AppRuntimeState>) -> String {
    let mut pin_guard = state.pin.lock().unwrap();
    *pin_guard = generate_numeric_pin(6);
    pin_guard.clone()
}

#[tauri::command]
fn set_unattended_password(
    state: State<'_, AppRuntimeState>,
    password: Option<String>,
) -> Result<bool, String> {
    let mut cfg = state.config.lock().unwrap();
    match password.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        Some(pw) => {
            let salt = generate_salt();
            let hash = compute_salted_hash(&pw, &salt);
            cfg.unattended_salt = Some(salt);
            cfg.unattended_hash = Some(hash);
        }
        None => {
            cfg.unattended_salt = None;
            cfg.unattended_hash = None;
        }
    }
    let enabled = cfg.unattended_hash.is_some();
    save_config(&cfg)?;
    state.sync_lan_meta(&cfg);
    Ok(enabled)
}

#[tauri::command]
fn update_settings(
    state: State<'_, AppRuntimeState>,
    device_name: String,
    signaling_url: String,
    quality_preset: QualityPreset,
    max_fps: u8,
) -> Result<HostIdentityResponse, String> {
    {
        let mut cfg = state.config.lock().unwrap();
        cfg.device_name = device_name;
        cfg.signaling_url = signaling_url;
        cfg.quality_preset = quality_preset;
        cfg.max_fps = max_fps.clamp(5, 60);
        save_config(&cfg)?;
        state.sync_lan_meta(&cfg);
    }
    Ok(state.build_identity_response())
}

#[tauri::command]
fn update_full_settings(
    state: State<'_, AppRuntimeState>,
    device_name: String,
    signaling_url: String,
    quality_preset: QualityPreset,
    max_fps: u8,
    settings: FullSettings,
) -> Result<HostIdentityResponse, String> {
    {
        let mut cfg = state.config.lock().unwrap();
        cfg.device_name = device_name;
        cfg.signaling_url = signaling_url;
        cfg.quality_preset = quality_preset;
        cfg.max_fps = max_fps.clamp(5, 60);
        cfg.settings = settings;
        save_config(&cfg)?;
        state.sync_lan_meta(&cfg);
    }
    Ok(state.build_identity_response())
}

#[tauri::command]
fn reset_full_settings(state: State<'_, AppRuntimeState>) -> Result<HostIdentityResponse, String> {
    {
        let mut cfg = state.config.lock().unwrap();
        let def = DeviceConfig::default();
        cfg.signaling_url = def.signaling_url;
        cfg.quality_preset = def.quality_preset;
        cfg.max_fps = def.max_fps;
        cfg.settings = FullSettings::default();
        save_config(&cfg)?;
        state.sync_lan_meta(&cfg);
    }
    Ok(state.build_identity_response())
}

#[tauri::command]
fn save_address_book_entry(
    state: State<'_, AppRuntimeState>,
    id: String,
    alias: String,
    platform: Platform,
) -> Result<Vec<AddressBookEntry>, String> {
    let norm_id = normalize_device_id(&id).unwrap_or_else(|_| id.trim().to_string());
    let mut cfg = state.config.lock().unwrap();
    cfg.address_book.retain(|e| e.id != norm_id);
    let ts = now_unix().to_string();
    cfg.address_book.insert(
        0,
        AddressBookEntry {
            id: norm_id.clone(),
            alias: alias.clone(),
            platform,
            last_connected_at: ts.clone(),
        },
    );
    cfg.address_book.truncate(40);

    if let Some(existing) = cfg.devices.iter_mut().find(|d| d.id == norm_id) {
        if existing.alias.trim().is_empty() || existing.alias == norm_id {
            existing.alias = alias;
        }
        existing.platform = platform;
        existing.os_label = format_platform_label(platform);
        existing.last_connected_at = ts;
    } else {
        cfg.devices.insert(
            0,
            DeviceRecord {
                id: norm_id,
                alias,
                platform,
                os_label: format_platform_label(platform),
                last_connected_at: ts,
                ..Default::default()
            },
        );
    }

    save_config(&cfg)?;
    Ok(cfg.address_book.clone())
}

#[tauri::command]
fn remove_address_book_entry(
    state: State<'_, AppRuntimeState>,
    id: String,
) -> Result<Vec<AddressBookEntry>, String> {
    let mut cfg = state.config.lock().unwrap();
    cfg.address_book.retain(|e| e.id != id);
    cfg.devices.retain(|d| d.id != id);
    save_config(&cfg)?;
    Ok(cfg.address_book.clone())
}

#[tauri::command]
fn upsert_device(
    state: State<'_, AppRuntimeState>,
    mut record: DeviceRecord,
) -> Result<Vec<DeviceRecord>, String> {
    let clean_id = normalize_device_id(&record.id).unwrap_or_else(|_| record.id.trim().to_string());
    if clean_id.is_empty() {
        return Err("ID atau alamat perangkat tidak boleh kosong".to_string());
    }
    record.id = clean_id.clone();
    if record.alias.trim().is_empty() {
        record.alias = format_device_id(&clean_id);
    }
    if record.os_label.trim().is_empty() {
        record.os_label = format_platform_label(record.platform);
    }

    let mut cfg = state.config.lock().unwrap();
    if !record.group.trim().is_empty() && !cfg.groups.contains(&record.group) {
        cfg.groups.push(record.group.clone());
    }
    if let Some(pos) = cfg.devices.iter().position(|d| d.id == clean_id) {
        cfg.devices[pos] = record.clone();
    } else {
        cfg.devices.insert(0, record.clone());
    }
    save_config(&cfg)?;
    Ok(cfg.devices.clone())
}

#[tauri::command]
fn delete_device(
    state: State<'_, AppRuntimeState>,
    id: String,
) -> Result<Vec<DeviceRecord>, String> {
    let mut cfg = state.config.lock().unwrap();
    cfg.devices.retain(|d| d.id != id);
    cfg.address_book.retain(|e| e.id != id);
    save_config(&cfg)?;
    Ok(cfg.devices.clone())
}

#[tauri::command]
fn add_group(state: State<'_, AppRuntimeState>, name: String) -> Result<Vec<String>, String> {
    let clean = name.trim().to_string();
    if clean.is_empty() {
        return Err("Nama grup tidak boleh kosong".to_string());
    }
    let mut cfg = state.config.lock().unwrap();
    if !cfg.groups.iter().any(|g| g.eq_ignore_ascii_case(&clean)) {
        cfg.groups.push(clean);
        save_config(&cfg)?;
    }
    Ok(cfg.groups.clone())
}

#[tauri::command]
fn delete_group(state: State<'_, AppRuntimeState>, name: String) -> Result<Vec<String>, String> {
    let mut cfg = state.config.lock().unwrap();
    if name != "Umum" {
        cfg.groups.retain(|g| g != &name);
        for d in &mut cfg.devices {
            if d.group == name {
                d.group = "Umum".to_string();
            }
        }
        save_config(&cfg)?;
    }
    Ok(cfg.groups.clone())
}

#[tauri::command]
fn add_tag(state: State<'_, AppRuntimeState>, tag: TagDef) -> Result<Vec<TagDef>, String> {
    let clean = tag.name.trim().to_string();
    if clean.is_empty() {
        return Err("Nama tag tidak boleh kosong".to_string());
    }
    let mut cfg = state.config.lock().unwrap();
    if !cfg.tags.iter().any(|t| t.name.eq_ignore_ascii_case(&clean)) {
        cfg.tags.push(TagDef {
            name: clean,
            color: tag.color,
        });
        save_config(&cfg)?;
    }
    Ok(cfg.tags.clone())
}

#[tauri::command]
fn delete_tag(state: State<'_, AppRuntimeState>, name: String) -> Result<Vec<TagDef>, String> {
    let mut cfg = state.config.lock().unwrap();
    cfg.tags.retain(|t| t.name != name);
    for d in &mut cfg.devices {
        d.tags.retain(|t| t != &name);
    }
    save_config(&cfg)?;
    Ok(cfg.tags.clone())
}

#[tauri::command]
fn record_session_start(
    state: State<'_, AppRuntimeState>,
    entry: SessionLogEntry,
) -> Result<Vec<SessionLogEntry>, String> {
    let mut cfg = state.config.lock().unwrap();
    cfg.session_history.retain(|s| s.id != entry.id);
    cfg.session_history.insert(0, entry);
    cfg.session_history.truncate(200);
    save_config(&cfg)?;
    Ok(cfg.session_history.clone())
}

#[tauri::command]
fn record_session_end(
    state: State<'_, AppRuntimeState>,
    session_id: String,
    status: String,
    duration_secs: u64,
) -> Result<Vec<SessionLogEntry>, String> {
    let mut cfg = state.config.lock().unwrap();
    if let Some(entry) = cfg.session_history.iter_mut().find(|s| s.id == session_id) {
        entry.status = status;
        entry.duration_secs = duration_secs;
        save_config(&cfg)?;
    }
    Ok(cfg.session_history.clone())
}

#[tauri::command]
fn delete_session_log(
    state: State<'_, AppRuntimeState>,
    session_id: String,
) -> Result<Vec<SessionLogEntry>, String> {
    let mut cfg = state.config.lock().unwrap();
    cfg.session_history.retain(|s| s.id != session_id);
    save_config(&cfg)?;
    Ok(cfg.session_history.clone())
}

#[tauri::command]
fn clear_session_history(state: State<'_, AppRuntimeState>) -> Result<Vec<SessionLogEntry>, String> {
    let mut cfg = state.config.lock().unwrap();
    cfg.session_history.retain(|s| s.status == "aktif");
    save_config(&cfg)?;
    Ok(cfg.session_history.clone())
}

#[tauri::command]
fn record_transfer_log(
    state: State<'_, AppRuntimeState>,
    entry: TransferLogEntry,
) -> Result<Vec<TransferLogEntry>, String> {
    let mut cfg = state.config.lock().unwrap();
    cfg.transfer_history.retain(|t| t.id != entry.id);
    cfg.transfer_history.insert(0, entry);
    cfg.transfer_history.truncate(200);
    save_config(&cfg)?;
    Ok(cfg.transfer_history.clone())
}

#[tauri::command]
fn clear_transfer_history(
    state: State<'_, AppRuntimeState>,
) -> Result<Vec<TransferLogEntry>, String> {
    let mut cfg = state.config.lock().unwrap();
    cfg.transfer_history.clear();
    save_config(&cfg)?;
    Ok(cfg.transfer_history.clone())
}

#[tauri::command]
fn create_auth_challenge(
    state: State<'_, AppRuntimeState>,
    session_id: String,
    use_unattended: bool,
) -> AuthChallengeResponse {
    let cfg = state.config.lock().unwrap().clone();
    let pin = state.pin.lock().unwrap().clone();
    let nonce = generate_nonce();

    let (salt, expected_unattended_hash) = if use_unattended {
        if let (Some(s), Some(h)) = (cfg.unattended_salt, cfg.unattended_hash) {
            (s, Some(h))
        } else {
            (generate_salt(), None)
        }
    } else {
        (generate_salt(), None)
    };

    let expected_pin_hash = compute_salted_hash(&pin, &salt);
    let unattended_available = expected_unattended_hash.is_some();

    state.challenges.lock().unwrap().insert(
        session_id,
        PendingChallenge {
            nonce: nonce.clone(),
            expected_pin_hash,
            expected_unattended_hash,
        },
    );

    AuthChallengeResponse {
        salt,
        nonce,
        unattended_available,
    }
}

#[tauri::command]
fn compute_viewer_proof(
    secret: String,
    salt: String,
    session_id: String,
    nonce: String,
) -> String {
    let salted_hash = compute_salted_hash(&secret, &salt);
    compute_challenge_proof(&salted_hash, &session_id, &nonce)
}

#[tauri::command]
fn verify_viewer_proof(
    state: State<'_, AppRuntimeState>,
    session_id: String,
    proof: String,
) -> bool {
    let Some(challenge) = state.challenges.lock().unwrap().remove(&session_id) else {
        return false;
    };
    if verify_challenge_proof(
        &challenge.expected_pin_hash,
        &session_id,
        &challenge.nonce,
        &proof,
    ) {
        return true;
    }
    if let Some(unattended_hash) = challenge.expected_unattended_hash {
        return verify_challenge_proof(&unattended_hash, &session_id, &challenge.nonce, &proof);
    }
    false
}

#[tauri::command]
fn get_host_control_url(
    state: State<'_, AppRuntimeState>,
    session_id: String,
) -> Result<String, String> {
    if !state.streams.lock().unwrap().contains_key(&session_id) {
        return Err("Sesi host tidak aktif".to_string());
    }
    let token = state.lan.register_control_token(&session_id);
    Ok(format!(
        "ws://127.0.0.1:{}/internal-control/{}?token={}",
        state.lan.direct_port, session_id, token
    ))
}

#[tauri::command]
fn start_host_stream(
    state: State<'_, AppRuntimeState>,
    session_id: String,
    monitor_index: usize,
    preset: QualityPreset,
    max_fps: u8,
) -> Result<String, String> {
    stop_host_stream_inner(&state, &session_id, false);

    let stop_flag = Arc::new(AtomicBool::new(false));
    let audio_enabled = Arc::new(AtomicBool::new(true));
    let force_keyframe = Arc::new(AtomicBool::new(true));
    let options = Arc::new(Mutex::new(StreamRuntimeOptions {
        monitor_index,
        preset,
        max_fps: max_fps.clamp(5, 60),
    }));

    let stream_tx = state.lan.register_stream_channel(&session_id);
    let stream_ws_url = format!(
        "ws://127.0.0.1:{}/internal-stream/{}",
        state.lan.direct_port, session_id
    );

    let mailbox: Arc<(Mutex<Option<(CaptureTick, StreamRuntimeOptions)>>, Condvar)> =
        Arc::new((Mutex::new(None), Condvar::new()));

    state.streams.lock().unwrap().insert(
        session_id.clone(),
        ActiveStreamHandle {
            stop_flag: stop_flag.clone(),
            audio_enabled: audio_enabled.clone(),
            options: options.clone(),
            force_keyframe: force_keyframe.clone(),
            mailbox: mailbox.clone(),
        },
    );

    audio_loopback::spawn_system_audio_loopback(
        &session_id,
        stop_flag.clone(),
        audio_enabled,
        stream_tx.clone(),
    );

    let cap_stop = stop_flag.clone();
    let cap_opts = options.clone();
    let cap_mailbox = mailbox.clone();
    let cap_stream_tx = stream_tx.clone();
    std::thread::Builder::new()
        .name(format!("velodesk-capture-{session_id}"))
        .spawn(move || {
            let mut capturer = create_capturer();
            let mut last_idle_notify = Instant::now();
            let mut last_cursor_poll = Instant::now() - Duration::from_millis(100);
            let mut last_cursor_css: Option<String> = None;

            while !cap_stop.load(Ordering::Relaxed) {
                let tick_start = Instant::now();
                let opts = cap_opts.lock().unwrap().clone();
                let frame_interval =
                    Duration::from_millis((1000 / u64::from(opts.max_fps.max(1))).max(14));

                if last_cursor_poll.elapsed() >= Duration::from_millis(50) {
                    last_cursor_poll = Instant::now();
                    if let Some(shape) = current_cursor_css() {
                        if last_cursor_css.as_deref() != Some(shape.as_str()) {
                            last_cursor_css = Some(shape.clone());
                            if let Ok(json_bytes) =
                                serde_json::to_vec(&ControlMessage::CursorShape { shape })
                            {
                                let _ = cap_stream_tx.try_send(encode_json_control(&json_bytes));
                            }
                        }
                    }
                }

                match capturer.capture_tick(opts.monitor_index) {
                    Ok(tick) => {
                        let should_push = match &tick {
                            CaptureTick::Frame(_) => true,
                            CaptureTick::Unchanged => {
                                if last_idle_notify.elapsed() >= Duration::from_millis(80) {
                                    last_idle_notify = Instant::now();
                                    true
                                } else {
                                    false
                                }
                            }
                        };
                        if should_push {
                            let (lock, cvar) = &*cap_mailbox;
                            let mut slot = lock.lock().unwrap();
                            let replace = match (&*slot, &tick) {
                                (Some((CaptureTick::Frame(_), _)), CaptureTick::Unchanged) => false,
                                _ => true,
                            };
                            if replace {
                                *slot = Some((tick, opts));
                                cvar.notify_one();
                            }
                        }
                    }
                    Err(e) => {
                        warn!("Screen capture tick failed: {e}");
                        std::thread::sleep(Duration::from_millis(200));
                        continue;
                    }
                }

                let elapsed = tick_start.elapsed();
                if elapsed < frame_interval {
                    std::thread::sleep(frame_interval - elapsed);
                }
            }
            cap_mailbox.1.notify_all();
        })
        .map_err(|e| e.to_string())?;

    let enc_stop = stop_flag;
    let enc_force = force_keyframe;
    let enc_mailbox = mailbox;
    std::thread::Builder::new()
        .name(format!("velodesk-encode-{session_id}"))
        .spawn(move || {
            let mut encoder = TileDiffEncoder::new();
            let mut frame_id: u32 = 1;

            loop {
                let item = {
                    let (lock, cvar) = &*enc_mailbox;
                    let mut guard = lock.lock().unwrap();
                    while guard.is_none() && !enc_stop.load(Ordering::Relaxed) {
                        guard = cvar.wait(guard).unwrap();
                    }
                    if enc_stop.load(Ordering::Relaxed) {
                        break;
                    }
                    guard.take()
                };

                let Some((tick, opts)) = item else {
                    continue;
                };

                if enc_force.swap(false, Ordering::Relaxed) {
                    encoder.force_keyframe();
                }

                if let Ok(regions) = encoder.encode_tick(tick, opts.monitor_index, opts.preset) {
                    for region in regions {
                        let chunks = split_video_frame(
                            frame_id,
                            region.monitor_index as u8,
                            region.encoding,
                            region.width,
                            region.height,
                            region.x,
                            region.y,
                            &region.jpeg_bytes,
                            MAX_CHUNK_PAYLOAD,
                        );
                        frame_id = frame_id.wrapping_add(1).max(1);
                        if stream_tx.is_closed() {
                            return;
                        }
                        if stream_tx.capacity() < chunks.len() {
                            if region.encoding == remote_core::FrameEncoding::Jpeg {
                                // Ensure a dropped full keyframe is immediately retried on the next tick.
                                encoder.force_keyframe();
                            }
                            continue;
                        }
                        for chunk in chunks {
                            if enc_stop.load(Ordering::Relaxed) {
                                return;
                            }
                            if let Err(tokio::sync::mpsc::error::TrySendError::Closed(_)) =
                                stream_tx.try_send(chunk)
                            {
                                return;
                            }
                        }
                    }
                }
            }
        })
        .map_err(|e| e.to_string())?;

    Ok(stream_ws_url)
}

fn stop_host_stream_inner(
    state: &AppRuntimeState,
    session_id: &str,
    apply_end_policies: bool,
) {
    let removed = state.streams.lock().unwrap().remove(session_id);
    if let Some(handle) = removed {
        handle.stop_flag.store(true, Ordering::Relaxed);
    }
    state.lan.unregister_stream_channel(session_id);
    state.lan.unregister_control_token(session_id);
    let _ = state.input_tx.send(InputWorkerJob::ReleaseAll);

    if apply_end_policies {
        let cfg = state.config.lock().unwrap().clone();
        if cfg.settings.security.auto_refresh_pin_after_session {
            *state.pin.lock().unwrap() = generate_numeric_pin(6);
        }
        if cfg.settings.security.lock_on_session_end {
            lock_workstation();
        }
    }
}

fn stop_all_host_streams(state: &AppRuntimeState) {
    let handles: Vec<ActiveStreamHandle> = state
        .streams
        .lock()
        .unwrap()
        .drain()
        .map(|(_, h)| h)
        .collect();
    for handle in handles {
        handle.stop_flag.store(true, Ordering::Relaxed);
    }
    let _ = state.input_tx.send(InputWorkerJob::ReleaseAll);
}

#[tauri::command]
fn stop_host_stream(state: State<'_, AppRuntimeState>, session_id: String) {
    stop_host_stream_inner(&state, &session_id, true);
}

#[tauri::command]
fn set_host_stream_options(
    state: State<'_, AppRuntimeState>,
    session_id: String,
    monitor_index: Option<usize>,
    preset: Option<QualityPreset>,
    max_fps: Option<u8>,
) {
    if let Some(handle) = state.streams.lock().unwrap().get(&session_id) {
        let mut trigger_kf = false;
        {
            let mut opts = handle.options.lock().unwrap();
            if let Some(idx) = monitor_index {
                if opts.monitor_index != idx {
                    opts.monitor_index = idx;
                    trigger_kf = true;
                }
            }
            if let Some(p) = preset {
                if opts.preset != p {
                    opts.preset = p;
                    trigger_kf = true;
                }
            }
            if let Some(fps) = max_fps {
                opts.max_fps = fps.clamp(5, 60);
            }
        }
        if trigger_kf {
            wake_host_keyframe(handle);
        }
    }
}

#[tauri::command]
fn request_host_keyframe(state: State<'_, AppRuntimeState>, session_id: String) {
    if let Some(handle) = state.streams.lock().unwrap().get(&session_id) {
        wake_host_keyframe(handle);
    }
}

#[tauri::command]
fn set_host_audio_enabled(state: State<'_, AppRuntimeState>, session_id: String, enabled: bool) {
    if let Some(handle) = state.streams.lock().unwrap().get(&session_id) {
        handle.audio_enabled.store(enabled, Ordering::Relaxed);
    }
}

fn wake_host_keyframe(handle: &ActiveStreamHandle) {
    handle.force_keyframe.store(true, Ordering::Relaxed);
    let opts = handle.options.lock().unwrap().clone();
    let (lock, cvar) = &*handle.mailbox;
    let mut guard = lock.lock().unwrap();
    if guard.is_none() {
        *guard = Some((CaptureTick::Unchanged, opts));
    }
    cvar.notify_one();
}

#[tauri::command]
async fn inject_remote_control(
    state: State<'_, AppRuntimeState>,
    session_id: String,
    message: ControlMessage,
) -> Result<(), String> {
    inject_control_inner(&state, &session_id, message)
}

/// Shared remote-input entry point used by both the Tauri IPC fallback and the
/// off-UI-thread local control socket (`/internal-control/{session_id}`).
fn inject_control_inner(
    state: &AppRuntimeState,
    session_id: &str,
    message: ControlMessage,
) -> Result<(), String> {
    let perms = state.config.lock().unwrap().settings.permissions.clone();

    match message {
        ControlMessage::ClipboardUpdate { text } => {
            if !perms.allow_clipboard {
                return Ok(());
            }
            if let Ok(mut cb) = arboard::Clipboard::new() {
                let _ = cb.set_text(text);
            }
            return Ok(());
        }
        ControlMessage::RemoteActionRequest { action } => {
            if !perms.allow_system_actions {
                return Err("Aksi sistem remote dinonaktifkan oleh Host".to_string());
            }
            match action {
                RemoteSystemAction::LockScreen => lock_workstation(),
            }
            return Ok(());
        }
        _ => {}
    }

    if !perms.allow_control {
        return Ok(());
    }

    let active_monitor = state
        .streams
        .lock()
        .unwrap()
        .get(session_id)
        .map(|h| h.options.lock().unwrap().monitor_index)
        .unwrap_or(0);

    let displays = state.cached_displays();

    state
        .input_tx
        .send(InputWorkerJob::Control {
            message,
            displays,
            active_monitor,
        })
        .map_err(|e| format!("Input worker offline: {e}"))
}

#[tauri::command]
async fn handle_host_fs_control(
    state: State<'_, AppRuntimeState>,
    message: ControlMessage,
) -> Result<HostFsActionResult, String> {
    let cfg = state.config.lock().unwrap().clone();
    let allow_fs = cfg.settings.permissions.allow_file_transfer;
    let allow_clipboard = cfg.settings.permissions.allow_clipboard;
    let allow_control = cfg.settings.permissions.allow_control;
    let max_mb = cfg.settings.file_transfer.max_file_size_mb;

    match message {
        ControlMessage::ClipboardPullRequest { req_id } => {
            if !allow_clipboard {
                return Ok(HostFsActionResult {
                    response_control: Some(ControlMessage::ClipboardPullResponse {
                        req_id,
                        text: String::new(),
                    }),
                    download_payload: None,
                });
            }
            let text = arboard::Clipboard::new()
                .and_then(|mut cb| cb.get_text())
                .unwrap_or_default();
            Ok(HostFsActionResult {
                response_control: Some(ControlMessage::ClipboardPullResponse { req_id, text }),
                download_payload: None,
            })
        }
        ControlMessage::CopySelectionRequest { req_id } => {
            if !allow_clipboard || !allow_control {
                return Ok(HostFsActionResult {
                    response_control: Some(ControlMessage::ClipboardPullResponse {
                        req_id,
                        text: String::new(),
                    }),
                    download_payload: None,
                });
            }
            let _ = state.input_tx.send(InputWorkerJob::CopyShortcut);
            tokio::time::sleep(Duration::from_millis(120)).await;
            let text = arboard::Clipboard::new()
                .and_then(|mut cb| cb.get_text())
                .unwrap_or_default();
            Ok(HostFsActionResult {
                response_control: Some(ControlMessage::ClipboardPullResponse { req_id, text }),
                download_payload: None,
            })
        }
        ControlMessage::FsListRequest { req_id, path } => {
            if !allow_fs {
                return Ok(HostFsActionResult {
                    response_control: Some(ControlMessage::FsListResponse {
                        req_id,
                        current_path: String::new(),
                        parent_path: None,
                        entries: Vec::new(),
                        drives: Vec::new(),
                        error: Some("Transfer file dinonaktifkan oleh izin Host".to_string()),
                    }),
                    download_payload: None,
                });
            }
            let res = list_directory(path.as_deref());
            Ok(HostFsActionResult {
                response_control: Some(ControlMessage::FsListResponse {
                    req_id,
                    current_path: res.current_path,
                    parent_path: res.parent_path,
                    entries: res.entries,
                    drives: res.drives,
                    error: res.error,
                }),
                download_payload: None,
            })
        }
        ControlMessage::FsMkdirRequest {
            req_id,
            parent_dir,
            folder_name,
        } => {
            let (ok, message) = if !allow_fs {
                (false, "Transfer file dinonaktifkan oleh Host".to_string())
            } else {
                match create_folder(&parent_dir, &folder_name) {
                    Ok(p) => (true, p),
                    Err(e) => (false, e),
                }
            };
            Ok(HostFsActionResult {
                response_control: Some(ControlMessage::FsOpResponse {
                    req_id,
                    ok,
                    message,
                }),
                download_payload: None,
            })
        }
        ControlMessage::FsDeleteRequest { req_id, path } => {
            let (ok, message) = if !allow_fs {
                (false, "Transfer file dinonaktifkan oleh Host".to_string())
            } else {
                match delete_path(&path) {
                    Ok(()) => (true, "Terhapus".to_string()),
                    Err(e) => (false, e),
                }
            };
            Ok(HostFsActionResult {
                response_control: Some(ControlMessage::FsOpResponse {
                    req_id,
                    ok,
                    message,
                }),
                download_payload: None,
            })
        }
        ControlMessage::FsDownloadRequest {
            req_id,
            remote_path,
            file_id,
        } => {
            if !allow_fs {
                return Ok(HostFsActionResult {
                    response_control: Some(ControlMessage::FsOpResponse {
                        req_id,
                        ok: false,
                        message: "Transfer file dinonaktifkan oleh Host".to_string(),
                    }),
                    download_payload: None,
                });
            }
            match read_file_for_transfer(&remote_path, max_mb) {
                Ok((file_name, bytes, sha256)) => Ok(HostFsActionResult {
                    response_control: None,
                    download_payload: Some(HostFsDownloadPayload {
                        file_id,
                        file_name,
                        size: bytes.len() as u64,
                        sha256,
                        bytes,
                    }),
                }),
                Err(e) => Ok(HostFsActionResult {
                    response_control: Some(ControlMessage::FsOpResponse {
                        req_id,
                        ok: false,
                        message: e,
                    }),
                    download_payload: None,
                }),
            }
        }
        _ => Ok(HostFsActionResult {
            response_control: None,
            download_payload: None,
        }),
    }
}

#[tauri::command]
fn fs_list_local(path: Option<String>) -> LocalFsListResult {
    list_directory(path.as_deref())
}

#[tauri::command]
fn fs_create_folder(parent_dir: String, folder_name: String) -> Result<String, String> {
    create_folder(&parent_dir, &folder_name)
}

#[tauri::command]
fn fs_delete_local(path: String) -> Result<(), String> {
    delete_path(&path)
}

#[tauri::command]
fn fs_open_local(path: String) -> Result<(), String> {
    open_local_path(&path)
}

#[tauri::command]
fn fs_reveal_local(path: String) -> Result<(), String> {
    reveal_local_path(&path)
}

#[tauri::command]
fn fs_read_local_file(
    state: State<'_, AppRuntimeState>,
    path: String,
) -> Result<HostFsDownloadPayload, String> {
    let max_mb = state.config.lock().unwrap().settings.file_transfer.max_file_size_mb;
    let (file_name, bytes, sha256) = read_file_for_transfer(&path, max_mb)?;
    Ok(HostFsDownloadPayload {
        file_id: uuid::Uuid::new_v4().to_string(),
        file_name,
        size: bytes.len() as u64,
        sha256,
        bytes,
    })
}

#[tauri::command]
fn fs_save_file_to_dir(
    state: State<'_, AppRuntimeState>,
    dest_dir: Option<String>,
    file_name: String,
    bytes: Vec<u8>,
) -> Result<SavedFileInfo, String> {
    let ft = state.config.lock().unwrap().settings.file_transfer.clone();
    let dir = match dest_dir.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        Some(d) => PathBuf::from(d),
        None => PathBuf::from(ft.default_download_dir),
    };
    save_file_to_dir(&dir, &file_name, &bytes, ft.overwrite_existing)
}

#[tauri::command]
fn save_received_file(
    state: State<'_, AppRuntimeState>,
    file_name: String,
    bytes: Vec<u8>,
) -> Result<String, String> {
    let saved = fs_save_file_to_dir(state, None, file_name, bytes)?;
    Ok(format!("{} (sha256: {})", saved.saved_path, &saved.sha256[..12]))
}

#[derive(Clone, Serialize)]
struct LocalCaptureResponse {
    width: u32,
    height: u32,
    jpeg_bytes: Vec<u8>,
}

#[tauri::command]
async fn capture_local_screen(monitor_index: Option<usize>) -> Result<LocalCaptureResponse, String> {
    let idx = monitor_index.unwrap_or(0);
    let (width, height, jpeg_bytes) =
        tokio::task::spawn_blocking(move || capture_display_jpeg(idx))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())?;
    Ok(LocalCaptureResponse {
        width,
        height,
        jpeg_bytes,
    })
}

#[tauri::command]
fn copy_image_rgba_to_clipboard(
    width: usize,
    height: usize,
    rgba: Vec<u8>,
) -> Result<(), String> {
    let expected = width.saturating_mul(height).saturating_mul(4);
    if rgba.len() != expected || expected == 0 {
        return Err("Ukuran buffer gambar tidak valid".to_string());
    }
    let mut cb = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    cb.set_image(arboard::ImageData {
        width,
        height,
        bytes: Cow::Owned(rgba),
    })
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_local_clipboard_text() -> Result<String, String> {
    let mut cb = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    cb.get_text().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_local_clipboard_text(text: String) -> Result<(), String> {
    let mut cb = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    cb.set_text(text).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_chat_history(state: State<'_, AppRuntimeState>) -> Vec<ChatMessageRecord> {
    state.chat_history.lock().unwrap().clone()
}

#[tauri::command]
fn append_chat_message(
    state: State<'_, AppRuntimeState>,
    message: ChatMessageRecord,
) -> Result<Vec<ChatMessageRecord>, String> {
    let mut hist = state.chat_history.lock().unwrap();
    if !hist.iter().any(|m| m.id == message.id) {
        hist.push(message);
        if hist.len() > 250 {
            let cut = hist.len() - 250;
            hist.drain(0..cut);
        }
        save_chat_history(&hist)?;
    }
    Ok(hist.clone())
}

#[tauri::command]
fn clear_chat_history(
    state: State<'_, AppRuntimeState>,
    peer_id: Option<String>,
) -> Result<Vec<ChatMessageRecord>, String> {
    let mut hist = state.chat_history.lock().unwrap();
    if let Some(pid) = peer_id {
        hist.retain(|m| m.peer_id != pid);
    } else {
        hist.clear();
    }
    save_chat_history(&hist)?;
    Ok(hist.clone())
}

#[tauri::command]
async fn send_lan_chat_message(
    state: State<'_, AppRuntimeState>,
    target_ip: String,
    target_port: Option<u16>,
    target_name: String,
    packet: LanChatPacket,
) -> Result<ChatMessageRecord, String> {
    let port = target_port.unwrap_or(lan_direct::DEFAULT_DIRECT_PORT);
    send_lan_chat_http(&target_ip, port, &packet).await?;

    let record = ChatMessageRecord {
        id: packet.msg_id.clone(),
        peer_id: packet.target_id.clone(),
        peer_name: target_name,
        sender_id: packet.sender_id.clone(),
        sender_name: packet.sender_name.clone(),
        is_self: true,
        kind: packet.kind.clone(),
        text: packet.text.clone(),
        file_name: packet.file_name.clone(),
        file_size: packet.file_size,
        mime: packet.mime.clone(),
        data_url: packet.data_url.clone(),
        local_path: None,
        ts_ms: packet.ts_ms,
        delivered: true,
    };

    let mut hist = state.chat_history.lock().unwrap();
    hist.push(record.clone());
    if hist.len() > 250 {
        let cut = hist.len() - 250;
        hist.drain(0..cut);
    }
    save_chat_history(&hist)?;
    Ok(record)
}

fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

#[tauri::command]
fn is_process_elevated() -> bool {
    elevation::is_elevated()
}

/// Relaunch VeloDesk through the standard Windows UAC consent prompt so the Host can
/// control elevated windows (Task Manager, Admin CMD, installers) per Windows UIPI rules.
#[tauri::command]
fn relaunch_as_admin(app: tauri::AppHandle, state: State<'_, AppRuntimeState>) -> Result<(), String> {
    if elevation::is_elevated() {
        return Ok(());
    }
    elevation::relaunch_elevated()?;
    stop_all_host_streams(&state);
    app.exit(0);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "velodesk_desktop_lib=info".into()),
        )
        .init();

    // Prevent Edge WebView2 from throttling or suspending WebSocket/DataChannel pumps when
    // the Host VeloDesk window is minimized during an active remote desktop session.
    #[cfg(target_os = "windows")]
    if std::env::var_os("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").is_none() {
        std::env::set_var(
            "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
            "--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows",
        );
    }

    // When relaunched elevated, give the previous (non-admin) instance time to exit so
    // the single-instance guard does not forward to it and quit the elevated one.
    if std::env::args().any(|a| a == elevation::RELAUNCH_FLAG) {
        std::thread::sleep(Duration::from_millis(1500));
    }

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .setup(|app| {
            if let Some(main_win) = app.get_webview_window("main") {
                let _ = main_win.set_resizable(true);
            }
            let state = AppRuntimeState::new();
            let chat_rx = state.lan.take_chat_receiver();
            let control_rx = state.lan.take_control_receiver();
            app.manage(state);

            // Dedicated OS thread consuming remote input from the local control socket.
            // Never touches the Tauri/WebView2 UI thread, so a Win32 modal loop on the host
            // window (caption Minimize/Maximize/Close tracking) cannot starve the LEFTUP event.
            if let Some(mut rx) = control_rx {
                let app_handle = app.handle().clone();
                std::thread::Builder::new()
                    .name("velodesk-control-inbound".to_string())
                    .spawn(move || {
                        while let Some((session_id, ctrl)) = rx.blocking_recv() {
                            if let Some(st) = app_handle.try_state::<AppRuntimeState>() {
                                if let Err(e) = inject_control_inner(&st, &session_id, ctrl) {
                                    warn!("Remote control rejected: {e}");
                                }
                            }
                        }
                    })
                    .expect("failed to spawn control inbound thread");
            }

            if let Some(mut rx) = chat_rx {
                let app_handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    while let Some(pkt) = rx.recv().await {
                        let record = ChatMessageRecord {
                            id: pkt.msg_id.clone(),
                            peer_id: pkt.sender_id.clone(),
                            peer_name: pkt.sender_name.clone(),
                            sender_id: pkt.sender_id,
                            sender_name: pkt.sender_name,
                            is_self: false,
                            kind: pkt.kind,
                            text: pkt.text,
                            file_name: pkt.file_name,
                            file_size: pkt.file_size,
                            mime: pkt.mime,
                            data_url: pkt.data_url,
                            local_path: None,
                            ts_ms: pkt.ts_ms,
                            delivered: true,
                        };
                        if let Some(st) = app_handle.try_state::<AppRuntimeState>() {
                            let mut hist = st.chat_history.lock().unwrap();
                            if !hist.iter().any(|m| m.id == record.id) {
                                hist.push(record.clone());
                                if hist.len() > 250 {
                                    let cut = hist.len() - 250;
                                    hist.drain(0..cut);
                                }
                                let _ = save_chat_history(&hist);
                            }
                        }
                        let _ = app_handle.emit("lan-chat-message", &record);
                    }
                });
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if let Some(state) = window.try_state::<AppRuntimeState>() {
                    let hosting = !state.streams.lock().unwrap().is_empty();
                    if hosting {
                        // Closing the Host app (e.g. the remote viewer clicking its own × on the
                        // VeloDesk window) would kill the very session being used. Keep the
                        // session alive and minimize instead, like UltraViewer/AnyDesk.
                        api.prevent_close();
                        let _ = window.minimize();
                        let _ = window.emit("host-close-blocked", ());
                        return;
                    }
                    stop_all_host_streams(&state);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_host_identity,
            get_lan_status,
            resolve_direct_ip_peer,
            refresh_pin,
            set_unattended_password,
            update_settings,
            update_full_settings,
            reset_full_settings,
            get_host_control_url,
            is_process_elevated,
            relaunch_as_admin,
            save_address_book_entry,
            remove_address_book_entry,
            upsert_device,
            delete_device,
            add_group,
            delete_group,
            add_tag,
            delete_tag,
            record_session_start,
            record_session_end,
            delete_session_log,
            clear_session_history,
            record_transfer_log,
            clear_transfer_history,
            create_auth_challenge,
            compute_viewer_proof,
            verify_viewer_proof,
            start_host_stream,
            stop_host_stream,
            set_host_stream_options,
            request_host_keyframe,
            inject_remote_control,
            handle_host_fs_control,
            fs_list_local,
            fs_create_folder,
            fs_delete_local,
            fs_open_local,
            fs_reveal_local,
            fs_read_local_file,
            fs_save_file_to_dir,
            save_received_file,
            capture_local_screen,
            copy_image_rgba_to_clipboard,
            get_local_clipboard_text,
            set_local_clipboard_text,
            get_chat_history,
            append_chat_message,
            clear_chat_history,
            send_lan_chat_message,
            set_host_audio_enabled,
        ])
        .run(tauri::generate_context!())
        .expect("error while running VeloDesk application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_strips_path_traversal() {
        assert_eq!(fs_ops::sanitize_name("../../etc/passwd"), "passwd");
        assert_eq!(fs_ops::sanitize_name("C:\\Windows\\System32\\note.txt"), "note.txt");
        assert_eq!(fs_ops::sanitize_name(".."), "file.bin");
    }

    #[test]
    fn dual_auth_accepts_pin_or_unattended_password() {
        let state = AppRuntimeState::new();
        {
            let mut cfg = state.config.lock().unwrap();
            let salt = generate_salt();
            cfg.unattended_hash = Some(compute_salted_hash("master-pass-99", &salt));
            cfg.unattended_salt = Some(salt);
        }
        let pin = state.pin.lock().unwrap().clone();

        let cfg = state.config.lock().unwrap().clone();
        let salt = cfg.unattended_salt.clone().unwrap();
        let nonce = generate_nonce();
        let expected_pin_hash = compute_salted_hash(&pin, &salt);
        state.challenges.lock().unwrap().insert(
            "s-pin".into(),
            PendingChallenge {
                nonce: nonce.clone(),
                expected_pin_hash: expected_pin_hash.clone(),
                expected_unattended_hash: cfg.unattended_hash.clone(),
            },
        );
        state.challenges.lock().unwrap().insert(
            "s-pw".into(),
            PendingChallenge {
                nonce: nonce.clone(),
                expected_pin_hash,
                expected_unattended_hash: cfg.unattended_hash.clone(),
            },
        );

        let pin_proof = compute_viewer_proof(pin, salt.clone(), "s-pin".into(), nonce.clone());
        let pw_proof = compute_viewer_proof(
            "master-pass-99".into(),
            salt.clone(),
            "s-pw".into(),
            nonce.clone(),
        );

        let ch_pin = state.challenges.lock().unwrap().remove("s-pin").unwrap();
        assert!(verify_challenge_proof(
            &ch_pin.expected_pin_hash,
            "s-pin",
            &ch_pin.nonce,
            &pin_proof
        ));

        let ch_pw = state.challenges.lock().unwrap().remove("s-pw").unwrap();
        assert!(verify_challenge_proof(
            ch_pw.expected_unattended_hash.as_deref().unwrap(),
            "s-pw",
            &ch_pw.nonce,
            &pw_proof
        ));
    }
}
