//! vihpluh — application wiring (ARCHITECTURE §4.3–§4.4).

#![cfg_attr(test, allow(clippy::unwrap_used, clippy::expect_used))]

pub mod bookmarks;
pub mod cli;
pub mod config;
pub mod error;
pub mod ipc;
pub mod library;
pub mod logging;
pub mod media;
pub mod paths;
pub mod platform;
pub mod player;
pub mod presets;
pub mod queue;
pub mod subtitles;
pub mod updates;
pub mod video;
pub mod window;
pub mod ytdlp;

use std::process::ExitCode;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use clap::Parser;
use tauri::{AppHandle, Emitter, Manager, RunEvent, WebviewWindowBuilder};

use cli::Cli;
use config::keybinds::KeybindStore;
use config::schema::{OpenBehavior, WindowDecorations};
use config::store::{ConfigChange, ConfigStore};
use ipc::dto::{
    ConfigChanged, MediaKind, OpenEvent, OpenMode, OsdAction, OsdEvent, OsdKind, Status,
};
use ipc::events;
use paths::Paths;
use player::Player;
use updates::News;
use video::Capabilities;
use window::WindowManager;

/// Shared application state, managed by Tauri.
pub struct AppState {
    pub paths: Paths,
    pub config: Arc<ConfigStore>,
    pub keybinds: Arc<KeybindStore>,
    pub player: Arc<Player>,
    /// `None` when the database could not be opened (history and resume are then off).
    pub db: Option<Arc<library::db::Db>>,
    pub capabilities: Capabilities,
    pub eq_presets: Arc<config::eq_presets::EqPresetStore>,
    pub thumbs: media::thumbs::ThumbService,
    pub waveform: media::waveform::WaveformService,
    pub cues: Arc<subtitles::CueIndex>,
    pub presets: Arc<presets::PresetStore>,
    /// `None` without a database.
    pub library: Option<Arc<library::Library>>,
    pub playlists: library::playlists::PlaylistStore,
    pub updates: Arc<updates::UpdateChecker>,
    pub ytdlp: Arc<ytdlp::YtDlp>,
    /// Where the window's size and place are kept between runs; `None` with `--no-session`.
    window_store: Option<std::path::PathBuf>,
    revealed: AtomicBool,
}

/// If mpv hangs during shutdown (e.g. on a dead network stream) the process exits anyway.
const SHUTDOWN_WATCHDOG: Duration = Duration::from_secs(2);
/// If the frontend never reports its first paint, the window is shown regardless.
const REVEAL_FALLBACK: Duration = Duration::from_secs(3);

pub fn run() -> ExitCode {
    let wants_console = std::env::args()
        .skip(1)
        .any(|arg| matches!(arg.as_str(), "-h" | "--help" | "-V" | "--version"));
    if wants_console {
        platform::attach_parent_console();
    }

    let mut cli = Cli::parse();
    if cli.version {
        print_version();
        return ExitCode::SUCCESS;
    }
    if let Ok(cwd) = std::env::current_dir() {
        cli.sources = cli::normalize_sources(&cli.sources, &cwd);
    }

    let paths = match Paths::resolve(cli.home.as_deref()) {
        Ok(paths) => paths,
        Err(err) => {
            eprintln!("vihpluh: {err}");
            return ExitCode::FAILURE;
        }
    };
    if let Err(err) = paths.ensure() {
        eprintln!("vihpluh: {err}");
        return ExitCode::FAILURE;
    }

    let (store, warnings) = ConfigStore::open(paths.config_file());
    let config = store.get();
    let level = cli
        .log_level
        .as_deref()
        .and_then(logging::parse_level)
        .or_else(|| logging::parse_level(config.general.log_level.as_str()))
        .unwrap_or(tracing::Level::WARN);
    logging::init(&paths.log_file(), level);
    tracing::info!(
        version = env!("CARGO_PKG_VERSION"),
        config = %paths.config.display(),
        data = %paths.data.display(),
        source = ?paths.source,
        "starting"
    );
    for warning in &warnings {
        tracing::warn!("{warning}");
    }

    let context = tauri::generate_context!();

    // A second launch only hands its arguments to the running instance. Detect that before
    // starting mpv, so the hand-off never opens (and briefly plays) the file here.
    if config.general.single_instance
        && platform::other_instance_running(&context.config().identifier)
    {
        tracing::info!("another instance is running: forwarding the arguments to it");
        return match forward_to_running_instance(context) {
            Ok(()) => ExitCode::SUCCESS,
            Err(err) => {
                eprintln!("vihpluh: {err}");
                ExitCode::FAILURE
            }
        };
    }

    // Must precede toolkit initialisation and any thread creation.
    platform::prepare_environment(&config);

    match launch(cli, paths, store, context) {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            tracing::error!("fatal: {err}");
            eprintln!("vihpluh: {err}");
            ExitCode::FAILURE
        }
    }
}

/// Builds a bare app whose only job is the single-instance plugin: it sends our argv to the
/// running instance and exits the process during plugin setup.
fn forward_to_running_instance(
    context: tauri::Context<tauri::Wry>,
) -> Result<(), Box<dyn std::error::Error>> {
    let _app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|_, _, _| {}))
        .build(context)?;
    // Reaching this line means the other instance exited between the check and the hand-off.
    Err("the running instance closed during start-up; start vihpluh again".into())
}

fn launch(
    cli: Cli,
    paths: Paths,
    store: Arc<ConfigStore>,
    context: tauri::Context<tauri::Wry>,
) -> Result<(), Box<dyn std::error::Error>> {
    let config = store.get();
    // mpv starts first: its video output and the first file come up while Tauri and the
    // webview (the slow part of startup) are still initialising.
    let surface = video::create(&config)?;
    let capabilities = surface.capabilities();
    let db = match library::db::Db::open(&paths.data.join("vihpluh.db")) {
        Ok(db) => Some(Arc::new(db)),
        Err(err) => {
            tracing::error!("the library database could not be opened ({err}); history is off");
            None
        }
    };
    let session_path = (!cli.no_session).then(|| paths.data.join("session.json"));
    let eq_presets =
        Arc::new(config::eq_presets::EqPresetStore::new(paths.config.join("eq-presets.toml")));
    let cues = subtitles::CueIndex::new(paths.cache.clone());
    let preset_store = presets::PresetStore::open(paths.config.join("presets"));
    let ytdlp = ytdlp::YtDlp::open(&paths.data, &paths.cache, store.clone());
    let player = Player::start(
        config.clone(),
        surface,
        &paths.default_screenshot_dir(),
        &cli.mpv_opts,
        player::Stores {
            db: db.clone(),
            session_path: session_path.clone(),
            eq_presets: eq_presets.clone(),
            shader_dir: paths.cache.join("shaders"),
            cues: cues.clone(),
            presets: preset_store.clone(),
            ytdlp: ytdlp.clone(),
        },
    )?;
    let sources = media::files::expand_sources(&cli.sources);
    if !sources.is_empty() {
        player.open_cli(sources, cli.start, cli.paused, OpenMode::Replace, cli.preset.clone());
    } else if config.general.restore_session {
        // Nothing on the command line: bring back last time's queue, paused (§9.4).
        if let Some(saved) = session_path.as_deref().and_then(queue::session::load) {
            player.restore_session(saved);
        }
    }

    let keybinds = KeybindStore::open(paths.config.join("keybinds.toml"));
    let library =
        db.as_ref().and_then(|db| match library::Library::new(db.clone(), store.clone()) {
            Ok(library) => Some(library),
            Err(err) => {
                tracing::error!("the library scanner could not start: {err}");
                None
            }
        });
    let playlists = library::playlists::PlaylistStore::new(paths.config.join("playlists"));
    let thumbs = media::thumbs::ThumbService::start(paths.cache.clone())?;
    let waveform = media::waveform::WaveformService::new(paths.cache.clone(), player.clone());
    start_cache_janitor(paths.cache.clone(), store.clone());
    let updates =
        updates::UpdateChecker::open(&paths.data, &paths.cache, store.clone(), ytdlp.clone());
    let window_store = (!cli.no_session).then(|| paths.data.join("window.json"));
    let state = AppState {
        paths,
        config: store,
        keybinds,
        player,
        db,
        capabilities,
        eq_presets,
        thumbs,
        waveform,
        cues,
        presets: preset_store,
        library,
        playlists,
        updates,
        ytdlp,
        window_store,
        revealed: AtomicBool::new(false),
    };
    let mut builder = tauri::Builder::default();
    if config.general.single_instance {
        builder = builder.plugin(tauri_plugin_single_instance::init(on_second_instance));
    }
    let app = builder
        .plugin(tauri_plugin_dialog::init())
        .manage(state)
        .manage(WindowManager::default())
        .register_asynchronous_uri_scheme_protocol(ipc::protocol::SCHEME, ipc::protocol::handle)
        .setup(|app| {
            setup(app)?;
            Ok(())
        })
        .invoke_handler(invoke_handler())
        .build(context)?;

    app.run(|app, event| {
        if let RunEvent::Exit = event {
            shutdown(app);
        }
    });
    Ok(())
}

macro_rules! commands {
    ($($extra:path),* $(,)?) => {
        tauri::generate_handler![
            ipc::commands::app::app_info,
            ipc::commands::app::app_ready,
            ipc::commands::app::app_quit,
            ipc::commands::player::player_snapshot,
            ipc::commands::player::player_open,
            ipc::commands::player::player_set_paused,
            ipc::commands::player::player_toggle_pause,
            ipc::commands::player::player_seek,
            ipc::commands::player::player_frame_step,
            ipc::commands::player::player_set_speed,
            ipc::commands::player::player_set_volume,
            ipc::commands::player::player_set_muted,
            ipc::commands::player::player_set_direction,
            ipc::commands::player::player_set_loop_file,
            ipc::commands::player::player_set_ab_loop,
            ipc::commands::player::player_stop,
            ipc::commands::player::player_screenshot,
            ipc::commands::player::player_mpv_command,
            ipc::commands::app::app_pick_media,
            ipc::commands::app::app_reveal,
            ipc::commands::video::video_set_margins,
            ipc::commands::tracks::tracks_select,
            ipc::commands::audio::audio_set_delay,
            ipc::commands::audio::audio_set_device,
            ipc::commands::audio::audio_set_eq,
            ipc::commands::audio::audio_set_normalize,
            ipc::commands::audio::eq_presets_list,
            ipc::commands::audio::eq_preset_save,
            ipc::commands::audio::eq_preset_delete,
            ipc::commands::video::video_set_adjust,
            ipc::commands::video::video_reset,
            ipc::commands::video::video_output_transfer,
            ipc::commands::media::waveform_request,
            ipc::commands::media::waveform_get,
            ipc::commands::media::cache_info,
            ipc::commands::media::cache_clear,
            ipc::commands::video::shaders_list,
            ipc::commands::player::player_set_sleep_timer,
            ipc::commands::player::inspector_subscribe,
            ipc::commands::sub::sub_set_delay,
            ipc::commands::sub::sub_set_visible,
            ipc::commands::sub::sub_set_style,
            ipc::commands::sub::sub_step,
            ipc::commands::sub::sub_get_cues,
            ipc::commands::sub::sub_automatch,
            ipc::commands::sub::fonts_list,
            ipc::commands::bookmark::bookmark_list,
            ipc::commands::bookmark::bookmark_add,
            ipc::commands::bookmark::bookmark_update,
            ipc::commands::bookmark::bookmark_remove,
            ipc::commands::preset::preset_list,
            ipc::commands::preset::preset_get,
            ipc::commands::preset::preset_save,
            ipc::commands::preset::preset_delete,
            ipc::commands::preset::preset_capture_current,
            ipc::commands::preset::preset_update_current,
            ipc::commands::preset::preset_apply,
            ipc::commands::preset::preset_detach,
            ipc::commands::preset::preset_matches_for,
            ipc::commands::preset::preset_reveal,
            ipc::commands::tracks::tracks_add_external,
            ipc::commands::tracks::tracks_remove_external,
            ipc::commands::config::config_get,
            ipc::commands::config::config_set,
            ipc::commands::config::config_reset,
            ipc::commands::config::config_defaults,
            ipc::commands::keybinds::keybinds_get,
            ipc::commands::keybinds::keybinds_set,
            ipc::commands::keybinds::keybinds_reset,
            ipc::commands::keybinds::keybinds_set_base,
            ipc::commands::keybinds::keybinds_remove_custom,
            ipc::commands::window::window_get_state,
            ipc::commands::window::window_set_mode,
            ipc::commands::window::window_pip_resize,
            ipc::commands::window::window_pip_refit,
            ipc::commands::window::window_set_always_on_top,
            ipc::commands::window::window_set_chrome_hidden,
            ipc::commands::window::window_minimize,
            ipc::commands::window::window_toggle_maximize,
            ipc::commands::window::window_close,
            ipc::commands::queue::queue_snapshot,
            ipc::commands::queue::queue_add,
            ipc::commands::queue::queue_remove,
            ipc::commands::queue::queue_move,
            ipc::commands::queue::queue_clear,
            ipc::commands::queue::queue_play,
            ipc::commands::queue::queue_next,
            ipc::commands::queue::queue_prev,
            ipc::commands::queue::queue_set_repeat,
            ipc::commands::queue::queue_set_shuffle,
            ipc::commands::queue::queue_set_stop_after_current,
            ipc::commands::library::library_recent,
            ipc::commands::library::library_clear_history,
            ipc::commands::library::library_folders,
            ipc::commands::library::library_add_folder,
            ipc::commands::library::library_remove_folder,
            ipc::commands::library::library_rescan,
            ipc::commands::library::library_query,
            ipc::commands::library::library_browse,
            ipc::commands::playlist::playlist_list,
            ipc::commands::playlist::playlist_get,
            ipc::commands::playlist::playlist_save,
            ipc::commands::playlist::playlist_delete,
            ipc::commands::playlist::playlist_add_items,
            ipc::commands::playlist::playlist_import_m3u,
            ipc::commands::playlist::playlist_export_m3u,
            ipc::commands::playlist::queue_save_as_playlist,
            ipc::commands::streams::streams_sources,
            ipc::commands::streams::streams_add_source,
            ipc::commands::streams::streams_refresh,
            ipc::commands::streams::streams_remove_source,
            ipc::commands::streams::streams_groups,
            ipc::commands::streams::streams_list,
            ipc::commands::session::session_ui_get,
            ipc::commands::session::session_ui_set,
            ipc::commands::updates::updates_status,
            ipc::commands::updates::updates_check,
            ipc::commands::updates::updates_open_page,
            ipc::commands::ytdlp::ytdlp_status,
            ipc::commands::ytdlp::ytdlp_install,
            ipc::commands::ytdlp::ytdlp_cancel,
            ipc::commands::ytdlp::ytdlp_remove,
            $($extra),*
        ]
    };
}

#[cfg(debug_assertions)]
fn invoke_handler() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    commands![ipc::commands::debug::debug_mpv_get]
}

#[cfg(not(debug_assertions))]
fn invoke_handler() -> impl Fn(tauri::ipc::Invoke) -> bool + Send + Sync + 'static {
    commands![]
}

/// Keeps the thumbnail/waveform cache under `performance.cache_limit_mb`: at startup (after a
/// short delay, off the startup path) and hourly (§9.7).
fn start_cache_janitor(cache: std::path::PathBuf, config: Arc<ConfigStore>) {
    let spawned = std::thread::Builder::new().name("cache-janitor".into()).spawn(move || {
        std::thread::sleep(Duration::from_secs(20));
        loop {
            let limit = u64::from(config.get().performance.cache_limit_mb) * 1024 * 1024;
            media::cache::enforce(&cache, limit);
            std::thread::sleep(Duration::from_secs(3600));
        }
    });
    if let Err(err) = spawned {
        tracing::warn!("cache: could not start the janitor: {err}");
    }
}

fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let state = app.state::<AppState>();
    let window_config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == "main")
        .cloned()
        .ok_or("the main window is missing from tauri.conf.json")?;
    // Webview storage lives under our data root so `--home` / portable mode keep everything
    // in one place.
    let native_frame = state.config.get().interface.window_decorations == WindowDecorations::Native;
    let builder = WebviewWindowBuilder::from_config(app.handle(), &window_config)?
        .data_directory(state.paths.data.join("webview"))
        .decorations(native_frame);
    // Development verification runs must not take the keyboard: without this the webview
    // asks for focus as soon as it exists, before the window is even shown.
    #[cfg(debug_assertions)]
    let builder = builder.focused(std::env::var_os("VIHPLUH_QUIET_TEST").is_none());
    let window = builder.build()?;
    // Last time's size and place, before the window is shown (ARCHITECTURE §9.4).
    if let Some(path) = state.window_store.clone() {
        app.state::<WindowManager>().restore(&window, path, state.capabilities.window_positioning);
    }
    state.player.attach(app.handle().clone(), &window, platform::native_window_handle(&window))?;
    state.waveform.attach(app.handle().clone());
    let handle = app.handle().clone();
    state.cues.on_change(move |event| {
        let _ = handle.emit(events::MEDIA_CUES, event);
    });
    // `general.pause_on_minimize`: video (not music) pauses while the window is minimized
    // and carries on when it comes back — only if it was this that paused it.
    let (player, config) = (state.player.clone(), state.config.clone());
    let paused_here = AtomicBool::new(false);
    WindowManager::track(&window, move |minimized| {
        if minimized {
            let now = player.snapshot();
            let kind = now.media.as_ref().map(|media| media.kind);
            if pauses_on_minimize(config.get().general.pause_on_minimize, now.status, kind) {
                player.set_paused(true);
                paused_here.store(true, Ordering::SeqCst);
            }
        } else if paused_here.swap(false, Ordering::SeqCst) {
            player.set_paused(false);
        }
    });

    // Taskbar preview buttons (Windows): the same three requests the media keys make.
    let player = state.player.clone();
    platform::taskbar::install(&window, move |command| player.media_command(command));

    // Settings changes — from the UI or from an editor saving config.toml — apply live.
    let (player, handle) = (state.player.clone(), app.handle().clone());
    state.config.on_change(move |change: &ConfigChange| {
        player.config_changed(change.config.clone());
        for (path, value) in &change.changed {
            let payload = ConfigChanged { path: path.clone(), value: value.clone() };
            let _ = handle.emit(events::CONFIG_CHANGED, &payload);
        }
        for warning in &change.new_warnings {
            let osd = OsdEvent::new(OsdKind::Warn, format!("Settings: {warning}"));
            let _ = handle.emit(events::OSD_SHOW, &osd);
        }
    });
    if let Err(err) = state.config.watch() {
        tracing::warn!("config.toml will not be reloaded automatically: {err}");
    }

    // The library: scan progress goes to the drawer; folders are watched from here on and,
    // with `library.scan_on_startup`, scanned once now (on the scan thread).
    if let Some(library) = &state.library {
        let handle = app.handle().clone();
        library.on_scan(move |progress| {
            let _ = handle.emit(events::LIBRARY_SCAN, progress);
        });
        library.start();
    }

    // Presets: a change (a save, or an edit in another program) re-applies to what is
    // playing; a file that does not load is named in one toast and skipped.
    let (player, handle) = (state.player.clone(), app.handle().clone());
    state.presets.on_change(move || {
        player.presets_changed();
        let _ = handle.emit(events::PRESETS_CHANGED, &());
    });
    let handle = app.handle().clone();
    state.presets.on_problem(move |problem| {
        let osd = OsdEvent::new(OsdKind::Warn, format!("Preset skipped — {problem}"));
        let _ = handle.emit(events::OSD_SHOW, &osd);
    });
    if let Err(err) = state.presets.watch() {
        tracing::warn!("the presets folder will not be reloaded automatically: {err}");
    }

    // keybinds.toml is watched the same way; menus and tooltips follow without a restart.
    let handle = app.handle().clone();
    state.keybinds.on_change(move |keymap| {
        let _ = handle.emit(events::KEYBINDS_CHANGED, keymap);
        for warning in &keymap.warnings {
            let osd = OsdEvent::new(OsdKind::Warn, format!("Shortcuts: {warning}"));
            let _ = handle.emit(events::OSD_SHOW, &osd);
        }
    });
    if let Err(err) = state.keybinds.watch() {
        tracing::warn!("keybinds.toml will not be reloaded automatically: {err}");
    }

    // The daily update check (`general.check_updates`). Its notice keeps out of the way: it
    // waits until the window is in front and nothing is playing.
    let (player, handle) = (state.player.clone(), app.handle().clone());
    let quiet = move || {
        let focused = handle.try_state::<WindowManager>().is_some_and(|w| w.state().focused);
        focused && suits_a_notice(player.status())
    };
    let handle = app.handle().clone();
    state.updates.start(quiet, move |news| {
        let (text, label, action) = match news {
            News::Vihpluh(version) => (
                format!("vihpluh {version} is available"),
                "Download page",
                "app.open_download_page",
            ),
            News::Ytdlp(version) => {
                (format!("yt-dlp {version} is available"), "Update", "app.get_ytdlp")
            }
        };
        let mut osd = OsdEvent::new(OsdKind::Info, text);
        osd.action = Some(OsdAction { label: label.into(), action_id: action.into(), args: None });
        let _ = handle.emit(events::OSD_SHOW, &osd);
    });

    let handle = app.handle().clone();
    std::thread::spawn(move || {
        std::thread::sleep(REVEAL_FALLBACK);
        reveal_main_window(&handle);
    });
    Ok(())
}

/// Whether minimizing the window should pause what is playing: only video that is actually
/// playing, and only with the setting on.
fn pauses_on_minimize(enabled: bool, status: Status, kind: Option<MediaKind>) -> bool {
    enabled && status == Status::Playing && kind == Some(MediaKind::Video)
}

/// Whether a notice that can wait may be shown: nothing is playing or about to.
fn suits_a_notice(status: Status) -> bool {
    matches!(status, Status::Idle | Status::Paused | Status::Ended | Status::Error)
}

/// A second `vihpluh` launch forwarded its command line (ARCHITECTURE §4.6).
fn on_second_instance(app: &AppHandle, argv: Vec<String>, cwd: String) {
    let Some(state) = app.try_state::<AppState>() else { return };
    let cli = match Cli::try_parse_from(&argv) {
        Ok(cli) => cli,
        Err(err) => {
            tracing::warn!("ignoring a forwarded command line that does not parse: {err}");
            return;
        }
    };
    let sources = media::files::expand_sources(&cli::normalize_sources(
        &cli.sources,
        std::path::Path::new(&cwd),
    ));
    tracing::info!(count = sources.len(), "second instance forwarded its command line");
    if sources.is_empty() {
        bring_to_front(app);
        return;
    }
    let mode = if cli.enqueue {
        OpenMode::Enqueue
    } else if cli.play_next {
        OpenMode::PlayNext
    } else {
        match state.config.get().general.open_behavior {
            OpenBehavior::Replace => OpenMode::Replace,
            OpenBehavior::Enqueue => OpenMode::Enqueue,
            OpenBehavior::PlayNext => OpenMode::PlayNext,
        }
    };
    state.player.open_cli(sources.clone(), cli.start, cli.paused, mode, cli.preset.clone());
    let _ = app.emit(events::APP_OPEN, &OpenEvent { sources, mode });
    if mode == OpenMode::Replace {
        bring_to_front(app);
    }
}

fn bring_to_front(app: &AppHandle) {
    #[cfg(debug_assertions)]
    if std::env::var_os("VIHPLUH_QUIET_TEST").is_some() {
        return;
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// Shows the main window once. Called when the frontend reports its first paint, or by the
/// fallback timer.
pub fn reveal_main_window(app: &AppHandle) {
    let Some(state) = app.try_state::<AppState>() else { return };
    if state.revealed.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Some(window) = app.get_webview_window("main") {
        tracing::debug!("revealing the main window");
        // Development verification runs must not take focus from the person at the keyboard:
        // the window was built unfocused, so showing it does not activate it, and it goes
        // behind everything else.
        #[cfg(debug_assertions)]
        if std::env::var_os("VIHPLUH_QUIET_TEST").is_some() {
            if let Err(err) = window.show() {
                tracing::warn!("could not show the main window: {err}");
            }
            platform::send_window_to_back(&window);
            return;
        }
        if let Err(err) = window.show().and_then(|()| window.set_focus()) {
            tracing::warn!("could not show the main window: {err}");
        }
    }
}

fn shutdown(app: &AppHandle) {
    std::thread::spawn(|| {
        std::thread::sleep(SHUTDOWN_WATCHDOG);
        tracing::warn!("shutdown watchdog fired: forcing exit");
        std::process::exit(0);
    });
    // Quitting from the menu or a shortcut does not pass through the window's close request.
    if let (Some(manager), Some(window)) =
        (app.try_state::<WindowManager>(), app.get_webview_window("main"))
    {
        manager.remember(&window);
    }
    if let Some(state) = app.try_state::<AppState>() {
        state.thumbs.shutdown();
        state.waveform.cancel();
        if let Some(library) = &state.library {
            library.shutdown();
        }
        state.player.shutdown();
    }
}

/// `--version`: app, mpv, and FFmpeg versions plus the video backend of this build.
fn print_version() {
    println!("vihpluh {}", env!("CARGO_PKG_VERSION"));
    match headless_versions() {
        Ok((mpv, ffmpeg)) => {
            println!("{mpv}");
            println!("ffmpeg {ffmpeg}");
        }
        Err(err) => println!("libmpv unavailable: {err}"),
    }
    println!("video backend: {}", video::backend_name());
}

fn headless_versions() -> Result<(String, String), player::mpv::MpvError> {
    let mpv = player::mpv::Mpv::create()?;
    for (name, value) in [("vo", "null"), ("ao", "null"), ("config", "no"), ("terminal", "no")] {
        mpv.set_option(name, value)?;
    }
    mpv.initialize()?;
    Ok((
        mpv.get_string("mpv-version").unwrap_or_default(),
        mpv.get_string("ffmpeg-version").unwrap_or_default(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_playing_video_pauses_on_minimize() {
        let video = Some(MediaKind::Video);
        assert!(pauses_on_minimize(true, Status::Playing, video));
        assert!(!pauses_on_minimize(false, Status::Playing, video), "setting off");
        assert!(!pauses_on_minimize(true, Status::Playing, Some(MediaKind::Audio)), "music");
        assert!(!pauses_on_minimize(true, Status::Paused, video), "already paused");
        assert!(!pauses_on_minimize(true, Status::Idle, None));
    }
}
