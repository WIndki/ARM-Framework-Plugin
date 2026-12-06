import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  readdir,
  rename,
  rm,
  rmdir,
  stat,
  utimes,
} from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import {
  hasErrorCode as isFsError,
  readOptionalText,
  retryFs,
  writeTextAtomic,
} from "@/fs/fs-utils";

const ownerSchema = z.strictObject({
  nonce: z.uuid(),
  pid: z.int().positive(),
  timestamp: z.int().nonnegative(),
});

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause) {
    if (isFsError(cause, "EPERM")) return true;
    if (isFsError(cause, "ESRCH")) return false;
    throw cause;
  }
}

export class WriterLock {
  constructor(
    readonly directory: string,
    private readonly staleMs = 30_000,
  ) {}

  private async owner() {
    const content = await readOptionalText(
      path.join(this.directory, "owner.json"),
    );
    let owner: z.infer<typeof ownerSchema> | undefined;
    if (content !== undefined) {
      try {
        owner = ownerSchema.safeParse(JSON.parse(content)).data;
      } catch (cause) {
        if (!(cause instanceof SyntaxError)) throw cause;
      }
    }
    return { content, owner };
  }

  async run<T>(
    action: () => Promise<T>,
    timeoutMs = 30_000,
    signal?: AbortSignal,
  ): Promise<T> {
    const release = await this.acquire(timeoutMs, signal);
    try {
      signal?.throwIfAborted();
      return await action();
    } finally {
      await release();
    }
  }

  async acquire(
    timeoutMs = 30_000,
    signal?: AbortSignal,
  ): Promise<() => Promise<void>> {
    signal?.throwIfAborted();
    await mkdir(path.dirname(this.directory), { recursive: true });
    const deadline = Date.now() + timeoutMs;
    const nonce = randomUUID();
    let transientFailures = 0;
    for (;;) {
      signal?.throwIfAborted();
      let created: boolean;
      try {
        await mkdir(this.directory);
        created = true;
      } catch (cause) {
        if (!isFsError(cause, "EEXIST")) {
          signal?.throwIfAborted();
          if (
            process.platform !== "win32" ||
            !["EPERM", "EBUSY", "EACCES"].some((code) =>
              isFsError(cause, code),
            ) ||
            transientFailures >= 30
          )
            throw cause;
          const remaining = deadline - Date.now();
          if (remaining <= 0) throw cause;
          transientFailures++;
          // NTFS 等待关闭目录句柄时，重新创建目录可能暂时失败。
          await delay(Math.min(50, remaining), undefined, { signal }).catch(
            (waitError: unknown) => {
              signal?.throwIfAborted();
              throw waitError;
            },
          );
          signal?.throwIfAborted();
          if (Date.now() >= deadline) throw cause;
          continue;
        }
        created = false;
      }
      transientFailures = 0;
      if (created) {
        const owner = { nonce, pid: process.pid, timestamp: Date.now() };
        try {
          await writeTextAtomic(
            path.join(this.directory, "owner.json"),
            JSON.stringify(owner),
            { temporaryDirectory: path.dirname(this.directory) },
          );
        } catch (cause) {
          try {
            await retryFs(() =>
              rm(this.directory, { recursive: true, force: true }),
            );
          } catch (cleanup) {
            throw new AggregateError(
              [cause, cleanup],
              "Could not initialize writer lock",
            );
          }
          throw cause;
        }
        const release = async () => {
          if ((await retryFs(() => this.owner())).owner?.nonce !== nonce)
            throw new Error("Lock ownership changed before release");
          // Windows 上读锁持有者文件期间，删除和目录释放可能暂时受阻。
          await retryFs(() => rm(path.join(this.directory, "owner.json")));
          await retryFs(() => rmdir(this.directory));
        };
        return release;
      }
      const { content, owner } = await retryFs(() => this.owner());
      const info = owner ? undefined : await this.statIfPresent(this.directory);
      const ownerInfo =
        !owner && content !== undefined
          ? await this.statIfPresent(path.join(this.directory, "owner.json"))
          : undefined;
      if (
        owner
          ? Date.now() - owner.timestamp >= this.staleMs ||
            !processExists(owner.pid)
          : info &&
            Date.now() - Math.max(info.mtimeMs, ownerInfo?.mtimeMs ?? 0) >=
              this.staleMs
      ) {
        // 使用固定隔离目录，竞争恢复者只能移动同一份过期锁。
        const key =
          owner?.nonce ??
          createHash("sha256")
            .update(JSON.stringify([info?.ino, info?.birthtimeMs, content]))
            .digest("hex");
        const retired = `${this.directory}.stale-${key}`;
        if (
          (await retryFs(() => this.owner())).content === content &&
          (owner ||
            (await this.statIfPresent(this.directory))?.birthtimeMs ===
              info?.birthtimeMs)
        )
          await retryFs(() => rename(this.directory, retired)).then(
            async () => {
              const now = new Date();
              await retryFs(() => utimes(retired, now, now));
              await this.pruneRetired();
            },
            (cause: unknown) => {
              if (
                !isFsError(cause, "ENOENT") &&
                !isFsError(cause, "EEXIST") &&
                !isFsError(cause, "EPERM") &&
                !isFsError(cause, "ENOTEMPTY") &&
                !isFsError(cause, "EBUSY") &&
                !isFsError(cause, "EACCES")
              )
                throw cause;
            },
          );
        // 保留隔离目录一段时间，让已开始的恢复操作结束。
      }
      if (Date.now() >= deadline)
        throw new Error(`Timed out acquiring lock: ${this.directory}`);
      await delay(15, undefined, { signal }).catch((cause: unknown) => {
        signal?.throwIfAborted();
        throw cause;
      });
    }
  }

  private statIfPresent(filename: string) {
    return retryFs(() => stat(filename)).catch((cause: unknown) => {
      if (!isFsError(cause, "ENOENT")) throw cause;
    });
  }

  private async pruneRetired(): Promise<void> {
    const parent = path.dirname(this.directory);
    const prefix = `${path.basename(this.directory)}.stale-`;
    const entries = await retryFs(() =>
      readdir(parent, { withFileTypes: true }),
    );
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith(prefix)) continue;
      const suffix = entry.name.slice(prefix.length);
      if (
        !ownerSchema.shape.nonce.safeParse(suffix).success &&
        !/^[0-9a-f]{64}$/u.test(suffix)
      )
        continue;
      const retired = path.join(parent, entry.name);
      const info = await this.statIfPresent(retired);
      if (
        info &&
        Date.now() - Math.max(info.ctimeMs, info.mtimeMs) >
          Math.max(180_000, this.staleMs)
      )
        await retryFs(() => rm(retired, { recursive: true, force: true }));
    }
  }
}
