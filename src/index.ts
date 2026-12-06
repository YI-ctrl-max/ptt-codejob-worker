import { ConfigError, verifyPassword } from "./crypto";
import { SESSION_COOKIE, clearCookie, parseCookies, sameOrigin, sessionCookie } from "./http";
import { getPost, listPosts, resetRecentScores } from "./db";
import { runPipeline } from "./pipeline";
import type { Env, UserRow } from "./types";
import {
  PROFILE_MAX,
  changePassword,
  createSession,
  decryptEmail,
  deleteSession,
  deleteUser,
  findUserById,
  listUsers,
  login,
  passwordProblem,
  registerUser,
  resetPassword,
  setUserStatus,
  updateProfile,
  userFromSession,
} from "./users";
import {
  type Flash,
  adminPage,
  errorPage,
  loginPage,
  postsPage,
  registerPage,
  settingsPage,
} from "./views";

// ------------------------------------------------------------ HTTP 工具

const SECURITY_HEADERS: Record<string, string> = {
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "same-origin",
  "cache-control": "no-store",
};

function withSecurity(res: Response, req: Request): Response {
  const h = new Headers(res.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!h.has(k)) h.set(k, v);
  if (new URL(req.url).protocol === "https:") h.set("strict-transport-security", "max-age=31536000");
  return new Response(res.body, { status: res.status, headers: h });
}

const html = (body: string, status = 200, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8", ...headers } });

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

function redirect(location: string, cookie?: string): Response {
  const headers = new Headers({ location });
  if (cookie) headers.append("set-cookie", cookie);
  return new Response(null, { status: 303, headers });
}

// ------------------------------------------------------------ 提示訊息 (只用固定代碼，不反射使用者輸入)

const MESSAGES: Record<string, Flash> = {
  registered: { kind: "ok", text: "已收到註冊申請。管理員核准後即可登入。" },
  admin_created: { kind: "ok", text: "管理員帳號已建立，請登入。" },
  logged_out: { kind: "info", text: "已登出。" },
  login_required: { kind: "info", text: "請先登入。" },
  must_change: { kind: "info", text: "您目前使用的是臨時密碼，請先設定新密碼。" },
  profile_saved: { kind: "ok", text: "接案背景已儲存，最近 7 天的案件會在下一輪重新評分。" },
  pw_changed: { kind: "ok", text: "密碼已更新，其他裝置的登入已登出。" },
  approved: { kind: "ok", text: "已核准，對方現在可以登入了。" },
  disabled: { kind: "ok", text: "已停用，對方的登入已被登出。" },
  deleted: { kind: "ok", text: "已刪除該會員與他的所有資料。" },
  bad_target: { kind: "err", text: "找不到這位會員，或不能對管理員執行這個操作。" },
};

const flashOf = (url: URL): Flash | null => MESSAGES[url.searchParams.get("m") ?? ""] ?? null;

const formStr = (f: FormData, k: string, max = 4000) => String(f.get(k) ?? "").slice(0, max);

// ------------------------------------------------------------ 路由

async function handle(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const p = url.pathname;
  const method = req.method;

  if (p === "/health") return json({ ok: true });

  // 手動觸發 (用 Bearer token，不走登入)
  if (p === "/run" && method === "POST") {
    if (!env.RUN_TOKEN || req.headers.get("authorization") !== `Bearer ${env.RUN_TOKEN}`) {
      return json({ error: "unauthorized" }, 401);
    }
    return json(await runPipeline(env));
  }

  // 其他 POST 一律檢查來源
  if (method === "POST" && !sameOrigin(req)) return html(errorPage("請求被拒絕", "來源不符，請重新整理頁面後再試。"), 403);

  const token = parseCookies(req.headers.get("cookie"))[SESSION_COOKIE];

  // ---------- 不需登入
  if (p === "/login" && method === "GET") {
    if (await userFromSession(env.DB, token)) return redirect("/");
    return html(loginPage(flashOf(url)));
  }
  if (p === "/login" && method === "POST") {
    const f = await req.formData();
    const email = formStr(f, "email", 254);
    const r = await login(env, email, formStr(f, "password", 256));
    if (!r.ok) return html(loginPage({ kind: "err", text: r.message }, email), 401);
    const t = await createSession(env.DB, r.user.id);
    return redirect(r.user.must_change_password ? "/settings?m=must_change" : "/", sessionCookie(t));
  }
  if (p === "/register" && method === "GET") return html(registerPage(null));
  if (p === "/register" && method === "POST") {
    const f = await req.formData();
    const email = formStr(f, "email", 254);
    const r = await registerUser(env, email, formStr(f, "password", 256), formStr(f, "confirm", 256));
    if (r.kind === "error") return html(registerPage({ kind: "err", text: r.message }, email), 400);
    return redirect(r.kind === "admin" ? "/login?m=admin_created" : "/login?m=registered");
  }
  if (p === "/logout" && method === "POST") {
    await deleteSession(env.DB, token);
    return redirect("/login?m=logged_out", clearCookie());
  }

  // ---------- 以下都要登入
  const user = await userFromSession(env.DB, token);
  if (!user) {
    if (p.startsWith("/api/")) return json({ error: "請先登入" }, 401);
    return redirect("/login?m=login_required", token ? clearCookie() : undefined);
  }
  const onPasswordPage = p === "/settings" || p === "/settings/password";
  if (user.must_change_password && !onPasswordPage) {
    return p.startsWith("/api/") ? json({ error: "請先設定新密碼" }, 403) : redirect("/settings?m=must_change");
  }
  const email = await decryptEmail(env, user);

  if (p === "/" && method === "GET") {
    const includeFiltered = url.searchParams.get("all") === "1";
    const rows = await listPosts(env.DB, user.id, { includeFiltered, days: 30, limit: 200 });
    return html(postsPage(user, email, rows, includeFiltered, flashOf(url)));
  }

  if (p === "/api/posts" && method === "GET") {
    const q = url.searchParams;
    const num = (k: string) => (q.get(k) === null ? undefined : Number(q.get(k)));
    return json(
      await listPosts(env.DB, user.id, {
        minScore: num("min_score"),
        includeFiltered: q.get("include_filtered") === "1",
        days: num("days"),
        limit: num("limit") ?? 50,
      }),
    );
  }
  const one = p.match(/^\/api\/posts\/(M\.\d+\.A\.[0-9A-Za-z]+)$/);
  if (one && method === "GET") {
    const row = await getPost(env.DB, user.id, one[1]);
    return row ? json(row) : json({ error: "not found" }, 404);
  }

  if (p === "/settings" && method === "GET") return html(settingsPage(user, email, flashOf(url)));

  if (p === "/settings/profile" && method === "POST") {
    const f = await req.formData();
    const profile = String(f.get("profile") ?? "");
    if (profile.length > PROFILE_MAX) {
      return html(settingsPage(user, email, { kind: "err", text: `接案背景最多 ${PROFILE_MAX} 字` }), 400);
    }
    if (profile.trim() !== (user.profile ?? "").trim()) {
      await updateProfile(env.DB, user.id, profile);
      await resetRecentScores(env.DB, user.id);
    }
    return redirect("/settings?m=profile_saved");
  }

  if (p === "/settings/password" && method === "POST") {
    const f = await req.formData();
    const current = formStr(f, "current", 256);
    const pw = formStr(f, "password", 256);
    if (!(await verifyPassword(current, user.password_hash))) {
      return html(settingsPage(user, email, { kind: "err", text: "目前密碼不正確" }), 400);
    }
    const problem = passwordProblem(pw, formStr(f, "confirm", 256));
    if (problem) return html(settingsPage(user, email, { kind: "err", text: problem }), 400);
    if (pw === current) return html(settingsPage(user, email, { kind: "err", text: "新密碼不能和目前密碼相同" }), 400);
    const t = await changePassword(env.DB, user.id, pw);
    return redirect("/?m=pw_changed", sessionCookie(t));
  }

  // ---------- 管理員
  if (p === "/admin") {
    if (user.role !== "admin") return html(errorPage("沒有權限", "只有管理員可以使用這個頁面。"), 403);
    if (method === "GET") return html(adminPage(user, email, await listUsers(env), flashOf(url)));
    if (method === "POST") return adminAction(req, env, user, email);
  }

  return html(errorPage("找不到頁面", "這個網址不存在。"), 404);
}

async function adminAction(req: Request, env: Env, admin: UserRow, adminEmail: string): Promise<Response> {
  const f = await req.formData();
  const target = await findUserById(env.DB, Number(f.get("user_id")));
  if (!target || target.role === "admin" || target.id === admin.id) return redirect("/admin?m=bad_target");

  switch (String(f.get("action"))) {
    case "approve":
      await setUserStatus(env.DB, target.id, "active");
      return redirect("/admin?m=approved");
    case "disable":
      await setUserStatus(env.DB, target.id, "disabled");
      return redirect("/admin?m=disabled");
    case "reset": {
      const password = await resetPassword(env.DB, target.id);
      const users = await listUsers(env);
      // 臨時密碼直接顯示在這次回應，不放進網址
      return html(adminPage(admin, adminEmail, users, null, { email: await decryptEmail(env, target), password }));
    }
    case "delete":
      if (f.get("confirm") !== "yes") return redirect("/admin?m=bad_target");
      await deleteUser(env.DB, target.id);
      return redirect("/admin?m=deleted");
    default:
      return redirect("/admin?m=bad_target");
  }
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    let res: Response;
    try {
      res = await handle(req, env);
    } catch (e) {
      if (e instanceof ConfigError) {
        res = html(errorPage("系統設定未完成", e.message), 500);
      } else {
        console.error(e);
        res = html(errorPage("系統錯誤", "發生未預期的錯誤，請稍後再試。"), 500);
      }
    }
    return withSecurity(res, req);
  },

  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    const stats = await runPipeline(env);
    console.log(JSON.stringify({ event: "codejob_run", ...stats }));
  },
} satisfies ExportedHandler<Env>;
