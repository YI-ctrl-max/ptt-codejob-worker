-- 2026-11-25：工期來源欄位（parsed 程式解析 / model 大語言模型推估）
-- 只新增欄位，不影響既有資料。新建的資料庫用 schema.sql 就已包含，不用跑這個。
ALTER TABLE posts ADD COLUMN duration_source TEXT;
UPDATE posts SET duration_source = 'parsed' WHERE duration_min_days IS NOT NULL;
