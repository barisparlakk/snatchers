import { RARITY_BY_ID, type RarityId, type RarityKey } from "shared";

export interface RarityVisualSpec {
  readonly id: RarityId;
  readonly key: RarityKey;
  readonly name: string;
  readonly glowColor: number | null;
  readonly glowAlpha: number;
  readonly particleColors: readonly number[];
  readonly hasParticles: boolean;
  readonly hasBeam: boolean;
  readonly badgeHex: string;
}

export const RARITY_VISUALS: Readonly<Record<RarityId, RarityVisualSpec>> = {
  0: {
    id: 0,
    key: "common",
    name: RARITY_BY_ID[0].name,
    glowColor: null,
    glowAlpha: 0,
    particleColors: [],
    hasParticles: false,
    hasBeam: false,
    badgeHex: "#94a3b8",
  },
  1: {
    id: 1,
    key: "rare",
    name: RARITY_BY_ID[1].name,
    glowColor: 0x38bdf8,
    glowAlpha: 0.72,
    particleColors: [],
    hasParticles: false,
    hasBeam: false,
    badgeHex: "#38bdf8",
  },
  2: {
    id: 2,
    key: "epic",
    name: RARITY_BY_ID[2].name,
    glowColor: 0xa855f7,
    glowAlpha: 0.82,
    particleColors: [0xc084fc, 0xe879f9, 0xf5d0fe],
    hasParticles: true,
    hasBeam: false,
    badgeHex: "#c084fc",
  },
  3: {
    id: 3,
    key: "legendary",
    name: RARITY_BY_ID[3].name,
    glowColor: 0xfacc15,
    glowAlpha: 0.92,
    particleColors: [0xfef08a, 0xfacc15, 0xf59e0b, 0xffffff],
    hasParticles: true,
    hasBeam: true,
    badgeHex: "#facc15",
  },
};
