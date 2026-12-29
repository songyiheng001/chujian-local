-- 清理先封存，再逐项移除私有文件。保留订单关联、计次流水和幂等记录。
ALTER TABLE set_trials ADD COLUMN media_removal TEXT CHECK(media_removal IN ('pending','done'));
ALTER TABLE set_jobs ADD COLUMN media_removal TEXT CHECK(media_removal IN ('pending','done'));
ALTER TABLE set_trials ADD COLUMN decline_reason TEXT CHECK(decline_reason IN ('likeness','artificial','price','style','privacy','later'));

CREATE TRIGGER orders_block_removed_trial BEFORE INSERT ON orders
WHEN NEW.set_trial_id IS NOT NULL AND EXISTS (
  SELECT 1 FROM set_trials WHERE id=NEW.set_trial_id AND media_removal IS NOT NULL
)
BEGIN SELECT RAISE(ABORT,'trial_quote_changed'); END;
