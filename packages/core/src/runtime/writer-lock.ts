import { randomUUID } from "node:crypto";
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
    return content === undefined
      ? undefined
      : ownerSchema.parse(JSON.parse(content));
  }

  async run<T>(action: () => Promise<T>, timeoutMs = 30_000): Promise<T> {
    const release = await this.acquire(timeoutMs);
    try {
      return await action();
    } finally {
      await release();
    }
  }

  async acquire(timeoutMs = 30_000): Promise<() => Promise<void>> {
    await mkdir(path.dirname(this.directory), { recursive: true });
    const deadline = Date.now() + timeoutMs;
    const nonce = randomUUID();
    for (;;) {
      const created = await retryFs(() => mkdir(this.directory)).then(
        () => true,
        (cause: unknown) => {
          if (!isFsError(cause, "EEXIST")) throw cause;
          return false;
        },
      );
      if (created) {
        const owner = { nonce, pid: process.pid, timestamp: Date.now() };
        try {
          await writeTextAtomic(
            path.join(this.directory, "owner.json"),
            JSON.stringify(owner),
            { temporaryDirectory: path.dirname(this.directory) },
          );
        } catch (cause) {
          await rmdir(this.directory);
          throw cause;
        }
        const release = async () => {
          if ((await retryFs(() => this.owner()))?.nonce !== nonce)
            throw new Error("Lock ownership changed before release");
          // Windows 上读锁持有者文件期间，删除和目录释放可能暂时受阻。
          await retryFs(() => rm(path.join(this.directory, "owner.json")));
          await retryFs(() => rmdir(this.directory));
        };
        try {
          await this.pruneRetired();
        } catch (cause) {
          await release();
          throw cause;
        }
        return release;
      }
      const owner = await retryFs(() => this.owner());
      if (owner && !processExists(owner.pid)) {
        // 使用固定隔离目录，竞争恢复者只能移动同一份过期锁。
        const retired = `${this.directory}.stale-${owner.nonce}`;
        if ((await retryFs(() => this.owner()))?.nonce === owner.nonce)
          await rename(this.directory, retired).then(
            async () => {
              const now = new Date();
              await retryFs(() => utimes(retired, now, now));
            },
            (cause: unknown) => {
              if (
                !isFsError(cause, "ENOENT") &&
                !isFsError(cause, "EEXIST") &&
                !isFsError(cause, "EPERM")
              )
                throw cause;
            },
          );
        // 保留隔离目录一段时间，让已开始的恢复操作结束。
      } else if (!owner) {
        const info = await stat(this.directory).catch((cause: unknown) => {
          if (!isFsError(cause, "ENOENT")) throw cause;
        });
        if (info && Date.now() - info.mtimeMs >= this.staleMs) {
          await rmdir(this.directory).catch((cause: unknown) => {
            if (
              !isFsError(cause, "ENOENT") &&
              !isFsError(cause, "ENOTEMPTY") &&
              !isFsError(cause, "EPERM")
            )
              throw cause;
          });
        }
      }
      if (Date.now() >= deadline)
        throw new Error(`Timed out acquiring lock: ${this.directory}`);
      await delay(15);
    }
  }

  private async pruneRetired(): Promise<void> {
    const parent = path.dirname(this.directory);
    const prefix = `${path.basename(this.directory)}.stale-`;
    const entries = await retryFs(() =>
      readdir(parent, { withFileTypes: true }),
    );
    for (const entry of entries) {
      if (
        !entry.isDirectory() ||
        !entry.name.startsWith(prefix) ||
        !ownerSchema.shape.nonce.safeParse(entry.name.slice(prefix.length))
          .success
      )
        continue;
      const retired = path.join(parent, entry.name);
      const info = await stat(retired);
      if (
        Date.now() - Math.max(info.ctimeMs, info.mtimeMs) >
        Math.max(180_000, this.staleMs)
      )
        await retryFs(() => rm(retired, { recursive: true, force: true }));
    }
  }
}
