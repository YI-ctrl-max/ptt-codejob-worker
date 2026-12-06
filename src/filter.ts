import type { Rules } from "./config";
import type { FilterResult, JobPost } from "./types";

const has = (text: string, word: string) => text.toLowerCase().includes(word.toLowerCase());

/** 只看標題就能判斷的規則 —— 不過就不必抓內文 */
export function titleFilter(
  title: string,
  category: string | null,
  isReply: boolean,
  rules: Rules,
): FilterResult {
  const reasons: string[] = [];
  if (rules.skipReplies && isReply) reasons.push("回文");
  if (rules.categories.length && !(category && rules.categories.includes(category))) {
    reasons.push(`分類不符 (${category ?? "無分類"})`);
  }
  const hit = rules.titleExclude.find((w) => has(title, w));
  if (hit) reasons.push(`標題含「${hit}」`);
  return { passed: reasons.length === 0, reasons };
}

export function applyRules(post: JobPost, rules: Rules): FilterResult {
  const { reasons } = titleFilter(post.title, post.category, post.isReply, rules);

  const fullText = `${post.title}\n${post.body}`;
  const excluded = rules.excludeKeywords.find((w) => has(fullText, w));
  if (excluded) reasons.push(`內文含排除字「${excluded}」`);

  if (rules.includeKeywords.length) {
    const focus = [post.title, post.description, post.tech].filter(Boolean).join("\n");
    if (!rules.includeKeywords.some((w) => has(focus, w))) reasons.push("沒有命中任何關鍵字");
  }

  // 預算
  const b = post.budget;
  if (b.type === "negotiable" && !rules.allowNegotiable) reasons.push("預算面議");
  if (b.type === "unknown" && !rules.allowUnknownBudget) reasons.push("未寫預算");
  if (b.type === "fixed" || b.type === "hourly" || b.type === "monthly") {
    const top = b.max ?? b.min;
    const floor = rules.minBudget[b.type];
    if (top !== null && top < floor) reasons.push(`預算過低 (${top} < ${floor})`);
  }

  // 工期
  const d = post.duration;
  if (rules.maxDurationDays !== null && d.minDays !== null && d.minDays > rules.maxDurationDays) {
    reasons.push(`工期太長 (${d.minDays} 天)`);
  }
  if (rules.minDurationDays !== null && d.maxDays !== null && d.maxDays < rules.minDurationDays) {
    reasons.push(`工期太趕 (${d.maxDays} 天)`);
  }

  // 地點
  if (rules.requireRemote && post.remote !== true) reasons.push("非遠端或未註明可遠端");
  if (rules.locations.length && post.remote !== true) {
    const loc = post.location ?? "";
    if (!rules.locations.some((l) => has(loc, l))) reasons.push(`地區不符 (${loc || "未寫"})`);
  }

  return { passed: reasons.length === 0, reasons };
}
