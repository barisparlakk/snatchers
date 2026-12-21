"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { CreatureMetadata } from "../../lib/assets/metadata";
import type { CreatureSource } from "../../lib/assets/source";
import type { ChainConfig } from "../../lib/wallet/cluster";
import { openSession, type CreatureSession } from "./openSession";

export function useCreatureSession(
  config: ChainConfig | null,
  sample: boolean,
): CreatureSession | null {
  const [session, setSession] = useState<CreatureSession | null>(null);
  useEffect(() => {
    let live = true;
    void openSession(config, sample).then((next) => {
      if (live) setSession(next);
    });
    return () => {
      live = false;
    };
  }, [config, sample]);
  return session;
}

export type Loaded<T> =
  | { readonly state: "loading" }
  | { readonly state: "failed" }
  | { readonly state: "ready"; readonly data: T };

const LOADING = { state: "loading" } as const;

export interface LoadHandle<T> {
  readonly result: Loaded<T>;
  readonly refreshing: boolean;
  /** Loads again and keeps the current data on screen meanwhile. */
  reload(): void;
}

/** Runs `load` whenever it changes. Results of an older `load` are never shown. */
export function useLoad<T>(load: (() => Promise<T>) | null): LoadHandle<T> {
  const [settled, setSettled] = useState<{ load: unknown; run: number; result: Loaded<T> }>();
  const [run, setRun] = useState(0);

  useEffect(() => {
    if (!load) return;
    let live = true;
    load().then(
      (data) => {
        if (live) setSettled({ load, run, result: { state: "ready", data } });
      },
      () => {
        if (live) setSettled({ load, run, result: { state: "failed" } });
      },
    );
    return () => {
      live = false;
    };
  }, [load, run]);

  const reload = useCallback(() => setRun((value) => value + 1), []);
  const current = settled && settled.load === load ? settled : null;
  const refreshing = load !== null && current?.run !== run;
  const result =
    !current || (refreshing && current.result.state === "failed") ? LOADING : current.result;
  return { result, refreshing, reload };
}

const PARALLEL_READS = 6;

/** `undefined` while a label is being read, `null` when it can't be read. */
export type ReadLabel = (uri: string) => CreatureMetadata | null | undefined;

/** Reads the metadata of the given assets a few at a time and remembers it. */
export function useLabels(source: CreatureSource | null, uris: readonly string[]): ReadLabel {
  const [known, setKnown] = useState<ReadonlyMap<string, CreatureMetadata | null>>(new Map());
  const requested = useRef(new Set<string>());

  useEffect(() => {
    if (!source) return;
    const queue = [...new Set(uris)].filter((uri) => !requested.current.has(uri));
    for (const uri of queue) requested.current.add(uri);

    const readNext = async (): Promise<void> => {
      for (let uri = queue.shift(); uri !== undefined; uri = queue.shift()) {
        const key = uri;
        const label = await source.loadMetadata(key);
        setKnown((previous) => new Map(previous).set(key, label));
      }
    };
    for (let slot = 0; slot < PARALLEL_READS; slot += 1) void readNext();
  }, [source, uris]);

  return useCallback((uri) => known.get(uri), [known]);
}
