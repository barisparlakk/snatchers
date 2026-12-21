import type { Metadata } from "next";
import type { ReactNode } from "react";
import "@fontsource-variable/big-shoulders/wght.css";
import "@fontsource-variable/atkinson-hyperlegible-next/wght.css";
import "./tokens.css";

export const metadata: Metadata = {
  title: "Snatchers",
  description: "If you carry it home, it's yours. Onchain.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
