import { DEPOT_COLORS } from "../render/palette";

export const CONFETTI_PER_BURST = 40;
export const MAX_CONFETTI_PIECES = 80;

const GRAVITY_PX = 680;

/** Torn shipping-tag scraps. Crew colours are left out: they only ever mark ownership. */
const SCRAP_COLORS = [
  DEPOT_COLORS.tagPaperHex,
  DEPOT_COLORS.sodiumHex,
  DEPOT_COLORS.tagPaperHex,
  DEPOT_COLORS.chalkHex,
  DEPOT_COLORS.tagStampHex,
] as const;

interface Scrap {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  angle: number;
  spin: number;
  color: string;
  ageSec: number;
  lifeSec: number;
}

/**
 * One-shot confetti burst on a 2D canvas. Runs a frame loop only while scraps are
 * alive and never holds more than `MAX_CONFETTI_PIECES`.
 */
export class ConfettiBurst {
  private readonly canvas: HTMLCanvasElement;
  private readonly random: () => number;
  private scraps: Scrap[] = [];
  private rafId: number | null = null;
  private lastMs = 0;
  private width = 0;
  private height = 0;
  private dpr = 1;

  constructor(canvas: HTMLCanvasElement, random: () => number = Math.random) {
    this.canvas = canvas;
    this.random = random;
  }

  public burst(): void {
    this.syncSize();
    const originX = this.width * 0.5;
    const originY = this.height * 0.5;

    for (let i = 0; i < CONFETTI_PER_BURST; i += 1) {
      const angle = (i / CONFETTI_PER_BURST - 0.5) * Math.PI * 1.1 + (this.random() - 0.5) * 0.35;
      const speed = 220 + this.random() * 340;
      this.scraps.push({
        x: originX + (this.random() - 0.5) * 44,
        y: originY + (this.random() - 0.5) * 16,
        vx: Math.sin(angle) * speed,
        vy: -Math.cos(angle) * speed - 100,
        size: 7 + this.random() * 6,
        angle: this.random() * Math.PI * 2,
        spin: (this.random() - 0.5) * 10,
        color: SCRAP_COLORS[i % SCRAP_COLORS.length],
        ageSec: 0,
        lifeSec: 1.2 + this.random() * 0.6,
      });
    }
    if (this.scraps.length > MAX_CONFETTI_PIECES) {
      this.scraps.splice(0, this.scraps.length - MAX_CONFETTI_PIECES);
    }

    if (this.rafId === null) {
      this.lastMs = performance.now();
      this.rafId = window.requestAnimationFrame(this.tick);
    }
  }

  public getPieceCount(): number {
    return this.scraps.length;
  }

  public clear(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.scraps = [];
    this.canvas.getContext("2d")?.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  private syncSize(): void {
    this.width = Math.max(1, this.canvas.clientWidth);
    this.height = Math.max(1, this.canvas.clientHeight);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pixelWidth = Math.round(this.width * this.dpr);
    const pixelHeight = Math.round(this.height * this.dpr);
    if (this.canvas.width !== pixelWidth) this.canvas.width = pixelWidth;
    if (this.canvas.height !== pixelHeight) this.canvas.height = pixelHeight;
  }

  private readonly tick = (nowMs: number): void => {
    const ctx = this.canvas.getContext("2d");
    if (!ctx) {
      this.clear();
      return;
    }

    const dt = Math.min(0.05, Math.max(0, (nowMs - this.lastMs) / 1000));
    this.lastMs = nowMs;

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);

    this.scraps = this.scraps.filter((scrap) => {
      scrap.ageSec += dt;
      return scrap.ageSec < scrap.lifeSec;
    });

    for (const scrap of this.scraps) {
      scrap.vy += GRAVITY_PX * dt;
      scrap.vx *= 1 - 0.8 * dt;
      scrap.x += scrap.vx * dt;
      scrap.y += scrap.vy * dt;
      scrap.angle += scrap.spin * dt;

      const life = scrap.ageSec / scrap.lifeSec;
      ctx.save();
      // Stay solid, then fade over the last 40% of the fall
      ctx.globalAlpha = Math.min(1, (1 - life) / 0.4);
      ctx.translate(scrap.x, scrap.y);
      ctx.rotate(scrap.angle);
      ctx.fillStyle = scrap.color;
      ctx.fillRect(-scrap.size * 0.5, -scrap.size * 0.3, scrap.size, scrap.size * 0.6);
      ctx.restore();
    }

    this.rafId = this.scraps.length > 0 ? window.requestAnimationFrame(this.tick) : null;
  };
}
