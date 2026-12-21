export interface PauseableGame {
  isPaused: boolean;
  pause(): void;
  resume(): void;
}

export interface VisibilityDocument {
  readonly hidden: boolean;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
}

export interface ResizableWindow {
  readonly innerWidth: number;
  readonly innerHeight: number;
  addEventListener(type: "resize", listener: () => void): void;
  removeEventListener(type: "resize", listener: () => void): void;
}

export interface MeasurableContainer {
  readonly clientWidth: number;
  readonly clientHeight: number;
}

export function attachVisibilityPause(
  game: PauseableGame,
  doc: VisibilityDocument,
  onPauseChange?: (paused: boolean) => void,
): () => void {
  const syncVisibility = () => {
    if (doc.hidden) {
      if (!game.isPaused) {
        game.pause();
      }
      onPauseChange?.(true);
    } else {
      if (game.isPaused) {
        game.resume();
      }
      onPauseChange?.(false);
    }
  };

  if (doc.hidden) {
    syncVisibility();
  }

  doc.addEventListener("visibilitychange", syncVisibility);

  return () => {
    doc.removeEventListener("visibilitychange", syncVisibility);
  };
}

export function attachContainerResize(
  container: MeasurableContainer,
  win: ResizableWindow,
  onResize: (width: number, height: number) => void,
): () => void {
  let lastWidth = -1;
  let lastHeight = -1;

  const emitSize = () => {
    const width = Math.floor(container.clientWidth || win.innerWidth);
    const height = Math.floor(container.clientHeight || win.innerHeight);

    if (width <= 0 || height <= 0) {
      return;
    }

    if (width === lastWidth && height === lastHeight) {
      return;
    }

    lastWidth = width;
    lastHeight = height;
    onResize(width, height);
  };

  win.addEventListener("resize", emitSize);

  let observer: ResizeObserver | null = null;
  if (
    typeof ResizeObserver !== "undefined" &&
    typeof Element !== "undefined" &&
    container instanceof Element
  ) {
    observer = new ResizeObserver(() => {
      emitSize();
    });
    observer.observe(container);
  }

  return () => {
    win.removeEventListener("resize", emitSize);
    observer?.disconnect();
    observer = null;
  };
}
