-- 只预置空配置；公开入口在填写真实联系人后显示。
CREATE TABLE IF NOT EXISTS support_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  wechat_id TEXT NOT NULL DEFAULT '',
  qr_image TEXT NOT NULL DEFAULT '',
  service_hours TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
  updated_at TEXT,
  last_change_id TEXT NOT NULL DEFAULT ''
);
INSERT INTO support_settings (id) VALUES (1) ON CONFLICT(id) DO NOTHING;
