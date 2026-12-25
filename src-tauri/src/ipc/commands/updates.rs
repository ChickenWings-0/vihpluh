use tauri::State;

use crate::AppState;
use crate::error::{AppError, AppResult};
use crate::updates::{DOWNLOAD_PAGE, UpdateStatus};

/// What the last check said; does not touch the network.
#[tauri::command]
pub fn updates_status(state: State<'_, AppState>) -> UpdateStatus {
    state.updates.status()
}

/// Asks GitHub now. The caller shows the answer, so the daily check does not repeat it.
#[tauri::command(async)]
pub fn updates_check(state: State<'_, AppState>) -> AppResult<UpdateStatus> {
    let status = state.updates.check()?;
    state.updates.mark_announced();
    Ok(status)
}

#[tauri::command(async)]
pub fn updates_open_page() -> AppResult<()> {
    crate::platform::open_in_browser(DOWNLOAD_PAGE)
        .map_err(|e| AppError::internal(format!("could not open the browser: {e}")))
}
