import type { Metadata } from "next";
import { MinimapDevClient } from "./MinimapDevClient";

export const metadata: Metadata = {
  title: "Snatchers — HUD Minimap Dev Harness",
  description: "Standalone dev harness for checking the DOM/SVG minimap alongside the depot HUD.",
};

export default function MinimapDevPage() {
  return <MinimapDevClient />;
}
