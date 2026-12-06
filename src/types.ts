export interface Env {
  DB: D1Database;
  /** Cloudflare Workers AI 綁定，用來打分 */
  AI: Ai;
  RUN_TOKEN?: string;
  /** 個資加密主金鑰：base64 的 32 bytes（秘密值） */
  DATA_KEY?: string;
  /** 用這個 Email 註冊的第一個帳號自動成為管理員（秘密值） */
  ADMIN_EMAIL?: string;
  MODEL?: string;
  /** 管理員帳號建立時的預設接案背景 */
  PROFILE?: string;
  MAX_PAGES?: string;
  MAX_NEW_PER_RUN?: string;
  MAX_SCORE_PER_RUN?: string;
}

/** 看板列表上的一列 */
export interface ListEntry {
  id: string; // M.1732345678.A.1B2
  url: string;
  title: string;
  author: string;
  date: string; // 列表上的 "11/23"
  pushes: string;
}

export type BudgetType = "fixed" | "hourly" | "monthly" | "negotiable" | "unknown";

export interface Budget {
  raw: string;
  type: BudgetType;
  min: number | null; // 新台幣
  max: number | null;
}

export interface Duration {
  raw: string;
  minDays: number | null;
  maxDays: number | null;
  urgent: boolean;
}

/** 整理後的一篇案件 */
export interface JobPost {
  id: string;
  url: string;
  title: string;
  category: string | null;
  isReply: boolean;
  author: string;
  postedAt: string | null; // ISO
  poster: string | null;
  contact: string | null;
  location: string | null;
  remote: boolean | null;
  description: string | null;
  tech: string | null;
  budget: Budget;
  duration: Duration;
  validity: string | null; // 有效時間 (徵求到何時)
  other: string | null;
  body: string;
}

export interface FilterResult {
  passed: boolean;
  reasons: string[];
}

/** D1 posts 表的一列，加上目前登入者的評分 (LEFT JOIN user_scores) */
export interface PostRow {
  id: string;
  url: string;
  title: string;
  category: string | null;
  author: string | null;
  posted_at: string | null;
  poster: string | null;
  contact: string | null;
  location: string | null;
  remote: number | null;
  description: string | null;
  tech: string | null;
  budget_raw: string | null;
  budget_type: string | null;
  budget_min: number | null;
  budget_max: number | null;
  duration_raw: string | null;
  duration_min_days: number | null;
  duration_max_days: number | null;
  urgent: number;
  duration_source: "parsed" | "model" | null;
  validity: string | null;
  other: string | null;
  body: string | null;
  rule_passed: number;
  rule_reasons: string | null;
  score: number | null;
  verdict: string | null;
  score_summary: string | null;
  score_pros: string | null;
  score_risks: string | null;
  score_model: string | null;
  scored_at: string | null;
  score_error: string | null;
  score_attempts: number;
  fetched_at: string;
}

export type Role = "admin" | "user";
export type UserStatus = "pending" | "active" | "disabled";

/** D1 users 表的一列 */
export interface UserRow {
  id: number;
  email_hash: string;
  email_enc: string;
  password_hash: string;
  role: Role;
  status: UserStatus;
  profile: string | null;
  must_change_password: number;
  failed_logins: number;
  locked_until: string | null;
  created_at: string;
  approved_at: string | null;
  last_login_at: string | null;
}
