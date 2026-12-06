-- PTT CodeJob 文章與規則篩選結果（所有人共用）
CREATE TABLE IF NOT EXISTS posts (
  id                 TEXT PRIMARY KEY,          -- e.g. M.1732345678.A.1B2
  url                TEXT NOT NULL,
  title              TEXT NOT NULL,
  category           TEXT,                      -- 標題 [xxx] 裡的分類，例如 發案 / 徵才 / 接案
  author             TEXT,
  posted_at          TEXT,                      -- ISO 8601 (UTC)

  poster             TEXT,                      -- 發案人 / 單位
  contact            TEXT,
  location           TEXT,
  remote             INTEGER,                   -- 1 可遠端 / 0 需到場 / NULL 不確定
  description        TEXT,
  tech               TEXT,

  budget_raw         TEXT,
  budget_type        TEXT,                      -- fixed / hourly / monthly / negotiable / unknown
  budget_min         INTEGER,
  budget_max         INTEGER,

  duration_raw       TEXT,
  duration_min_days  INTEGER,
  duration_max_days  INTEGER,
  urgent             INTEGER NOT NULL DEFAULT 0,
  duration_source    TEXT,                      -- parsed 程式從內文解析 / model 大語言模型推估 / NULL 沒有工期

  validity           TEXT,                      -- 有效時間 (徵求到何時)
  other              TEXT,
  body               TEXT,                      -- 去掉推文與簽名檔的內文

  rule_passed        INTEGER NOT NULL,          -- 1 通過規則篩選
  rule_reasons       TEXT,                      -- JSON 陣列：沒通過的原因

  fetched_at         TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_posts_posted_at ON posts (posted_at DESC);
CREATE INDEX IF NOT EXISTS idx_posts_passed    ON posts (rule_passed, posted_at DESC);

-- 會員。Email 以 AES-256-GCM 加密存放，另存 HMAC 盲索引供登入查詢；密碼只存 PBKDF2 雜湊
CREATE TABLE IF NOT EXISTS users (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  email_hash            TEXT NOT NULL UNIQUE,   -- HMAC-SHA256(正規化 Email)
  email_enc             TEXT NOT NULL,          -- AES-GCM 密文
  password_hash         TEXT NOT NULL,          -- pbkdf2-sha256$迭代$salt$hash
  role                  TEXT NOT NULL DEFAULT 'user',     -- admin / user
  status                TEXT NOT NULL DEFAULT 'pending',  -- pending / active / disabled
  profile               TEXT,                   -- 接案背景，打分依據
  must_change_password  INTEGER NOT NULL DEFAULT 0,
  failed_logins         INTEGER NOT NULL DEFAULT 0,
  locked_until          TEXT,
  created_at            TEXT NOT NULL,
  approved_at           TEXT,
  last_login_at         TEXT
);

-- 登入狀態。只存 token 的 SHA-256，資料庫外洩也拿不到可用的 token
CREATE TABLE IF NOT EXISTS sessions (
  token_hash   TEXT PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   TEXT NOT NULL,
  expires_at   TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);

-- 每位會員對每篇文章的模型評分
CREATE TABLE IF NOT EXISTS user_scores (
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id      TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  score        INTEGER,                         -- 0-100，NULL 表示還沒成功
  verdict      TEXT,                            -- apply / maybe / skip
  summary      TEXT,
  pros         TEXT,                            -- JSON 陣列
  risks        TEXT,                            -- JSON 陣列
  model        TEXT,
  scored_at    TEXT,
  error        TEXT,
  attempts     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, post_id)
);

CREATE INDEX IF NOT EXISTS idx_user_scores_post ON user_scores (post_id);
