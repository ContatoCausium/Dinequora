-- 0050: Stripe events that must not change a subscription.
--
-- Three defects of billing_apply_stripe_event (0004, kept by 0048/0049), found while preparing live
-- billing:
-- 1. One failed renewal sends two events (invoice.payment_failed and customer.subscription.updated).
--    The first moved the organization to 'grace' (7 days); the second moved it from 'grace' to
--    'past_due', which org_is_operational accepts with no end date: the grace period never ended.
--    Now a past_due event leaves 'grace', 'past_due' and 'unpaid' as they are.
-- 2. An event of ANOTHER subscription (a late or repeated event of an old one) overwrote the current
--    subscription: a late customer.subscription.deleted canceled a paying organization. Now, while
--    the stored subscription is not canceled, an event of a different subscription only records its
--    payment (billing_events) and its audit line, and returns false (no e-mail to the owners).
-- 3. Stripe does not order its events: a late customer.subscription.updated (active) after the
--    deletion revived the subscription. A canceled Stripe subscription never comes back, so an event
--    of the SAME, already canceled, subscription no longer changes its status.
-- The row is locked first, so two events of one organization are applied one after the other.
-- Same signature, grants and behaviour otherwise as in 0049.

CREATE OR REPLACE FUNCTION public.billing_apply_stripe_event(_event_id text, _type text, _org_id uuid, _customer text,
  _subscription text, _status text, _plan text, _period_start timestamptz, _period_end timestamptz,
  _cancel_at_period_end boolean, _amount_cents integer, _currency text, _billing_period text DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
declare
  _mapped text;
  _cur_sub text;
  _cur_status text;
  _other boolean;
  _ended boolean;
begin
  insert into public.stripe_webhook_events (id, type, org_id) values (_event_id, _type, _org_id) on conflict (id) do nothing;
  if not found then return false; end if; -- duplicate delivery: no-op
  select stripe_subscription_id, status into _cur_sub, _cur_status
    from public.subscriptions where org_id = _org_id for update;
  if not found then raise exception 'unknown_org'; end if;
  _mapped := case _status when 'trialing' then 'trialing' when 'active' then 'active' when 'past_due' then 'past_due'
    when 'incomplete' then 'incomplete' when 'unpaid' then 'unpaid' when 'canceled' then 'canceled'
    when 'incomplete_expired' then 'canceled' else null end;
  _other := _subscription is not null and _cur_sub is not null and _subscription <> _cur_sub and _cur_status <> 'canceled';
  _ended := _subscription is not null and _subscription = _cur_sub and _cur_status = 'canceled';
  if not _other then
    if _ended then _mapped := null; end if;
    update public.subscriptions set
      stripe_customer_id = coalesce(_customer, stripe_customer_id),
      stripe_subscription_id = coalesce(_subscription, stripe_subscription_id),
      plan_id = coalesce((select id from public.billing_plans where id = _plan), plan_id),
      billing_period = case when _billing_period in ('monthly', 'semiannual', 'annual') then _billing_period else billing_period end,
      status = case when _mapped = 'past_due' then
                      case when status in ('past_due', 'grace', 'unpaid') then status else 'grace' end
                    else coalesce(_mapped, status) end,
      grace_ends_at = case when _mapped = 'past_due' and status not in ('past_due', 'grace', 'unpaid') then now() + interval '7 days'
                           when _mapped = 'active' then null else grace_ends_at end,
      current_period_start = coalesce(_period_start, current_period_start),
      current_period_end = coalesce(_period_end, current_period_end),
      cancel_at_period_end = coalesce(_cancel_at_period_end, cancel_at_period_end),
      canceled_at = case when _mapped = 'canceled' then now()
                         when _mapped in ('active', 'trialing') then null else canceled_at end,
      updated_at = now()
    where org_id = _org_id;
  end if;
  if _amount_cents is not null then
    insert into public.billing_events (org_id, kind, amount_cents, currency, status, description, stripe_ref)
    values (_org_id, _type, _amount_cents, coalesce(_currency, 'usd'), _status, _type, _event_id);
  end if;
  update public.stripe_webhook_events set processed_at = now() where id = _event_id;
  perform public.write_audit(_org_id, 'billing.stripe_event', _type,
    jsonb_build_object('event', _event_id, 'status', _status, 'billing_period', _billing_period)
      || case when _other then jsonb_build_object('ignored', 'other_subscription') else '{}'::jsonb end);
  return not _other;
end $$;
REVOKE ALL ON FUNCTION public.billing_apply_stripe_event(text,text,uuid,text,text,text,text,timestamptz,timestamptz,boolean,integer,text,text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.billing_apply_stripe_event(text,text,uuid,text,text,text,text,timestamptz,timestamptz,boolean,integer,text,text) TO service_role;
