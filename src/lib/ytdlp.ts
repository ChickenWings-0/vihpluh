/** What Settings says about yt-dlp, the helper for links to web pages. */
import type { YtdlpStatus } from "@/ipc/bindings/YtdlpStatus";

export function ytdlpHeadline({ source, version }: YtdlpStatus): string {
  if (!source) return "yt-dlp isn't installed";
  return version ? `yt-dlp ${version}` : "yt-dlp";
}

export function ytdlpDetail({ source, newer, canDownload }: YtdlpStatus): string {
  if (source === "own") {
    return newer ? `Downloaded by vihpluh. ${newer} is available.` : "Downloaded by vihpluh.";
  }
  if (source === "system") {
    return "Found on this computer. What installed it also keeps it up to date.";
  }
  const why = "It finds the video on web pages such as YouTube.";
  return canDownload
    ? `${why} About 70 MB, from the project's own GitHub page.`
    : `${why} Install it with your package manager.`;
}
