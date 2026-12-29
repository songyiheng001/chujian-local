-- 只增加规则和快照，不修改现有售价、次数或历史订单。
ALTER TABLE products ADD COLUMN purchase_policy TEXT NOT NULL DEFAULT 'standard'
  CHECK (purchase_policy IN ('standard', 'first_purchase'));
ALTER TABLE orders ADD COLUMN purchase_policy TEXT NOT NULL DEFAULT 'standard'
  CHECK (purchase_policy IN ('standard', 'first_purchase'));
ALTER TABLE orders ADD COLUMN customer_id TEXT REFERENCES customer_accounts(id);
ALTER TABLE orders ADD COLUMN fulfillment_review_reason TEXT NOT NULL DEFAULT '';
CREATE INDEX orders_customer_status ON orders(customer_id, status);

-- 本地超时不释放占位，必须收到可验签的支付关闭结果。
CREATE TABLE first_purchase_claims (
  customer_id TEXT PRIMARY KEY REFERENCES customer_accounts(id),
  order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),
  created_at TEXT NOT NULL
);
-- 即使旧单关闭后仍迟到成功，优惠权益也只能入账一次。
CREATE TABLE first_purchase_awards (
  customer_id TEXT PRIMARY KEY REFERENCES customer_accounts(id),
  order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),
  created_at TEXT NOT NULL
);

-- 续开只刷新同一个商户订单的付款窗口；保留原价格、权益和优惠占位。
CREATE TABLE first_purchase_payment_renewals (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  customer_id TEXT NOT NULL REFERENCES customer_accounts(id),
  request_id TEXT NOT NULL UNIQUE,
  renewed_at INTEGER NOT NULL CHECK(typeof(renewed_at) = 'integer'),
  previous_expires_at TEXT NOT NULL,
  new_expires_at TEXT NOT NULL
);
CREATE INDEX first_purchase_renewals_customer_time ON first_purchase_payment_renewals(customer_id, renewed_at);

CREATE TRIGGER first_purchase_renewal_request_unique
BEFORE INSERT ON orders WHEN EXISTS (
  SELECT 1 FROM first_purchase_payment_renewals WHERE request_id = NEW.request_id
)
BEGIN
  SELECT RAISE(ABORT, 'first_purchase_renewal_request_conflict');
END;

CREATE TRIGGER first_purchase_renewal_guard
BEFORE INSERT ON first_purchase_payment_renewals
BEGIN
  SELECT CASE WHEN EXISTS (SELECT 1 FROM orders WHERE request_id = NEW.request_id)
    THEN RAISE(ABORT, 'first_purchase_renewal_request_conflict') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM orders o JOIN first_purchase_claims c ON c.order_id = o.id AND c.customer_id = o.customer_id
      JOIN customer_accounts a ON a.id = o.customer_id AND a.wallet_token_hash = o.token_hash
    WHERE o.id = NEW.order_id AND o.customer_id = NEW.customer_id AND o.purchase_policy = 'first_purchase'
      AND o.status = 'pending' AND o.trade_no IS NULL AND o.expires_at = NEW.previous_expires_at
      AND o.expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ', NEW.renewed_at / 1000.0, 'unixepoch')
      AND NEW.new_expires_at = strftime('%Y-%m-%dT%H:%M:%fZ', (NEW.renewed_at + 900000) / 1000.0, 'unixepoch')
      AND NOT EXISTS (SELECT 1 FROM orders p WHERE p.status = 'paid' AND (p.customer_id = o.customer_id OR p.token_hash = o.token_hash))
      AND NOT EXISTS (SELECT 1 FROM first_purchase_awards w WHERE w.customer_id = o.customer_id)
  ) THEN RAISE(ABORT, 'first_purchase_renewal_state_changed') END;
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM first_purchase_payment_renewals WHERE customer_id = NEW.customer_id AND renewed_at > NEW.renewed_at - 900000
  ) OR 3 <= (
    SELECT COUNT(*) FROM first_purchase_payment_renewals WHERE customer_id = NEW.customer_id AND renewed_at > NEW.renewed_at - 3600000
  ) THEN RAISE(ABORT, 'first_purchase_renewal_rate_limited') END;
END;

CREATE TRIGGER first_purchase_renewal_apply
AFTER INSERT ON first_purchase_payment_renewals
BEGIN
  UPDATE orders SET expires_at = NEW.new_expires_at WHERE id = NEW.order_id;
END;

CREATE TRIGGER first_purchase_renewal_immutable_update
BEFORE UPDATE ON first_purchase_payment_renewals
BEGIN
  SELECT RAISE(ABORT, 'first_purchase_renewal_immutable');
END;
CREATE TRIGGER first_purchase_renewal_immutable_delete
BEFORE DELETE ON first_purchase_payment_renewals
BEGIN
  SELECT RAISE(ABORT, 'first_purchase_renewal_immutable');
END;

CREATE TRIGGER orders_purchase_snapshot_immutable
BEFORE UPDATE OF purchase_policy, customer_id ON orders
BEGIN
  SELECT RAISE(ABORT, 'order_snapshot_immutable');
END;

CREATE TRIGGER orders_first_purchase_eligible
BEFORE INSERT ON orders WHEN NEW.purchase_policy = 'first_purchase'
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM customer_accounts WHERE id = NEW.customer_id AND wallet_token_hash = NEW.token_hash
  ) THEN RAISE(ABORT, 'first_purchase_login_required') END;
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM orders WHERE status = 'paid'
      AND (customer_id = NEW.customer_id OR token_hash = NEW.token_hash)
  ) OR EXISTS (
    SELECT 1 FROM first_purchase_awards WHERE customer_id = NEW.customer_id
  ) THEN RAISE(ABORT, 'first_purchase_already_used') END;
  SELECT CASE WHEN EXISTS (
    SELECT 1 FROM first_purchase_claims WHERE customer_id = NEW.customer_id
  ) THEN RAISE(ABORT, 'first_purchase_reserved') END;
END;

CREATE TRIGGER orders_first_purchase_reserve
AFTER INSERT ON orders WHEN NEW.purchase_policy = 'first_purchase'
BEGIN
  INSERT INTO first_purchase_claims(customer_id, order_id, created_at)
    VALUES(NEW.customer_id, NEW.id, NEW.created_at);
END;

CREATE TRIGGER orders_first_purchase_release_closed
AFTER UPDATE OF status ON orders
WHEN NEW.purchase_policy = 'first_purchase' AND NEW.status = 'closed' AND OLD.status != 'paid'
  AND EXISTS (SELECT 1 FROM payment_events WHERE order_id = NEW.id AND trade_status = 'TRADE_CLOSED')
BEGIN
  DELETE FROM first_purchase_claims WHERE order_id = NEW.id;
END;

CREATE TRIGGER first_purchase_claim_release_guard
BEFORE DELETE ON first_purchase_claims
WHEN NOT EXISTS (
  SELECT 1 FROM orders o JOIN payment_events e ON e.order_id = o.id
  WHERE o.id = OLD.order_id AND o.status = 'closed' AND e.trade_status = 'TRADE_CLOSED'
)
BEGIN
  SELECT RAISE(ABORT, 'first_purchase_close_unconfirmed');
END;

CREATE TRIGGER first_purchase_claim_immutable
BEFORE UPDATE ON first_purchase_claims
BEGIN
  SELECT RAISE(ABORT, 'first_purchase_claim_immutable');
END;

CREATE TRIGGER first_purchase_award_eligible
BEFORE INSERT ON first_purchase_awards
WHEN NOT EXISTS (
  SELECT 1 FROM orders o WHERE o.id = NEW.order_id AND o.customer_id = NEW.customer_id
    AND o.purchase_policy = 'first_purchase' AND o.status = 'paid'
) OR EXISTS (
  SELECT 1 FROM orders o JOIN customer_accounts a ON a.id = NEW.customer_id
  WHERE o.id != NEW.order_id AND o.status = 'paid'
    AND (o.customer_id = NEW.customer_id OR o.token_hash = a.wallet_token_hash)
)
BEGIN
  SELECT RAISE(ABORT, 'first_purchase_award_ineligible');
END;

CREATE TRIGGER first_purchase_award_immutable_update
BEFORE UPDATE ON first_purchase_awards
BEGIN
  SELECT RAISE(ABORT, 'first_purchase_award_immutable');
END;
CREATE TRIGGER first_purchase_award_immutable_delete
BEFORE DELETE ON first_purchase_awards
BEGIN
  SELECT RAISE(ABORT, 'first_purchase_award_immutable');
END;

CREATE TRIGGER first_purchase_credit_requires_award
BEFORE INSERT ON credit_ledger
WHEN EXISTS (SELECT 1 FROM orders WHERE id = NEW.order_id AND purchase_policy = 'first_purchase')
  AND NOT EXISTS (SELECT 1 FROM first_purchase_awards WHERE order_id = NEW.order_id)
BEGIN
  SELECT RAISE(ABORT, 'first_purchase_credit_without_award');
END;
