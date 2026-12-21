import * as Phaser from "phaser";
import {
  DEPOT_COLORS,
  DISPLAY_FONT_FAMILY,
  RENDER_FONT_FAMILY,
  TYPE_SCALE,
} from "../render/palette";
import { SCENE_KEYS } from "../types";
import { createDepotButton, type DepotButtonHandle } from "../ui/button";
import { computeResultsLayout } from "../ui/dispatchLayout";
import { createShippingTag } from "../ui/tag";
import { notifySceneActive, readRoomId } from "./sceneHelpers";

export class ResultsScene extends Phaser.Scene {
  private titleText?: Phaser.GameObjects.Text;
  private resultsTag?: Phaser.GameObjects.Container;
  private statusText?: Phaser.GameObjects.Text;
  private lobbyButton?: DepotButtonHandle;
  private yardButton?: DepotButtonHandle;
  private focusedIndex: 0 | 1 = 0;

  constructor() {
    super(SCENE_KEYS.Results);
  }

  create(): void {
    notifySceneActive(this, SCENE_KEYS.Results);

    this.cameras.main.setBackgroundColor(DEPOT_COLORS.ink);
    const roomId = readRoomId(this);
    this.focusedIndex = 0;

    this.titleText = this.add
      .text(0, 0, "Round over", {
        fontFamily: DISPLAY_FONT_FAMILY,
        fontSize: `${TYPE_SCALE.display}px`,
        fontStyle: "800",
        color: DEPOT_COLORS.chalkHex,
      })
      .setOrigin(0.5);

    this.resultsTag = createShippingTag(this, {
      id: `results:${roomId}`,
      caption: "Room",
      value: roomId,
      stamp: "Results soon",
      x: 0,
      y: 0,
      minWidth: 236,
    });

    this.statusText = this.add
      .text(0, 0, "Round scores will appear here after each shift.", {
        fontFamily: RENDER_FONT_FAMILY,
        fontSize: `${TYPE_SCALE.body}px`,
        fontStyle: "400",
        color: DEPOT_COLORS.chalkMutedHex,
        align: "center",
      })
      .setOrigin(0.5);

    const goToLobby = () => {
      if (!this.scene.isActive(SCENE_KEYS.Results)) return;
      this.scene.start(SCENE_KEYS.Lobby);
    };

    const goToGame = () => {
      if (!this.scene.isActive(SCENE_KEYS.Results)) return;
      this.scene.start(SCENE_KEYS.Game);
    };

    this.lobbyButton = createDepotButton(this, {
      label: "Back to lobby",
      x: 0,
      y: 0,
      width: 220,
      height: 50,
      variant: "primary",
      focused: true,
      onActivate: goToLobby,
    });

    this.yardButton = createDepotButton(this, {
      label: "Enter the yard",
      x: 0,
      y: 0,
      width: 200,
      height: 50,
      variant: "secondary",
      focused: false,
      onActivate: goToGame,
    });

    this.relayout(this.scale.width, this.scale.height);

    const onResize = (gameSize: Phaser.Structs.Size) => {
      this.relayout(gameSize.width, gameSize.height);
    };
    this.scale.on(Phaser.Scale.Events.RESIZE, onResize);

    const setFocus = (index: 0 | 1) => {
      this.focusedIndex = index;
      this.lobbyButton?.setFocused(index === 0);
      this.yardButton?.setFocused(index === 1);
    };

    const onTab = (event: KeyboardEvent) => {
      event.preventDefault();
      setFocus(this.focusedIndex === 0 ? 1 : 0);
    };

    const onActivateFocused = () => {
      if (this.focusedIndex === 1) {
        goToGame();
      } else {
        goToLobby();
      }
    };

    this.input.keyboard?.on("keydown-TAB", onTab);
    this.input.keyboard?.once("keydown-ENTER", onActivateFocused);
    this.input.keyboard?.once("keydown-SPACE", onActivateFocused);
    this.input.keyboard?.once("keydown-G", goToGame);

    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.scale.off(Phaser.Scale.Events.RESIZE, onResize);
      this.input.keyboard?.off("keydown-TAB", onTab);
      this.input.keyboard?.off("keydown-ENTER", onActivateFocused);
      this.input.keyboard?.off("keydown-SPACE", onActivateFocused);
      this.input.keyboard?.off("keydown-G", goToGame);
      this.lobbyButton?.destroy();
      this.yardButton?.destroy();
      this.lobbyButton = undefined;
      this.yardButton = undefined;
      this.titleText = undefined;
      this.resultsTag = undefined;
      this.statusText = undefined;
    });
  }

  private relayout(width: number, height: number): void {
    const layout = computeResultsLayout(width, height);
    const cx = Math.floor(width / 2);

    if (this.titleText) {
      this.titleText.setFontSize(layout.compact ? TYPE_SCALE.headline : TYPE_SCALE.display);
      this.titleText.setPosition(cx, layout.titleY);
    }

    if (this.resultsTag) {
      const tagRawWidth = Math.max(1, this.resultsTag.width + 24);
      const maxScale = (width - 32) / tagRawWidth;
      const effectiveScale = Math.min(layout.tagScale, maxScale);
      this.resultsTag.setScale(effectiveScale);
      this.resultsTag.setPosition(layout.tagX, layout.tagY);
    }

    if (this.statusText) {
      this.statusText.setWordWrapWidth(Math.max(220, width - 48), true);
      this.statusText.setPosition(cx, layout.statusY);
    }

    if (this.lobbyButton) {
      const rect = layout.primaryButtonRect;
      this.lobbyButton.setLayout(
        rect.x + rect.width / 2,
        rect.y + rect.height / 2,
        rect.width,
        rect.height,
      );
    }

    if (this.yardButton) {
      const rect = layout.secondaryButtonRect;
      this.yardButton.setLayout(
        rect.x + rect.width / 2,
        rect.y + rect.height / 2,
        rect.width,
        rect.height,
      );
    }
  }
}
