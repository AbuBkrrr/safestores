-- Super Admin can unlock a store for a number of days; when the time is up
-- the billing job locks it again by itself.
ALTER TABLE stores ADD COLUMN IF NOT EXISTS unlocked_until TIMESTAMPTZ;
