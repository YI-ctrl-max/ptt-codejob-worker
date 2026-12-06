import { describe, expect, it } from "vitest";
import {
  ConfigError,
  blindIndex,
  dataKeys,
  decryptText,
  encryptText,
  hashPassword,
  randomToken,
  tempPassword,
  verifyPassword,
} from "../src/crypto";
import { SESSION_COOKIE, parseCookies, sameOrigin, sessionCookie } from "../src/http";
import { normalizeEmail, passwordProblem, validEmail } from "../src/users";

// 測試用金鑰 (32 bytes)，正式環境請用 wrangler secret 設定
const KEY = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i)));
const OTHER_KEY = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => 255 - i)));

describe("密碼雜湊", () => {
  it("正確密碼通過、錯誤密碼失敗", async () => {
    const h = await hashPassword("correct horse battery");
    expect(h).toMatch(/^pbkdf2-sha256\$100000\$/);
    expect(h).not.toContain("correct horse");
    expect(await verifyPassword("correct horse battery", h)).toBe(true);
    expect(await verifyPassword("correct horse batterY", h)).toBe(false);
  });

  it("同一個密碼每次雜湊結果都不同 (有隨機 salt)", async () => {
    expect(await hashPassword("same")).not.toBe(await hashPassword("same"));
  });

  it("格式壞掉的雜湊一律不通過", async () => {
    expect(await verifyPassword("x", "")).toBe(false);
    expect(await verifyPassword("x", "md5$1$a$b")).toBe(false);
  });
});

describe("個資加密", () => {
  it("加密後可解回原文，且密文每次不同、看不出原文", async () => {
    const keys = await dataKeys(KEY);
    const a = await encryptText(keys, "user@example.com");
    const b = await encryptText(keys, "user@example.com");
    expect(a).not.toBe(b);
    expect(a).not.toContain("example");
    expect(await decryptText(keys, a)).toBe("user@example.com");
  });

  it("換了金鑰就解不開", async () => {
    const blob = await encryptText(await dataKeys(KEY), "secret");
    await expect(decryptText(await dataKeys(OTHER_KEY), blob)).rejects.toThrow();
  });

  it("密文被竄改就解不開 (GCM 驗證)", async () => {
    const keys = await dataKeys(KEY);
    const [v, iv, ct] = (await encryptText(keys, "secret")).split(".");
    const flipped = ct[0] === "A" ? "B" + ct.slice(1) : "A" + ct.slice(1);
    await expect(decryptText(keys, `${v}.${iv}.${flipped}`)).rejects.toThrow();
  });

  it("盲索引固定、可查詢，但和原文、和其他金鑰都不同", async () => {
    const k1 = await dataKeys(KEY);
    const i1 = await blindIndex(k1, "user@example.com");
    expect(i1).toMatch(/^[0-9a-f]{64}$/);
    expect(await blindIndex(k1, "user@example.com")).toBe(i1);
    expect(await blindIndex(k1, "other@example.com")).not.toBe(i1);
    expect(await blindIndex(await dataKeys(OTHER_KEY), "user@example.com")).not.toBe(i1);
  });

  it("沒設定或太短的 DATA_KEY 會丟 ConfigError", async () => {
    expect(() => dataKeys(undefined)).toThrow(ConfigError);
    await expect(dataKeys(btoa("short"))).rejects.toThrow(ConfigError);
  });
});

describe("隨機值", () => {
  it("session token 夠長且不重複", () => {
    const a = randomToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomToken()).not.toBe(a);
  });
  it("臨時密碼 12 字、只用不易混淆的字元", () => {
    const pw = tempPassword();
    expect(pw).toHaveLength(12);
    expect(pw).not.toMatch(/[O0Il1o]/);
  });
});

describe("輸入檢查", () => {
  it("Email 正規化與格式", () => {
    expect(normalizeEmail("  User@Example.COM ")).toBe("user@example.com");
    expect(validEmail("a@b.co")).toBe(true);
    expect(validEmail("not-an-email")).toBe(false);
    expect(validEmail('a"<script>@b.co')).toBe(false);
  });
  it("密碼規則", () => {
    expect(passwordProblem("short", "short")).toContain("至少");
    expect(passwordProblem("longenough1", "longenough2")).toContain("不一致");
    expect(passwordProblem("longenough1", "longenough1")).toBeNull();
  });
});

describe("Cookie 與來源檢查", () => {
  it("登入 cookie 帶有 HttpOnly / Secure / SameSite", () => {
    const c = sessionCookie("tok");
    expect(c.startsWith(`${SESSION_COOKIE}=tok;`)).toBe(true);
    expect(c).toContain("HttpOnly");
    expect(c).toContain("Secure");
    expect(c).toContain("SameSite=Lax");
  });
  it("解析 cookie", () => {
    expect(parseCookies(`a=1; ${SESSION_COOKIE}=xyz; b=2`)[SESSION_COOKIE]).toBe("xyz");
    expect(parseCookies(null)).toEqual({});
  });
  it("只接受本站送出的 POST", () => {
    const req = (h: Record<string, string>) => new Request("https://radar.example.workers.dev/login", { method: "POST", headers: h });
    expect(sameOrigin(req({ origin: "https://radar.example.workers.dev" }))).toBe(true);
    expect(sameOrigin(req({ origin: "https://evil.example" }))).toBe(false);
    expect(sameOrigin(req({ referer: "https://radar.example.workers.dev/register" }))).toBe(true);
    expect(sameOrigin(req({ referer: "https://evil.example/x" }))).toBe(false);
    expect(sameOrigin(req({}))).toBe(false);
  });
});
