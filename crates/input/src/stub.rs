use crate::{norm_to_display_pixel, InputError, InputInjector};
use capture::DisplayDescriptor;
use remote_core::MouseButtonKind;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RecordedInput {
    Move(i32, i32),
    Button(MouseButtonKind, bool, i32, i32),
    Wheel(i32, i32),
    Key(String, String, bool),
    ReleaseAll,
}

#[derive(Debug, Default)]
pub struct StubInjector {
    pub events: Vec<RecordedInput>,
}

impl InputInjector for StubInjector {
    fn move_mouse(
        &mut self,
        x_norm: f32,
        y_norm: f32,
        display: &DisplayDescriptor,
    ) -> Result<(), InputError> {
        let (x, y) = norm_to_display_pixel(x_norm, y_norm, display);
        self.events.push(RecordedInput::Move(x, y));
        Ok(())
    }

    fn mouse_button(
        &mut self,
        button: MouseButtonKind,
        pressed: bool,
        x_norm: f32,
        y_norm: f32,
        display: &DisplayDescriptor,
    ) -> Result<(), InputError> {
        let (x, y) = norm_to_display_pixel(x_norm, y_norm, display);
        self.events
            .push(RecordedInput::Button(button, pressed, x, y));
        Ok(())
    }

    fn mouse_wheel(&mut self, delta_x: i32, delta_y: i32) -> Result<(), InputError> {
        self.events.push(RecordedInput::Wheel(delta_x, delta_y));
        Ok(())
    }

    fn key_event(&mut self, code: &str, key: &str, pressed: bool) -> Result<(), InputError> {
        self.events
            .push(RecordedInput::Key(code.into(), key.into(), pressed));
        Ok(())
    }

    fn release_all_keys(&mut self) -> Result<(), InputError> {
        self.events.push(RecordedInput::ReleaseAll);
        Ok(())
    }
}
