import { z } from "zod";
import { SemanticStatusSchema } from "@/types/domain";

// 保留原始引用范围，供校验器指出无效引用的位置。
export const ParsedTrajectoryRefSchema = z
  .strictObject({
    source: z.string(),
    startUnit: z.number(),
    endUnit: z.number().optional(),
  })
  .readonly();
export type ParsedTrajectoryRef = z.infer<typeof ParsedTrajectoryRefSchema>;

export const ParsedWikilinkSchema = z
  .strictObject({
    target: z.string(),
    embed: z.boolean(),
  })
  .readonly();
export type ParsedWikilink = z.infer<typeof ParsedWikilinkSchema>;

export const MemoryBlockSchema = z
  .strictObject({
    id: z.string(),
    text: z.string(),
    status: SemanticStatusSchema.optional(),
    trajectoryRefs: z.array(ParsedTrajectoryRefSchema).readonly(),
    wikilinks: z.array(ParsedWikilinkSchema).readonly(),
  })
  .readonly();
export type MemoryBlock = z.infer<typeof MemoryBlockSchema>;

export const ParsedMemoryDocumentSchema = z
  .strictObject({
    frontmatter: z.record(z.string(), z.unknown()),
    headings: z.array(z.string()).readonly(),
    archiveIndex: z.array(z.string()).readonly(),
    episodics: z.array(MemoryBlockSchema).readonly(),
    semantics: z.array(MemoryBlockSchema).readonly(),
    malformedSections: z.array(z.string()).readonly(),
    malformedDetails: z.array(z.string()).readonly(),
    markdown: z.string(),
  })
  .readonly();
export type ParsedMemoryDocument = z.infer<typeof ParsedMemoryDocumentSchema>;
