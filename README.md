# PTT CodeJob 案件雷達 (Cloudflare Worker)

每 30 分鐘自動執行：

1. **抓文章**：PTT CodeJob 最新 2 頁列表 → 只處理新文章
2. **整理欄位**：發案人、聯絡方式、地區、遠端、專案說明、開發環境、**預算 (轉成新台幣區間)**、**工期 (轉成天數)**、急件
3. **規則篩選**：分類、標題排除字、內文排除字、預算下限、工期、地區 / 遠端 (`src/config.ts`)
4. **大語言模型打分**：通過規則的才送 **Cloudflare Workers AI**（預設 Qwen3），依**每位會員自己的接案背景**給 0–100 分、apply / maybe / skip、摘要、優點、風險；並**順便推估工期**，補進程式解析不到的工期欄位（網頁上顯示「約 N 天」）

全部存在 **Cloudflare D1**（雲端的 SQLite），Worker 本身提供網頁和 JSON API。電腦關機也會照常執行。

**會員系統**：客戶用 Email 註冊 → 管理員核准 → 登入後在「設定」填自己的接案背景，就會看到依自己背景打分的案件列表。

```
src/
  index.ts     路由 (網頁 / API / 手動觸發) + 排程入口
  views.ts     網頁畫面 (登入、註冊、案件、設定、會員管理)
  users.ts     會員：註冊、登入、登入狀態、核准、重設密碼
  crypto.ts    密碼雜湊、個資加密
  http.ts      cookie 與跨站請求檢查
  pipeline.ts  抓 → 整理 → 篩 → 存 → 每位會員各自打分
  ptt.ts       PTT 列表頁 / 文章頁解析
  extract.ts   欄位切割、預算、工期、遠端解析
  filter.ts    規則篩選
  config.ts    ← 篩選規則，改這裡
  score.ts     Workers AI 打分
  db.ts        D1 存取
schema.sql     資料表
test/          單元測試
```

## 費用

- **Workers、D1**：免費方案就夠用。
- **Workers AI**：免費方案每天 **10,000 Neurons**（台灣時間每天早上 8 點重置）。預設的 Qwen3 一篇約 50 Neurons，一天約可打 200 次。**每位會員各自打分**，所以是「每天新案件數 × 有填背景的會員數」：每天約 10 篇新案的話，大約 4～5 位會員內都在免費額度。超過免費額度時打分會失敗、之後自動重試，**不會自動扣款**（除非你自己升級成付費方案）。

## 部署

需要 Node.js 20 以上、Cloudflare 帳號（免費即可）。

```bash
npm install
```

登入 Cloudflare（會開瀏覽器讓你授權）：

```bash
npx wrangler login
```

建立資料庫：

```bash
npx wrangler d1 create ptt-codejob
```

把輸出的 `database_id` 貼進 `wrangler.jsonc`，然後建表：

```bash
npm run db:init:remote
```

設定三個秘密值（輸入時畫面不會顯示，存在 Cloudflare 的加密設定裡，不會出現在程式碼）：

1. `DATA_KEY`：個資加密的主金鑰。先用這行產生一組隨機金鑰，**複製下來存到密碼管理器備份**，再貼進下一個指令：

   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
   ```

   ```bash
   npx wrangler secret put DATA_KEY
   ```

   > ⚠️ **DATA_KEY 一旦遺失或更換，所有會員都無法登入、Email 也無法解密。** 請務必備份，也不要給別人。

2. `ADMIN_EMAIL`：你自己的 Email。**第一個**用這個 Email 註冊的帳號會直接成為管理員，不需核准：

   ```bash
   npx wrangler secret put ADMIN_EMAIL
   ```

3. `RUN_TOKEN`：手動觸發 `/run` 用的密碼（自己隨便產一串）：

   ```bash
   npx wrangler secret put RUN_TOKEN
   ```

確認 `wrangler.jsonc` 裡的 `PROFILE`（管理員帳號的預設接案背景）跟 `src/config.ts` 的規則，然後部署：

```bash
npm run deploy
```

部署後不用等排程，可以立刻手動跑一次：

```bash
curl -X POST https://ptt-codejob.<你的子網域>.workers.dev/run -H "Authorization: Bearer <RUN_TOKEN>"
```

部署完成後，打開網址 → **註冊** → 用 `ADMIN_EMAIL` 那個 Email 註冊，就是管理員帳號。

## 使用

| 路徑 | 說明 |
|---|---|
| `/register`、`/login` | 註冊、登入 |
| `/` | 案件列表，依**自己的**分數排序；`/?all=1` 連被規則擋掉的一起看（需登入） |
| `/settings` | 填寫接案背景、變更密碼（需登入） |
| `/admin` | 會員管理：核准、停用、重設密碼、刪除（限管理員） |
| `GET /api/posts?min_score=70&days=7&limit=50` | JSON；`include_filtered=1` 包含被擋掉的（需登入） |
| `GET /api/posts/M.1732345678.A.1B2` | 單篇完整資料（需登入） |
| `POST /run` | 立即執行一次（需 `Authorization: Bearer <RUN_TOKEN>`） |

### 會員流程

1. 客戶在 `/register` 用 Email＋密碼註冊 → 狀態「待核准」，還不能登入。
2. 管理員在 `/admin` 按 **核准**。
3. 客戶登入 → 到「設定」填接案背景 → 下一輪（30 分鐘內）開始替他打分。改背景後，最近 7 天的案件會重新評分。
4. **忘記密碼**：客戶聯絡管理員 → 管理員在 `/admin` 按 **重設密碼**，畫面會顯示一組臨時密碼（只顯示一次）→ 告訴客戶 → 客戶用臨時密碼登入後必須立刻設定新密碼。

### 資料保護方式

| 資料 | 保護方式 |
|---|---|
| 密碼 | **PBKDF2-SHA256 雜湊**（10 萬次迭代＋每人隨機 salt）。不可還原，連管理員也看不到 |
| Email | **AES-256-GCM 加密**存放；另存 HMAC-SHA256「盲索引」讓登入能查到帳號，但無法反推 Email |
| 加密金鑰 | `DATA_KEY` 存在 Cloudflare 秘密值，和資料庫分開；只拿到資料庫的人無法解密 |
| 登入狀態 | 256-bit 隨機 token，放在 `HttpOnly`、`Secure`、`SameSite=Lax` 的 cookie；資料庫只存 token 的雜湊；7 天到期 |
| 暴力破解 | 同一帳號連錯 5 次鎖 15 分鐘；「帳號不存在」和「密碼錯誤」回應相同，無法試出誰有註冊 |
| 跨站偽造請求 | 所有表單送出都檢查來源必須是本站 |
| 網頁安全標頭 | CSP（禁止所有腳本）、禁止被嵌入框架、不快取 |
| 改密碼 / 停用 / 重設 | 會把該會員其他裝置的登入全部登出 |

直接查資料庫：

```bash
npx wrangler d1 execute ptt-codejob --remote --command "SELECT score, verdict, title, budget_min, budget_max FROM posts WHERE score >= 70 ORDER BY posted_at DESC LIMIT 20"
```

## 本機開發

```bash
npm run db:init:local
```

在專案根目錄建 `.dev.vars`（不要 commit；`DATA_KEY` 用上面的 node 指令另外產生一組，不要和正式環境共用）：

```
RUN_TOKEN=dev
DATA_KEY=<本機測試用金鑰>
ADMIN_EMAIL=admin@example.test
```

```bash
npm run dev
```

> Workers AI 沒有本機版本，`npm run dev` 時打分仍會連到你的 Cloudflare 帳號（需先 `npx wrangler login`），會用到當天的免費額度。

另開一個終端機觸發排程：

```bash
curl "http://localhost:8787/__scheduled?cron=*/30+*+*+*+*"
```

跑測試 / 型別檢查：

```bash
npm test
```

```bash
npm run typecheck
```

## 資料庫升級

已經在用的資料庫，部署新版前要先套用 `migrations/` 裡還沒跑過的檔案（新建的資料庫用 `schema.sql` 就好，不用跑）：

```bash
npx wrangler d1 execute ptt-codejob --remote --file=migrations/0001_add_duration_source.sql
```

## 調整

- **篩選規則**：`src/config.ts`。例如只要遠端 → `requireRemote: true`；只要特定技術 → `includeKeywords: ["Python", "爬蟲"]`；預算下限 → `minBudget.fixed`。
- **打分標準**：每位會員在「設定」頁填自己的接案背景，寫越具體分數越準（`wrangler.jsonc` 的 `PROFILE` 只用來當管理員帳號的初始背景）。評分面向在 `src/score.ts` 的 `systemPrompt`。
- **模型**：`wrangler.jsonc` 的 `MODEL`，預設 `@cf/qwen/qwen3-30b-a3b-fp8`。想比較可改成 `@cf/meta/llama-3.3-70b-instruct-fp8-fast`（額度消耗約 3 倍）。
- **頻率 / 量**：`triggers.crons`、`MAX_PAGES`、`MAX_NEW_PER_RUN`、`MAX_SCORE_PER_RUN`。免費方案每次執行最多 50 個對外請求，預設值 (2 + 15) 在範圍內。

## 已知限制

- 欄位解析對應板上現行範本（`發案人：` `聯絡方式：` `有效時間：` `專案說明：` `預算：` `接案者要求：`），也相容舊式 `【 預　　算 】：`。範本內建的「必須填寫預算範圍，若無填寫違反板規」提示會自動略過。沒照範本寫的文章欄位會比較空，但整篇內文仍會送給模型評分。
- 現行範本**沒有工期欄**。程式先從說明裡提到「時程 / 期限 / 完成 / 交付 / 上線」的句子解析 (`duration_source = parsed`)；解析不到的，由模型打分時讀全文推估 (`duration_source = model`，網頁顯示「約」)。發案人自己寫的工期不會被模型覆蓋。完全沒有線索時仍是空白。
- 預算解析支援「3~5W」「35-40萬」「30萬起」「30Kup+」「時薪200up」「4W/每月」「每月十萬元」等寫法；解析不了的原文保留在 `budget_raw`。
- 開源模型偶爾會回傳格式不對的內容或簡體字；格式不對會在下次執行重試，最多 3 次。
- 沒有寄信功能：註冊不驗證 Email 是否真的存在，忘記密碼要由管理員重設。
- 註冊頁沒有防機器人驗證；因為要管理員核准才能使用，影響有限，但若遇到大量垃圾註冊需要再加。
- ptt.cc 若封鎖 Cloudflare 的出口 IP，`/run` 會回傳 `PTT HTTP 403` 之類的錯誤（本機測試時 PTT 可以正常抓取，但從 Cloudflare 抓要部署後才能確認）。
