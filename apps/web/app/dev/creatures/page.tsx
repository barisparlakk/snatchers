import type { Metadata } from "next";
import { CreaturesPreviewClient } from "./CreaturesPreviewClient";

export const metadata: Metadata = {
  title: "Snatchers — Creature Art & Shader Catalog",
  description: "Live Phaser specimen matrix of all 12 species across 4 rarities and 4 mutations.",
};

export default function CreaturesPreviewPage() {
  return <CreaturesPreviewClient />;
}
