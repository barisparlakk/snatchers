import type { Metadata } from "next";
import { TutorialDevClient } from "./TutorialDevClient";

export const metadata: Metadata = {
  title: "Snatchers — Tutorial Overlay Dev",
  description:
    "Interactive harness for testing the first-time tutorial overlay, input modes, targets, and HUD clearance.",
};

export default function TutorialDevPage() {
  return <TutorialDevClient />;
}
