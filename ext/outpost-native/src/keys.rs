//! What a shortcut can't say about the key that was pressed.

/// Whether the number pad's plus key is down and Shift is not.
#[cfg(windows)]
pub(crate) fn number_pad_plus() -> bool {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetAsyncKeyState(key: i32) -> i16;
    }
    const VK_SHIFT: i32 = 0x10;
    const VK_ADD: i32 = 0x6B;
    // SAFETY: it takes a key's code and only reads the keyboard's state.
    let down = |key| unsafe { GetAsyncKeyState(key) } < 0;
    down(VK_ADD) && !down(VK_SHIFT)
}

/// Linux and macOS don't mix the two plus keys up.
#[cfg(not(windows))]
pub(crate) fn number_pad_plus() -> bool {
    false
}
