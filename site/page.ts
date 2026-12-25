/** The page around the demo: its bar, the demo's window, the clips, and copying. */
import type { Setup } from "./demo/main";

const all = <T extends HTMLElement>(selector: string) => [
  ...document.querySelectorAll<T>(selector),
];
const still = window.matchMedia("(prefers-reduced-motion: reduce)");

// ── The bar shows how far each section has been read ────────────────────────────────────────

const chapters = all<HTMLAnchorElement>(".chapter").flatMap((link) => {
  const section = document.querySelector<HTMLElement>(link.hash);
  return section ? [{ link, section }] : [];
});

const bar = document.querySelector<HTMLElement>(".bar");

function followReading(): void {
  const room = document.documentElement.scrollHeight - window.innerHeight;
  // The playhead starts at the window's top edge and reaches its bottom edge with the page's end.
  const at = window.scrollY + window.innerHeight * Math.min(1, window.scrollY / Math.max(1, room));
  let current = chapters[0];
  for (const chapter of chapters) {
    const top = chapter.section.offsetTop;
    const played = Math.min(1, Math.max(0, (at - top) / chapter.section.offsetHeight));
    chapter.link.style.setProperty("--played", played.toFixed(3));
    if (at >= top) current = chapter;
  }
  for (const { link } of chapters) {
    if (link === current?.link) link.setAttribute("aria-current", "true");
    else link.removeAttribute("aria-current");
  }
  // Phones show one line for the whole page.
  bar?.style.setProperty("--read", (at / document.documentElement.scrollHeight).toFixed(3));
}

let due = false;
const readLater = () => {
  if (due) return;
  due = true;
  requestAnimationFrame(() => {
    due = false;
    followReading();
  });
};
window.addEventListener("scroll", readLater, { passive: true });
window.addEventListener("resize", readLater);
followReading();

// ── The demo ────────────────────────────────────────────────────────────────────────────────

/** Where the still picture was taken, in seconds. */
const STILL_AT = 49;

/** What the buttons under the demo set up. */
const TRIES: Record<string, Setup> = {
  subtitles: { at: 2.6, steps: [["ui.sidebar_subtitles"], ["sub_set_delay", { ms: 1700 }]] },
  voices: {
    at: 23.5,
    steps: [["ui.sidebar_audio"], ["audio.toggle_equalizer"]],
    show: "Electronic preset",
  },
  series: {
    at: 24,
    steps: [["ui.sidebar_subtitles"], ["sub_set_style", { patch: { color: "#FFD84D" } }]],
  },
  keys: { steps: [["ui.show_shortcuts"]] },
};

const stage = document.getElementById("stage");
const hint = document.getElementById("hint");
let demo: HTMLIFrameElement | null = null;
/** What was asked for before the demo was ready. */
let waiting: Setup = {};

function show(setup: Setup): void {
  if (!stage) return;
  if (!demo) {
    demo = document.createElement("iframe");
    demo.title = "vihpluh, playing a film";
    demo.allow = "autoplay; fullscreen; picture-in-picture";
    demo.src = `./demo/#${setup.at ?? STILL_AT}`;
    stage.dataset.live = "";
    stage.append(demo);
    // It opens the film there by itself.
    waiting = { ...setup, at: undefined };
  } else if ("ready" in demo.dataset) {
    demo.contentWindow?.postMessage(setup, window.location.origin);
  } else {
    waiting = setup;
  }
  demo.focus({ preventScroll: true });
  stage.scrollIntoView({ behavior: still.matches ? "auto" : "smooth" });
}

window.addEventListener("message", ({ source, data }) => {
  if (!demo || source !== demo.contentWindow) return;
  if (data === "demo-ready") {
    demo.dataset.ready = "";
    demo.contentWindow?.postMessage(waiting, window.location.origin);
    demo.focus({ preventScroll: true });
  } else if (data === "close-demo") {
    demo.remove();
    demo = null;
    delete stage?.dataset.live;
    stage?.querySelector("a")?.focus({ preventScroll: true });
  }
});

for (const link of all<HTMLAnchorElement>("[data-start]")) {
  link.addEventListener("click", (event) => {
    // With Ctrl or the like it opens in a tab of its own.
    if (event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    show({});
  });
}
for (const button of all("[data-try]")) {
  button.addEventListener("click", () => {
    // What to do now belongs right under the demo.
    if (hint) hint.innerHTML = button.nextElementSibling?.innerHTML ?? "";
    show(TRIES[button.dataset.try ?? ""] ?? {});
  });
}

// ── The clips play while they are in view, unless paused or motion is unwanted ──────────────

const paused = new WeakSet<HTMLVideoElement>();
const inView = new IntersectionObserver(
  (entries) => {
    for (const { target, isIntersecting } of entries) {
      const clip = target as HTMLVideoElement;
      if (!isIntersecting) clip.pause();
      else if (!paused.has(clip) && !still.matches) clip.play().catch(() => {});
    }
  },
  { threshold: 0.4 },
);

for (const clip of all<HTMLVideoElement>(".feature video")) {
  const button = clip.parentElement?.querySelector("button");
  if (!button) continue;
  const label = () => {
    button.textContent = clip.paused ? "Play" : "Pause";
  };
  clip.addEventListener("play", label);
  clip.addEventListener("pause", label);
  const toggle = () => {
    if (clip.paused) {
      paused.delete(clip);
      clip.play().catch(() => {});
    } else {
      paused.add(clip);
      clip.pause();
    }
  };
  button.addEventListener("click", toggle);
  clip.addEventListener("click", toggle);
  inView.observe(clip);
}

// ── Copying, sharing, and what to expect after a download ───────────────────────────────────

/** Says so on the button for a moment. */
async function copy(text: string, button: HTMLElement): Promise<void> {
  // Its own words, also when it is clicked again before they are back.
  button.dataset.label ??= button.textContent ?? "";
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = "Copied";
  } catch {
    button.textContent = "Copy it by hand";
  }
  setTimeout(() => {
    button.textContent = button.dataset.label ?? "";
  }, 2000);
}

for (const button of all("[data-copy]")) {
  const text = document.getElementById(button.dataset.copy ?? "")?.textContent ?? "";
  button.addEventListener("click", () => void copy(text.trim().replace(/\s+/g, " "), button));
}

for (const button of all("[data-share]")) {
  button.addEventListener("click", () => {
    const url = document.querySelector<HTMLLinkElement>("link[rel=canonical]")?.href ?? "";
    if (navigator.share) navigator.share({ title: "vihpluh", url }).catch(() => {});
    else void copy(url, button);
  });
}

const next = document.getElementById("next");
for (const link of all("[data-download]")) {
  link.addEventListener("click", () => {
    if (next) next.hidden = false;
  });
}
next?.addEventListener("click", ({ target }) => {
  if ((target as Element).matches("a, button")) next.hidden = true;
});
