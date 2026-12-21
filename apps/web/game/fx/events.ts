export interface WorldPointPx {
  readonly x: number;
  readonly y: number;
}

/**
 * The only input of the effects and audio layers. `robbed` may be sent again while the
 * robbery runs to update the thief's position; it always ends with `robberyEnded` or `bell`.
 */
export type GameFxEvent =
  | {
      readonly type: "legendarySpawn";
      readonly xPx: number;
      readonly yPx: number;
      readonly speciesName: string;
    }
  | {
      readonly type: "robbed";
      readonly thiefSeat: number;
      readonly thiefPosPx: WorldPointPx;
      /** Whole cash, as printed on tags. */
      readonly value: number;
    }
  | {
      readonly type: "robberyEnded";
    }
  | {
      readonly type: "stealSuccess";
      /** Whole cash, as printed on tags. */
      readonly value: number;
      /** Real transaction link only. The overlay shows no link without it. */
      readonly explorerUrl?: string;
    }
  | {
      readonly type: "tagged";
      readonly role: "tagger" | "thief";
      readonly xPx: number;
      readonly yPx: number;
      /** Pedestal the creature returns to. The snap-back trail needs it. */
      readonly returnToPx?: WorldPointPx;
    }
  | {
      readonly type: "lockStarted";
      readonly seat: number;
    }
  | {
      readonly type: "lockEnding";
      readonly seat: number;
    }
  | {
      readonly type: "lockEnded";
      readonly seat: number;
    }
  | {
      readonly type: "incomeTick";
      readonly seat: number;
      readonly amount: number;
      /** Occupied pedestals to pop coins from. Defaults to rotating through the seat's own. */
      readonly pedestalPositionsPx?: readonly WorldPointPx[];
    }
  | { readonly type: "buy" }
  | { readonly type: "place" }
  | { readonly type: "sell" }
  | { readonly type: "grab" }
  | { readonly type: "actionRejected" }
  | {
      readonly type: "bellSoon";
      readonly secondsLeft: number;
    }
  | { readonly type: "bell" }
  | { readonly type: "uiClick" };

export type GameFxEventType = GameFxEvent["type"];

export type FxEventListener = (event: GameFxEvent) => void;

/**
 * Lightweight typed pub/sub event bus shared by the visual FX and audio layers.
 */
export class FxBus {
  private readonly listeners = new Set<FxEventListener>();

  public subscribe(listener: FxEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.unsubscribe(listener);
    };
  }

  public unsubscribe(listener: FxEventListener): void {
    this.listeners.delete(listener);
  }

  public emit(event: GameFxEvent): void {
    if (this.listeners.size === 0) return;
    // Snapshot listener list so unsubscribe inside a handler never skips siblings.
    for (const listener of Array.from(this.listeners)) {
      if (this.listeners.has(listener)) {
        listener(event);
      }
    }
  }

  public clear(): void {
    this.listeners.clear();
  }

  public get listenerCount(): number {
    return this.listeners.size;
  }
}

export function createFxBus(): FxBus {
  return new FxBus();
}
