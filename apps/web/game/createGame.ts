import * as Phaser from "phaser";
import { attachContainerResize, attachVisibilityPause } from "./lifecycle";
import { BootScene, GameScene, LobbyScene, ResultsScene } from "./scenes";
import {
  REGISTRY_KEYS,
  type GameHandle,
  type GameMountOptions,
  type SceneKey,
} from "./types";

export function createGame(
  container: HTMLElement,
  options: GameMountOptions,
): GameHandle {
  let activeScene: SceneKey | null = null;
  let destroyed = false;

  const initialWidth = Math.max(1, Math.floor(container.clientWidth || window.innerWidth));
  const initialHeight = Math.max(1, Math.floor(container.clientHeight || window.innerHeight));

  const handleSceneChange = (scene: SceneKey) => {
    activeScene = scene;
    options.onSceneChange?.(scene);
  };

  const config: Phaser.Types.Core.GameConfig = {
    type: Phaser.AUTO,
    parent: container,
    backgroundColor: "#0f172a",
    disableContextMenu: true,
    scale: {
      mode: Phaser.Scale.RESIZE,
      autoCenter: Phaser.Scale.NO_CENTER,
      width: initialWidth,
      height: initialHeight,
    },
    callbacks: {
      preBoot: (bootingGame) => {
        bootingGame.registry.set(REGISTRY_KEYS.roomId, options.roomId);
        bootingGame.registry.set(REGISTRY_KEYS.onSceneChange, handleSceneChange);
      },
    },
    scene: [BootScene, LobbyScene, GameScene, ResultsScene],
  };

  const game = new Phaser.Game(config);

  const onCorePause = () => {
    options.onPauseChange?.(true);
  };
  const onCoreResume = () => {
    options.onPauseChange?.(false);
  };

  game.events.on(Phaser.Core.Events.PAUSE, onCorePause);
  game.events.on(Phaser.Core.Events.RESUME, onCoreResume);

  const detachVisibility = attachVisibilityPause(game, document, options.onPauseChange);

  const detachResize = attachContainerResize(container, window, (width, height) => {
    if (destroyed || !game.scale) return;
    if (game.scale.width !== width || game.scale.height !== height) {
      game.scale.setParentSize(width, height);
    }
  });

  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      detachVisibility();
      detachResize();
      game.events.off(Phaser.Core.Events.PAUSE, onCorePause);
      game.events.off(Phaser.Core.Events.RESUME, onCoreResume);
      game.destroy(true);
    },
    getActiveScene() {
      return activeScene;
    },
    isPaused() {
      return game.isPaused;
    },
  };
}
