const ADMIN_TOKEN_FORMAT = /^[\x21-\x7E]+$/;

export function isAdminTokenFormat(token: string): boolean {
  return ADMIN_TOKEN_FORMAT.test(token);
}
