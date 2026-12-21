import {
  BANK_VALUE_RATE_PCT,
  CARRYING_SPEED_RATIO,
  CONVEYOR_MAX_VISIBLE_ITEMS,
  CONVEYOR_RIDE_DURATION_MS,
  CONVEYOR_SPAWN_INTERVAL_MS,
  DOOR_LOCK_DURATION_MS,
  DOOR_LOCK_RECHARGE_MS,
  INCOME_SETTLE_INTERVAL_MS,
  INSURANCE_COST,
  INSURANCE_DURATION_MS,
  MAX_CARRIED_CREATURES,
  MAX_PLAYERS,
  MIN_PLAYERS,
  PEDESTALS_PER_BASE,
  ROUND_DURATION_MS,
  STARTING_CASH,
  TAG_RANGE_PX,
  TAG_STUN_DURATION_MS,
} from "shared";
import { deriveLandingBarcode } from "./barcode";
import styles from "./landing.module.css";

function formatSeconds(ms: number): string {
  const sec = ms / 1000;
  return Number.isInteger(sec) ? `${sec}s` : `${sec.toFixed(1)}s`;
}

function formatRoundLength(ms: number): string {
  const totalSec = Math.round(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function RoundWaybill() {
  const spawnSec = formatSeconds(CONVEYOR_SPAWN_INTERVAL_MS);
  const halfBeltSec = formatSeconds(CONVEYOR_RIDE_DURATION_MS / 2);
  const carrySpeedPct = Math.round(CARRYING_SPEED_RATIO * 100);
  const incomeSec = formatSeconds(INCOME_SETTLE_INTERVAL_MS);
  const lockSec = formatSeconds(DOOR_LOCK_DURATION_MS);
  const rechargeSec = formatSeconds(DOOR_LOCK_RECHARGE_MS);
  const stunSec = formatSeconds(TAG_STUN_DURATION_MS);
  const insuranceSec = formatSeconds(INSURANCE_DURATION_MS);
  const roundLength = formatRoundLength(ROUND_DURATION_MS);

  const barcode = deriveLandingBarcode("snatchers-round-waybill-v1", 32);

  const beats = [
    {
      step: "01",
      stamp: "Buy",
      tilt: "-2.5deg",
      detail: `Start with ${STARTING_CASH} cash. Every ${spawnSec} a creature rolls from the centre hatch (${CONVEYOR_MAX_VISIBLE_ITEMS} on the belt at once, ${halfBeltSec} to the end chute).`,
    },
    {
      step: "02",
      stamp: "Park",
      tilt: "1.8deg",
      detail: `Carry it home at ${carrySpeedPct}% speed and drop it on one of your ${PEDESTALS_PER_BASE} pedestals. Parked creatures pay out every ${incomeSec}.`,
    },
    {
      step: "03",
      stamp: "Raid",
      tilt: "-1.6deg",
      detail: `Rival doors lock for ${lockSec} and take ${rechargeSec} to recharge. Slip in when a lock drops and lift ${MAX_CARRIED_CREATURES} creature at a time.`,
    },
    {
      step: "04",
      stamp: "Get home",
      tilt: "2.1deg",
      detail: `Outrun the owner — a tag within ${TAG_RANGE_PX} px stuns you for ${stunSec} and snaps the creature back. Cross your line and it is yours. Highest net worth at ${roundLength} wins.`,
    },
  ] as const;

  return (
    <section className={styles.section} aria-labelledby="how-a-round-goes">
      <div className={styles.waybillAnchor}>
        <span className={styles.waybillTwine} aria-hidden="true" />
        <div className={styles.waybillSheet}>
          <span className={styles.waybillEyelet} aria-hidden="true" />

          <div className={styles.waybillInner}>
            <header className={styles.waybillHeader}>
              <div>
                <h2 id="how-a-round-goes" className={styles.waybillTitle}>
                  How a round goes
                </h2>
                <p className={styles.waybillLead}>
                  One waybill from first grab to the closing bell.
                </p>
              </div>

              <dl className={styles.waybillSpecs}>
                <div className={styles.waybillSpecCell}>
                  <dt>Round</dt>
                  <dd>{roundLength}</dd>
                </div>
                <div className={styles.waybillSpecCell}>
                  <dt>Players</dt>
                  <dd>
                    {MIN_PLAYERS}–{MAX_PLAYERS}
                  </dd>
                </div>
                <div className={styles.waybillSpecCell}>
                  <dt>Start cash</dt>
                  <dd>{STARTING_CASH}</dd>
                </div>
              </dl>
            </header>

            <ol className={styles.waybillRoute}>
              {beats.map((beat) => (
                <li key={beat.step} className={styles.waybillStop}>
                  <div className={styles.waybillStopTop}>
                    <span className={styles.waybillStopNum}>{beat.step}</span>
                    <span className={styles.waybillRouteLine} aria-hidden="true" />
                  </div>
                  <h3
                    className={styles.waybillStamp}
                    style={{ transform: `rotate(${beat.tilt})` }}
                  >
                    {beat.stamp}
                  </h3>
                  <p className={styles.waybillStopText}>{beat.detail}</p>
                </li>
              ))}
            </ol>

            <footer className={styles.waybillFooter}>
              <p className={styles.waybillFootnote}>
                Bank floor pays {BANK_VALUE_RATE_PCT}% of value. Pedestal insurance costs{" "}
                {INSURANCE_COST} cash for {insuranceSec}.
              </p>
              <svg
                className={styles.waybillBarcode}
                viewBox={`0 0 ${barcode.viewBoxWidth} 14`}
                preserveAspectRatio="none"
                aria-hidden="true"
                focusable="false"
              >
                {barcode.bars.map((bar) => (
                  <rect
                    key={bar.x}
                    x={bar.x}
                    y={0}
                    width={bar.width}
                    height={14}
                    fill="currentColor"
                  />
                ))}
              </svg>
            </footer>
          </div>
        </div>
      </div>
    </section>
  );
}
