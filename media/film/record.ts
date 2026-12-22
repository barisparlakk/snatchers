import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { chromium, type Browser, type BrowserContext, type Page } from "@playwright/test";

const SITE = process.env.FILM_SITE ?? "https://playsnatchers.vercel.app";
/** The file stays this far behind the screen, so late frames still land in their slot. */
const DELAY_MS = 400;
export const FILM_FPS = 30;
export const VIEW = { width: 1280, height: 720 } as const;
export const SCALE = 1.5;

interface StageOptions {
  readonly width?: number;
  readonly left?: number;
  readonly top?: number;
  /** A saved browser state, to come back as the same guest. */
  readonly state?: string;
}

export interface Stage {
  readonly browser: Browser;
  readonly context: BrowserContext;
  readonly page: Page;
}

/**
 * A real window, because Chrome's screencast has the full pixel density only when the scale is the
 * window's own and not an emulated one.
 */
export async function openStage({ width = VIEW.width, left = 0, top = 0, state }: StageOptions = {}): Promise<Stage> {
  const browser = await chromium.launch({
    channel: "chrome",
    headless: false,
    args: [
      // A covered window would stop drawing, and the player with it.
      "--disable-backgrounding-occluded-windows",
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-features=CalculateNativeWinOcclusion",
      "--use-angle=metal",
      "--mute-audio",
      "--hide-scrollbars",
      `--force-device-scale-factor=${SCALE}`,
      `--window-position=${left},${top}`,
      `--window-size=${width},${VIEW.height + 87}`,
    ],
  });
  const context = await browser.newContext({
    baseURL: SITE,
    viewport: null,
    locale: "en-US",
    ...(state ? { storageState: state } : {}),
  });
  const page = await context.newPage();
  const size = await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio]);
  if (String(size) !== String([width, VIEW.height, SCALE])) {
    console.warn(`the page is ${size.join(" x ")}, not ${width} x ${VIEW.height} x ${SCALE}`);
  }
  return { browser, context, page };
}

export interface FilmStats {
  readonly startedAt: number;
  readonly seconds: number;
  readonly frames: number;
  /** New pictures from the browser in each second. */
  readonly perSecond: number[];
}

/**
 * Films a page through the browser's own screencast. Every picture has the time it was drawn, and
 * goes into the slot of a constant 30 fps file that it belongs to. Nothing is sped up or slowed down.
 */
export async function film(page: Page, path: string) {
  const session = await page.context().newCDPSession(page);
  const encoder = spawn(
    "/opt/homebrew/bin/ffmpeg",
    [
      "-hide_banner", "-loglevel", "error", "-y",
      "-f", "image2pipe", "-c:v", "mjpeg", "-framerate", String(FILM_FPS), "-i", "-",
      "-vf", `scale=in_range=pc:out_range=tv:out_color_matrix=bt709,format=yuv420p`,
      "-c:v", "h264_videotoolbox", "-b:v", "16M", "-maxrate", "40M", "-profile:v", "high", "-g", "30",
      "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
      path,
    ],
    { stdio: ["pipe", "ignore", "inherit"] },
  );
  const queue: { at: number; data: Buffer }[] = [];
  const perSecond: number[] = [];
  let current: Buffer | null = null;
  let startedAt = 0;
  let written = 0;
  let frames = 0;
  session.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
    void session.send("Page.screencastFrameAck", { sessionId }).catch(() => undefined);
    const at = (metadata.timestamp ?? Date.now() / 1000) * 1000;
    startedAt ||= at;
    frames += 1;
    const second = Math.max(0, Math.floor((at - startedAt) / 1000));
    perSecond[second] = (perSecond[second] ?? 0) + 1;
    queue.push({ at, data: Buffer.from(data, "base64") });
  });
  const write = (until: number) => {
    if (!startedAt) return;
    for (;;) {
      const slot = startedAt + (written * 1000) / FILM_FPS;
      if (slot > until) return;
      while (queue[0] && queue[0].at <= slot + 500 / FILM_FPS) current = queue.shift()!.data;
      if (current) encoder.stdin.write(current);
      written += 1;
    }
  };
  const timer = setInterval(() => write(Date.now() - DELAY_MS), 50);
  await session.send("Page.startScreencast", {
    format: "jpeg",
    quality: 92,
    maxWidth: VIEW.width * SCALE,
    maxHeight: VIEW.height * SCALE,
    everyNthFrame: 1,
  });
  return {
    get startedAt() {
      return startedAt;
    },
    /** Ends the film. The browser can close now; `finish` writes what is left. */
    async stop(): Promise<void> {
      await session.send("Page.stopScreencast").catch(() => undefined);
      clearInterval(timer);
      write(Date.now());
    },
    async finish(): Promise<FilmStats> {
      encoder.stdin.end();
      await new Promise((resolve) => encoder.once("close", resolve));
      const stats = {
        startedAt,
        seconds: written / FILM_FPS,
        frames,
        perSecond: Array.from(perSecond, (count) => count ?? 0),
      };
      await writeFile(path.replace(/\.\w+$/, ".film.json"), JSON.stringify(stats));
      return stats;
    },
  };
}
