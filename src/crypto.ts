/**
 * 加密工具（只用 Web Crypto，Workers 與 Node 都能跑）
 *
 * - 密碼：PBKDF2-SHA256 + 隨機 salt 雜湊，不可還原，只能比對
 * - 個資：AES-256-GCM 加密，金鑰來自秘密值 DATA_KEY
 * - Email 查詢用的「盲索引」：HMAC-SHA256，可以用來找帳號但看不出原文
 *
 * DATA_KEY 遺失 = 所有 Email 無法解密、所有人無法登入，請務必備份。
 */

const te = new TextEncoder();
const td = new TextDecoder();

export class ConfigError extends Error {}

// ------------------------------------------------------------ 編碼

export function b64(bytes: ArrayBuffer | Uint8Array): string {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
  return btoa(s);
}

export function unb64(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const b64url = (bytes: Uint8Array) => b64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

function randomBytes(n: number): Uint8Array<ArrayBuffer> {
  const u = new Uint8Array(n);
  crypto.getRandomValues(u);
  return u;
}

/** 固定時間比較，避免從回應時間猜出內容 */
export function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

// ------------------------------------------------------------ 隨機 token / 雜湊

/** 登入 session 用的隨機 token（256 bit） */
export const randomToken = () => b64url(randomBytes(32));

export async function sha256Hex(s: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", te.encode(s)));
}

/** 管理員重設密碼時產生的臨時密碼（避開容易看錯的字元） */
export function tempPassword(len = 12): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  const out: string[] = [];
  // 拒絕取樣，避免分布不均
  while (out.length < len) {
    for (const b of randomBytes(len * 2)) {
      if (b < 256 - (256 % chars.length) && out.length < len) out.push(chars[b % chars.length]);
    }
  }
  return out.join("");
}

// ------------------------------------------------------------ 密碼

/** Cloudflare Workers 的 PBKDF2 迭代次數上限是 100,000 */
const PBKDF2_ITERATIONS = 100_000;

async function pbkdf2(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", te.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
  return new Uint8Array(bits);
}

/** 回傳格式：pbkdf2-sha256$迭代次數$salt$hash */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await pbkdf2(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2-sha256$${PBKDF2_ITERATIONS}$${b64(salt)}$${b64(hash)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, iter, salt, hash] = stored.split("$");
  const iterations = Number(iter);
  if (algo !== "pbkdf2-sha256" || !Number.isInteger(iterations) || !salt || !hash) return false;
  const actual = await pbkdf2(password, unb64(salt), iterations);
  return timingSafeEqual(actual, unb64(hash));
}

// ------------------------------------------------------------ 個資加密

export interface DataKeys {
  aes: CryptoKey;
  hmac: CryptoKey;
}

const keyCache = new Map<string, Promise<DataKeys>>();

/** 從 DATA_KEY (base64 的 32 bytes) 用 HKDF 分出加密金鑰與索引金鑰 */
export function dataKeys(secret: string | undefined): Promise<DataKeys> {
  if (!secret) throw new ConfigError("伺服器尚未設定 DATA_KEY");
  let p = keyCache.get(secret);
  if (!p) {
    p = (async () => {
      let raw: Uint8Array<ArrayBuffer>;
      try {
        raw = unb64(secret.trim());
      } catch {
        throw new ConfigError("DATA_KEY 不是合法的 base64");
      }
      if (raw.length < 32) throw new ConfigError("DATA_KEY 長度不足，需要 32 bytes (base64 約 44 字)");
      const base = await crypto.subtle.importKey("raw", raw, "HKDF", false, ["deriveKey"]);
      const derive = (info: string, alg: SubtleCryptoImportKeyAlgorithm, usages: string[]) =>
        crypto.subtle.deriveKey(
          { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: te.encode(info) },
          base,
          alg,
          false,
          usages,
        );
      return {
        aes: await derive("case-radar/aes-gcm/v1", { name: "AES-GCM", length: 256 }, ["encrypt", "decrypt"]),
        hmac: await derive("case-radar/blind-index/v1", { name: "HMAC", hash: "SHA-256", length: 256 }, ["sign"]),
      };
    })();
    p.catch(() => keyCache.delete(secret));
    keyCache.set(secret, p);
  }
  return p;
}

/** 回傳格式：v1.iv.密文 (皆 base64) */
export async function encryptText(keys: DataKeys, plain: string): Promise<string> {
  const iv = randomBytes(12);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, keys.aes, te.encode(plain));
  return `v1.${b64(iv)}.${b64(ct)}`;
}

export async function decryptText(keys: DataKeys, blob: string): Promise<string> {
  const [ver, iv, ct] = blob.split(".");
  if (ver !== "v1" || !iv || !ct) throw new Error("無法辨識的加密格式");
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, keys.aes, unb64(ct));
  return td.decode(pt);
}

/** 盲索引：同樣的輸入得到同樣的結果，可以拿來查詢，但無法反推原文 */
export async function blindIndex(keys: DataKeys, value: string): Promise<string> {
  return hex(await crypto.subtle.sign("HMAC", keys.hmac, te.encode(value)));
}
