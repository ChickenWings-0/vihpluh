use std::os::windows::io::IntoRawHandle;

use windows::Win32::Foundation::HANDLE;
use windows::Win32::System::Console::{
    ATTACH_PARENT_PROCESS, AttachConsole, GetStdHandle, STD_ERROR_HANDLE, STD_OUTPUT_HANDLE,
    SetStdHandle,
};

pub fn attach_parent_console() {
    // SAFETY: plain console API calls. AttachConsole fails harmlessly when there is no parent
    // console or one is already attached (debug builds).
    unsafe {
        let _ = AttachConsole(ATTACH_PARENT_PROCESS);
        // A GUI-subsystem process started from a terminal has null standard handles: point
        // those at the console. Handles that are already valid (output redirected to a pipe
        // or file) are left alone.
        for id in [STD_OUTPUT_HANDLE, STD_ERROR_HANDLE] {
            let usable = GetStdHandle(id).is_ok_and(|h| !h.is_invalid() && !h.0.is_null());
            if usable {
                continue;
            }
            if let Ok(console) = std::fs::OpenOptions::new().write(true).open("CONOUT$") {
                let _ = SetStdHandle(id, HANDLE(console.into_raw_handle()));
            }
        }
    }
}

#[cfg(debug_assertions)]
pub fn send_window_to_back(window: &tauri::WebviewWindow) -> bool {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        HWND_BOTTOM, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SetWindowPos,
    };

    let Ok(handle) = window.hwnd() else { return false };
    let handle = HWND(handle.0.cast());
    // SAFETY: `handle` is the live main window, owned by the calling (main) thread.
    unsafe {
        let _ = SetWindowPos(
            handle,
            Some(HWND_BOTTOM),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
        );
    }
    true
}

pub fn single_instance_window_exists(identifier: &str) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::FindWindowW;
    use windows::core::HSTRING;

    let class = HSTRING::from(format!("{identifier}-sic"));
    let title = HSTRING::from(format!("{identifier}-siw"));
    // SAFETY: FindWindowW only reads the two NUL-terminated strings.
    unsafe { FindWindowW(&class, &title) }.is_ok_and(|h| !h.0.is_null())
}

/// See `platform::refresh_path`.
pub fn refresh_path() {
    use windows::Win32::System::Registry::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    use windows::core::w;

    let current = std::env::var_os("PATH").unwrap_or_default();
    let mut folders: Vec<std::path::PathBuf> = std::env::split_paths(&current).collect();
    let known = folders.len();
    let machine = w!("SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment");
    for (root, key) in [(HKEY_LOCAL_MACHINE, machine), (HKEY_CURRENT_USER, w!("Environment"))] {
        let Some(path) = registry_text(root, key, w!("Path")) else { continue };
        for folder in std::env::split_paths(&path) {
            if !folder.as_os_str().is_empty() && !folders.contains(&folder) {
                folders.push(folder);
            }
        }
    }
    if folders.len() == known {
        return;
    }
    if let Ok(path) = std::env::join_paths(folders) {
        // SAFETY: on Windows changing the environment is safe while other threads run (the
        // system guards it); the restriction is about the C libraries of other systems.
        unsafe { std::env::set_var("PATH", path) };
    }
}

/// Sets an environment variable for the programs this one starts, unless it is set already.
pub fn set_env_default(name: &str, value: &std::ffi::OsStr) {
    if std::env::var_os(name).is_none() {
        // SAFETY: on Windows changing the environment is safe while other threads run.
        unsafe { std::env::set_var(name, value) };
    }
}

/// A text value from the registry, with `%NAMES%` in it filled in.
fn registry_text(
    root: windows::Win32::System::Registry::HKEY,
    key: windows::core::PCWSTR,
    name: windows::core::PCWSTR,
) -> Option<String> {
    use windows::Win32::System::Registry::{RRF_RT_REG_SZ, RegGetValueW};

    let mut bytes = 0u32;
    // SAFETY: `key` and `name` are NUL-terminated; without a buffer only the size is written.
    let asked =
        unsafe { RegGetValueW(root, key, name, RRF_RT_REG_SZ, None, None, Some(&raw mut bytes)) };
    asked.ok().ok()?;
    let mut text = vec![0u16; (bytes as usize).div_ceil(2)];
    // SAFETY: the buffer holds `bytes` bytes, as the call above asked for.
    let read = unsafe {
        RegGetValueW(
            root,
            key,
            name,
            RRF_RT_REG_SZ,
            None,
            Some(text.as_mut_ptr().cast()),
            Some(&raw mut bytes),
        )
    };
    read.ok().ok()?;
    let end = text.iter().position(|&c| c == 0).unwrap_or(text.len());
    Some(String::from_utf16_lossy(&text[..end]))
}

/// The server end of an inbound, byte-mode named pipe (waveform PCM, see `platform::pipe`).
pub struct NamedPipe {
    handle: HANDLE,
}

// SAFETY: a pipe handle may be used from any thread; it is moved to the reader thread.
unsafe impl Send for NamedPipe {}

impl NamedPipe {
    pub fn create_inbound(path: &str) -> std::io::Result<Self> {
        use windows::Win32::Storage::FileSystem::PIPE_ACCESS_INBOUND;
        use windows::Win32::System::Pipes::{CreateNamedPipeW, PIPE_TYPE_BYTE, PIPE_WAIT};
        use windows::core::HSTRING;
        // SAFETY: valid NUL-terminated name; one instance, 1 MiB inbound buffer, default
        // security. The returned handle is owned by `NamedPipe` and closed on drop.
        let handle = unsafe {
            CreateNamedPipeW(
                &HSTRING::from(path),
                PIPE_ACCESS_INBOUND,
                PIPE_TYPE_BYTE | PIPE_WAIT,
                1,
                0,
                1 << 20,
                0,
                None,
            )
        };
        if handle.is_invalid() {
            return Err(std::io::Error::last_os_error());
        }
        Ok(Self { handle })
    }

    /// Blocks until a writer connects, then hands the handle over as a `File` to read from.
    pub fn connect(self) -> std::io::Result<std::fs::File> {
        use std::os::windows::io::FromRawHandle;
        use windows::Win32::System::Pipes::ConnectNamedPipe;
        let handle = self.handle;
        std::mem::forget(self);
        // SAFETY: `handle` is a valid pipe server handle. ERROR_PIPE_CONNECTED (the writer
        // connected first) is success too, so the result is ignored and reading decides.
        let _ = unsafe { ConnectNamedPipe(handle, None) };
        // SAFETY: we own the handle (ownership moves to the File, which closes it).
        Ok(unsafe { std::fs::File::from_raw_handle(handle.0) })
    }
}

impl Drop for NamedPipe {
    fn drop(&mut self) {
        // SAFETY: we own the handle and close it once.
        let _ = unsafe { windows::Win32::Foundation::CloseHandle(self.handle) };
    }
}

/// Face names of every installed font family, unsorted and with duplicates (one entry per
/// script a family covers).
pub fn installed_font_faces() -> Vec<String> {
    use windows::Win32::Foundation::LPARAM;
    use windows::Win32::Graphics::Gdi::{
        DEFAULT_CHARSET, EnumFontFamiliesExW, GetDC, LOGFONTW, ReleaseDC, TEXTMETRICW,
    };

    unsafe extern "system" fn collect(
        font: *const LOGFONTW,
        _metrics: *const TEXTMETRICW,
        _kind: u32,
        names: LPARAM,
    ) -> i32 {
        // SAFETY: GDI passes a valid LOGFONTW for the duration of the call, and `names` is
        // the `Vec<String>` pointer handed to EnumFontFamiliesExW below, which outlives it.
        unsafe {
            let names = &mut *(names.0 as *mut Vec<String>);
            let face = &(*font).lfFaceName;
            let len = face.iter().position(|&c| c == 0).unwrap_or(face.len());
            names.push(String::from_utf16_lossy(&face[..len]));
        }
        1
    }

    let mut names: Vec<String> = Vec::new();
    let filter = LOGFONTW { lfCharSet: DEFAULT_CHARSET, ..LOGFONTW::default() };
    // SAFETY: the screen DC is released before returning; the callback only runs inside
    // EnumFontFamiliesExW, while `names` is alive and not otherwise borrowed.
    unsafe {
        let dc = GetDC(None);
        let param = LPARAM(&raw mut names as isize);
        EnumFontFamiliesExW(dc, &filter, Some(collect), param, 0);
        ReleaseDC(None, dc);
    }
    names
}
