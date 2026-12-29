-- 一笔补次订单对应一次原试看。存量订单和普通购买保持 NULL。
ALTER TABLE orders ADD COLUMN set_trial_id TEXT REFERENCES set_trials(id);
CREATE UNIQUE INDEX orders_one_pending_per_trial ON orders(set_trial_id)
  WHERE set_trial_id IS NOT NULL AND status = 'pending';
CREATE INDEX orders_trial_history ON orders(set_trial_id, created_at) WHERE set_trial_id IS NOT NULL;

CREATE TRIGGER orders_trial_immutable BEFORE UPDATE OF set_trial_id ON orders
BEGIN
  SELECT RAISE(ABORT, 'order_snapshot_immutable');
END;

-- 在下单写入瞬间再校验一次，防止其他标签页已解锁、充值或消费。
CREATE TRIGGER orders_trial_quote BEFORE INSERT ON orders
WHEN NEW.set_trial_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM set_trials t JOIN wallets w ON w.token_hash = t.token_hash
  WHERE t.id = NEW.set_trial_id AND t.customer_id = NEW.customer_id
    AND t.token_hash = NEW.token_hash AND t.state = 'ready'
    AND t.converted_job_id IS NULL AND t.quoted_cost - w.credits = NEW.credits
)
BEGIN
  SELECT RAISE(ABORT, 'trial_quote_changed');
END;
