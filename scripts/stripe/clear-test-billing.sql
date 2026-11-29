-- Stripe live cutover: detach every organization from Stripe TEST objects (docs/operations/stripe-live.md).
-- Run ONCE, BEFORE the live keys are installed (afterwards the Stripe ids are real): a test customer
-- or subscription does not exist in live mode, so those organizations could neither buy nor change.
--   - a paid-for-with-a-test-card subscription (active, grace, past_due, unpaid, incomplete) -> canceled;
--   - the Stripe customer and subscription ids are cleared (a running trial keeps running).
-- Nothing else changes. Billing history and the audit log are kept; one audit line per organization.
--
-- Dry run (default, rolled back):
--   psql "<database url>" -X -v ON_ERROR_STOP=1 -f scripts/stripe/clear-test-billing.sql
-- Apply:
--   psql "<database url>" -X -v ON_ERROR_STOP=1 -v confirm=clear-test-billing -f scripts/stripe/clear-test-billing.sql
\if :{?confirm}
\else
  \set confirm 'dry-run'
\endif
BEGIN;
LOCK TABLE public.subscriptions IN SHARE ROW EXCLUSIVE MODE;
CREATE TEMP TABLE _clear ON COMMIT DROP AS
  SELECT org_id, status AS was, plan_id,
         CASE WHEN stripe_subscription_id IS NOT NULL AND status IN ('active','grace','past_due','unpaid','incomplete')
              THEN 'canceled' ELSE status END AS becomes
  FROM public.subscriptions
  WHERE stripe_customer_id IS NOT NULL OR stripe_subscription_id IS NOT NULL;
\echo 'organizations attached to Stripe test objects (id, plan, status now, status after):'
SELECT c.org_id, c.plan_id, c.was, c.becomes FROM _clear c ORDER BY 1;
UPDATE public.subscriptions s SET
  status = c.becomes,
  stripe_customer_id = NULL,
  stripe_subscription_id = NULL,
  cancel_at_period_end = CASE WHEN c.becomes = 'canceled' THEN false ELSE s.cancel_at_period_end END,
  grace_ends_at = CASE WHEN c.becomes = 'canceled' THEN NULL ELSE s.grace_ends_at END,
  canceled_at = CASE WHEN c.becomes = 'canceled' AND c.was <> 'canceled' THEN now() ELSE s.canceled_at END,
  updated_at = now()
FROM _clear c WHERE c.org_id = s.org_id;
SELECT public.write_audit(org_id, 'billing.test_data_cleared', 'stripe live cutover',
  jsonb_build_object('status_before', was, 'status_after', becomes)) FROM _clear;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public.subscriptions WHERE stripe_customer_id IS NOT NULL OR stripe_subscription_id IS NOT NULL)
  THEN RAISE EXCEPTION 'Stripe ids remain'; END IF;
END $$;
SELECT (:'confirm' = 'clear-test-billing') AS apply \gset
\if :apply
  COMMIT;
  \echo 'APPLIED'
\else
  ROLLBACK;
  \echo 'DRY RUN: rolled back'
\endif
