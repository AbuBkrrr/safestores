-- Every Paystack checkout started for a storefront order. A shopper can tap
-- "Pay now" more than once; whichever checkout they actually pay must still
-- be recognised (before, only the latest reference was kept).
CREATE TABLE IF NOT EXISTS marketplace_payment_attempts (
  reference VARCHAR(100) PRIMARY KEY,
  order_id UUID NOT NULL REFERENCES marketplace_orders(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_payment_attempts_order ON marketplace_payment_attempts(order_id);
INSERT INTO marketplace_payment_attempts (reference, order_id)
  SELECT payment_reference, id FROM marketplace_orders WHERE payment_reference IS NOT NULL ON CONFLICT DO NOTHING;
