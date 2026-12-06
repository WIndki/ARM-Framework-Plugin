import type { AnchorTarget } from "@/memory-links";

export type { AnchorTarget } from "@/memory-links";

export interface RuntimeActions {
  onVerify: () => void;
  onDrain: () => void;
  pending?: "verify" | "drain";
}

export type AnchorHandler = (target: AnchorTarget) => void;
