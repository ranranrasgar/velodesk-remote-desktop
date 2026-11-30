use crate::{norm_to_display_pixel, InputError, InputInjector};
use capture::DisplayDescriptor;
use core_graphics::event::{
    CGEvent, CGEventFlags, CGEventTapLocation, CGEventType, CGKeyCode, CGMouseButton,
    ScrollEventUnit,
};
use core_graphics::event_source::{CGEventSource, CGEventSourceStateID};
use core_graphics::geometry::CGPoint;
use remote_core::MouseButtonKind;
use std::collections::HashSet;

pub struct MacOsInjector {
    pressed_keycodes: HashSet<CGKeyCode>,
    active_flags: CGEventFlags,
}

impl MacOsInjector {
    pub fn new() -> Self {
        Self {
            pressed_keycodes: HashSet::new(),
            active_flags: CGEventFlags::CGEventFlagNull,
        }
    }

    fn source() -> Result<CGEventSource, InputError> {
        CGEventSource::new(CGEventSourceStateID::HIDSystemState)
            .map_err(|_| InputError::Platform("failed to create CGEventSource (check Accessibility permission)".into()))
    }
}

impl InputInjector for MacOsInjector {
    fn move_mouse(
        &mut self,
        x_norm: f32,
        y_norm: f32,
        display: &DisplayDescriptor,
    ) -> Result<(), InputError> {
        let (px, py) = norm_to_display_pixel(x_norm, y_norm, display);
        let source = Self::source()?;
        let pt = CGPoint::new(px as f64, py as f64);
        let event = CGEvent::new_mouse_event(
            source,
            CGEventType::MouseMoved,
            pt,
            CGMouseButton::Left,
        )
        .map_err(|_| InputError::Platform("failed to create MouseMoved CGEvent".into()))?;
        event.post(CGEventTapLocation::HID);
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
        let (px, py) = norm_to_display_pixel(x_norm, y_norm, display);
        let source = Self::source()?;
        let pt = CGPoint::new(px as f64, py as f64);
        let (ev_type, cg_btn) = match (button, pressed) {
            (MouseButtonKind::Left, true) => (CGEventType::LeftMouseDown, CGMouseButton::Left),
            (MouseButtonKind::Left, false) => (CGEventType::LeftMouseUp, CGMouseButton::Left),
            (MouseButtonKind::Right, true) => (CGEventType::RightMouseDown, CGMouseButton::Right),
            (MouseButtonKind::Right, false) => (CGEventType::RightMouseUp, CGMouseButton::Right),
            (_, true) => (CGEventType::OtherMouseDown, CGMouseButton::Center),
            (_, false) => (CGEventType::OtherMouseUp, CGMouseButton::Center),
        };
        let event = CGEvent::new_mouse_event(source, ev_type, pt, cg_btn)
            .map_err(|_| InputError::Platform("failed to create MouseButton CGEvent".into()))?;
        event.post(CGEventTapLocation::HID);
        Ok(())
    }

    fn mouse_wheel(&mut self, delta_x: i32, delta_y: i32) -> Result<(), InputError> {
        let source = Self::source()?;
        let event = CGEvent::new_scroll_event(
            source,
            ScrollEventUnit::LINE,
            2,
            delta_y * 3,
            delta_x * 3,
            0,
        )
        .map_err(|_| InputError::Platform("failed to create Scroll CGEvent".into()))?;
        event.post(CGEventTapLocation::HID);
        Ok(())
    }

    fn key_event(&mut self, code: &str, _key: &str, pressed: bool) -> Result<(), InputError> {
        let Some(keycode) = map_dom_code_to_macos(code) else {
            return Ok(());
        };
        if let Some(flag) = modifier_flag_for_code(code) {
            if pressed {
                self.active_flags.insert(flag);
            } else {
                self.active_flags.remove(flag);
            }
        }
        if pressed {
            self.pressed_keycodes.insert(keycode);
        } else {
            self.pressed_keycodes.remove(&keycode);
        }
        let source = Self::source()?;
        let event = CGEvent::new_keyboard_event(source, keycode, pressed)
            .map_err(|_| InputError::Platform("failed to create Keyboard CGEvent".into()))?;
        event.set_flags(self.active_flags);
        event.post(CGEventTapLocation::HID);
        Ok(())
    }

    fn release_all_keys(&mut self) -> Result<(), InputError> {
        let codes: Vec<CGKeyCode> = self.pressed_keycodes.drain().collect();
        self.active_flags = CGEventFlags::CGEventFlagNull;
        let source = Self::source()?;
        for keycode in codes {
            if let Ok(event) = CGEvent::new_keyboard_event(source.clone(), keycode, false) {
                event.post(CGEventTapLocation::HID);
            }
        }
        Ok(())
    }
}

fn modifier_flag_for_code(code: &str) -> Option<CGEventFlags> {
    match code {
        "ShiftLeft" | "ShiftRight" => Some(CGEventFlags::CGEventFlagShift),
        "ControlLeft" | "ControlRight" => Some(CGEventFlags::CGEventFlagControl),
        "AltLeft" | "AltRight" => Some(CGEventFlags::CGEventFlagAlternate),
        "MetaLeft" | "MetaRight" => Some(CGEventFlags::CGEventFlagCommand),
        _ => None,
    }
}

fn map_dom_code_to_macos(code: &str) -> Option<CGKeyCode> {
    let kc = match code {
        "KeyA" => 0x00,
        "KeyS" => 0x01,
        "KeyD" => 0x02,
        "KeyF" => 0x03,
        "KeyH" => 0x04,
        "KeyG" => 0x05,
        "KeyZ" => 0x06,
        "KeyX" => 0x07,
        "KeyC" => 0x08,
        "KeyV" => 0x09,
        "KeyB" => 0x0B,
        "KeyQ" => 0x0C,
        "KeyW" => 0x0D,
        "KeyE" => 0x0E,
        "KeyR" => 0x0F,
        "KeyY" => 0x10,
        "KeyT" => 0x11,
        "Digit1" => 0x12,
        "Digit2" => 0x13,
        "Digit3" => 0x14,
        "Digit4" => 0x15,
        "Digit6" => 0x16,
        "Digit5" => 0x17,
        "Equal" => 0x18,
        "Digit9" => 0x19,
        "Digit7" => 0x1A,
        "Minus" => 0x1B,
        "Digit8" => 0x1C,
        "Digit0" => 0x1D,
        "BracketRight" => 0x1E,
        "KeyO" => 0x1F,
        "KeyU" => 0x20,
        "BracketLeft" => 0x21,
        "KeyI" => 0x22,
        "KeyP" => 0x23,
        "Enter" => 0x24,
        "KeyL" => 0x25,
        "KeyJ" => 0x26,
        "Quote" => 0x27,
        "KeyK" => 0x28,
        "Semicolon" => 0x29,
        "Backslash" => 0x2A,
        "Comma" => 0x2B,
        "Slash" => 0x2C,
        "KeyN" => 0x2D,
        "KeyM" => 0x2E,
        "Period" => 0x2F,
        "Tab" => 0x30,
        "Space" => 0x31,
        "Backquote" => 0x32,
        "Backspace" => 0x33,
        "Escape" => 0x35,
        "MetaRight" => 0x36,
        "MetaLeft" => 0x37,
        "ShiftLeft" => 0x38,
        "CapsLock" => 0x39,
        "AltLeft" => 0x3A,
        "ControlLeft" => 0x3B,
        "ShiftRight" => 0x3C,
        "AltRight" => 0x3D,
        "ControlRight" => 0x3E,
        "F1" => 0x7A,
        "F2" => 0x78,
        "F3" => 0x63,
        "F4" => 0x76,
        "F5" => 0x60,
        "F6" => 0x61,
        "F7" => 0x62,
        "F8" => 0x64,
        "F9" => 0x65,
        "F10" => 0x6D,
        "F11" => 0x67,
        "F12" => 0x6F,
        "Delete" => 0x75,
        "Home" => 0x73,
        "End" => 0x77,
        "PageUp" => 0x74,
        "PageDown" => 0x79,
        "ArrowLeft" => 0x7B,
        "ArrowRight" => 0x7C,
        "ArrowDown" => 0x7D,
        "ArrowUp" => 0x7E,
        _ => return None,
    };
    Some(kc)
}
