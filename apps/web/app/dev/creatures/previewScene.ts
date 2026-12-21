import * as Phaser from "phaser";
import {
  MUTATIONS,
  RARITIES,
  SPECIES,
  type MutationId,
  type RarityId,
  type SpeciesId,
} from "shared";
import {
  RARITY_VISUALS,
  createCreatureVisual,
  isWebGLRenderer,
  preloadCreatureAtlas,
  registerCreaturePipelines,
  triggerLegendaryAnnouncement,
  type CreatureMotionMode,
  type CreatureVisualHandle,
} from "@/game/render/shaders";

export type PreviewLayoutMode = "matrix" | "single";
export type RendererPreference = "webgl" | "canvas";

export interface SelectedSpecimen {
  speciesId: SpeciesId;
  rarityId: RarityId;
  mutationId: MutationId;
}

export interface PreviewMountOptions {
  rendererPreference: RendererPreference;
  layout: PreviewLayoutMode;
  focusSpeciesId: SpeciesId;
  motion: CreatureMotionMode;
  selected: SelectedSpecimen;
  onReady?: (info: { actualRenderer: "webgl" | "canvas"; renderedCount: number }) => void;
  onSelect?: (specimen: SelectedSpecimen) => void;
}

export interface PreviewController {
  setMotion(mode: CreatureMotionMode): void;
  setLayout(layout: PreviewLayoutMode, focusSpeciesId: SpeciesId): void;
  setSelected(selected: SelectedSpecimen): void;
  triggerLegendary(speciesId: SpeciesId, mutationId: MutationId): void;
  destroy(): void;
}

export const MATRIX_CELL_W = 86;
export const MATRIX_CELL_H = 92;
export const MATRIX_COLS = RARITIES.length * MUTATIONS.length; // 16
export const MATRIX_ROWS = SPECIES.length; // 12
export const MATRIX_CANVAS_W = MATRIX_COLS * MATRIX_CELL_W; // 1376
export const MATRIX_CANVAS_H = MATRIX_ROWS * MATRIX_CELL_H; // 1104

export const SINGLE_CELL_W = 210;
export const SINGLE_CELL_H = 196;
export const SINGLE_CANVAS_W = MUTATIONS.length * SINGLE_CELL_W; // 840
export const SINGLE_CANVAS_H = RARITIES.length * SINGLE_CELL_H; // 784

interface PlacedSpecimen {
  speciesId: SpeciesId;
  rarityId: RarityId;
  mutationId: MutationId;
  rect: Phaser.Geom.Rectangle;
  visual: CreatureVisualHandle;
}

class CreaturePreviewScene extends Phaser.Scene {
  private layout: PreviewLayoutMode;
  private focusSpeciesId: SpeciesId;
  private motion: CreatureMotionMode;
  private selected: SelectedSpecimen;
  private forceCanvasFallback: boolean;
  private onReady?: PreviewMountOptions["onReady"];
  private onSelect?: PreviewMountOptions["onSelect"];

  private gridGraphics?: Phaser.GameObjects.Graphics;
  private highlightGraphics?: Phaser.GameObjects.Graphics;
  private placed: PlacedSpecimen[] = [];
  private isReady = false;

  constructor(options: PreviewMountOptions) {
    super("CreaturePreviewScene");
    this.layout = options.layout;
    this.focusSpeciesId = options.focusSpeciesId;
    this.motion = options.motion;
    this.selected = options.selected;
    this.forceCanvasFallback = options.rendererPreference === "canvas";
    this.onReady = options.onReady;
    this.onSelect = options.onSelect;
  }

  preload(): void {
    preloadCreatureAtlas(this);
  }

  create(): void {
    registerCreaturePipelines(this.game);
    this.gridGraphics = this.add.graphics();
    this.highlightGraphics = this.add.graphics().setDepth(500);
    this.isReady = true;

    this.input.on(Phaser.Input.Events.POINTER_DOWN, (pointer: Phaser.Input.Pointer) => {
      for (const item of this.placed) {
        if (item.rect.contains(pointer.worldX, pointer.worldY)) {
          const next: SelectedSpecimen = {
            speciesId: item.speciesId,
            rarityId: item.rarityId,
            mutationId: item.mutationId,
          };
          this.selected = next;
          this.drawSelectionOutline();
          this.onSelect?.(next);
          break;
        }
      }
    });

    this.rebuildGrid();

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.clearPlaced();
    });
  }

  public applyMotion(mode: CreatureMotionMode): void {
    this.motion = mode;
    for (const item of this.placed) {
      item.visual.setMotion(mode);
    }
  }

  public applyLayout(layout: PreviewLayoutMode, focusSpeciesId: SpeciesId): void {
    this.layout = layout;
    this.focusSpeciesId = focusSpeciesId;
    if (!this.isReady) return;

    const targetW = layout === "matrix" ? MATRIX_CANVAS_W : SINGLE_CANVAS_W;
    const targetH = layout === "matrix" ? MATRIX_CANVAS_H : SINGLE_CANVAS_H;
    this.scale.resize(targetW, targetH);
    this.rebuildGrid();
  }

  public applySelection(selected: SelectedSpecimen): void {
    this.selected = selected;
    if (!this.isReady) return;
    this.drawSelectionOutline();
  }

  public fireLegendaryBanner(speciesId: SpeciesId, mutationId: MutationId): void {
    if (!this.isReady) return;
    const species = SPECIES[speciesId];
    const mutation = MUTATIONS[mutationId];
    if (!species || !mutation) return;
    triggerLegendaryAnnouncement(this, species.name, mutation.name);
  }

  private clearPlaced(): void {
    for (const item of this.placed) {
      item.visual.destroy();
    }
    this.placed = [];
  }

  private rebuildGrid(): void {
    this.clearPlaced();
    const g = this.gridGraphics;
    if (!g) return;
    g.clear();

    const actualRenderer: "webgl" | "canvas" =
      !this.forceCanvasFallback && isWebGLRenderer(this.game.renderer) ? "webgl" : "canvas";

    if (this.layout === "matrix") {
      this.buildFullMatrix(g);
    } else {
      this.buildSingleSpeciesGrid(g);
    }

    this.drawSelectionOutline();
    this.onReady?.({ actualRenderer, renderedCount: this.placed.length });
  }

  private buildFullMatrix(g: Phaser.GameObjects.Graphics): void {
    for (let row = 0; row < SPECIES.length; row += 1) {
      const species = SPECIES[row];
      if (!species) continue;

      for (let rIdx = 0; rIdx < RARITIES.length; rIdx += 1) {
        const rarity = RARITIES[rIdx];
        if (!rarity) continue;
        const rarityAccent = RARITY_VISUALS[rarity.id].glowColor ?? 0x303c59;

        for (let mIdx = 0; mIdx < MUTATIONS.length; mIdx += 1) {
          const mutation = MUTATIONS[mIdx];
          if (!mutation) continue;

          const col = rIdx * MUTATIONS.length + mIdx;
          const x = col * MATRIX_CELL_W;
          const y = row * MATRIX_CELL_H;

          // Subtle recessed cell surface alternating by rarity band
          const bandShade = rIdx % 2 === 0 ? 0x182032 : 0x1c253a;
          g.fillStyle(bandShade, 1);
          g.fillRect(x + 1, y + 1, MATRIX_CELL_W - 2, MATRIX_CELL_H - 2);

          // Crisp 1px tray dividers & stronger rarity-group separator
          g.lineStyle(1, mIdx === 0 ? 0x3b496b : 0x26314a, 1);
          g.strokeRect(x + 0.5, y + 0.5, MATRIX_CELL_W - 1, MATRIX_CELL_H - 1);

          // 2px rarity indicator hairline along top of each cell
          if (rarity.id > 0) {
            g.fillStyle(rarityAccent, 0.55);
            g.fillRect(x + 1, y + 1, MATRIX_CELL_W - 2, 2);
          }

          // Subtle ground pedestal pad
          g.fillStyle(0x0f1522, 0.72);
          g.fillEllipse(x + MATRIX_CELL_W / 2, y + MATRIX_CELL_H - 16, 46, 12);

          const cx = x + MATRIX_CELL_W / 2;
          const cy = y + MATRIX_CELL_H / 2 + 2;

          const visual = createCreatureVisual(this, {
            x: cx,
            y: cy,
            species: species.key,
            rarityId: rarity.id,
            mutationId: mutation.id,
            displaySize: 56,
            motion: this.motion,
            compactBeam: true,
            enableParticles: true,
            forceCanvasFallback: this.forceCanvasFallback,
            phaseOffsetMs: (row * 17 + col * 11) * 35,
          });

          this.placed.push({
            speciesId: species.id,
            rarityId: rarity.id,
            mutationId: mutation.id,
            rect: new Phaser.Geom.Rectangle(x, y, MATRIX_CELL_W, MATRIX_CELL_H),
            visual,
          });
        }
      }
    }
  }

  private buildSingleSpeciesGrid(g: Phaser.GameObjects.Graphics): void {
    const species = SPECIES[this.focusSpeciesId];
    if (!species) return;

    for (let rIdx = 0; rIdx < RARITIES.length; rIdx += 1) {
      const rarity = RARITIES[rIdx];
      if (!rarity) continue;
      const rarityAccent = RARITY_VISUALS[rarity.id].glowColor ?? 0x303c59;

      for (let mIdx = 0; mIdx < MUTATIONS.length; mIdx += 1) {
        const mutation = MUTATIONS[mIdx];
        if (!mutation) continue;

        const x = mIdx * SINGLE_CELL_W;
        const y = rIdx * SINGLE_CELL_H;

        g.fillStyle(rIdx % 2 === 0 ? 0x182032 : 0x1d263b, 1);
        g.fillRect(x + 2, y + 2, SINGLE_CELL_W - 4, SINGLE_CELL_H - 4);
        g.lineStyle(1, 0x303c59, 1);
        g.strokeRect(x + 2, y + 2, SINGLE_CELL_W - 4, SINGLE_CELL_H - 4);

        if (rarity.id > 0) {
          g.fillStyle(rarityAccent, 0.7);
          g.fillRect(x + 2, y + 2, SINGLE_CELL_W - 4, 3);
        }

        // Ground pedestal shadow
        g.fillStyle(0x0f1522, 0.78);
        g.fillEllipse(x + SINGLE_CELL_W / 2, y + SINGLE_CELL_H - 28, 96, 22);

        const cx = x + SINGLE_CELL_W / 2;
        const cy = y + SINGLE_CELL_H / 2 + 12;

        const visual = createCreatureVisual(this, {
          x: cx,
          y: cy,
          species: species.key,
          rarityId: rarity.id,
          mutationId: mutation.id,
          displaySize: 108,
          motion: this.motion,
          compactBeam: true,
          enableParticles: true,
          forceCanvasFallback: this.forceCanvasFallback,
          phaseOffsetMs: (rIdx * 5 + mIdx * 3) * 90,
        });

        this.placed.push({
          speciesId: species.id,
          rarityId: rarity.id,
          mutationId: mutation.id,
          rect: new Phaser.Geom.Rectangle(x, y, SINGLE_CELL_W, SINGLE_CELL_H),
          visual,
        });
      }
    }
  }

  private drawSelectionOutline(): void {
    const h = this.highlightGraphics;
    if (!h) return;
    h.clear();

    const match = this.placed.find(
      (item) =>
        item.speciesId === this.selected.speciesId &&
        item.rarityId === this.selected.rarityId &&
        item.mutationId === this.selected.mutationId,
    );
    if (!match) return;

    h.lineStyle(2.5, 0xf5b82e, 1);
    h.strokeRect(
      match.rect.x + 2,
      match.rect.y + 2,
      match.rect.width - 4,
      match.rect.height - 4,
    );
  }
}

export function mountCreaturePreview(
  container: HTMLElement,
  options: PreviewMountOptions,
): PreviewController {
  const initialW = options.layout === "matrix" ? MATRIX_CANVAS_W : SINGLE_CANVAS_W;
  const initialH = options.layout === "matrix" ? MATRIX_CANVAS_H : SINGLE_CANVAS_H;

  const scene = new CreaturePreviewScene(options);
  const game = new Phaser.Game({
    type: options.rendererPreference === "canvas" ? Phaser.CANVAS : Phaser.AUTO,
    parent: container,
    width: initialW,
    height: initialH,
    backgroundColor: "#141926",
    antialias: true,
    transparent: false,
    disableContextMenu: true,
    scale: {
      mode: Phaser.Scale.NONE,
      width: initialW,
      height: initialH,
    },
    scene: [scene],
  });

  let destroyed = false;

  return {
    setMotion(mode) {
      if (destroyed) return;
      scene.applyMotion(mode);
    },
    setLayout(layout, focusSpeciesId) {
      if (destroyed) return;
      scene.applyLayout(layout, focusSpeciesId);
    },
    setSelected(selected) {
      if (destroyed) return;
      scene.applySelection(selected);
    },
    triggerLegendary(speciesId, mutationId) {
      if (destroyed) return;
      scene.fireLegendaryBanner(speciesId, mutationId);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      game.destroy(true);
    },
  };
}
