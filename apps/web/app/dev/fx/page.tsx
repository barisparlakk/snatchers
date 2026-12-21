import type { Metadata } from "next";
import { FxDevClient } from "./FxDevClient";

export const metadata: Metadata = {
  title: "Snatchers effects bench",
  description: "Try every game effect, sound and setting without a room.",
};

export default function FxDevPage() {
  return <FxDevClient />;
}
