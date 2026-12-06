import {
  blindIndex,
  dataKeys,
  decryptText,
  encryptText,
  hashPassword,
  randomToken,
  sha256Hex,
  tempPassword,
  verifyPassword,
} from "./crypto";
import type { Env, UserRow, UserStatus } from "./types";

const now = () => new Date().toISOString();

export const SESSION_DAYS = 7;
const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;
export const PROFILE_MAX = 2000;

// ------------------------------------------------------------ 驗證

export const normalizeEmail = (s: string) => s.trim().toLowerCase();

export function validEmail(email: string): boolean {
  return email.length <= 254 && /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(email);
}

/** 回傳錯誤訊息；沒問題回傳 null */
export function passwordProblem(pw: string, confirm: string): string | null {
  if (pw.length < PASSWORD_MIN) return `密碼至少要 ${PASSWORD_MIN} 個字元`;
  if (pw.length > PASSWORD_MAX) return `密碼最多 ${PASSWORD_MAX} 個字元`;
  if (pw !== confirm) return "兩次輸入的密碼不一致";
  return null;
}

// ------------------------------------------------------------ 查詢

export async function findUserById(db: D1Database, id: number): Promise<UserRow | null> {
  return db.prepare("SELECT * FROM users WHERE id = ?").bind(id).first<UserRow>();
}

async function findUserByEmail(env: Env, email: string): Promise<UserRow | null> {
  const keys = await dataKeys(env.DATA_KEY);
  const h = await blindIndex(keys, normalizeEmail(email));
  return env.DB.prepare("SELECT * FROM users WHERE email_hash = ?").bind(h).first<UserRow>();
}

export async function decryptEmail(env: Env, user: UserRow): Promise<string> {
  try {
    return await decryptText(await dataKeys(env.DATA_KEY), user.email_enc);
  } catch {
    return "（無法解密）";
  }
}

export interface UserView extends UserRow {
  email: string;
}

export async function listUsers(env: Env): Promise<UserView[]> {
  const { results } = await env.DB.prepare(
    "SELECT * FROM users ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, created_at DESC",
  ).all<UserRow>();
  return Promise.all(results.map(async (u) => ({ ...u, email: await decryptEmail(env, u) })));
}

export async function activeUsersWithProfile(db: D1Database): Promise<{ id: number; profile: string }[]> {
  const { results } = await db
    .prepare("SELECT id, profile FROM users WHERE status = 'active' AND TRIM(COALESCE(profile, '')) <> '' ORDER BY id")
    .all<{ id: number; profile: string }>();
  return results;
}

// ------------------------------------------------------------ 註冊

export type RegisterResult = { kind: "admin" } | { kind: "pending" } | { kind: "error"; message: string };

/**
 * 註冊。Email 已存在時也回傳 pending (不透露帳號是否存在)。
 * 用 ADMIN_EMAIL 註冊、且系統還沒有管理員時，直接成為已啟用的管理員。
 */
export async function registerUser(env: Env, emailIn: string, pw: string, confirm: string): Promise<RegisterResult> {
  const email = normalizeEmail(emailIn);
  if (!validEmail(email)) return { kind: "error", message: "Email 格式不正確" };
  const problem = passwordProblem(pw, confirm);
  if (problem) return { kind: "error", message: problem };

  const keys = await dataKeys(env.DATA_KEY);
  const emailHash = await blindIndex(keys, email);
  const passwordHash = await hashPassword(pw);
  if (await env.DB.prepare("SELECT 1 FROM users WHERE email_hash = ?").bind(emailHash).first()) {
    return { kind: "pending" };
  }

  const adminEmail = env.ADMIN_EMAIL ? normalizeEmail(env.ADMIN_EMAIL) : "";
  const hasAdmin = await env.DB.prepare("SELECT 1 FROM users WHERE role = 'admin' LIMIT 1").first();
  const isAdmin = !!adminEmail && email === adminEmail && !hasAdmin;

  const res = await env.DB.prepare(
    `INSERT OR IGNORE INTO users (email_hash, email_enc, password_hash, role, status, profile, created_at, approved_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      emailHash,
      await encryptText(keys, email),
      passwordHash,
      isAdmin ? "admin" : "user",
      isAdmin ? "active" : "pending",
      isAdmin ? (env.PROFILE ?? null) : null,
      now(),
      isAdmin ? now() : null,
    )
    .run();
  return isAdmin && res.meta.changes ? { kind: "admin" } : { kind: "pending" };
}

// ------------------------------------------------------------ 登入

export type LoginResult = { ok: true; user: UserRow } | { ok: false; message: string };

const GENERIC_LOGIN_ERROR = "Email 或密碼錯誤";

export async function login(env: Env, email: string, pw: string): Promise<LoginResult> {
  const user = await findUserByEmail(env, email);
  if (!user) {
    await hashPassword(pw); // 讓「帳號不存在」與「密碼錯誤」花的時間差不多，避免被試出帳號
    return { ok: false, message: GENERIC_LOGIN_ERROR };
  }
  if (user.locked_until && user.locked_until > now()) {
    return { ok: false, message: `登入失敗次數過多，請 ${LOCK_MINUTES} 分鐘後再試` };
  }
  if (!(await verifyPassword(pw, user.password_hash))) {
    const failed = user.failed_logins + 1;
    const lock = failed >= MAX_FAILED_LOGINS;
    await env.DB.prepare("UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?")
      .bind(lock ? 0 : failed, lock ? new Date(Date.now() + LOCK_MINUTES * 60_000).toISOString() : null, user.id)
      .run();
    return { ok: false, message: GENERIC_LOGIN_ERROR };
  }
  // 密碼正確後才告訴對方帳號狀態
  if (user.status === "pending") return { ok: false, message: "帳號還在等待管理員核准" };
  if (user.status === "disabled") return { ok: false, message: "帳號已停用，請聯絡管理員" };

  await env.DB.prepare("UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = ? WHERE id = ?")
    .bind(now(), user.id)
    .run();
  return { ok: true, user };
}

// ------------------------------------------------------------ Session

/** 建立登入狀態，回傳要放進 cookie 的 token（資料庫只存它的雜湊） */
export async function createSession(db: D1Database, userId: number): Promise<string> {
  const token = randomToken();
  const expires = new Date(Date.now() + SESSION_DAYS * 86_400_000).toISOString();
  await db
    .prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)")
    .bind(await sha256Hex(token), userId, now(), expires)
    .run();
  return token;
}

/** 從 token 找出已登入且仍為啟用狀態的會員 */
export async function userFromSession(db: D1Database, token: string | undefined): Promise<UserRow | null> {
  if (!token || token.length > 100) return null;
  return db
    .prepare(
      `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > ? AND u.status = 'active'`,
    )
    .bind(await sha256Hex(token), now())
    .first<UserRow>();
}

export async function deleteSession(db: D1Database, token: string | undefined): Promise<void> {
  if (!token) return;
  await db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256Hex(token)).run();
}

export async function deleteUserSessions(db: D1Database, userId: number): Promise<void> {
  await db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userId).run();
}

export async function purgeExpiredSessions(db: D1Database): Promise<void> {
  await db.prepare("DELETE FROM sessions WHERE expires_at <= ?").bind(now()).run();
}

// ------------------------------------------------------------ 會員自己的設定

export async function updateProfile(db: D1Database, userId: number, profile: string): Promise<void> {
  await db.prepare("UPDATE users SET profile = ? WHERE id = ?").bind(profile.trim() || null, userId).run();
}

/** 改密碼並登出其他裝置；回傳新的 session token */
export async function changePassword(db: D1Database, userId: number, newPw: string): Promise<string> {
  await db
    .prepare("UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?")
    .bind(await hashPassword(newPw), userId)
    .run();
  await deleteUserSessions(db, userId);
  return createSession(db, userId);
}

// ------------------------------------------------------------ 管理員操作

export async function setUserStatus(db: D1Database, userId: number, status: UserStatus): Promise<void> {
  await db
    .prepare(
      `UPDATE users SET status = ?, approved_at = CASE WHEN ? = 'active' THEN COALESCE(approved_at, ?) ELSE approved_at END
       WHERE id = ? AND role <> 'admin'`,
    )
    .bind(status, status, now(), userId)
    .run();
  if (status !== "active") await deleteUserSessions(db, userId);
}

/** 產生臨時密碼 (只顯示這一次)，會員下次登入必須改密碼 */
export async function resetPassword(db: D1Database, userId: number): Promise<string> {
  const pw = tempPassword();
  await db
    .prepare(
      "UPDATE users SET password_hash = ?, must_change_password = 1, failed_logins = 0, locked_until = NULL WHERE id = ?",
    )
    .bind(await hashPassword(pw), userId)
    .run();
  await deleteUserSessions(db, userId);
  return pw;
}

/** 刪除會員與他的所有評分、登入狀態 */
export async function deleteUser(db: D1Database, userId: number): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userId),
    db.prepare("DELETE FROM user_scores WHERE user_id = ?").bind(userId),
    db.prepare("DELETE FROM users WHERE id = ? AND role <> 'admin'").bind(userId),
  ]);
}
