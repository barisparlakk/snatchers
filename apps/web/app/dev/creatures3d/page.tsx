import type { Metadata } from "next";
import { Creatures3DClient } from "./Creatures3DClient";

export const metadata: Metadata = {
  title: "Snatchers — 3D Creatures Rarity & Mutation Showcase",
  description:
    "All 12 Snatchers species across None, Gold, Diamond, and Rainbow 3D billboard shaders with rarity glows, orbiting particles, and legendary beams.",
};

export default function Creatures3DDevPage() {
  return <Creatures3DClient />;
}
