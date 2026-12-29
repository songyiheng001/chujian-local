CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  price_cents INTEGER CHECK (price_cents IS NULL OR (typeof(price_cents) = 'integer' AND price_cents BETWEEN 1 AND 100000000)),
  credits INTEGER NOT NULL DEFAULT 1 CHECK (typeof(credits) = 'integer' AND credits BETWEEN 1 AND 1000000),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (enabled = 0 OR price_cents IS NOT NULL)
);

-- 不植入价格，也不继承其他业务的商品或订单。
CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL REFERENCES wallets(token_hash),
  product_id TEXT NOT NULL REFERENCES products(id),
  request_id TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  price_cents INTEGER NOT NULL CHECK (typeof(price_cents) = 'integer' AND price_cents BETWEEN 1 AND 100000000),
  credits INTEGER NOT NULL CHECK (typeof(credits) = 'integer' AND credits BETWEEN 1 AND 1000000),
  product_revision INTEGER NOT NULL,
  app_id TEXT NOT NULL,
  seller_id TEXT NOT NULL,
  payment_mode TEXT NOT NULL CHECK (payment_mode IN ('production', 'sandbox')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'closed')),
  fulfillment_status TEXT NOT NULL DEFAULT 'pending' CHECK (fulfillment_status IN ('pending', 'delivered')),
  trade_no TEXT UNIQUE,
  review_required INTEGER NOT NULL DEFAULT 0 CHECK (review_required IN (0, 1)),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  paid_at TEXT,
  delivered_at TEXT
);
CREATE INDEX IF NOT EXISTS orders_owner_created ON orders(token_hash, created_at);
CREATE INDEX IF NOT EXISTS orders_status_created ON orders(status, created_at);

CREATE TABLE IF NOT EXISTS payment_events (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  trade_no TEXT NOT NULL,
  trade_status TEXT NOT NULL CHECK (trade_status IN ('WAIT_BUYER_PAY', 'TRADE_SUCCESS', 'TRADE_FINISHED', 'TRADE_CLOSED')),
  amount_cents INTEGER NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('notify', 'query')),
  created_at TEXT NOT NULL,
  UNIQUE(order_id, trade_no, trade_status)
);

-- 每笔订单只有一条购买入账；这不是支付宝退钱记录。
CREATE TABLE IF NOT EXISTS credit_ledger (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE REFERENCES orders(id),
  token_hash TEXT NOT NULL REFERENCES wallets(token_hash),
  delta INTEGER NOT NULL CHECK (typeof(delta) = 'integer' AND delta > 0),
  reason TEXT NOT NULL CHECK (reason = 'purchase'),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS credit_ledger_wallet_created ON credit_ledger(token_hash, created_at);

CREATE TABLE IF NOT EXISTS commerce_audit (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target_id TEXT NOT NULL,
  detail TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- 并发回调读到旧值时，也不能覆盖已经绑定的支付宝交易号。
CREATE TRIGGER IF NOT EXISTS orders_trade_immutable
BEFORE UPDATE OF trade_no ON orders
WHEN OLD.trade_no IS NOT NULL AND NEW.trade_no IS NOT OLD.trade_no
BEGIN
  SELECT RAISE(ABORT, 'payment_trade_conflict');
END;

CREATE TRIGGER IF NOT EXISTS orders_snapshot_immutable
BEFORE UPDATE OF token_hash, product_id, request_id, title, price_cents, credits, product_revision, app_id, seller_id, payment_mode ON orders
BEGIN
  SELECT RAISE(ABORT, 'order_snapshot_immutable');
END;

CREATE TRIGGER IF NOT EXISTS payment_event_matches_order
BEFORE INSERT ON payment_events
WHEN NOT EXISTS (
  SELECT 1 FROM orders WHERE id = NEW.order_id AND price_cents = NEW.amount_cents
    AND (trade_no IS NULL OR trade_no = NEW.trade_no)
)
BEGIN
  SELECT RAISE(ABORT, 'payment_event_conflict');
END;

CREATE TRIGGER IF NOT EXISTS credit_ledger_matches_order
BEFORE INSERT ON credit_ledger
WHEN NOT EXISTS (
  SELECT 1 FROM orders WHERE id = NEW.order_id AND token_hash = NEW.token_hash
    AND credits = NEW.delta AND status = 'paid'
)
BEGIN
  SELECT RAISE(ABORT, 'credit_ledger_order_mismatch');
END;
