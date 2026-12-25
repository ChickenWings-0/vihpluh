/**
 * "Opening link…" (DESIGN_SYSTEM §11.3): a link can take many seconds to start, most of all
 * when yt-dlp looks for the video in a web page, and nothing else on screen would say so.
 * Files open too fast to need it, and so do some links: it waits a moment before it shows.
 */
import { useEffect, useState } from "react";
import { dispatch } from "@/actions";
import { Button } from "@/components/Button";
import { usePlayer } from "@/stores/player";
import { currentIsLink, useQueueStore } from "@/stores/queue";

const SHOW_AFTER_MS = 500;

export function OpeningLink() {
  const loading = usePlayer((s) => s.status) === "loading";
  const isLink = useQueueStore(currentIsLink);
  const opening = loading && isLink;
  const [late, setLate] = useState(false);

  useEffect(() => {
    if (!opening) return;
    const timer = setTimeout(() => setLate(true), SHOW_AFTER_MS);
    return () => {
      clearTimeout(timer);
      setLate(false);
    };
  }, [opening]);

  if (!opening || !late) return null;
  return (
    <div className="pointer-events-none absolute inset-0 z-(--z-osd) flex items-center justify-center p-4">
      <div className="pointer-events-auto flex w-56 max-w-full flex-col gap-3 rounded-surface bg-surface/92 p-3">
        <div className="flex items-center justify-between gap-3">
          <span role="status" className="font-semibold text-fg text-md">
            Opening link…
          </span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void dispatch("player.stop", { trigger: "button" })}
          >
            Cancel
          </Button>
        </div>
        <div aria-hidden className="waiting-bar h-1 overflow-hidden rounded-track bg-track">
          <div className="h-full w-1/3 animate-waiting bg-accent" />
        </div>
      </div>
    </div>
  );
}
