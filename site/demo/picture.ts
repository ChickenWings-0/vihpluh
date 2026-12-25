/**
 * The picture under the interface: the video element, laid out and coloured the way mpv would,
 * and the subtitles drawn over it.
 */
import type { Margins } from "@/ipc/bindings/Margins";
import type { SubStyle } from "@/ipc/bindings/SubStyle";
import type { VideoAdjust } from "@/ipc/bindings/VideoAdjust";

const host = document.createElement("div");
export const video = document.createElement("video");
const lines = document.createElement("div");
const upper = document.createElement("div");
const late = document.createElement("p");

host.className = "picture";
lines.className = "subtitle";
upper.className = "subtitle subtitle-upper";
late.className = "late";
late.textContent = "Loading the film…";
video.playsInline = true;
video.preload = "auto";
host.append(video, lines, upper, late);
host.insertAdjacentHTML(
  "beforeend",
  `<svg width="0" height="0" aria-hidden="true"><filter id="gamma" color-interpolation-filters="sRGB">
    <feComponentTransfer>${["R", "G", "B"].map((c) => `<feFunc${c} type="gamma"/>`).join("")}</feComponentTransfer>
  </filter></svg>`,
);
document.body.prepend(host);

const waits = (yes: boolean) => () => host.toggleAttribute("data-waits", yes);
for (const event of ["loadstart", "waiting"]) video.addEventListener(event, waits(true));
for (const event of ["canplay", "error"]) video.addEventListener(event, waits(false));

export function setMargins(m: Margins): void {
  host.style.inset = [m.top, m.right, m.bottom, m.left].map((part) => `${part * 100}%`).join(" ");
}

/** Width divided by height, for the names the interface uses ("16:9", "2.39"). */
function namedAspect(name: string): number | null {
  const [w, h = "1"] = name.split(":");
  const ratio = Number(w) / Number(h);
  return Number.isFinite(ratio) && ratio > 0 ? ratio : null;
}

export function drawPicture(v: VideoAdjust): void {
  const turned = v.rotate % 180 !== 0;
  const [width, height] = turned
    ? [host.clientHeight, host.clientWidth]
    : [host.clientWidth, host.clientHeight];
  const natural = video.videoWidth / video.videoHeight || 16 / 9;
  const aspect = v.aspect === "stretch" ? width / height : (namedAspect(v.aspect) ?? natural);
  const w = (v.aspect === "fill" ? Math.max : Math.min)(width, height * aspect);
  const h = w / aspect;
  const scale = 2 ** v.zoom;
  Object.assign(video.style, {
    width: `${w}px`,
    height: `${h}px`,
    translate: `calc(-50% + ${v.panX * w * scale}px) calc(-50% + ${v.panY * h * scale}px)`,
    rotate: `${v.rotate}deg`,
    scale: `${v.flipH ? -scale : scale} ${v.flipV ? -scale : scale}`,
    filter: [
      v.gamma !== 0 && "url(#gamma)",
      v.brightness !== 0 && `brightness(${1 + v.brightness / 100})`,
      v.contrast !== 0 && `contrast(${1 + v.contrast / 100})`,
      v.saturation !== 0 && `saturate(${1 + v.saturation / 100})`,
      v.hue !== 0 && `hue-rotate(${v.hue * 1.8}deg)`,
    ]
      .filter(Boolean)
      .join(" "),
  });
  for (const part of host.querySelectorAll("filter *[type]")) {
    part.setAttribute("exponent", String(8 ** (-v.gamma / 100)));
  }
}

export function drawSubtitles(first: string, second: string, style: SubStyle): void {
  // mpv sizes text for a window 720 units high.
  const unit = host.clientHeight / 720;
  const size = style.size * style.scale * unit;
  const css = {
    fontFamily: `"${style.font}", sans-serif`,
    fontSize: `${size}px`,
    fontWeight: style.bold ? "700" : "400",
    color: style.color,
    webkitTextStroke: `${2 * style.outlineSize * unit}px ${style.outlineColor}`,
    textShadow: style.shadowOffset
      ? `${style.shadowOffset * unit}px ${style.shadowOffset * unit}px 0 #000`
      : "none",
  };
  for (const [box, text] of [
    [lines, first],
    [upper, second],
  ] as const) {
    if (box.textContent !== text) {
      box.replaceChildren();
      if (text) box.append(Object.assign(document.createElement("span"), { textContent: text }));
    }
    Object.assign(box.style, css);
    const span = box.firstElementChild as HTMLElement | null;
    if (span) span.style.background = style.background === "box" ? style.backgroundColor : "none";
  }
  lines.style.bottom = `${style.marginY * unit + ((100 - style.position) / 100) * host.clientHeight}px`;
  upper.style.top = `${style.marginY * unit}px`;
}

export const onResize = (run: () => void) => new ResizeObserver(run).observe(host);

/** A still of any moment of a file, for the seek bar's previews. */
export function stills(url: string): (time: number) => Promise<string> {
  const source = Object.assign(document.createElement("video"), { src: url, muted: true });
  const canvas = document.createElement("canvas");
  let queue = Promise.resolve("");
  return (time) => {
    queue = queue.then(
      () =>
        new Promise((done) => {
          source.addEventListener(
            "seeked",
            () => {
              canvas.width = 240;
              canvas.height = Math.round((240 * source.videoHeight) / source.videoWidth) || 1;
              canvas.getContext("2d")?.drawImage(source, 0, 0, canvas.width, canvas.height);
              done(canvas.toDataURL("image/jpeg", 0.7));
            },
            { once: true },
          );
          source.currentTime = time;
        }),
    );
    return queue;
  };
}
