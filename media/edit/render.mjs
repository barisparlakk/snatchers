#!/usr/bin/env node
/**
 * Renders the demo video and the 15 s cut from timeline.json.
 *
 *   node media/edit/render.mjs [--cut demo|x15] [--variant no-market|market] [--final]
 *                              [--music-gain -10]
 *
 * Clips that are missing from media/clips are replaced by stand-ins marked PLACEHOLDER, and the
 * output file name says so. --final refuses to render with stand-ins. Voice lines in media/narration
 * are mixed in where the timeline puts them, and missing ones are left out.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { renderSoundtrack } from "../music/soundtrack.mjs";
import { openChrome } from "./lib/chrome.mjs";
import { layOut, loadTimeline, readLatency, toSrt } from "./lib/timeline.mjs";

const EDIT_DIR = dirname(fileURLToPath(import.meta.url));
const MEDIA_DIR = dirname(EDIT_DIR);
const CLIPS_DIR = join(MEDIA_DIR, "clips");
const NARRATION_DIR = join(MEDIA_DIR, "narration");
const BUILD_DIR = join(MEDIA_DIR, "build");
const WORK_DIR = join(BUILD_DIR, "work");
const CARDS = pathToFileURL(join(EDIT_DIR, "cards")).href;

/** How long each card moves before it holds still. */
const CARD_MOTION_SEC = { title: 1.7, end: 1.7, stack: 3.5 };
/** Footage kept before "in" and after "out" on every clip, for trims and transitions. */
const HANDLE_SEC = 1;
const CAPTION_FADE_SEC = 0.12;
const LOUDNESS_LUFS = -16;
/** Leaves room for the overshoot AAC adds, so the finished file stays under -1 dB. */
const TRUE_PEAK_DB = -2.5;
/** How far the music and effects step back under a voice line, and how fast. */
const NARRATION_DUCK_DB = -11;
const NARRATION_FADE_SEC = 0.25;

const { values: options } = parseArgs({
  options: {
    cut: { type: "string" },
    variant: { type: "string", default: "no-market" },
    final: { type: "boolean", default: false },
    "music-gain": { type: "string", default: "0" },
  },
});
const musicGain = Number(options["music-gain"]);
if (!Number.isFinite(musicGain) || musicGain > 0) throw new Error("--music-gain takes dB, 0 or less");

const timeline = loadTimeline(join(EDIT_DIR, "timeline.json"));
const { width, height, fps } = timeline;
const latency = readLatency(join(EDIT_DIR, "latency.json"));

/** RGB art and footage of any tagging both end up as limited-range BT.709. */
const toVideo = (format = "yuv420p") => `scale=out_color_matrix=bt709:out_range=tv,format=${format}`;
const TAG_COLOR = "setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709";
const INTERMEDIATE = ["-c:v", "libx264", "-preset", "veryfast", "-qp", "10", "-pix_fmt", "yuv420p"];

function ffmpeg(args) {
  const run = spawnSync("ffmpeg", ["-hide_banner", "-nostdin", "-y", ...args], {
    encoding: "utf8",
    maxBuffer: 1 << 28,
  });
  if (run.error) throw run.error;
  if (run.status !== 0) {
    throw new Error(`ffmpeg failed:\n${args.join(" ")}\n${run.stderr.slice(-3000)}`);
  }
  return run.stderr;
}

function clipSeconds(path) {
  const run = spawnSync(
    "ffprobe",
    ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=duration:format=duration", "-of", "json", path],
    { encoding: "utf8" },
  );
  if (run.status !== 0) throw new Error(`Cannot read ${path}:\n${run.stderr}`);
  const info = JSON.parse(run.stdout);
  return Number(info.streams[0]?.duration ?? info.format.duration);
}

function soundSeconds(path) {
  const run = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path], {
    encoding: "utf8",
  });
  if (run.status !== 0) throw new Error(`Cannot read ${path}:\n${run.stderr}`);
  return Number(run.stdout);
}

async function drawCards(chrome, cards) {
  await chrome.goto(`${CARDS}/door.html`);
  for (const card of cards) {
    const dir = join(WORK_DIR, `card-${card}`);
    mkdirSync(dir, { recursive: true });
    await chrome.evaluate(`show(${JSON.stringify({ card })})`);
    const frames = Math.round(CARD_MOTION_SEC[card] * fps);
    for (let frame = 0; frame <= frames; frame += 1) {
      await chrome.evaluate(
        `document.getAnimations().forEach((a) => { a.pause(); a.currentTime = ${(frame * 1000) / fps}; })`,
      );
      await chrome.screenshot(join(dir, `${String(frame).padStart(4, "0")}.png`));
    }
  }
}

async function drawOverlay(chrome, path, content) {
  const box = await chrome.evaluate(`show(${JSON.stringify(content)})`);
  if (box.left < width * 0.05 || box.right > width * 0.95 || box.top < height * 0.045 || box.bottom > height * 0.95) {
    throw new Error(`Runs outside the safe area: ${JSON.stringify(content)}`);
  }
  await chrome.screenshot(path);
}

/** Bright and dark bands sliding under a label: the hardest footage a caption can sit on. */
async function makePlaceholder(chrome, name, seconds) {
  const label = join(WORK_DIR, `placeholder-${name}.png`);
  const path = join(WORK_DIR, `placeholder-${name}.mp4`);
  await drawOverlay(chrome, label, {
    overlay: "placeholder",
    clip: `media/clips/${name}.mp4`,
    shows: timeline.clips[name].shows,
  });
  const bands = `color=0x26253F:s=${width}x${height}:r=${fps}:d=${seconds}`;
  ffmpeg([
    "-f", "lavfi", "-i", bands,
    "-f", "lavfi", "-i", `color=0xECE8F7:s=360x${height}:r=${fps}:d=${seconds}`,
    "-f", "lavfi", "-i", `color=0x0E9F6E:s=240x${height}:r=${fps}:d=${seconds}`,
    "-loop", "1", "-framerate", String(fps), "-t", String(seconds), "-i", label,
    "-filter_complex",
    `[0][1]overlay=x='mod(t*420,W+w)-w'[a];[a][2]overlay=x='W-mod(t*260,W+w)'[b];[3]${toVideo("yuva420p")}[l];[b][l]overlay=shortest=1,${toVideo()}`,
    ...INTERMEDIATE, path,
  ]);
  return path;
}

/** One shot at output size, with `tail` extra seconds for the transition into the next shot. */
function renderShot(shot, tail, clipPaths, path) {
  const length = shot.seconds + tail;
  const finish = `fps=${fps},tpad=stop_mode=clone:stop_duration=${length},trim=duration=${length},setpts=PTS-STARTPTS,setsar=1`;

  if (shot.card) {
    const frames = join(WORK_DIR, `card-${shot.card}`, "%04d.png");
    ffmpeg(["-framerate", String(fps), "-i", frames, "-vf", `${toVideo()},${finish}`, ...INTERMEDIATE, path]);
    return;
  }

  const inputs = shot.sources.flatMap((name) => ["-ss", String(shot.in), "-i", clipPaths.get(name)]);
  // crop: [x, y, size] as fractions of the clip, to move in closer than the game camera did
  const [x, y, size] = shot.crop ?? [0, 0, 1];
  const crop = `crop=iw*${size}:ih*${size}:iw*${x}:ih*${y}`;
  const cover = (w) =>
    `${crop},scale=${w}:${height}:force_original_aspect_ratio=increase:flags=lanczos:out_color_matrix=bt709:out_range=tv,crop=${w}:${height},format=yuv420p,${finish}`;

  let filter;
  if (shot.sources.length === 2) {
    const gap = 12;
    const half = (width - gap) / 2;
    filter = `[0:v]${cover(half)}[l];[1:v]${cover(half)}[r];[l]pad=${half + gap}:${height}:0:0:color=0x17162B[lp];[lp][r]hstack=shortest=1`;
  } else {
    filter = `[0:v]${cover(width)}`;
  }
  ffmpeg([...inputs, "-filter_complex", filter, "-an", ...INTERMEDIATE, path]);
}

/** The door slides a whole frame up (opening) or down (closing), starting slowly like a heavy one. */
function transitionFilter({ type, seconds }, offset) {
  const at = `duration=${seconds}:offset=${offset}`;
  if (type === "dissolve") return `xfade=transition=fade:${at}`;
  const plane = (input, row) =>
    `if(eq(PLANE,0),${input}0(X,${row}),if(eq(PLANE,1),${input}1(X,${row}),${input}2(X,${row})))`;
  // P runs from 1 to 0
  const expr =
    type === "door-open"
      ? `st(0,trunc(H*pow(1-P,2)));if(lt(Y,H-ld(0)),${plane("a", "Y+ld(0)")},${plane("b", "Y")})`
      : `st(0,trunc(H*pow(1-P,2)));if(lt(Y,ld(0)),${plane("b", "Y+H-ld(0)")},${plane("a", "Y")})`;
  return `xfade=transition=custom:${at}:expr='${expr}'`;
}

function masterAudio(input, output) {
  const measure = (path) => {
    const log = ffmpeg(["-i", path, "-af", "ebur128=peak=true", "-f", "null", "-"]);
    const summary = log.slice(log.lastIndexOf("Summary:"));
    return {
      lufs: Number(summary.match(/I:\s+(-?[\d.]+) LUFS/)[1]),
      peak: Number(summary.match(/Peak:\s+(-?[\d.]+) dBFS/)[1]),
    };
  };
  let gain = LOUDNESS_LUFS - measure(input).lufs;
  let result;
  // The limiter takes a little loudness away, so correct for it once
  for (let pass = 0; pass < 2; pass += 1) {
    const limit = 10 ** ((TRUE_PEAK_DB - 0.3) / 20);
    ffmpeg([
      "-i", input, "-af",
      `volume=${gain}dB,aresample=192000,alimiter=limit=${limit}:attack=3:release=80:level=0,aresample=48000`,
      "-c:a", "pcm_s24le", output,
    ]);
    result = measure(output);
    gain += LOUDNESS_LUFS - result.lufs;
  }
  return result;
}

/** The voice lines that exist, with their place in the cut. A shot names its line in "narration". */
function findNarration(shots, seconds) {
  const lines = shots.flatMap(({ narration, start }) => {
    const path = narration && join(NARRATION_DIR, `${narration}.mp3`);
    if (!path || !existsSync(path)) return [];
    return [{ name: narration, path, start, end: start + soundSeconds(path) }];
  });
  lines.forEach(({ name, end }, i) => {
    const limit = lines[i + 1]?.start ?? seconds;
    if (end > limit) throw new Error(`Narration ${name} is ${(end - limit).toFixed(2)} s too long for its place`);
  });
  return lines;
}

/** Turns the finished music down by --music-gain, and further under each voice line. */
function addNarration(music, lines, output) {
  const duck = lines
    .map(({ start, end }) => {
      const [from, to] = [start - NARRATION_FADE_SEC, end + NARRATION_FADE_SEC];
      return `min(1,max(0,min((t-${from})/${NARRATION_FADE_SEC},(${to}-t)/${NARRATION_FADE_SEC})))`;
    })
    .join("+");
  const graph = [
    `[0:a]volume='pow(10,(${musicGain}+${NARRATION_DUCK_DB}*min(1,${duck || 0}))/20)':eval=frame[m]`,
    ...lines.map(
      ({ start }, i) =>
        `[${i + 1}:a]aresample=48000,aformat=channel_layouts=stereo,loudnorm=I=${LOUDNESS_LUFS}:TP=${TRUE_PEAK_DB},aresample=48000,adelay=${Math.round(start * 1000)}:all=1[n${i}]`,
    ),
    `[m]${lines.map((_, i) => `[n${i}]`).join("")}amix=inputs=${lines.length + 1}:duration=first:normalize=0,alimiter=limit=${10 ** ((TRUE_PEAK_DB - 0.3) / 20)}:level=0[a]`,
  ];
  ffmpeg([
    "-i", music, ...lines.flatMap(({ path }) => ["-i", path]),
    "-filter_complex", graph.join(";"), "-map", "[a]", "-c:a", "pcm_s24le", output,
  ]);
}

async function renderCut(cutName, chrome) {
  const cut = layOut(timeline, cutName, options.variant);
  const { shots, captions } = cut;
  console.log(`${cutName} (${cut.variant}): ${shots.length} shots, ${cut.seconds} s`);

  // Footage
  const clipPaths = new Map();
  const placeholders = [];
  await chrome.goto(`${CARDS}/overlay.html`);
  for (const name of new Set(shots.flatMap((shot) => shot.sources))) {
    const real = join(CLIPS_DIR, `${name}.mp4`);
    const lastOut = Math.max(...shots.filter((s) => s.sources.includes(name)).map((s) => s.out));
    if (existsSync(real)) {
      const available = clipSeconds(real);
      if (available < lastOut - 0.5 / fps) {
        throw new Error(`${name}.mp4 is ${available.toFixed(2)} s, but the edit uses it up to ${lastOut} s`);
      }
      clipPaths.set(name, real);
    } else {
      placeholders.push(name);
      if (!options.final) clipPaths.set(name, await makePlaceholder(chrome, name, lastOut + HANDLE_SEC));
    }
  }
  if (options.final && placeholders.length > 0) {
    throw new Error(`Missing clips in media/clips: ${placeholders.map((n) => `${n}.mp4`).join(", ")}`);
  }

  await drawCards(chrome, new Set(shots.flatMap((shot) => shot.card ?? [])));

  // Captions and overlays, each a transparent full-frame PNG with a time window
  await chrome.goto(`${CARDS}/overlay.html`);
  const layers = [];
  for (const [i, caption] of captions.filter((c) => c.burn).entries()) {
    const path = join(WORK_DIR, `${cutName}-caption-${i}.png`);
    await drawOverlay(chrome, path, { overlay: "caption", caption: caption.text });
    layers.push({ path, start: caption.start, end: caption.end });
  }
  for (const shot of shots.filter((s) => s.overlay === "latency")) {
    if (!latency) {
      console.log("  no media/edit/latency.json: the latency overlay is left out");
      continue;
    }
    const path = join(WORK_DIR, `${cutName}-latency.png`);
    await drawOverlay(chrome, path, {
      overlay: "latency",
      p50: `${Math.round(latency.p50Ms)} ms`,
      p95: `${Math.round(latency.p95Ms)} ms`,
      route: `Move sent to move shown, ${latency.route}`,
    });
    layers.push({ path, start: shot.start + 0.4, end: shot.end - 0.3 });
  }

  // Shots
  const segments = shots.map((shot, i) => {
    const path = join(WORK_DIR, `${cutName}-${String(i).padStart(2, "0")}-${shot.id}.mp4`);
    renderShot(shot, shots[i + 1]?.transition.seconds ?? 0, clipPaths, path);
    return path;
  });

  // Join, then lay captions on top
  const graph = segments.map((_, i) => `[${i}:v]settb=1/${fps},setpts=PTS-STARTPTS[s${i}]`);
  let last = "s0";
  shots.slice(1).forEach((shot, i) => {
    const join = shot.transition.seconds > 0 ? transitionFilter(shot.transition, shot.start) : "concat=n=2:v=1:a=0";
    graph.push(`[${last}][s${i + 1}]${join},settb=1/${fps}[j${i + 1}]`);
    last = `j${i + 1}`;
  });
  const layerInputs = layers.flatMap(({ path, start, end }, i) => {
    const seconds = end - start;
    graph.push(
      `[${segments.length + i}:v]${toVideo("yuva420p")},fade=in:st=0:d=${CAPTION_FADE_SEC}:alpha=1,` +
        `fade=out:st=${(seconds - CAPTION_FADE_SEC).toFixed(3)}:d=${CAPTION_FADE_SEC}:alpha=1,setpts=PTS+${start.toFixed(3)}/TB[c${i}]`,
      `[${last}][c${i}]overlay=eof_action=pass[o${i}]`,
    );
    last = `o${i}`;
    return ["-loop", "1", "-framerate", String(fps), "-t", seconds.toFixed(3), "-i", path];
  });
  graph.push(`[${last}]format=yuv420p,${TAG_COLOR}[v]`);

  // Sound
  const rawAudio = join(WORK_DIR, `${cutName}-mix.wav`);
  const master = join(WORK_DIR, `${cutName}-master.wav`);
  renderSoundtrack({ shots, sounds: cut.sounds, seconds: cut.seconds, tempo: timeline.tempo }, rawAudio);
  const { lufs, peak } = masterAudio(rawAudio, master);
  console.log(`  sound: ${lufs} LUFS, true peak ${peak} dB`);
  const narration = findNarration(shots, cut.seconds);
  let audio = master;
  if (narration.length > 0 || musicGain !== 0) {
    audio = join(WORK_DIR, `${cutName}-final.wav`);
    addNarration(master, narration, audio);
    console.log(`  music ${musicGain} dB, voice lines: ${narration.map((line) => line.name).join(", ") || "none"}`);
  }

  const base =
    cut.file +
    (cut.variant === "market" ? "-market" : "") +
    (narration.length > 0 ? "-narrated" : "") +
    (musicGain !== 0 ? "-quiet-music" : "") +
    (placeholders.length > 0 ? "-PLACEHOLDER" : "");
  const output = join(BUILD_DIR, `${base}.mp4`);
  const partial = join(WORK_DIR, `${base}.mp4`);
  ffmpeg([
    ...segments.flatMap((path) => ["-i", path]),
    ...layerInputs,
    "-i", audio,
    "-filter_complex", graph.join(";"),
    "-map", "[v]", "-map", `${segments.length + layers.length}:a`,
    "-c:v", "libx264", "-preset", "slow", "-crf", "18", "-profile:v", "high", "-level", "4.1",
    "-maxrate", "16M", "-bufsize", "24M", "-r", String(fps), "-g", String(fps * 2),
    "-c:a", "aac", "-b:a", "320k", "-ar", "48000",
    "-frames:v", String(Math.round(cut.seconds * fps)), "-movflags", "+faststart",
    partial,
  ]);
  renameSync(partial, output);
  writeFileSync(join(BUILD_DIR, `${base}.srt`), toSrt(captions));
  makeContactSheet(cut, output, join(BUILD_DIR, `${base}-sheet.png`));

  if (placeholders.length > 0) console.log(`  stand-ins used: ${placeholders.join(", ")}`);
  console.log(`  ${output}`);
}

/** One frame per shot, a little past its middle, in playing order. */
function makeContactSheet({ name, shots }, video, path) {
  const frames = shots.map((shot, i) => {
    const frame = join(WORK_DIR, `${name}-sheet-${String(i).padStart(2, "0")}.png`);
    ffmpeg(["-ss", String(shot.start + shot.seconds * 0.6), "-i", video, "-frames:v", "1", "-vf", "scale=640:-1", frame]);
    return frame;
  });
  const columns = Math.min(4, Math.ceil(Math.sqrt(frames.length)));
  ffmpeg([
    "-framerate", "1", "-i", join(WORK_DIR, `${name}-sheet-%02d.png`),
    "-vf", `tile=${columns}x${Math.ceil(frames.length / columns)}:margin=12:padding=12:color=0x17162B`,
    "-frames:v", "1", path,
  ]);
}

const cuts = options.cut ? [options.cut] : Object.keys(timeline.cuts);
rmSync(WORK_DIR, { recursive: true, force: true });
mkdirSync(WORK_DIR, { recursive: true });
const chrome = await openChrome({ width, height });
try {
  for (const cut of cuts) await renderCut(cut, chrome);
} finally {
  await chrome.close();
}
