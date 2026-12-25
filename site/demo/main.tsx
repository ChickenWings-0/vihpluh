import { createRoot } from "react-dom/client";
import { App } from "@/App";
import { dispatch, getAction } from "@/actions";
import "./demo.css";
import { begin, openFilm } from "./core";
import { invoke } from "./transport";

// In the app the wheel over the picture is the volume. Here it scrolls the page around the demo.
window.addEventListener(
  "wheel",
  (event) => {
    const overPicture = (event.target as Element).matches("[aria-hidden=true].absolute.inset-0");
    if (overPicture && !document.fullscreenElement) event.stopPropagation();
  },
  { capture: true },
);

/** What the page's buttons ask for. */
export interface Setup {
  /** Opens the film anew at this second. */
  at?: number;
  /** Commands of the core ("sub_set_delay") and actions ("ui.show_shortcuts"). */
  steps?: [name: string, args?: Record<string, unknown>][];
  /** Scrolls the panel to the control with this name. */
  show?: string;
}

async function setUp({ at, steps = [], show }: Setup): Promise<void> {
  if (at !== undefined) await openFilm(at);
  for (const [name, args] of steps) {
    if (!name.includes(".")) void invoke(name, args);
    // What is on already stays on: most of these are switches.
    else if (!getAction(name)?.isOn?.()) void dispatch(name, { trigger: "button", args });
  }
  // The panel has to be there first.
  await new Promise((done) => setTimeout(done, 300));
  document.querySelector(`[aria-label="${show}"]`)?.scrollIntoView({ block: "nearest" });
}

window.addEventListener("message", ({ origin, data }: MessageEvent<Setup | string>) => {
  if (origin === window.location.origin && typeof data === "object") void setUp(data);
});

const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
// The page starts it where its still picture was taken: ./demo/#49
void begin(Number(window.location.hash.slice(1)) || 0).then(() => {
  window.parent.postMessage("demo-ready", window.location.origin);
});
