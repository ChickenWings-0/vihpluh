/** Typed wrapper per core command (ARCHITECTURE §7.3). Components never call `invoke` directly. */
import type { AbLoop } from "./bindings/AbLoop";
import type { AppInfo } from "./bindings/AppInfo";
import type { Bookmark } from "./bindings/Bookmark";
import type { CacheInfo } from "./bindings/CacheInfo";
import type { Config } from "./bindings/Config";
import type { CueWindow } from "./bindings/CueWindow";
import type { Direction } from "./bindings/Direction";
import type { EqPreset } from "./bindings/EqPreset";
import type { EqState } from "./bindings/EqState";
import type { FolderKind } from "./bindings/FolderKind";
import type { FolderListing } from "./bindings/FolderListing";
import type { LibraryFolder } from "./bindings/LibraryFolder";
import type { LibraryPage } from "./bindings/LibraryPage";
import type { LibraryQuery } from "./bindings/LibraryQuery";
import type { Margins } from "./bindings/Margins";
import type { MatchScope } from "./bindings/MatchScope";
import type { OpenRequest } from "./bindings/OpenRequest";
import type { PickKind } from "./bindings/PickKind";
import type { PlayerState } from "./bindings/PlayerState";
import type { Playlist } from "./bindings/Playlist";
import type { PlaylistSummary } from "./bindings/PlaylistSummary";
import type { Preset } from "./bindings/Preset";
import type { PresetHit } from "./bindings/PresetHit";
import type { PresetMatch } from "./bindings/PresetMatch";
import type { PresetSummary } from "./bindings/PresetSummary";
import type { QueueState } from "./bindings/QueueState";
import type { RecentEntry } from "./bindings/RecentEntry";
import type { Repeat } from "./bindings/Repeat";
import type { ResolvedKeymap } from "./bindings/ResolvedKeymap";
import type { SeekRequest } from "./bindings/SeekRequest";
import type { ShaderEntry } from "./bindings/ShaderEntry";
import type { SleepRequest } from "./bindings/SleepRequest";
import type { StreamGroup } from "./bindings/StreamGroup";
import type { StreamPage } from "./bindings/StreamPage";
import type { StreamSource } from "./bindings/StreamSource";
import type { SubMatchReport } from "./bindings/SubMatchReport";
import type { SubStylePatch } from "./bindings/SubStylePatch";
import type { TrackSlot } from "./bindings/TrackSlot";
import type { UiPatch } from "./bindings/UiPatch";
import type { UiState } from "./bindings/UiState";
import type { UpdateStatus } from "./bindings/UpdateStatus";
import type { VideoPatch } from "./bindings/VideoPatch";
import type { WaveformRequestResult } from "./bindings/WaveformRequestResult";
import type { WindowMode } from "./bindings/WindowMode";
import type { WindowState } from "./bindings/WindowState";
import type { YtdlpStatus } from "./bindings/YtdlpStatus";
import { invoke, type ResizeEdge } from "./transport";

// ── app ──────────────────────────────────────────────────────────────────────
export const appInfo = () => invoke<AppInfo>("app_info");
export const appReady = () => invoke<void>("app_ready");
export const appQuit = () => invoke<void>("app_quit");
/** Shows a file selected in the system file manager. */
export const appReveal = (path: string) => invoke<void>("app_reveal", { path });
/** Native open dialog; resolves to `[]` when cancelled. */
export const appPickMedia = (kind: PickKind) => invoke<string[]>("app_pick_media", { kind });

// ── player ───────────────────────────────────────────────────────────────────
export const playerSnapshot = () => invoke<PlayerState>("player_snapshot");
export const playerOpen = (req: OpenRequest) => invoke<void>("player_open", { req });
export const playerSetPaused = (paused: boolean) => invoke<void>("player_set_paused", { paused });
export const playerTogglePause = () => invoke<void>("player_toggle_pause");
export const playerSeek = (req: SeekRequest) => invoke<void>("player_seek", { req });
export const playerFrameStep = (direction: Direction) =>
  invoke<void>("player_frame_step", { direction });
export const playerSetSpeed = (value: number) => invoke<void>("player_set_speed", { value });
export const playerSetVolume = (value: number) => invoke<void>("player_set_volume", { value });
export const playerSetMuted = (muted: boolean) => invoke<void>("player_set_muted", { muted });
export const playerSetDirection = (direction: Direction) =>
  invoke<void>("player_set_direction", { direction });
export const playerSetLoopFile = (enabled: boolean) =>
  invoke<void>("player_set_loop_file", { enabled });
export const playerSetAbLoop = (req: AbLoop) => invoke<void>("player_set_ab_loop", { req });
export const playerStop = () => invoke<void>("player_stop");
export const playerScreenshot = (subtitles: boolean) =>
  invoke<string>("player_screenshot", { subtitles });
/** Backs the `mpv.command` action only. */
export const playerMpvCommand = (args: string[]) => invoke<void>("player_mpv_command", { args });

// ── tracks ───────────────────────────────────────────────────────────────────
export const tracksSelect = (kind: TrackSlot, id: number | null) =>
  invoke<void>("tracks_select", { kind, id });
/** Adds an external file to the playing media; resolves to the new track id. */
export const tracksAddExternal = (kind: "audio" | "sub", path: string, select: boolean) =>
  invoke<number>("tracks_add_external", { kind, path, select });
export const tracksRemoveExternal = (id: number) => invoke<void>("tracks_remove_external", { id });

// ── audio / subtitles ────────────────────────────────────────────────────────
export const audioSetDelay = (ms: number) => invoke<void>("audio_set_delay", { ms });
export const audioSetDevice = (name: string) => invoke<void>("audio_set_device", { name });
/** Live EQ; the on/off switch and preset are also saved as defaults. */
export const audioSetEq = (eq: EqState) => invoke<void>("audio_set_eq", { eq });
/** Writes `audio.normalize`; the core follows the setting. */
export const audioSetNormalize = (enabled: boolean) =>
  invoke<void>("audio_set_normalize", { enabled });
export const eqPresetsList = () => invoke<EqPreset[]>("eq_presets_list");
export const eqPresetSave = (preset: EqPreset) => invoke<void>("eq_preset_save", { preset });
export const eqPresetDelete = (id: string) => invoke<void>("eq_preset_delete", { id });
export const subSetDelay = (ms: number) => invoke<void>("sub_set_delay", { ms });
export const subSetVisible = (visible: boolean) => invoke<void>("sub_set_visible", { visible });
/** Live subtitle style; not saved (defaults live in `subtitles.*`). */
export const subSetStyle = (patch: SubStylePatch) => invoke<void>("sub_set_style", { patch });
/** Shifts the delay so the next (1) or previous (−1) line shows now. */
export const subStep = (direction: 1 | -1) => invoke<void>("sub_step", { direction });
/** Cues between `from` and `to` seconds, in the file's own time (before the delay). */
export const subGetCues = (trackId: number, from: number, to: number) =>
  invoke<CueWindow>("sub_get_cues", { trackId, from, to });
export const subAutomatch = (scope: MatchScope, apply: boolean) =>
  invoke<SubMatchReport>("sub_automatch", { scope, apply });
export const fontsList = () => invoke<string[]>("fonts_list");

// ── bookmarks / presets ──────────────────────────────────────────────────────
export const bookmarkList = (mediaKey: string) => invoke<Bookmark[]>("bookmark_list", { mediaKey });
/** Defaults: the current position and the next "Bookmark N" label. */
export const bookmarkAdd = (position?: number, label?: string) =>
  invoke<Bookmark>("bookmark_add", { position: position ?? null, label: label ?? null });
export const bookmarkUpdate = (id: number, patch: { label?: string; position?: number }) =>
  invoke<void>("bookmark_update", {
    id,
    label: patch.label ?? null,
    position: patch.position ?? null,
  });
export const bookmarkRemove = (id: number) => invoke<void>("bookmark_remove", { id });
export const presetList = () => invoke<PresetSummary[]>("preset_list");
export const presetGet = (id: string) => invoke<Preset>("preset_get", { id });
export const presetSave = (preset: Preset) => invoke<void>("preset_save", { preset });
export const presetDelete = (id: string) => invoke<void>("preset_delete", { id });
/** Builds (does not save) a preset from the live values that differ from the defaults. */
export const presetCaptureCurrent = (name: string, match: PresetMatch, sections: string[]) =>
  invoke<Preset>("preset_capture_current", { name, match, sections });
/** Writes the live differences into the most specific applied preset; resolves to its id. */
export const presetUpdateCurrent = () => invoke<string>("preset_update_current");
export const presetApply = (id: string) => invoke<void>("preset_apply", { id });
export const presetDetach = () => invoke<void>("preset_detach");
export const presetMatchesFor = (source: string) =>
  invoke<PresetHit[]>("preset_matches_for", { source });
export const presetReveal = (id: string) => invoke<void>("preset_reveal", { id });

// ── queue ────────────────────────────────────────────────────────────────────
export const queueSnapshot = () => invoke<QueueState>("queue_snapshot");
export const queueAdd = (sources: string[], at?: number) =>
  invoke<void>("queue_add", { sources, at: at ?? null });
export const queueRemove = (ids: string[]) => invoke<void>("queue_remove", { ids });
export const queueMove = (ids: string[], toIndex: number) =>
  invoke<void>("queue_move", { ids, toIndex });
export const queueClear = (keepCurrent: boolean) => invoke<void>("queue_clear", { keepCurrent });
export const queuePlay = (id: string) => invoke<void>("queue_play", { id });
export const queueNext = () => invoke<void>("queue_next");
export const queuePrev = () => invoke<void>("queue_prev");
export const queueSetRepeat = (mode: Repeat) => invoke<void>("queue_set_repeat", { mode });
export const queueSetShuffle = (enabled: boolean) => invoke<void>("queue_set_shuffle", { enabled });
export const queueSetStopAfterCurrent = (enabled: boolean) =>
  invoke<void>("queue_set_stop_after_current", { enabled });

// ── library / session ────────────────────────────────────────────────────────
export const libraryRecent = (limit: number) => invoke<RecentEntry[]>("library_recent", { limit });
export const libraryClearHistory = (mediaKey?: string) =>
  invoke<void>("library_clear_history", { mediaKey: mediaKey ?? null });
export const libraryFolders = () => invoke<LibraryFolder[]>("library_folders");
/** `pinned` without `indexed` makes a shortcut that is only browsed live. */
export const libraryAddFolder = (
  path: string,
  kind: FolderKind,
  pinned: boolean,
  indexed?: boolean,
) => invoke<number>("library_add_folder", { path, kind, pinned, indexed: indexed ?? null });
export const libraryRemoveFolder = (id: number) => invoke<void>("library_remove_folder", { id });
export const libraryRescan = (folderId?: number) =>
  invoke<void>("library_rescan", { folderId: folderId ?? null });
export const libraryQuery = (query: LibraryQuery) =>
  invoke<LibraryPage>("library_query", { query });
/** A folder as it is on disk now (works for folders outside the library). */
export const libraryBrowse = (path: string) => invoke<FolderListing>("library_browse", { path });

// ── playlists ────────────────────────────────────────────────────────────────
export const playlistList = () => invoke<PlaylistSummary[]>("playlist_list");
export const playlistGet = (id: string) => invoke<Playlist>("playlist_get", { id });
/** An empty `id` makes a new playlist; resolves to the id. */
export const playlistSave = (playlist: Playlist) => invoke<string>("playlist_save", { playlist });
export const playlistDelete = (id: string) => invoke<void>("playlist_delete", { id });
export const playlistAddItems = (id: string, sources: string[]) =>
  invoke<void>("playlist_add_items", { id, sources });
export const playlistImportM3u = (path: string) => invoke<string>("playlist_import_m3u", { path });
export const playlistExportM3u = (id: string, path: string) =>
  invoke<void>("playlist_export_m3u", { id, path });
export const queueSaveAsPlaylist = (name: string) =>
  invoke<string>("queue_save_as_playlist", { name });

// ── streams ──────────────────────────────────────────────────────────────────
export const streamsSources = () => invoke<StreamSource[]>("streams_sources");
/** Adds a stream list (URL or file) and loads its channels; resolves to its id. */
export const streamsAddSource = (name: string, location: string) =>
  invoke<number>("streams_add_source", { name, location });
export const streamsRefresh = (id: number) => invoke<void>("streams_refresh", { id });
export const streamsRemoveSource = (id: number) => invoke<void>("streams_remove_source", { id });
export const streamsGroups = (sourceId: number) =>
  invoke<StreamGroup[]>("streams_groups", { sourceId });
/** `group: ""` lists the channels without a group. */
export const streamsList = (req: {
  sourceId?: number;
  group?: string;
  search?: string;
  limit: number;
  offset: number;
}) =>
  invoke<StreamPage>("streams_list", {
    sourceId: req.sourceId ?? null,
    group: req.group ?? null,
    search: req.search ?? null,
    limit: req.limit,
    offset: req.offset,
  });

export const sessionUiGet = () => invoke<UiState>("session_ui_get");
export const sessionUiSet = (patch: UiPatch) => invoke<void>("session_ui_set", { patch });

// ── video ────────────────────────────────────────────────────────────────────
export const videoSetMargins = (req: Margins) => invoke<void>("video_set_margins", { req });
export const videoSetAdjust = (patch: VideoPatch) => invoke<void>("video_set_adjust", { patch });
export const videoReset = () => invoke<void>("video_reset");
/** `"pq"`/`"hlg"` while HDR passes through to the display; null when not reported. */
export const videoOutputTransfer = () => invoke<string | null>("video_output_transfer");
export const shadersList = () => invoke<ShaderEntry[]>("shaders_list");
export const playerSetSleepTimer = (req: SleepRequest) =>
  invoke<void>("player_set_sleep_timer", { req });
/** The stream inspector sends `player://inspector` at 2 Hz only while subscribed. */
export const inspectorSubscribe = (enabled: boolean) =>
  invoke<void>("inspector_subscribe", { enabled });

// ── updates ──────────────────────────────────────────────────────────────────
/** What the last check said; no network. */
export const updatesStatus = () => invoke<UpdateStatus>("updates_status");
/** Asks GitHub for the latest version number. */
export const updatesCheck = () => invoke<UpdateStatus>("updates_check");
/** Opens the download page in the default browser. */
export const updatesOpenPage = () => invoke<void>("updates_open_page");

// ── yt-dlp ───────────────────────────────────────────────────────────────────

export const ytdlpStatus = () => invoke<YtdlpStatus>("ytdlp_status");
/** Downloads or updates yt-dlp, then retries a link that failed without it. Null: cancelled. */
export const ytdlpInstall = () => invoke<YtdlpStatus | null>("ytdlp_install");
export const ytdlpCancel = () => invoke<void>("ytdlp_cancel");
export const ytdlpRemove = () => invoke<YtdlpStatus>("ytdlp_remove");

// ── keybinds ─────────────────────────────────────────────────────────────────
export const keybindsGet = () => invoke<ResolvedKeymap>("keybinds_get");
/** Replaces an action's keys in one context; `[]` unbinds it. */
export const keybindsSet = (context: string, action: string, keys: string[]) =>
  invoke<void>("keybinds_set", { context, action, keys });
/** One action, or (without it) every action, back to the base keymap. */
export const keybindsReset = (action?: string) =>
  invoke<void>("keybinds_reset", { action: action ?? null });
export const keybindsSetBase = (base: string) => invoke<void>("keybinds_set_base", { base });
export const keybindsRemoveCustom = (index: number) =>
  invoke<void>("keybinds_remove_custom", { index });

// ── window ───────────────────────────────────────────────────────────────────
export const windowGetState = () => invoke<WindowState>("window_get_state");
export const windowSetMode = (mode: WindowMode) => invoke<void>("window_set_mode", { mode });
/** One step of an edge drag in picture-in-picture; `dx`/`dy` are CSS pixels since `start`. */
export const windowPipResize = (
  phase: "start" | "move" | "end",
  edge: ResizeEdge,
  dx: number,
  dy: number,
) => invoke<void>("window_pip_resize", { phase, edge, dx, dy });
/** Refits the picture-in-picture window to the shape of what is playing. */
export const windowPipRefit = () => invoke<void>("window_pip_refit");
export const windowSetAlwaysOnTop = (enabled: boolean) =>
  invoke<void>("window_set_always_on_top", { enabled });
/** Tells the core whether the bars are hidden, i.e. the window shows the picture alone. */
export const windowSetChromeHidden = (hidden: boolean) =>
  invoke<void>("window_set_chrome_hidden", { hidden });
export const windowMinimize = () => invoke<void>("window_minimize");
export const windowToggleMaximize = () => invoke<void>("window_toggle_maximize");
export const windowClose = () => invoke<void>("window_close");

// ── config ───────────────────────────────────────────────────────────────────
export const configGet = () => invoke<Config>("config_get");
export const configSet = (path: string, value: unknown) =>
  invoke<void>("config_set", { path, value });
export const configDefaults = () => invoke<Config>("config_defaults");
export const configReset = (path?: string) => invoke<void>("config_reset", { path });

// ── media services (ARCHITECTURE §11) ────────────────────────────────────────
/** Starts or reports the waveform for an audio track of the current file. */
export const waveformRequest = (mediaKey: string, trackId: number) =>
  invoke<WaveformRequestResult>("waveform_request", { mediaKey, trackId });
/** The finished `.vwf` bytes (§11.2). */
export const waveformGet = (mediaKey: string, trackId: number) =>
  invoke<ArrayBuffer>("waveform_get", { mediaKey, trackId });
export const cacheInfo = () => invoke<CacheInfo>("cache_info");
export const cacheClear = () => invoke<void>("cache_clear");
