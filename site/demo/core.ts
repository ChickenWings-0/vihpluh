/**
 * The core behind the website's demo: it answers the interface's commands and sends its events,
 * like the Rust core does in the app, with the browser's video element in place of mpv. Nothing
 * is saved, and files dropped into it stay on the visitor's computer. What needs the real
 * program says so.
 */

import type { Bookmark } from "@/ipc/bindings/Bookmark";
import type { Config } from "@/ipc/bindings/Config";
import type { EqPreset } from "@/ipc/bindings/EqPreset";
import type { EqState } from "@/ipc/bindings/EqState";
import type { LibraryMedia } from "@/ipc/bindings/LibraryMedia";
import type { LibraryQuery } from "@/ipc/bindings/LibraryQuery";
import type { Margins } from "@/ipc/bindings/Margins";
import type { OpenRequest } from "@/ipc/bindings/OpenRequest";
import type { PlayerState } from "@/ipc/bindings/PlayerState";
import type { Playlist } from "@/ipc/bindings/Playlist";
import type { Preset } from "@/ipc/bindings/Preset";
import type { PresetMatch } from "@/ipc/bindings/PresetMatch";
import type { QueueItem } from "@/ipc/bindings/QueueItem";
import type { QueueState } from "@/ipc/bindings/QueueState";
import type { ResolvedKeymap } from "@/ipc/bindings/ResolvedKeymap";
import type { SeekRequest } from "@/ipc/bindings/SeekRequest";
import type { SleepRequest } from "@/ipc/bindings/SleepRequest";
import type { SubStyle } from "@/ipc/bindings/SubStyle";
import type { TrackSlot } from "@/ipc/bindings/TrackSlot";
import type { VideoAdjust } from "@/ipc/bindings/VideoAdjust";
import { GRAPHIC_FREQS } from "@/lib/eq";
import { setAtPath } from "@/stores/config";
import { version } from "../../package.json";
import shippedConfig from "../../src-tauri/resources/default.toml";
import shippedEq from "../../src-tauri/resources/eq-presets.toml";
import mpvKeys from "../../src-tauri/resources/keymaps/mpv.toml";
import vihpluhKeys from "../../src-tauri/resources/keymaps/vihpluh.toml";
import vlcKeys from "../../src-tauri/resources/keymaps/vlc.toml";
import { FILM, type Media, parseCues } from "./film";
import { drawPicture, drawSubtitles, onResize, setMargins, stills, video } from "./picture";
import { applySound } from "./sound";

// ── Events ──────────────────────────────────────────────────────────────────────────────────

const listeners = new Map<string, Set<(payload: unknown) => void>>();

export function on(event: string, handler: (payload: unknown) => void): () => void {
  const all = listeners.get(event) ?? new Set();
  listeners.set(event, all.add(handler));
  return () => void all.delete(handler);
}

function emit(event: string, payload: unknown): void {
  for (const handler of listeners.get(event) ?? []) handler(payload);
}

/** For what only the real program can do. */
const notice = (text: string) => emit("osd://show", { kind: "info", text, group: "demo" });
const onlyInApp = (what: string) => () => notice(`${what} in the app, not in this demo.`);
/** For commands whose answer would be taken for success. */
const unanswered = new Promise<never>(() => {});

/** The close button folds the demo away; in a tab of its own it leads back to the page. */
const closeDemo = () => {
  if (window.parent === window) window.location.assign("../");
  else window.parent.postMessage("close-demo", window.location.origin);
};

// ── State ───────────────────────────────────────────────────────────────────────────────────

const defaults = shippedConfig as unknown as Config;
let config = Object.entries({
  // A drag cannot move a browser window, so it should not swallow the click either.
  "controls.drag_moves_window": false,
  // Like the page around it. The app itself starts dark.
  "interface.theme": "system",
  // The demo is a small window with a wide film: subtitles sit clear of the bar (52 px).
  "subtitles.margin_y": Math.round((56 / Math.max(360, window.innerHeight)) * 720),
}).reduce((all, [path, value]) => setAtPath(all, path, value), defaults);

const eqPresets: EqPreset[] = (
  shippedEq as unknown as {
    preset: { id: string; name: string; mode: string; preamp: number; gains: number[] }[];
  }
).preset.map(({ id, name, mode, preamp, gains }) => ({
  id,
  name,
  mode,
  preampDb: preamp,
  bands: gains.map((gainDb, i) => ({ freq: GRAPHIC_FREQS[i] ?? 0, gainDb, q: 1, type: "peak" })),
  builtin: true,
}));

const eqOf = (id: string, enabled: boolean): EqState | null => {
  const preset = eqPresets.find((p) => p.id === id);
  if (!preset) return null;
  return { enabled, mode: preset.mode, preset: id, preampDb: preset.preampDb, bands: preset.bands };
};

/** Everything a file starts with, before presets. */
function fresh() {
  const s = config.subtitles;
  const subStyle: SubStyle = {
    font: s.font || "sans-serif",
    size: s.font_size,
    scale: s.scale,
    bold: s.bold,
    color: s.color,
    outlineColor: s.outline_color,
    outlineSize: s.outline_size,
    shadowOffset: s.shadow_offset,
    background: s.background,
    backgroundColor: "#000000",
    position: s.position,
    marginY: s.margin_y,
    assOverride: s.ass_override,
  };
  const picture: VideoAdjust = {
    brightness: 0,
    contrast: 0,
    saturation: 0,
    gamma: 0,
    hue: 0,
    rotate: 0,
    flipH: false,
    flipV: false,
    zoom: 0,
    panX: 0,
    panY: 0,
    aspect: "auto",
    toneMapping: "auto",
    deband: false,
    interpolation: false,
    shaders: [],
  };
  return {
    subStyle,
    video: picture,
    eq: eqOf("flat", false) as EqState,
    normalize: config.audio.normalize,
    audioDelayMs: 0,
    subDelayMs: 0,
    subVisible: true,
    speed: 1,
  };
}

const state: PlayerState = {
  rev: 1,
  status: "idle",
  media: null,
  volume: 80,
  muted: false,
  direction: "forward",
  tracks: [],
  selected: { video: null, audio: null, sub: null, sub2: null },
  chapters: [],
  chapter: null,
  audioDevice: "auto",
  audioDevices: [{ name: "auto", description: "System default" }],
  loopFile: false,
  abLoop: { a: null, b: null },
  sleep: null,
  hwdec: "no",
  appliedPresets: [],
  presetDirty: false,
  error: null,
  errorAction: null,
  ...fresh(),
};

function patch(change: Partial<PlayerState>): void {
  Object.assign(state, change);
  if (state.appliedPresets.length > 0) {
    const presetDirty = JSON.stringify(captured()) !== settled;
    if (presetDirty !== state.presetDirty) {
      state.presetDirty = presetDirty;
      change = { ...change, presetDirty };
    }
  }
  state.rev += 1;
  emit("player://patch", { rev: state.rev, ...change });
}

/** Files the demo knows, by the path the interface shows. */
const shelf = new Map(FILM.map((media) => [media.source, media]));
let playing: Media | null = null;

function sendTime(): void {
  const { buffered, currentTime } = video;
  const cacheEnd = buffered.length > 0 ? buffered.end(buffered.length - 1) : 0;
  const dur = Number.isFinite(video.duration) ? video.duration : 0;
  emit("player://time", { pos: currentTime, dur, cacheEnd, at: performance.now() });
}

// ── Playback ────────────────────────────────────────────────────────────────────────────────

const positions = new Map<string, number>();
const history: string[] = [];

function start(): void {
  video.play().catch(() => {
    // Browsers may refuse sound until the visitor has clicked in here.
    video.muted = true;
    patch({ muted: true });
    video.play().catch(() => patch({ status: "paused" }));
  });
}

function load(item: QueueItem | undefined, request: Partial<OpenRequest> = {}): void {
  if (playing) positions.set(playing.source, video.currentTime);
  if (!item) {
    close();
    return;
  }
  queue.currentId = item.id;
  queueChanged();
  const media = shelf.get(item.source);
  if (!media) return;
  patch({ status: "loading", error: null, errorAction: null });
  playing = media;
  video.src = media.url;
  video.onloadedmetadata = () => {
    if (request.startAt) video.currentTime = request.startAt;
    opened(media, item, request.paused ?? false);
  };
}

function opened(media: Media, item: QueueItem, paused: boolean): void {
  const picture = video.videoWidth > 0;
  const blank = { default: true, forced: false, external: false, externalPath: null, image: false };
  history.unshift(...[media.source].filter((s) => history[0] !== s));
  patch({
    ...fresh(),
    status: paused ? "paused" : "playing",
    media: {
      key: media.key,
      source: media.source,
      isUrl: false,
      title: media.title,
      kind: picture ? "video" : "audio",
      duration: video.duration,
      fileSize: media.bytes,
      container: media.source.split(".").pop() ?? null,
      series: media.series,
    },
    tracks: [
      ...(picture
        ? [
            {
              ...blank,
              id: 1,
              kind: "video" as const,
              title: null,
              lang: null,
              codec: media.codecs?.[0] ?? "",
              width: video.videoWidth,
              height: video.videoHeight,
              hdr: "sdr",
            },
          ]
        : []),
      {
        ...blank,
        id: 1,
        kind: "audio",
        title: null,
        lang: media.series ? "eng" : null,
        codec: media.codecs?.[1] ?? "",
        channels: "stereo",
      },
      ...subtitleTracks(media),
    ],
    selected: {
      video: picture ? 1 : null,
      audio: 1,
      sub: media.subtitles.length > 0 ? 1 : null,
      sub2: null,
    },
    chapters: media.chapters,
    chapter: null,
    abLoop: { a: null, b: null },
    appliedPresets: [],
    presetDirty: false,
  });
  item.duration = video.duration;
  item.mediaKey = media.key;
  queueChanged();
  applyMatching(media);
  applyLive();
  sendTime();
  if (!paused) start();
}

const subtitleTracks = (media: Media) =>
  media.subtitles.map((subtitle, index) => ({
    id: index + 1,
    kind: "sub" as const,
    title: subtitle.title,
    lang: subtitle.lang,
    codec: "subrip",
    default: index === 0,
    forced: false,
    external: subtitle.external,
    externalPath: subtitle.external ? `${subtitle.title}` : null,
    image: false,
    textBased: true,
  }));

/** Nothing loaded: the start screen shows. */
function close(): void {
  playing = null;
  video.removeAttribute("src");
  video.load();
  queue.currentId = null;
  queueChanged();
  patch({ status: "idle", media: null, tracks: [], chapters: [], chapter: null });
}

video.onerror = () => {
  if (!playing || !video.getAttribute("src")) return;
  const film = FILM.includes(playing);
  emit("player://time", { pos: 0, dur: 0, cacheEnd: 0, at: performance.now() });
  patch({
    status: "error",
    media: null,
    error: film
      ? "the film did not load"
      : "browsers know only a few formats, vihpluh knows nearly all of them",
    errorAction: film
      ? null
      : { label: "Get vihpluh", actionId: "app.open_download_page", args: undefined },
  });
};
const follow = (status: PlayerState["status"]) => () => {
  sendTime();
  if (playing && state.media && state.status !== status) patch({ status });
};
video.onplay = video.onplaying = follow("playing");
video.onpause = follow("paused");
video.onwaiting = () => !video.paused && follow("buffering")();
video.onseeking = video.onseeked = video.onprogress = sendTime;
video.onended = () => {
  if (state.loopFile || queue.repeat === "one") return seek(0, true);
  const stop = queue.stopAfterCurrent || state.sleep?.kind === "end_of_file";
  const next = stop ? undefined : neighbour(1);
  if (next) load(next);
  else patch({ status: "paused", sleep: null });
};

function seek(time: number, play = false): void {
  const end = Number.isFinite(video.duration) ? video.duration : 0;
  video.currentTime = Math.min(Math.max(0, time), Math.max(0, end - 0.05));
  if (play) start();
}

const cuesOf = (id: number | null) => (id ? playing?.subtitles[id - 1]?.cues : undefined) ?? [];
const textAt = (id: number | null, time: number) =>
  cuesOf(id)
    .filter((cue) => cue.start <= time && time < cue.end)
    .map((cue) => cue.text)
    .join("\n");

/** What follows the picture frame by frame. */
let drawn = "";
function frame(): void {
  requestAnimationFrame(frame);
  if (!playing) return;
  const now = video.currentTime;
  const { a, b } = state.abLoop;
  if (b !== null && now >= b && !video.paused) seek(a ?? 0);
  const chapter = state.chapters.findLast((c) => c.time <= now)?.index ?? null;
  if (chapter !== state.chapter) patch({ chapter });
  const { sub, sub2 } = state.selected;
  const time = now - state.subDelayMs / 1000;
  const texts = state.subVisible ? [textAt(sub, time), textAt(sub2, time)] : ["", ""];
  const wanted = JSON.stringify([texts, state.subStyle, video.parentElement?.clientHeight]);
  if (wanted === drawn) return;
  drawn = wanted;
  drawSubtitles(texts[0] ?? "", texts[1] ?? "", state.subStyle);
}

setInterval(() => !video.paused && sendTime(), 200);

function applyLive(): void {
  video.playbackRate = state.speed;
  drawPicture(state.video);
  applySound(video, {
    volume: state.volume / 100,
    muted: state.muted,
    level: state.normalize,
    delay: Math.max(0, state.audioDelayMs) / 1000,
    eq: state.eq,
  });
}

function set(change: Partial<PlayerState>): void {
  patch(change);
  applyLive();
}

// ── Queue ───────────────────────────────────────────────────────────────────────────────────

const queue: QueueState = {
  rev: 1,
  items: [],
  currentId: null,
  repeat: "off",
  shuffle: false,
  stopAfterCurrent: false,
  canNext: false,
  canPrevious: false,
};
let nextId = 1;

function neighbour(step: 1 | -1): QueueItem | undefined {
  const { items, repeat, shuffle } = queue;
  const at = items.findIndex((item) => item.id === queue.currentId);
  if (shuffle && items.length > 1) {
    const others = items.filter((_, i) => i !== at);
    return others[Math.floor(Math.random() * others.length)];
  }
  return repeat === "all" ? items.at((at + step) % items.length) : items[at + step];
}

function queueChanged(): void {
  queue.canNext = neighbour(1) !== undefined;
  queue.canPrevious = queue.items.length > 0;
  queue.rev += 1;
  emit("queue://changed", structuredClone(queue));
}

const toItem = (source: string): QueueItem => ({
  id: `q${nextId++}`,
  source,
  isUrl: false,
  title: shelf.get(source)?.title ?? source,
  duration: null,
  mediaKey: null,
  origin: "user",
  originRef: null,
  error: null,
});

/** A folder stands for the files in it. */
const expand = (sources: string[]) =>
  sources.flatMap((source) =>
    shelf.has(source)
      ? [source]
      : [...shelf.keys()].filter((path) => path.startsWith(`${source}\\`)),
  );

function open({ sources, mode, ...request }: OpenRequest): void {
  if (sources.length > 0 && sources.every((source) => dropped.has(source))) {
    for (const source of sources) void addSubtitles(source, true);
    return;
  }
  if (sources.some((source) => /^\w+:\/\//.test(source))) {
    notice("Links play in the app: streams, radio, and pages such as YouTube.");
    return;
  }
  const items = expand(sources).map(toItem);
  const at = queue.items.findIndex((item) => item.id === queue.currentId);
  if (mode === "replace") {
    queue.items = items;
    load(items[0], request);
  } else {
    queue.items.splice(mode === "play_next" ? at + 1 : queue.items.length, 0, ...items);
    if (at < 0) load(items[0], request);
    else queueChanged();
  }
}

// ── The visitor's own files ─────────────────────────────────────────────────────────────────

/** Subtitle files, read when they are added to a film. */
const dropped = new Map<string, File>();
const grabs = new Map<string, (time: number) => Promise<string>>();

/** Makes files known to the demo; returns the paths they go by. */
export function register(files: Iterable<File>): string[] {
  return [...files].map((file) => {
    const source = `Your files\\${file.name}`;
    if (/\.(srt|vtt)$/i.test(file.name)) {
      dropped.set(source, file);
    } else if (!shelf.has(source)) {
      const url = URL.createObjectURL(file);
      shelf.set(source, {
        source,
        url,
        title: file.name,
        key: url,
        kind: file.type.startsWith("audio/") ? "audio" : "video",
        bytes: file.size,
        codecs: null,
        series: null,
        chapters: [],
        subtitles: [],
        wave: null,
        stills: null,
      });
    }
    return source;
  });
}

function pick(kind: string): Promise<string[]> {
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = kind !== "subtitles";
  input.accept = kind === "subtitles" ? ".srt,.vtt" : "video/*,audio/*,.mkv";
  input.webkitdirectory = kind === "folder";
  return new Promise((done) => {
    input.onchange = () => done(register(input.files ?? []));
    input.oncancel = () => done([]);
    input.click();
  });
}

async function addSubtitles(source: string, select: boolean): Promise<number> {
  const file = dropped.get(source);
  if (!file || !playing) return 0;
  const cues = parseCues(await file.text());
  playing.subtitles.push({ lang: null, title: file.name, external: true, cues });
  const id = playing.subtitles.length;
  patch({
    tracks: [...state.tracks.filter((t) => t.kind !== "sub"), ...subtitleTracks(playing)],
    ...(select && { selected: { ...state.selected, sub: id } }),
  });
  return id;
}

// ── Preview pictures ────────────────────────────────────────────────────────────────────────

const sheets = new Map<string, HTMLImageElement>();
const pictures = new Map<string, string>();
const canvas = document.createElement("canvas");

/** A still for the seek bar, as an address; empty until it is there. */
export function preview(key: string, time: number): string {
  const name = `${key}@${time}`;
  const known = pictures.get(name);
  if (known !== undefined) return known;
  const media = [...shelf.values()].find((m) => m.key === key);
  if (!media) return "";
  if (!media.stills) {
    const grab = grabs.get(key) ?? stills(media.url);
    grabs.set(key, grab);
    pictures.set(name, "");
    void grab(time).then((picture) => pictures.set(name, picture));
    return "";
  }
  const sheet = sheets.get(key) ?? Object.assign(new Image(), { src: media.stills });
  sheets.set(key, sheet);
  if (!sheet.complete || sheet.naturalWidth === 0) return "";
  const width = sheet.naturalWidth / 8;
  const height = Math.round((width * 546) / 1280);
  const index = Math.floor(time / 2);
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d")?.drawImage(sheet, -(index % 8) * width, -Math.floor(index / 8) * height);
  const picture = canvas.toDataURL("image/jpeg", 0.85);
  pictures.set(name, picture);
  return picture;
}

// ── Presets ─────────────────────────────────────────────────────────────────────────────────

type Section = Record<string, unknown>;
type Sections = Partial<Record<"audio" | "subtitles" | "video" | "playback", Section>>;

const presets = new Map<string, Preset>();
/** What the applied presets left behind, to notice later changes. */
let settled = "";

const snake = (key: string) => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const camel = (key: string) => key.replace(/_(\w)/g, (_, c: string) => c.toUpperCase());

function changedFrom(base: object, now: object): Section {
  const before = new Map(Object.entries(base));
  return Object.fromEntries(
    Object.entries(now)
      .filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(before.get(key)))
      .map(([key, value]) => [snake(key), value]),
  );
}

/** The live values that differ from what a file starts with, in a preset's words. */
function captured(): Sections {
  const base = fresh();
  const style = changedFrom(base.subStyle, state.subStyle);
  const sub = state.tracks.find((t) => t.kind === "sub" && t.id === state.selected.sub);
  return {
    audio: {
      ...(state.audioDelayMs !== 0 && { delay_ms: state.audioDelayMs }),
      ...(state.eq.enabled && state.eq.preset && { equalizer: state.eq.preset }),
      ...(state.normalize !== base.normalize && { normalize: state.normalize }),
    },
    subtitles: {
      ...(sub && sub.id !== 1 && { track: { lang: [sub.lang], id: sub.id } }),
      ...(!state.subVisible && { visible: false }),
      ...(state.subDelayMs !== 0 && { delay_ms: state.subDelayMs }),
      ...(Object.keys(style).length > 0 && { style }),
    },
    video: changedFrom(base.video, state.video),
    playback: state.speed === 1 ? {} : { speed: state.speed },
  };
}

const withoutEmpty = (sections: Sections, wanted: string[]) =>
  Object.fromEntries(
    Object.entries(sections).filter(
      ([name, values]) => wanted.includes(name) && Object.keys(values).length > 0,
    ),
  );

function apply(preset: Preset): void {
  const { audio, subtitles, video: picture, playback } = preset;
  const back = (section: object) =>
    Object.fromEntries(Object.entries(section).map(([key, value]) => [camel(key), value]));
  const track = subtitles?.track;
  const rule = typeof track === "object" ? track : null;
  const sub = state.tracks.find((t) => t.kind === "sub" && rule?.lang?.includes(t.lang ?? ""));
  Object.assign(state, {
    audioDelayMs: audio?.delay_ms ?? state.audioDelayMs,
    normalize: audio?.normalize ?? state.normalize,
    eq: (audio?.equalizer && eqOf(audio.equalizer, true)) || state.eq,
    selected: { ...state.selected, sub: sub?.id ?? state.selected.sub },
    subVisible: subtitles?.visible ?? state.subVisible,
    subDelayMs: subtitles?.delay_ms ?? state.subDelayMs,
    subStyle: { ...state.subStyle, ...back(subtitles?.style ?? {}) },
    video: { ...state.video, ...back(picture ?? {}) },
    speed: playback?.speed ?? state.speed,
    appliedPresets: [...state.appliedPresets.filter((id) => id !== preset.id), preset.id],
  });
}

/** Sends everything a preset can touch, as the state now has it. */
function settle(): void {
  settled = JSON.stringify(captured());
  const { audioDelayMs, normalize, eq, selected, subVisible, subDelayMs, subStyle } = state;
  const { video: picture, speed, appliedPresets } = state;
  set({
    ...{ audioDelayMs, normalize, eq, selected, subVisible, subDelayMs, subStyle },
    ...{ video: picture, speed, appliedPresets, presetDirty: false },
  });
}

function matches({ type, series, path, glob }: PresetMatch, media: Media): boolean {
  const file = media.source.replaceAll("\\", "/");
  const folder = file.slice(0, file.lastIndexOf("/"));
  if (type === "series") return media.series?.key === series;
  if (type === "folder") return folder === path;
  if (type === "folder_recursive") return `${folder}/`.startsWith(`${path}/`);
  const parts = (glob ?? "").split(/(\*\*\/?|\*|\?)/).map((part) => {
    if (part.startsWith("**")) return ".*";
    return { "*": "[^/]*", "?": "[^/]" }[part] ?? part.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  });
  return new RegExp(`^${parts.join("")}$`, "i").test(file);
}

function applyMatching(media: Media): void {
  const fitting = [...presets.values()].filter((p) => p.enabled && matches(p.match, media));
  if (fitting.length === 0) return;
  for (const preset of fitting) apply(preset);
  settle();
}

const presetsChanged = () => emit("presets://changed", null);

// ── Keyboard ────────────────────────────────────────────────────────────────────────────────

interface KeymapFile {
  bind: Record<string, string[]>;
  context?: Record<string, { bind: Record<string, string[]> }>;
}
const keymaps = { vihpluh: vihpluhKeys, vlc: vlcKeys, mpv: mpvKeys } as Record<string, unknown>;

function keymapOf(base: string): ResolvedKeymap {
  const file = (keymaps[base] ?? { bind: {} }) as KeymapFile;
  const contexts = {
    global: file.bind,
    ...Object.fromEntries(Object.entries(file.context ?? {}).map(([name, c]) => [name, c.bind])),
  };
  return {
    base,
    contexts: structuredClone(contexts),
    defaults: contexts,
    custom: [],
    warnings: [],
  };
}
let keymap = keymapOf("vihpluh");
const keysChanged = () => {
  keymap = { ...keymap, contexts: structuredClone(keymap.contexts) };
  emit("keybinds://changed", keymap);
};

// ── Library, bookmarks, playlists ───────────────────────────────────────────────────────────

const bookmarks: Bookmark[] = [];
const playlists = new Map<string, Playlist>();
const now = () => Math.floor(Date.now() / 1000);

const asLibrary = (media: Media): LibraryMedia => ({
  id: 0,
  path: media.source,
  kind: media.kind,
  title: media.title,
  duration: queue.items.find((item) => item.source === media.source)?.duration ?? null,
  seriesKey: media.series?.key ?? null,
  season: null,
  episode: media.series?.episode ?? null,
  artist: null,
  albumArtist: null,
  album: null,
  trackNo: null,
  discNo: null,
  year: null,
  position: positions.get(media.source) ?? null,
  finished: false,
});

function library({ kind, view, parent, search }: LibraryQuery) {
  const all = [...shelf.values()].filter((media) => media.kind === kind);
  if (view === "series" && !parent) {
    const others = all.filter((media) => !media.series);
    const group = { type: "group", key: "sintel", title: "Sintel", subtitle: null, year: null };
    return {
      items: [
        { ...group, count: FILM.length },
        ...others.map((m) => ({ type: "media", ...asLibrary(m) })),
      ],
      total: others.length + 1,
    };
  }
  const items = all.filter(
    (media) =>
      (!parent || media.series?.key === parent) &&
      media.title.toLowerCase().includes((search ?? "").toLowerCase()),
  );
  return { items: items.map((m) => ({ type: "media", ...asLibrary(m) })), total: items.length };
}

const bookmarksChanged = () => emit("bookmarks://changed", { mediaKey: state.media?.key ?? "" });

// ── Window ──────────────────────────────────────────────────────────────────────────────────

const windowState = () => ({
  mode: document.fullscreenElement ? "fullscreen" : "normal",
  maximized: false,
  minimized: false,
  focused: true,
  alwaysOnTop: false,
});
document.addEventListener("fullscreenchange", () => emit("window://state", windowState()));

const toggleFullscreen = (wanted = !document.fullscreenElement) =>
  (wanted ? document.documentElement.requestFullscreen() : document.exitFullscreen()).catch(() =>
    notice("Your browser did not allow fullscreen here."),
  );

const LATEST = "https://github.com/ChickenWings-0/vihpluh/releases/latest";
const updates = { current: version, latest: null, available: false, checkedAt: null };

let inspecting = 0;
function inspect(): void {
  const { totalVideoFrames = 0, droppedVideoFrames = 0 } = video.getVideoPlaybackQuality?.() ?? {};
  const sub = state.tracks.find((t) => t.kind === "sub" && t.id === state.selected.sub);
  emit("player://inspector", {
    videoCodec: totalVideoFrames > 0 ? (playing?.codecs?.[0] ?? "video") : null,
    width: video.videoWidth || null,
    height: video.videoHeight || null,
    fps: playing?.series ? 24 : null,
    hwdec: null,
    vo: "your browser",
    droppedFrames: droppedVideoFrames,
    decoderDroppedFrames: 0,
    delayedFrames: 0,
    audioCodec: playing?.codecs?.[1] ?? null,
    channels: "stereo",
    subCodec: sub?.codec ?? null,
    subLang: sub?.lang ?? null,
    subTitle: sub?.title ?? null,
    container: state.media?.container ?? null,
    fileSize: null,
    path: playing?.source ?? null,
    cacheSeconds: null,
  });
}

// ── Commands ────────────────────────────────────────────────────────────────────────────────

const later = onlyInApp("That works");
let sleeping = 0;

/** Counts the sleep timer down and pauses at its end. */
function setSleep({ kind, minutes }: SleepRequest): void {
  clearInterval(sleeping);
  if (kind !== "minutes") {
    patch({ sleep: kind === "off" ? null : { kind, minutes: null, remaining: null } });
    return;
  }
  let remaining = (minutes ?? 0) * 60;
  const tick = () => {
    patch({ sleep: remaining > 0 ? { kind, minutes: minutes ?? 0, remaining } : null });
    if (remaining <= 0) {
      clearInterval(sleeping);
      video.pause();
    }
    remaining -= 1;
  };
  tick();
  sleeping = window.setInterval(tick, 1000);
}

export const commands: Record<string, (args: never) => unknown> = {
  app_info: () => ({
    version,
    mpvVersion: "your browser, for this demo",
    ffmpegVersion: "your browser, for this demo",
    capabilities: {
      backend: "embed",
      session: "windows",
      renderer: "gpu_next",
      hdrPassthrough: false,
      windowPositioning: true,
      alwaysOnTop: true,
      nativeDecorations: true,
      gpuVendor: "other",
    },
    paths: { config: "", data: "", cache: "", log: "" },
  }),
  app_ready: () => null,
  app_quit: closeDemo,
  app_reveal: onlyInApp("Showing a file in its folder works"),
  app_pick_media: ({ kind }: { kind: string }) => pick(kind),

  player_snapshot: () => structuredClone(state),
  player_open: ({ req }: { req: OpenRequest }) => open(req),
  player_set_paused: ({ paused }: { paused: boolean }) => (paused ? video.pause() : start()),
  player_toggle_pause: () => {
    if (!video.paused) video.pause();
    else if (video.ended) seek(0, true);
    else start();
  },
  player_seek: ({ req }: { req: SeekRequest }) => {
    if (req.kind === "absolute") seek(req.value);
    else if (req.kind === "percent") seek((video.duration * req.value) / 100);
    else seek(video.currentTime + req.value);
  },
  player_frame_step: ({ direction }: { direction: string }) => {
    video.pause();
    seek(video.currentTime + (direction === "forward" ? 1 : -1) / 24);
  },
  player_set_speed: ({ value }: { value: number }) => set({ speed: value }),
  player_set_volume: ({ value }: { value: number }) => set({ volume: value }),
  player_set_muted: ({ muted }: { muted: boolean }) => set({ muted }),
  player_set_direction: onlyInApp("Playing backwards works"),
  player_set_loop_file: ({ enabled }: { enabled: boolean }) => patch({ loopFile: enabled }),
  player_set_ab_loop: ({ req }: { req: PlayerState["abLoop"] }) => patch({ abLoop: req }),
  player_stop: close,
  player_screenshot: () => {
    notice("Screenshots are saved in the app, not in this demo.");
    return unanswered;
  },
  player_mpv_command: onlyInApp("mpv commands work"),
  player_set_sleep_timer: ({ req }: { req: SleepRequest }) => setSleep(req),

  tracks_select: ({ kind, id }: { kind: TrackSlot; id: number | null }) =>
    patch({ selected: { ...state.selected, [kind]: id } }),
  tracks_add_external: ({ path, select }: { path: string; select: boolean }) =>
    addSubtitles(path, select),
  tracks_remove_external: ({ id }: { id: number }) => {
    playing?.subtitles.splice(id - 1, 1);
    const tracks = state.tracks.filter((t) => t.kind !== "sub");
    patch({
      tracks: [...tracks, ...(playing ? subtitleTracks(playing) : [])],
      selected: { ...state.selected, sub: playing?.subtitles.length ? 1 : null, sub2: null },
    });
  },

  audio_set_delay: ({ ms }: { ms: number }) => set({ audioDelayMs: ms }),
  audio_set_device: later,
  audio_set_eq: ({ eq }: { eq: EqState }) => set({ eq }),
  audio_set_normalize: ({ enabled }: { enabled: boolean }) => setConfig("audio.normalize", enabled),
  eq_presets_list: () => eqPresets,
  eq_preset_save: ({ preset }: { preset: EqPreset }) => void eqPresets.push(preset),
  eq_preset_delete: ({ id }: { id: string }) =>
    void eqPresets.splice(eqPresets.findIndex((p) => p.id === id) >>> 0, 1),

  sub_set_delay: ({ ms }: { ms: number }) => patch({ subDelayMs: ms }),
  sub_set_visible: ({ visible }: { visible: boolean }) => patch({ subVisible: visible }),
  sub_set_style: ({ patch: style }: { patch: Partial<SubStyle> }) =>
    patch({ subStyle: { ...state.subStyle, ...style } }),
  sub_step: ({ direction }: { direction: number }) => {
    const time = video.currentTime - state.subDelayMs / 1000;
    const starts = cuesOf(state.selected.sub).map((cue) => cue.start);
    const to =
      direction > 0
        ? starts.find((s) => s > time)
        : starts.findLast(
            (s) => s < time - 0.05 && !(textAt(state.selected.sub, time) && s > time),
          );
    if (to !== undefined) patch({ subDelayMs: Math.round((video.currentTime - to) * 1000) });
  },
  sub_get_cues: ({ trackId, from, to }: { trackId: number; from: number; to: number }) => ({
    cues: cuesOf(trackId).filter((cue) => cue.end > from && cue.start < to),
    coverage: "full",
    text: true,
  }),
  sub_automatch: () => {
    notice("In the app this finds the subtitle files for a whole folder at once.");
    return null;
  },
  fonts_list: () => [
    "Arial",
    "Courier New",
    "Georgia",
    "Times New Roman",
    "Trebuchet MS",
    "Verdana",
  ],

  bookmark_list: ({ mediaKey }: { mediaKey: string }) =>
    bookmarks.filter((b) => b.mediaKey === mediaKey).toSorted((a, b) => a.position - b.position),
  bookmark_add: ({ position, label }: { position: number | null; label: string | null }) => {
    const mediaKey = state.media?.key ?? "";
    const count = bookmarks.filter((b) => b.mediaKey === mediaKey).length;
    const bookmark: Bookmark = {
      id: nextId++,
      mediaKey,
      position: position ?? video.currentTime,
      label: label ?? `Bookmark ${count + 1}`,
      createdAt: now(),
    };
    bookmarks.push(bookmark);
    bookmarksChanged();
    return bookmark;
  },
  bookmark_update: ({ id, label, position }: Partial<Bookmark>) => {
    const bookmark = bookmarks.find((b) => b.id === id);
    if (bookmark)
      Object.assign(bookmark, label != null && { label }, position != null && { position });
    bookmarksChanged();
  },
  bookmark_remove: ({ id }: { id: number }) => {
    bookmarks.splice(bookmarks.findIndex((b) => b.id === id) >>> 0, 1);
    bookmarksChanged();
  },

  preset_list: () =>
    [...presets.values()].map(({ id, name, enabled, priority, match, ...sections }) => ({
      id,
      name,
      enabled,
      priority,
      matchType: match.type,
      matchValue: match.series ?? match.path ?? match.glob ?? "",
      sections: ["audio", "subtitles", "video", "playback"].filter((s) => s in sections),
    })),
  preset_get: ({ id }: { id: string }) => structuredClone(presets.get(id)),
  preset_save: ({ preset }: { preset: Preset }) => {
    presets.set(preset.id, preset);
    presetsChanged();
    if (playing && preset.enabled && matches(preset.match, playing)) {
      apply(preset);
      settle();
    }
  },
  preset_delete: ({ id }: { id: string }) => {
    presets.delete(id);
    presetsChanged();
    patch({ appliedPresets: state.appliedPresets.filter((p) => p !== id) });
  },
  preset_capture_current: (request: { name: string; match: PresetMatch; sections: string[] }) => ({
    schema: 1,
    id: request.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "preset",
    name: request.name,
    enabled: true,
    priority: 0,
    match: request.match,
    ...withoutEmpty(captured(), request.sections),
  }),
  preset_update_current: () => {
    const preset = presets.get(state.appliedPresets.at(-1) ?? "");
    if (!preset) return "";
    const { schema, id, name, enabled, priority, match } = preset;
    const all = withoutEmpty(captured(), ["audio", "subtitles", "video", "playback"]);
    presets.set(id, { schema, id, name, enabled, priority, match, ...all });
    presetsChanged();
    settle();
    return id;
  },
  preset_apply: ({ id }: { id: string }) => {
    const preset = presets.get(id);
    if (preset) apply(preset);
    settle();
  },
  preset_detach: () => {
    Object.assign(state, fresh(), { appliedPresets: [] });
    settle();
  },
  preset_matches_for: () => [],
  preset_reveal: onlyInApp("Showing a file in its folder works"),

  queue_snapshot: () => structuredClone(queue),
  queue_add: ({ sources, at }: { sources: string[]; at: number | null }) => {
    queue.items.splice(at ?? queue.items.length, 0, ...expand(sources).map(toItem));
    if (!queue.currentId) load(queue.items[0]);
    else queueChanged();
  },
  queue_remove: ({ ids }: { ids: string[] }) => {
    queue.items = queue.items.filter((item) => !ids.includes(item.id));
    queueChanged();
  },
  queue_move: ({ ids, toIndex }: { ids: string[]; toIndex: number }) => {
    const moving = queue.items.filter((item) => ids.includes(item.id));
    queue.items = queue.items.filter((item) => !ids.includes(item.id));
    queue.items.splice(toIndex, 0, ...moving);
    queueChanged();
  },
  queue_clear: ({ keepCurrent }: { keepCurrent: boolean }) => {
    queue.items = queue.items.filter((item) => keepCurrent && item.id === queue.currentId);
    if (queue.items.length > 0) queueChanged();
    else close();
  },
  queue_play: ({ id }: { id: string }) => load(queue.items.find((item) => item.id === id)),
  queue_next: () => {
    const next = neighbour(1);
    if (next) load(next);
  },
  queue_prev: () => {
    const previous = neighbour(-1);
    if (video.currentTime > 3 || !previous) seek(0);
    else load(previous);
  },
  queue_set_repeat: ({ mode }: { mode: QueueState["repeat"] }) => {
    queue.repeat = mode;
    queueChanged();
  },
  queue_set_shuffle: ({ enabled }: { enabled: boolean }) => {
    queue.shuffle = enabled;
    queueChanged();
  },
  queue_set_stop_after_current: ({ enabled }: { enabled: boolean }) => {
    queue.stopAfterCurrent = enabled;
    queueChanged();
  },
  queue_save_as_playlist: ({ name }: { name: string }) => {
    const items = queue.items.map(({ source, title, mediaKey, duration }) => ({
      source,
      title,
      mediaKey,
      duration,
    }));
    const at = new Date().toISOString();
    playlists.set(name, { schema: 1, id: name, name, createdAt: at, updatedAt: at, items });
    return name;
  },

  library_recent: () =>
    [...new Set(history)].flatMap((source) => {
      const media = shelf.get(source);
      if (!media) return [];
      const { duration, position, finished, title } = asLibrary(media);
      const entry = { mediaKey: media.key, source, title, duration, finished };
      return [{ ...entry, position: position ?? 0, lastPlayedAt: now() }];
    }),
  library_clear_history: () => void history.splice(0),
  library_folders: () => [],
  library_add_folder: onlyInApp("Adding folders works"),
  library_remove_folder: later,
  library_rescan: later,
  library_query: ({ query }: { query: LibraryQuery }) => library(query),
  library_browse: ({ path }: { path: string }) => ({ path, parent: null, dirs: [], files: [] }),

  playlist_list: () =>
    [...playlists.values()].map(({ id, name, items, updatedAt }) => ({
      id,
      name,
      count: items.length,
      duration: items.reduce((sum, item) => sum + (item.duration ?? 0), 0),
      updatedAt,
    })),
  playlist_get: ({ id }: { id: string }) => structuredClone(playlists.get(id)),
  playlist_save: ({ playlist }: { playlist: Playlist }) => {
    const id = playlist.id || playlist.name;
    playlists.set(id, { ...playlist, id });
    return id;
  },
  playlist_delete: ({ id }: { id: string }) => void playlists.delete(id),
  playlist_add_items: ({ id, sources }: { id: string; sources: string[] }) => {
    const items = expand(sources).map((source) => ({
      source,
      title: shelf.get(source)?.title ?? source,
      mediaKey: null,
      duration: null,
    }));
    playlists.get(id)?.items.push(...items);
  },
  playlist_import_m3u: onlyInApp("Playlist files work"),
  playlist_export_m3u: onlyInApp("Playlist files work"),

  streams_sources: () => [],
  streams_add_source: onlyInApp("Stream lists work"),
  streams_refresh: later,
  streams_remove_source: later,
  streams_groups: () => [],
  streams_list: () => ({ items: [], total: 0 }),

  session_ui_get: () => ({
    sidebarOpen: window.innerWidth >= 900,
    sidebarTab: "subtitles",
    queueOpen: false,
    libraryOpen: false,
  }),
  session_ui_set: () => null,

  video_set_margins: ({ req }: { req: Margins }) => setMargins(req),
  video_set_adjust: ({ patch: change }: { patch: Partial<VideoAdjust> }) =>
    set({ video: { ...state.video, ...change } }),
  video_reset: () => set({ video: fresh().video }),
  video_output_transfer: () => null,
  shaders_list: () => [],
  inspector_subscribe: ({ enabled }: { enabled: boolean }) => {
    clearInterval(inspecting);
    if (!enabled) return;
    inspect();
    inspecting = window.setInterval(inspect, 500);
  },

  updates_status: () => updates,
  updates_check: () => {
    notice("In the app this asks GitHub for the latest version. The demo never needs an update.");
    return updates;
  },
  updates_open_page: () => void window.open(LATEST, "_blank", "noopener"),

  ytdlp_status: () => ({ source: null, version: null, canInstall: false }),
  ytdlp_install: onlyInApp("yt-dlp is used"),
  ytdlp_cancel: () => null,
  ytdlp_remove: () => ({ source: null, version: null, canInstall: false }),

  keybinds_get: () => keymap,
  keybinds_set: ({
    context,
    action,
    keys,
  }: {
    context: string;
    action: string;
    keys: string[];
  }) => {
    const binds = keymap.contexts[context] ?? {};
    keymap.contexts[context] = { ...binds, [action]: keys };
    keysChanged();
  },
  keybinds_reset: ({ action }: { action: string | null }) => {
    for (const [context, binds] of Object.entries(keymap.defaults)) {
      const live = keymap.contexts[context];
      if (action === null) keymap.contexts[context] = { ...binds };
      else if (live && binds[action]) live[action] = binds[action];
    }
    keysChanged();
  },
  keybinds_set_base: ({ base }: { base: string }) => {
    keymap = keymapOf(base);
    keysChanged();
  },
  keybinds_remove_custom: () => null,

  window_get_state: windowState,
  window_set_mode: ({ mode }: { mode: string }) => {
    if (mode !== "pip") return toggleFullscreen(mode === "fullscreen");
    if (document.pictureInPictureElement) return document.exitPictureInPicture();
    return video.requestPictureInPicture?.().then(() => null, later) ?? later();
  },
  window_pip_resize: () => null,
  window_pip_refit: () => null,
  window_set_always_on_top: onlyInApp("Staying on top works"),
  window_set_chrome_hidden: () => null,
  window_minimize: onlyInApp("Minimizing works"),
  window_toggle_maximize: () => toggleFullscreen(),
  window_close: closeDemo,

  config_get: () => config,
  config_set: ({ path, value }: { path: string; value: unknown }) => setConfig(path, value),
  config_defaults: () => defaults,
  config_reset: ({ path }: { path?: string }) => {
    if (!path) return;
    setConfig(
      path,
      path.split(".").reduce<unknown>((at, key) => (at as Section | undefined)?.[key], defaults),
    );
  },

  waveform_request: ({ mediaKey }: { mediaKey: string }) => ({
    status: FILM.some((media) => media.key === mediaKey) ? "ready" : "unavailable",
  }),
  waveform_get: async ({ mediaKey }: { mediaKey: string }) => {
    const wave = FILM.find((media) => media.key === mediaKey)?.wave;
    return wave ? (await fetch(wave)).arrayBuffer() : new ArrayBuffer(0);
  },
  cache_info: () => ({ bytes: 0, limitBytes: 1024 ** 3 }),
  cache_clear: () => null,
};

function setConfig(path: string, value: unknown): void {
  config = setAtPath(config, path, value);
  emit("config://changed", { path, value });
  if (path === "audio.normalize") set({ normalize: value === true });
}

/** Opens the film anew, some seconds in. Resolves once its picture is there, or never will be. */
export function openFilm(startAt: number): Promise<unknown> {
  open({ sources: FILM.map((media) => media.source), mode: "replace", startAt });
  return new Promise((done) => {
    for (const event of ["canplay", "error"]) video.addEventListener(event, done, { once: true });
    // On a slow connection the interface comes first and says that the film is still loading.
    setTimeout(done, 4000);
  });
}

/** Called once, when the interface listens. */
export function begin(startAt: number): Promise<unknown> {
  onResize(() => drawPicture(state.video));
  requestAnimationFrame(frame);
  return openFilm(startAt);
}
