import { describe, expect, it, vi } from "vitest";
import { GuestOnboardingError } from "../../../lib/onboarding/guest";

vi.mock("@/game/audio", () => ({}));
vi.mock("@/game/fx", () => ({}));
vi.mock("@/game/hud", () => ({}));
vi.mock("@/game/net", () => import("../../../game/net/liveSession"));
vi.mock("@/game/render3d/liveCamera", () => ({}));
vi.mock("@/game/render3d/labels3d.css", () => ({}));
vi.mock("@/game/settings", () => ({}));
vi.mock("@/game/tutorial", () => ({}));
vi.mock("./ArenaOverlays", () => ({ ArenaOverlays: () => null }));
vi.mock("./InviteFriends", () => ({ InviteFriends: () => null }));
vi.mock("./RoundOver", () => ({ RoundOver: () => null }));
vi.mock("next/link", () => ({ default: () => null }));

const { formatPlayFailure } = await import("./LivePlayClient");

describe("formatPlayFailure", () => {
  it("hides NEXT_PUBLIC_FAUCET_URL behind plain player text when guest funding is unconfigured", () => {
    const error = new GuestOnboardingError(
      "funding",
      "The faucet URL is not configured (NEXT_PUBLIC_FAUCET_URL)",
    );

    const failure = formatPlayFailure(error);

    expect(failure.title).not.toContain("NEXT_PUBLIC_FAUCET_URL");
    expect(failure.detail).not.toContain("NEXT_PUBLIC_FAUCET_URL");
    expect(failure.detail).toBe("Guest play isn't open yet. Try again later.");
  });

  it("preserves faucet retry guidance when the faucet rate-limits a guest", () => {
    const error = new GuestOnboardingError("funding", "Rate limited", undefined, 90);

    expect(formatPlayFailure(error)).toEqual({
      title: "No devnet SOL right now",
      detail: "The faucet is resting. Try again in 2 min.",
    });
  });

  it("passes other setup failures through without altering their message", () => {
    expect(formatPlayFailure(new Error("Room closed"))).toEqual({
      title: "The round didn't open",
      detail: "Room closed",
    });
  });
});
