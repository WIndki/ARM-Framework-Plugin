import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export const workspaceGlobIgnore = ["**/.git/**", "**/node_modules/**"];

export function hasErrorCode(error: unknown, code: string): boolean {
  return (
    error !== null &&
    typeof error === "object" &&
    "code" in error &&
    error.code === code
  );
}

export async function retryFs<T>(action: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await action();
    } catch (cause) {
      if (
        attempt >= 6 ||
        !["EPERM", "EBUSY", "EACCES"].some((code) => hasErrorCode(cause, code))
      )
        throw cause;
      await delay(15 * (attempt + 1));
    }
  }
}

export function readOptionalText(
  filename: string,
): Promise<string | undefined> {
  return readFile(filename, "utf8").catch((cause: unknown) => {
    if (!hasErrorCode(cause, "ENOENT")) throw cause;
    return undefined;
  });
}

export async function writeTextAtomic(
  filename: string,
  content: string,
  options: { replace?: boolean; temporaryDirectory?: string } = {},
): Promise<void> {
  if (options.temporaryDirectory === undefined)
    await mkdir(path.dirname(filename), { recursive: true });
  const temporary = path.join(
    options.temporaryDirectory ?? path.dirname(filename),
    `${path.basename(filename)}.${randomUUID()}.tmp`,
  );
  let failed = false;
  try {
    await writeFile(temporary, content, {
      flag: "wx",
      mode: 0o600,
    });
    if (options.replace === false)
      await retryFs(() => link(temporary, filename));
    else await retryFs(() => rename(temporary, filename));
  } catch (cause) {
    failed = true;
    throw cause;
  } finally {
    if (failed || options.replace === false)
      await retryFs(() => rm(temporary, { force: true })).catch(
        (cause: unknown) => {
          if (!failed) throw cause;
        },
      );
  }
}

export function writeJsonAtomic(
  filename: string,
  value: unknown,
): Promise<void> {
  return writeTextAtomic(filename, `${JSON.stringify(value)}\n`);
}

export function normalizedPath(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

export function isContained(root: string, target: string): boolean {
  const relative = path.relative(normalizedPath(root), normalizedPath(target));
  return (
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

export function ensureContained(root: string, target: string): string {
  if (!isContained(root, target))
    throw new RangeError(`Path escapes workspace: ${target}`);
  return target;
}
