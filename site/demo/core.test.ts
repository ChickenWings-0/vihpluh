import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PlayerState } from "@/ipc/bindings/PlayerState";
import type { Preset } from "@/ipc/bindings/Preset";
import type { QueueState } from "@/ipc/bindings/QueueState";
import { parseCues } from "./film";
import { invoke } from "./transport";

// jsdom has no playback.
HTMLMediaElement.prototype.play = async () => {};
HTMLMediaElement.prototype.pause = () => {};
HTMLMediaElement.prototype.load = () => {};

const player = () => invoke<PlayerState>("player_snapshot");
const queue = () => invoke<QueueState>("queue_snapshot");
const loaded = () =>
  document.querySelector(".picture video")?.dispatchEvent(new Event("loadedmetadata"));

async function openFilm() {
  const { FILM } = await import("./film");
  const sources = FILM.map((media) => media.source);
  await invoke("player_open", { req: { sources, mode: "replace" } });
  loaded();
}

describe("the demo's core", () => {
  beforeEach(openFilm);

  it("answers every command the interface can send", async () => {
    const { commands } = await import("./core");
    const source = readFileSync("src/ipc/commands.ts", "utf8");
    const sent = [...source.matchAll(/invoke<[^(]*\(\s*"(\w+)"/g)].map((match) => match[1]);
    expect(sent.length).toBeGreaterThan(100);
    expect(sent.filter((name) => !commands[name ?? ""])).toEqual([]);
  });

  it("does not wait forever for a film that does not load", async () => {
    const core = await import("./core");
    vi.useFakeTimers();
    const ready = vi.fn();
    void core.openFilm(0).then(ready);
    await vi.advanceTimersByTimeAsync(3900);
    expect(ready).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(ready).toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("queues both parts and moves on", async () => {
    expect((await queue()).items.map((item) => item.title)).toEqual([
      "Sintel, part 1",
      "Sintel, part 2",
    ]);
    await invoke("queue_next");
    loaded();
    expect((await player()).media?.title).toBe("Sintel, part 2");
    expect((await queue()).canNext).toBe(false);
  });

  it("moves, repeats, and clears the queue", async () => {
    const [first, second] = (await queue()).items;
    await invoke("queue_move", { ids: [second?.id], toIndex: 0 });
    expect((await queue()).items.map((item) => item.id)).toEqual([second?.id, first?.id]);
    expect((await queue()).canNext).toBe(false);
    await invoke("queue_set_repeat", { mode: "all" });
    expect((await queue()).canNext).toBe(true);
    await invoke("queue_set_repeat", { mode: "off" });
    await invoke("queue_clear", { keepCurrent: true });
    expect((await queue()).items.map((item) => item.id)).toEqual([first?.id]);
  });

  it("carries a series preset over to the next part", async () => {
    await invoke("sub_set_delay", { ms: 350 });
    await invoke("video_set_adjust", { patch: { saturation: 20 } });
    const preset = await invoke<Preset>("preset_capture_current", {
      name: "Sintel",
      match: { type: "series", series: "sintel" },
      sections: ["subtitles", "video"],
    });
    expect(preset.subtitles).toEqual({ delay_ms: 350 });
    expect(preset.video).toEqual({ saturation: 20 });
    await invoke("preset_save", { preset });
    await invoke("queue_next");
    loaded();
    const state = await player();
    expect([state.subDelayMs, state.video.saturation]).toEqual([350, 20]);
    expect([state.appliedPresets, state.presetDirty]).toEqual([["sintel"], false]);
    await invoke("sub_set_delay", { ms: 0 });
    expect((await player()).presetDirty).toBe(true);
    await invoke("preset_delete", { id: "sintel" });
  });

  it("shows the next line now", async () => {
    await invoke("sub_step", { direction: 1 });
    expect((await player()).subDelayMs).toBe(-3700);
  });

  it("pauses when the sleep timer ends", async () => {
    vi.useFakeTimers();
    await invoke("player_set_sleep_timer", { req: { kind: "minutes", minutes: 1 } });
    vi.advanceTimersByTime(30_000);
    expect((await player()).sleep?.remaining).toBe(30);
    vi.advanceTimersByTime(30_000);
    expect((await player()).sleep).toBeNull();
    vi.useRealTimers();
  });
});

describe("parseCues", () => {
  it("reads SubRip and WebVTT, without markup", () => {
    const srt = "1\r\n00:00:01,500 --> 00:00:02,000\r\n<i>Two\r\nlines</i>\r\n\r\n2\r\nbroken\r\n";
    expect(parseCues(srt)).toEqual([{ start: 1.5, end: 2, text: "Two\nlines" }]);
    const vtt = "WEBVTT\n\n01:02.250 --> 01:03.000 align:start\nHello";
    expect(parseCues(vtt)).toEqual([{ start: 62.25, end: 63, text: "Hello" }]);
  });
});
