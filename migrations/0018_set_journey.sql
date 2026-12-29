-- 保留订单购买次数与下单时实际缺口，旧订单默认两者相等。
ALTER TABLE orders ADD COLUMN trial_shortfall INTEGER CHECK (trial_shortfall > 0 AND trial_shortfall <= credits);
CREATE TRIGGER orders_shortfall_immutable BEFORE UPDATE OF trial_shortfall ON orders
BEGIN SELECT RAISE(ABORT, 'order_snapshot_immutable'); END;
DROP TRIGGER orders_trial_quote;
CREATE TRIGGER orders_trial_quote BEFORE INSERT ON orders
WHEN NEW.set_trial_id IS NOT NULL AND NOT EXISTS (
 SELECT 1 FROM set_trials t JOIN wallets w ON w.token_hash=t.token_hash
 WHERE t.id=NEW.set_trial_id AND t.customer_id=NEW.customer_id AND t.token_hash=NEW.token_hash
 AND t.state='ready' AND t.converted_job_id IS NULL AND t.quoted_cost-w.credits=COALESCE(NEW.trial_shortfall,NEW.credits)
)
BEGIN SELECT RAISE(ABORT, 'trial_quote_changed'); END;

-- 按钱包记录首次来源与到达时间，不记录照片、网址、搜索内容或设备指纹。
CREATE TABLE set_visits (
 token_hash TEXT PRIMARY KEY REFERENCES wallets(token_hash),
 source TEXT NOT NULL, visited_at TEXT NOT NULL, selected_at TEXT, uploaded_at TEXT,
 viewed_at TEXT, consulted_at TEXT, template_id TEXT
);
CREATE TABLE set_usage (
 job_id TEXT PRIMARY KEY REFERENCES set_jobs(id),
 downloaded_at TEXT, used_at TEXT, use_type TEXT CHECK(use_type IN ('profile','intro','feed','unused'))
);
