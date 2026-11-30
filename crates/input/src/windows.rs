use crate::{norm_to_display_pixel, InputError, InputInjector};
use capture::DisplayDescriptor;
use remote_core::MouseButtonKind;
use std::collections::HashSet;
use std::mem::size_of;
use windows::Win32::Foundation::{HWND, LPARAM, POINT, WPARAM};
use windows::Win32::System::Threading::GetCurrentProcessId;
use windows::Win32::UI::HiDpi::{
    SetProcessDpiAwarenessContext, SetThreadDpiAwarenessContext,
    DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT, KEYBD_EVENT_FLAGS,
    KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE, MOUSEEVENTF_ABSOLUTE,
    MOUSEEVENTF_HWHEEL, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MIDDLEDOWN,
    MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_MOVE, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP,
    MOUSEEVENTF_VIRTUALDESK, MOUSEEVENTF_WHEEL, MOUSEEVENTF_XDOWN, MOUSEEVENTF_XUP, MOUSEINPUT,
    VIRTUAL_KEY, VK_0, VK_1, VK_2, VK_3, VK_4, VK_5, VK_6, VK_7, VK_8, VK_9, VK_A, VK_ADD,
    VK_B, VK_BACK, VK_C, VK_CAPITAL, VK_D, VK_DECIMAL, VK_DELETE, VK_DIVIDE, VK_DOWN, VK_E,
    VK_END, VK_ESCAPE, VK_F, VK_F1, VK_F10, VK_F11, VK_F12, VK_F2, VK_F3, VK_F4, VK_F5, VK_F6,
    VK_F7, VK_F8, VK_F9, VK_G, VK_H, VK_HOME, VK_I, VK_INSERT, VK_J, VK_K, VK_L, VK_LCONTROL,
    VK_LEFT, VK_LMENU, VK_LSHIFT, VK_LWIN, VK_M, VK_MULTIPLY, VK_N, VK_NEXT, VK_NUMLOCK,
    VK_NUMPAD0, VK_NUMPAD1, VK_NUMPAD2, VK_NUMPAD3, VK_NUMPAD4, VK_NUMPAD5, VK_NUMPAD6,
    VK_NUMPAD7, VK_NUMPAD8, VK_NUMPAD9, VK_O, VK_OEM_1, VK_OEM_2, VK_OEM_3, VK_OEM_4, VK_OEM_5,
    VK_OEM_6, VK_OEM_7, VK_OEM_COMMA, VK_OEM_MINUS, VK_OEM_PERIOD, VK_OEM_PLUS, VK_P, VK_PAUSE,
    VK_PRIOR, VK_Q, VK_R, VK_RCONTROL, VK_RETURN, VK_RIGHT, VK_RMENU, VK_RSHIFT, VK_RWIN, VK_S,
    VK_SCROLL, VK_SNAPSHOT, VK_SPACE, VK_SUBTRACT, VK_T, VK_TAB, VK_U, VK_UP, VK_V, VK_W, VK_X,
    VK_Y, VK_Z,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetAncestor, GetClassNameW, GetSystemMetrics, GetWindowThreadProcessId, IsZoomed, PostMessageW,
    SendMessageTimeoutW, WindowFromPoint, GA_ROOT, HTCLOSE, HTMAXBUTTON, HTMINBUTTON, SC_MAXIMIZE,
    SC_MINIMIZE, SC_RESTORE, SMTO_ABORTIFHUNG, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN,
    SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, WM_CLOSE, WM_NCHITTEST, WM_SYSCOMMAND,
};

const BTN_MASK_LEFT: u8 = 1 << 0;
const BTN_MASK_RIGHT: u8 = 1 << 1;
const BTN_MASK_MIDDLE: u8 = 1 << 2;
const BTN_MASK_BACK: u8 = 1 << 3;
const BTN_MASK_FORWARD: u8 = 1 << 4;

#[derive(Default)]
pub struct WindowsInjector {
    pressed_vks: HashSet<u16>,
    pressed_buttons_mask: u8,
    pending_nonmodal_caption: Option<(isize, u32)>,
}

pub fn init_thread() {
    unsafe {
        let _ = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
}

impl WindowsInjector {
    pub fn new() -> Self {
        unsafe {
            // Ensure virtual screen metrics agree with Per-Monitor V2 capture coordinates.
            let _ = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
            let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        }
        Self::default()
    }

    fn pixel_to_virtual_abs(px: i32, py: i32, vx: i32, vy: i32, vw: i32, vh: i32) -> (i32, i32) {
        let span_x = vw.saturating_sub(1).max(1) as i64;
        let span_y = vh.saturating_sub(1).max(1) as i64;
        let abs_x = (((px - vx) as i64) * 65535 + span_x / 2) / span_x;
        let abs_y = (((py - vy) as i64) * 65535 + span_y / 2) / span_y;
        (abs_x.clamp(0, 65535) as i32, abs_y.clamp(0, 65535) as i32)
    }

    fn to_virtual_desktop_abs(px: i32, py: i32) -> (i32, i32) {
        unsafe {
            let vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
            let vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
            let vw = GetSystemMetrics(SM_CXVIRTUALSCREEN).max(1);
            let vh = GetSystemMetrics(SM_CYVIRTUALSCREEN).max(1);
            Self::pixel_to_virtual_abs(px, py, vx, vy, vw, vh)
        }
    }

    fn mouse_move_input(dx: i32, dy: i32) -> INPUT {
        INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dx,
                    dy,
                    mouseData: 0,
                    dwFlags: MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        }
    }

    fn send_inputs(inputs: &[INPUT]) -> Result<(), InputError> {
        if inputs.is_empty() {
            return Ok(());
        }
        let sent = unsafe { SendInput(inputs, size_of::<INPUT>() as i32) };
        if sent == 0 {
            return Err(InputError::Platform("SendInput returned 0".into()));
        }
        Ok(())
    }

    /// Detect whether `(px, py)` hits Minimize/Maximize/Close on VeloDesk's own window or
    /// `TaskManagerWindow` so we can dispatch `WM_SYSCOMMAND`/`WM_CLOSE` via `PostMessageW`
    /// without entering Win32's synchronous modal `WM_NCLBUTTONDOWN` caption capture loop.
    fn probe_nonmodal_caption_hit(px: i32, py: i32) -> Option<(HWND, u32)> {
        unsafe {
            let child = WindowFromPoint(POINT { x: px, y: py });
            if child.is_invalid() {
                return None;
            }
            let root = GetAncestor(child, GA_ROOT);
            let target = if root.is_invalid() { child } else { root };

            let mut pid = 0u32;
            GetWindowThreadProcessId(target, Some(&mut pid));
            let is_self = pid == GetCurrentProcessId();

            let is_taskmgr = if !is_self {
                let mut cls_buf = [0u16; 64];
                let len = GetClassNameW(target, &mut cls_buf) as usize;
                len > 0 && String::from_utf16_lossy(&cls_buf[..len]) == "TaskManagerWindow"
            } else {
                false
            };

            if !is_self && !is_taskmgr {
                return None;
            }

            let lp = (((py as i16 as u16 as u32) << 16) | (px as i16 as u16 as u32)) as isize;
            let mut hit: usize = 0;
            if SendMessageTimeoutW(
                target,
                WM_NCHITTEST,
                WPARAM(0),
                LPARAM(lp),
                SMTO_ABORTIFHUNG,
                40,
                Some(&mut hit),
            )
            .0 == 0
            {
                return None;
            }

            let hit_u32 = hit as u32;
            if hit_u32 == HTMINBUTTON || hit_u32 == HTMAXBUTTON || hit_u32 == HTCLOSE {
                Some((target, hit_u32))
            } else {
                None
            }
        }
    }

    fn post_caption_command(hwnd: HWND, hit: u32) {
        unsafe {
            match hit {
                HTMINBUTTON => {
                    let _ = PostMessageW(hwnd, WM_SYSCOMMAND, WPARAM(SC_MINIMIZE as usize), LPARAM(0));
                }
                HTMAXBUTTON => {
                    let cmd = if IsZoomed(hwnd).as_bool() {
                        SC_RESTORE
                    } else {
                        SC_MAXIMIZE
                    };
                    let _ = PostMessageW(hwnd, WM_SYSCOMMAND, WPARAM(cmd as usize), LPARAM(0));
                }
                HTCLOSE => {
                    let _ = PostMessageW(hwnd, WM_CLOSE, WPARAM(0), LPARAM(0));
                }
                _ => {}
            }
        }
    }

    fn send_vk(&mut self, vk: VIRTUAL_KEY, extended: bool, pressed: bool) -> Result<(), InputError> {
        let mut flags = KEYBD_EVENT_FLAGS(0);
        if extended {
            flags |= KEYEVENTF_EXTENDEDKEY;
        }
        if !pressed {
            flags |= KEYEVENTF_KEYUP;
            self.pressed_vks.remove(&vk.0);
        } else {
            self.pressed_vks.insert(vk.0);
        }

        let input = INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: vk,
                    wScan: 0,
                    dwFlags: flags,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        };
        Self::send_inputs(&[input])
    }
}

impl InputInjector for WindowsInjector {
    fn move_mouse(
        &mut self,
        x_norm: f32,
        y_norm: f32,
        display: &DisplayDescriptor,
    ) -> Result<(), InputError> {
        let (px, py) = norm_to_display_pixel(x_norm, y_norm, display);
        let (dx, dy) = Self::to_virtual_desktop_abs(px, py);
        Self::send_inputs(&[Self::mouse_move_input(dx, dy)])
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
        let (dx, dy) = Self::to_virtual_desktop_abs(px, py);
        let (btn_flag, mouse_data, bit) = match (button, pressed) {
            (MouseButtonKind::Left, true) => (MOUSEEVENTF_LEFTDOWN, 0u32, BTN_MASK_LEFT),
            (MouseButtonKind::Left, false) => (MOUSEEVENTF_LEFTUP, 0, BTN_MASK_LEFT),
            (MouseButtonKind::Right, true) => (MOUSEEVENTF_RIGHTDOWN, 0, BTN_MASK_RIGHT),
            (MouseButtonKind::Right, false) => (MOUSEEVENTF_RIGHTUP, 0, BTN_MASK_RIGHT),
            (MouseButtonKind::Middle, true) => (MOUSEEVENTF_MIDDLEDOWN, 0, BTN_MASK_MIDDLE),
            (MouseButtonKind::Middle, false) => (MOUSEEVENTF_MIDDLEUP, 0, BTN_MASK_MIDDLE),
            (MouseButtonKind::Back, true) => (MOUSEEVENTF_XDOWN, 1, BTN_MASK_BACK),
            (MouseButtonKind::Back, false) => (MOUSEEVENTF_XUP, 1, BTN_MASK_BACK),
            (MouseButtonKind::Forward, true) => (MOUSEEVENTF_XDOWN, 2, BTN_MASK_FORWARD),
            (MouseButtonKind::Forward, false) => (MOUSEEVENTF_XUP, 2, BTN_MASK_FORWARD),
        };
        let move_input = Self::mouse_move_input(dx, dy);

        // Non-blocking path for VeloDesk's own caption buttons & Task Manager caption buttons:
        // avoids `DefWindowProc`'s modal `WM_NCLBUTTONDOWN` `SetCapture` loop completely.
        if matches!(button, MouseButtonKind::Left) {
            if pressed {
                if let Some((hwnd, hit)) = Self::probe_nonmodal_caption_hit(px, py) {
                    self.pending_nonmodal_caption = Some((hwnd.0 as isize, hit));
                    let _ = Self::send_inputs(&[move_input]);
                    return Ok(());
                }
                self.pending_nonmodal_caption = None;
            } else if let Some((saved_hwnd, saved_hit)) = self.pending_nonmodal_caption.take() {
                let _ = Self::send_inputs(&[move_input]);
                if let Some((cur_hwnd, cur_hit)) = Self::probe_nonmodal_caption_hit(px, py) {
                    if cur_hwnd.0 as isize == saved_hwnd && cur_hit == saved_hit {
                        Self::post_caption_command(cur_hwnd, cur_hit);
                    }
                } else {
                    // User pressed & released fast even if hit shifted 1px; still honor the button if inside same root HWND
                    let hwnd = HWND(saved_hwnd as *mut core::ffi::c_void);
                    Self::post_caption_command(hwnd, saved_hit);
                }
                return Ok(());
            }
        }

        if pressed {
            self.pressed_buttons_mask |= bit;
        } else {
            self.pressed_buttons_mask &= !bit;
        }

        // Position cursor first, pause briefly so Win32/DWM non-client hit-testing
        // (`WM_NCHITTEST` on Minimize/Maximize/Close buttons) updates hover state, then click.
        let btn_input = INPUT {
            r#type: INPUT_MOUSE,
            Anonymous: INPUT_0 {
                mi: MOUSEINPUT {
                    dx: 0,
                    dy: 0,
                    mouseData: mouse_data,
                    dwFlags: btn_flag,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        };
        Self::send_inputs(&[move_input])?;
        std::thread::sleep(std::time::Duration::from_millis(2));
        Self::send_inputs(&[btn_input])
    }

    fn mouse_wheel(&mut self, delta_x: i32, delta_y: i32) -> Result<(), InputError> {
        let mut inputs = Vec::new();
        if delta_y != 0 {
            inputs.push(INPUT {
                r#type: INPUT_MOUSE,
                Anonymous: INPUT_0 {
                    mi: MOUSEINPUT {
                        dx: 0,
                        dy: 0,
                        mouseData: (delta_y * 120) as u32,
                        dwFlags: MOUSEEVENTF_WHEEL,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            });
        }
        if delta_x != 0 {
            inputs.push(INPUT {
                r#type: INPUT_MOUSE,
                Anonymous: INPUT_0 {
                    mi: MOUSEINPUT {
                        dx: 0,
                        dy: 0,
                        mouseData: (delta_x * 120) as u32,
                        dwFlags: MOUSEEVENTF_HWHEEL,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            });
        }
        Self::send_inputs(&inputs)
    }

    fn key_event(&mut self, code: &str, key: &str, pressed: bool) -> Result<(), InputError> {
        if let Some((vk, extended)) = map_dom_code_to_vk(code) {
            return self.send_vk(vk, extended, pressed);
        }

        // Fallback to Unicode synthesis for printable characters not covered by DOM code map.
        let mut chars = key.chars();
        if let (Some(ch), None) = (chars.next(), chars.next()) {
            let mut flags = KEYEVENTF_UNICODE;
            if !pressed {
                flags |= KEYEVENTF_KEYUP;
            }
            let input = INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wVk: VIRTUAL_KEY(0),
                        wScan: ch as u16,
                        dwFlags: flags,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            };
            return Self::send_inputs(&[input]);
        }
        Ok(())
    }

    fn release_all_keys(&mut self) -> Result<(), InputError> {
        self.pending_nonmodal_caption = None;
        let vks: Vec<u16> = self.pressed_vks.drain().collect();
        let mut inputs: Vec<INPUT> = vks
            .into_iter()
            .map(|vk| INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wVk: VIRTUAL_KEY(vk),
                        wScan: 0,
                        dwFlags: KEYEVENTF_KEYUP,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            })
            .collect();

        let btn_mask = self.pressed_buttons_mask;
        self.pressed_buttons_mask = 0;
        for (bit, flag, data) in [
            (BTN_MASK_LEFT, MOUSEEVENTF_LEFTUP, 0u32),
            (BTN_MASK_RIGHT, MOUSEEVENTF_RIGHTUP, 0u32),
            (BTN_MASK_MIDDLE, MOUSEEVENTF_MIDDLEUP, 0u32),
            (BTN_MASK_BACK, MOUSEEVENTF_XUP, 1u32),
            (BTN_MASK_FORWARD, MOUSEEVENTF_XUP, 2u32),
        ] {
            if btn_mask & bit != 0 {
                inputs.push(INPUT {
                    r#type: INPUT_MOUSE,
                    Anonymous: INPUT_0 {
                        mi: MOUSEINPUT {
                            dx: 0,
                            dy: 0,
                            mouseData: data,
                            dwFlags: flag,
                            time: 0,
                            dwExtraInfo: 0,
                        },
                    },
                });
            }
        }

        Self::send_inputs(&inputs)
    }
}

fn map_dom_code_to_vk(code: &str) -> Option<(VIRTUAL_KEY, bool)> {
    let pair = match code {
        "KeyA" => (VK_A, false),
        "KeyB" => (VK_B, false),
        "KeyC" => (VK_C, false),
        "KeyD" => (VK_D, false),
        "KeyE" => (VK_E, false),
        "KeyF" => (VK_F, false),
        "KeyG" => (VK_G, false),
        "KeyH" => (VK_H, false),
        "KeyI" => (VK_I, false),
        "KeyJ" => (VK_J, false),
        "KeyK" => (VK_K, false),
        "KeyL" => (VK_L, false),
        "KeyM" => (VK_M, false),
        "KeyN" => (VK_N, false),
        "KeyO" => (VK_O, false),
        "KeyP" => (VK_P, false),
        "KeyQ" => (VK_Q, false),
        "KeyR" => (VK_R, false),
        "KeyS" => (VK_S, false),
        "KeyT" => (VK_T, false),
        "KeyU" => (VK_U, false),
        "KeyV" => (VK_V, false),
        "KeyW" => (VK_W, false),
        "KeyX" => (VK_X, false),
        "KeyY" => (VK_Y, false),
        "KeyZ" => (VK_Z, false),
        "Digit0" => (VK_0, false),
        "Digit1" => (VK_1, false),
        "Digit2" => (VK_2, false),
        "Digit3" => (VK_3, false),
        "Digit4" => (VK_4, false),
        "Digit5" => (VK_5, false),
        "Digit6" => (VK_6, false),
        "Digit7" => (VK_7, false),
        "Digit8" => (VK_8, false),
        "Digit9" => (VK_9, false),
        "Enter" => (VK_RETURN, false),
        "NumpadEnter" => (VK_RETURN, true),
        "Escape" => (VK_ESCAPE, false),
        "Backspace" => (VK_BACK, false),
        "Tab" => (VK_TAB, false),
        "Space" => (VK_SPACE, false),
        "Minus" => (VK_OEM_MINUS, false),
        "Equal" => (VK_OEM_PLUS, false),
        "BracketLeft" => (VK_OEM_4, false),
        "BracketRight" => (VK_OEM_6, false),
        "Backslash" => (VK_OEM_5, false),
        "Semicolon" => (VK_OEM_1, false),
        "Quote" => (VK_OEM_7, false),
        "Backquote" => (VK_OEM_3, false),
        "Comma" => (VK_OEM_COMMA, false),
        "Period" => (VK_OEM_PERIOD, false),
        "Slash" => (VK_OEM_2, false),
        "CapsLock" => (VK_CAPITAL, false),
        "F1" => (VK_F1, false),
        "F2" => (VK_F2, false),
        "F3" => (VK_F3, false),
        "F4" => (VK_F4, false),
        "F5" => (VK_F5, false),
        "F6" => (VK_F6, false),
        "F7" => (VK_F7, false),
        "F8" => (VK_F8, false),
        "F9" => (VK_F9, false),
        "F10" => (VK_F10, false),
        "F11" => (VK_F11, false),
        "F12" => (VK_F12, false),
        "PrintScreen" => (VK_SNAPSHOT, true),
        "ScrollLock" => (VK_SCROLL, false),
        "Pause" => (VK_PAUSE, false),
        "Insert" => (VK_INSERT, true),
        "Home" => (VK_HOME, true),
        "PageUp" => (VK_PRIOR, true),
        "Delete" => (VK_DELETE, true),
        "End" => (VK_END, true),
        "PageDown" => (VK_NEXT, true),
        "ArrowRight" => (VK_RIGHT, true),
        "ArrowLeft" => (VK_LEFT, true),
        "ArrowDown" => (VK_DOWN, true),
        "ArrowUp" => (VK_UP, true),
        "NumLock" => (VK_NUMLOCK, true),
        "NumpadDivide" => (VK_DIVIDE, true),
        "NumpadMultiply" => (VK_MULTIPLY, false),
        "NumpadSubtract" => (VK_SUBTRACT, false),
        "NumpadAdd" => (VK_ADD, false),
        "NumpadDecimal" => (VK_DECIMAL, false),
        "Numpad0" => (VK_NUMPAD0, false),
        "Numpad1" => (VK_NUMPAD1, false),
        "Numpad2" => (VK_NUMPAD2, false),
        "Numpad3" => (VK_NUMPAD3, false),
        "Numpad4" => (VK_NUMPAD4, false),
        "Numpad5" => (VK_NUMPAD5, false),
        "Numpad6" => (VK_NUMPAD6, false),
        "Numpad7" => (VK_NUMPAD7, false),
        "Numpad8" => (VK_NUMPAD8, false),
        "Numpad9" => (VK_NUMPAD9, false),
        "ControlLeft" => (VK_LCONTROL, false),
        "ControlRight" => (VK_RCONTROL, true),
        "ShiftLeft" => (VK_LSHIFT, false),
        "ShiftRight" => (VK_RSHIFT, false),
        "AltLeft" => (VK_LMENU, false),
        "AltRight" => (VK_RMENU, true),
        "MetaLeft" => (VK_LWIN, true),
        "MetaRight" => (VK_RWIN, true),
        _ => return None,
    };
    Some(pair)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pixel_to_virtual_abs_maps_edges_and_rounding() {
        assert_eq!(WindowsInjector::pixel_to_virtual_abs(0, 0, 0, 0, 1920, 1080), (0, 0));
        assert_eq!(
            WindowsInjector::pixel_to_virtual_abs(1919, 1079, 0, 0, 1920, 1080),
            (65535, 65535)
        );
        assert_eq!(
            WindowsInjector::pixel_to_virtual_abs(-1920, 0, -1920, 0, 3840, 1080),
            (0, 0)
        );
        assert_eq!(
            WindowsInjector::pixel_to_virtual_abs(1919, 0, -1920, 0, 3840, 1080),
            (65535, 0)
        );
    }
}
