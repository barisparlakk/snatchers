import { Keypair, type PublicKey, type TransactionInstruction } from "@solana/web3.js";
import {
  MoveSender,
  RoundFeed,
  SNATCHERS_ERROR_BY_NAME,
  SnatchersProgramError,
  beltItemPosition,
  getCarryKindName,
  getSnatchersCoder,
  type BaseAccount,
  type BeltItem,
  type CreatureRec,
  type MoveSenderOptions,
  type PlayerStateAccount,
  type RoomAccount,
  type RoomSnapshot,
  type SnatchersClient,
  type SnatchersErrorName,
  type TransactionSigner,
} from "sdk";
import { testBeltItem, testCarried, testCreature, testSnapshot } from "sdk/testing";
import {
  ARENA_CONTRACT,
  CASH_SCALE,
  CONVEYOR_MAX_VISIBLE_ITEMS,
  CONVEYOR_SPAWN_INTERVAL_MS,
  DOOR_LOCK_DURATION_MS,
  DOOR_LOCK_RECHARGE_MS,
  INSURANCE_COST_MILLI,
  INSURANCE_DURATION_MS,
  INSURANCE_PAYOUT_BANK_VALUE_PCT,
  MUTATIONS,
  RARITIES,
  ROUND_DURATION_MS,
  SPECIES,
  STARTING_CASH,
  TAG_RANGE_PX,
  TAG_STUN_DURATION_MS,
  calcCreatureBankValueMilli,
  calcCreatureIncomeMilliPerSec,
  calcCreaturePrice,
  getMoveWindowSlots,
  isInsideBase,
  pruneMoveWindow,
  recordAcceptedMove,
  validateMove,
  type MoveWindowEntry,
  type MutationId,
  type PointPx,
  type RarityId,
  type SpeciesId,
} from "shared";
import { createRng, type Rng } from "../../brain/index.js";

type BN = CreatureRec["id"];
const BigNum = testCreature(1).id.constructor as new (value: number | string) => BN;
const bn = (value: number) => new BigNum(value);

const MS_PER_SLOT = 10;
const slots = (ms: number) => ms / MS_PER_SLOT;
const START_SLOT = 1_000;
const { startPx, lengthPx } = ARENA_CONTRACT.belt;

/** One way to the rollup or back: moves show up in room state after p50 106 ms and p95 250 ms. */
export const DEVNET_LATENCY = { medianMs: 48, spread: 0.7 };

interface Seat {
  readonly keypair: Keypair;
  recentMoves: MoveWindowEntry[];
  sequence: number;
}

/** Every action the program saw, by instruction name and result. */
export type ActionLog = Record<string, Record<string, number>>;

export interface FakeChainOptions {
  seats: readonly number[];
  seed: number;
  latency?: { medianMs: number; spread: number };
}

/**
 * An in-memory rollup with the round rules of the program and the delays of devnet. Moves travel
 * one way before they count, state travels one way before anybody sees it, and an action fetches a
 * blockhash first, so it lands after three. Run it on fake timers.
 */
export class FakeChain {
  readonly actions: ActionLog = {};
  readonly client: SnatchersClient;
  private readonly rng: Rng;
  private readonly startedAt = Date.now();
  private readonly seats = new Map<number, Seat>();
  private readonly timers: ReturnType<typeof setInterval>[] = [];
  private snapshot: RoomSnapshot;
  private readonly listeners = new Set<(next: RoomSnapshot) => void>();
  private lastDeliveryAt = 0;
  private spawned = 0;

  constructor(private readonly options: FakeChainOptions) {
    this.rng = createRng(options.seed);
    const base = testSnapshot({ seats: 6, slot: START_SLOT });
    const has = (seat: number) => options.seats.includes(seat);
    for (const seat of options.seats) {
      const seed = new Uint8Array(32).fill(seat + 1);
      this.seats.set(seat, { keypair: Keypair.fromSeed(seed), recentMoves: [], sequence: 0 });
    }
    const empty = testSnapshot({ seats: 0 }).room!.players[0]!;
    this.snapshot = {
      ...base,
      roomId: BigInt(options.seed),
      room: {
        ...base.room!,
        id: bn(options.seed),
        maxPlayers: options.seats.length,
        players: base.room!.players.map((_, seat) => (has(seat) ? this.key(seat) : empty)),
        startSlot: bn(START_SLOT),
        endSlot: bn(START_SLOT + slots(ROUND_DURATION_MS)),
      },
      players: new Map(
        [...base.players].flatMap(([seat, player]) =>
          has(seat)
            ? [
                [
                  seat,
                  {
                    ...player,
                    authority: this.key(seat),
                    state: {
                      ...player.state,
                      authority: this.key(seat),
                      cash: bn(STARTING_CASH * CASH_SCALE),
                    },
                  },
                ] as const,
              ]
            : [],
        ),
      ),
      bases: new Map(
        [...base.bases].flatMap(([seat, account]) =>
          has(seat)
            ? [[seat, { ...account, state: { ...account.state, owner: this.key(seat) } }] as const]
            : [],
        ),
      ),
    };
    this.client = this.createClient();
    this.crank();
    this.timers.push(setInterval(() => this.crank(), 1_000));
  }

  stop(): void {
    for (const timer of this.timers) clearInterval(timer);
    this.listeners.clear();
  }

  keypair(seat: number): Keypair {
    return this.seats.get(seat)!.keypair;
  }

  openFeed(): Promise<RoundFeed> {
    return RoundFeed.open(this.client, this.snapshot.roomAddress);
  }

  get slot(): number {
    return START_SLOT + Math.floor((Date.now() - this.startedAt) / MS_PER_SLOT);
  }

  player(seat: number): PlayerStateAccount {
    return this.snapshot.players.get(seat)!.state;
  }

  base(seat: number): BaseAccount {
    return this.snapshot.bases.get(seat)!.state;
  }

  get room(): RoomAccount {
    return this.snapshot.room!;
  }

  /** Cash and bank value of the pedestals, in whole cash. */
  netWorth(seat: number): number {
    const stored = this.base(seat).pedestals.reduce((sum, item) => sum + bankMilli(item), 0);
    return (Number(this.player(seat).cash) + stored) / CASH_SCALE;
  }

  setPlayer(seat: number, change: Partial<PlayerStateAccount>): void {
    const player = this.snapshot.players.get(seat)!;
    const players = new Map(this.snapshot.players);
    players.set(seat, { ...player, state: { ...player.state, ...change } });
    this.publish({ players });
  }

  setBase(seat: number, change: Partial<BaseAccount>): void {
    const base = this.snapshot.bases.get(seat)!;
    const bases = new Map(this.snapshot.bases);
    bases.set(seat, { ...base, state: { ...base.state, ...change } });
    this.publish({ bases });
  }

  setRoom(change: Partial<RoomAccount>): void {
    this.publish({ room: { ...this.room, ...change } });
  }

  private key(seat: number): PublicKey {
    return this.keypair(seat).publicKey;
  }

  private seatOf(key: PublicKey): number {
    return this.options.seats.find((seat) => this.key(seat).equals(key))!;
  }

  // ---- Network ----------------------------------------------------------------------------------

  private delay(): number {
    const { medianMs, spread } = this.options.latency ?? DEVNET_LATENCY;
    const normal = Math.sqrt(-2 * Math.log(1 - this.rng())) * Math.cos(2 * Math.PI * this.rng());
    return medianMs * Math.exp(spread * normal);
  }

  private travel(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, this.delay()));
  }

  private publish(change: Partial<RoomSnapshot>): void {
    const next = { ...this.snapshot, ...change, slot: this.slot };
    this.snapshot = next;
    // One socket delivers updates in order.
    this.lastDeliveryAt = Math.max(this.lastDeliveryAt, Date.now() + this.delay());
    setTimeout(() => {
      for (const listener of this.listeners) listener({ ...next, timestampMs: Date.now() });
    }, this.lastDeliveryAt - Date.now());
  }

  private createClient(): SnatchersClient {
    const client = {
      fetchRoomSnapshot: async () => ({ ...this.snapshot, timestampMs: Date.now() }),
      subscribeRoom: (_room: unknown, listener: (next: RoomSnapshot) => void) => {
        this.listeners.add(listener);
        const close = async () => void this.listeners.delete(listener);
        return Object.assign(close, { resync: async () => undefined });
      },
      createMoveSender: (signer: TransactionSigner, params: Omit<MoveSenderOptions, "send">) => {
        const seat = this.seatOf(signer.publicKey);
        let sequence = 0;
        let lastArrivalAt = 0;
        return new MoveSender({
          ...params,
          send: async (to) => {
            const mine = ++sequence;
            // A late move holds up the ones behind it. They hardly ever overtake each other.
            lastArrivalAt = Math.max(lastArrivalAt + 1, Date.now() + this.delay());
            await new Promise((resolve) => setTimeout(resolve, lastArrivalAt - Date.now()));
            this.move(seat, to, mine);
            return { signature: "move", clientSequence: BigInt(mine) };
          },
        });
      },
      sendAndConfirmEr: async (signer: TransactionSigner, ix: TransactionInstruction) => {
        await this.travel();
        await this.travel();
        await this.travel();
        const failure = this.execute(this.seatOf(signer.publicKey), ix);
        await this.travel();
        if (failure) {
          throw new SnatchersProgramError(SNATCHERS_ERROR_BY_NAME.get(failure)!);
        }
        return "signature";
      },
      connections: {
        reconnectEr: () => undefined,
        withL1Fallback: async () => [],
      },
    };
    return client as unknown as SnatchersClient;
  }

  // ---- Program ----------------------------------------------------------------------------------

  private move(index: number, to: PointPx, sequence: number): void {
    const seat = this.seats.get(index)!;
    const log = (this.actions.move ??= {});
    const note = (result: string) => (log[result] = (log[result] ?? 0) + 1);
    if (sequence <= seat.sequence) return void note("StaleMove");
    const { slot } = this;
    const state = this.player(index);
    const from = { x: state.x, y: state.y };
    const windowSlots = getMoveWindowSlots(MS_PER_SLOT);
    seat.recentMoves = pruneMoveWindow(seat.recentMoves, slot, windowSlots);
    const result = validateMove(from, to, {
      playerBaseIndex: index,
      carrying: state.carrying !== null,
      stunnedUntilSlot: state.stunnedUntilSlot.toNumber(),
      nowSlot: slot,
      bases: ARENA_CONTRACT.bases.map((base) => ({
        baseIndex: base.index,
        active: this.seats.has(base.index),
        lockUntilSlot: this.snapshot.bases.get(base.index)?.state.lockUntilSlot.toNumber() ?? 0,
      })),
      rateLimit: { nowSlot: slot, recentMoves: seat.recentMoves, msPerSlot: MS_PER_SLOT },
    });
    note(result.ok ? "ok" : result.reason);
    if (!result.ok) return;
    seat.sequence = sequence;
    seat.recentMoves = recordAcceptedMove(seat.recentMoves, slot, from, to, windowSlots);
    const home = ARENA_CONTRACT.bases[index]!;
    let crossing = state.depositCrossingCreatureId;
    if (!state.carrying || !isInsideBase(to, home)) crossing = null;
    else if (!isInsideBase(from, home)) crossing = state.carrying.creature.id;
    this.setPlayer(index, { ...to, depositCrossingCreatureId: crossing });
  }

  private execute(seat: number, ix: TransactionInstruction): SnatchersErrorName | null {
    const decoded = getSnatchersCoder().instruction as unknown as {
      decode(data: Uint8Array): { name: string; data: Record<string, unknown> };
    };
    const { name, data } = decoded.decode(ix.data);
    const failure = this.run(seat, name, data);
    const log = (this.actions[name] ??= {});
    log[failure ?? "ok"] = (log[failure ?? "ok"] ?? 0) + 1;
    return failure;
  }

  private run(
    seat: number,
    name: string,
    data: Record<string, unknown>,
  ): SnatchersErrorName | null {
    const { slot } = this;
    const me = this.player(seat);
    const base = this.base(seat);
    const home = ARENA_CONTRACT.bases[seat]!;
    if (slot >= this.room.endSlot.toNumber()) return "RoundNotRunning";
    const stunned = slot < me.stunnedUntilSlot.toNumber();
    if (stunned && ["buy", "grab", "tag"].includes(name)) return "Stunned";
    const pedestal = Number(data.pedestalIdx);

    switch (name) {
      case "buy": {
        if (me.carrying) return "AlreadyCarrying";
        const beltSlot = Number(data.beltSlot);
        const item = this.room.conveyor[beltSlot];
        if (!item?.creature.id.eq(data.expectedCreatureId as BN)) return "EmptyBeltSlot";
        const at = beltItemPosition(item, slot, MS_PER_SLOT);
        if (!at) return "EmptyBeltSlot";
        if (distance(me, at) > TAG_RANGE_PX) return "NotInRange";
        const cash = Number(me.cash) - item.creature.price * CASH_SCALE;
        if (cash < 0) return "InsufficientCash";
        this.setBelt(beltSlot, null);
        this.setPlayer(seat, {
          cash: bn(cash),
          carrying: testCarried(item.creature, "bought", seat, 255),
          depositCrossingCreatureId: null,
        });
        return null;
      }
      case "place": {
        if (!isInsideBase(me, home)) return "NotInRange";
        if (!me.carrying) return "NotCarrying";
        if (isStolen(me)) return "DepositCrossingRequired";
        if (!isFree(base, pedestal)) return "NoFreePedestal";
        this.setPedestal(seat, pedestal, me.carrying.creature);
        this.setPlayer(seat, { carrying: null, depositCrossingCreatureId: null });
        return null;
      }
      case "grab": {
        const rival = Number(data.baseIdx);
        const theirs = ARENA_CONTRACT.bases[rival]!;
        const at = theirs.pedestals[pedestal]!.px;
        if (me.carrying) return "AlreadyCarrying";
        if (!isInsideBase(me, theirs) || distance(me, at) > TAG_RANGE_PX) return "NotInRange";
        const creature = this.base(rival).pedestals[pedestal];
        if (!creature) return "EmptyPedestal";
        this.setPedestal(rival, pedestal, null, true);
        this.setPlayer(seat, {
          carrying: testCarried(creature, "stolen", rival, pedestal),
          depositCrossingCreatureId: null,
        });
        return null;
      }
      case "tag": {
        const carrier = Number(data.carrierBaseIdx);
        const thief = this.player(carrier);
        if (!thief.carrying) return "NotCarrying";
        if (!isStolen(thief) || thief.carrying.fromBase !== seat) return "NotOwner";
        if (distance(me, thief) > TAG_RANGE_PX) return "NotInRange";
        this.setPedestal(seat, thief.carrying.fromPedestal, thief.carrying.creature);
        this.setPlayer(carrier, {
          carrying: null,
          depositCrossingCreatureId: null,
          stunnedUntilSlot: bn(slot + slots(TAG_STUN_DURATION_MS)),
        });
        return null;
      }
      case "deposit": {
        const { carrying } = me;
        if (!carrying) return "NotCarrying";
        const crossed = me.depositCrossingCreatureId?.eq(carrying.creature.id);
        if (!crossed || !isInsideBase(me, home)) return "DepositCrossingRequired";
        const free = base.pedestals.findIndex((_, index) => isFree(base, index));
        if (free < 0) return "NoFreePedestal";
        if (isStolen(me)) {
          const victim = this.base(carrying.fromBase);
          if (victim.insuredUntilSlot[carrying.fromPedestal]!.toNumber() > slot) {
            const payout = (bankMilli(carrying.creature) * INSURANCE_PAYOUT_BANK_VALUE_PCT) / 100;
            this.addCash(carrying.fromBase, payout);
          }
          this.setPedestal(carrying.fromBase, carrying.fromPedestal, null);
        }
        const { creature } = carrying;
        const stealCount = creature.stealCount + (isStolen(me) ? 1 : 0);
        this.setPedestal(seat, free, { ...creature, stealCount });
        this.setPlayer(seat, { carrying: null, depositCrossingCreatureId: null });
        return null;
      }
      case "drop": {
        const { carrying } = me;
        if (!carrying) return "NotCarrying";
        if (ARENA_CONTRACT.bases.some((other) => isInsideBase(me, other))) return "NotInRange";
        if (isStolen(me)) {
          this.setPedestal(carrying.fromBase, carrying.fromPedestal, carrying.creature);
        } else {
          const free = this.room.conveyor.findIndex(
            (item) => !item || !beltItemPosition(item, slot, MS_PER_SLOT),
          );
          if (free < 0) return "BeltFull";
          const position = Math.min(Math.max(0, me.x - startPx.x), lengthPx - 1);
          this.setBelt(free, beltItem(carrying.creature, position, slot, position > lengthPx / 2));
        }
        this.setPlayer(seat, { carrying: null, depositCrossingCreatureId: null });
        return null;
      }
      case "lockDoor": {
        if (slot < base.lockReadySlot.toNumber()) return "LockRecharging";
        const until = slot + slots(DOOR_LOCK_DURATION_MS);
        this.setBase(seat, {
          lockUntilSlot: bn(until),
          lockReadySlot: bn(until + slots(DOOR_LOCK_RECHARGE_MS)),
        });
        return null;
      }
      case "buyInsurance": {
        if (!isInsideBase(me, home)) return "NotInRange";
        if (!base.pedestals[pedestal]) return "EmptyPedestal";
        if (Number(me.cash) < INSURANCE_COST_MILLI) return "InsufficientCash";
        this.addCash(seat, -INSURANCE_COST_MILLI);
        const insured = [...base.insuredUntilSlot];
        insured[pedestal] = bn(slot + slots(INSURANCE_DURATION_MS));
        this.setBase(seat, { insuredUntilSlot: insured });
        return null;
      }
      case "sellToBank": {
        if (!isInsideBase(me, home)) return "NotInRange";
        const creature = base.pedestals[pedestal];
        if (!creature) return "EmptyPedestal";
        this.setPedestal(seat, pedestal, null);
        this.addCash(seat, bankMilli(creature));
        return null;
      }
      default:
        throw new Error(`The fake chain has no ${name}`);
    }
  }

  private crank(): void {
    const { slot } = this;
    if (slot > this.room.endSlot.toNumber()) return;
    for (const seat of this.options.seats) {
      const income = this.base(seat).pedestals.reduce(
        (sum, creature) => sum + (creature?.incomeMilli ?? 0),
        0,
      );
      if (income > 0 && slot > START_SLOT) this.addCash(seat, income);
    }
    const conveyor = this.room.conveyor.map((item) =>
      item && beltItemPosition(item, slot, MS_PER_SLOT) ? item : null,
    );
    const free = conveyor.indexOf(null);
    if (slot >= this.room.nextSpawnSlot.toNumber() && free >= 0) {
      conveyor[free] = beltItem(this.roll(), lengthPx / 2, slot, this.spawned % 2 === 0);
      this.setRoom({ conveyor, nextSpawnSlot: bn(slot + slots(CONVEYOR_SPAWN_INTERVAL_MS)) });
    } else {
      this.setRoom({ conveyor });
    }
  }

  private roll(): CreatureRec {
    const species = this.pick(SPECIES, (item) => item.spawnWeight).id as SpeciesId;
    const rarity = this.pick(RARITIES, (item) => item.chanceBps).id as RarityId;
    const mutation = this.pick(MUTATIONS, (item) => item.chanceBps).id as MutationId;
    return testCreature(++this.spawned, {
      species,
      rarity,
      mutation,
      price: calcCreaturePrice(species, rarity),
      incomeMilli: calcCreatureIncomeMilliPerSec(species, rarity, mutation),
    });
  }

  private pick<T>(items: readonly T[], weight: (item: T) => number): T {
    let left = this.rng() * items.reduce((sum, item) => sum + weight(item), 0);
    return items.find((item) => (left -= weight(item)) <= 0) ?? items.at(-1)!;
  }

  private addCash(seat: number, milli: number): void {
    this.setPlayer(seat, { cash: bn(Number(this.player(seat).cash) + Math.round(milli)) });
  }

  setBelt(index: number, item: BeltItem | null): void {
    const conveyor = [...this.room.conveyor];
    if (index >= CONVEYOR_MAX_VISIBLE_ITEMS) throw new RangeError("The belt has five places");
    conveyor[index] = item;
    this.setRoom({ conveyor });
  }

  setPedestal(seat: number, index: number, creature: CreatureRec | null, reserve = false): void {
    const base = this.base(seat);
    const pedestals = [...base.pedestals];
    pedestals[index] = creature;
    const bit = 1 << index;
    const reservedPedestals = reserve
      ? base.reservedPedestals | bit
      : base.reservedPedestals & ~bit;
    this.setBase(seat, { pedestals, reservedPedestals });
  }
}

function beltItem(creature: CreatureRec, position: number, slot: number, fromRight: boolean) {
  return testBeltItem(creature, { position, spawnSlot: bn(slot), fromRight });
}

function distance(a: PointPx, b: PointPx): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function isStolen(player: PlayerStateAccount): boolean {
  return player.carrying !== null && getCarryKindName(player.carrying.kind) === "stolen";
}

function isFree(base: BaseAccount, index: number): boolean {
  return !base.pedestals[index] && (base.reservedPedestals & (1 << index)) === 0;
}

function bankMilli(creature: CreatureRec | null): number {
  if (!creature) return 0;
  const { species, rarity, mutation } = creature;
  return calcCreatureBankValueMilli(
    species as SpeciesId,
    rarity as RarityId,
    mutation as MutationId,
  );
}
