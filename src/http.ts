import { SESSION_DAYS } from "./users";

// ------------------------------------------------------------ Cookie / 來源檢查

/** __Host- 前綴：瀏覽器強制要求 Secure、Path=/、不可指定網域 */
export const SESSION_COOKIE = "__Host-radar_session";

export const sessionCookie = (token: string) =>
  `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}`;
export const clearCookie = () => `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;

export function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

/** 防跨站偽造請求 (CSRF)：POST 一定要來自本站頁面 */
export function sameOrigin(req: Request): boolean {
  const self = new URL(req.url).origin;
  const origin = req.headers.get("origin");
  if (origin) return origin === self;
  const referer = req.headers.get("referer");
  if (!referer) return false;
  try {
    return new URL(referer).origin === self;
  } catch {
    return false;
  }
}
