import type { PostRow, UserRow } from "./types";
import type { UserView } from "./users";
import { PASSWORD_MAX, PASSWORD_MIN, PROFILE_MAX } from "./users";

export const esc = (s: unknown) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );

const money = (n: number | null) => (n === null ? "?" : n >= 10000 ? `${+(n / 10000).toFixed(1)}萬` : String(n));

function fmtBudget(r: PostRow): string {
  if (r.budget_min === null && r.budget_max === null) {
    return r.budget_type === "negotiable" ? "面議" : r.budget_raw ? "未解析" : "—";
  }
  const unit = r.budget_type === "hourly" ? "/時" : r.budget_type === "monthly" ? "/月" : "";
  const range = r.budget_min === r.budget_max ? money(r.budget_min) : `${money(r.budget_min)}~${money(r.budget_max)}`;
  return range + unit;
}

/** 模型推估的工期前面加「約」，和發案人自己寫的區分 */
export function fmtDuration(r: Pick<PostRow, "duration_min_days" | "duration_max_days" | "urgent" | "duration_source">): string {
  if (r.duration_min_days === null) return r.urgent ? "急" : "—";
  const d =
    r.duration_min_days === r.duration_max_days
      ? `${r.duration_min_days}天`
      : `${r.duration_min_days}~${r.duration_max_days}天`;
  const text = r.duration_source === "model" ? `約${d}` : d;
  return r.urgent ? `${text}（急）` : text;
}

/** ISO → 台北時間 "MM-DD HH:mm" */
export const tpeTime = (iso: string | null) =>
  iso ? new Date(Date.parse(iso) + 8 * 3600_000).toISOString().slice(5, 16).replace("T", " ") : "";

const parseList = (s: string | null): string[] => {
  try {
    const v = JSON.parse(s ?? "[]");
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
};

// ------------------------------------------------------------ 版型

const CSS = `
:root{--bg:#fff;--fg:#1a1a1a;--muted:#6b6b6b;--line:#e5e5e5;--card:#f7f7f7;--accent:#1f5fbf;--apply:#16794c;--maybe:#a66300;--skip:#999;--err:#b42318;--ok:#16794c}
@media (prefers-color-scheme:dark){:root{--bg:#141414;--fg:#e8e8e8;--muted:#9a9a9a;--line:#2a2a2a;--card:#1d1d1d;--accent:#7aa7ff;--apply:#4ccb8a;--maybe:#e8a33d;--skip:#666;--err:#ff8a80;--ok:#4ccb8a}}
*{box-sizing:border-box}
body{margin:0;padding:16px;background:var(--bg);color:var(--fg);font:15px/1.6 system-ui,-apple-system,"Noto Sans TC",sans-serif}
main{max-width:1100px;margin:0 auto}
.narrow{max-width:420px}
h1{font-size:20px;margin:0 0 12px}
h2{font-size:16px;margin:24px 0 8px}
a{color:var(--accent)}
header{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;justify-content:space-between;margin-bottom:16px;padding-bottom:12px;border-bottom:1px solid var(--line)}
header nav{display:flex;flex-wrap:wrap;gap:12px;align-items:center;font-size:14px}
header .who{color:var(--muted);font-size:13px}
.brand{font-weight:700;color:var(--fg);text-decoration:none}
.flash{padding:10px 12px;border-radius:8px;margin:0 0 16px;background:var(--card);border-left:4px solid var(--accent)}
.flash.err{border-color:var(--err)}
.flash.ok{border-color:var(--ok)}
form.stack{display:flex;flex-direction:column;gap:12px}
label{display:flex;flex-direction:column;gap:4px;font-size:14px}
input[type=email],input[type=password],textarea{font:inherit;padding:8px 10px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--fg);width:100%}
textarea{min-height:160px;resize:vertical}
button{font:inherit;padding:8px 14px;border-radius:8px;border:1px solid var(--accent);background:var(--accent);color:#fff;cursor:pointer}
button.link{background:none;border:none;color:var(--accent);padding:0;text-decoration:underline}
button.ghost{background:none;color:var(--accent)}
button.danger{background:none;border-color:var(--err);color:var(--err)}
.hint{color:var(--muted);font-size:13px}
.wrap{overflow-x:auto}
table{border-collapse:collapse;width:100%;min-width:720px}
th,td{text-align:left;padding:8px;border-bottom:1px solid var(--line);vertical-align:top}
th{font-weight:600;color:var(--muted);font-size:12px}
.score{font-weight:700;font-size:16px}
.v-apply{color:var(--apply)}.v-maybe{color:var(--maybe)}.v-skip{color:var(--skip)}
.sum{color:var(--muted);font-size:13px;margin-top:2px}
.muted{color:var(--muted)}
.filtered{opacity:.55}
.nowrap{white-space:nowrap}
.inline{display:inline-flex;gap:6px;align-items:center;margin:0}
.actions{display:flex;flex-wrap:wrap;gap:8px}
.badge{display:inline-block;padding:0 8px;border-radius:999px;font-size:12px;border:1px solid var(--line)}
.b-pending{color:var(--maybe);border-color:var(--maybe)}.b-active{color:var(--ok);border-color:var(--ok)}.b-disabled{color:var(--skip)}
code.pw{font-size:18px;padding:4px 8px;background:var(--card);border-radius:6px;user-select:all}
`;

export interface Flash {
  kind: "ok" | "err" | "info";
  text: string;
}

export function layout(title: string, body: string, opts: { user?: UserRow | null; email?: string; flash?: Flash | null } = {}): string {
  const { user, flash } = opts;
  const nav = user
    ? `<nav>
  <a href="/">案件</a>
  <a href="/settings">設定</a>
  ${user.role === "admin" ? `<a href="/admin">會員管理</a>` : ""}
  <span class="who">${esc(opts.email ?? "")}</span>
  <form method="post" action="/logout" class="inline"><button class="link" type="submit">登出</button></form>
</nav>`
    : `<nav><a href="/login">登入</a><a href="/register">註冊</a></nav>`;
  return `<!doctype html>
<html lang="zh-Hant"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}｜案件雷達</title>
<style>${CSS}</style></head><body><main${user ? "" : ' class="narrow"'}>
<header><a class="brand" href="/">案件雷達</a>${nav}</header>
${flash ? `<div class="flash ${flash.kind}" role="status">${esc(flash.text)}</div>` : ""}
${body}
</main></body></html>`;
}

// ------------------------------------------------------------ 登入 / 註冊

export function loginPage(flash: Flash | null, email = ""): string {
  return layout(
    "登入",
    `<h1>登入</h1>
<form method="post" action="/login" class="stack">
  <label>Email<input type="email" name="email" required autocomplete="username" value="${esc(email)}"></label>
  <label>密碼<input type="password" name="password" required autocomplete="current-password" maxlength="${PASSWORD_MAX}"></label>
  <button type="submit">登入</button>
</form>
<p class="hint">還沒有帳號？<a href="/register">註冊</a>。忘記密碼請聯絡管理員重設。</p>`,
    { flash },
  );
}

export function registerPage(flash: Flash | null, email = ""): string {
  return layout(
    "註冊",
    `<h1>註冊帳號</h1>
<form method="post" action="/register" class="stack">
  <label>Email<input type="email" name="email" required autocomplete="email" value="${esc(email)}"></label>
  <label>密碼<input type="password" name="password" required autocomplete="new-password" minlength="${PASSWORD_MIN}" maxlength="${PASSWORD_MAX}">
    <span class="hint">至少 ${PASSWORD_MIN} 個字元，建議用一句好記的長句</span></label>
  <label>再輸入一次密碼<input type="password" name="confirm" required autocomplete="new-password" minlength="${PASSWORD_MIN}" maxlength="${PASSWORD_MAX}"></label>
  <button type="submit">送出註冊</button>
</form>
<p class="hint">註冊後需要管理員核准才能使用。您的 Email 會加密保存，密碼只保存無法還原的雜湊值。</p>`,
    { flash },
  );
}

// ------------------------------------------------------------ 案件列表

export function postsPage(
  user: UserRow,
  email: string,
  rows: PostRow[],
  includeFiltered: boolean,
  flash: Flash | null,
): string {
  const trs = rows
    .map((r) => {
      const reasons = r.rule_passed ? "" : parseList(r.rule_reasons).join("、");
      const scoreCell =
        r.score !== null
          ? `<span class="score v-${esc(r.verdict)}">${r.score}</span>`
          : r.rule_passed
            ? `<span class="muted" title="${esc(r.score_error)}">${r.score_error ? "錯誤" : "待評"}</span>`
            : `<span class="muted">—</span>`;
      const risks = parseList(r.score_risks);
      return `<tr class="${r.rule_passed ? "" : "filtered"}">
  <td>${scoreCell}</td>
  <td><a href="${esc(r.url)}" target="_blank" rel="noopener noreferrer">${esc(r.title)}</a>
      ${r.score_summary ? `<div class="sum">${esc(r.score_summary)}</div>` : ""}
      ${risks.length ? `<div class="sum">風險：${esc(risks.join("；"))}</div>` : ""}
      ${reasons ? `<div class="sum muted">略過：${esc(reasons)}</div>` : ""}</td>
  <td>${esc(fmtBudget(r))}</td>
  <td>${esc(fmtDuration(r))}</td>
  <td>${esc(r.location ?? "")}${r.remote === 1 ? " · 遠端" : ""}</td>
  <td class="nowrap">${esc(tpeTime(r.posted_at))}</td>
</tr>`;
    })
    .join("\n");

  const noProfile = !user.profile?.trim()
    ? `<div class="flash info">您還沒填寫接案背景，系統無法幫您打分。請到 <a href="/settings">設定</a> 填寫，下一輪（30 分鐘內）就會開始評分。</div>`
    : "";

  return layout(
    "案件",
    `<h1>CodeJob 案件（依您的分數排序）</h1>
${noProfile}
<p class="hint">${
      includeFiltered ? `<a href="/">只看通過規則的</a>` : `<a href="/?all=1">也顯示被規則擋掉的</a>`
    } · <a href="/api/posts">JSON</a></p>
<div class="wrap"><table>
<thead><tr><th>分數</th><th>標題 / 摘要</th><th>預算</th><th title="「約」表示由模型推估">工期</th><th>地區</th><th>發文 (台北)</th></tr></thead>
<tbody>
${trs || `<tr><td colspan="6" class="muted">還沒有資料</td></tr>`}
</tbody></table></div>`,
    { user, email, flash },
  );
}

// ------------------------------------------------------------ 設定

export function settingsPage(user: UserRow, email: string, flash: Flash | null): string {
  const mustChange = user.must_change_password === 1;
  return layout(
    "設定",
    `<h1>設定</h1>
${
  mustChange
    ? ""
    : `<h2>接案背景</h2>
<form method="post" action="/settings/profile" class="stack">
  <label>您的技能、想接與不接的案子、預算與遠端偏好（模型會依這段替您打分）
    <textarea name="profile" maxlength="${PROFILE_MAX}" placeholder="例：我會 Python 爬蟲、Excel 自動化、LINE Bot，也能做簡單前端與會員登入。偏好遠端、1～2 週的小案，預算 5 千以上。不接 App、遊戲外掛、作業代寫。">${esc(user.profile ?? "")}</textarea>
  </label>
  <span class="hint">修改後，最近 7 天的案件會用新的背景重新評分。</span>
  <div><button type="submit">儲存背景</button></div>
</form>`
}
<h2>${mustChange ? "請設定新密碼" : "變更密碼"}</h2>
<form method="post" action="/settings/password" class="stack">
  <label>${mustChange ? "管理員給您的臨時密碼" : "目前密碼"}<input type="password" name="current" required autocomplete="current-password" maxlength="${PASSWORD_MAX}"></label>
  <label>新密碼<input type="password" name="password" required autocomplete="new-password" minlength="${PASSWORD_MIN}" maxlength="${PASSWORD_MAX}"></label>
  <label>再輸入一次新密碼<input type="password" name="confirm" required autocomplete="new-password" minlength="${PASSWORD_MIN}" maxlength="${PASSWORD_MAX}"></label>
  <div><button type="submit">更新密碼</button></div>
  <span class="hint">更新密碼後，其他裝置上的登入會被登出。</span>
</form>`,
    { user, email, flash },
  );
}

// ------------------------------------------------------------ 會員管理

const STATUS_TEXT: Record<string, string> = { pending: "待核准", active: "使用中", disabled: "已停用" };

function adminActions(u: UserView): string {
  if (u.role === "admin") return `<span class="muted">管理員</span>`;
  const btn = (action: string, label: string, cls = "ghost") =>
    `<form method="post" action="/admin" class="inline"><input type="hidden" name="user_id" value="${u.id}"><input type="hidden" name="action" value="${action}"><button class="${cls}" type="submit">${label}</button></form>`;
  const parts: string[] = [];
  if (u.status !== "active") parts.push(btn("approve", u.status === "pending" ? "核准" : "重新啟用", ""));
  if (u.status === "active") parts.push(btn("disable", "停用"));
  parts.push(btn("reset", "重設密碼"));
  parts.push(
    `<form method="post" action="/admin" class="inline"><input type="hidden" name="user_id" value="${u.id}"><input type="hidden" name="action" value="delete"><label class="inline hint"><input type="checkbox" name="confirm" value="yes" required>確認</label><button class="danger" type="submit">刪除</button></form>`,
  );
  return `<div class="actions">${parts.join("")}</div>`;
}

export function adminPage(
  user: UserRow,
  email: string,
  users: UserView[],
  flash: Flash | null,
  tempPw?: { email: string; password: string },
): string {
  const rows = users
    .map(
      (u) => `<tr>
  <td>${esc(u.email)}</td>
  <td><span class="badge b-${esc(u.status)}">${esc(STATUS_TEXT[u.status] ?? u.status)}</span>${
    u.must_change_password ? ` <span class="hint">待改密碼</span>` : ""
  }</td>
  <td class="nowrap">${esc(tpeTime(u.created_at))}</td>
  <td class="nowrap">${esc(tpeTime(u.last_login_at))}</td>
  <td>${u.profile?.trim() ? "已填" : `<span class="muted">未填</span>`}</td>
  <td>${adminActions(u)}</td>
</tr>`,
    )
    .join("\n");

  const pwBox = tempPw
    ? `<div class="flash ok"><p>已為 <strong>${esc(tempPw.email)}</strong> 產生臨時密碼（只會顯示這一次，請直接告訴本人）：</p>
<p><code class="pw">${esc(tempPw.password)}</code></p>
<p class="hint">對方用這組密碼登入後，系統會要求他立刻設定新密碼。</p></div>`
    : "";

  return layout(
    "會員管理",
    `<h1>會員管理</h1>
${pwBox}
<div class="wrap"><table>
<thead><tr><th>Email</th><th>狀態</th><th>註冊 (台北)</th><th>最後登入</th><th>背景</th><th>操作</th></tr></thead>
<tbody>${rows || `<tr><td colspan="6" class="muted">還沒有會員</td></tr>`}</tbody>
</table></div>
<p class="hint">每位會員各自打分，會共用 Cloudflare Workers AI 每天的免費額度（約 200 篇）。</p>`,
    { user, email, flash },
  );
}

export function errorPage(title: string, message: string): string {
  return layout(title, `<h1>${esc(title)}</h1><p>${esc(message)}</p><p><a href="/">回首頁</a></p>`);
}
