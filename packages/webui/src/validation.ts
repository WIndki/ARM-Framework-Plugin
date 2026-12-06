import type { ZodError } from "zod";

export function formatZodError(error: ZodError): string {
  return error.issues
    .map(({ path, message }) =>
      path.length ? `${path.join(".")}: ${message}` : message,
    )
    .join("; ");
}
