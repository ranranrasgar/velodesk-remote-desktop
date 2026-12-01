use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use tokio::sync::mpsc;

#[cfg(target_os = "windows")]
pub fn spawn_system_audio_loopback(
    session_id: &str,
    stop_flag: Arc<AtomicBool>,
    audio_enabled: Arc<AtomicBool>,
    stream_tx: mpsc::Sender<Vec<u8>>,
) {
    let name = format!("velodesk-audio-{session_id}");
    let _ = std::thread::Builder::new().name(name).spawn(move || {
        windows_impl::run_loopback(stop_flag, audio_enabled, stream_tx);
    });
}

#[cfg(not(target_os = "windows"))]
pub fn spawn_system_audio_loopback(
    _session_id: &str,
    _stop_flag: Arc<AtomicBool>,
    _audio_enabled: Arc<AtomicBool>,
    _stream_tx: mpsc::Sender<Vec<u8>>,
) {
    // System audio loopback is currently implemented for Windows WASAPI hosts.
}

#[cfg(target_os = "windows")]
mod windows_impl {
    use remote_core::{encode_audio_frame, AudioEncoding, AudioFrameHeader};
    use std::ffi::c_void;
    use std::ptr::{copy_nonoverlapping, null_mut};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::time::Duration;
    use tokio::sync::mpsc;
    use tracing::warn;
    use windows::Win32::Media::Audio::{
        eConsole, eRender, IAudioCaptureClient, IAudioClient, IMMDeviceEnumerator,
        MMDeviceEnumerator, AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_E_DEVICE_INVALIDATED,
        AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK, WAVEFORMATEX,
    };
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL,
        COINIT_MULTITHREADED,
    };

    const WAVE_FORMAT_PCM: u16 = 1;
    const WAVE_FORMAT_IEEE_FLOAT: u16 = 3;
    const WAVE_FORMAT_EXTENSIBLE: u16 = 0xFFFE;

    #[derive(Clone, Copy)]
    enum SampleFormat {
        Float32,
        Pcm16,
    }

    struct ComGuard;
    impl Drop for ComGuard {
        fn drop(&mut self) {
            unsafe { CoUninitialize() };
        }
    }

    pub fn run_loopback(
        stop_flag: Arc<AtomicBool>,
        audio_enabled: Arc<AtomicBool>,
        stream_tx: mpsc::Sender<Vec<u8>>,
    ) {
        let co_res = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
        if co_res.is_err() {
            warn!("WASAPI CoInitializeEx gagal: {co_res:?}");
            return;
        }
        let _com = ComGuard;

        let mut seq: u32 = 1;
        while !stop_flag.load(Ordering::Relaxed) && !stream_tx.is_closed() {
            match run_device_session(&stop_flag, &audio_enabled, &stream_tx, &mut seq) {
                Ok(()) => break,
                Err(DeviceError::Invalidated) => {
                    // Speaker/headphone changed: retry initialization quickly.
                    std::thread::sleep(Duration::from_millis(250));
                }
                Err(DeviceError::Fatal(msg)) => {
                    warn!("WASAPI loopback tidak aktif: {msg}");
                    break;
                }
            }
        }
    }

    enum DeviceError {
        Invalidated,
        Fatal(String),
    }

    fn run_device_session(
        stop_flag: &AtomicBool,
        audio_enabled: &AtomicBool,
        stream_tx: &mpsc::Sender<Vec<u8>>,
        seq: &mut u32,
    ) -> Result<(), DeviceError> {
        let enumerator: IMMDeviceEnumerator =
            unsafe { CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL) }
                .map_err(|e| DeviceError::Fatal(format!("MMDeviceEnumerator: {e}")))?;

        let device = unsafe { enumerator.GetDefaultAudioEndpoint(eRender, eConsole) }
            .map_err(|e| DeviceError::Fatal(format!("GetDefaultAudioEndpoint: {e}")))?;

        let client: IAudioClient = unsafe { device.Activate(CLSCTX_ALL, None) }
            .map_err(|e| DeviceError::Fatal(format!("Activate IAudioClient: {e}")))?;

        let mix_ptr = unsafe { client.GetMixFormat() }
            .map_err(|e| DeviceError::Fatal(format!("GetMixFormat: {e}")))?;
        if mix_ptr.is_null() {
            return Err(DeviceError::Fatal("GetMixFormat null".into()));
        }

        struct MixFormatGuard(*mut WAVEFORMATEX);
        impl Drop for MixFormatGuard {
            fn drop(&mut self) {
                if !self.0.is_null() {
                    unsafe { CoTaskMemFree(Some(self.0 as *const c_void)) };
                }
            }
        }
        let _mix_guard = MixFormatGuard(mix_ptr);
        let wf = unsafe { *mix_ptr };

        let sample_fmt = parse_sample_format(mix_ptr, &wf)?;
        let src_rate = wf.nSamplesPerSec.max(8_000);
        let src_channels = wf.nChannels.max(1) as usize;
        let out_channels = src_channels.min(2) as u8;
        let step_ratio = if src_rate > 48_000 { 2usize } else { 1usize };
        let out_rate = src_rate / step_ratio as u32;

        // 100ms buffer in 100ns units
        let hns_buffer: i64 = 1_000_000;
        unsafe {
            client.Initialize(
                AUDCLNT_SHAREMODE_SHARED,
                AUDCLNT_STREAMFLAGS_LOOPBACK,
                hns_buffer,
                0,
                mix_ptr,
                None,
            )
        }
        .map_err(|e| {
            if e.code() == AUDCLNT_E_DEVICE_INVALIDATED {
                DeviceError::Invalidated
            } else {
                DeviceError::Fatal(format!("IAudioClient::Initialize: {e}"))
            }
        })?;

        let capture: IAudioCaptureClient = unsafe { client.GetService() }
            .map_err(|e| DeviceError::Fatal(format!("GetService IAudioCaptureClient: {e}")))?;

        unsafe { client.Start() }
            .map_err(|e| DeviceError::Fatal(format!("IAudioClient::Start: {e}")))?;

        // Target ~20ms packet batch
        let target_frames_per_pkt = ((out_rate as usize) / 50).max(256);
        let mut pcm_accum: Vec<u8> = Vec::with_capacity(target_frames_per_pkt * out_channels as usize * 2);
        let mut accum_silent = true;
        let mut downsample_toggle = 0usize;

        while !stop_flag.load(Ordering::Relaxed) && !stream_tx.is_closed() {
            std::thread::sleep(Duration::from_millis(10));

            loop {
                let packet_frames = match unsafe { capture.GetNextPacketSize() } {
                    Ok(n) => n,
                    Err(e) if e.code() == AUDCLNT_E_DEVICE_INVALIDATED => {
                        let _ = unsafe { client.Stop() };
                        return Err(DeviceError::Invalidated);
                    }
                    Err(e) => {
                        let _ = unsafe { client.Stop() };
                        return Err(DeviceError::Fatal(format!("GetNextPacketSize: {e}")));
                    }
                };
                if packet_frames == 0 {
                    break;
                }

                let mut data_ptr: *mut u8 = null_mut();
                let mut frames_read: u32 = 0;
                let mut flags: u32 = 0;

                if let Err(e) = unsafe {
                    capture.GetBuffer(&mut data_ptr, &mut frames_read, &mut flags, None, None)
                } {
                    if e.code() == AUDCLNT_E_DEVICE_INVALIDATED {
                        let _ = unsafe { client.Stop() };
                        return Err(DeviceError::Invalidated);
                    }
                    let _ = unsafe { client.Stop() };
                    return Err(DeviceError::Fatal(format!("GetBuffer: {e}")));
                }

                let enabled = audio_enabled.load(Ordering::Relaxed);
                let is_silent = (flags & (AUDCLNT_BUFFERFLAGS_SILENT.0 as u32)) != 0
                    || data_ptr.is_null()
                    || frames_read == 0;

                if enabled && !is_silent {
                    let total_samples = frames_read as usize * src_channels;
                    match sample_fmt {
                        SampleFormat::Float32 => {
                            let mut samples = vec![0f32; total_samples];
                            unsafe {
                                copy_nonoverlapping(
                                    data_ptr as *const f32,
                                    samples.as_mut_ptr(),
                                    total_samples,
                                );
                            }
                            for frame in samples.chunks_exact(src_channels) {
                                if step_ratio > 1 {
                                    downsample_toggle = (downsample_toggle + 1) % step_ratio;
                                    if downsample_toggle != 0 {
                                        continue;
                                    }
                                }
                                push_mixed_frame_f32(frame, out_channels, &mut pcm_accum, &mut accum_silent);
                            }
                        }
                        SampleFormat::Pcm16 => {
                            let mut samples = vec![0i16; total_samples];
                            unsafe {
                                copy_nonoverlapping(
                                    data_ptr as *const i16,
                                    samples.as_mut_ptr(),
                                    total_samples,
                                );
                            }
                            for frame in samples.chunks_exact(src_channels) {
                                if step_ratio > 1 {
                                    downsample_toggle = (downsample_toggle + 1) % step_ratio;
                                    if downsample_toggle != 0 {
                                        continue;
                                    }
                                }
                                push_mixed_frame_i16(frame, out_channels, &mut pcm_accum, &mut accum_silent);
                            }
                        }
                    }
                } else if !enabled {
                    pcm_accum.clear();
                    accum_silent = true;
                }

                let _ = unsafe { capture.ReleaseBuffer(frames_read) };

                let bytes_per_pkt = target_frames_per_pkt * out_channels as usize * 2;
                while pcm_accum.len() >= bytes_per_pkt {
                    let chunk: Vec<u8> = pcm_accum.drain(..bytes_per_pkt).collect();
                    if !accum_silent && enabled && stream_tx.capacity() > 16 {
                        let pkt = encode_audio_frame(
                            &AudioFrameHeader {
                                seq: *seq,
                                sample_rate: out_rate,
                                channels: out_channels,
                                encoding: AudioEncoding::Pcm16,
                            },
                            &chunk,
                        );
                        *seq = seq.wrapping_add(1).max(1);
                        let _ = stream_tx.try_send(pkt);
                    }
                    if pcm_accum.is_empty() {
                        accum_silent = true;
                    }
                }
            }
        }

        let _ = unsafe { client.Stop() };
        Ok(())
    }

    fn parse_sample_format(
        mix_ptr: *const WAVEFORMATEX,
        wf: &WAVEFORMATEX,
    ) -> Result<SampleFormat, DeviceError> {
        let tag = wf.wFormatTag;
        let bits = wf.wBitsPerSample;
        if tag == WAVE_FORMAT_IEEE_FLOAT && bits == 32 {
            return Ok(SampleFormat::Float32);
        }
        if tag == WAVE_FORMAT_PCM && bits == 16 {
            return Ok(SampleFormat::Pcm16);
        }
        if tag == WAVE_FORMAT_EXTENSIBLE && wf.cbSize >= 22 {
            // WAVEFORMATEXTENSIBLE places GUID SubFormat at byte offset 24 (Data1 is little-endian u32).
            let raw = unsafe { std::slice::from_raw_parts(mix_ptr as *const u8, 40) };
            let sub_data1 = u32::from_le_bytes([raw[24], raw[25], raw[26], raw[27]]);
            if sub_data1 == 3 && bits == 32 {
                return Ok(SampleFormat::Float32);
            }
            if sub_data1 == 1 && bits == 16 {
                return Ok(SampleFormat::Pcm16);
            }
        }
        Err(DeviceError::Fatal(format!(
            "Format audio tidak didukung: tag={tag}, bits={bits}"
        )))
    }

    fn push_mixed_frame_f32(
        frame: &[f32],
        out_channels: u8,
        out: &mut Vec<u8>,
        accum_silent: &mut bool,
    ) {
        if out_channels == 1 {
            let s = (frame[0].clamp(-1.0, 1.0) * 32767.0) as i16;
            if s.abs() > 8 {
                *accum_silent = false;
            }
            out.extend_from_slice(&s.to_le_bytes());
        } else {
            let l = (frame[0].clamp(-1.0, 1.0) * 32767.0) as i16;
            let r_f = if frame.len() > 1 { frame[1] } else { frame[0] };
            let r = (r_f.clamp(-1.0, 1.0) * 32767.0) as i16;
            if l.abs() > 8 || r.abs() > 8 {
                *accum_silent = false;
            }
            out.extend_from_slice(&l.to_le_bytes());
            out.extend_from_slice(&r.to_le_bytes());
        }
    }

    fn push_mixed_frame_i16(
        frame: &[i16],
        out_channels: u8,
        out: &mut Vec<u8>,
        accum_silent: &mut bool,
    ) {
        if out_channels == 1 {
            let s = frame[0];
            if s.abs() > 8 {
                *accum_silent = false;
            }
            out.extend_from_slice(&s.to_le_bytes());
        } else {
            let l = frame[0];
            let r = if frame.len() > 1 { frame[1] } else { frame[0] };
            if l.abs() > 8 || r.abs() > 8 {
                *accum_silent = false;
            }
            out.extend_from_slice(&l.to_le_bytes());
            out.extend_from_slice(&r.to_le_bytes());
        }
    }
}
