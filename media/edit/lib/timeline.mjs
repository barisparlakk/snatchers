/** Reads timeline.json, lays one cut out on the clock and refuses edits that would not work. */
import { existsSync, readFileSync } from "node:fs";

export const VARIANTS = ["no-market", "market"];
const TRANSITIONS = ["cut", "dissolve", "door-open", "door-close"];
const MAX_READING_SPEED = 20; // characters per second

export function loadTimeline(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function layOut(timeline, cutName, variant) {
  const cut = timeline.cuts[cutName];
  if (!cut) throw new Error(`Unknown cut "${cutName}"`);
  if (!VARIANTS.includes(variant)) throw new Error(`Unknown variant "${variant}"`);

  const problems = [];
  const beatSec = 60 / timeline.tempo;
  const onFrame = (seconds) => Math.abs(seconds * timeline.fps - Math.round(seconds * timeline.fps)) < 1e-6;
  const shots = [];
  let start = 0;

  for (const shot of cut.shots) {
    if (shot.only && shot.only !== variant) continue;
    const seconds = shot.out - shot.in;
    const transition = shot.transition ?? { type: "cut", seconds: 0 };
    const sources = shot.split ?? (shot.clip ? [shot.clip] : []);

    if (!(seconds > 0)) problems.push(`${shot.id}: "out" must be after "in"`);
    if (!onFrame(seconds)) problems.push(`${shot.id}: length is not a whole number of frames`);
    if (!shot.card && sources.length === 0) problems.push(`${shot.id}: no clip, split or card`);
    for (const name of sources) {
      if (!timeline.clips[name]) problems.push(`${shot.id}: clip "${name}" is not listed in "clips"`);
    }
    if (!TRANSITIONS.includes(transition.type)) {
      problems.push(`${shot.id}: unknown transition "${transition.type}"`);
    }
    if (shots.length === 0 && transition.type !== "cut") {
      problems.push(`${shot.id}: the first shot has nothing to transition from`);
    }
    const beats = start / beatSec;
    if (Math.abs(beats - Math.round(beats)) > 0.01) {
      console.warn(`warning: ${cutName}/${shot.id} starts off the beat (${start.toFixed(3)} s)`);
    }

    shots.push({ ...shot, sources, transition, start, seconds, end: start + seconds });
    start += seconds;
  }

  const total = start;
  const [min, max] = cut.seconds;
  if (total < min - 1e-6 || total > max + 1e-6) {
    problems.push(`${cutName} is ${total.toFixed(2)} s, it has to be ${min} to ${max} s`);
  }

  const captions = shots
    .flatMap((shot) =>
      (shot.captions ?? []).map((caption) => ({
        shot: shot.id,
        text: caption.text,
        burn: caption.burn !== false,
        start: shot.start + caption.at,
        end: shot.start + caption.until,
      })),
    )
    .sort((a, b) => a.start - b.start);
  captions.forEach((caption, i) => {
    const speed = caption.text.length / (caption.end - caption.start);
    if (!(speed > 0 && speed <= MAX_READING_SPEED)) {
      problems.push(`${caption.shot}: "${caption.text}" is on screen too briefly to read`);
    }
    if (caption.end > total) problems.push(`${caption.shot}: a caption runs past the end`);
    if (captions[i + 1] && captions[i + 1].start < caption.end) {
      problems.push(`${caption.shot}: "${caption.text}" overlaps the next caption`);
    }
  });

  const sounds = shots.flatMap((shot) =>
    (shot.sounds ?? []).map((sound) => ({ name: sound.name, at: shot.start + sound.at })),
  );

  if (problems.length > 0) throw new Error(`timeline.json:\n  ${problems.join("\n  ")}`);
  return { name: cutName, file: cut.file, variant, shots, captions, sounds, seconds: total };
}

/** Measured latency for the overlay, or null when nobody has measured it. */
export function readLatency(path) {
  if (!existsSync(path)) return null;
  const latency = JSON.parse(readFileSync(path, "utf8"));
  const { p50Ms, p95Ms, samples, route, measuredAt } = latency;
  const valid =
    p50Ms > 0 && p95Ms >= p50Ms && samples > 0 && typeof route === "string" && route !== "" &&
    !Number.isNaN(Date.parse(measuredAt));
  if (!valid) {
    throw new Error(`${path} needs p50Ms, p95Ms, samples, route and measuredAt from a real run`);
  }
  return latency;
}

const srtTime = (seconds) => {
  const ms = Math.round(seconds * 1000);
  const pad = (value, width = 2) => String(value).padStart(width, "0");
  return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
};

export function toSrt(captions) {
  return captions
    .map(({ start, end, text }, i) => `${i + 1}\n${srtTime(start)} --> ${srtTime(end)}\n${text}\n`)
    .join("\n");
}
