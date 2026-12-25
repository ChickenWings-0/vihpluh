import { beforeEach, describe, expect, it, vi } from "vitest";
import { useOsdStore } from "./osd";

describe("toasts", () => {
  beforeEach(() => useOsdStore.setState({ toasts: [] }));

  it("replaces a toast of the same group in place", () => {
    const { pushToast } = useOsdStore.getState();
    pushToast({ kind: "info", text: "other" });
    pushToast({ kind: "error", text: "Can't play a", group: "q" });
    pushToast({ kind: "error", text: "Can't play b", group: "q" });
    pushToast({ kind: "error", text: "Stopped after 3", group: "q" });
    expect(useOsdStore.getState().toasts.map((t) => t.text)).toEqual(["other", "Stopped after 3"]);
  });

  it("stacks ungrouped toasts up to the limit", () => {
    const { pushToast } = useOsdStore.getState();
    for (const text of ["1", "2", "3", "4"]) pushToast({ kind: "error", text });
    expect(useOsdStore.getState().toasts.map((t) => t.text)).toEqual(["2", "3", "4"]);
  });

  it("keeps a toast with a bar until it is replaced, and moves the bar in place", () => {
    vi.useFakeTimers();
    const { pushToast, setProgress } = useOsdStore.getState();
    const id = pushToast({ kind: "info", text: "Downloading…", group: "d", progress: 0 });
    vi.advanceTimersByTime(60_000);
    setProgress(id, 0.5);
    expect(useOsdStore.getState().toasts).toMatchObject([{ id, progress: 0.5 }]);
    pushToast({ kind: "success", text: "Ready", group: "d" });
    setProgress(id, 0.9);
    expect(useOsdStore.getState().toasts).toHaveLength(1);
    expect(useOsdStore.getState().toasts[0]?.progress).toBeUndefined();
    vi.advanceTimersByTime(60_000);
    expect(useOsdStore.getState().toasts).toEqual([]);
    vi.useRealTimers();
  });
});
