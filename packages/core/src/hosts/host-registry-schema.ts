import { z } from "zod";

export const HostIdSchema = z.enum([
  "dsh",
  "codex",
  "claude",
  "openclaw",
  "hermes",
]);
export const HostScopeSchema = z.enum(["user", "workspace"]);
export type HostId = z.infer<typeof HostIdSchema>;
export type HostScope = z.infer<typeof HostScopeSchema>;
export interface HostDirectoryOptions {
  homeDir?: string;
  env?: Readonly<Record<string, string | undefined>>;
  dshHome?: string;
  codexHome?: string;
  claudeHome?: string;
  openclawHome?: string;
  hermesHome?: string;
}

export const HostStatusSchema = z.strictObject({
  id: HostIdSchema,
  name: z.string(),
  detected: z.boolean(),
  installed: z.boolean(),
  targetPath: z.string(),
  installCommand: z.string(),
  uninstallCommand: z.string(),
  note: z.string().optional(),
});
export type HostStatus = z.infer<typeof HostStatusSchema>;
