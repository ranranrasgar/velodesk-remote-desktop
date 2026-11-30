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
    GdiFlush, GetDC, GetMonitorInfoW, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER,
    BI_RGB, CAPTUREBLT, DIB_RGB_COLORS, HBITMAP, HDC, HGDIOBJ, HMONITOR, MONITORINFOEXW, SRCCOPY,
};
use windows::Win32::UI::HiDpi::{
    SetProcessDpiAwarenessContext, SetThreadDpiAwarenessContext,
    DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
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

            if state.sent_initial_frame
                && frame_info.LastPresentTime == 0
                && frame_info.AccumulatedFrames == 0
            {
                let _ = state.duplication.ReleaseFrame();
                return Ok(CaptureTick::Unchanged);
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
