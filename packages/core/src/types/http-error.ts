export function conflictError(code: string, message: string) {
  return Object.assign(new Error(message), { code, statusCode: 409 });
}
