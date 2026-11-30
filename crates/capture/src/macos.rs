use crate::{CaptureError, CaptureTick, DisplayDescriptor, RawFrame, ScreenCapturer};
use core_graphics::display::CGDisplay;
use remote_core::DisplaySummary;

pub struct MacOsCapturer;

impl MacOsCapturer {
    pub fn new() -> Self {
        Self
    }
}

impl ScreenCapturer for MacOsCapturer {
    fn displays(&self) -> Result<Vec<DisplayDescriptor>, CaptureError> {
        let ids = CGDisplay::active_displays()
            .map_err(|code| CaptureError::Platform(format!("CGGetActiveDisplayList error {code}")))?;
        if ids.is_empty() {
            return Err(CaptureError::NoDisplays);
        }

        let main_id = CGDisplay::main().id;
        let mut descriptors: Vec<DisplayDescriptor> = ids
            .into_iter()
            .enumerate()
            .map(|(idx, id)| {
                let disp = CGDisplay::new(id);
                let bounds = disp.bounds();
                let is_primary = id == main_id;
                DisplayDescriptor {
                    summary: DisplaySummary {
                        index: idx,
                        name: if is_primary {
                            format!(
                                "Built-in / Main ({}x{})",
                                bounds.size.width as u32, bounds.size.height as u32
                            )
                        } else {
                            format!(
                                "Display {} ({}x{})",
                                idx + 1,
                                bounds.size.width as u32,
                                bounds.size.height as u32
                            )
                        },
                        width: bounds.size.width.max(1.0) as u32,
                        height: bounds.size.height.max(1.0) as u32,
                        is_primary,
                    },
                    left: bounds.origin.x as i32,
                    top: bounds.origin.y as i32,
                }
            })
            .collect();

        descriptors.sort_by_key(|d| !d.summary.is_primary);
        for (idx, item) in descriptors.iter_mut().enumerate() {
            item.summary.index = idx;
        }
        Ok(descriptors)
    }

    fn capture_tick(&mut self, display_index: usize) -> Result<CaptureTick, CaptureError> {
        let ids = CGDisplay::active_displays()
            .map_err(|code| CaptureError::Platform(format!("CGGetActiveDisplayList error {code}")))?;
        let main_id = CGDisplay::main().id;
        let mut sorted_ids = ids;
        sorted_ids.sort_by_key(|&id| id != main_id);

        let disp_id = *sorted_ids
            .get(display_index)
            .ok_or(CaptureError::InvalidDisplay(display_index))?;

        let display = CGDisplay::new(disp_id);
        let image = display.image().ok_or_else(|| {
            CaptureError::Platform(
                "CGDisplay::image() returned None (grant Screen Recording permission in macOS Settings)"
                    .into(),
            )
        })?;

        let width = image.width();
        let height = image.height();
        let bytes_per_row = image.bytes_per_row();
        let data = image.data();
        let raw = data.bytes();
        let tight_row = width * 4;

        let mut bgra = Vec::with_capacity(height * tight_row);
        if bytes_per_row == tight_row {
            bgra.extend_from_slice(&raw[..height * tight_row]);
        } else {
            for y in 0..height {
                let start = y * bytes_per_row;
                bgra.extend_from_slice(&raw[start..start + tight_row]);
            }
        }
        Ok(CaptureTick::Frame(RawFrame {
            width: width as u32,
            height: height as u32,
            bgra,
        }))
    }
}
