use jpeg_encoder::{ColorType, Encoder, JpegColorType, SamplingFactor};
use remote_core::{DisplaySummary, FrameEncoding, QualityPreset};
use std::time::{Duration, Instant};

#[cfg(target_os = "macos")]
mod macos;
mod stub;
#[cfg(target_os = "windows")]
mod windows;

pub const TILE_SIZE: u32 = 128;

#[derive(Debug, thiserror::Error)]
pub enum CaptureError {
    #[error("display index {0} out of range")]
    InvalidDisplay(usize),
    #[error("no active displays found")]
    NoDisplays,
    #[error("platform capture failed: {0}")]
    Platform(String),
    #[error("image encode error: {0}")]
    Encode(String),
}

#[derive(Debug, Clone)]
pub struct DisplayDescriptor {
    pub summary: DisplaySummary,
    pub left: i32,
    pub top: i32,
}

#[derive(Debug, Clone)]
pub struct RawFrame {
    pub width: u32,
    pub height: u32,
    /// Tightly packed BGRA32 pixels (`width * height * 4`).
    pub bgra: Vec<u8>,
}

#[derive(Debug, Clone)]
pub enum CaptureTick {
    /// OS compositor confirmed the screen did not change since the last frame.
    Unchanged,
    Frame(RawFrame),
}

#[derive(Debug, Clone)]
pub struct EncodedRegion {
    pub x: u16,
    pub y: u16,
    pub width: u16,
    pub height: u16,
    pub monitor_index: usize,
    pub encoding: FrameEncoding,
    pub jpeg_bytes: Vec<u8>,
}

pub trait ScreenCapturer: Send {
    fn displays(&self) -> Result<Vec<DisplayDescriptor>, CaptureError>;
    fn capture_tick(&mut self, display_index: usize) -> Result<CaptureTick, CaptureError>;
}

/// Create the platform-native screen capturer.
pub fn create_capturer() -> Box<dyn ScreenCapturer> {
    #[cfg(target_os = "windows")]
    {
        Box::new(windows::WindowsCapturer::new())
    }
    #[cfg(target_os = "macos")]
    {
        Box::new(macos::MacOsCapturer::new())
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        Box::new(stub::StubCapturer::new())
    }
}

/// Create a deterministic synthetic capturer for automated tests.
pub fn create_stub_capturer() -> Box<dyn ScreenCapturer> {
    Box::new(stub::StubCapturer::new())
}

/// Returns the current host OS cursor as a CSS cursor value (e.g. `"ns-resize"` or
/// `"url(data:image/png;base64,...) x y, auto"`), if detectable on this platform.
pub fn current_cursor_css() -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        windows::current_cursor_css()
    }
    #[cfg(not(target_os = "windows"))]
    {
        None
    }
}

/// Captures a single high-quality full-frame JPEG snapshot of the specified monitor.
pub fn capture_display_jpeg(display_index: usize) -> Result<(u32, u32, Vec<u8>), CaptureError> {
    let mut cap = create_capturer();
    for _ in 0..8 {
        match cap.capture_tick(display_index)? {
            CaptureTick::Frame(raw) => {
                let jpeg = encode_bgra_full(
                    &raw.bgra,
                    raw.width as u16,
                    raw.height as u16,
                    92,
                    QualityPreset::Ultra,
                )?;
                return Ok((raw.width, raw.height, jpeg));
            }
            CaptureTick::Unchanged => {
                std::thread::sleep(Duration::from_millis(20));
            }
        }
    }
    Err(CaptureError::Platform(
        "Timeout capturing local desktop frame".to_string(),
    ))
}

/// Zero-copy strided sub-rect adapter for `jpeg_encoder::ImageBuffer`.
struct BgraSubRect<'a> {
    bgra: &'a [u8],
    stride_bytes: usize,
    x: u16,
    y: u16,
    w: u16,
    h: u16,
}

impl jpeg_encoder::ImageBuffer for BgraSubRect<'_> {
    fn get_jpeg_color_type(&self) -> JpegColorType {
        JpegColorType::Ycbcr
    }

    fn width(&self) -> u16 {
        self.w
    }

    fn height(&self) -> u16 {
        self.h
    }

    fn fill_buffers(&self, row_y: u16, buffers: &mut [Vec<u8>; 4]) {
        let row_start =
            (self.y as usize + row_y as usize) * self.stride_bytes + (self.x as usize) * 4;
        let row_slice = &self.bgra[row_start..row_start + (self.w as usize) * 4];
        for px in row_slice.chunks_exact(4) {
            let (y, cb, cr) = jpeg_encoder::rgb_to_ycbcr(px[2], px[1], px[0]);
            buffers[0].push(y);
            buffers[1].push(cb);
            buffers[2].push(cr);
        }
    }
}

/// Fast 2x box downscale on BGRA32 buffers.
pub fn downscale_half_bgra(bgra: &[u8], width: u32, height: u32) -> (u32, u32, Vec<u8>) {
    let w = (width / 2).max(1);
    let h = (height / 2).max(1);
    let src_w = width as usize;
    let mut out = Vec::with_capacity((w * h * 4) as usize);
    for y in 0..h as usize {
        let sy = y * 2;
        for x in 0..w as usize {
            let sx = x * 2;
            let idx00 = (sy * src_w + sx) * 4;
            let idx01 = (sy * src_w + sx + 1) * 4;
            let idx10 = ((sy + 1) * src_w + sx) * 4;
            let idx11 = ((sy + 1) * src_w + sx + 1) * 4;
            for c in 0..3 {
                let sum = u16::from(bgra[idx00 + c])
                    + u16::from(bgra[idx01 + c])
                    + u16::from(bgra[idx10 + c])
                    + u16::from(bgra[idx11 + c]);
                out.push((sum >> 2) as u8);
            }
            out.push(255);
        }
    }
    (w, h, out)
}

#[inline]
fn hash_bgra_tile(bgra: &[u8], stride_bytes: usize, x: u32, y: u32, w: u32, h: u32) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    let row_bytes = (w as usize) * 4;
    // Sample every 2nd row and every 2nd pixel (8 bytes stride) for sub-millisecond change detection.
    for dy in (0..h as usize).step_by(2) {
        let start = (y as usize + dy) * stride_bytes + (x as usize) * 4;
        let row = &bgra[start..start + row_bytes];
        for chunk in row.chunks_exact(8) {
            let v = u64::from_ne_bytes(chunk.try_into().unwrap());
            hash ^= v;
            hash = hash.wrapping_mul(0x100000001b3);
        }
        if row_bytes % 8 != 0 {
            let tail = &row[row_bytes - 4..];
            let v = u32::from_ne_bytes(tail.try_into().unwrap());
            hash ^= u64::from(v);
            hash = hash.wrapping_mul(0x100000001b3);
        }
    }
    hash
}

/// Stateful tile-delta + adaptive quality encoder for smooth, low-latency streaming.
pub struct TileDiffEncoder {
    prev_hashes: Vec<u64>,
    prev_w: u32,
    prev_h: u32,
    prev_monitor: usize,
    last_keyframe: Instant,
    last_motion: Instant,
    needs_refinement: bool,
    force_next_keyframe: bool,
    last_bgra: Vec<u8>,
}

impl TileDiffEncoder {
    pub fn new() -> Self {
        Self {
            prev_hashes: Vec::new(),
            prev_w: 0,
            prev_h: 0,
            prev_monitor: usize::MAX,
            last_keyframe: Instant::now() - Duration::from_secs(10),
            last_motion: Instant::now(),
            needs_refinement: false,
            force_next_keyframe: true,
            last_bgra: Vec::new(),
        }
    }

    /// Forces the encoder to emit an immediate full-screen JPEG keyframe
    /// (even from cached pixels if the compositor reported unchanged).
    pub fn force_keyframe(&mut self) {
        self.force_next_keyframe = true;
        self.prev_hashes.clear();
        self.needs_refinement = false;
    }

    pub fn encode_tick(
        &mut self,
        tick: CaptureTick,
        monitor_index: usize,
        preset: QualityPreset,
    ) -> Result<Vec<EncodedRegion>, CaptureError> {
        let raw = match tick {
            CaptureTick::Unchanged => {
                if self.force_next_keyframe
                    && !self.last_bgra.is_empty()
                    && self.prev_monitor == monitor_index
                    && self.prev_w > 0
                    && self.prev_h > 0
                {
                    self.force_next_keyframe = false;
                    let quality = base_quality_for_preset(preset);
                    let jpeg_bytes = encode_bgra_full(
                        &self.last_bgra,
                        self.prev_w as u16,
                        self.prev_h as u16,
                        quality,
                        preset,
                    )?;
                    self.last_keyframe = Instant::now();
                    return Ok(vec![EncodedRegion {
                        x: 0,
                        y: 0,
                        width: self.prev_w as u16,
                        height: self.prev_h as u16,
                        monitor_index,
                        encoding: FrameEncoding::Jpeg,
                        jpeg_bytes,
                    }]);
                }
                return self.maybe_emit_refinement(monitor_index, preset);
            }
            CaptureTick::Frame(f) => f,
        };

        let should_half = match preset {
            QualityPreset::Performance => raw.width >= 1440,
            QualityPreset::Balanced => raw.width >= 2560,
            QualityPreset::Ultra => false,
        };

        let (base_w, base_h, owned_scaled);
        let base_bgra: &[u8] = if should_half && raw.width >= 4 && raw.height >= 4 {
            let (nw, nh, scaled) = downscale_half_bgra(&raw.bgra, raw.width, raw.height);
            base_w = nw;
            base_h = nh;
            owned_scaled = scaled;
            &owned_scaled
        } else {
            base_w = raw.width;
            base_h = raw.height;
            &raw.bgra
        };

        let stride_bytes = (base_w as usize) * 4;
        let cols = base_w.div_ceil(TILE_SIZE) as usize;
        let rows = base_h.div_ceil(TILE_SIZE) as usize;
        let total_tiles = cols * rows;

        let geometry_changed = self.prev_w != base_w
            || self.prev_h != base_h
            || self.prev_monitor != monitor_index
            || self.prev_hashes.len() != total_tiles;

        let mut cur_hashes = Vec::with_capacity(total_tiles);
        let mut dirty_mask = vec![false; total_tiles];
        let mut dirty_count = 0usize;
        let mut min_tx = cols;
        let mut max_tx = 0usize;
        let mut min_ty = rows;
        let mut max_ty = 0usize;

        for ty in 0..rows {
            let py = (ty as u32) * TILE_SIZE;
            let th = (base_h - py).min(TILE_SIZE);
            for tx in 0..cols {
                let px = (tx as u32) * TILE_SIZE;
                let tw = (base_w - px).min(TILE_SIZE);
                let h = hash_bgra_tile(base_bgra, stride_bytes, px, py, tw, th);
                let idx = ty * cols + tx;
                cur_hashes.push(h);
                if geometry_changed || self.prev_hashes[idx] != h {
                    dirty_mask[idx] = true;
                    dirty_count += 1;
                    if tx < min_tx {
                        min_tx = tx;
                    }
                    if tx > max_tx {
                        max_tx = tx;
                    }
                    if ty < min_ty {
                        min_ty = ty;
                    }
                    if ty > max_ty {
                        max_ty = ty;
                    }
                }
            }
        }

        if dirty_count == 0 && !geometry_changed {
            return self.maybe_emit_refinement_with_bgra(base_bgra, base_w, base_h, monitor_index, preset);
        }

        // Keep latest frame buffer for idle refinement if needed.
        self.last_bgra.clear();
        self.last_bgra.extend_from_slice(base_bgra);
        self.prev_hashes = cur_hashes;
        self.prev_w = base_w;
        self.prev_h = base_h;
        self.prev_monitor = monitor_index;

        let keyframe_due = self.force_next_keyframe
            || self.last_keyframe.elapsed() >= Duration::from_secs(20);
        let high_motion = dirty_count * 100 > total_tiles * 55;

        if geometry_changed || keyframe_due || high_motion {
            // Pace consecutive full-screen high-motion keyframes (~12 FPS max) so opening apps or
            // full-screen scrolling never floods upload/TURN bandwidth and causes multi-second delay.
            if high_motion
                && !geometry_changed
                && !self.force_next_keyframe
                && self.last_keyframe.elapsed() < Duration::from_millis(80)
            {
                self.needs_refinement = true;
                return Ok(Vec::new());
            }
            self.force_next_keyframe = false;
            let quality = if high_motion && preset != QualityPreset::Ultra {
                self.last_motion = Instant::now();
                self.needs_refinement = true;
                match preset {
                    QualityPreset::Performance => 32,
                    QualityPreset::Balanced => 38,
                    QualityPreset::Ultra => 80,
                }
            } else {
                self.needs_refinement = false;
                base_quality_for_preset(preset)
            };

            let jpeg_bytes = encode_bgra_full(base_bgra, base_w as u16, base_h as u16, quality, preset)?;
            self.last_keyframe = Instant::now();
            return Ok(vec![EncodedRegion {
                x: 0,
                y: 0,
                width: base_w as u16,
                height: base_h as u16,
                monitor_index,
                encoding: FrameEncoding::Jpeg,
                jpeg_bytes,
            }]);
        }

        let tile_quality = base_quality_for_preset(preset);
        let bbox_tiles = if dirty_count > 0 {
            (max_tx - min_tx + 1) * (max_ty - min_ty + 1)
        } else {
            0
        };

        // When dirty tiles form a compact region (e.g. dragging a window or scrolling),
        // emit ONE atomic bounding-box JPEG rect so the viewer repaints the entire moving
        // region in a single drawImage call with zero horizontal tearing or ghosting.
        if dirty_count > 0 && bbox_tiles <= dirty_count * 2 {
            let px = (min_tx as u32) * TILE_SIZE;
            let py = (min_ty as u32) * TILE_SIZE;
            let end_x = (((max_tx + 1) as u32) * TILE_SIZE).min(base_w);
            let end_y = (((max_ty + 1) as u32) * TILE_SIZE).min(base_h);
            let tw = end_x - px;
            let th = end_y - py;
            let jpeg_bytes = encode_bgra_subrect(
                base_bgra,
                stride_bytes,
                px as u16,
                py as u16,
                tw as u16,
                th as u16,
                tile_quality,
                preset,
            )?;
            self.last_motion = Instant::now();
            self.needs_refinement = true;
            return Ok(vec![EncodedRegion {
                x: px as u16,
                y: py as u16,
                width: tw as u16,
                height: th as u16,
                monitor_index,
                encoding: FrameEncoding::JpegTile,
                jpeg_bytes,
            }]);
        }

        // Coalesce horizontally adjacent dirty tiles per row into strips when changes are far apart.
        let mut regions = Vec::new();
        for ty in 0..rows {
            let py = (ty as u32) * TILE_SIZE;
            let th = (base_h - py).min(TILE_SIZE);
            let mut tx = 0usize;
            while tx < cols {
                if !dirty_mask[ty * cols + tx] {
                    tx += 1;
                    continue;
                }
                let start_tx = tx;
                while tx < cols && dirty_mask[ty * cols + tx] {
                    tx += 1;
                }
                let px = (start_tx as u32) * TILE_SIZE;
                let end_x = ((tx as u32) * TILE_SIZE).min(base_w);
                let tw = end_x - px;
                let jpeg_bytes = encode_bgra_subrect(
                    base_bgra,
                    stride_bytes,
                    px as u16,
                    py as u16,
                    tw as u16,
                    th as u16,
                    tile_quality,
                    preset,
                )?;
                regions.push(EncodedRegion {
                    x: px as u16,
                    y: py as u16,
                    width: tw as u16,
                    height: th as u16,
                    monitor_index,
                    encoding: FrameEncoding::JpegTile,
                    jpeg_bytes,
                });
            }
        }
        self.last_motion = Instant::now();
        self.needs_refinement = true;
        Ok(regions)
    }

    fn maybe_emit_refinement(
        &mut self,
        monitor_index: usize,
        preset: QualityPreset,
    ) -> Result<Vec<EncodedRegion>, CaptureError> {
        if !self.needs_refinement
            || self.last_bgra.is_empty()
            || self.prev_monitor != monitor_index
            || self.last_motion.elapsed() < Duration::from_millis(350)
        {
            return Ok(Vec::new());
        }
        self.needs_refinement = false;
        let quality = base_quality_for_preset(preset).max(70);
        let jpeg_bytes =
            encode_bgra_full(&self.last_bgra, self.prev_w as u16, self.prev_h as u16, quality, preset)?;
        self.last_keyframe = Instant::now();
        Ok(vec![EncodedRegion {
            x: 0,
            y: 0,
            width: self.prev_w as u16,
            height: self.prev_h as u16,
            monitor_index,
            encoding: FrameEncoding::Jpeg,
            jpeg_bytes,
        }])
    }

    fn maybe_emit_refinement_with_bgra(
        &mut self,
        base_bgra: &[u8],
        base_w: u32,
        base_h: u32,
        monitor_index: usize,
        preset: QualityPreset,
    ) -> Result<Vec<EncodedRegion>, CaptureError> {
        if !self.needs_refinement || self.last_motion.elapsed() < Duration::from_millis(350) {
            return Ok(Vec::new());
        }
        self.needs_refinement = false;
        let quality = base_quality_for_preset(preset).max(70);
        let jpeg_bytes = encode_bgra_full(base_bgra, base_w as u16, base_h as u16, quality, preset)?;
        self.last_keyframe = Instant::now();
        Ok(vec![EncodedRegion {
            x: 0,
            y: 0,
            width: base_w as u16,
            height: base_h as u16,
            monitor_index,
            encoding: FrameEncoding::Jpeg,
            jpeg_bytes,
        }])
    }
}

impl Default for TileDiffEncoder {
    fn default() -> Self {
        Self::new()
    }
}

fn base_quality_for_preset(preset: QualityPreset) -> u8 {
    match preset {
        QualityPreset::Performance => 48,
        QualityPreset::Balanced => 60,
        QualityPreset::Ultra => 80,
    }
}

fn sampling_for_preset(preset: QualityPreset) -> SamplingFactor {
    match preset {
        QualityPreset::Ultra => SamplingFactor::R_4_4_4,
        _ => SamplingFactor::R_4_2_0,
    }
}

fn encode_bgra_full(
    bgra: &[u8],
    width: u16,
    height: u16,
    quality: u8,
    preset: QualityPreset,
) -> Result<Vec<u8>, CaptureError> {
    let mut out = Vec::with_capacity((usize::from(width) * usize::from(height)) / 6);
    let mut enc = Encoder::new(&mut out, quality);
    enc.set_sampling_factor(sampling_for_preset(preset));
    enc.encode(bgra, width, height, ColorType::Bgra)
        .map_err(|e| CaptureError::Encode(e.to_string()))?;
    Ok(out)
}

#[allow(clippy::too_many_arguments)]
fn encode_bgra_subrect(
    bgra: &[u8],
    stride_bytes: usize,
    x: u16,
    y: u16,
    width: u16,
    height: u16,
    quality: u8,
    preset: QualityPreset,
) -> Result<Vec<u8>, CaptureError> {
    let mut out = Vec::with_capacity((usize::from(width) * usize::from(height)) / 5);
    let mut enc = Encoder::new(&mut out, quality);
    enc.set_sampling_factor(sampling_for_preset(preset));
    let sub = BgraSubRect {
        bgra,
        stride_bytes,
        x,
        y,
        w: width,
        h: height,
    };
    enc.encode_image(sub)
        .map_err(|e| CaptureError::Encode(e.to_string()))?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tile_diff_skips_unchanged_and_encodes_dirty_strip() {
        let mut cap = create_stub_capturer();
        let mut enc = TileDiffEncoder::new();

        let f1 = cap.capture_tick(0).unwrap();
        let r1 = enc.encode_tick(f1.clone(), 0, QualityPreset::Balanced).unwrap();
        assert_eq!(r1.len(), 1);
        assert_eq!(r1[0].encoding, FrameEncoding::Jpeg);
        assert_eq!(&r1[0].jpeg_bytes[0..2], &[0xFF, 0xD8]);

        // Same frame produces 0 encoded regions
        let r_same = enc.encode_tick(f1, 0, QualityPreset::Balanced).unwrap();
        assert!(r_same.is_empty());

        // Mutating a single tile area emits JpegTile instead of full screen
        let mut raw = match cap.capture_tick(0).unwrap() {
            CaptureTick::Frame(f) => f,
            CaptureTick::Unchanged => unreachable!(),
        };
        // First full frame with tick=2
        let _ = enc.encode_tick(CaptureTick::Frame(raw.clone()), 0, QualityPreset::Balanced).unwrap();
        // Patch pixel block around (x=10, y=10)
        for py in 8..32usize {
            for px in 8..32usize {
                let idx = (py * raw.width as usize + px) * 4;
                raw.bgra[idx] ^= 0xFF;
                raw.bgra[idx + 1] ^= 0xAA;
                raw.bgra[idx + 2] ^= 0x55;
            }
        }
        let regions = enc.encode_tick(CaptureTick::Frame(raw), 0, QualityPreset::Balanced).unwrap();
        assert_eq!(regions.len(), 1);
        assert_eq!(regions[0].encoding, FrameEncoding::JpegTile);
        assert_eq!(regions[0].x, 0);
        assert_eq!(regions[0].y, 0);
        assert_eq!(regions[0].width, TILE_SIZE as u16);
        assert_eq!(regions[0].height, TILE_SIZE as u16);
        assert_eq!(&regions[0].jpeg_bytes[0..2], &[0xFF, 0xD8]);

        // force_keyframe re-encodes a full Jpeg even when compositor reports Unchanged
        enc.force_keyframe();
        let kf = enc
            .encode_tick(CaptureTick::Unchanged, 0, QualityPreset::Balanced)
            .unwrap();
        assert_eq!(kf.len(), 1);
        assert_eq!(kf[0].encoding, FrameEncoding::Jpeg);
        assert_eq!(&kf[0].jpeg_bytes[0..2], &[0xFF, 0xD8]);
    }
}
