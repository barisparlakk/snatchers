import type { Keypair, PublicKey } from "@solana/web3.js";
import { playCrew, type CrewMember } from "bots";
import {
  SnatchersClient,
  buildCashOutIx,
  createKeypairSigner,
  fetchRoom,
  findBasePda,
  findCreatureAssetPda,
  getRoomStateName,
  type ConnectionState,
  type CreatureRec,
} from "sdk";
import {
  GUEST_COSTS,
  GuestOnboardingError,
  isRoundOver,
  joinGuestRoom,
  runGuestLobby,
  seatPageCrew,
  startGuestSession,
  type GuestProgress,
} from "../../lib/onboarding";
import { explorerTxUrl, type ExplorerTarget } from "../../lib/wallet/cluster";
import type { FxBus } from "../fx/events";
import type { HudScoreboardRow } from "../hud/types";
import { scoreboard } from "./hudModel";
import { LiveRound } from "./liveRound";
import { bankValue } from "./roundEvents";

/** The round starts this long after the lobby opens, with at least the minimum seats taken. */
const START_AFTER_MS = 6_000;
/** Public RPCs refuse a network that asks too often, and friends may share one. */
const LOBBY_POLL_MS = 1_000;
/** A joined player waits this long, because the creator may still be waiting for friends. */
const ROUND_START_TIMEOUT_MS = 10 * 60_000;
const SETTLE_TIMEOUT_MS = 90_000;
/** The creator's page settles the round. Every other page steps in after this long. */
const CREATOR_SETTLES_WITHIN_MS = 12_000;
/** Two pages may finish the round at once. The slower one needs a moment to see it. */
const SETTLED_BY_OTHERS_MS = 8_000;

const SLOW_FUNDING_NOTE = "This can take up to two minutes. Just keep this page open.";

export interface LiveSessionStatus {
  readonly text: string;
  readonly detail?: string;
  /** Shown under the detail when this step takes long. */
  readonly slowNote?: string;
  /** This guest opened the room and can still wait for friends. */
  readonly canWait?: boolean;
}

export interface LiveSessionOptions {
  /** A room number, or anything else to open a new guest room. */
  roomParam: string;
  explorer: ExplorerTarget;
  faucetUrl: string | undefined;
  bus: FxBus;
  signal: AbortSignal;
  onStatus: (status: LiveSessionStatus) => void;
  /** Whether the player asked to wait for friends. The round starts once this turns false. */
  isHeld: () => boolean;
  /** The room is known now, so the page can put it in the address bar. */
  onRoom: (roomId: bigint) => void;
  onConnectionState: (state: ConnectionState) => void;
  onBell: () => void;
}

export interface OwnedCreature {
  readonly pedestalIdx: number;
  readonly creature: CreatureRec;
}

export interface CashedOut {
  readonly transactionUrl: string | null;
  readonly asset: string;
}

/** A guest in a room: from the first click to the cashed-out creature. */
export class LiveSession {
  private stopCrew: (() => void) | undefined;

  private constructor(
    readonly client: SnatchersClient,
    readonly round: LiveRound,
    readonly roomId: bigint,
    readonly room: PublicKey,
    private readonly burner: Keypair,
    private readonly explorer: ExplorerTarget,
    private readonly signal: AbortSignal,
  ) {}

  static async start(options: LiveSessionOptions): Promise<LiveSession> {
    const { signal, onStatus } = options;
    const client = new SnatchersClient({ l1RpcUrl: options.explorer.rpcUrl });
    const { connections } = client;
    const isRoomNumber = /^\d{1,20}$/.test(options.roomParam);
    const onboarding = {
      connections,
      faucetUrl: options.faucetUrl,
      onProgress: ({ step, label }: GuestProgress) =>
        onStatus({
          text: label,
          slowNote: step === "funding" ? SLOW_FUNDING_NOTE : undefined,
          canWait: !isRoomNumber,
        }),
    };
    const guest = isRoomNumber
      ? await joinGuestRoom(BigInt(options.roomParam), onboarding)
      : await startGuestSession(onboarding);
    signal.throwIfAborted();
    const { burner, roomId, room } = guest;
    options.onRoom(roomId);

    let crew: CrewMember[] = [];
    const state = await connections.withL1Fallback((conn) => fetchRoom(conn, room));
    if (state && isRoundOver(state)) {
      onStatus({ text: "Opening the results" });
    } else if (state?.creator.equals(burner.publicKey)) {
      const lobby = runGuestLobby({
        connections,
        burner,
        roomId,
        startShortAfterMs: START_AFTER_MS,
        pollIntervalMs: LOBBY_POLL_MS,
        isHeld: options.isHeld,
        signal,
        onProgress: ({ step, seats, maxPlayers }) =>
          onStatus({
            text: {
              waiting: "Waiting for the crews",
              delegating: "Moving the yard onto the rollup",
              starting: "Starting the belt",
              running: "Entering the depot",
            }[step],
            detail: step === "waiting" ? `${seats} of ${maxPlayers} seats taken` : undefined,
            canWait: step === "waiting",
          }),
      });
      [crew] = await Promise.all([
        seatPageCrew({
          client,
          burner,
          roomId,
          storage: window.sessionStorage,
          signal,
          isHeld: options.isHeld,
        }),
        lobby,
      ]);
    } else {
      onStatus({ text: "Waiting for the round to start" });
      await waitFor(
        async () => {
          const live = await client.fetchRoom(room).catch(() => null);
          return live !== null && getRoomStateName(live.state) !== "lobby";
        },
        ROUND_START_TIMEOUT_MS,
        "The room's creator didn't start the round",
        signal,
      );
    }

    const round = await LiveRound.open({
      client,
      room,
      authority: burner.publicKey,
      signer: guest.session.signer,
      sessionToken: guest.session.sessionToken,
      bus: options.bus,
      explorerTxUrl: (signature) => explorerTxUrl(signature, options.explorer),
      onConnectionState: options.onConnectionState,
      onBell: options.onBell,
      onError: (error) => console.warn("[round]", error),
    });
    const session = new LiveSession(client, round, roomId, room, burner, options.explorer, signal);
    if (signal.aborted) {
      await session.close();
      signal.throwIfAborted();
    }
    if (crew.length > 0 && !round.isOver) {
      session.stopCrew = playCrew(round.feed, crew, {
        onError: (error) => console.warn("[crew]", error),
      });
    }
    return session;
  }

  /** Brings the finished round back to Solana. Any player's page can do it; one is enough. */
  async settle(): Promise<void> {
    this.stopCrew?.();
    const isEnded = async () => {
      const room = await this.client.fetchRoom(this.room, "l1").catch(() => null);
      return room !== null && getRoomStateName(room.state) === "ended";
    };
    if (await isEnded()) return;
    const creator = this.round.snapshot.room?.creator;
    const isCreator = creator?.equals(this.burner.publicKey) ?? false;
    if (!isCreator && (await isTrueWithin(isEnded, CREATOR_SETTLES_WITHIN_MS, this.signal))) return;
    try {
      await this.client.settleRound(createKeypairSigner(this.burner), this.room);
    } catch (error) {
      if (await isTrueWithin(isEnded, SETTLED_BY_OTHERS_MS, this.signal)) return;
      throw error;
    }
    await waitFor(isEnded, SETTLE_TIMEOUT_MS, "The round hasn't reached Solana yet", this.signal);
  }

  /** Ranking from the newest state on the rollup. */
  ranking(): HudScoreboardRow[] {
    return scoreboard(this.round.snapshot, this.round.localSeat);
  }

  /** Ranking from the settled accounts on Solana. */
  async finalRanking(): Promise<HudScoreboardRow[]> {
    const settled = await this.client.fetchRoomSnapshot(this.room, "l1");
    return scoreboard(settled, this.round.localSeat);
  }

  /** The creatures this player owns on Solana after settlement, the most valuable first. */
  async ownedCreatures(): Promise<OwnedCreature[]> {
    const seat = this.round.localSeat;
    if (seat === null) return [];
    const base = await this.client.fetchBase(findBasePda(this.room, seat)[0], "l1");
    return (base?.pedestals ?? [])
      .flatMap((creature, pedestalIdx) => (creature ? [{ pedestalIdx, creature }] : []))
      .sort((a, b) => bankValue(b.creature) - bankValue(a.creature));
  }

  /** Whether the guest's burner still holds enough devnet SOL to mint one more NFT. */
  async canCashOut(): Promise<boolean> {
    const balance = await this.client.connections.withL1Fallback((conn) =>
      conn.getBalance(this.burner.publicKey),
    );
    return balance >= GUEST_COSTS.cashOut + GUEST_COSTS.reserve;
  }

  /** Mints a creature from the player's pedestal as an NFT in the player's wallet. */
  async cashOut({ pedestalIdx, creature }: OwnedCreature): Promise<CashedOut> {
    const creatureId = BigInt(creature.id.toString());
    const signature = await this.client.sendAndConfirmL1(
      createKeypairSigner(this.burner),
      buildCashOutIx({
        owner: this.burner.publicKey,
        room: this.room,
        baseIdx: this.round.localSeat!,
        pedestalIdx,
        creatureId,
      }),
    );
    return {
      transactionUrl: explorerTxUrl(signature, this.explorer),
      asset: findCreatureAssetPda(creatureId)[0].toBase58(),
    };
  }

  async close(): Promise<void> {
    this.stopCrew?.();
    await this.round.close();
  }
}

/** Turns any setup failure into something a player can act on. */
export function describeFailure(error: unknown): { title: string; detail: string } {
  if (error instanceof GuestOnboardingError) {
    if (error.step === "funding") {
      const wait = error.retryAfterSec;
      return {
        title: "No devnet SOL right now",
        detail: wait
          ? `The faucet is resting. Try again in ${Math.ceil(wait / 60)} min.`
          : error.message,
      };
    }
    return { title: "Couldn't get you into a room", detail: error.message };
  }
  return {
    title: "The round didn't open",
    detail: error instanceof Error ? error.message : "Something went wrong. Try again.",
  };
}

async function isTrueWithin(
  check: () => Promise<boolean>,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await new Promise((resolve) => setTimeout(resolve, 750));
    signal.throwIfAborted();
  }
  return false;
}

async function waitFor(
  check: () => Promise<boolean>,
  timeoutMs: number,
  message: string,
  signal: AbortSignal,
): Promise<void> {
  if (!(await isTrueWithin(check, timeoutMs, signal))) throw new Error(message);
}
