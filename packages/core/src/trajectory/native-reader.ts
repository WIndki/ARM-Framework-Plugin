import type { NormalizedTrajectoryEntry, TrajectoryRef } from "@/types/domain";

export interface NativeTrajectoryReader {
  readonly sourceId: string;
  readonly filename?: string;
  close?(): Promise<void> | void;
  readTextRange?(
    startUnit: number,
    endUnit: number,
    maxBytes: number,
  ): Promise<string>;
  readSince(
    afterUnit: number,
    byteOffset?: number,
  ): Promise<{
    readonly entries: readonly NormalizedTrajectoryEntry[];
    readonly latestUnit: number;
    readonly nextByteOffset?: number;
  }>;
  getLatestUnit(): Promise<number>;
  nextUnit?(afterUnit: number): Promise<number | null>;
  validateRef(
    ref: TrajectoryRef,
  ): Promise<{ readonly valid: boolean; readonly reason?: string }>;
}
