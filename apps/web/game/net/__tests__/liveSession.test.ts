import { Keypair } from "@solana/web3.js";
import type { RoomAccount, SnatchersClient } from "sdk";
import { testSnapshot } from "sdk/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFxBus } from "../../fx/events";
import type { LiveRound } from "../liveRound";
import { LiveSession, type LiveSessionStatus } from "../liveSession";

const { startGuestSession } = vi.hoisted(() => ({ startGuestSession: vi.fn() }));
vi.mock("../../../lib/onboarding", async (original) => ({
  ...(await original<object>()),
  startGuestSession,
}));

/** A session at the bell, on the page of the creator or of another player. */
function sessionAtBell(options: { isCreator: boolean }) {
  const burner = Keypair.generate();
  const { room } = testSnapshot({
    room: options.isCreator ? { creator: burner.publicKey } : {},
  });
  let l1State: RoomAccount["state"] = { lobby: {} };
  const end = () => (l1State = { ended: {} });
  const settleRound = vi.fn(async () => void end());
  const client = {
    fetchRoom: async () => ({ ...room!, state: l1State }),
    settleRound,
  } as unknown as SnatchersClient;
  const Session = LiveSession as unknown as new (...args: unknown[]) => LiveSession;
  const session = new Session(
    client,
    { snapshot: { room } } as unknown as LiveRound,
    7n,
    Keypair.generate().publicKey,
    burner,
    {},
    new AbortController().signal,
  );
  return { session, settleRound, end };
}

describe("settling a round", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("starts right away on the creator's page", async () => {
    const { session, settleRound } = sessionAtBell({ isCreator: true });
    await session.settle();
    expect(settleRound).toHaveBeenCalledTimes(1);
  });

  it("falls to another player when the creator has left", async () => {
    const { session, settleRound } = sessionAtBell({ isCreator: false });
    const settled = session.settle();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(settleRound).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5_000);
    await settled;
    expect(settleRound).toHaveBeenCalledTimes(1);
  });

  it("leaves it to the creator when that works", async () => {
    const { session, settleRound, end } = sessionAtBell({ isCreator: false });
    const settled = session.settle();
    await vi.advanceTimersByTimeAsync(5_000);
    end();
    await vi.advanceTimersByTimeAsync(1_000);
    await settled;
    expect(settleRound).not.toHaveBeenCalled();
  });

  it("accepts that another page was faster", async () => {
    const { session, settleRound, end } = sessionAtBell({ isCreator: true });
    settleRound.mockImplementation(async () => {
      end();
      throw new Error("RoundNotSettling");
    });
    await expect(session.settle()).resolves.toBeUndefined();
  });
});

describe("opening a round", () => {
  it("has a word of patience for the devnet SOL only", async () => {
    startGuestSession.mockImplementation(async ({ onProgress }) => {
      onProgress({ step: "burner", label: "Creating your guest key" });
      onProgress({ step: "funding", label: "Getting devnet SOL" });
      onProgress({ step: "session", label: "Opening a game session" });
      throw new Error("far enough");
    });
    const statuses: LiveSessionStatus[] = [];
    const opened = LiveSession.start({
      roomParam: "lobby",
      explorer: { rpcUrl: "http://localhost:1" } as never,
      faucetUrl: undefined,
      bus: createFxBus(),
      signal: new AbortController().signal,
      onStatus: (status) => statuses.push(status),
      isHeld: () => false,
      onRoom: () => undefined,
      onConnectionState: () => undefined,
      onBell: () => undefined,
    });
    await expect(opened).rejects.toThrow("far enough");
    expect(statuses.map(({ slowNote }) => slowNote)).toEqual([
      undefined,
      expect.stringContaining("up to two minutes"),
      undefined,
    ]);
  });
});
