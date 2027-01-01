// focus/selection.rs — read the text selected in the app being dictated into,
// so the next dictation can be applied to it as an instruction.
//
// Ctrl+Insert is "copy" in Windows edit controls, browsers, VS Code, Zed and
// terminals, and unlike Ctrl+C it never interrupts a running command. Editors
// that copy the whole line when nothing is selected are recognised and
// treated as no selection. A copy counts only when the clipboard is then owned
// by the app being dictated into.

use std::time::{Duration, Instant};

use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS,
    KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, VIRTUAL_KEY, VK_CONTROL, VK_INSERT, VK_LWIN, VK_MENU,
    VK_RWIN, VK_SHIFT,
};

use super::app_icon::get_app_name;
use super::windows::{
    clear_clipboard, get_clipboard_text, get_foreground_hwnd, set_clipboard_text,
};

/// How long to wait for the user to let go of the shortcut. A held Shift or
/// Alt would turn the copy keystroke into something else.
const KEY_UP_TIMEOUT: Duration = Duration::from_millis(1_500);
/// How long an app gets to answer the copy. With nothing selected the
/// clipboard never changes, so every such dictation waits this long. It runs
/// alongside transcription, which takes longer.
const COPY_TIMEOUT: Duration = Duration::from_millis(250);

/// The selected text in `target_hwnd`, or `None` when nothing is selected or
/// it can't be read. `prev_clipboard` is put back if the copy replaced it.
///
/// With `editor_only`, the app also has a terminal, so the copy counts only
/// when its text editor marked it: a terminal selection is never edited.
pub async fn read(
    target_hwnd: Option<isize>,
    prev_clipboard: Option<&str>,
    editor_only: bool,
) -> Option<String> {
    let started = Instant::now();
    while modifier_held() {
        if started.elapsed() > KEY_UP_TIMEOUT {
            tracing::info!("selection: shortcut still held, not reading");
            return None;
        }
        tokio::time::sleep(Duration::from_millis(15)).await;
    }
    // Copying from a different window than the one dictated into would edit
    // the wrong text.
    if target_hwnd.is_none() || get_foreground_hwnd() != target_hwnd {
        return None;
    }

    let before = clipboard_win::raw::seq_num();
    send_copy();
    let sent = Instant::now();
    while clipboard_win::raw::seq_num() == before {
        if sent.elapsed() > COPY_TIMEOUT {
            return None;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    // Let the app finish writing every clipboard format.
    tokio::time::sleep(Duration::from_millis(20)).await;

    // Something else wrote to the clipboard meanwhile: leave it alone, and
    // never send it anywhere.
    if !copied_by(target_hwnd) {
        tracing::info!("selection: the clipboard was changed by another app");
        return None;
    }
    let marker = editor_says_whole_line();
    let selected = get_clipboard_text().filter(|text| {
        !text.trim().is_empty() && !is_line_copy(text, marker) && (!editor_only || marker.is_some())
    });
    let restored = match prev_clipboard {
        Some(prev) => set_clipboard_text(prev),
        // It held nothing we could read, so don't leave the selection there.
        None => clear_clipboard(),
    };
    if let Err(e) = restored {
        tracing::warn!("selection: clipboard restore failed: {e}");
    }
    selected
}

/// Whether the app that owns the clipboard is the one dictated into. An app
/// that writes without an owning window can't be told apart and is accepted,
/// as are Store apps hosted in the Windows frame process.
fn copied_by(target_hwnd: Option<isize>) -> bool {
    let Some(owner) = clipboard_win::raw::get_owner() else {
        return true;
    };
    let target = target_hwnd.and_then(get_app_name);
    let owner = get_app_name(owner.as_ptr() as isize);
    match (owner, target) {
        (Some(owner), Some(target)) => {
            owner == target || target.eq_ignore_ascii_case("ApplicationFrameHost")
        }
        _ => false,
    }
}

/// Whether a copy was the editor grabbing the current line, with nothing
/// selected. `marker` is the editor's own answer when it gives one; without
/// it, one line ending in a newline is taken to be a line copy.
fn is_line_copy(text: &str, marker: Option<bool>) -> bool {
    marker.unwrap_or_else(|| {
        text.strip_suffix('\n')
            .is_some_and(|body| !body.contains('\n'))
    })
}

/// What Zed, VS Code (and its forks) and Visual Studio record on the
/// clipboard about an empty-selection copy.
fn editor_says_whole_line() -> Option<bool> {
    if let Some(bytes) = raw_format("GPUI internal metadata") {
        return Some(
            contains_utf16(&bytes, "\"is_entire_line\":true")
                && !contains_utf16(&bytes, "\"is_entire_line\":false"),
        );
    }
    if let Some(bytes) = raw_format("Chromium Web Custom MIME Data Format") {
        if contains_utf16(&bytes, "\"isFromEmptySelection\":") {
            return Some(contains_utf16(&bytes, "\"isFromEmptySelection\":true"));
        }
    }
    raw_format("VisualStudioEditorOperationsLineCutCopyClipboardTag").map(|_| true)
}

fn raw_format(name: &str) -> Option<Vec<u8>> {
    let format = clipboard_win::register_format(name)?;
    if !clipboard_win::raw::is_format_avail(format.get()) {
        return None;
    }
    clipboard_win::get_clipboard(clipboard_win::formats::RawData(format.get())).ok()
}

fn contains_utf16(bytes: &[u8], needle: &str) -> bool {
    let needle: Vec<u8> = needle.encode_utf16().flat_map(u16::to_le_bytes).collect();
    bytes.windows(needle.len()).any(|window| window == needle)
}

fn modifier_held() -> bool {
    [VK_CONTROL, VK_SHIFT, VK_MENU, VK_LWIN, VK_RWIN]
        .iter()
        // SAFETY: GetAsyncKeyState has no preconditions. A negative value
        // means the key is down.
        .any(|key| unsafe { GetAsyncKeyState(i32::from(key.0)) } < 0)
}

fn send_copy() {
    let key = |vk: VIRTUAL_KEY, flags: KEYBD_EVENT_FLAGS| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                dwFlags: flags,
                ..Default::default()
            },
        },
    };
    // Insert needs the extended flag, or Windows reads it as numpad 0.
    let inputs = [
        key(VK_CONTROL, KEYBD_EVENT_FLAGS(0)),
        key(VK_INSERT, KEYEVENTF_EXTENDEDKEY),
        key(VK_INSERT, KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP),
        key(VK_CONTROL, KEYEVENTF_KEYUP),
    ];
    // SAFETY: `inputs` is a valid slice of fully initialised INPUT values.
    unsafe {
        SendInput(&inputs, std::mem::size_of::<INPUT>() as i32);
    }
}

#[cfg(test)]
mod tests {
    use super::{contains_utf16, is_line_copy};

    #[test]
    fn one_line_with_a_newline_is_a_line_copy_unless_the_editor_says_otherwise() {
        assert!(is_line_copy("let x = 1;\r\n", None));
        assert!(!is_line_copy("let x = 1;\n", Some(false)));
        assert!(!is_line_copy("a few selected words", None));
        assert!(!is_line_copy("first line\nsecond line\n", None));
        assert!(is_line_copy("anything", Some(true)));
    }

    #[test]
    fn finds_editor_metadata_written_as_utf16() {
        let bytes: Vec<u8> = "[{\"len\":3,\"is_entire_line\":true}]"
            .encode_utf16()
            .flat_map(u16::to_le_bytes)
            .collect();
        assert!(contains_utf16(&bytes, "\"is_entire_line\":true"));
        assert!(!contains_utf16(&bytes, "\"is_entire_line\":false"));
    }
}
