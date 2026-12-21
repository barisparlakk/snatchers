import type { CSSProperties, ReactNode } from "react";
import { RARITY_VISUALS } from "../../game/render3d/shaders/rarityVisuals";
import { cleanLabel, type CreatureMetadata } from "../../lib/assets/metadata";
import { deriveLandingBarcode, deriveLandingTagTilt } from "../landing/barcode";
import { CreaturePicture } from "./CreaturePicture";
import styles from "./creatures.module.css";

/** Creatures standing on one long depot belt, each with its shipping tag hanging below. */
export function FreightRack({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <ul className={styles.rack} aria-label={label}>
      {children}
    </ul>
  );
}

export function creatureName(
  metadata: CreatureMetadata | null | undefined,
  onchainName: string | undefined,
): string {
  return metadata?.name ?? cleanLabel(onchainName) ?? "Unnamed creature";
}

interface FreightSlotProps {
  /** Asset address. The tag's barcode and tilt are derived from it. */
  readonly id: string;
  readonly name: string;
  readonly metadata: CreatureMetadata | null | undefined;
  readonly price?: string;
  readonly note?: ReactNode;
  readonly action?: ReactNode;
}

export function FreightSlot({ id, name, metadata, price, note, action }: FreightSlotProps) {
  const barcode = deriveLandingBarcode(id, 22);
  const tilt = { "--tag-tilt": `${deriveLandingTagTilt(id, 1.2)}deg` } as CSSProperties;
  const rarity = metadata?.rarity ?? null;
  const mutation = metadata?.mutation && metadata.mutation.id !== 0 ? metadata.mutation : null;

  return (
    <li className={styles.slot}>
      <div className={styles.bay}>
        <CreaturePicture species={metadata?.species ?? null} imageUrl={metadata?.imageUrl} />
      </div>
      <div className={styles.rail} aria-hidden="true" />
      <div className={styles.tag} style={tilt}>
        <span className={styles.tagEyelet} aria-hidden="true" />
        <h3 className={styles.tagName}>{name}</h3>
        <p className={styles.tagTraits}>
          {rarity ? (
            <>
              <span
                className={styles.raritySwatch}
                style={{ background: RARITY_VISUALS[rarity.id].badgeHex }}
                aria-hidden="true"
              />
              {rarity.name}
              {mutation && `, ${mutation.name}`}
            </>
          ) : metadata === undefined ? (
            "Reading label"
          ) : (
            "Label can't be read"
          )}
        </p>
        {price && (
          <p className={styles.tagPrice}>
            {price} <span className={styles.tagUnit}>SOL</span>
          </p>
        )}
        {note && <p className={styles.tagNote}>{note}</p>}
        <svg
          className={styles.tagBarcode}
          viewBox={`0 0 ${barcode.viewBoxWidth} 10`}
          preserveAspectRatio="none"
          aria-hidden="true"
          focusable="false"
        >
          {barcode.bars.map((bar) => (
            <rect key={bar.x} x={bar.x} width={bar.width} height={10} fill="currentColor" />
          ))}
        </svg>
      </div>
      {action && <div className={styles.slotAction}>{action}</div>}
    </li>
  );
}

/** Lines of a tag inside a dialog: what is about to change hands. */
export function Docket({
  lines,
}: {
  readonly lines: readonly (readonly [label: string, value: ReactNode])[];
}) {
  return (
    <dl className={styles.docket}>
      {lines.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
