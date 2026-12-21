"use client";

import { useState, type CSSProperties } from "react";
import type { SpeciesDef, SpeciesKey } from "shared";
import creaturesAtlas from "../../public/creatures/creatures.json";
import styles from "./creatures.module.css";

const SHEET = creaturesAtlas.meta.size;

function spriteStyle(species: SpeciesKey): CSSProperties {
  const { x, y, w, h } = creaturesAtlas.frames[species].frame;
  return {
    backgroundImage: `url(/creatures/${creaturesAtlas.meta.image})`,
    backgroundSize: `${(SHEET.w / w) * 100}% ${(SHEET.h / h) * 100}%`,
    backgroundPosition: `${(x / Math.max(1, SHEET.w - w)) * 100}% ${(y / Math.max(1, SHEET.h - h)) * 100}%`,
  };
}

interface CreaturePictureProps {
  readonly species: SpeciesDef | null;
  readonly imageUrl?: string | null;
}

/** The creature's own image, then the game sprite of its species, then a closed crate. */
export function CreaturePicture({ species, imageUrl }: CreaturePictureProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  if (imageUrl && imageUrl !== failedUrl) {
    return (
      // The host comes from the creature's metadata, so next/image can't allowlist it.
      // eslint-disable-next-line @next/next/no-img-element
      <img
        className={styles.picture}
        src={imageUrl}
        alt=""
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailedUrl(imageUrl)}
      />
    );
  }
  if (species) {
    return <span className={styles.sprite} style={spriteStyle(species.key)} aria-hidden="true" />;
  }
  return (
    <svg className={styles.crate} viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <path d="M6 14h52v44H6zM6 24h52M18 14v44M46 14v44" />
    </svg>
  );
}
