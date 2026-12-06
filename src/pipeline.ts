import { RULES } from "./config";
import { existingIds, insertPost, insertSkipped, pendingForUser, saveUserScore, saveUserScoreError } from "./db";
import { buildJobPost } from "./extract";
import { applyRules, titleFilter } from "./filter";
import { INDEX_URL, fetchPtt, parseArticle, parseCategory, parseIndex, postedAtFromId } from "./ptt";
import { scorePost } from "./score";
import type { Env, ListEntry, PostRow } from "./types";
import { activeUsersWithProfile, purgeExpiredSessions } from "./users";

export interface RunStats {
  listed: number;
  new: number;
  skippedByTitle: number;
  fetched: number;
  passed: number;
  scored: number;
  errors: string[];
}

const intVar = (v: string | undefined, d: number) => {
  const n = Number.parseInt(v ?? "", 10);
  return Number.isFinite(n) && n >= 0 ? n : d;
};

const tsOf = (id: string) => Number(id.split(".")[1] ?? 0);
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function runPipeline(env: Env): Promise<RunStats> {
  const maxPages = intVar(env.MAX_PAGES, 2);
  const maxNew = intVar(env.MAX_NEW_PER_RUN, 15);
  const maxScore = intVar(env.MAX_SCORE_PER_RUN, 8);
  const stats: RunStats = { listed: 0, new: 0, skippedByTitle: 0, fetched: 0, passed: 0, scored: 0, errors: [] };

  // 1) 抓列表
  const entries = new Map<string, ListEntry>();
  let url: string | null = INDEX_URL;
  for (let i = 0; i < maxPages && url; i++) {
    try {
      const html = await fetchPtt(url);
      if (!html) break;
      const page = parseIndex(html);
      for (const e of page.entries) entries.set(e.id, e);
      url = page.prevUrl;
    } catch (e) {
      stats.errors.push(`list ${url}: ${errMsg(e)}`);
      break;
    }
  }
  stats.listed = entries.size;

  // 2) 新文章：先用標題篩，過了才抓內文 → 整理欄位 → 規則篩選 → 存 D1
  const known = await existingIds(env.DB, [...entries.keys()]);
  const fresh = [...entries.values()]
    .filter((e) => !known.has(e.id))
    .sort((a, b) => tsOf(b.id) - tsOf(a.id)); // 新的先處理
  stats.new = fresh.length;

  let fetchedCount = 0;
  for (const entry of fresh) {
    const { category, isReply } = parseCategory(entry.title);
    const postedAt = postedAtFromId(entry.id);
    try {
      const pre = titleFilter(entry.title, category, isReply, RULES);
      if (!pre.passed) {
        await insertSkipped(env.DB, entry, category, postedAt, pre.reasons);
        stats.skippedByTitle++;
        continue;
      }
      if (fetchedCount >= maxNew) continue; // 留到下一輪
      fetchedCount++;

      const html = await fetchPtt(entry.url);
      if (!html) {
        await insertSkipped(env.DB, entry, category, postedAt, ["文章已刪除"]);
        continue;
      }
      stats.fetched++;
      const post = buildJobPost(entry, parseArticle(html));
      const result = applyRules(post, RULES);
      await insertPost(env.DB, post, result);
      if (result.passed) stats.passed++;
    } catch (e) {
      stats.errors.push(`${entry.id}: ${errMsg(e)}`);
    }
  }

  // 3) 大語言模型打分：每位已核准、有填背景的會員各打一份；
  //    每輪總量上限 maxScore，各會員輪流分配，失敗的下次重試 (最多 3 次)
  if (env.AI && maxScore > 0) {
    const users = await activeUsersWithProfile(env.DB);
    const queues = await Promise.all(users.map((u) => pendingForUser(env.DB, u.id, maxScore)));
    const jobs: { userId: number; profile: string; row: PostRow }[] = [];
    for (let i = 0; jobs.length < maxScore && queues.some((q) => i < q.length); i++) {
      queues.forEach((q, k) => {
        if (i < q.length && jobs.length < maxScore) jobs.push({ userId: users[k].id, profile: users[k].profile, row: q[i] });
      });
    }
    for (const j of jobs) {
      try {
        await saveUserScore(env.DB, j.userId, j.row.id, await scorePost(env, j.row, j.profile));
        stats.scored++;
      } catch (e) {
        await saveUserScoreError(env.DB, j.userId, j.row.id, errMsg(e));
        stats.errors.push(`score u${j.userId} ${j.row.id}: ${errMsg(e)}`);
      }
    }
  }

  // 4) 清掉過期的登入狀態
  try {
    await purgeExpiredSessions(env.DB);
  } catch (e) {
    stats.errors.push(`purge sessions: ${errMsg(e)}`);
  }

  return stats;
}
