import type { Metadata } from "next";
import Link from "next/link";
import { DepotDispatch } from "@/components/landing/DepotDispatch";
import { HeroBelt } from "@/components/landing/HeroBelt";
import { OnchainLedger } from "@/components/landing/OnchainLedger";
import { getPlayTarget } from "@/components/landing/playTarget";
import { RoundWaybill } from "@/components/landing/RoundWaybill";
import { fetchLandingDepotData } from "@/components/landing/supabaseData";
import styles from "@/components/landing/landing.module.css";

export const revalidate = 30;

const GITHUB_REPO_URL = "https://github.com/barisparlakk/snatchers";

function resolveMetadataBase(): URL {
  const raw = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  if (raw) {
    try {
      return new URL(raw);
    } catch {
      // Fall back to localhost when NEXT_PUBLIC_SITE_URL is malformed.
    }
  }
  return new URL("http://localhost:3000");
}

export const metadata: Metadata = {
  metadataBase: resolveMetadataBase(),
  title: "Snatchers — If you carry it home, it's yours.",
  description:
    "Buy creatures off the belt, park them on pedestals, and steal everyone else's before the bell. Live base-raiding on Solana devnet.",
  icons: {
    icon: "/landing/icon.svg",
  },
  openGraph: {
    title: "Snatchers — If you carry it home, it's yours.",
    description:
      "Buy creatures off the belt, park them on pedestals, and steal everyone else's before the bell. Live base-raiding on Solana devnet.",
    type: "website",
    images: [
      {
        url: "/landing/og.png",
        width: 1200,
        height: 630,
        alt: "Snatchers creatures with shipping tags riding the depot conveyor belt",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Snatchers — If you carry it home, it's yours.",
    description:
      "Buy creatures off the belt, park them on pedestals, and steal everyone else's before the bell. Live base-raiding on Solana devnet.",
    images: ["/landing/og.png"],
  },
};

export default async function HomePage() {
  const depotData = await fetchLandingDepotData();
  const playHref = getPlayTarget();

  return (
    <div className={styles.page}>
      <a href="#main-content" className={styles.skipLink}>
        Skip to content
      </a>

      <header className={styles.topBar}>
        <div className={`${styles.container} ${styles.topBarInner}`}>
          <div className={styles.brandGroup}>
            <Link href="/" className={styles.brandWordmark}>
              Snatchers
            </Link>
            <span className={styles.devnetTag}>Solana devnet</span>
          </div>

          <nav className={styles.topNav} aria-label="Depot pages">
            <Link href="/market" className={styles.navLink}>
              Market
            </Link>
            <Link href="/me" className={styles.navLink}>
              My creatures
            </Link>
          </nav>
        </div>
      </header>

      <main id="main-content">
        <section className={styles.heroSection} aria-labelledby="hero-headline">
          <div className={styles.container}>
            <div className={styles.heroTop}>
              <h1 id="hero-headline" className={styles.heroHeadline}>
                If you carry it home, it&apos;s yours.
              </h1>
              <p className={styles.heroCopy}>
                Buy creatures off the belt, park them in your base to earn cash, and steal
                everyone else&apos;s before the bell.
              </p>

              <div className={styles.heroActions}>
                <Link href={playHref} className={styles.primaryCta}>
                  Play as guest
                </Link>

                <div className={styles.walletControlWrap}>
                  <button
                    type="button"
                    className={styles.walletDisabledBtn}
                    disabled
                    aria-disabled="true"
                    aria-describedby="wallet-coming-note"
                  >
                    Connect wallet
                  </button>
                  <span id="wallet-coming-note" className={styles.walletNote}>
                    Wallet sign-in is coming
                  </span>
                </div>
              </div>
            </div>

            <HeroBelt />
          </div>
        </section>

        <div className={styles.container}>
          <RoundWaybill />
          <DepotDispatch data={depotData} />
          <OnchainLedger />
        </div>
      </main>

      <footer className={styles.footer}>
        <div className={`${styles.container} ${styles.footerInner}`}>
          <div className={styles.footerMeta}>
            <span className={styles.footerBrand}>Snatchers</span>
            <span className={styles.footerCluster}>Solana devnet</span>
          </div>

          <nav className={styles.footerLinks} aria-label="Footer">
            <Link href="/market" className={styles.footerLink}>
              Market
            </Link>
            <Link href="/me" className={styles.footerLink}>
              My creatures
            </Link>
            <a
              href={GITHUB_REPO_URL}
              className={styles.footerLink}
              target="_blank"
              rel="noopener noreferrer"
            >
              GitHub
            </a>
          </nav>
        </div>
      </footer>
    </div>
  );
}
