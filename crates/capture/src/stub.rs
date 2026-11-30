use crate::{CaptureError, CaptureTick, DisplayDescriptor, RawFrame, ScreenCapturer};
use remote_core::DisplaySummary;

pub struct StubCapturer {
    tick: u64,
}

impl StubCapturer {
    pub fn new() -> Self {
        Self { tick: 0 }
    }
}

impl Default for StubCapturer {
    fn default() -> Self {
        Self::new()
    }
}

impl ScreenCapturer for StubCapturer {
    fn displays(&self) -> Result<Vec<DisplayDescriptor>, CaptureError> {
        Ok(vec![DisplayDescriptor {
            summary: DisplaySummary {
                index: 0,
                name: "Virtual Display 1".to_string(),
                width: 640,
                height: 360,
                is_primary: true,
            },
            left: 0,
            top: 0,
        }])
    }

    fn capture_tick(&mut self, display_index: usize) -> Result<CaptureTick, CaptureError> {
        if display_index != 0 {
            return Err(CaptureError::InvalidDisplay(display_index));
        }
        self.tick = self.tick.wrapping_add(1);
        let width = 640u32;
        let height = 360u32;
        let mut bgra = Vec::with_capacity((width * height * 4) as usize);
        let offset = (self.tick * 7) as u8;
        for y in 0..height {
            for x in 0..width {
                bgra.push(96);
                bgra.push(((y as u8).wrapping_mul(2)) & 0xFF);
                bgra.push(((x as u8).wrapping_add(offset)) & 0xFF);
                bgra.push(255);
            }
        }
        Ok(CaptureTick::Frame(RawFrame {
            width,
            height,
            bgra,
        }))
    }
}
