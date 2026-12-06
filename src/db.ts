import type { FilterResult, JobPost, ListEntry, PostRow } from "./types";
import type { ScoreResult } from "./score";

const now = () => new Date().toISOString();

export async function existingIds(db: D1Database, ids: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  // D1 單一查詢最多 100 個綁定參數
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const { results } = await db
      .prepare(`SELECT id FROM posts WHERE id IN (${chunk.map(() => "?").join(",")})`)
      .bind(...chunk)
      .all<{ id: string }>();
    for (const r of results) found.add(r.id);
  }
  return found;
}

/** 只看標題就被擋掉 / 文章已刪除的，存最少欄位避免下次重抓 */
export async function insertSkipped(
  db: D1Database,
  entry: ListEntry,
  category: string | null,
  postedAt: string | null,
  reasons: string[],
): Promise<void> {
  await db
    .prepare(
      `INSERT OR IGNORE INTO posts (id, url, title, category, author, posted_at, rule_passed, rule_reasons, fetched_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    )
    .bind(entry.id, entry.url, entry.title, category, entry.author, postedAt, JSON.stringify(reasons), now())
    .run();
}

export async function insertPost(db: D1Database, p: JobPost, f: FilterResult): Promise<void> {
  await db
    .prepare(
      `INSERT OR REPLACE INTO posts (
         id, url, title, category, author, posted_at,
         poster, contact, location, remote, description, tech,
         budget_raw, budget_type, budget_min, budget_max,
         duration_raw, duration_min_days, duration_max_days, urgent, duration_source,
         validity, other, body, rule_passed, rule_reasons, fetched_at
       ) VALUES (?,?,?,?,?,?, ?,?,?,?,?,?, ?,?,?,?, ?,?,?,?,?, ?,?,?,?,?,?)`,
    )
    .bind(
      p.id, p.url, p.title, p.category, p.author, p.postedAt,
      p.poster, p.contact, p.location, p.remote === null ? null : p.remote ? 1 : 0, p.description, p.tech,
      p.budget.raw || null, p.budget.type, p.budget.min, p.budget.max,
      p.duration.raw || null, p.duration.minDays, p.duration.maxDays, p.duration.urgent ? 1 : 0,
      p.duration.minDays === null ? null : "parsed",
      p.validity, p.other, p.body, f.passed ? 1 : 0, JSON.stringify(f.reasons), now(),
    )
    .run();
}

/** 這位會員還沒評分 (或失敗未滿 3 次) 的近期通過規則文章 */
export async function pendingForUser(db: D1Database, userId: number, limit: number, days = 7): Promise<PostRow[]> {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const { results } = await db
    .prepare(
      `SELECT p.* FROM posts p
       LEFT JOIN user_scores s ON s.post_id = p.id AND s.user_id = ?
       WHERE p.rule_passed = 1 AND p.posted_at >= ?
         AND (s.post_id IS NULL OR (s.score IS NULL AND s.attempts < 3))
       ORDER BY p.posted_at DESC LIMIT ?`,
    )
    .bind(userId, since, limit)
    .all<PostRow>();
  return results;
}

export async function saveUserScore(db: D1Database, userId: number, postId: string, s: ScoreResult): Promise<void> {
  await db.batch([
    db
    .prepare(
      `INSERT INTO user_scores (user_id, post_id, score, verdict, summary, pros, risks, model, scored_at, error, attempts)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1)
       ON CONFLICT (user_id, post_id) DO UPDATE SET
         score = excluded.score, verdict = excluded.verdict, summary = excluded.summary,
         pros = excluded.pros, risks = excluded.risks, model = excluded.model,
         scored_at = excluded.scored_at, error = NULL, attempts = user_scores.attempts + 1`,
    )
    .bind(userId, postId, s.score, s.verdict, s.summary, JSON.stringify(s.pros), JSON.stringify(s.risks), s.model, now()),
    ...durationUpdates(db, postId, s),
  ]);
}

/**
 * 把模型推估的工期寫回文章：只補程式解析不到的 (duration_min_days 為 NULL)，
 * 發案人自己寫的工期不會被覆蓋；多位會員都打分時，以第一個估計為準。
 */
function durationUpdates(db: D1Database, postId: string, s: ScoreResult): D1PreparedStatement[] {
  const d = s.duration;
  if (!d) return [];
  if (d.minDays !== null) {
    return [
      db
        .prepare(
          `UPDATE posts SET duration_min_days = ?, duration_max_days = ?, urgent = MAX(urgent, ?), duration_source = model
           WHERE id = ? AND duration_min_days IS NULL`,
        )
        .bind(d.minDays, d.maxDays, d.urgent ? 1 : 0, postId),
    ];
  }
  return d.urgent
    ? [db.prepare("UPDATE posts SET urgent = 1 WHERE id = ? AND duration_min_days IS NULL").bind(postId)]
    : [];
}

export async function saveUserScoreError(db: D1Database, userId: number, postId: string, error: string): Promise<void> {
  await db
    .prepare(
      `INSERT INTO user_scores (user_id, post_id, error, attempts) VALUES (?, ?, ?, 1)
       ON CONFLICT (user_id, post_id) DO UPDATE SET error = excluded.error, attempts = user_scores.attempts + 1`,
    )
    .bind(userId, postId, error.slice(0, 500))
    .run();
}

/** 會員改了接案背景 → 清掉近期評分，讓下一輪用新背景重打 */
export async function resetRecentScores(db: D1Database, userId: number, days = 7): Promise<void> {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  await db
    .prepare(`DELETE FROM user_scores WHERE user_id = ? AND post_id IN (SELECT id FROM posts WHERE posted_at >= ?)`)
    .bind(userId, since)
    .run();
}

/** posts 加上某位會員的評分，欄位名稱對應 PostRow */
const POST_WITH_SCORE = `SELECT p.*, s.score AS score, s.verdict AS verdict, s.summary AS score_summary,
  s.pros AS score_pros, s.risks AS score_risks, s.model AS score_model, s.scored_at AS scored_at,
  s.error AS score_error, COALESCE(s.attempts, 0) AS score_attempts
  FROM posts p LEFT JOIN user_scores s ON s.post_id = p.id AND s.user_id = ?`;

export interface ListOptions {
  minScore?: number;
  includeFiltered?: boolean;
  days?: number;
  limit?: number;
}

export async function listPosts(db: D1Database, userId: number, o: ListOptions = {}): Promise<PostRow[]> {
  const where: string[] = [];
  const args: unknown[] = [userId];
  if (!o.includeFiltered) where.push("p.rule_passed = 1");
  if (o.minScore !== undefined && Number.isFinite(o.minScore)) {
    where.push("s.score >= ?");
    args.push(o.minScore);
  }
  if (o.days && Number.isFinite(o.days)) {
    where.push("p.posted_at >= ?");
    args.push(new Date(Date.now() - o.days * 86_400_000).toISOString());
  }
  const sql = `${POST_WITH_SCORE} ${where.length ? "WHERE " + where.join(" AND ") : ""}
               ORDER BY COALESCE(s.score, -1) DESC, p.posted_at DESC LIMIT ?`;
  const limit = Number.isFinite(o.limit) ? Math.max(1, Math.min(o.limit!, 500)) : 100;
  args.push(limit);
  const { results } = await db.prepare(sql).bind(...args).all<PostRow>();
  return results;
}

export async function getPost(db: D1Database, userId: number, id: string): Promise<PostRow | null> {
  return db.prepare(`${POST_WITH_SCORE} WHERE p.id = ?`).bind(userId, id).first<PostRow>();
}
