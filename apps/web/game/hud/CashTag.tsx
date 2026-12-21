"use client";

import { formatCash, formatIncome } from "./format";
import { ShippingTag } from "./ShippingTag";
import styles from "./hud.module.css";

interface CashTagProps {
  readonly cashMilli: number;
  readonly incomeMilliPerSec: number;
  readonly tagId: string;
}

export function CashTag({ cashMilli, incomeMilliPerSec, tagId }: CashTagProps) {
  const formattedCash = formatCash(cashMilli);
  const formattedIncome = formatIncome(incomeMilliPerSec);

  return (
    <section aria-label={`Cash ${formattedCash}, income ${formattedIncome}`}>
      <ShippingTag id={tagId} showString barCount={20}>
        <p className={styles.cashCaption}>Cash</p>
        <p className={styles.cashValue} data-testid="hud-cash-value">
          {formattedCash}
        </p>
        <p className={styles.cashIncome} data-testid="hud-cash-income">
          {formattedIncome}
        </p>
      </ShippingTag>
    </section>
  );
}
