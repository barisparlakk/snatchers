import * as Phaser from "phaser";
import { TILE_SIZE_PX } from "shared";
import {
  ARENA_COLORS,
  BASE_PALETTE,
  RENDER_FONT_FAMILY,
  getBaseColorTheme,
} from "./palette";
import { RENDER_DEPTH, type PlayerRenderState } from "./types";

const PLAYER_TEXTURE_PREFIX = "snatchers-player-token-";
const TEXTURE_RES = 64;
const DISPLAY_SIZE = TILE_SIZE_PX; // 32 px in world space

interface PlayerSpriteEntry {
  id: string;
  baseIndex: number;
  name: string;
  isLocal: boolean;
  carrying: boolean;
  stunned: boolean;
  container: Phaser.GameObjects.Container;
  shadow: Phaser.GameObjects.Ellipse;
  localRing: Phaser.GameObjects.Graphics;
  carryHalo: Phaser.GameObjects.Graphics;
  body: Phaser.GameObjects.Image;
  tagBg: Phaser.GameObjects.Graphics;
  tagText: Phaser.GameObjects.Text;
  lastX: number;
  lastY: number;
  bobPhase: number;
  facingAngle: number;
}

function getPlayerTextureKey(baseIndex: number): string {
  const theme = getBaseColorTheme(baseIndex);
  return `${PLAYER_TEXTURE_PREFIX}${theme.baseIndex}`;
}

/**
 * Generates crisp 2x procedural top-down raider tokens (one per base color)
 * into Phaser's texture cache so rendering players uses fast batched sprites.
 */
function ensurePlayerTextures(scene: Phaser.Scene): void {
  for (const theme of BASE_PALETTE) {
    const key = getPlayerTextureKey(theme.baseIndex);
    if (scene.textures.exists(key)) continue;

    const g = scene.make.graphics({ x: 0, y: 0 }, false);
    const cx = TEXTURE_RES / 2;
    const cy = TEXTURE_RES / 2;

    // Rounded shoulders / backpack silhouette facing +X (east)
    g.fillStyle(theme.deep, 1);
    g.fillRoundedRect(cx - 21, cy - 22, 34, 44, 14);

    // Main crew-colored body
    g.fillStyle(theme.fill, 1);
    g.fillCircle(cx, cy, 20);
    g.lineStyle(3.5, theme.deep, 1);
    g.strokeCircle(cx, cy, 20);

    // Specular highlight arc on top-left
    g.lineStyle(3, theme.rim, 0.85);
    g.beginPath();
    g.arc(cx, cy, 15, -Math.PI * 0.85, -Math.PI * 0.15, false);
    g.strokePath();

    // Directional visor facing +X so movement heading is instantly readable
    g.fillStyle(0xf8fafc, 0.95);
    g.fillRoundedRect(cx + 6, cy - 8, 10, 16, 4);
    g.lineStyle(2, theme.deep, 0.9);
    g.strokeRoundedRect(cx + 6, cy - 8, 10, 16, 4);

    g.generateTexture(key, TEXTURE_RES, TEXTURE_RES);
    g.destroy();
  }
}

/**
 * Renders players from a plain PlayerRenderState[] data list.
 * Designed for direct integration with B-07 netcode updates.
 */
export class PlayerRenderer {
  private readonly scene: Phaser.Scene;
  private readonly onObjectCreated?: (obj: Phaser.GameObjects.GameObject) => void;
  private readonly entries = new Map<string, PlayerSpriteEntry>();
  private readonly dpr: number;
  private localPlayerId: string | null = null;

  constructor(
    scene: Phaser.Scene,
    onObjectCreated?: (obj: Phaser.GameObjects.GameObject) => void,
  ) {
    this.scene = scene;
    this.onObjectCreated = onObjectCreated;
    this.dpr = typeof window !== "undefined" ? Math.min(2, window.devicePixelRatio || 1) : 1;
    ensurePlayerTextures(scene);
  }

  public setLocalPlayerId(playerId: string | null): void {
    if (this.localPlayerId === playerId) return;
    this.localPlayerId = playerId;
    for (const entry of this.entries.values()) {
      const nextLocal = entry.id === playerId || entry.isLocal;
      entry.localRing.setVisible(nextLocal);
    }
  }

  public getFollowTarget(preferredId?: string | null): Phaser.GameObjects.Container | null {
    const id = preferredId ?? this.localPlayerId;
    if (id) {
      const match = this.entries.get(id);
      if (match) return match.container;
    }
    for (const entry of this.entries.values()) {
      if (entry.isLocal) return entry.container;
    }
    return null;
  }

  public getPlayerCount(): number {
    return this.entries.size;
  }

  public syncPlayers(players: readonly PlayerRenderState[], deltaMs: number): void {
    const seen = new Set<string>();
    const dt = Math.max(0.001, deltaMs / 1000);

    for (const player of players) {
      seen.add(player.id);
      let entry = this.entries.get(player.id);
      if (!entry) {
        entry = this.createEntry(player);
        this.entries.set(player.id, entry);
      }

      this.updateEntry(entry, player, dt);
    }

    // Remove players that left the room
    for (const [id, entry] of this.entries.entries()) {
      if (!seen.has(id)) {
        entry.container.destroy(true);
        this.entries.delete(id);
      }
    }
  }

  private createEntry(player: PlayerRenderState): PlayerSpriteEntry {
    const theme = getBaseColorTheme(player.baseIndex);
    const isLocal = Boolean(player.isLocal || player.id === this.localPlayerId);

    const shadow = this.scene.add.ellipse(0, 11, 24, 10, ARENA_COLORS.shadow, 0.42);

    const localRing = this.scene.add.graphics();
    localRing.lineStyle(2.5, ARENA_COLORS.localRing, 0.92);
    localRing.strokeCircle(0, 2, 19);
    localRing.setVisible(isLocal);

    const carryHalo = this.scene.add.graphics();
    carryHalo.lineStyle(2.5, ARENA_COLORS.carryHalo, 0.95);
    carryHalo.strokeCircle(0, 0, 22);
    carryHalo.setVisible(Boolean(player.carrying));

    const body = this.scene.add
      .image(0, 0, getPlayerTextureKey(theme.baseIndex))
      .setDisplaySize(DISPLAY_SIZE, DISPLAY_SIZE);

    const tagBg = this.scene.add.graphics();
    const tagText = this.scene.add
      .text(5, -27, player.name, {
        fontFamily: RENDER_FONT_FAMILY,
        fontSize: "12px",
        fontStyle: "700",
        color: ARENA_COLORS.nameTagTextHex,
        resolution: this.dpr,
      })
      .setOrigin(0.5, 0.5);

    this.drawNameTagPill(tagBg, tagText, theme.fill);

    const container = this.scene.add.container(player.x, player.y, [
      shadow,
      localRing,
      carryHalo,
      body,
      tagBg,
      tagText,
    ]);
    container.setDepth(RENDER_DEPTH.PLAYERS_BASE + Math.floor(player.y));

    this.onObjectCreated?.(container);

    return {
      id: player.id,
      baseIndex: theme.baseIndex,
      name: player.name,
      isLocal,
      carrying: Boolean(player.carrying),
      stunned: Boolean(player.stunned),
      container,
      shadow,
      localRing,
      carryHalo,
      body,
      tagBg,
      tagText,
      lastX: player.x,
      lastY: player.y,
      bobPhase: (player.baseIndex * 1.1) % (Math.PI * 2),
      facingAngle: 0,
    };
  }

  private drawNameTagPill(
    bg: Phaser.GameObjects.Graphics,
    text: Phaser.GameObjects.Text,
    swatchColor: number,
  ): void {
    const padX = 8;
    const swatchArea = 10;
    const pillH = Math.max(18, Math.ceil(text.height) + 6);
    const pillW = Math.ceil(text.width) + padX * 2 + swatchArea;
    const pillX = -pillW / 2;
    const pillY = -27 - pillH / 2;

    // Offset text slightly right to balance the left base-color dot
    text.setPosition(swatchArea / 2, -27);

    bg.clear();
    bg.fillStyle(ARENA_COLORS.nameTagBg, ARENA_COLORS.nameTagBgAlpha);
    bg.fillRoundedRect(pillX, pillY, pillW, pillH, 6);
    bg.lineStyle(1, ARENA_COLORS.nameTagBorder, 0.9);
    bg.strokeRoundedRect(pillX, pillY, pillW, pillH, 6);

    // Base color dot inside left edge of tag
    bg.fillStyle(swatchColor, 1);
    bg.fillCircle(pillX + 9, -27, 3.5);
  }

  private updateEntry(
    entry: PlayerSpriteEntry,
    player: PlayerRenderState,
    dtSec: number,
  ): void {
    const dx = player.x - entry.lastX;
    const dy = player.y - entry.lastY;
    const distSq = dx * dx + dy * dy;

    entry.container.setPosition(player.x, player.y);
    entry.container.setDepth(RENDER_DEPTH.PLAYERS_BASE + Math.floor(player.y));

    // Update facing direction either from explicit vector or velocity
    if (
      typeof player.facingX === "number" &&
      typeof player.facingY === "number" &&
      (player.facingX !== 0 || player.facingY !== 0)
    ) {
      entry.facingAngle = Math.atan2(player.facingY, player.facingX);
    } else if (distSq > 0.04) {
      entry.facingAngle = Math.atan2(dy, dx);
    }
    entry.body.setRotation(entry.facingAngle);

    // Squash-and-stretch walk bob when moving (ARCHITECTURE §9)
    const speed = Math.sqrt(distSq) / dtSec;
    if (speed > 8) {
      entry.bobPhase += dtSec * 14;
      const wave = Math.sin(entry.bobPhase);
      const scaleX = 1 + wave * 0.07;
      const scaleY = 1 - wave * 0.07;
      entry.body.setDisplaySize(DISPLAY_SIZE * scaleX, DISPLAY_SIZE * scaleY);
      entry.body.setY(-Math.abs(wave) * 2.2);
    } else {
      entry.body.setDisplaySize(DISPLAY_SIZE, DISPLAY_SIZE);
      entry.body.setY(0);
    }

    // Update base color / name only when changed
    const theme = getBaseColorTheme(player.baseIndex);
    const nameChanged = entry.name !== player.name;
    const baseChanged = entry.baseIndex !== theme.baseIndex;
    if (baseChanged) {
      entry.baseIndex = theme.baseIndex;
      entry.body.setTexture(getPlayerTextureKey(theme.baseIndex));
    }
    if (nameChanged) {
      entry.name = player.name;
      entry.tagText.setText(player.name);
    }
    if (nameChanged || baseChanged) {
      this.drawNameTagPill(entry.tagBg, entry.tagText, theme.fill);
    }

    const nextLocal = Boolean(player.isLocal || player.id === this.localPlayerId);
    if (entry.isLocal !== nextLocal) {
      entry.isLocal = nextLocal;
      entry.localRing.setVisible(nextLocal);
    }

    const nextCarrying = Boolean(player.carrying);
    if (entry.carrying !== nextCarrying) {
      entry.carrying = nextCarrying;
      entry.carryHalo.setVisible(nextCarrying);
    }

    const nextStunned = Boolean(player.stunned);
    if (entry.stunned !== nextStunned) {
      entry.stunned = nextStunned;
      if (nextStunned) {
        entry.body.setTint(ARENA_COLORS.stunTint);
      } else {
        entry.body.clearTint();
      }
    }

    entry.lastX = player.x;
    entry.lastY = player.y;
  }

  public destroy(): void {
    for (const entry of this.entries.values()) {
      entry.container.destroy(true);
    }
    this.entries.clear();
  }
}
