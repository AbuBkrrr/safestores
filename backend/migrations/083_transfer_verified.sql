-- Bank-transfer details are checked with the bank (Paystack account lookup): the
-- account name comes from the bank, not from what was typed.
ALTER TABLE stores ADD COLUMN IF NOT EXISTS transfer_bank_code VARCHAR(20);
ALTER TABLE stores ADD COLUMN IF NOT EXISTS transfer_verified_at TIMESTAMPTZ;
