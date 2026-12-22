/**
 * The game's own sound effects (apps/web/game/audio/sfx.ts) as offline recordings. Same recipes;
 * the pitched ones are retuned to D minor so they sit in the music.
 */
import { RATE, filter, makeRandom, samples } from "./synth.mjs";

const random = makeRandom(27);

const WAVES = {
  sine: (p) => Math.sin(2 * Math.PI * p),
  triangle: (p) => 1 - 4 * Math.abs(((p + 0.25) % 1) - 0.5),
  square: (p) => (p % 1 < 0.5 ? 1 : -1),
  sawtooth: (p) => 2 * (p % 1) - 1,
};

/** Linear attack to `peak`, then an exponential fall to silence at `end`. */
function envelope(t, attackSec, end, peak) {
  if (t < attackSec) return (peak * t) / attackSec;
  if (t >= end) return 0;
  return peak * (0.0001 / peak) ** ((t - attackSec) / (end - attackSec));
}

function tone({ wave = "sine", from, to = from, glide = 0.1, at = 0, attack = 0.008, end, peak, lowpass }) {
  const out = new Float32Array(samples(at + end));
  const start = Math.round(at * RATE);
  let phase = 0;
  for (let i = start; i < out.length; i += 1) {
    const t = (i - start) / RATE;
    phase += (from * (to / from) ** Math.min(1, t / glide)) / RATE;
    out[i] = WAVES[wave](phase) * envelope(t, attack, end, peak);
  }
  return lowpass ? filter(out, "lowpass", lowpass) : out;
}

function hiss({ type, hz, q = 0.7, end, peak, attack = 0.001 }) {
  const out = new Float32Array(samples(end));
  for (let i = 0; i < out.length; i += 1) out[i] = (random() * 2 - 1) * envelope(i / RATE, attack, end, peak);
  return filter(out, type, hz, q);
}

function layer(...parts) {
  const out = new Float32Array(Math.max(...parts.map((part) => part.length)));
  for (const part of parts) for (let i = 0; i < part.length; i += 1) out[i] += part[i];
  return out;
}

const RECIPES = {
  legendary: () =>
    layer(
      tone({ from: 110, to: 55, glide: 0.35, attack: 0.02, end: 0.42, peak: 0.32 }),
      ...[293.66, 440, 587.33, 659.25].map((hz, i) =>
        tone({
          wave: i < 2 ? "triangle" : "sawtooth", from: hz, at: i * 0.045, attack: 0.025, end: 0.9,
          peak: i < 2 ? 0.14 : 0.08, lowpass: (t) => 2800 * (900 / 2800) ** Math.min(1, t / 0.6),
        }),
      ),
    ),
  steal: () =>
    layer(...[587.33, 698.46, 880, 1174.66].map((hz, i) =>
      tone({ wave: i === 3 ? "triangle" : "sine", from: hz, at: i * 0.06, attack: 0.012, end: i === 3 ? 0.5 : 0.24, peak: 0.19 }))),
  tagged: () =>
    layer(
      tone({ wave: "triangle", from: 210, to: 62, glide: 0.11, end: 0.14, peak: 0.34 }),
      hiss({ type: "bandpass", hz: 1450, q: 1.4, end: 0.075, peak: 0.6 }),
      tone({ from: 320, to: 980, glide: 0.16, at: 0.06, attack: 0.02, end: 0.19, peak: 0.14 }),
    ),
  alarm: () =>
    layer(...[659.25, 523.25].map((hz, i) =>
      filter(
        tone({ wave: "sawtooth", from: hz, at: i * 0.3125, attack: 0.025, end: 0.3, peak: 0.3 }),
        "bandpass", i === 0 ? 1100 : 880, 2.6,
      ))),
  buy: () =>
    layer(
      tone({ wave: "triangle", from: 220, to: 95, glide: 0.07, attack: 0.006, end: 0.09, peak: 0.22 }),
      tone({ from: 880, at: 0.035, end: 0.14, peak: 0.14 }),
    ),
  place: () => tone({ wave: "triangle", from: 175, to: 68, glide: 0.095, attack: 0.007, end: 0.12, peak: 0.28 }),
  coin: () => tone({ from: 1480, to: 1960, glide: 0.045, attack: 0.006, end: 0.09, peak: 0.09 }),
  grab: () => tone({ wave: "square", from: 260, to: 420, glide: 0.055, attack: 0.007, end: 0.1, peak: 0.16, lowpass: 920 }),
  pip: () =>
    layer(...[0, 0.095].map((at) => tone({ wave: "triangle", from: 783.99, at, attack: 0.01, end: 0.075, peak: 0.14 }))),
  lock: () =>
    layer(
      tone({ wave: "triangle", from: 150, to: 52, glide: 0.12, end: 0.16, peak: 0.34 }),
      tone({ wave: "square", from: 1240, to: 640, glide: 0.055, at: 0.045, attack: 0.007, end: 0.065, peak: 0.08 }),
    ),
  unlock: () =>
    layer(
      hiss({ type: "highpass", hz: 2200, end: 0.13, peak: 0.14, attack: 0.015 }),
      tone({ wave: "triangle", from: 340, to: 160, glide: 0.09, at: 0.03, end: 0.11, peak: 0.2 }),
    ),
  bell: () =>
    layer(...[[587.33, 0.16, 1.4], [1621, 0.05, 0.7], [2437, 0.03, 0.4]].map(([hz, peak, end]) =>
      tone({ from: hz, attack: 0.003, end, peak }))),
  /** Not in the game: a roller door, slats rattling over a low rumble. */
  door: () => {
    const rumble = hiss({ type: "lowpass", hz: 170, end: 0.62, peak: 0.9, attack: 0.12 });
    const slats = Array.from({ length: 9 }, (_, i) => {
      const at = 0.62 * Math.sqrt((i + 1) / 10);
      return layer(tone({ wave: "triangle", from: 420 + (i % 3) * 70, to: 210, glide: 0.03, at, attack: 0.002, end: 0.035, peak: 0.07 }));
    });
    return layer(rumble, ...slats);
  },
};

export function gameSound(name) {
  const recipe = RECIPES[name];
  if (!recipe) throw new Error(`Unknown sound "${name}". Known: ${Object.keys(RECIPES).join(", ")}`);
  return recipe();
}
