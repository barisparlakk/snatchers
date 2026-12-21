import type { Metadata } from "next";
import { Arena3DClient } from "./Arena3DClient";

export const metadata: Metadata = {
  title: "Snatchers — 3D Arena Proof of Concept",
  description: "Night-shift Three.js diorama proof of concept built from the live arena contract.",
};

export default function Arena3DDevPage() {
  return <Arena3DClient />;
}
