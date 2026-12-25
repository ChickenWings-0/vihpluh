//! OS integration that is not video: console attachment, process environment, power
//! inhibition, media keys, and instance detection. Feature code calls the functions here and
//! never branches on the OS itself.

pub mod media;
pub mod pipe;
pub mod power;
pub mod taskbar;

use crate::config::Config;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(windows)]
mod taskbar_win;
#[cfg(windows)]
pub(crate) mod windows;

/// Makes `--help` / `--version` output visible when a GUI-subsystem build is started from a
/// terminal. No-op elsewhere.
pub fn attach_parent_console() {
    #[cfg(windows)]
    windows::attach_parent_console();
}

/// The native handle the OS media controls attach to (the HWND on Windows; unused elsewhere).
pub fn native_window_handle(window: &tauri::WebviewWindow) -> Option<isize> {
    #[cfg(windows)]
    {
        window.hwnd().ok().map(|h| h.0 as isize)
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        None
    }
}

/// Opens the system file manager with `path` selected (Windows) or its folder open (Linux).
pub fn reveal_in_file_manager(path: &std::path::Path) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        // explorer.exe takes "/select," and the path as one argument.
        let mut arg = std::ffi::OsString::from("/select,");
        arg.push(path.as_os_str());
        std::process::Command::new("explorer.exe").arg(arg).spawn().map(|_| ())
    }
    #[cfg(not(windows))]
    {
        let dir = if path.is_dir() { path } else { path.parent().unwrap_or(path) };
        std::process::Command::new("xdg-open").arg(dir).spawn().map(|_| ())
    }
}

/// Opens a web page in the default browser. Takes only addresses written in the source, never
/// one that came from a file, a server, or the frontend.
pub fn open_in_browser(url: &'static str) -> std::io::Result<()> {
    #[cfg(windows)]
    let opener = "explorer.exe";
    #[cfg(not(windows))]
    let opener = "xdg-open";
    std::process::Command::new(opener).arg(url).spawn().map(|_| ())
}

/// A console program that is run for its result: on Windows without a console window that
/// flashes up.
pub fn hidden_command(program: &std::path::Path) -> std::process::Command {
    #[allow(unused_mut)]
    let mut command = std::process::Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

/// The release files of yt-dlp and Deno that vihpluh can download for this system. `None`
/// where they come from the package manager.
pub fn helper_archives() -> Option<HelperArchives> {
    cfg!(all(windows, target_arch = "x86_64")).then_some(HelperArchives {
        // The unpacked edition: the single-file one unpacks itself on every start, which
        // costs over a second for each link.
        ytdlp: "yt-dlp_win.zip",
        deno: "deno-x86_64-pc-windows-msvc.zip",
    })
}

#[derive(Debug, Clone, Copy)]
pub struct HelperArchives {
    pub ytdlp: &'static str,
    pub deno: &'static str,
}

/// Unpacks a zip file into the folder `into`, with the `tar` that is part of Windows 10 and
/// later. Only used where [`helper_archives`] has something to unpack.
pub fn unzip(archive: &std::path::Path, into: &std::path::Path) -> std::io::Result<()> {
    // By its full path: another `tar` on PATH (Git brings one) may not read zip files.
    let windows = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    let tar = std::path::Path::new(&windows).join("System32").join("tar.exe");
    let output = hidden_command(&tar).arg("-xf").arg(archive).arg("-C").arg(into).output()?;
    if output.status.success() {
        return Ok(());
    }
    let reason = String::from_utf8_lossy(&output.stderr).trim().to_string();
    Err(std::io::Error::other(format!("could not unpack {}: {reason}", archive.display())))
}

/// Keeps the Deno that vihpluh downloaded to itself: its cache goes to `cache` instead of a
/// folder in the user's profile, and it does not ask for newer versions of its own. What the
/// user has set for these stays.
pub fn contain_deno(cache: &std::path::Path) {
    #[cfg(windows)]
    {
        windows::set_env_default("DENO_DIR", cache.as_os_str());
        windows::set_env_default("DENO_NO_UPDATE_CHECK", "1".as_ref());
    }
    #[cfg(not(windows))]
    let _ = cache;
}

/// Finds programs installed since vihpluh started. A new folder on PATH only reaches
/// programs that start later, so on Windows the current list is read from the registry and
/// what is new in it is added to this process (and so to the programs it starts).
pub fn refresh_path() {
    #[cfg(windows)]
    windows::refresh_path();
}

/// Whether another vihpluh is already running and will accept forwarded arguments.
///
/// Mirrors the marker that `tauri-plugin-single-instance` creates on Windows (a hidden window
/// named `<identifier>-siw`), so the check can run before mpv starts. On Linux the plugin
/// uses D-Bus; there the check is not done early and the plugin alone handles the hand-off
/// (mpv starts briefly in the second process — acceptable until it matters).
pub fn other_instance_running(identifier: &str) -> bool {
    #[cfg(windows)]
    {
        windows::single_instance_window_exists(identifier)
    }
    #[cfg(not(windows))]
    {
        let _ = identifier;
        false
    }
}

/// Moves a window behind every other window without activating it. Used only by
/// development verification runs, on a window built with `focused(false)` (which the
/// toolkit then shows without activating), so they do not get in the way of whatever the
/// user is doing. Returns false where this is not supported.
#[cfg(debug_assertions)]
pub fn send_window_to_back(window: &tauri::WebviewWindow) -> bool {
    #[cfg(windows)]
    {
        windows::send_window_to_back(window)
    }
    #[cfg(not(windows))]
    {
        let _ = window;
        false
    }
}

/// Sets process environment that must be in place before the UI toolkit initialises
/// (ARCHITECTURE §5.3). Must be called before any other thread exists.
pub fn prepare_environment(config: &Config) {
    #[cfg(target_os = "linux")]
    linux::prepare_environment(config);
    #[cfg(not(target_os = "linux"))]
    let _ = config;
}

/// Installed font families for the subtitle font picker, sorted, each once.
pub fn installed_fonts() -> Vec<String> {
    #[cfg(windows)]
    let faces = windows::installed_font_faces();
    #[cfg(target_os = "linux")]
    let faces = linux::installed_font_faces();
    #[cfg(not(any(windows, target_os = "linux")))]
    let faces: Vec<String> = Vec::new();
    tidy_font_list(faces)
}

/// Drops vertical-writing aliases (`@Name` on Windows) and blanks, removes duplicates, and
/// sorts without regard to case.
fn tidy_font_list(faces: Vec<String>) -> Vec<String> {
    let mut names: Vec<String> = faces
        .into_iter()
        .map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty() && !name.starts_with('@'))
        .collect();
    names.sort_by_key(|name| name.to_lowercase());
    names.dedup();
    names
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn font_lists_are_sorted_and_unique() {
        let faces = ["Segoe UI", "@MS Gothic", "arial", "Segoe UI", " ", "MS Gothic", "Arial"];
        assert_eq!(
            tidy_font_list(faces.iter().map(|s| (*s).to_string()).collect()),
            vec!["arial", "Arial", "MS Gothic", "Segoe UI"]
        );
    }

    #[cfg(windows)]
    #[test]
    fn this_machine_has_fonts() {
        let fonts = installed_fonts();
        assert!(!fonts.is_empty());
        assert!(fonts.iter().all(|f| !f.starts_with('@')));
    }
}
