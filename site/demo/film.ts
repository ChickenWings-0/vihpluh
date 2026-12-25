/**
 * What the demo plays: two parts of "Sintel" (© copyright Blender Foundation | www.sintel.org,
 * CC BY 3.0). Shortened to 1:43.55–2:57.55 and 4:08.18–5:12.64 of the film, made smaller, and
 * mixed down to stereo; subtitles moved to match. Waveforms and preview pictures are made from
 * the same files.
 */
import type { Chapter } from "@/ipc/bindings/Chapter";
import type { Cue } from "@/ipc/bindings/Cue";
import type { SeriesInfo } from "@/ipc/bindings/SeriesInfo";

export interface Subtitle {
  lang: string | null;
  title: string | null;
  external: boolean;
  cues: Cue[];
}

export interface Media {
  /** Path as the interface shows it. */
  source: string;
  url: string;
  title: string;
  key: string;
  kind: "video" | "audio";
  bytes: number;
  codecs: [video: string, audio: string] | null;
  series: SeriesInfo | null;
  chapters: Chapter[];
  subtitles: Subtitle[];
  /** Address of the `.vwf` waveform, when there is one. */
  wave: string | null;
  /** Address of a picture with a still every two seconds, eight to a row. */
  stills: string | null;
}

const TIME = /(?:(\d+):)?(\d\d):(\d\d)[.,](\d{3})/g;

/** SubRip and WebVTT. Markup is dropped. */
export function parseCues(text: string): Cue[] {
  return text
    .replaceAll("\r", "")
    .split(/\n\s*\n/)
    .flatMap((block) => {
      const lines = block.split("\n");
      const at = lines.findIndex((line) => line.includes("-->"));
      const [start, end] = [...(lines[at] ?? "").matchAll(TIME)].map(
        ([, h, m, s, ms]) => Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s) + Number(ms) / 1000,
      );
      const words = lines
        .slice(at + 1)
        .join("\n")
        .replace(/<[^>]*>|\{\\[^}]*\}/g, "")
        .trim();
      return start === undefined || end === undefined || !words
        ? []
        : [{ start, end, text: words }];
    });
}

const files = import.meta.glob<string>("./subs/*.srt", {
  query: "?raw",
  import: "default",
  eager: true,
});
const LANGUAGES = { eng: "en", ger: "de", spa: "es", fre: "fr" };

export const FOLDER = "C:\\Films\\Sintel";
const media = (name: string) => `../media/${name}`;

function part(episode: number, bytes: number, chapters: [title: string, time: number][]): Media {
  const name = `part${episode}`;
  return {
    source: `${FOLDER}\\Sintel - 0${episode}.webm`,
    url: media(`${name}.webm`),
    title: `Sintel, part ${episode}`,
    key: name,
    kind: "video",
    bytes,
    codecs: ["vp9", "opus"],
    series: { key: "sintel", season: null, episode },
    chapters: chapters.map(([title, time], index) => ({ index, title, time })),
    subtitles: Object.entries(LANGUAGES).map(([lang, file]) => ({
      lang,
      title: null,
      external: false,
      cues: parseCues(files[`./subs/${name}.${file}.srt`] ?? ""),
    })),
    wave: media(`${name}.vwf`),
    stills: media(`${name}.jpg`),
  };
}

export const FILM: Media[] = [
  part(1, 3_576_920, [
    ["By the fire", 0],
    ["The city", 45.1],
  ]),
  part(2, 5_808_011, [
    ["The chase", 0],
    ["Over the roofs", 35.3],
    ["First flight", 49.1],
  ]),
];
