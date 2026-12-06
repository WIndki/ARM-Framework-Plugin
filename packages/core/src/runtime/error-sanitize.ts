export function sanitizeErrorMessage(cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : String(cause);
  const cleaned = raw
    .replace(/Bearer\s+\S+/giu, "Bearer ***")
    .replace(/\bsk-[A-Za-z0-9_-]{6,}\b/gu, "sk-***")
    .replace(/\bnpm_[A-Za-z0-9]{6,}\b/gu, "npm_***")
    .replace(/\s+/gu, " ")
    .trim();
  return (cleaned || "Unknown error").slice(0, 500);
}
