/**
 * Stands in for `src/ipc/transport.ts` when the interface is built for the website: the same
 * exports, answered by a small core in the page instead of the Rust one (see vite.config.ts).
 */
import type { AppError } from "@/ipc/bindings/AppError";
import { commands, on, preview, register } from "./core";

export type Unlisten = () => void;

export function isAppError(value: unknown): value is AppError {
  return typeof value === "object" && value !== null && "code" in value && "message" in value;
}

export async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const run = commands[command];
  if (!run) throw { code: "unsupported", message: `The demo has no ${command}.` };
  return run((args ?? {}) as never) as Promise<T>;
}

export const listen = <T>(event: string, handler: (payload: T) => void): Unlisten =>
  on(event, handler as (payload: unknown) => void);

// ── Window ──────────────────────────────────────────────────────────────────────────────────

export type ResizeEdge =
  | "East"
  | "North"
  | "NorthEast"
  | "NorthWest"
  | "South"
  | "SouthEast"
  | "SouthWest"
  | "West";

export const startWindowDrag = async () => {};
export const startWindowResize = async (_edge: ResizeEdge) => {};

export type DropEvent =
  | { type: "enter" | "over"; x: number; y: number }
  | { type: "drop"; x: number; y: number; paths: string[] }
  | { type: "leave" };

/** Files dropped into the demo play straight from the visitor's disk; nothing is uploaded. */
export function onFileDrop(handler: (event: DropEvent) => void): Unlisten {
  const stop = new AbortController();
  const listen = <K extends "dragover" | "dragleave" | "drop">(
    type: K,
    run: (event: DragEvent) => void,
  ) =>
    window.addEventListener(
      type,
      (event) => {
        if (!event.dataTransfer?.types.includes("Files")) return;
        event.preventDefault();
        run(event);
      },
      { signal: stop.signal },
    );
  listen("dragover", (e) => handler({ type: "over", x: e.clientX, y: e.clientY }));
  listen("dragleave", (e) => {
    if (e.relatedTarget === null) handler({ type: "leave" });
  });
  listen("drop", (e) => {
    const paths = register(e.dataTransfer?.files ?? []);
    handler({ type: "drop", x: e.clientX, y: e.clientY, paths });
  });
  return () => stop.abort();
}

export const thumbUrl = (mediaKey: string, step: number, bucket: number): string =>
  preview(mediaKey, step * bucket);
