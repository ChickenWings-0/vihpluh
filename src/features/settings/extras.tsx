/**
 * The pages with more than settings on them: General checks for updates (KEYBINDS_AND_CONFIG
 * §5.1), Library lists the folders the library is built from (§5.8), Network looks after
 * yt-dlp (§5.9), and Performance shows the disk cache and clears it (§5.10).
 */
import { Download, FolderPlus, RefreshCw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { dispatch } from "@/actions";
import { Button } from "@/components/Button";
import { Chip, Select } from "@/components/Controls";
import { Tooltip } from "@/components/Tooltip";
import type { CacheInfo } from "@/ipc/bindings/CacheInfo";
import type { FolderKind } from "@/ipc/bindings/FolderKind";
import type { LibraryFolder } from "@/ipc/bindings/LibraryFolder";
import type { UpdateStatus } from "@/ipc/bindings/UpdateStatus";
import type { YtdlpStatus } from "@/ipc/bindings/YtdlpStatus";
import {
  appPickMedia,
  cacheClear,
  cacheInfo,
  libraryAddFolder,
  libraryFolders,
  libraryRemoveFolder,
  libraryRescan,
  updatesStatus,
  ytdlpRemove,
  ytdlpStatus,
} from "@/ipc/commands";
import { onLibraryScan } from "@/ipc/events";
import { updateDetail, updateHeadline } from "@/lib/updates";
import { ytdlpDetail, ytdlpHeadline } from "@/lib/ytdlp";
import { reportError } from "@/stores/osd";
import { useYtdlpStore } from "@/stores/ytdlp";

const KINDS: { value: FolderKind; label: string }[] = [
  { value: "video", label: "Video" },
  { value: "music", label: "Music" },
  { value: "mixed", label: "Video and music" },
];

const HEADING = "font-medium text-fg-3 text-xs uppercase tracking-[0.06em]";

export function UpdatesRow() {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => void updatesStatus().then(setStatus).catch(reportError), []);
  useEffect(load, [load]);

  const check = async () => {
    setBusy(true);
    // A failure is reported by the action; the last answer then stays.
    await dispatch("app.check_updates", { trigger: "button" });
    setBusy(false);
    load();
  };

  return (
    <section aria-label="Updates" data-updates className="flex flex-col gap-2 pt-4">
      <h4 className={`flex h-7 items-center ${HEADING}`}>Updates</h4>
      <div className="flex flex-wrap items-center gap-3">
        <div role="status" className="flex min-w-48 flex-1 flex-col gap-1">
          <span className="text-base text-fg">{status && updateHeadline(status)}</span>
          <span className="text-fg-3 text-sm">
            {busy ? "Checking…" : status && updateDetail(status)}
          </span>
        </div>
        {status?.available && (
          <Button
            variant="primary"
            keepFocus
            onClick={() => void dispatch("app.open_download_page", { trigger: "button" })}
          >
            Open download page
          </Button>
        )}
        <Button icon={RefreshCw} keepFocus disabled={busy} onClick={() => void check()}>
          Check for updates
        </Button>
      </div>
    </section>
  );
}

export function YtdlpRow() {
  const [status, setStatus] = useState<YtdlpStatus | null>(null);
  const busy = useYtdlpStore((s) => s.busy);
  // Asked again when a download ends, wherever it was started.
  useEffect(() => {
    if (!busy) ytdlpStatus().then(setStatus).catch(reportError);
  }, [busy]);
  const own = status?.source === "own";

  return (
    <section aria-label="yt-dlp" data-ytdlp className="flex flex-col gap-2 pt-4">
      <h4 className={`flex h-7 items-center ${HEADING}`}>Web page links</h4>
      <div className="flex flex-wrap items-center gap-3">
        <div role="status" className="flex min-w-48 flex-1 flex-col gap-1">
          <span className="text-base text-fg">
            {status ? ytdlpHeadline(status) : "Looking for yt-dlp…"}
          </span>
          <span className="text-fg-3 text-sm">
            {busy ? "Downloading…" : status && ytdlpDetail(status)}
          </span>
        </div>
        {own && (
          <Button
            keepFocus
            disabled={busy}
            onClick={() => void ytdlpRemove().then(setStatus).catch(reportError)}
          >
            Remove
          </Button>
        )}
        {status?.canDownload && (own || status.source === null) && (
          <Button
            variant={!own || status.newer ? "primary" : "secondary"}
            icon={own ? RefreshCw : Download}
            keepFocus
            disabled={busy}
            onClick={() => void dispatch("app.get_ytdlp", { trigger: "button" })}
          >
            {own ? "Update yt-dlp" : "Download yt-dlp"}
          </Button>
        )}
      </div>
    </section>
  );
}

export function LibraryFolders() {
  const [folders, setFolders] = useState<LibraryFolder[]>([]);
  const load = useCallback(() => void libraryFolders().then(setFolders).catch(reportError), []);
  useEffect(() => {
    load();
    return onLibraryScan((progress) => {
      if (progress.done) load();
    });
  }, [load]);

  const add = async () => {
    const [path] = await appPickMedia("folder");
    if (!path) return;
    await libraryAddFolder(path, "mixed", false);
    load();
  };

  return (
    <section aria-label="Library folders" data-folders className="flex flex-col gap-1 pt-4">
      <div className="flex h-7 items-center gap-2">
        <h4 className={`flex-1 ${HEADING}`}>Folders</h4>
        <Button
          variant="ghost"
          icon={RefreshCw}
          keepFocus
          disabled={!folders.some((f) => f.indexed)}
          onClick={() => void libraryRescan().catch(reportError)}
        >
          Rescan all
        </Button>
        <Button icon={FolderPlus} keepFocus onClick={() => void add().catch(reportError)}>
          Add folder…
        </Button>
      </div>
      {folders.length === 0 ? (
        <p className="py-4 text-base text-fg-3">
          No folders yet. Add the folders that hold your videos and music.
        </p>
      ) : (
        <ul className="flex flex-col">
          {folders.map((folder) => (
            <li
              key={folder.id}
              data-folder={folder.id}
              className="flex min-h-9 items-center gap-2 border-line border-b py-1"
            >
              <span className="selectable min-w-0 flex-1 truncate font-mono text-fg text-sm">
                {folder.path}
              </span>
              {folder.indexed ? (
                <span className="tabular shrink-0 text-fg-3 text-sm">
                  {folder.count} {folder.count === 1 ? "file" : "files"}
                </span>
              ) : (
                <Chip>shortcut only</Chip>
              )}
              <Select
                options={KINDS}
                value={folder.kind}
                label={`What ${folder.path} holds`}
                className="w-40"
                onChange={(kind) =>
                  void libraryAddFolder(folder.path, kind, folder.pinned, folder.indexed)
                    .then(load)
                    .catch(reportError)
                }
              />
              <Tooltip label="Remove from the library (files stay on disk)">
                <button
                  type="button"
                  aria-label={`Remove ${folder.path} from the library`}
                  onClick={() => void libraryRemoveFolder(folder.id).then(load).catch(reportError)}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-control text-fg-2 hover:bg-danger-soft hover:text-danger"
                >
                  <Trash2 size={16} strokeWidth={1.5} aria-hidden />
                </button>
              </Tooltip>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function CacheRow() {
  const [info, setInfo] = useState<CacheInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => void cacheInfo().then(setInfo).catch(reportError), []);
  useEffect(load, [load]);

  const clear = async () => {
    setBusy(true);
    try {
      await cacheClear();
      setInfo(await cacheInfo());
    } finally {
      setBusy(false);
    }
  };
  const used = info ? Math.min(1, info.limitBytes > 0 ? info.bytes / info.limitBytes : 0) : 0;

  return (
    <section aria-label="Disk cache" data-cache className="flex flex-col gap-2 pt-4">
      <h4 className={`flex h-7 items-center ${HEADING}`}>Disk cache</h4>
      <div className="flex items-center gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="tabular text-base text-fg">
            {info
              ? `${formatBytes(info.bytes)} of ${formatBytes(info.limitBytes)} used`
              : "Measuring…"}
          </span>
          <div className="h-1 w-full rounded-track bg-track">
            <div className="h-full rounded-track bg-accent" style={{ width: `${used * 100}%` }} />
          </div>
          <span className="text-fg-3 text-sm">
            Seek-bar thumbnails and waveforms. They are made again when needed.
          </span>
        </div>
        <Button
          keepFocus
          disabled={busy || !info || info.bytes === 0}
          onClick={() => void clear().catch(reportError)}
        >
          Clear cache
        </Button>
      </div>
    </section>
  );
}
