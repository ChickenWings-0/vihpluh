import { describe, expect, it } from "vitest";
import type { YtdlpStatus } from "@/ipc/bindings/YtdlpStatus";
import { ytdlpDetail, ytdlpHeadline } from "./ytdlp";

const status = (patch: Partial<YtdlpStatus>): YtdlpStatus => ({
  source: "own",
  version: "2026.12.12",
  newer: null,
  canDownload: true,
  ...patch,
});

describe("yt-dlp wording", () => {
  it("says what is missing and how to get it", () => {
    const none = status({ source: null, version: null });
    expect(ytdlpHeadline(none)).toBe("yt-dlp isn't installed");
    expect(ytdlpDetail(none)).toContain("About 70 MB");
    expect(ytdlpDetail({ ...none, canDownload: false })).toContain("package manager");
  });

  it("names the version in use, and a newer one only for vihpluh's own copy", () => {
    expect(ytdlpHeadline(status({}))).toBe("yt-dlp 2026.12.12");
    expect(ytdlpDetail(status({}))).toBe("Downloaded by vihpluh.");
    expect(ytdlpDetail(status({ newer: "2027.1.5" }))).toContain("2027.1.5 is available");
    const system = status({ source: "system", version: null });
    expect(ytdlpHeadline(system)).toBe("yt-dlp");
    expect(ytdlpDetail(system)).toContain("Found on this computer");
  });
});
