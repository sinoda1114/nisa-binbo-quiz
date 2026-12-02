const ADMIN_TOKEN_FORMAT = /^[\x21-\x7E]+$/;

export function isAdminTokenFormat(token: unknown): boolean {
  return typeof token === "string" && ADMIN_TOKEN_FORMAT.test(token);
}
