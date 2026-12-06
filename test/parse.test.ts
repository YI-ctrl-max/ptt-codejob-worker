import { describe, expect, it } from "vitest";
import { RULES } from "../src/config";
import { buildJobPost, extractFields, parseBudget, parseDuration, parseRemote } from "../src/extract";
import { applyRules, titleFilter } from "../src/filter";
import { parseArticle, parseCategory, parseIndex } from "../src/ptt";

const INDEX_HTML = `
<div class="btn-group btn-group-paging">
  <a class="btn wide" href="/bbs/CodeJob/index1.html">最舊</a>
  <a class="btn wide" href="/bbs/CodeJob/index1234.html">&lsaquo; 上頁</a>
</div>
<div class="r-ent">
  <div class="nrec"><span class="hl f3">3</span></div>
  <div class="title">
    <a href="/bbs/CodeJob/M.1732345678.A.1B2.html">[發案] 電商後台 &amp; API 串接</a>
  </div>
  <div class="meta"><div class="author">alice</div><div class="date">11/23</div></div>
</div>
<div class="r-ent">
  <div class="nrec"></div>
  <div class="title">
    (本文已被刪除) [bob]
  </div>
  <div class="meta"><div class="author">-</div><div class="date">11/23</div></div>
</div>
<div class="r-list-sep"></div>
<div class="r-ent">
  <div class="title"><a href="/bbs/CodeJob/M.1600000000.A.AAA.html">[公告] 板規</a></div>
</div>`;

const ARTICLE_BODY = `【 發案者 】：某某科技
【 聯絡方式 】：站內信 或 <a href="/cdn-cgi/l/email-protection" class="__cf_email__" data-cfemail="42282d2002273a232f322e276c212d2f">[email&#160;protected]</a>
【 地　　區 】：台北 (可遠端)
【 專案說明 】：
需要一個電商後台，包含：
1. 商品管理
2. 訂單 API 串接
【 開發環境 】：Next.js, PostgreSQL
【 預　　算 】：3~5 萬
【 開發期限 】：1~2 個月
【 其他說明 】：急件優先`;

const ARTICLE_HTML = `<div id="main-content" class="bbs-screen bbs-content"><div class="article-metaline"><span class="article-meta-tag">作者</span><span class="article-meta-value">alice (愛麗絲)</span></div><div class="article-metaline-right"><span class="article-meta-tag">看板</span><span class="article-meta-value">CodeJob</span></div><div class="article-metaline"><span class="article-meta-tag">標題</span><span class="article-meta-value">[發案] 電商後台 &amp; API 串接</span></div><div class="article-metaline"><span class="article-meta-tag">時間</span><span class="article-meta-value">Sat Nov 23 15:00:00 2024</span></div>
${ARTICLE_BODY}

--
<span class="f2">※ 發信站: 批踢踢實業坊(ptt.cc), 來自: 1.2.3.4 (臺灣)
</span><span class="f2">※ 文章網址: https://www.ptt.cc/bbs/CodeJob/M.1732345678.A.1B2.html
</span><div class="push"><span class="hl push-tag">推 </span><span class="f3 hl push-userid">x</span></div></div>`;

describe("ptt list page", () => {
  it("parses entries, skips deleted and pinned posts", () => {
    const { entries, prevUrl } = parseIndex(INDEX_HTML);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      id: "M.1732345678.A.1B2",
      title: "[發案] 電商後台 & API 串接",
      author: "alice",
      pushes: "3",
    });
    expect(prevUrl).toBe("https://www.ptt.cc/bbs/CodeJob/index1234.html");
  });

  it("parses categories", () => {
    expect(parseCategory("[發案] xx")).toEqual({ category: "發案", isReply: false });
    expect(parseCategory("Re: [發案] xx")).toEqual({ category: "發案", isReply: true });
    expect(parseCategory("沒有分類")).toEqual({ category: null, isReply: false });
  });
});

describe("ptt article page", () => {
  it("strips meta, signature, pushes and restores cf emails", () => {
    const a = parseArticle(ARTICLE_HTML);
    expect(a.meta["作者"]).toBe("alice (愛麗絲)");
    expect(a.body).toContain("【 發案者 】：某某科技");
    expect(a.body).toContain("站內信 或 job@example.com");
    expect(a.body).not.toContain("發信站");
    expect(a.body).not.toContain("推 ");
    expect(a.body.endsWith("急件優先")).toBe(true);
  });
});

describe("field extraction", () => {
  it("splits template fields, including spaced labels", () => {
    const f = extractFields(ARTICLE_BODY);
    expect(f.poster).toBe("某某科技");
    expect(f.location).toBe("台北 (可遠端)");
    expect(f.description).toContain("商品管理");
    expect(f.description).toContain("訂單 API 串接");
    expect(f.tech).toBe("Next.js, PostgreSQL");
    expect(f.budget).toBe("3~5 萬");
    expect(f.duration).toBe("1~2 個月");
    expect(f.other).toBe("急件優先");
  });

  it("handles the current board template (有效時間 / 接案者要求 / ANSI leftovers stripped upstream)", () => {
    const body = [
      "如果對於發案文章格式有不清楚的地方，請參考置底文章： 發案  發案範例",
      "",
      "發案人：Kevin",
      "聯絡方式1：站內信",
      "工作型態: 遠距",
      "有效時間：徵到為止",
      "專案說明：",
      "工地進出管理系統",
      "預算：5000～15000",
      "接案者要求 :需有相關經驗",
      "附註：要開發票",
    ].join("\n");
    const f = extractFields(body);
    expect(f).toMatchObject({
      poster: "Kevin",
      contact: "站內信",
      remote: "遠距",
      validity: "徵到為止",
      description: "工地進出管理系統",
      budget: "5000～15000",
      tech: "需有相關經驗",
      other: "要開發票",
    });
  });

  it("handles plain colon labels with suffixes", () => {
    const f = extractFields("專案預算範圍：50,000\n預算(新台幣)：ignored-dup\n開發期限： 兩週");
    expect(f.budget).toContain("50,000");
    expect(f.duration).toBe("兩週");
  });
});

describe("budget", () => {
  it.each([
    ["3~5 萬", "fixed", 30000, 50000],
    ["30,000 - 50,000 元", "fixed", 30000, 50000],
    ["NT$ 80000", "fixed", 80000, 80000],
    ["5w", "fixed", 50000, 50000],
    ["10k~15k", "fixed", 10000, 15000],
    ["３萬以上", "fixed", 30000, null],
    ["時薪 600", "hourly", 600, 600],
    ["月薪 4.5 萬", "monthly", 45000, 45000],
    ["面議", "negotiable", null, null],
    ["", "unknown", null, null],
    // 以下取自板上真實文章
    ["5000～15000", "fixed", 5000, 15000],
    ["30萬起，請報價", "fixed", 300000, null],
    ["先估30Kup+，之後依規模增減", "fixed", 30000, null],
    ["時薪200up 或依case計算", "hourly", 200, null],
    ["40k/每個月(依專案大小)", "monthly", 40000, 40000],
    ["月4-6 w Twd ，看合作範圍", "monthly", 40000, 60000],
    ["3到7萬一個月，能力好可以更高", "monthly", 30000, 70000],
    ["必須填寫預算範圍，若無填寫違反板規\n每月十萬元", "monthly", 100000, 100000],
    ["必須填寫預算範圍，若無填寫違反板規", "unknown", null, null],
  ])("%s", (raw, type, min, max) => {
    expect(parseBudget(raw)).toMatchObject({ type, min, max });
  });
});

describe("duration", () => {
  const posted = "2024-11-23T07:00:00.000Z";
  it.each([
    ["1~2 個月", 30, 60],
    ["兩週", 14, 14],
    ["10 天內", 10, 10],
    ["3 weeks", 21, 21],
    ["12/31 前", 38, 38],
    ["2024/12/23", 30, 30],
    ["12月底", 35, 35],
  ])("%s", (raw, minDays, maxDays) => {
    expect(parseDuration(raw, posted)).toMatchObject({ minDays, maxDays });
  });

  it("detects urgency", () => {
    expect(parseDuration("越快越好", posted).urgent).toBe(true);
  });
});

describe("remote", () => {
  it.each([
    ["台北 (可遠端)", true],
    ["需進駐台北辦公室", false],
    ["不可遠端", false],
    ["台中", null],
  ])("%s", (t, v) => expect(parseRemote(t)).toBe(v));
});

describe("rules", () => {
  it("title filter blocks non-發案 and closed posts", () => {
    expect(titleFilter("[接案] 我會寫網站", "接案", false, RULES).passed).toBe(false);
    expect(titleFilter("[發案] xx 已徵得", "發案", false, RULES).passed).toBe(false);
    expect(titleFilter("[發案] xx", "發案", false, RULES).passed).toBe(true);
  });

  it("full post passes default rules and low budget fails", () => {
    const entry = parseIndex(INDEX_HTML).entries[0];
    const post = buildJobPost(entry, parseArticle(ARTICLE_HTML));
    expect(post.budget).toMatchObject({ min: 30000, max: 50000 });
    expect(post.remote).toBe(true);
    expect(applyRules(post, RULES).passed).toBe(true);

    const cheap = { ...post, budget: { ...post.budget, min: 2000, max: 4000 } };
    const r = applyRules(cheap, RULES);
    expect(r.passed).toBe(false);
    expect(r.reasons.join()).toContain("預算過低");
  });
});

describe("範本提示文字", () => {
  it("預算欄的「必須填寫…違反板規」提示不算進原文", () => {
    const f = extractFields("預算：\n必須填寫預算範圍，若無填寫違反板規\n\n4萬以上\n接案者要求：會 Figma");
    expect(f.budget).toBe("4萬以上");
    expect(parseBudget(f.budget!)).toMatchObject({ type: "fixed", min: 40000 });
  });
  it("提示與欄位同一行時也會去掉", () => {
    const f = extractFields("預算：必須填寫預算範圍，若無填寫違反板規\n3~5W NTD");
    expect(f.budget).toBe("3~5W NTD");
  });
});
