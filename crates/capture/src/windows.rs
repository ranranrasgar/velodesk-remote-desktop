use crate::{CaptureError, CaptureTick, DisplayDescriptor, RawFrame, ScreenCapturer};
use remote_core::DisplaySummary;
use std::ffi::c_void;
use std::mem::size_of;
use std::time::{Duration, Instant};
use windows::core::Interface;
use windows::Win32::Foundation::{BOOL, HMODULE, LPARAM, RECT};
use windows::Win32::Graphics::Direct3D::D3D_DRIVER_TYPE_UNKNOWN;
use windows::Win32::Graphics::Direct3D11::{
    D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext, ID3D11Texture2D,
    D3D11_CPU_ACCESS_READ, D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_MAPPED_SUBRESOURCE,
    D3D11_MAP_READ, D3D11_SDK_VERSION, D3D11_TEXTURE2D_DESC, D3D11_USAGE_STAGING,
};
use windows::Win32::Graphics::Dxgi::Common::{DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_SAMPLE_DESC};
use windows::Win32::Graphics::Dxgi::{
    CreateDXGIFactory1, IDXGIAdapter, IDXGIFactory1, IDXGIOutput1, IDXGIOutputDuplication,
    DXGI_ERROR_ACCESS_LOST, DXGI_ERROR_WAIT_TIMEOUT, DXGI_OUTDUPL_FRAME_INFO,
};
use windows::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, EnumDisplayMonitors,
    GdiFlush, GetDC, GetDIBits, GetMonitorInfoW, GetObjectW, ReleaseDC, SelectObject, BITMAP,
    BITMAPINFO, BITMAPINFOHEADER, BI_RGB, CAPTUREBLT, DIB_RGB_COLORS, HBITMAP, HDC, HGDIOBJ,
    HMONITOR, MONITORINFOEXW, SRCCOPY,
};
use windows::Win32::UI::HiDpi::{
    SetProcessDpiAwarenessContext, SetThreadDpiAwarenessContext,
    DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetCursorInfo, GetIconInfo, LoadCursorW, CURSORINFO, CURSOR_SHOWING, HCURSOR, ICONINFO,
    IDC_APPSTARTING, IDC_ARROW, IDC_CROSS, IDC_HAND, IDC_HELP, IDC_IBEAM, IDC_NO, IDC_SIZEALL,
    IDC_SIZENESW, IDC_SIZENS, IDC_SIZENWSE, IDC_SIZEWE, IDC_UPARROW, IDC_WAIT,
};

const MONITORINFOF_PRIMARY_FLAG: u32 = 1;
const DISPLAY_CACHE_TTL: Duration = Duration::from_secs(2);
const DXGI_RETRY_COOLDOWN: Duration = Duration::from_secs(3);

struct DxgiState {
    display_index: usize,
    width: u32,
    height: u32,
    _device: ID3D11Device,
    context: ID3D11DeviceContext,
    duplication: IDXGIOutputDuplication,
    staging: ID3D11Texture2D,
    sent_initial_frame: bool,
}

struct GdiCache {
    display_index: usize,
    width: i32,
    height: i32,
    left: i32,
    top: i32,
    screen_dc: HDC,
    mem_dc: HDC,
    bmp: HBITMAP,
    prev_obj: HGDIOBJ,
    bits_ptr: *const u8,
}

impl Drop for GdiCache {
    fn drop(&mut self) {
        unsafe {
            if !self.mem_dc.is_invalid() {
                SelectObject(self.mem_dc, self.prev_obj);
                if !self.bmp.is_invalid() {
                    let _ = DeleteObject(self.bmp);
                }
                let _ = DeleteDC(self.mem_dc);
            }
            if !self.screen_dc.is_invalid() {
                ReleaseDC(None, self.screen_dc);
            }
        }
    }
}

pub struct WindowsCapturer {
    cached_displays: Vec<DisplayDescriptor>,
    displays_refreshed_at: Option<Instant>,
    dxgi: Option<DxgiState>,
    dxgi_disabled_until: Option<Instant>,
    gdi: Option<GdiCache>,
}

// Safety: `WindowsCapturer` owns its COM/GDI handles exclusively and is only mutated via `&mut self`.
unsafe impl Send for WindowsCapturer {}

impl WindowsCapturer {
    pub fn new() -> Self {
        let dpi_ok = unsafe {
            let _ = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
            SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2).is_ok()
        };
        if !dpi_ok {
            tracing::debug!("DPI awareness context already initialized by host process");
        }
        Self {
            cached_displays: Vec::new(),
            displays_refreshed_at: None,
            dxgi: None,
            dxgi_disabled_until: None,
            gdi: None,
        }
    }

    fn get_displays_cached(&mut self) -> Result<&[DisplayDescriptor], CaptureError> {
        let stale = self
            .displays_refreshed_at
            .map(|t| t.elapsed() >= DISPLAY_CACHE_TTL)
            .unwrap_or(true);
        if stale || self.cached_displays.is_empty() {
            self.cached_displays = enumerate_displays()?;
            self.displays_refreshed_at = Some(Instant::now());
        }
        Ok(&self.cached_displays)
    }

    fn capture_dxgi(
        &mut self,
        display_index: usize,
        disp: &DisplayDescriptor,
    ) -> Result<CaptureTick, ()> {
        if let Some(until) = self.dxgi_disabled_until {
            if Instant::now() < until {
                return Err(());
            }
        }

        let need_reinit = self
            .dxgi
            .as_ref()
            .map(|s| {
                s.display_index != display_index
                    || s.width != disp.summary.width
                    || s.height != disp.summary.height
            })
            .unwrap_or(true);

        if need_reinit {
            self.dxgi = None;
            match init_dxgi_for_display(display_index, disp) {
                Ok(state) => self.dxgi = Some(state),
                Err(_) => {
                    self.dxgi_disabled_until = Some(Instant::now() + DXGI_RETRY_COOLDOWN);
                    return Err(());
                }
            }
        }

        let state = self.dxgi.as_mut().unwrap();
        unsafe {
            let mut frame_info = DXGI_OUTDUPL_FRAME_INFO::default();
            let mut desktop_res = None;
            match state
                .duplication
                .AcquireNextFrame(0, &mut frame_info, &mut desktop_res)
            {
                Ok(()) => {}
                Err(e) if e.code() == DXGI_ERROR_WAIT_TIMEOUT => {
                    if state.sent_initial_frame {
                        return Ok(CaptureTick::Unchanged);
                    }
                    // On initial acquisition, fall back once to GDI if no frame has arrived yet.
                    return Err(());
                }
                Err(e) if e.code() == DXGI_ERROR_ACCESS_LOST => {
                    self.dxgi = None;
                    self.displays_refreshed_at = None;
                    return Err(());
                }
                Err(_) => {
                    self.dxgi = None;
                    self.dxgi_disabled_until = Some(Instant::now() + DXGI_RETRY_COOLDOWN);
                    return Err(());
                }
            }

            if frame_info.LastPresentTime == 0 && frame_info.AccumulatedFrames == 0 {
                let _ = state.duplication.ReleaseFrame();
                if state.sent_initial_frame {
                    return Ok(CaptureTick::Unchanged);
                }
                // Desktop image is not yet populated by DXGI (uninitialized/black);
                // fall back to GDI for the initial frame instead of emitting a black keyframe.
                return Err(());
            }

            let Some(res) = desktop_res else {
                let _ = state.duplication.ReleaseFrame();
                return Err(());
            };
            let Ok(src_tex) = res.cast::<ID3D11Texture2D>() else {
                let _ = state.duplication.ReleaseFrame();
                return Err(());
            };

            state.context.CopyResource(&state.staging, &src_tex);
            let _ = state.duplication.ReleaseFrame();

            let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
            if state
                .context
                .Map(&state.staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))
                .is_err()
            {
                return Err(());
            }

            let w = state.width as usize;
            let h = state.height as usize;
            let tight_row = w * 4;
            let pitch = mapped.RowPitch as usize;
            let mut bgra = vec![0u8; tight_row * h];
            let src_ptr = mapped.pData as *const u8;

            if pitch == tight_row {
                std::ptr::copy_nonoverlapping(src_ptr, bgra.as_mut_ptr(), tight_row * h);
            } else {
                for row in 0..h {
                    std::ptr::copy_nonoverlapping(
                        src_ptr.add(row * pitch),
                        bgra.as_mut_ptr().add(row * tight_row),
                        tight_row,
                    );
                }
            }

            state.context.Unmap(&state.staging, 0);
            state.sent_initial_frame = true;
            Ok(CaptureTick::Frame(RawFrame {
                width: state.width,
                height: state.height,
                bgra,
            }))
        }
    }

    fn capture_gdi(
        &mut self,
        display_index: usize,
        disp: &DisplayDescriptor,
    ) -> Result<CaptureTick, CaptureError> {
        let width = disp.summary.width as i32;
        let height = disp.summary.height as i32;

        let need_reinit = self
            .gdi
            .as_ref()
            .map(|g| {
                g.display_index != display_index
                    || g.width != width
                    || g.height != height
                    || g.left != disp.left
                    || g.top != disp.top
            })
            .unwrap_or(true);

        if need_reinit {
            self.gdi = None;
            self.gdi = Some(init_gdi_cache(display_index, disp)?);
        }

        let g = self.gdi.as_ref().unwrap();
        unsafe {
            if BitBlt(
                g.mem_dc,
                0,
                0,
                g.width,
                g.height,
                g.screen_dc,
                g.left,
                g.top,
                SRCCOPY | CAPTUREBLT,
            )
            .is_err()
            {
                self.gdi = None;
                return Err(CaptureError::Platform("BitBlt failed".into()));
            }
            let _ = GdiFlush();
            let byte_len = (g.width as usize) * (g.height as usize) * 4;
            let slice = std::slice::from_raw_parts(g.bits_ptr, byte_len);
            Ok(CaptureTick::Frame(RawFrame {
                width: g.width as u32,
                height: g.height as u32,
                bgra: slice.to_vec(),
            }))
        }
    }
}

fn init_dxgi_for_display(
    display_index: usize,
    disp: &DisplayDescriptor,
) -> Result<DxgiState, ()> {
    unsafe {
        let factory: IDXGIFactory1 = CreateDXGIFactory1().map_err(|_| ())?;
        let mut adapter_idx = 0u32;
        while let Ok(adapter) = factory.EnumAdapters1(adapter_idx) {
            adapter_idx += 1;
            let mut output_idx = 0u32;
            while let Ok(output) = adapter.EnumOutputs(output_idx) {
                output_idx += 1;
                let Ok(desc) = output.GetDesc() else {
                    continue;
                };
                if !desc.AttachedToDesktop.as_bool() {
                    continue;
                }
                let rc = desc.DesktopCoordinates;
                let out_w = (rc.right - rc.left) as u32;
                let out_h = (rc.bottom - rc.top) as u32;
                if rc.left == disp.left
                    && rc.top == disp.top
                    && out_w == disp.summary.width
                    && out_h == disp.summary.height
                {
                    let dxgi_adapter: IDXGIAdapter = adapter.cast().map_err(|_| ())?;
                    let mut device: Option<ID3D11Device> = None;
                    let mut context: Option<ID3D11DeviceContext> = None;
                    D3D11CreateDevice(
                        Some(&dxgi_adapter),
                        D3D_DRIVER_TYPE_UNKNOWN,
                        HMODULE::default(),
                        D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                        None,
                        D3D11_SDK_VERSION,
                        Some(&mut device),
                        None,
                        Some(&mut context),
                    )
                    .map_err(|_| ())?;

                    let device = device.ok_or(())?;
                    let context = context.ok_or(())?;
                    let output1: IDXGIOutput1 = output.cast().map_err(|_| ())?;
                    let duplication = output1.DuplicateOutput(&device).map_err(|_| ())?;

                    let tex_desc = D3D11_TEXTURE2D_DESC {
                        Width: out_w,
                        Height: out_h,
                        MipLevels: 1,
                        ArraySize: 1,
                        Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                        SampleDesc: DXGI_SAMPLE_DESC {
                            Count: 1,
                            Quality: 0,
                        },
                        Usage: D3D11_USAGE_STAGING,
                        BindFlags: 0,
                        CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
                        MiscFlags: 0,
                    };
                    let mut staging: Option<ID3D11Texture2D> = None;
                    device
                        .CreateTexture2D(&tex_desc, None, Some(&mut staging))
                        .map_err(|_| ())?;
                    let staging = staging.ok_or(())?;

                    return Ok(DxgiState {
                        display_index,
                        width: out_w,
                        height: out_h,
                        _device: device,
                        context,
                        duplication,
                        staging,
                        sent_initial_frame: false,
                    });
                }
            }
        }
        Err(())
    }
}

fn init_gdi_cache(display_index: usize, disp: &DisplayDescriptor) -> Result<GdiCache, CaptureError> {
    let width = disp.summary.width as i32;
    let height = disp.summary.height as i32;
    unsafe {
        let screen_dc = GetDC(None);
        if screen_dc.is_invalid() {
            return Err(CaptureError::Platform("GetDC(NULL) failed".into()));
        }
        let mem_dc = CreateCompatibleDC(screen_dc);
        if mem_dc.is_invalid() {
            ReleaseDC(None, screen_dc);
            return Err(CaptureError::Platform("CreateCompatibleDC failed".into()));
        }

        let mut bmi = BITMAPINFO::default();
        bmi.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
        bmi.bmiHeader.biWidth = width;
        // Negative height creates a top-down DIB directly in memory.
        bmi.bmiHeader.biHeight = -height;
        bmi.bmiHeader.biPlanes = 1;
        bmi.bmiHeader.biBitCount = 32;
        bmi.bmiHeader.biCompression = BI_RGB.0;

        let mut bits_raw: *mut c_void = std::ptr::null_mut();
        let bmp = CreateDIBSection(mem_dc, &bmi, DIB_RGB_COLORS, &mut bits_raw, None, 0)
            .map_err(|e| {
                let _ = DeleteDC(mem_dc);
                ReleaseDC(None, screen_dc);
                CaptureError::Platform(format!("CreateDIBSection failed: {e}"))
            })?;

        if bmp.is_invalid() || bits_raw.is_null() {
            let _ = DeleteDC(mem_dc);
            ReleaseDC(None, screen_dc);
            return Err(CaptureError::Platform("CreateDIBSection returned null".into()));
        }

        let prev_obj = SelectObject(mem_dc, bmp);
        Ok(GdiCache {
            display_index,
            width,
            height,
            left: disp.left,
            top: disp.top,
            screen_dc,
            mem_dc,
            bmp,
            prev_obj,
            bits_ptr: bits_raw as *const u8,
        })
    }
}

unsafe extern "system" fn enum_monitor_cb(
    hmonitor: HMONITOR,
    _hdc: HDC,
    _rect: *mut RECT,
    lparam: LPARAM,
) -> BOOL {
    let list = &mut *(lparam.0 as *mut Vec<DisplayDescriptor>);
    let mut info = MONITORINFOEXW::default();
    info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;

    if GetMonitorInfoW(hmonitor, &mut info.monitorInfo).as_bool() {
        let rc = info.monitorInfo.rcMonitor;
        let width = (rc.right - rc.left).max(1) as u32;
        let height = (rc.bottom - rc.top).max(1) as u32;
        let is_primary = (info.monitorInfo.dwFlags & MONITORINFOF_PRIMARY_FLAG) != 0;

        let raw_name = &info.szDevice;
        let nul_pos = raw_name
            .iter()
            .position(|&c| c == 0)
            .unwrap_or(raw_name.len());
        let dev_name = String::from_utf16_lossy(&raw_name[..nul_pos]);
        let index = list.len();
        let label = if dev_name.is_empty() {
            format!("Display {}", index + 1)
        } else {
            format!("{} ({}x{})", dev_name.trim_start_matches("\\\\.\\"), width, height)
        };

        list.push(DisplayDescriptor {
            summary: DisplaySummary {
                index,
                name: label,
                width,
                height,
                is_primary,
            },
            left: rc.left,
            top: rc.top,
        });
    }
    BOOL(1)
}

fn enumerate_displays() -> Result<Vec<DisplayDescriptor>, CaptureError> {
    let mut list: Vec<DisplayDescriptor> = Vec::new();
    let ok = unsafe {
        EnumDisplayMonitors(
            HDC::default(),
            None,
            Some(enum_monitor_cb),
            LPARAM(&mut list as *mut Vec<DisplayDescriptor> as isize),
        )
    };
    if !ok.as_bool() {
        return Err(CaptureError::Platform("EnumDisplayMonitors failed".into()));
    }
    if list.is_empty() {
        return Err(CaptureError::NoDisplays);
    }
    list.sort_by_key(|d| !d.summary.is_primary);
    for (idx, item) in list.iter_mut().enumerate() {
        item.summary.index = idx;
    }
    Ok(list)
}

impl ScreenCapturer for WindowsCapturer {
    fn displays(&self) -> Result<Vec<DisplayDescriptor>, CaptureError> {
        enumerate_displays()
    }

    fn capture_tick(&mut self, display_index: usize) -> Result<CaptureTick, CaptureError> {
        let disp = self
            .get_displays_cached()?
            .get(display_index)
            .cloned()
            .ok_or(CaptureError::InvalidDisplay(display_index))?;

        if let Ok(tick) = self.capture_dxgi(display_index, &disp) {
            return Ok(tick);
        }
        self.capture_gdi(display_index, &disp)
    }
}

struct StockCursors(Vec<(usize, &'static str)>);

fn match_stock_cursor(hcursor: HCURSOR) -> Option<&'static str> {
    use std::sync::OnceLock;
    static STOCK: OnceLock<StockCursors> = OnceLock::new();
    let table = STOCK.get_or_init(|| {
        let defs = [
            (IDC_ARROW, "default"),
            (IDC_IBEAM, "text"),
            (IDC_WAIT, "wait"),
            (IDC_APPSTARTING, "progress"),
            (IDC_CROSS, "crosshair"),
            (IDC_HAND, "pointer"),
            (IDC_SIZENS, "ns-resize"),
            (IDC_SIZEWE, "ew-resize"),
            (IDC_SIZENWSE, "nwse-resize"),
            (IDC_SIZENESW, "nesw-resize"),
            (IDC_SIZEALL, "move"),
            (IDC_NO, "not-allowed"),
            (IDC_HELP, "help"),
            (IDC_UPARROW, "n-resize"),
        ];
        let mut entries = Vec::with_capacity(defs.len());
        for (idc, css) in defs {
            if let Ok(h) = unsafe { LoadCursorW(None, idc) } {
                if !h.is_invalid() {
                    entries.push((h.0 as usize, css));
                }
            }
        }
        StockCursors(entries)
    });

    let raw = hcursor.0 as usize;
    table.0.iter().find(|&&(h, _)| h == raw).map(|&(_, css)| css)
}

pub fn current_cursor_css() -> Option<String> {
    let mut ci = CURSORINFO {
        cbSize: size_of::<CURSORINFO>() as u32,
        ..Default::default()
    };
    if unsafe { GetCursorInfo(&mut ci) }.is_err() {
        return None;
    }
    if (ci.flags.0 & CURSOR_SHOWING.0) == 0 || ci.hCursor.is_invalid() {
        return Some("default".to_string());
    }
    if let Some(stock_css) = match_stock_cursor(ci.hCursor) {
        return Some(stock_css.to_string());
    }

    let handle_key = ci.hCursor.0 as usize;
    thread_local! {
        static CUSTOM_CACHE: std::cell::RefCell<Option<(usize, String)>> =
            const { std::cell::RefCell::new(None) };
    }
    if let Some(cached) = CUSTOM_CACHE.with(|c| {
        c.borrow()
            .as_ref()
            .filter(|(k, _)| *k == handle_key)
            .map(|(_, v)| v.clone())
    }) {
        return Some(cached);
    }

    let css = custom_cursor_to_css(ci.hCursor).unwrap_or_else(|| "default".to_string());
    CUSTOM_CACHE.with(|c| {
        *c.borrow_mut() = Some((handle_key, css.clone()));
    });
    Some(css)
}

fn custom_cursor_to_css(hcursor: HCURSOR) -> Option<String> {
    let mut icon_info = ICONINFO::default();
    if unsafe { GetIconInfo(hcursor, &mut icon_info) }.is_err() {
        return None;
    }

    struct IconHandlesGuard(ICONINFO);
    impl Drop for IconHandlesGuard {
        fn drop(&mut self) {
            unsafe {
                if !self.0.hbmColor.is_invalid() {
                    let _ = DeleteObject(self.0.hbmColor);
                }
                if !self.0.hbmMask.is_invalid() {
                    let _ = DeleteObject(self.0.hbmMask);
                }
            }
        }
    }
    let guard = IconHandlesGuard(icon_info);
    let mut hot_x = guard.0.xHotspot;
    let mut hot_y = guard.0.yHotspot;

    let (w, h, rgba) = if !guard.0.hbmColor.is_invalid() {
        read_color_cursor_rgba(guard.0.hbmColor, guard.0.hbmMask)?
    } else if !guard.0.hbmMask.is_invalid() {
        read_mono_cursor_rgba(guard.0.hbmMask)?
    } else {
        return None;
    };

    if w == 0 || h == 0 || w > 128 || h > 128 {
        return None;
    }

    // Chromium/WebView custom CSS cursor limits images larger than 64px reliably; downscale if needed.
    let (out_w, out_h, out_rgba) = if w > 48 || h > 48 {
        hot_x = (hot_x * 32) / w;
        hot_y = (hot_y * 32) / h;
        downscale_rgba_nn(&rgba, w, h, 32, 32)
    } else {
        (w, h, rgba)
    };

    hot_x = hot_x.min(out_w.saturating_sub(1));
    hot_y = hot_y.min(out_h.saturating_sub(1));

    let png = encode_rgba_png(out_w, out_h, &out_rgba);
    let b64 = encode_base64(&png);
    Some(format!("url(\"data:image/png;base64,{b64}\") {hot_x} {hot_y}, auto"))
}

fn read_dib_bgra_top_down(hdc: HDC, hbm: HBITMAP, w: u32, h: u32) -> Option<Vec<u8>> {
    let mut bmi = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w as i32,
            biHeight: -(h as i32),
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    let mut buf = vec![0u8; (w * h * 4) as usize];
    let lines = unsafe {
        GetDIBits(
            hdc,
            hbm,
            0,
            h,
            Some(buf.as_mut_ptr() as *mut c_void),
            &mut bmi,
            DIB_RGB_COLORS,
        )
    };
    if lines == 0 {
        None
    } else {
        Some(buf)
    }
}

fn read_color_cursor_rgba(hbm_color: HBITMAP, hbm_mask: HBITMAP) -> Option<(u32, u32, Vec<u8>)> {
    let mut bmp = BITMAP::default();
    if unsafe {
        GetObjectW(
            hbm_color,
            size_of::<BITMAP>() as i32,
            Some(&mut bmp as *mut BITMAP as *mut c_void),
        )
    } == 0
    {
        return None;
    }
    let w = bmp.bmWidth.max(0) as u32;
    let h = bmp.bmHeight.max(0) as u32;
    if w == 0 || h == 0 {
        return None;
    }

    let screen_dc = unsafe { GetDC(None) };
    let mem_dc = unsafe { CreateCompatibleDC(screen_dc) };
    if mem_dc.is_invalid() {
        if !screen_dc.is_invalid() {
            unsafe { ReleaseDC(None, screen_dc) };
        }
        return None;
    }

    let bgra = read_dib_bgra_top_down(mem_dc, hbm_color, w, h);
    let mask = if !hbm_mask.is_invalid() {
        read_dib_bgra_top_down(mem_dc, hbm_mask, w, h)
    } else {
        None
    };

    unsafe {
        let _ = DeleteDC(mem_dc);
        if !screen_dc.is_invalid() {
            ReleaseDC(None, screen_dc);
        }
    }

    let mut rgba = bgra?;
    let has_alpha = rgba.chunks_exact(4).any(|px| px[3] != 0);
    for (idx, px) in rgba.chunks_exact_mut(4).enumerate() {
        let b = px[0];
        let g = px[1];
        let r = px[2];
        let a = if has_alpha {
            px[3]
        } else if let Some(m) = &mask {
            // Non-alpha cursors rely on the 1bpp AND mask (white = transparent, black = opaque).
            if m[idx * 4] == 0 {
                255
            } else {
                0
            }
        } else {
            255
        };
        px[0] = r;
        px[1] = g;
        px[2] = b;
        px[3] = a;
    }
    Some((w, h, rgba))
}

fn read_mono_cursor_rgba(hbm_mask: HBITMAP) -> Option<(u32, u32, Vec<u8>)> {
    let mut bmp = BITMAP::default();
    if unsafe {
        GetObjectW(
            hbm_mask,
            size_of::<BITMAP>() as i32,
            Some(&mut bmp as *mut BITMAP as *mut c_void),
        )
    } == 0
    {
        return None;
    }
    let w = bmp.bmWidth.max(0) as u32;
    let total_h = bmp.bmHeight.max(0) as u32;
    let h = total_h / 2;
    if w == 0 || h == 0 {
        return None;
    }

    let screen_dc = unsafe { GetDC(None) };
    let mem_dc = unsafe { CreateCompatibleDC(screen_dc) };
    if mem_dc.is_invalid() {
        if !screen_dc.is_invalid() {
            unsafe { ReleaseDC(None, screen_dc) };
        }
        return None;
    }
    let mask = read_dib_bgra_top_down(mem_dc, hbm_mask, w, total_h);
    unsafe {
        let _ = DeleteDC(mem_dc);
        if !screen_dc.is_invalid() {
            ReleaseDC(None, screen_dc);
        }
    }

    let mask = mask?;
    let plane_bytes = (w * h * 4) as usize;
    if mask.len() < plane_bytes * 2 {
        return None;
    }
    let and_plane = &mask[..plane_bytes];
    let xor_plane = &mask[plane_bytes..plane_bytes * 2];

    let mut rgba = vec![0u8; plane_bytes];
    for i in 0..(w * h) as usize {
        let and_white = and_plane[i * 4] != 0;
        let xor_white = xor_plane[i * 4] != 0;
        let off = i * 4;
        match (and_white, xor_white) {
            (false, false) => {
                rgba[off] = 0;
                rgba[off + 1] = 0;
                rgba[off + 2] = 0;
                rgba[off + 3] = 255;
            }
            (false, true) => {
                rgba[off] = 255;
                rgba[off + 1] = 255;
                rgba[off + 2] = 255;
                rgba[off + 3] = 255;
            }
            (true, true) => {
                // Invert-mask cursor pixels (like monochrome I-beam): render dark gray outline for visibility.
                rgba[off] = 32;
                rgba[off + 1] = 32;
                rgba[off + 2] = 32;
                rgba[off + 3] = 220;
            }
            (true, false) => {
                rgba[off + 3] = 0;
            }
        }
    }
    Some((w, h, rgba))
}

fn downscale_rgba_nn(src: &[u8], sw: u32, sh: u32, dw: u32, dh: u32) -> (u32, u32, Vec<u8>) {
    let mut out = vec![0u8; (dw * dh * 4) as usize];
    for y in 0..dh {
        let sy = (y * sh) / dh;
        for x in 0..dw {
            let sx = (x * sw) / dw;
            let si = ((sy * sw + sx) * 4) as usize;
            let di = ((y * dw + x) * 4) as usize;
            out[di..di + 4].copy_from_slice(&src[si..si + 4]);
        }
    }
    (dw, dh, out)
}

fn encode_rgba_png(width: u32, height: u32, rgba: &[u8]) -> Vec<u8> {
    let mut raw = Vec::with_capacity((height * (1 + width * 4)) as usize);
    let stride = (width * 4) as usize;
    for row in 0..height as usize {
        raw.push(0); // filter type 0 (None)
        let start = row * stride;
        raw.extend_from_slice(&rgba[start..start + stride]);
    }

    // Stored zlib stream (no compression needed for tiny <=48px cursors).
    let mut zlib = Vec::with_capacity(raw.len() + 32);
    zlib.push(0x78);
    zlib.push(0x01);
    let mut offset = 0usize;
    while offset < raw.len() {
        let block_len = (raw.len() - offset).min(65535);
        let is_final = u8::from(offset + block_len == raw.len());
        zlib.push(is_final);
        let len_le = (block_len as u16).to_le_bytes();
        let nlen_le = (!(block_len as u16)).to_le_bytes();
        zlib.extend_from_slice(&len_le);
        zlib.extend_from_slice(&nlen_le);
        zlib.extend_from_slice(&raw[offset..offset + block_len]);
        offset += block_len;
    }
    zlib.extend_from_slice(&adler32(&raw).to_be_bytes());

    let mut ihdr = [0u8; 13];
    ihdr[0..4].copy_from_slice(&width.to_be_bytes());
    ihdr[4..8].copy_from_slice(&height.to_be_bytes());
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // color type RGBA
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    let mut png = Vec::with_capacity(64 + zlib.len());
    png.extend_from_slice(&[137, 80, 78, 71, 13, 10, 26, 10]);
    push_png_chunk(&mut png, b"IHDR", &ihdr);
    push_png_chunk(&mut png, b"IDAT", &zlib);
    push_png_chunk(&mut png, b"IEND", &[]);
    png
}

fn push_png_chunk(out: &mut Vec<u8>, tag: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(tag);
    out.extend_from_slice(data);
    let mut crc = crc32_update(0xFFFF_FFFF, tag);
    crc = crc32_update(crc, data);
    out.extend_from_slice(&(!crc).to_be_bytes());
}

fn crc32_update(mut crc: u32, data: &[u8]) -> u32 {
    for &b in data {
        crc ^= u32::from(b);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    crc
}

fn adler32(data: &[u8]) -> u32 {
    let mut s1 = 1u32;
    let mut s2 = 0u32;
    for &b in data {
        s1 = (s1 + u32::from(b)) % 65521;
        s2 = (s2 + s1) % 65521;
    }
    (s2 << 16) | s1
}

fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] =
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = u32::from(chunk[0]);
        let b1 = if chunk.len() > 1 { u32::from(chunk[1]) } else { 0 };
        let b2 = if chunk.len() > 2 { u32::from(chunk[2]) } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((triple >> 6) & 0x3F) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(triple & 0x3F) as usize] as char
        } else {
            '='
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encode_rgba_png_produces_valid_signature_and_base64() {
        let png = encode_rgba_png(2, 2, &[255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 128]);
        assert_eq!(&png[..8], &[137, 80, 78, 71, 13, 10, 26, 10]);
        assert_eq!(&png[png.len() - 8..png.len() - 4], b"IEND");
        let b64 = encode_base64(b"Man");
        assert_eq!(b64, "TWFu");
    }
}
