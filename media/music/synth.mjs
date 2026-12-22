/** Small offline synthesiser: every instrument returns a mono Float32Array at 48 kHz. */
export const RATE = 48_000;
const TAU = Math.PI * 2;

export const midi = (note) => 440 * 2 ** ((note - 69) / 12);
export const samples = (seconds) => Math.max(1, Math.round(seconds * RATE));

/** Seeded, so the same timeline always gives the same recording. */
export function makeRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const random = makeRandom(1911);
const noise = () => random() * 2 - 1;

/** RBJ biquad. `hz` may be a function of time for sweeps. Works in place. */
export function filter(signal, type, hz, q = 0.707, gainDb = 0) {
  const sweep = typeof hz === "function";
  let b0, b1, b2, a1, a2;
  const set = (frequency) => {
    const w = (TAU * Math.min(frequency, RATE * 0.45)) / RATE;
    const cos = Math.cos(w);
    const alpha = Math.sin(w) / (2 * q);
    let a0 = 1 + alpha;
    a1 = -2 * cos;
    a2 = 1 - alpha;
    if (type === "lowpass") [b0, b1, b2] = [(1 - cos) / 2, 1 - cos, (1 - cos) / 2];
    else if (type === "highpass") [b0, b1, b2] = [(1 + cos) / 2, -1 - cos, (1 + cos) / 2];
    else if (type === "bandpass") [b0, b1, b2] = [alpha, 0, -alpha];
    else {
      const a = 10 ** (gainDb / 40);
      [b0, b1, b2] = [1 + alpha * a, -2 * cos, 1 - alpha * a];
      a0 = 1 + alpha / a;
      a2 = 1 - alpha / a;
    }
    b0 /= a0; b1 /= a0; b2 /= a0; a1 /= a0; a2 /= a0;
  };
  set(sweep ? hz(0) : hz);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < signal.length; i += 1) {
    if (sweep && i % 32 === 0) set(hz(i / RATE));
    const x = signal[i];
    const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = x; y2 = y1; y1 = y;
    signal[i] = y;
  }
  return signal;
}

const make = (seconds, at) => {
  const out = new Float32Array(samples(seconds));
  for (let i = 0; i < out.length; i += 1) out[i] = at(i / RATE);
  return out;
};
const decay = (t, seconds) => Math.exp((-6.9 * t) / seconds);
const attack = (t, seconds) => Math.min(1, t / seconds);
/** Short fade so a note that is cut off does not click. */
function release(signal, seconds = 0.03) {
  const n = Math.min(signal.length, samples(seconds));
  for (let i = 0; i < n; i += 1) signal[signal.length - 1 - i] *= i / n;
  return signal;
}

/** Sine whose pitch falls from one frequency to another. */
function drop(from, to, fall, length, level = 1) {
  let phase = 0;
  return make(length, (t) => {
    phase += (TAU * (to + (from - to) * Math.exp(-t / fall))) / RATE;
    return level * Math.sin(phase) * decay(t, length) * attack(t, 0.002);
  });
}

function mixInto(target, source, offset = 0, gain = 1) {
  const start = Math.round(offset * RATE);
  for (let i = 0; i < source.length && start + i < target.length; i += 1) {
    target[start + i] += source[i] * gain;
  }
  return target;
}

// ---------------- Percussion ----------------

export function kick() {
  const out = drop(138, 47, 0.028, 0.34);
  mixInto(out, filter(make(0.012, (t) => noise() * decay(t, 0.012)), "lowpass", 3200), 0, 0.35);
  return out;
}

/** Two people snapping, a few milliseconds apart. */
export function snap() {
  const out = new Float32Array(samples(0.22));
  for (const [offset, hz, level] of [[0, 1850, 0.55], [0.011, 2300, 1], [0.019, 2750, 0.6]]) {
    const burst = make(0.16, (t) => noise() * decay(t, 0.1) * attack(t, 0.0008));
    mixInto(out, filter(burst, "bandpass", hz + noise() * 60, 2.6), offset, level * 3);
  }
  return out;
}

export function brushSnare() {
  const out = filter(make(0.24, (t) => noise() * decay(t, 0.2) * attack(t, 0.002)), "bandpass", 2600, 0.6);
  return mixInto(out, drop(220, 176, 0.02, 0.12, 0.5));
}

export const hat = (length = 0.05) =>
  filter(make(length, (t) => noise() * decay(t, length) * attack(t, 0.001)), "highpass", 7200, 0.8);

export const woodblock = (hz) =>
  make(0.09, (t) => (Math.sin(TAU * hz * t) + 0.5 * Math.sin(TAU * hz * 1.51 * t)) * decay(t, 0.07) * attack(t, 0.0008));

export const boom = () => drop(82, 41, 0.09, 1.5);

/** Noise that opens up towards the end of its length. */
export function riser(seconds) {
  const sweep = make(seconds, (t) => noise() * (t / seconds) ** 2.2);
  return release(filter(sweep, "bandpass", (t) => 350 * 14 ** (t / seconds), 1.6), 0.01);
}

// ---------------- Strings, plucked ----------------

/** Karplus-Strong string. `soft` is how dull the pluck is, `damp` how fast the top end dies. */
function pluck(hz, length, { sustain, damp, soft, pick = 0.13 }) {
  const period = RATE / hz;
  const whole = Math.floor(period - damp - 0.2);
  const fraction = period - damp - whole;
  const allpass = (1 - fraction) / (1 + fraction);
  const loop = 10 ** ((-3 * period) / (RATE * sustain));

  const raw = new Float32Array(whole);
  let held = 0;
  for (let i = 0; i < whole; i += 1) raw[i] = held += (noise() - held) * soft;
  const line = new Float32Array(whole);
  const comb = Math.max(1, Math.round(whole * pick));
  let peak = 1e-6;
  for (let i = 0; i < whole; i += 1) {
    line[i] = raw[i] - raw[(i + whole - comb) % whole];
    peak = Math.max(peak, Math.abs(line[i]));
  }

  const out = new Float32Array(samples(length));
  let previous = 0, apIn = 0, apOut = 0;
  for (let i = 0; i < out.length; i += 1) {
    const at = i % whole;
    const value = line[at] / peak;
    out[i] = value;
    const dull = ((1 - damp) * value + damp * previous) * loop;
    previous = value;
    apOut = allpass * (dull - apOut) + apIn;
    apIn = dull;
    line[at] = apOut * peak;
  }
  return out;
}

export function bass(note, length) {
  const hz = midi(note);
  const out = pluck(hz, length + 0.05, { sustain: 1.5, damp: 0.5, soft: 0.16, pick: 0.21 });
  filter(out, "lowpass", 1800);
  const body = make(length + 0.05, (t) =>
    (Math.sin(TAU * hz * t) + 0.5 * Math.sin(TAU * 2 * hz * t)) * decay(t, 1.3) * attack(t, 0.006));
  mixInto(out, body, 0, 0.5);
  // Harmonics keep the line audible on phone speakers, which play nothing down at 40-100 Hz
  for (let i = 0; i < out.length; i += 1) out[i] = Math.tanh(out[i] * 1.9) * 0.62;
  filter(out, "peak", 750, 0.7, 6);
  filter(out, "lowpass", 2600);
  return release(out, 0.045);
}

/** Muted electric guitar with a hot pickup. */
export function guitar(note, length) {
  const out = pluck(midi(note), length + 0.12, { sustain: 1.9, damp: 0.32, soft: 0.62 });
  for (let i = 0; i < out.length; i += 1) out[i] = Math.tanh(out[i] * 2.2) * 0.7;
  filter(out, "highpass", 190);
  filter(out, "peak", 2300, 0.9, 5);
  return release(filter(out, "lowpass", 5200), 0.09);
}

export function pizzicato(note) {
  const out = pluck(midi(note), 0.32, { sustain: 0.34, damp: 0.5, soft: 0.4, pick: 0.3 });
  filter(out, "peak", 480, 1.1, 5);
  return release(filter(out, "lowpass", 3400), 0.06);
}

// ---------------- Vibraphone, bowed strings, brass ----------------

export function vibes(note, length) {
  const hz = midi(note);
  return release(
    make(length + 0.35, (t) => {
      const wobble = 1 - 0.22 * (0.5 + 0.5 * Math.sin(TAU * 5.1 * t));
      return attack(t, 0.0025) * wobble *
        (Math.sin(TAU * hz * t) * decay(t, 2.6) +
          0.22 * Math.sin(TAU * hz * 3.98 * t) * decay(t, 0.6) +
          0.07 * Math.sin(TAU * hz * 9.7 * t) * decay(t, 0.14));
    }),
    0.3,
  );
}

/** Band-limited enough at these pitches once it has been through its lowpass. */
function saws(hz, length, spread, shape) {
  const voices = [-1, -0.35, 0.4, 1].map((side) => ({ step: (hz * 2 ** ((side * spread) / 1200)) / RATE, phase: random() }));
  return make(length, (t) => {
    let sum = 0;
    for (const voice of voices) {
      voice.phase = (voice.phase + voice.step) % 1;
      const p = voice.phase;
      let value = 2 * p - 1;
      if (p < voice.step) value -= 2 * (p / voice.step) - (p / voice.step) ** 2 - 1;
      else if (p > 1 - voice.step) {
        const q = (p - 1) / voice.step;
        value -= q * q + 2 * q + 1;
      }
      sum += value;
    }
    return (sum / 4) * shape(t);
  });
}

/** Nervous bowing: tremolo at the speed of thirty-second notes. */
export function tremolo(note, length, bowHz) {
  const out = saws(midi(note), length, 14, (t) =>
    attack(t, 0.12) * (0.45 + 0.55 * Math.abs(Math.sin(Math.PI * bowHz * t))));
  filter(out, "highpass", 170);
  return release(filter(out, "lowpass", 2100), 0.16);
}

export function brass(note, length) {
  const out = saws(midi(note), length + 0.08, 9, (t) => attack(t, 0.014) * (0.55 + 0.45 * decay(t, 0.4)));
  filter(out, "lowpass", (t) => 500 + 2700 * attack(t, 0.03) * Math.exp(-t / 0.2), 0.9);
  return release(filter(out, "highpass", 150), 0.07);
}

// ---------------- Room ----------------

/** Eight-line feedback delay network, stereo out. */
export function room(input, seconds = 1.25) {
  const sizes = [1423, 1637, 1811, 2083, 2293, 2539, 2803, 3109];
  const lines = sizes.map((size) => new Float32Array(size));
  const gains = sizes.map((size) => 10 ** ((-3 * size) / (RATE * seconds)));
  const dull = new Float32Array(8);
  const left = new Float32Array(input.length);
  const right = new Float32Array(input.length);
  const predelay = samples(0.012);
  for (let i = 0; i < input.length; i += 1) {
    let sum = 0;
    for (let k = 0; k < 8; k += 1) {
      const value = lines[k][i % sizes[k]];
      dull[k] += (value - dull[k]) * 0.42;
      sum += dull[k];
      if (k % 2) right[i] += dull[k] * (k % 4 === 1 ? 1 : -1);
      else left[i] += dull[k] * (k % 4 === 0 ? 1 : -1);
    }
    const x = i >= predelay ? input[i - predelay] : 0;
    for (let k = 0; k < 8; k += 1) lines[k][i % sizes[k]] = x + (dull[k] - sum / 4) * gains[k];
  }
  return [left, right];
}
