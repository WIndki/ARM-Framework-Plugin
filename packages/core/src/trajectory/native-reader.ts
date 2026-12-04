import type { NormalizedTrajectoryEntry, TrajectoryRef } from "@/types/domain";

export interface NativeTrajectoryReader {
  readonly sourceId: string;
  readSince(
    afterUnit: number,
    byteOffset?: number,
  ): Promise<{
    readonly entries: readonly NormalizedTrajectoryEntry[];
    readonly latestUnit: number;
    readonly nextByteOffset?: number;
  }>;
  getLatestUnit(): Promise<number>;
  validateRef(
    ref: TrajectoryRef,
  ): Promise<{ readonly valid: boolean; readonly reason?: string }>;
}
