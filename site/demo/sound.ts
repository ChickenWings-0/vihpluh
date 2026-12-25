/**
 * Sound beyond what a video element can do: the equalizer, volume above 100 %, evening out
 * loud and quiet, and audio delay. The Web Audio chain is built the first time one is used.
 */
import type { EqState } from "@/ipc/bindings/EqState";

interface Chain {
  context: AudioContext;
  input: GainNode;
  bands: BiquadFilterNode[];
  leveler: DynamicsCompressorNode;
  delay: DelayNode;
  volume: GainNode;
}

const settings = { volume: 1, muted: false, level: false, delay: 0, eq: null as EqState | null };
let chain: Chain | null = null;

/** What the browser's own volume cannot do. */
const needsChain = () =>
  settings.volume > 1 || settings.level || settings.delay > 0 || settings.eq?.enabled === true;

function build(video: HTMLVideoElement): Chain {
  const context = new AudioContext();
  const built = {
    context,
    input: context.createGain(),
    bands: Array.from({ length: 10 }, () => context.createBiquadFilter()),
    leveler: context.createDynamicsCompressor(),
    delay: context.createDelay(10),
    volume: context.createGain(),
  };
  const nodes: AudioNode[] = [
    context.createMediaElementSource(video),
    built.input,
    ...built.bands,
    built.leveler,
    built.delay,
    built.volume,
    context.destination,
  ];
  nodes.reduce((from, to) => from.connect(to));
  return built;
}

/** Bandwidth of one octave as a Q, as FFmpeg's graphic equalizer has it. */
const octaveQ = (freq: number, rate: number) => {
  const w = (2 * Math.PI * freq) / rate;
  return 1 / (2 * Math.sinh(((Math.LN2 / 2) * w) / Math.sin(w)));
};

const KIND: Record<string, BiquadFilterType> = {
  peak: "peaking",
  lowshelf: "lowshelf",
  highshelf: "highshelf",
};

export function applySound(video: HTMLVideoElement, change: Partial<typeof settings>): void {
  Object.assign(settings, change);
  if (!chain && needsChain()) chain = build(video);
  video.muted = settings.muted;
  if (!chain) {
    video.volume = settings.volume;
    return;
  }
  const { context, input, bands, leveler, delay, volume } = chain;
  void context.resume();
  video.volume = 1;
  volume.gain.value = settings.volume;
  delay.delayTime.value = settings.delay;
  leveler.threshold.value = settings.level ? -32 : 0;
  leveler.ratio.value = settings.level ? 5 : 1;
  const eq = settings.eq?.enabled ? settings.eq : null;
  input.gain.value = 10 ** ((eq?.preampDb ?? 0) / 20);
  bands.forEach((node, i) => {
    const band = eq?.bands[i];
    node.type = KIND[band?.type ?? "peak"] ?? "peaking";
    node.frequency.value = band?.freq ?? 1000;
    node.Q.value =
      band && eq?.mode !== "graphic10" ? band.q : octaveQ(band?.freq ?? 1000, context.sampleRate);
    node.gain.value = band?.gainDb ?? 0;
  });
}
