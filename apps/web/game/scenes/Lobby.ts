import * as Phaser from "phaser";
import { isMockModeEnabled } from "../render/mockSimulation";
import {
  DEPOT_COLORS,
  DISPLAY_FONT_FAMILY,
  RENDER_FONT_FAMILY,
  TYPE_SCALE,
} from "../render/palette";
import { SCENE_KEYS } from "../types";
import { createDepotButton, type DepotButtonHandle } from "../ui/button";
import {
  buildLobbySlots,
  computeLobbyLayout,
  getLobbyStatusText,
  type LobbySlotState,
} from "../ui/dispatchLayout";
import { createShippingTag } from "../ui/tag";
import { notifySceneActive, readRoomId } from "./sceneHelpers";

interface SlotVisual {
  readonly state: LobbySlotState;
  readonly crewLabel: Phaser.GameObjects.Text;
  readonly occupantLabel: Phaser.GameObjects.Text;
  readonly localBadgeText: Phaser.GameObjects.Text | null;
}

export class LobbyScene extends Phaser.Scene {
  private boardGraphics?: Phaser.GameObjects.Graphics;
  private headingText?: Phaser.GameObjects.Text;
  private roomTag?: Phaser.GameObjects.Container;
  private slotVisuals: SlotVisual[] = [];
  private statusText?: Phaser.GameObjects.Text;
  private hintText?: Phaser.GameObjects.Text;
  private enterButton?: DepotButtonHandle;
  private buttonFocused = true;

  constructor() {
    super(SCENE_KEYS.Lobby);
  }

  create(): void {
    notifySceneActive(this, SCENE_KEYS.Lobby);

    this.cameras.main.setBackgroundColor(DEPOT_COLORS.ink);

    const roomId = readRoomId(this);
    const mockMode = isMockModeEnabled();
    const slots = buildLobbySlots(mockMode);
    this.buttonFocused = true;

    this.boardGraphics = this.add.graphics();

    this.headingText = this.add
      .text(0, 0, "Dispatch board", {
        fontFamily: DISPLAY_FONT_FAMILY,
        fontSize: `${TYPE_SCALE.headline}px`,
        fontStyle: "800",
        color: DEPOT_COLORS.chalkHex,
      })
      .setOrigin(0.5);

    this.roomTag = createShippingTag(this, {
      id: roomId,
      caption: "Room",
      value: roomId,
      x: 0,
      y: 0,
      minWidth: 196,
    });

    this.slotVisuals = slots.map((slot) => {
      const crewLabel = this.add
        .text(0, 0, slot.crew.name, {
          fontFamily: RENDER_FONT_FAMILY,
          fontSize: `${TYPE_SCALE.small}px`,
          fontStyle: "700",
          color: slot.crew.rimHex,
        })
        .setOrigin(0, 0);

      const occupantLabel = this.add
        .text(0, 0, slot.occupantName ?? "Open", {
          fontFamily: slot.occupantName ? DISPLAY_FONT_FAMILY : RENDER_FONT_FAMILY,
          fontSize: `${slot.occupantName ? TYPE_SCALE.title : TYPE_SCALE.body}px`,
          fontStyle: slot.occupantName ? "800" : "400",
          color: slot.occupantName ? DEPOT_COLORS.chalkHex : DEPOT_COLORS.chalkMutedHex,
        })
        .setOrigin(0, 0);

      const localBadgeText = slot.isLocal
        ? this.add
            .text(0, 0, "You", {
              fontFamily: RENDER_FONT_FAMILY,
              fontSize: `${TYPE_SCALE.caption}px`,
              fontStyle: "700",
              color: DEPOT_COLORS.inkHex,
            })
            .setOrigin(0.5, 0.5)
        : null;

      return { state: slot, crewLabel, occupantLabel, localBadgeText };
    });

    this.statusText = this.add
      .text(0, 0, getLobbyStatusText(slots), {
        fontFamily: RENDER_FONT_FAMILY,
        fontSize: `${TYPE_SCALE.body}px`,
        fontStyle: "400",
        color: DEPOT_COLORS.chalkMutedHex,
        align: "center",
      })
      .setOrigin(0.5);

    const startGame = () => {
      if (!this.scene.isActive(SCENE_KEYS.Lobby)) return;
      this.scene.start(SCENE_KEYS.Game);
    };

    this.enterButton = createDepotButton(this, {
      label: "Enter the yard",
      x: 0,
      y: 0,
      width: 240,
      height: 50,
      variant: "primary",
      focused: this.buttonFocused,
      onActivate: startGame,
    });

    this.hintText = this.add
      .text(0, 0, "Press Enter or Space to start", {
        fontFamily: RENDER_FONT_FAMILY,
        fontSize: `${TYPE_SCALE.caption}px`,
        fontStyle: "400",
        color: DEPOT_COLORS.chalkMutedHex,
        align: "center",
      })
      .setOrigin(0.5);

    this.relayout(this.scale.width, this.scale.height);

    const onResize = (gameSize: Phaser.Structs.Size) => {
      this.relayout(gameSize.width, gameSize.height);
    };
    this.scale.on(Phaser.Scale.Events.RESIZE, onResize);

    const onTab = (event: KeyboardEvent) => {
      event.preventDefault();
      this.buttonFocused = true;
      this.enterButton?.setFocused(true);
    };

    this.input.keyboard?.on("keydown-TAB", onTab);
    this.input.keyboard?.once("keydown-ENTER", startGame);
    this.input.keyboard?.once("keydown-SPACE", startGame);

    const devCleanup: Array<() => void> = [];
    if (mockMode) {
      // Dev-only (?mock=1) shortcuts to inspect Results and Boot directly
      const goToResults = () => {
        if (!this.scene.isActive(SCENE_KEYS.Lobby)) return;
        this.scene.start(SCENE_KEYS.Results);
      };
      const goToBoot = () => {
        if (!this.scene.isActive(SCENE_KEYS.Lobby)) return;
        this.scene.start(SCENE_KEYS.Boot, { devPreview: true });
      };
      this.input.keyboard?.once("keydown-R", goToResults);
      this.input.keyboard?.once("keydown-B", goToBoot);
      devCleanup.push(() => {
        this.input.keyboard?.off("keydown-R", goToResults);
        this.input.keyboard?.off("keydown-B", goToBoot);
      });
    }

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.scale.off(Phaser.Scale.Events.RESIZE, onResize);
      this.input.keyboard?.off("keydown-TAB", onTab);
      this.input.keyboard?.off("keydown-ENTER", startGame);
      this.input.keyboard?.off("keydown-SPACE", startGame);
      for (const fn of devCleanup) {
        fn();
      }
      this.enterButton?.destroy();
      this.enterButton = undefined;
      this.boardGraphics = undefined;
      this.headingText = undefined;
      this.roomTag = undefined;
      this.slotVisuals = [];
      this.statusText = undefined;
      this.hintText = undefined;
    });
  }

  private relayout(width: number, height: number): void {
    const layout = computeLobbyLayout(width, height);
    const cx = Math.floor(width / 2);

    if (this.headingText) {
      this.headingText.setFontSize(layout.compact ? TYPE_SCALE.title : TYPE_SCALE.headline);
      this.headingText.setPosition(cx, layout.headingY);
    }

    if (this.roomTag) {
      // Clamp scale so even long room codes never overflow narrow viewports
      const tagRawWidth = Math.max(1, this.roomTag.width + 24);
      const maxScale = (width - 32) / tagRawWidth;
      const effectiveScale = Math.min(layout.tagScale, maxScale);
      this.roomTag.setScale(effectiveScale);
      this.roomTag.setPosition(layout.tagX, layout.tagY);
    }

    if (this.boardGraphics) {
      const gfx = this.boardGraphics;
      gfx.clear();

      // Overhead dispatch rail supporting the hanging room tag
      gfx.lineStyle(2, DEPOT_COLORS.yardLine, 1);
      gfx.beginPath();
      gfx.moveTo(layout.railLeft, layout.railY);
      gfx.lineTo(layout.railRight, layout.railY);
      gfx.strokePath();
      gfx.fillStyle(DEPOT_COLORS.yardLine, 1);
      gfx.fillRect(layout.railLeft, layout.railY - 4, 3, 8);
      gfx.fillRect(layout.railRight - 3, layout.railY - 4, 3, 8);

      // Dispatch board outer slab
      const board = layout.boardRect;
      gfx.fillStyle(DEPOT_COLORS.panel, 1);
      gfx.fillRoundedRect(board.x, board.y, board.width, board.height, 4);
      gfx.lineStyle(1.5, DEPOT_COLORS.yardLine, 1);
      gfx.strokeRoundedRect(board.x, board.y, board.width, board.height, 4);

      // Crew lockup slots
      const barWidth = layout.compact ? 5 : 6;
      const padX = layout.compact ? 10 : 14;
      const padY = layout.compact ? 8 : 12;

      for (let i = 0; i < this.slotVisuals.length; i += 1) {
        const visual = this.slotVisuals[i];
        const rect = layout.slotRects[i];
        if (!rect) continue;

        const occupied = visual.state.occupantName !== null;
        const slotFill = occupied ? DEPOT_COLORS.ink : DEPOT_COLORS.asphalt;
        const rimAlpha = occupied ? 1 : 0.7;

        gfx.fillStyle(slotFill, 1);
        gfx.fillRoundedRect(rect.x, rect.y, rect.width, rect.height, 3);

        // Crew colour dock stripe along the left edge, matching the bay's rounded corners
        gfx.fillStyle(visual.state.crew.rim, 1);
        gfx.fillRoundedRect(rect.x, rect.y, barWidth, rect.height, {
          tl: 3,
          tr: 0,
          br: 0,
          bl: 3,
        });

        // Crew colour rim around the bay
        gfx.lineStyle(1.5, visual.state.crew.rim, rimAlpha);
        gfx.strokeRoundedRect(rect.x, rect.y, rect.width, rect.height, 3);

        const contentLeft = rect.x + barWidth + padX;
        const occupantSize = occupied
          ? layout.compact
            ? TYPE_SCALE.lead
            : TYPE_SCALE.title
          : layout.compact
            ? TYPE_SCALE.small
            : TYPE_SCALE.body;
        visual.occupantLabel.setFontSize(occupantSize);

        const lineGap = layout.compact ? 4 : 6;
        const crewH = Math.ceil(visual.crewLabel.height);
        const occupantH = Math.ceil(visual.occupantLabel.height);
        const stackHeight = crewH + lineGap + occupantH;
        const crewTop = Math.max(
          rect.y + padY,
          Math.floor(rect.y + (rect.height - stackHeight) / 2),
        );

        visual.crewLabel.setPosition(contentLeft, crewTop);
        visual.occupantLabel.setPosition(contentLeft, crewTop + crewH + lineGap);

        // Flat sodium "You" tag pinned to the top-right corner of the local player's bay
        if (visual.localBadgeText) {
          const badgeW = Math.ceil(visual.localBadgeText.width) + 12;
          const badgeH = Math.ceil(visual.localBadgeText.height) + 6;
          const badgeX = rect.x + rect.width - padX - badgeW;
          const badgeY = crewTop - 1;

          gfx.fillStyle(DEPOT_COLORS.sodium, 1);
          gfx.fillRoundedRect(badgeX, badgeY, badgeW, badgeH, 2);
          visual.localBadgeText.setPosition(badgeX + badgeW / 2, badgeY + badgeH / 2);
        }
      }
    }

    if (this.statusText) {
      this.statusText.setWordWrapWidth(Math.max(220, width - 32), true);
      this.statusText.setPosition(cx, layout.statusY);
    }

    if (this.enterButton) {
      const btn = layout.buttonRect;
      this.enterButton.setLayout(btn.x + btn.width / 2, btn.y + btn.height / 2, btn.width, btn.height);
    }

    if (this.hintText) {
      this.hintText.setPosition(cx, layout.hintY);
    }
  }
}
