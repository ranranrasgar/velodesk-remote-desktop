use capture::DisplayDescriptor;
use remote_core::{ControlMessage, MouseButtonKind};

#[cfg(target_os = "macos")]
mod macos;
mod stub;
#[cfg(target_os = "windows")]
mod windows;

#[derive(Debug, thiserror::Error)]
pub enum InputError {
    #[error("platform input injection failed: {0}")]
    Platform(String),
}

pub trait InputInjector: Send {
    fn move_mouse(
        &mut self,
        x_norm: f32,
        y_norm: f32,
        display: &DisplayDescriptor,
    ) -> Result<(), InputError>;

    fn mouse_button(
        &mut self,
        button: MouseButtonKind,
        pressed: bool,
        x_norm: f32,
        y_norm: f32,
        display: &DisplayDescriptor,
    ) -> Result<(), InputError>;

    fn mouse_wheel(&mut self, delta_x: i32, delta_y: i32) -> Result<(), InputError>;

    fn key_event(
        &mut self,
        code: &str,
        key: &str,
        pressed: bool,
    ) -> Result<(), InputError>;

    fn release_all_keys(&mut self) -> Result<(), InputError>;
}

/// Create the platform-native input injector.
pub fn create_injector() -> Box<dyn InputInjector> {
    #[cfg(target_os = "windows")]
    {
        Box::new(windows::WindowsInjector::new())
    }
    #[cfg(target_os = "macos")]
    {
        Box::new(macos::MacOsInjector::new())
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        Box::new(stub::StubInjector::default())
    }
}

/// Ensure the dedicated OS input worker thread operates in native physical coordinates.
pub fn init_input_thread() {
    #[cfg(target_os = "windows")]
    windows::init_thread();
}

/// Create a recording stub injector for unit/integration tests.
pub fn create_stub_injector() -> stub::StubInjector {
    stub::StubInjector::default()
}

/// Map normalized `[0.0, 1.0]` coordinates within a `DisplayDescriptor` to absolute desktop pixels.
pub fn norm_to_display_pixel(x_norm: f32, y_norm: f32, display: &DisplayDescriptor) -> (i32, i32) {
    let cx = x_norm.clamp(0.0, 1.0);
    let cy = y_norm.clamp(0.0, 1.0);
    let max_x = display.summary.width.saturating_sub(1) as f32;
    let max_y = display.summary.height.saturating_sub(1) as f32;
    let px = display.left + (cx * max_x).round() as i32;
    let py = display.top + (cy * max_y).round() as i32;
    (px, py)
}

/// Apply a `ControlMessage` onto an `InputInjector` for the active display.
pub fn apply_control_input(
    injector: &mut dyn InputInjector,
    msg: &ControlMessage,
    displays: &[DisplayDescriptor],
    active_monitor: usize,
) -> Result<(), InputError> {
    let pick_display = |idx: usize| -> Option<&DisplayDescriptor> {
        displays.get(idx).or_else(|| displays.get(active_monitor)).or_else(|| displays.first())
    };

    match msg {
        ControlMessage::MouseMove {
            x_norm,
            y_norm,
            monitor_index,
        } => {
            if let Some(disp) = pick_display(*monitor_index) {
                injector.move_mouse(*x_norm, *y_norm, disp)?;
            }
        }
        ControlMessage::MouseButton {
            button,
            pressed,
            x_norm,
            y_norm,
            monitor_index,
        } => {
            if let Some(disp) = pick_display(*monitor_index) {
                injector.mouse_button(*button, *pressed, *x_norm, *y_norm, disp)?;
            }
        }
        ControlMessage::MouseWheel { delta_x, delta_y } => {
            injector.mouse_wheel(*delta_x, *delta_y)?;
        }
        ControlMessage::KeyEvent {
            code,
            key,
            pressed,
            ..
        } => {
            injector.key_event(code, key, *pressed)?;
        }
        ControlMessage::ReleaseAllKeys => {
            injector.release_all_keys()?;
        }
        ControlMessage::SendSas => {
            // Standard user-mode desktop processes cannot directly synthesize Ctrl+Alt+Del (SAS)
            // without a Windows service running under SYSTEM; instead trigger Ctrl+Shift+Esc (Task Manager)
            // or Win+L fallback if elevated is unavailable. We send Ctrl+Shift+Escape safely.
            injector.key_event("ControlLeft", "Control", true)?;
            injector.key_event("ShiftLeft", "Shift", true)?;
            injector.key_event("Escape", "Escape", true)?;
            injector.key_event("Escape", "Escape", false)?;
            injector.key_event("ShiftLeft", "Shift", false)?;
            injector.key_event("ControlLeft", "Control", false)?;
        }
        _ => {}
    }
    Ok(())
}

/// Inject platform copy shortcut (`Ctrl+C` on Windows/Linux, `Cmd+C` on macOS).
pub fn trigger_copy_shortcut(injector: &mut dyn InputInjector) -> Result<(), InputError> {
    #[cfg(target_os = "macos")]
    let mod_code = "MetaLeft";
    #[cfg(target_os = "macos")]
    let mod_key = "Meta";

    #[cfg(not(target_os = "macos"))]
    let mod_code = "ControlLeft";
    #[cfg(not(target_os = "macos"))]
    let mod_key = "Control";

    injector.key_event(mod_code, mod_key, true)?;
    injector.key_event("KeyC", "c", true)?;
    injector.key_event("KeyC", "c", false)?;
    injector.key_event(mod_code, mod_key, false)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use remote_core::DisplaySummary;

    #[test]
    fn norm_maps_multi_monitor_offsets() {
        let secondary = DisplayDescriptor {
            summary: DisplaySummary {
                index: 1,
                name: "Left Monitor".into(),
                width: 1920,
                height: 1080,
                is_primary: false,
            },
            left: -1920,
            top: 0,
        };
        assert_eq!(norm_to_display_pixel(0.0, 0.0, &secondary), (-1920, 0));
        assert_eq!(norm_to_display_pixel(1.0, 1.0, &secondary), (-1, 1079));
        assert_eq!(norm_to_display_pixel(0.5, 0.5, &secondary), (-960, 540));
    }

    #[test]
    fn stub_injector_records_events() {
        let mut inj = create_stub_injector();
        let disp = DisplayDescriptor {
            summary: DisplaySummary {
                index: 0,
                name: "Primary".into(),
                width: 1920,
                height: 1080,
                is_primary: true,
            },
            left: 0,
            top: 0,
        };
        apply_control_input(
            &mut inj,
            &ControlMessage::MouseButton {
                button: MouseButtonKind::Left,
                pressed: true,
                x_norm: 0.5,
                y_norm: 0.5,
                monitor_index: 0,
            },
            &[disp],
            0,
        )
        .unwrap();
        assert_eq!(inj.events.len(), 1);
    }
}
