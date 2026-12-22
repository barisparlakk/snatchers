#!/usr/bin/env node
/**
 * Cuts one clip out of a take, in real time:
 *
 *   node media/film/cut.mjs <take> <clip name> <start> <seconds>
 *
 * <start> is seconds into the film, or an epoch time in ms from the take's log.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const [take, clip, from, seconds] = process.argv.slice(2);
if (!seconds) throw new Error("Usage: cut.mjs <take> <clip> <start> <seconds>");
const media = fileURLToPath(new URL("..", import.meta.url));
let start = Number(from);
if (start > 1e9) {
  const { startedAt } = JSON.parse(readFileSync(`${media}takes/${take}.film.json`, "utf8"));
  start = (start - startedAt) / 1000;
}
const film = [`${media}takes/${take}.mkv`, `${media}takes/${take}.mp4`].find((path) => existsSync(path));
if (!film) throw new Error(`No take ${take}`);
mkdirSync(`${media}clips`, { recursive: true });
const run = spawnSync(
  "/opt/homebrew/bin/ffmpeg",
  [
    "-hide_banner", "-loglevel", "error", "-y",
    "-ss", start.toFixed(3), "-i", film, "-t", seconds,
    "-an", "-c:v", "libx264", "-preset", "fast", "-crf", "15", "-r", "30", "-pix_fmt", "yuv420p",
    "-movflags", "+faststart", `${media}clips/${clip}.mp4`,
  ],
  { stdio: "inherit" },
);
if (run.status !== 0) process.exit(1);
console.log(`${clip}: ${take} from ${start.toFixed(2)} s, ${seconds} s`);
