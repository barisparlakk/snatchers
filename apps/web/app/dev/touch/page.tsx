import type { Metadata } from "next";
import { TouchDevClient } from "./TouchDevClient";

export const metadata: Metadata = {
  title: "Snatchers — Touch Controls Dev",
  description: "Interactive dev harness for mobile touch controls alongside the depot HUD.",
};

export default function TouchDevPage() {
  return <TouchDevClient />;
}
