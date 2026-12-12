-- The provided schema omitted these columns, but the supplied current backend already inserts them.
-- Review on staging. This additive compatibility patch does not infer or backfill historical refunds.
-- Existing columns, if present, are retained; check their types before running.
BEGIN;
SET LOCAL lock_timeout='10s';
ALTER TABLE public.returns
 ADD COLUMN IF NOT EXISTS size text,
 ADD COLUMN IF NOT EXISTS cost numeric,
 ADD COLUMN IF NOT EXISTS item_discount numeric,
 ADD COLUMN IF NOT EXISTS return_amount numeric,
 ADD COLUMN IF NOT EXISTS due_adjusted_amount numeric,
 ADD COLUMN IF NOT EXISTS cash_refund_amount numeric,
 ADD COLUMN IF NOT EXISTS store_credit_amount numeric,
 ADD COLUMN IF NOT EXISTS exchange_balance_amount numeric,
 ADD COLUMN IF NOT EXISTS return_type text,
 ADD COLUMN IF NOT EXISTS reason text,
 ADD COLUMN IF NOT EXISTS item_condition text,
 ADD COLUMN IF NOT EXISTS restocked boolean,
 ADD COLUMN IF NOT EXISTS admin_override boolean,
 ADD COLUMN IF NOT EXISTS override_reason text;
COMMIT;
