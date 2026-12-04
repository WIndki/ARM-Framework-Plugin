import { appendFile, mkdir, rm, stat, truncate } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { hasErrorCode, readOptionalText } from "@/fs/fs-utils";
import { SemanticChangeSchema } from "@/types/domain";

export const SemanticChangelogEntrySchema = z.strictObject({
  version: z.int().positive(),
  changes: z.array(SemanticChangeSchema),
});
export type SemanticChangelogEntry = z.infer<
  typeof SemanticChangelogEntrySchema
>;

export class SemanticChangelog {
  private readonly filename: string;

  constructor(private readonly directory: string) {
    this.filename = path.join(directory, "semantic-changelog.jsonl");
  }

  async append(
    entry: SemanticChangelogEntry,
    onFailure?: (rollback: () => Promise<void>) => void,
  ): Promise<void> {
    const valid = SemanticChangelogEntrySchema.parse(entry);
    await mkdir(this.directory, { recursive: true });
    if (onFailure) {
      const previous = await stat(this.filename).catch((cause: unknown) => {
        if (!hasErrorCode(cause, "ENOENT")) throw cause;
      });
      if (previous && !previous.isFile())
        throw new Error("Semantic changelog must be a regular file");
      onFailure(() =>
        previous === undefined
          ? rm(this.filename, { force: true })
          : truncate(this.filename, previous.size),
      );
    }
    await appendFile(this.filename, JSON.stringify(valid) + "\n", {
      encoding: "utf8",
      mode: 0o600,
    });
  }

  async read(): Promise<SemanticChangelogEntry[]> {
    const text = await readOptionalText(this.filename);
    return (text ?? "")
      .split("\n")
      .filter(Boolean)
      .map((line) => SemanticChangelogEntrySchema.parse(JSON.parse(line)));
  }
}
