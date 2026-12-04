import { Buffer } from "node:buffer";
import path from "node:path";
import matter from "gray-matter";
import { z } from "zod";
import type { ArmConfig } from "@/config/arm-config";
import type { MemorizerAgent } from "@/memorizer/memorizer-agent";
import type { TokenUsage } from "@/memorizer/memorizer-runner";
import { createMemorizerTools } from "@/memorizer/tools";
import type { NativeTrajectoryReader } from "@/trajectory/native-reader";
import type {
  NormalizedTrajectoryEntry,
  SemanticChange,
  VerificationError,
} from "@/types/domain";
import type { MemorySnapshot, ObsidianVault } from "@/vault/obsidian-vault";
import { StagedMemoryTransaction } from "@/vault/staged-memory-transaction";
import { ProvenanceVerifier } from "@/verifier/provenance-verifier";

export interface BatchReport {
  readonly outcome: "unchanged" | "committed" | "rejected";
  readonly version: number;
  readonly usage: TokenUsage;
  readonly verificationPassCount: number;
  readonly verificationRejectCount: number;
  readonly retryCount: number;
  readonly errors: readonly VerificationError[];
}

export function memoryVersion(content: string): number {
  return z.int().nonnegative().parse(matter(content).data.version);
}

// 每次真实批次提交时把当前 sourceId 纳入 frontmatter.trajectory，消除空模板先验误导。
function mergeTrajectoryFrontmatter(
  existing: unknown,
  sourceId: string,
): string | string[] {
  if (typeof existing === "string" && existing.length > 0)
    return existing === sourceId ? existing : [existing, sourceId];
  if (Array.isArray(existing)) {
    const valid = existing.filter(
      (item): item is string => typeof item === "string" && item.length > 0,
    );
    return valid.includes(sourceId) ? valid : [...valid, sourceId];
  }
  return [sourceId];
}

export class ArmHarness {
  readonly verifier: ProvenanceVerifier;

  constructor(
    readonly vault: ObsidianVault,
    readonly agent: MemorizerAgent,
    private readonly config: ArmConfig,
  ) {
    this.verifier = new ProvenanceVerifier(vault);
  }

  async runBatch(input: {
    sourceId: string;
    entries: readonly NormalizedTrajectoryEntry[];
    handoff?: string;
    readers: readonly NativeTrajectoryReader[];
    trajectoryFiles: ReadonlyMap<string, string>;
    committed: MemorySnapshot;
    abortSignal?: AbortSignal;
    commit: (
      snapshot: MemorySnapshot,
      version: number,
      changes: SemanticChange[],
    ) => Promise<void>;
  }): Promise<BatchReport> {
    const { committed, abortSignal } = input;
    const version = memoryVersion(committed.activeContent);
    const transaction = new StagedMemoryTransaction(this.vault, committed);
    const tools = createMemorizerTools({
      workspaceRoot: this.vault.workspaceRoot,
      transaction,
      trajectoryFiles: input.trajectoryFiles,
      maxImageBytes: this.config.maxImageBytes,
    });
    const usage: TokenUsage = {
      input: 0,
      output: 0,
      cachedInput: 0,
      reasoning: 0,
    };
    const accumulate = (next: TokenUsage) => {
      usage.input += next.input;
      usage.output += next.output;
      usage.cachedInput += next.cachedInput;
      usage.reasoning += next.reasoning;
    };
    let errors: VerificationError[] = [];
    let rejected = 0;
    try {
      const first = await this.agent.startBatch(
        {
          sourceId: input.sourceId,
          entries: input.entries,
          memory: committed.activeContent,
          ...(input.handoff !== undefined && { handoff: input.handoff }),
          ...(abortSignal && { abortSignal }),
          memoryPath: path
            .relative(this.vault.workspaceRoot, this.vault.activeFilename)
            .replaceAll("\\", "/"),
          rolloverRecommended:
            Buffer.byteLength(committed.activeContent) >
              this.config.maxActiveBytes ||
            committed.activeContent.split("\n").length >
              this.config.maxActiveLines,
        },
        tools,
      );
      accumulate(first.usage);
      for (let retryCount = 0; ; retryCount++) {
        abortSignal?.throwIfAborted();
        const staged = transaction.snapshot;
        if (
          staged.activeContent === committed.activeContent &&
          staged.createdArchive === undefined
        ) {
          this.agent.finishBatch(committed.activeContent);
          return {
            outcome: "unchanged",
            version,
            usage,
            verificationPassCount: 0,
            verificationRejectCount: rejected,
            retryCount,
            errors: [],
          };
        }
        const result = await this.verifier.verify(
          committed,
          staged,
          input.readers,
        );
        abortSignal?.throwIfAborted();
        if (result.valid) {
          const nextVersion = version + 1;
          const parsed = matter(staged.activeContent);
          const activeContent = matter.stringify(parsed.content, {
            ...parsed.data,
            version: nextVersion,
            trajectory: mergeTrajectoryFrontmatter(
              parsed.data.trajectory,
              input.sourceId,
            ),
          });
          await input.commit(
            { ...staged, activeContent },
            nextVersion,
            result.semanticChanges,
          );
          this.agent.finishBatch(activeContent);
          return {
            outcome: "committed",
            version: nextVersion,
            usage,
            verificationPassCount: 1,
            verificationRejectCount: rejected,
            retryCount,
            errors: [],
          };
        }
        rejected += 1;
        errors = result.errors;
        if (retryCount >= this.config.maxVerificationRetries) {
          this.agent.discardBatch();
          return {
            outcome: "rejected",
            version,
            usage,
            verificationPassCount: 0,
            verificationRejectCount: rejected,
            retryCount,
            errors,
          };
        }
        accumulate((await this.agent.retry(errors, tools, abortSignal)).usage);
      }
    } catch (cause) {
      this.agent.discardBatch();
      abortSignal?.throwIfAborted();
      throw cause;
    }
  }
}
