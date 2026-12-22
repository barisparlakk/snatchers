import { SeatClient, SnatchersProgramError, type RoundFeed, type SeatClientOptions } from "sdk";
import { CLIENT_SEND_INTERVAL_MS, type BotDifficulty, type PointPx } from "shared";
import {
  createBrain,
  createRng,
  type BotBrain,
  type BotIntent,
  type Rejection,
  type ScriptedGuarantees,
  type WorldView,
} from "../brain/index.js";
import { shortCreatureId, toWorldView } from "./view.js";

const REJECTIONS: ReadonlySet<string> = new Set<Rejection>([
  "InWall",
  "DoorLocked",
  "TooFast",
  "NotInRange",
  "AlreadyCarrying",
  "Stunned",
  "InsufficientCash",
  "NoFreePedestal",
  "NotOwner",
  "StaleMove",
  "EmptyBeltSlot",
  "EmptyPedestal",
  "NotCarrying",
  "InvalidPedestal",
  "DepositCrossingRequired",
]);

/**
 * How much later than the round's clock an action counts: that clock is one trip late, and an
 * action makes three more, because it fetches a blockhash first. A round trip to the devnet rollup
 * takes about 106 ms.
 */
export const ACTION_DELAY_MS = 200;

/** Three steps. More than that is never just on its way. */
const MAX_LAG_PX = 64;

/**
 * Bots hardly ever miss a purchase, and a new player does. The pause between two trips to the belt
 * keeps a crew about as rich as that player.
 */
const SHOP_PAUSE_MS: Record<BotDifficulty, number> = { easy: 45_000, normal: 42_000, hard: 32_000 };

export interface BotPlayerOptions extends Pick<
  SeatClientOptions,
  "feed" | "seat" | "signer" | "sessionToken"
> {
  difficulty: BotDifficulty;
  seed: number;
  guarantees?: ScriptedGuarantees;
  /** Seats known to be bots although they joined like players, so nobody hunts them as humans. */
  botSeats?: ReadonlySet<number>;
  onAction?: (intent: BotIntent, signature: string) => void;
  onError?: (error: unknown, intent: BotIntent | null) => void;
}

/** Plays one seat with a brain until `stop`. Runs in Node and in a browser page. */
export class BotPlayer {
  private readonly client: SeatClient;
  private readonly brain: BotBrain;
  private readonly timer: ReturnType<typeof setInterval>;
  /** Where the bot has walked to. The chain confirms these steps a moment later. */
  private position: PointPx;
  private acting = false;

  constructor(private readonly options: BotPlayerOptions) {
    this.client = new SeatClient({
      ...options,
      onBlocked: () => this.returnToConfirmed(),
      onMoveError: (error) => options.onError?.(error, null),
    });
    this.position = { x: this.client.state.x, y: this.client.state.y };
    this.brain = createBrain({
      seat: options.seat,
      difficulty: options.difficulty,
      rng: createRng(options.seed),
      guarantees: options.guarantees,
      shopPauseMs: SHOP_PAUSE_MS[options.difficulty],
    });
    this.timer = setInterval(() => this.tick(), CLIENT_SEND_INTERVAL_MS);
  }

  stop(): void {
    clearInterval(this.timer);
    this.client.stop();
  }

  private get feed(): RoundFeed {
    return this.options.feed;
  }

  private tick(): void {
    // A waiting action must reach the chain from where it was decided.
    if (this.acting) return;
    let view: WorldView;
    let intent: BotIntent;
    try {
      view = toWorldView(
        this.feed.snapshot,
        this.options.seat,
        this.feed.clock.now(),
        this.position,
        this.options.botSeats,
        { from: this.expectedPosition(), delaySec: ACTION_DELAY_MS / 1000 },
      );
      intent = this.brain.tick(view);
    } catch (error) {
      this.options.onError?.(error, null);
      return;
    }
    if (intent.kind === "idle") return;
    if (intent.kind === "move") {
      this.position = intent.to;
      this.client.mover.push(intent.to.x, intent.to.y);
      return;
    }
    this.acting = true;
    void this.perform(intent, view).finally(() => {
      this.acting = false;
    });
  }

  private async perform(intent: BotIntent, view: WorldView): Promise<void> {
    try {
      await this.arrive(intent);
      const signature = await this.send(intent);
      if (signature) this.options.onAction?.(intent, signature);
    } catch (error) {
      const name = error instanceof SnatchersProgramError ? error.errorName : undefined;
      if (name && REJECTIONS.has(name)) {
        this.brain.onRejected(intent, name as Rejection, view);
      } else {
        this.options.onError?.(error, intent);
      }
    }
  }

  private send(intent: BotIntent): Promise<string> | null {
    switch (intent.kind) {
      case "buy": {
        const item = this.feed.snapshot.room?.conveyor[intent.beltSlot];
        if (!item || shortCreatureId(item.creature.id) !== intent.expectedCreatureId) return null;
        return this.client.buy(intent.beltSlot, item.creature.id.toString());
      }
      case "place":
        return this.client.place(intent.pedestalIdx);
      case "grab":
        return this.client.grab(intent.seat, intent.pedestalIdx);
      case "deposit":
        return this.client.deposit();
      case "tag":
        return this.client.tag(intent.carrierSeat);
      case "drop":
        return this.client.drop();
      case "lockDoor":
        return this.client.lockDoor();
      case "buyInsurance":
        return this.client.buyInsurance(intent.pedestalIdx);
      case "sellToBank":
        return this.client.sellToBank(intent.pedestalIdx);
      default:
        return null;
    }
  }

  /**
   * Waits for the last steps to be confirmed, because the program checks range from there. A
   * creature on the belt and a thief move on in that time, so the brain aims those actions ahead.
   */
  private async arrive(intent: BotIntent): Promise<void> {
    if (intent.kind === "buy" || intent.kind === "tag") return;
    const deadline = Date.now() + 1_500;
    while (Date.now() < deadline) {
      const { x, y } = this.client.state;
      if (x === this.position.x && y === this.position.y) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    this.returnToConfirmed();
  }

  /** Where the chain will have this bot in a moment, going by the steps that were really sent. */
  private expectedPosition(): PointPx {
    const { state, mover } = this.client;
    const { position } = mover;
    const lagPx = Math.hypot(position.x - state.x, position.y - state.y);
    // This far behind, the chain has refused a step and with it all that follow.
    return lagPx > MAX_LAG_PX ? { x: state.x, y: state.y } : position;
  }

  private returnToConfirmed(): void {
    const { x, y } = this.client.state;
    this.position = { x, y };
    this.client.mover.reset(x, y);
  }
}
