import type { Budget, BudgetType, Duration, JobPost, ListEntry } from "./types";
import { parseCategory, postedAtFromId, type ParsedArticle } from "./ptt";

// =============================================================== 欄位切割
//
// CodeJob 目前的發案範本 (板規要求) 長這樣：
//   發案人：xxx
//   聯絡方式：站內信
//   有效時間：徵到為止
//   專案說明：....（可多行）
//   預算：3~5W
//   接案者要求：....
// 也相容舊式「【 預　　算 】：」寫法。
// 每個「欄位標頭」之後、下一個標頭之前的文字歸到該欄位。

export type FieldKey =
  | "poster"
  | "contact"
  | "validity"
  | "location"
  | "remote"
  | "description"
  | "tech"
  | "budget"
  | "duration"
  | "other";

const FIELD_ALIASES: Record<FieldKey, string[]> = {
  poster: ["發案人", "發案者", "發案單位", "案主", "公司名稱", "委託人"],
  contact: ["聯絡方式", "聯絡資訊", "聯繫方式", "聯絡人"],
  validity: ["有效時間", "有效期限", "徵求期限"],
  location: ["所在地區", "所在地", "工作地點", "地區", "地點"],
  remote: ["工作型態", "工作方式", "是否遠端", "可否遠端", "遠端"],
  description: ["專案說明", "專案內容", "專案描述", "案件說明", "案件內容", "需求說明", "需求內容", "工作內容"],
  tech: ["接案者要求", "接案者需求", "開發環境", "技術需求", "使用技術", "開發語言", "技能需求", "需要技能", "技術要求"],
  budget: ["專案預算", "案件預算", "預算", "報酬", "酬勞", "薪資"],
  duration: ["開發期限", "專案期限", "開發時程", "專案時程", "完成期限", "工期", "期限", "時程"],
  other: ["接受新手承案否", "其他說明", "其他事項", "備註", "附註", "其他"],
};

const WS = "[\\s\\u3000]*";
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const ALIAS_TO_KEY = new Map<string, FieldKey>();
for (const [key, aliases] of Object.entries(FIELD_ALIASES) as [FieldKey, string[]][]) {
  for (const a of aliases) ALIAS_TO_KEY.set(a, key);
}

// 長的別名放前面；字與字之間允許空白 (範本常寫成「預　　算」)
const ALT = [...ALIAS_TO_KEY.keys()]
  .sort((a, b) => b.length - a.length)
  .map((a) => [...a].map(escapeRe).join(WS))
  .join("|");

const OPEN = "[【\\[［〔(（<]";
const CLOSE = "[】\\]］〕)）>]";
const CJK = "[\\u4e00-\\u9fff\\d]"; // 「聯絡方式1：」「專案預算範圍：」

const KEY_RE = new RegExp(
  `^${WS}(?:\\d{1,2}${WS}[.、)．]${WS})?` +
    `(?:` +
    // 【 預算 】：xxx   或   [預算] xxx
    `${OPEN}${WS}(${ALT})${WS}[^】\\]］〕)）>\\n]{0,12}${CLOSE}${WS}[:：]?` +
    `|` +
    // 預算：xxx   專案預算範圍：xxx   預算(新台幣)：xxx
    `(${ALT})${CJK}{0,3}${WS}(?:[(（][^)）\\n]{0,12}[)）])?${WS}[:：]` +
    `)${WS}(.*)$`,
);

/** 發文範本內建的提示文字，例如「必須填寫預算範圍，若無填寫違反板規」，不算欄位內容 */
const TEMPLATE_HINT_RE = /^\s*[(（]?\s*(?:必須|務必|請)填寫.*(?:違反板規|板規)\s*[)）]?\s*$/;

export function extractFields(body: string): Partial<Record<FieldKey, string>> {
  const acc = new Map<FieldKey, string[]>();
  let cur: FieldKey | null = null;

  for (const rawLine of body.split(/\r?\n/)) {
    const m = KEY_RE.exec(rawLine);
    if (m && m[3] !== undefined && TEMPLATE_HINT_RE.test(m[3])) m[3] = "";
    const line = TEMPLATE_HINT_RE.test(rawLine) ? "" : rawLine;
    if (m) {
      const alias = (m[1] ?? m[2] ?? "").replace(/[\s　]/g, "");
      const key = ALIAS_TO_KEY.get(alias);
      if (key) {
        cur = key;
        if (!acc.has(key)) acc.set(key, []);
        acc.get(key)!.push(m[3] ?? "");
        continue;
      }
    }
    if (cur) acc.get(cur)!.push(line);
  }

  const out: Partial<Record<FieldKey, string>> = {};
  for (const [k, lines] of acc) {
    const text = lines.join("\n").trim();
    if (text) out[k] = text;
  }
  return out;
}

// =============================================================== 共用

/** 全形英數符號轉半形，全形空白轉半形空白 */
export function toHalfWidth(s: string): string {
  return s
    .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/　/g, " ");
}

// =============================================================== 預算

const MONEY_UNIT: Record<string, number> = { "萬": 10000, w: 10000, "千": 1000, k: 1000 };
const unitMul = (u: string | undefined) => (u ? (MONEY_UNIT[u.toLowerCase()] ?? 1) : 1);

const NUM = "(?<![\\d.])(\\d+(?:\\.\\d+)?)(?![\\d.])";
const MONEY_UNIT_RE = "(萬|千|[wWkK](?![a-zA-Z]))?";
const NOT_MONEY_AFTER = "(?!\\s*(?:年|天|日|週|周|個|小時|人|%|頁|次|工作天))";

const BUDGET_RANGE = new RegExp(
  `${NUM}\\s*${MONEY_UNIT_RE}\\s*(?:~|-|–|—|到|至)\\s*${NUM}\\s*${MONEY_UNIT_RE}${NOT_MONEY_AFTER}`,
);
const BUDGET_SINGLE = new RegExp(`${NUM}\\s*${MONEY_UNIT_RE}${NOT_MONEY_AFTER}`, "g");

/** 「十萬」「兩千」「二十五萬」→ 阿拉伯數字 (到 99 為止就夠用) */
function cnMoneyToDigits(s: string): string {
  const d: Record<string, number> = { 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  return s.replace(/([一二兩三四五六七八九]?十[一二三四五六七八九]?|[一二兩三四五六七八九])(?=\s*(?:萬|千))/g, (m) => {
    if (!m.includes("十")) return String(d[m]);
    const [tens, ones] = m.split("十");
    return String((tens ? d[tens] : 1) * 10 + (ones ? d[ones] : 0));
  });
}

export function parseBudget(raw: string | null | undefined): Budget {
  const text = (raw ?? "").trim();
  const s = cnMoneyToDigits(toHalfWidth(text))
    .replace(/(\d),(?=\d{3})/g, "$1")
    .replace(/(?<=[\d萬千wWkK])\s*(?:up|\+)+(?![a-zA-Z])/gi, "以上"); // 30Kup+、200up、$1000 +

  let type: BudgetType = "unknown";
  if (/時薪|每小時|\/\s*(?:hr|h|小時)|per\s*hour|hourly/i.test(s)) type = "hourly";
  else if (/月薪|每個?月|\/\s*(?:每個?)?月|一個月|^\s*月\s*\d|per\s*month|monthly/i.test(s)) type = "monthly";

  let min: number | null = null;
  let max: number | null = null;

  const r = BUDGET_RANGE.exec(s);
  if (r) {
    const u2 = r[4];
    const u1 = r[2] ?? u2; // 「3~5萬」：前面沒寫單位就沿用後面的
    const a = Number(r[1]) * unitMul(u1);
    const b = Number(r[3]) * unitMul(u2);
    if (Math.max(a, b) >= 100) {
      min = Math.min(a, b);
      max = Math.max(a, b);
    }
  }
  if (min === null) {
    const amounts: number[] = [];
    for (const m of s.matchAll(BUDGET_SINGLE)) {
      const v = Number(m[1]) * unitMul(m[2]);
      if (v >= 100) amounts.push(v);
    }
    if (amounts.length) {
      min = Math.min(...amounts);
      max = /以上|起/.test(s) && amounts.length === 1 ? null : Math.max(...amounts);
    }
  }

  if (min === null && max === null) {
    if (/面議|可議|議價|報價|再議|洽談|討論|待議|negotiable/i.test(s)) type = "negotiable";
  } else if (type === "unknown") {
    type = "fixed";
  }

  return {
    raw: text,
    type,
    min: min === null ? null : Math.round(min),
    max: max === null ? null : Math.round(max),
  };
}

// =============================================================== 工期

const CN_NUM: Record<string, string> = {
  一: "1", 二: "2", 兩: "2", 三: "3", 四: "4", 五: "5", 六: "6", 七: "7", 八: "8", 九: "9", 十: "10", 半: "0.5",
};

const DUR_UNIT = "(個工作天|工作天|個月|個星期|個禮拜|星期|禮拜|週|周|天|日|年|weeks?|days?|months?)";
const DUR_RANGE = new RegExp(
  `${NUM}\\s*${DUR_UNIT}?\\s*(?:~|-|–|到|至)\\s*${NUM}\\s*${DUR_UNIT}`,
  "gi",
);
const DUR_SINGLE = new RegExp(`(?<![\\d./])(\\d+(?:\\.\\d+)?)\\s*${DUR_UNIT}`, "gi");

const DATE_FULL = /(20\d{2})\s*[\/\-.年]\s*(\d{1,2})\s*[\/\-.月]\s*(\d{1,2})\s*[日號]?/g;
const DATE_MONTH_PART = /(?<!\d)(\d{1,2})\s*月\s*(底|初|中)/g;
const DATE_MD = /(?<![\d\/])(\d{1,2})\s*[\/月]\s*(\d{1,2})\s*[日號]?(?![\d\/])/g;

function unitDays(u: string): number {
  if (/月|month/i.test(u)) return 30;
  if (/週|周|星期|禮拜|week/i.test(u)) return 7;
  if (/年/.test(u)) return 365;
  return 1;
}

const DAY_MS = 86_400_000;
const TPE_OFFSET_MS = 8 * 3600_000;

/** 台北時間某天 00:00 的 UTC 毫秒 */
function tpeDate(y: number, m: number, d: number): number {
  return Date.UTC(y, m - 1, d) - TPE_OFFSET_MS;
}

export function parseDuration(raw: string | null | undefined, postedAt: string | null): Duration {
  const text = (raw ?? "").trim();
  let s = toHalfWidth(text).replace(
    /([一二兩三四五六七八九十半])(?=\s*(?:個工作天|工作天|個月|個星期|個禮拜|星期|禮拜|週|周|天|年))/g,
    (c) => CN_NUM[c] ?? c,
  );

  const days: number[] = [];
  const posted = postedAt ? Date.parse(postedAt) : Date.now();
  const postedYear = new Date(posted + TPE_OFFSET_MS).getUTCFullYear();
  const daysUntil = (target: number) => Math.ceil((target - posted) / DAY_MS);

  // 1) 明確日期 → 換算成距發文幾天
  s = s.replace(DATE_FULL, (_m, y, mo, d) => {
    const n = daysUntil(tpeDate(+y, +mo, +d));
    if (n > 0) days.push(n);
    return " ";
  });
  s = s.replace(DATE_MONTH_PART, (_m, mo, part) => {
    const day = part === "初" ? 5 : part === "中" ? 15 : 28;
    let n = daysUntil(tpeDate(postedYear, +mo, day));
    if (n <= 0) n = daysUntil(tpeDate(postedYear + 1, +mo, day));
    if (n > 0) days.push(n);
    return " ";
  });
  s = s.replace(DATE_MD, (m, mo, d) => {
    if (+mo < 1 || +mo > 12 || +d < 1 || +d > 31) return m;
    let n = daysUntil(tpeDate(postedYear, +mo, +d));
    if (n <= 0) n = daysUntil(tpeDate(postedYear + 1, +mo, +d));
    if (n > 0) days.push(n);
    return " ";
  });

  // 2) 「2~3 週」這種區間
  s = s.replace(DUR_RANGE, (_m, a, u1, b, u2) => {
    days.push(Number(a) * unitDays(u1 ?? u2), Number(b) * unitDays(u2));
    return " ";
  });

  // 3) 單一數值「1 個月」
  for (const m of s.matchAll(DUR_SINGLE)) {
    const n = Number(m[1]);
    if (/年/.test(m[2]) && n > 20) continue; // 2025年 之類的
    days.push(n * unitDays(m[2]));
  }

  const valid = days.filter((d) => d > 0 && d < 3650).map((d) => Math.round(d));
  return {
    raw: text,
    minDays: valid.length ? Math.min(...valid) : null,
    maxDays: valid.length ? Math.max(...valid) : null,
    urgent: /急|越快越好|愈快愈好|盡快|儘快|asap|馬上|立即/i.test(text),
  };
}

// =============================================================== 遠端

export function parseRemote(text: string): boolean | null {
  if (/不可遠端|無法遠端|不接受遠端|非遠端|不能遠端|不開放遠端/.test(text)) return false;
  const onsite = /(?:需|須|要|必須)(?:進駐|駐點|到場|到府|進公司|面對面|到公司)|駐點/.test(text);
  const remote = /遠端|遠距|remote|不限地區|地區不限|全台皆可|線上|wfh/i.test(text);
  if (onsite && !remote) return false;
  if (remote) return true;
  return null;
}

// =============================================================== 組合

export function buildJobPost(entry: ListEntry, article: ParsedArticle): JobPost {
  const title = article.meta["標題"] || entry.title;
  const { category, isReply } = parseCategory(title);
  const postedAt = postedAtFromId(entry.id);
  const f = extractFields(article.body);
  const remoteText = [title, f.remote, f.location, f.other, f.description].filter(Boolean).join("\n");

  // 現行範本沒有「工期」欄，退而從專案說明裡提到時程的句子找
  const durationText =
    f.duration ??
    (f.description ?? "")
      .split("\n")
      .filter((l) => /工期|時程|期限|完成|交付|上線|結案|deadline/i.test(l))
      .join("\n");

  return {
    id: entry.id,
    url: entry.url,
    title,
    category,
    isReply,
    author: article.meta["作者"] || entry.author,
    postedAt,
    poster: f.poster ?? null,
    contact: f.contact ?? null,
    location: f.location ?? null,
    remote: parseRemote(remoteText),
    // 沒照範本寫的文章：整篇當作說明
    description: f.description ?? article.body,
    tech: f.tech ?? null,
    budget: parseBudget(f.budget),
    duration: parseDuration(durationText, postedAt),
    validity: f.validity ?? null,
    other: f.other ?? null,
    body: article.body,
  };
}
