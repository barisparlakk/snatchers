"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createGameAudioController, type GameAudioController } from "@/game/audio";
import { createFxBus, FxOverlay, type WorldProjector } from "@/game/fx";
import { Hud, type HudViewModel } from "@/game/hud";
import { LiveSession, describeFailure } from "@/game/net";
import type { Arena3DController } from "@/game/render3d/Arena3DController";
import { resolvePlayQuality } from "@/game/render3d/liveCamera";
import { SettingsPanel, useEffectiveReducedMotion } from "@/game/settings";
import {
  TutorialOverlay,
  type TutorialObservation,
  type TutorialWorldContext,
} from "@/game/tutorial";
import type { ExplorerTarget } from "@/lib/wallet/cluster";
import { Arena3DProvider, type Arena3DContextValue } from "./Arena3DContext";
import { ArenaOverlays } from "./ArenaOverlays";
import { InviteFriends } from "./InviteFriends";
import { RoundOver } from "./RoundOver";
import { SlowNote } from "./SlowNote";
import "@/game/render3d/labels3d.css";
import styles from "./play.module.css";
import live from "./live.module.css";

const HUD_REFRESH_MS = 100;

/** Turns a setup error into player-facing text without exposing internal config variable names. */
export function formatPlayFailure(error: unknown): { title: string; detail: string } {
  const failure = describeFailure(error);
  if (failure.detail.includes("NEXT_PUBLIC_FAUCET_URL")) {
    return {
      title: "Can't open a guest round",
      detail: "Guest play isn't open yet. Try again later.",
    };
  }
  return failure;
}

type Phase =
  | {
      readonly kind: "opening";
      readonly text: string;
      readonly detail?: string;
      readonly slowNote?: string;
      readonly canWait?: boolean;
    }
  | { readonly kind: "playing" }
  | { readonly kind: "over" }
  | { readonly kind: "failed"; readonly title: string; readonly detail: string };

interface HudFrame {
  readonly model: HudViewModel;
  readonly observation: TutorialObservation;
  readonly world: TutorialWorldContext;
}

interface LivePlayClientProps {
  readonly roomId: string;
  readonly explorer: ExplorerTarget;
  readonly faucetUrl: string | undefined;
}

/** A real round on the rollup, from the guest's first click to the results. */
export function LivePlayClient({ roomId, explorer, faucetUrl }: LivePlayClientProps) {
  const [bus] = useState(createFxBus);
  const [attempt, setAttempt] = useState(0);
  const [phase, setPhase] = useState<Phase>({ kind: "opening", text: "Opening the depot" });
  const [session, setSession] = useState<LiveSession | null>(null);
  const [frame, setFrame] = useState<HudFrame | null>(null);
  const [online, setOnline] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [controller, setController] = useState<Arena3DController | null>(null);
  const [arenaError, setArenaError] = useState(false);
  const reducedMotion = useEffectiveReducedMotion();
  const stageRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<Arena3DController | null>(null);
  const audioRef = useRef<GameAudioController | null>(null);
  /** The room this page opened, so "Try again" returns to it instead of paying for another one. */
  const openedRoomRef = useRef<string | null>(null);
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [isHeld, setIsHeld] = useState(false);
  const isHeldRef = useRef(false);
  const hold = useCallback((held: boolean) => {
    isHeldRef.current = held;
    setIsHeld(held);
  }, []);

  useEffect(() => {
    const audio = createGameAudioController(bus);
    audioRef.current = audio;
    const unlock = () => {
      audio.unlock();
      audio.startMusic();
    };
    window.addEventListener("pointerdown", unlock, { once: true });
    window.addEventListener("keydown", unlock, { once: true });
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
      audioRef.current = null;
      audio.dispose();
    };
  }, [bus]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    let instance: Arena3DController | null = null;
    let cancelled = false;
    void import("@/game/render3d/Arena3DController")
      .then(({ Arena3DController: Controller }) => {
        if (cancelled) return;
        const coarse = window.matchMedia("(pointer: coarse)").matches;
        const quality = resolvePlayQuality(window.location.search, coarse);
        instance = new Controller(stage, { mode: "live", quality });
        controllerRef.current = instance;
        setController(instance);
      })
      .catch(() => {
        if (!cancelled) setArenaError(true);
      });
    return () => {
      cancelled = true;
      controllerRef.current = null;
      setController(null);
      instance?.dispose();
    };
  }, []);

  useEffect(() => controller?.attachFx(bus, reducedMotion), [controller, bus, reducedMotion]);

  useEffect(() => {
    const abort = new AbortController();
    let opened: LiveSession | null = null;
    // Strict Mode mounts twice in development. The timer keeps that from opening two rooms.
    const timer = window.setTimeout(() => {
      LiveSession.start({
        roomParam: openedRoomRef.current ?? roomId,
        explorer,
        faucetUrl,
        bus,
        signal: abort.signal,
        isHeld: () => isHeldRef.current,
        onStatus: (status) => {
          if (!abort.signal.aborted) setPhase({ kind: "opening", ...status });
        },
        onRoom: (id) => {
          openedRoomRef.current = String(id);
          window.history.replaceState(null, "", `/play/${id}${window.location.search}`);
          setInviteUrl(`${window.location.origin}/play/${id}`);
        },
        onConnectionState: (state) => setOnline(state === "connected"),
        onBell: () => {
          // Before the session is open, the code below reads `isOver` instead.
          if (!abort.signal.aborted && opened) setPhase({ kind: "over" });
        },
      }).then(
        (started) => {
          opened = started;
          if (abort.signal.aborted) {
            void started.close();
            return;
          }
          audioRef.current?.setLocalSeat(started.round.localSeat);
          setSession(started);
          setPhase({ kind: started.round.isOver ? "over" : "playing" });
        },
        (error: unknown) => {
          if (abort.signal.aborted) return;
          console.warn("[play]", error);
          // The lobby may still be running. It must not go on without this page.
          abort.abort();
          setPhase({ kind: "failed", ...formatPlayFailure(error) });
        },
      );
    }, 0);
    return () => {
      window.clearTimeout(timer);
      abort.abort();
      setSession(null);
      void opened?.close();
    };
  }, [roomId, explorer, faucetUrl, bus, attempt]);

  // Movement and drawing run on animation frames, outside React.
  useEffect(() => {
    if (!controller || !session) return;
    const { round } = session;
    let last = performance.now();
    let basesAt = 0;
    let raf = window.requestAnimationFrame(function step(now) {
      const next = round.frame(controller.getInputState().getMoveVector(), now - last);
      last = now;
      controller.setPlayers(next.players, 0);
      controller.setCreatures(next.creatures);
      if (now - basesAt > HUD_REFRESH_MS) {
        basesAt = now;
        controller.setBases(next.bases);
      }
      raf = window.requestAnimationFrame(step);
    });
    return () => window.cancelAnimationFrame(raf);
  }, [controller, session]);

  useEffect(() => {
    if (!session) return;
    const { round } = session;
    const refresh = () => {
      const now = Date.now();
      const model = round.hud(now);
      const position = round.position;
      if (!model || !position) return;
      audioRef.current?.setListenerPosition(position);
      setFrame({
        model,
        observation: { nowMs: now, ...round.progress() },
        world: {
          playerPx: position,
          localBaseIndex: model.localBaseIndex,
          bases: [...round.snapshot.bases.values()].map(({ seatIndex, state }) => ({
            baseIndex: seatIndex,
            active: true,
            locked: round.feed.clock.msUntil(state.lockUntilSlot.toNumber(), now) > 0,
            occupiedPedestals: state.pedestals.flatMap((item, index) => (item ? [index] : [])),
          })),
        },
      });
    };
    refresh();
    const timer = window.setInterval(refresh, HUD_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [session]);

  const isPlaying = phase.kind === "playing";
  useEffect(() => {
    if (!controller || !session || !isPlaying) return;
    const { round } = session;
    return controller.getInputState().onAction(({ action }) => {
      const run = {
        interact: () => round.interact(),
        tag: () => round.tag(),
        lockDoor: () => round.lockDoor(),
        buyInsurance: () => round.buyInsurance(),
      }[action];
      void run();
    });
  }, [controller, session, isPlaying]);

  const project = useCallback<WorldProjector>(
    (x, y) => controllerRef.current?.project(x, y) ?? { x: 0, y: 0, onScreen: false },
    [],
  );
  const arena = useMemo<Arena3DContextValue>(
    () => ({ controllerRef, controller, mode: "live", quality: "high" }),
    [controller],
  );

  return (
    <Arena3DProvider value={arena}>
      <main className={styles.viewport} data-phase={phase.kind} aria-label="Snatchers">
        <div ref={stageRef} className={styles.arenaStage} data-testid="arena3d-stage" />

        {isPlaying ? (
          <>
            {frame ? (
              <Hud
                model={frame.model}
                onLock={() => void session?.round.lockDoor()}
                tagId={String(session?.roomId)}
              />
            ) : null}
            <ArenaOverlays />
          </>
        ) : null}
        {isPlaying || phase.kind === "over" ? (
          <FxOverlay
            bus={bus}
            project={project}
            localSeat={session?.round.localSeat ?? null}
            className={live.effects}
          />
        ) : null}
        {isPlaying && frame ? (
          <TutorialOverlay observation={frame.observation} world={frame.world} project={project} />
        ) : null}

        {phase.kind === "opening" ? (
          <section className={live.gate} role="status">
            <p className={live.gateTitle}>{phase.text}</p>
            <p className={live.gateDetail}>
              {phase.detail ?? "Solana devnet, free to play, no wallet needed."}
            </p>
            {phase.slowNote ? <SlowNote key={phase.text} text={phase.slowNote} /> : null}
            {phase.canWait ? <InviteFriends url={inviteUrl} isHeld={isHeld} onHold={hold} /> : null}
            <span className={live.belt} aria-hidden="true" />
          </section>
        ) : null}

        {phase.kind === "failed" ? (
          <section className={live.gate} role="alert">
            <p className={live.gateTitle}>{phase.title}</p>
            <p className={live.gateDetail}>{phase.detail}</p>
            <div className={live.actions}>
              <button
                type="button"
                className={live.primary}
                onClick={() => {
                  setPhase({ kind: "opening", text: "Trying again" });
                  setAttempt((value) => value + 1);
                }}
              >
                Try again
              </button>
              <Link className={live.secondary} href="/">
                Back to the start
              </Link>
            </div>
          </section>
        ) : null}

        {phase.kind === "over" && session ? <RoundOver session={session} /> : null}

        {isPlaying && !online ? (
          <p className={live.reconnecting} role="status">
            Reconnecting…
          </p>
        ) : null}
        {arenaError ? (
          <p className={live.reconnecting} role="alert">
            The 3D yard couldn&apos;t start. Turn on hardware acceleration and reload.
          </p>
        ) : null}

        <button type="button" className={live.settings} onClick={() => setSettingsOpen(true)}>
          Settings
        </button>
        <SettingsPanel
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          onUiClick={() => bus.emit({ type: "uiClick" })}
        />
      </main>
    </Arena3DProvider>
  );
}
