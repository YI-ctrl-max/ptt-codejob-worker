import type { ListEntry } from "./types";

export const PTT_BASE = "https://www.ptt.cc";
export const BOARD = "CodeJob";
export const INDEX_URL = `${PTT_BASE}/bbs/${BOARD}/index.html`;

const HEADERS: Record<string, string> = {
  "User-Agent": "Mozilla/5.0 (compatible; codejob-watcher/0.1)",
  "Accept-Language": "zh-TW,zh;q=0.9",
  Cookie: "over18=1",
};

/** 抓 PTT 頁面；404 (文章被刪) 回傳 null，其他錯誤丟出例外 */
export async function fetchPtt(url: string): Promise<string | null> {
  const res = await fetch(url, { headers: HEADERS });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`PTT HTTP ${res.status} for ${url}`);
  return res.text();
}

// ---------------------------------------------------------------- HTML 工具

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  lsaquo: "‹",
  rsaquo: "›",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const cp = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    return NAMED_ENTITIES[e.toLowerCase()] ?? m;
  });
}

export function stripTags(s: string): string {
  return s.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "");
}

/** ptt.cc 前面有 Cloudflare，email 會被轉成 data-cfemail，這裡還原 */
function decodeCfEmail(hex: string): string {
  const key = parseInt(hex.slice(0, 2), 16);
  let out = "";
  for (let i = 2; i + 1 < hex.length; i += 2) {
    out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
  }
  return out;
}

function restoreEmails(html: string): string {
  return html.replace(
    /<(a|span)\b[^>]*data-cfemail="([0-9a-fA-F]+)"[^>]*>[\s\S]*?<\/\1>/g,
    (_m, _tag, hex: string) => decodeCfEmail(hex),
  );
}

// ---------------------------------------------------------------- 列表頁

export function parseIndex(html: string): { entries: ListEntry[]; prevUrl: string | null } {
  // 置底文 (公告) 在 r-list-sep 之後，不要
  const sep = html.indexOf('class="r-list-sep"');
  const listHtml = sep >= 0 ? html.slice(0, sep) : html;

  const entries: ListEntry[] = [];
  for (const block of listHtml.split('<div class="r-ent">').slice(1)) {
    const a = block.match(/<a href="(\/bbs\/[^"\/]+\/(M\.\d+\.A\.[0-9A-Za-z]+)\.html)">([\s\S]*?)<\/a>/);
    if (!a) continue; // (本文已被刪除)
    entries.push({
      id: a[2],
      url: PTT_BASE + a[1],
      title: decodeEntities(stripTags(a[3])).trim(),
      author: block.match(/<div class="author">([^<]*)<\/div>/)?.[1]?.trim() ?? "",
      date: block.match(/<div class="date">([^<]*)<\/div>/)?.[1]?.trim() ?? "",
      pushes: block.match(/<div class="nrec">(?:<span[^>]*>)?([^<]*)/)?.[1]?.trim() ?? "",
    });
  }

  const prev = html.match(/<a class="btn wide" href="([^"]+)">[^<]*上頁<\/a>/);
  return { entries, prevUrl: prev ? PTT_BASE + prev[1] : null };
}

// ---------------------------------------------------------------- 文章頁

export interface ParsedArticle {
  meta: Record<string, string>; // 作者 / 看板 / 標題 / 時間
  body: string;
}

export function parseArticle(html: string): ParsedArticle {
  const start = html.indexOf('id="main-content"');
  if (start < 0) throw new Error("找不到 #main-content");
  let content = html.slice(html.indexOf(">", start) + 1);

  // 推文、輪詢區塊、script 之後都不要 (有些文章沒有「※ 發信站」可以切)
  const ends = ['<div class="push">', '<div id="article-polling"', "<script"]
    .map((m) => content.indexOf(m))
    .filter((i) => i >= 0);
  if (ends.length) content = content.slice(0, Math.min(...ends));

  const meta: Record<string, string> = {};
  for (const m of content.matchAll(
    /<span class="article-meta-tag">([^<]*)<\/span><span class="article-meta-value">([^<]*)<\/span>/g,
  )) {
    meta[m[1].trim()] = decodeEntities(m[2]).trim();
  }
  content = content.replace(/<div class="article-metaline(?:-right)?">[\s\S]*?<\/div>/g, "");

  let text = decodeEntities(stripTags(restoreEmails(content)));

  // 切掉「※ 發信站」以後，以及簽名檔分隔線 "--"
  const sig = text.lastIndexOf("※ 發信站");
  if (sig >= 0) text = text.slice(0, sig);
  const dash = text.lastIndexOf("\n--\n");
  if (dash >= 0) text = text.slice(0, dash);

  text = text
    .replace(/\r/g, "")
    .replace(/(?:\x1b|\*)\[[\d;]*m/g, "") // 殘留的 ANSI 色碼，例如 *[1;35;40m
    .split("\n")
    .filter((l) => !/^※ (?:編輯|文章網址|發信站)/.test(l.trim()))
    .join("\n");

  return { meta, body: text.replace(/\n{3,}/g, "\n\n").trim() };
}

// ---------------------------------------------------------------- 其他

/** 從文章代碼取發文時間：M.<unix秒>.A.xxx */
export function postedAtFromId(id: string): string | null {
  const m = id.match(/^M\.(\d+)\./);
  return m ? new Date(Number(m[1]) * 1000).toISOString() : null;
}

/** "[發案] xxx" -> { category: "發案" }；"Re: [發案] xxx" -> isReply */
export function parseCategory(title: string): { category: string | null; isReply: boolean } {
  const m = title.match(/^\s*((?:Re|Fw)\s*:\s*)?[\[［【]\s*([^\]］】]+?)\s*[\]］】]/i);
  return {
    category: m ? m[2] : null,
    isReply: /^\s*(?:Re|Fw)\s*:/i.test(title),
  };
}
