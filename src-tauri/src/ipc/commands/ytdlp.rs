//! yt-dlp, the helper for web page links (ARCHITECTURE §8.3).

use tauri::{AppHandle, Emitter, State};

use crate::AppState;
use crate::error::AppResult;
use crate::ipc::events;
use crate::ytdlp::{YtdlpProgress, YtdlpStatus};

/// Which yt-dlp is in use. Does not touch the network.
#[tauri::command(async)]
pub fn ytdlp_status(state: State<'_, AppState>) -> YtdlpStatus {
    state.ytdlp.status()
}

/// Downloads yt-dlp, or what is newer than vihpluh's copy of it, then opens the link that
/// failed without it. Null when the download was cancelled.
#[tauri::command(async)]
pub fn ytdlp_install(app: AppHandle, state: State<'_, AppState>) -> AppResult<Option<YtdlpStatus>> {
    let mut progress = |progress: YtdlpProgress| {
        let _ = app.emit(events::YTDLP_PROGRESS, progress);
    };
    let status = state.ytdlp.install(&mut progress)?;
    if status.is_some() {
        state.player.retry_link();
    }
    Ok(status)
}

#[tauri::command]
pub fn ytdlp_cancel(state: State<'_, AppState>) {
    state.ytdlp.cancel();
}

/// Deletes vihpluh's own copy.
#[tauri::command(async)]
pub fn ytdlp_remove(state: State<'_, AppState>) -> AppResult<YtdlpStatus> {
    state.ytdlp.remove()?;
    Ok(state.ytdlp.status())
}
