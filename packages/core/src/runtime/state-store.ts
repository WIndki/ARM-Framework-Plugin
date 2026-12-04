import path from "node:path";
import { readOptionalText, writeJsonAtomic } from "@/fs/fs-utils";
import {
  type WorkspaceSchedulerState,
  WorkspaceSchedulerStateSchema,
} from "@/types/domain";
import { WriterLock } from "./writer-lock";

export class StateStore {
  readonly lock: WriterLock;
  private readonly filename: string;

  constructor(readonly directory: string) {
    this.lock = new WriterLock(path.join(directory, "writer.lock"));
    this.filename = path.join(directory, "state.json");
  }

  read(): Promise<WorkspaceSchedulerState> {
    return this.transaction(async (state) => state);
  }

  async readReadonly(): Promise<WorkspaceSchedulerState> {
    // 状态文件通过原子替换发布，读取无需创建锁目录。
    const content = await readOptionalText(this.filename);
    return WorkspaceSchedulerStateSchema.parse(
      content === undefined
        ? { committedVersion: 0, cursors: {}, syncCursors: {} }
        : JSON.parse(content),
    );
  }

  transaction<T>(
    action: (
      state: WorkspaceSchedulerState,
      onFailure: (rollback: () => Promise<void>) => void,
    ) => Promise<T>,
  ): Promise<T> {
    return this.lock.run(async () => {
      const state = await this.readReadonly();
      const before = JSON.stringify(state);
      const rollbacks: Array<() => Promise<void>> = [];
      try {
        const result = await action(state, (rollback) => {
          rollbacks.push(rollback);
        });
        const valid = WorkspaceSchedulerStateSchema.parse(state);
        if (JSON.stringify(valid) !== before)
          await writeJsonAtomic(this.filename, valid);
        return result;
      } catch (cause) {
        const failures: unknown[] = [cause];
        for (const rollback of rollbacks.reverse()) {
          try {
            await rollback();
          } catch (error) {
            failures.push(error);
          }
        }
        if (failures.length > 1)
          throw new AggregateError(
            failures,
            "Could not roll back state transaction",
          );
        throw cause;
      }
    });
  }
}
