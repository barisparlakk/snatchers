"use client";

import { createContext, useContext, type ReactNode, type RefObject } from "react";
import type {
  Arena3DController,
  Arena3DMode,
  Arena3DQuality,
} from "@/game/render3d/Arena3DController";

export interface Arena3DContextValue {
  readonly controllerRef: RefObject<Arena3DController | null>;
  readonly controller: Arena3DController | null;
  readonly mode: Arena3DMode;
  readonly quality: Arena3DQuality;
}

const Arena3DContext = createContext<Arena3DContextValue | null>(null);

export interface Arena3DProviderProps {
  readonly value: Arena3DContextValue;
  readonly children: ReactNode;
}

export function Arena3DProvider({ value, children }: Arena3DProviderProps) {
  return <Arena3DContext.Provider value={value}>{children}</Arena3DContext.Provider>;
}

export function useArena3D(): Arena3DContextValue | null {
  return useContext(Arena3DContext);
}
