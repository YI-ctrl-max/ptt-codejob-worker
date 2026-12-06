# 案件雷達 架構說明

## 一句話說明

每 30 分鐘去 PTT 的 CodeJob 板抓新的發案文章，先把不要的篩掉，剩下的請 AI 依照**每位會員自己的背景**打 0–100 分。會員登入網站，就能看到依分數排好的案件。

---

## 先講清楚：題目和程式不一樣的地方

| 題目寫的 | 程式裡實際是 |
|---|---|
| `public/` 資料夾 | 沒有。網頁是 Worker 直接產生的（[src/views.ts](src/views.ts)） |
| `GET /api/jobs` | `GET /`（網頁）或 `GET /api/posts`（資料） |
| `POST /api/refresh`「立即抓取」 | `POST /run`，網頁上**沒有按鈕**，要用指令呼叫 |
| `GET /api/check` | 沒有。可以用 `GET /api/posts/文章代碼` 看單篇的全部資料 |
| 綜合分數公式 | 沒有公式。分數是 AI 直接給的 |

下面都照**程式實際的樣子**說明。

---

## 1. 架構圖

```mermaid
flowchart LR
  B["使用者的瀏覽器"]
  C["排程器<br/>每 30 分鐘"]
  W["Cloudflare Worker<br/>主程式"]
  D[("D1 資料庫")]
  AI["Workers AI<br/>負責打分"]
  P["PTT 網站"]
  K[/"秘密值<br/>DATA_KEY、RUN_TOKEN、ADMIN_EMAIL"/]

  B -- "看網頁、登入" --> W
  C -- "叫醒" --> W
  W -- "抓文章" --> P
  W -- "存取資料" --> D
  W -- "請它打分" --> AI
  K -. "部署時交給 Worker" .-> W
```

### 每個角色做什麼

- **瀏覽器**：使用者在這裡登入、看案件、填自己的接案背景。
- **Worker**：唯一的主程式，所有事都由它做。程式入口是 [src/index.ts](src/index.ts)。
- **排程器**：每 30 分鐘叫醒 Worker 去抓新文章。
- **D1 資料庫**：存文章、會員、登入狀態、每個人的分數。
- **Workers AI**：Cloudflare 提供的 AI 模型，幫文章打分。
- **PTT**：文章來源，是公開網站，直接抓網頁就好。

### 金鑰放在哪裡

- **沒有 API key**：Worker 連資料庫和 AI，是靠 Cloudflare 內建的「綁定」，平台自己認得，不用金鑰。抓 PTT 也不用。
- **但有 3 個秘密值**，用 `npx wrangler secret put` 存在 Cloudflare 上，不寫在程式裡：
  - `DATA_KEY`：把會員 Email 加密的鑰匙。弄丟的話，所有人都無法登入。
  - `RUN_TOKEN`：手動觸發 `/run` 時用的密碼。
  - `ADMIN_EMAIL`：用這個 Email 註冊的人會變成管理員。
- 在自己電腦測試時，秘密值放在 `.dev.vars`。這個檔案不會被上傳。

---

## 2. 流程圖

### (a) 打開網頁看案件：`GET /` 或 `GET /api/posts`

```mermaid
sequenceDiagram
  participant B as 瀏覽器
  participant W as Worker
  participant D as 資料庫

  B->>W: 我要看案件（附上登入證明）
  W->>D: 這個人有登入嗎？
  alt 沒登入
    W-->>B: 請先登入
  else 有登入
    W->>D: 拿出通過篩選的文章，和「這個人」的分數
    D-->>W: 文章清單，分數高的排前面
    W-->>B: 顯示網頁（或回傳資料）
  end
```

每個人看到的分數不一樣，因為資料庫只拿「這個人」的分數。

### (b) 立即抓取：`POST /run`

網頁上沒有按鈕，要在終端機下指令：

```powershell
curl.exe -X POST https://你的網址/run -H "Authorization: Bearer 你的RUN_TOKEN"
```

```mermaid
sequenceDiagram
  participant A as 管理員（終端機）
  participant W as Worker

  A->>W: POST /run，附上 RUN_TOKEN
  alt 密碼不對
    W-->>A: 401 拒絕
  else 密碼對
    W->>W: 執行完整流程，和 (c) 一模一樣
    W-->>A: 回報這次抓了幾篇、打了幾分
  end
```

### (c) 每 30 分鐘的自動排程

這是整個服務最重要的流程，程式在 [src/pipeline.ts](src/pipeline.ts) 的 `runPipeline()`。只有 4 個步驟：

```mermaid
sequenceDiagram
  participant C as 排程器
  participant W as Worker
  participant P as PTT
  participant D as 資料庫
  participant AI as Workers AI

  C->>W: 時間到了
  Note over W,P: 步驟 1：看列表
  W->>P: 抓最新 2 頁文章列表
  Note over W,D: 步驟 2：處理新文章
  W->>D: 哪些文章以前沒看過？
  W->>W: 先看標題，不要的直接略過
  W->>P: 標題過關的，才去抓內文
  W->>W: 整理出預算、工期，再篩一次
  W->>D: 存起來，記錄有沒有通過篩選
  Note over W,AI: 步驟 3：打分
  W->>AI: 通過篩選的文章，依每位會員的背景打分
  AI-->>W: 分數和評語
  W->>D: 存分數
  Note over W,D: 步驟 4：清理
  W->>D: 刪掉過期的登入
```

為了省資源，每次最多抓 15 篇內文、打 8 個分數，剩下的下一輪再做。

### (d) 檢查資料：`GET /api/posts/文章代碼`

程式沒有 `/api/check`，要檢查一篇文章被整理成什麼樣子，用這個：

```mermaid
sequenceDiagram
  participant B as 瀏覽器
  participant W as Worker
  participant D as 資料庫

  B->>W: 我要看某一篇的完整資料
  W->>D: 確認有登入，再找這篇文章
  alt 找不到
    W-->>B: 404 找不到
  else 找到
    W-->>B: 這篇的所有欄位：原文、解析結果、為什麼被擋、分數
  end
```

另外，網頁網址加上 `/?all=1`，可以連被篩掉的文章一起看，每篇會寫被擋的原因。

---

## 3. 實際例子

一篇發案文，預算寫「4W」、工期寫「2W」，標題後來被改成「(已徵到)」。

### 預算「4W」

- 在 [src/extract.ts](src/extract.ts) 的 `parseBudget()` 處理。
- 程式把 `W` 當成「萬」，算出 4 萬。
- 填進的欄位：`budget_raw = "4W"`、`budget_type = "fixed"`（固定價）、`budget_min = 40000`、`budget_max = 40000`。
- 4 萬高於下限 5 千，**通過篩選**。

### 工期「2W」

- 在 [src/extract.ts](src/extract.ts) 的 `parseDuration()` 處理。
- 程式認得「2週」，但**不認得「2W」**，所以解析失敗。
- 填進的欄位：`duration_raw = "2W"`，天數欄位 `duration_min_days`、`duration_max_days` 是空的。
- 之後 AI 打分時會順便估工期（例如 14 天），補進天數欄位，網頁上顯示「約 14 天」。

### 標題改成「(已徵到)」

要分兩種情況：

- **一開始標題就有「(已徵到)」**：在 [src/filter.ts](src/filter.ts) 的 `titleFilter()` 被排除。程式不會去抓內文，網頁上也看不到這篇。
- **標題是之後才改的**：**不會被排除**。程式只處理「沒看過的文章」，看過的不會再檢查，所以這篇會一直留在列表上。這是目前程式的漏洞。

---

## 4. 分數怎麼算

### 沒有公式，是 AI 直接給分

程式把資料交給 AI，AI 回一個 0–100 的分數。程式只做兩件小事：

1. 四捨五入，並確保分數在 0 到 100 之間。
2. 依分數給建議：**80 分以上「建議接」、60–79「可考慮」、60 以下「略過」**。

### AI 看哪些東西

| 交給 AI 的資料 | 欄位 |
|---|---|
| 會員的接案背景 | `profile` |
| 標題、發文時間 | `title`、`posted_at` |
| 預算 | `budget_raw`、`budget_type`、`budget_min`、`budget_max` |
| 工期、是否急件 | `duration_raw`、`duration_min_days`、`duration_max_days`、`urgent` |
| 地區、能否遠端 | `location`、`remote` |
| 技術要求、有效時間 | `tech`、`validity` |
| 文章內文 | `body` |

AI 被要求從 5 個角度判斷：**技能合不合、預算合不合理、工期做不做得到、需求清不清楚、有沒有風險**。但沒有規定每項佔幾分，由 AI 自己綜合判斷。

### 為什麼每個人分數不同

因為會員的**接案背景**不同。同一篇文章，會 Python 的人和會設計的人，AI 給的分數就不一樣。會員改了背景，最近 7 天的文章會重新打分。

### 篩選和分數的關係

篩選只決定「要不要送去打分」，不會加分或扣分。被篩掉的文章沒有分數。
