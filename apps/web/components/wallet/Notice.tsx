import type { ReactNode } from "react";
import styles from "./wallet.module.css";

interface NoticeProps {
  readonly title: string;
  readonly detail?: ReactNode;
  readonly live?: "status" | "alert";
  readonly children?: ReactNode;
}

/** An empty bay: says what is missing and what to do next. */
export function Notice({ title, detail, live, children }: NoticeProps) {
  return (
    <div className={styles.notice} role={live}>
      <h2 className={styles.noticeTitle}>{title}</h2>
      {detail && <p className={styles.noticeDetail}>{detail}</p>}
      {children && <div className={styles.noticeActions}>{children}</div>}
    </div>
  );
}
