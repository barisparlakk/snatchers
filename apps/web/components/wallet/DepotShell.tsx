import Link from "next/link";
import type { ReactNode } from "react";
import landing from "../landing/landing.module.css";
import styles from "./wallet.module.css";

export const PAGE_TITLE_ID = "page-title";

interface DepotShellProps {
  readonly title: string;
  readonly lead?: ReactNode;
  readonly current?: "market" | "me";
  readonly sample: boolean;
  readonly aside?: ReactNode;
  readonly children: ReactNode;
}

const NAV = [
  { key: "market", href: "/market", label: "Market" },
  { key: "me", href: "/me", label: "My creatures" },
] as const;

/** Page frame shared by the results, creatures and market pages. Matches the landing page. */
export function DepotShell({ title, lead, current, sample, aside, children }: DepotShellProps) {
  const query = sample ? "?mock=1" : "";
  return (
    <div className={landing.page}>
      <a href="#main-content" className={landing.skipLink}>
        Skip to content
      </a>

      <header className={landing.topBar}>
        <div className={`${landing.container} ${landing.topBarInner}`}>
          <Link href="/" className={landing.brandWordmark}>
            Snatchers
          </Link>
          <nav className={landing.topNav} aria-label="Depot pages">
            {NAV.map((item) => (
              <Link
                key={item.key}
                href={`${item.href}${query}`}
                className={`${landing.navLink} ${styles.navLink}`}
                aria-current={current === item.key ? "page" : undefined}
              >
                {item.label}
              </Link>
            ))}
          </nav>
        </div>
      </header>

      {sample && (
        <p className={styles.sampleBand}>
          <strong>Sample data.</strong> Nothing here is a real player, creature or price.
        </p>
      )}

      <main id="main-content" className={landing.container}>
        <div className={styles.pageHead}>
          <div>
            <h1 id={PAGE_TITLE_ID} tabIndex={-1} className={styles.pageTitle}>
              {title}
            </h1>
            {lead && <p className={styles.pageLead}>{lead}</p>}
          </div>
          {aside}
        </div>
        {children}
      </main>
    </div>
  );
}
