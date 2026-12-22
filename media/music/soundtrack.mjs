/**
 * "Night shift": the video's own music, written for this edit and synthesised here.
 * 96 bpm, swung, D minor. One bar is 2.5 s, so cuts that sit on the timeline's bars land on the
 * downbeat. Each shot names the section that plays under it.
 */
import { writeFileSync } from "node:fs";
import { gameSound } from "./sounds.mjs";
import {
  RATE, bass, boom, brass, brushSnare, filter, guitar, hat, kick, makeRandom, pizzicato, riser, room,
  samples, snap, tremolo, vibes, woodblock,
} from "./synth.mjs";

const STEPS = 16;
/** Where the second of each pair of sixteenths falls: 0.5 is straight, 0.667 a full shuffle. */
const SWING = 0.585;

/** Four bars: Dm9, Dm6, Bb7#11, A7b9. Bass lines as [step, note, length in steps]. */
const LOOP = [
  { comp: [65, 69, 72, 76], bass: [[0, 38, 2.5], [3, 38, 1], [6, 41, 2], [8, 45, 2.5], [11, 44, 1], [12, 43, 2], [14, 41, 2]] },
  { comp: [65, 71, 74, 76], bass: [[0, 38, 2.5], [3, 38, 1], [6, 41, 1.5], [8, 43, 2], [10, 44, 1], [11, 45, 2.5], [14, 36, 2]] },
  { comp: [68, 72, 74, 76], bass: [[0, 34, 2.5], [3, 34, 1], [6, 38, 2], [8, 41, 2.5], [11, 44, 1], [12, 41, 2], [14, 38, 2]] },
  { comp: [67, 70, 73, 76], bass: [[0, 33, 2.5], [3, 33, 1], [6, 37, 2], [8, 40, 2.5], [11, 43, 1], [12, 40, 2], [14, 37, 2]] },
];
const RIFF = [
  [[0, 62, 2.5], [3, 65, 2.5], [6, 68, 1], [7, 69, 5]],
  [[2, 72, 1.7], [4, 71, 1.7], [6, 69, 1], [7, 65, 2.5], [10, 64, 1.7], [12, 62, 4]],
  [[0, 62, 2.5], [3, 65, 2.5], [6, 68, 1], [7, 70, 5]],
  [[2, 73, 1.7], [4, 70, 1.7], [6, 67, 1], [7, 64, 2.5], [10, 61, 1.7], [12, 57, 4]],
];
/** The way out, for the results: Gm9, C13, Fmaj9, Bbmaj9, A7b9. */
const PAYOFF = [
  { comp: [65, 70, 74], tune: [[0, 70, 3], [3, 74, 3], [6, 77, 6], [12, 81, 4]], bass: [[0, 43, 5], [6, 43, 2], [8, 50, 3], [11, 46, 1], [12, 45, 4]] },
  { comp: [64, 70, 74], tune: [[0, 79, 6], [6, 76, 4], [10, 74, 6]], bass: [[0, 36, 5], [6, 36, 2], [8, 43, 3], [11, 40, 1], [12, 38, 4]] },
  { comp: [64, 69, 72], tune: [[0, 76, 3], [3, 72, 3], [6, 69, 6], [12, 67, 4]], bass: [[0, 41, 5], [6, 41, 2], [8, 48, 3], [11, 45, 1], [12, 43, 4]] },
  { comp: [62, 69, 72], tune: [[0, 69, 6], [6, 74, 4], [10, 77, 6]], bass: [[0, 34, 5], [6, 34, 2], [8, 41, 3], [11, 38, 1], [12, 34, 4]] },
  { comp: [67, 70, 73], tune: [[0, 76, 4], [4, 73, 4], [8, 70, 4], [12, 67, 4]], bass: [[0, 33, 5], [6, 33, 2], [8, 40, 3], [11, 37, 1], [12, 33, 2], [14, 37, 2]] },
];

class Mixer {
  constructor(seconds) {
    this.length = samples(seconds);
    this.left = new Float32Array(this.length);
    this.right = new Float32Array(this.length);
    this.send = new Float32Array(this.length);
  }

  add(signal, time, gain, pan = 0, send = 0.1) {
    const start = Math.round(time * RATE);
    const l = gain * Math.cos(((pan + 1) * Math.PI) / 4);
    const r = gain * Math.sin(((pan + 1) * Math.PI) / 4);
    for (let i = Math.max(0, -start); i < signal.length && start + i < this.length; i += 1) {
      this.left[start + i] += signal[i] * l;
      this.right[start + i] += signal[i] * r;
      this.send[start + i] += signal[i] * gain * send;
    }
  }

  /** Both channels with the room mixed in. */
  render(roomSeconds) {
    const [wetL, wetR] = room(this.send, roomSeconds);
    for (let i = 0; i < this.length; i += 1) {
      this.left[i] += wetL[i] * 0.5;
      this.right[i] += wetR[i] * 0.5;
    }
    return [this.left, this.right];
  }
}

function compose(music, bars, barSec) {
  const random = makeRandom(96);
  const loose = (amount) => (random() * 2 - 1) * amount;
  const stepSec = barSec / STEPS;

  bars.forEach(({ section, index, count }, bar) => {
    /** Time of a step; odd sixteenths are late, and nobody is perfectly on the grid. */
    const at = (step, human = 0.004) => {
      const pair = Math.floor(step / 2) * 2;
      const inside = step - pair;
      const swung = inside < 1 ? inside * 2 * SWING : 2 * SWING + (inside - 1) * 2 * (1 - SWING);
      return Math.max(0, bar * barSec + (pair + swung) * stepSec + loose(human));
    };
    const lastBar = index === count - 1;
    const chord = LOOP[index % 4];

    const play = {
      kick: (steps, level = 1) => steps.forEach((s) => music.add(kick(), at(s, 0.001), 0.6 * level, 0, 0.02)),
      snaps: (steps = [4, 12], level = 1) =>
        steps.forEach((s) => music.add(snap(), at(s, 0.002), 0.42 * level, 0.12, 0.32)),
      snare: (steps, level = 1) => steps.forEach((s) => music.add(brushSnare(), at(s, 0.002), 0.46 * level, -0.05, 0.16)),
      hats: (steps, level = 1) =>
        steps.forEach((s) => {
          const accent = s % 4 === 2 ? 1 : 0.55;
          music.add(hat(s % 8 === 6 ? 0.11 : 0.045), at(s), 0.32 * accent * level * (1 + loose(0.15)), 0.34, 0.05);
        }),
      clock: (level = 1) => {
        for (let s = 0; s < STEPS; s += 2) {
          music.add(woodblock(s % 4 === 0 ? 1180 : 940), at(s, 0.001), 0.085 * level, s % 4 === 0 ? -0.5 : 0.5, 0.25);
        }
      },
      bass: (line, level = 1) =>
        line.forEach(([s, note, length]) => music.add(bass(note, length * stepSec * 0.94), at(s, 0.003), 0.34 * level, 0, 0.03)),
      guitar: (line, level = 1, up = 0) =>
        line.forEach(([s, note, length]) =>
          music.add(guitar(note + up, length * stepSec), at(s), 0.36 * level, -0.32, 0.3)),
      vibes: (line, level = 1, up = 0) =>
        line.forEach(([s, note, length]) => music.add(vibes(note + up, length * stepSec), at(s), 0.18 * level, 0.36, 0.34)),
      comp: (notes, steps, level = 1, length = 1.4) =>
        steps.forEach((s) =>
          notes.forEach((note, i) =>
            music.add(vibes(note, length * stepSec), at(s) + i * 0.006, 0.085 * level, 0.2 + i * 0.12, 0.34))),
      brass: (notes, steps, level = 1, length = 1.2) =>
        steps.forEach((s) =>
          notes.forEach((note, i) => music.add(brass(note, length * stepSec), at(s), 0.16 * level, -0.45 + i * 0.3, 0.3))),
      strings: (notes, level = 1, from = 0, to = STEPS) =>
        notes.forEach((note, i) =>
          music.add(tremolo(note, (to - from) * stepSec, 8 / (4 * stepSec)), at(from, 0), 0.085 * level, i % 2 ? 0.6 : -0.6, 0.35)),
      pizz: (line, level = 1) =>
        line.forEach(([s, note], i) => music.add(pizzicato(note), at(s), 0.34 * level, i % 2 ? 0.28 : -0.28, 0.35)),
    };
    const eighths = [0, 2, 4, 6, 8, 10, 12, 14];
    const all = Array.from({ length: STEPS }, (_, s) => s);

    switch (section) {
      case "title":
        music.add(boom(), at(0, 0), 0.7, 0, 0.2);
        play.brass([50, 57, 65, 68], [0], 1.1, 3);
        play.snaps([4, 12]);
        play.strings([62, 69], 0.7, 4);
        play.guitar([[7, 68, 1], [8, 69, 3]], 0.9);
        play.bass([[12, 33, 1], [13, 34, 1], [14, 35, 1], [15, 37, 1]]);
        break;

      case "belt":
        play.kick([0, 8]);
        play.snaps();
        play.hats(eighths, 0.7);
        play.bass(chord.bass);
        play.comp(chord.comp, index === 0 ? [6, 14] : [3, 6]);
        break;

      case "groove":
        play.kick(index % 2 === 0 ? [0, 7, 8] : [0, 8, 11]);
        play.snaps();
        play.hats(all);
        play.bass(chord.bass);
        play.guitar(RIFF[index % 4]);
        play.comp(chord.comp, [6, 14], 0.8);
        break;

      case "alarm": {
        // A pedal on D with the semitone above leaning on it
        play.kick([0, 4, 8, 12]);
        play.snare([4, 12]);
        play.hats(all, 1.15);
        play.bass(eighths.map((s) => [s, s === 6 || s === 14 ? 39 : 38, 1.5]), 0.95);
        play.strings(index % 2 === 0 ? [62, 69, 74] : [63, 69, 75], 1.15);
        play.brass([62, 65, 68], index % 2 === 0 ? [3, 6] : [3, 6, 11], 0.85);
        play.pizz(eighths.map((s, i) => [s + 1, [74, 77, 80, 81][(i + index) % 4]]), 0.6);
        break;
      }

      case "hit":
        // Stop time: the stamp gets the downbeat to itself
        music.add(boom(), at(0, 0), 0.75, 0, 0.25);
        play.brass([50, 57, 62, 65], [0], 1.2, 1.5);
        play.kick([0]);
        play.snaps([4, 8, 12]);
        play.guitar([[7, 68, 1], [8, 69, 3]], 0.9);
        play.bass([[12, 45, 1.5], [14, 41, 1.5]]);
        break;

      case "stalk": {
        // Tiptoe: pizzicato over a clock, the bass only marks the bar
        play.clock();
        play.snaps(index < 2 ? [12] : [4, 12], 0.75);
        play.pizz([[0, 50], [3, 53], [6, 56], [7, 57], [10, 56], [12, 53], [14, 52]].map(([s, n]) => [s, n + 12]));
        play.bass([[0, [38, 38, 34, 33][index % 4], 3], [8, [38, 41, 34, 33][index % 4], 1.5]], 0.95);
        play.strings([[62, 68], [62, 69], [62, 68], [61, 67]][index % 4], 0.4 + 0.15 * index);
        if (index >= 2) play.kick([0, 8], 0.7);
        if (index >= 2) play.hats(eighths, 0.6);
        break;
      }

      case "build": {
        play.kick(lastBar ? [0, 4, 8, 10, 12] : [0, 4, 8, 12], 0.9);
        play.clock(1.2);
        play.hats(lastBar ? all.slice(0, 14) : all);
        const climb = [62, 65, 68, 69, 71, 72, 73, 74].map((note) => note + (lastBar ? 2 : 0));
        play.pizz(climb.map((note, i) => [i * 2, note]).slice(0, lastBar ? 7 : 8), 1.05);
        play.bass(eighths.slice(0, lastBar ? 7 : 8).map((s) => [s, 33 + (lastBar ? Math.floor(s / 4) : 0), 1.5]), 0.95);
        play.strings(lastBar ? [64, 70, 73] : [62, 68], 1, 0, lastBar ? 14 : 16);
        if (lastBar) {
          play.snare([4, 6, 8, 9, 10, 11, 12, 13], 0.75);
          // Everything stops for the last eighth, then the line is crossed
          music.add(riser(barSec * 0.875), at(0, 0), 0.5, 0, 0.2);
        } else {
          play.snare([4, 12], 0.7);
        }
        break;
      }

      case "drop":
        if (index === 0) music.add(boom(), at(0, 0), 0.6, 0, 0.2);
        play.kick(index % 2 === 0 ? [0, 6, 8] : [0, 8, 11, 14]);
        play.snare([4, 12], 0.9);
        play.snaps([4, 12], 0.9);
        play.hats(all, 1.1);
        play.bass(chord.bass, 1.05);
        play.guitar(RIFF[index % 4], 1.05);
        play.vibes(RIFF[index % 4], 0.75, 12);
        play.brass(chord.comp.slice(0, 3), index % 2 === 0 ? [0, 14] : [6, 14], 0.95);
        break;

      case "ride":
        play.kick([0, 7, 8]);
        play.snaps();
        play.hats(all, 0.95);
        play.bass(chord.bass);
        play.pizz([[2, 0], [5, 1], [9, 2], [13, 1]].map(([s, i]) => [s, chord.comp[i] + 12]), 0.55);
        if (index % 2 === 1 || lastBar) play.guitar(RIFF[index % 4], 0.85);
        else play.comp(chord.comp, [3, 6, 14], 1.05);
        if (lastBar) play.snare([12, 13, 14, 15], 0.6);
        break;

      case "payoff": {
        const part = PAYOFF[index % 5];
        play.kick([0, 8], 0.9);
        play.snaps();
        play.hats(eighths, 0.8);
        play.bass(part.bass);
        play.vibes(part.tune, 1.05);
        play.comp(part.comp, [6, 14], 0.8);
        if (index >= 2) play.strings(part.comp.slice(0, 2), 0.35);
        break;
      }

      case "outro":
        if (lastBar) {
          music.add(boom(), at(0, 0), 0.7, 0, 0.25);
          play.kick([0]);
          play.brass([50, 57, 65, 72], [0], 1.05, 2);
          play.comp([62, 65, 69, 72, 76], [0], 1.5, 14);
          play.bass([[0, 38, 12]]);
          if (count === 1) play.guitar([[3, 65, 2.5], [6, 68, 1], [7, 69, 8]], 0.95);
          else music.add(snap(), at(4, 0), 0.34, 0.12, 0.5);
        } else if (index === count - 2) {
          play.snaps([4, 8, 12]);
          play.guitar(RIFF[1]);
          play.bass([[0, 38, 1.5], [14, 33, 1], [15, 37, 1]]);
          play.brass([62, 65, 69], [0], 0.9);
        } else {
          play.kick([0, 7, 8]);
          play.snaps();
          play.hats(all);
          play.bass(chord.bass);
          play.guitar(RIFF[index % 4]);
          play.brass(chord.comp.slice(0, 3), [14], 0.8);
        }
        break;

      default:
        throw new Error(`Unknown music section "${section}"`);
    }
  });
}

/** Bars of music under the shots. A bar belongs to the shot that is on screen when it starts. */
export function planBars(shots, seconds, barSec) {
  const names = Array.from({ length: Math.ceil(seconds / barSec - 1e-6) }, (_, bar) => {
    const time = bar * barSec + 0.02;
    return shots.find((shot) => time >= shot.start && time < shot.end).music;
  });
  return names.map((section, bar) => {
    let first = bar;
    while (names[first - 1] === section) first -= 1;
    let end = bar + 1;
    while (names[end] === section) end += 1;
    return { section, index: bar - first, count: end - first };
  });
}

function writeWav([left, right], path) {
  let peak = 1e-9;
  for (let i = 0; i < left.length; i += 1) peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
  const scale = (0.85 * 8_388_607) / peak;
  const data = Buffer.alloc(44 + left.length * 6);
  data.write("RIFF", 0);
  data.writeUInt32LE(data.length - 8, 4);
  data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(2, 22);
  data.writeUInt32LE(RATE, 24);
  data.writeUInt32LE(RATE * 6, 28);
  data.writeUInt16LE(6, 32);
  data.writeUInt16LE(24, 34);
  data.write("data", 36);
  data.writeUInt32LE(left.length * 6, 40);
  for (let i = 0; i < left.length; i += 1) {
    data.writeIntLE(Math.round(left[i] * scale), 44 + i * 6, 3);
    data.writeIntLE(Math.round(right[i] * scale), 47 + i * 6, 3);
  }
  writeFileSync(path, data);
}

export function renderSoundtrack({ shots, sounds, seconds, tempo }, path) {
  const barSec = (60 / tempo) * 4;
  const music = new Mixer(seconds);
  compose(music, planBars(shots, seconds, barSec), barSec);
  const [musicL, musicR] = music.render(1.3);

  const effects = new Mixer(seconds);
  const duck = new Float32Array(effects.length).fill(1);
  for (const { name, at } of sounds) {
    const recording = gameSound(name);
    effects.add(recording, at, 1.1, 0, 0.18);
    // The music steps back a little for as long as the sound lasts
    const start = Math.round(at * RATE);
    const hold = recording.length;
    const fade = samples(0.12);
    for (let i = 0; i < hold + fade && start + i < duck.length; i += 1) {
      const depth = Math.min(1, i / 480) * (i < hold ? 1 : 1 - (i - hold) / fade);
      duck[start + i] = Math.min(duck[start + i], 1 - 0.28 * depth);
    }
  }
  const [fxL, fxR] = effects.render(0.7);

  const left = new Float32Array(music.length);
  const right = new Float32Array(music.length);
  for (let i = 0; i < left.length; i += 1) {
    left[i] = musicL[i] * duck[i] + fxL[i];
    right[i] = musicR[i] * duck[i] + fxR[i];
  }
  filter(left, "highpass", 32);
  filter(right, "highpass", 32);

  // Glue: a slow 2:1 compressor on both channels together, then a soft ceiling
  const threshold = 0.2;
  const up = Math.exp(-1 / (0.012 * RATE));
  const down = Math.exp(-1 / (0.18 * RATE));
  const tail = samples(0.35);
  let level = 0;
  for (let i = 0; i < left.length; i += 1) {
    const loud = Math.max(Math.abs(left[i]), Math.abs(right[i]));
    const pull = loud > level ? up : down;
    level = pull * level + (1 - pull) * loud;
    const gain = 1.35 * (level > threshold ? Math.sqrt(threshold / level) : 1);
    const fadeOut = Math.min(1, (left.length - i) / tail);
    left[i] = Math.tanh(left[i] * gain) * fadeOut;
    right[i] = Math.tanh(right[i] * gain) * fadeOut;
  }
  writeWav([left, right], path);
}
