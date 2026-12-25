/** App-level actions: opening media, the update check, and quitting (KEYBINDS_AND_CONFIG §2). */
import {
  Clipboard,
  Download,
  ExternalLink,
  FileVideo,
  FolderOpen,
  Power,
  RefreshCw,
} from "lucide-react";
import {
  appPickMedia,
  appQuit,
  playerOpen,
  updatesCheck,
  updatesOpenPage,
  ytdlpCancel,
  ytdlpInstall,
} from "@/ipc/commands";
import { onYtdlpProgress } from "@/ipc/events";
import { updateHeadline } from "@/lib/updates";
import { errorMessage, reportError, type Toast, useOsdStore } from "@/stores/osd";
import { useYtdlpStore } from "@/stores/ytdlp";
import { dispatch } from "../registry";
import type { Action } from "../types";
import { cleanSource } from "./library";

/** Strips surrounding quotes and whitespace from a pasted path ("Copy as path" adds quotes). */
export function cleanPastedSource(text: string): string | null {
  const line = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  return line ? cleanSource(line) : null;
}

async function openPicked(kind: "files" | "folder") {
  const sources = await appPickMedia(kind);
  if (sources.length > 0) await playerOpen({ sources, mode: "replace" });
  return undefined;
}

/** One toast for a whole check: "Checking…" gives way to the answer. */
function updateToast(toast: Pick<Toast, "kind" | "text" | "action">) {
  useOsdStore.getState().pushToast({ ...toast, group: "updates" });
}

async function checkUpdates() {
  updateToast({ kind: "info", text: "Checking for updates…" });
  try {
    const status = await updatesCheck();
    updateToast({
      kind: status.available ? "info" : "success",
      text: updateHeadline(status),
      action: status.available
        ? {
            label: "Download page",
            run: () => void dispatch("app.open_download_page", { trigger: "button" }),
          }
        : undefined,
    });
  } catch (error) {
    updateToast({ kind: "warn", text: errorMessage(error) });
  }
}

/** Downloads or updates yt-dlp, with a bar and a way out; the core then retries the link. */
async function getYtdlp() {
  const { pushToast, setProgress, dismissToast } = useOsdStore.getState();
  const group = "ytdlp";
  useYtdlpStore.setState({ busy: true });
  const toast = pushToast({
    kind: "info",
    text: "Downloading yt-dlp…",
    group,
    progress: 0,
    action: { label: "Cancel", run: () => void ytdlpCancel().catch(reportError) },
  });
  let downloaded = false;
  const stop = onYtdlpProgress(({ done, total }) => {
    downloaded = true;
    setProgress(toast, total > 0 ? done / total : 0);
  });
  try {
    const status = await ytdlpInstall();
    if (!status) {
      dismissToast(toast);
      return;
    }
    const text = downloaded
      ? `yt-dlp ${status.version} is ready`
      : `You have the latest yt-dlp, ${status.version}`;
    pushToast({ kind: "success", text, group });
  } catch (error) {
    pushToast({ kind: "error", text: errorMessage(error), group });
  } finally {
    stop();
    useYtdlpStore.setState({ busy: false });
  }
}

export const appActions: Action[] = [
  {
    id: "app.open_file",
    label: "Open file…",
    group: "app",
    icon: FileVideo,
    run: () => openPicked("files"),
  },
  {
    id: "app.open_folder",
    label: "Open folder…",
    group: "app",
    icon: FolderOpen,
    run: () => openPicked("folder"),
  },
  {
    id: "app.paste_and_play",
    label: "Play path or URL from clipboard",
    group: "app",
    icon: Clipboard,
    run: async () => {
      let text = "";
      try {
        text = await navigator.clipboard.readText();
      } catch {
        useOsdStore
          .getState()
          .pushToast({ kind: "warn", text: "The clipboard could not be read." });
        return undefined;
      }
      const source = cleanPastedSource(text);
      if (!source) {
        useOsdStore
          .getState()
          .pushToast({ kind: "info", text: "The clipboard has no path or URL." });
        return undefined;
      }
      await playerOpen({ sources: [source], mode: "replace" });
      return undefined;
    },
  },
  {
    id: "app.check_updates",
    label: "Check for updates",
    group: "app",
    icon: RefreshCw,
    run: async ({ trigger }) => {
      // Settings has the button, and shows the answer next to it.
      if (trigger === "button") await updatesCheck();
      else await checkUpdates();
      return undefined;
    },
  },
  {
    id: "app.open_download_page",
    label: "Open the download page",
    group: "app",
    icon: ExternalLink,
    run: async () => {
      await updatesOpenPage();
      return undefined;
    },
  },
  {
    id: "app.get_ytdlp",
    label: "Download or update yt-dlp (for YouTube and other page links)",
    group: "app",
    icon: Download,
    isEnabled: () => !useYtdlpStore.getState().busy,
    run: async () => {
      await getYtdlp();
      return undefined;
    },
  },
  {
    id: "app.quit",
    label: "Quit",
    group: "app",
    icon: Power,
    run: async () => {
      await appQuit();
      return undefined;
    },
  },
];
