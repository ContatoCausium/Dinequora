// Creates (or checks) the Stripe catalog for Dinequora Billing, idempotently:
//   - one product per self-serve plan with three recurring prices (monthly, every 6 months, yearly;
//     the longer periods paid upfront with the website's discount) and one product for the one-time
//     implementation price, found by lookup key (dinequora_<plan>_monthly | _semiannual | _annual |
//     _implementation), amounts = billing_plans (migrations 0047 and 0048, the website's prices);
//   - the default billing portal configuration (card, invoices, cancel at period end), if none;
//   - optionally the webhook endpoint (--webhook-url), whose signing secret is APPENDED to the file
//     given by --secret-out and never printed.
//
//   node --env-file=<secrets file with STRIPE_SECRET_KEY> scripts/stripe/setup-catalog.mjs \
//        [--webhook-url https://app.dinequora.com/api/public/stripe-webhook --secret-out <file>]
//        [--live]
//
// A test key needs nothing else. A LIVE key (sk_live_/rk_live_) is refused unless --live is given
// AND DQ_STRIPE_CONFIRM is exactly "live:<account id>" of the account the key belongs to: live mode
// is a separate, explicitly approved step (docs/operations/stripe-live.md). Nothing is charged here.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const API_VERSION = "2025-03-31.basil";
/** Self-serve plans (Enterprise is a contract: no online checkout). Amounts in US cents. */
export const PLANS = [
  {
    id: "starter",
    name: "Dinequora Starter",
    monthly: 6900,
    semiannual: 38100,
    annual: 70400,
    implementation: 14900,
  },
  {
    id: "growth",
    name: "Dinequora Growth",
    monthly: 11900,
    semiannual: 65700,
    annual: 121400,
    implementation: 39999,
  },
];
/** Recurring price kinds and their Stripe interval. */
export const RECURRING = {
  monthly: { interval: "month", interval_count: 1 },
  semiannual: { interval: "month", interval_count: 6 },
  annual: { interval: "year", interval_count: 1 },
};
export const PRICE_KINDS = ["monthly", "semiannual", "annual", "implementation"];
export const WEBHOOK_EVENTS = [
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.paid",
  "invoice.payment_failed",
];
export const lookupKeys = (planId) => ({
  monthly: `dinequora_${planId}_monthly`,
  semiannual: `dinequora_${planId}_semiannual`,
  annual: `dinequora_${planId}_annual`,
  implementation: `dinequora_${planId}_implementation`,
});

function encode(params, prefix = "", out = []) {
  for (const [k, v] of Object.entries(params)) {
    const key = prefix ? `${prefix}[${k}]` : k;
    if (v === undefined || v === null) continue;
    if (Array.isArray(v))
      v.forEach((x, i) =>
        typeof x === "object"
          ? encode(x, `${key}[${i}]`, out)
          : out.push(`${encodeURIComponent(`${key}[${i}]`)}=${encodeURIComponent(x)}`),
      );
    else if (typeof v === "object") encode(v, key, out);
    else out.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`);
  }
  return out;
}

export async function stripe(key, method, p, params = {}) {
  const body = encode(params).join("&");
  const res = await fetch(
    `https://api.stripe.com${p}${method === "GET" && body ? `?${body}` : ""}`,
    {
      method,
      headers: {
        Authorization: `Bearer ${key}`,
        "Stripe-Version": API_VERSION,
        ...(method === "POST" ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
      },
      body: method === "POST" ? body : undefined,
    },
  );
  const json = await res.json();
  if (!res.ok) throw new Error(`stripe ${method} ${p}: ${json.error?.message ?? res.status}`);
  return json;
}

/** The subscription prices share the plan's product; the implementation has its own, so the
 * invoice shows "Dinequora Starter" and "Dinequora Starter implementation". */
export const productName = (plan, kind) =>
  kind === "implementation" ? `${plan.name} implementation` : plan.name;

async function ensurePrice(key, plan, kind, productHint = null) {
  const lookup = lookupKeys(plan.id)[kind];
  const amount = plan[kind];
  const name = productName(plan, kind);
  const found = (
    await stripe(key, "GET", "/v1/prices", {
      lookup_keys: [lookup],
      active: true,
      limit: 1,
      expand: ["data.product"],
    })
  ).data[0];
  let product = found?.product?.id ?? productHint;
  // Keep the product's name in step with this script (older runs named both products alike).
  if (found && product && found.product.name !== name)
    await stripe(key, "POST", `/v1/products/${product}`, {
      name,
      metadata: { plan_id: plan.id, kind },
    });
  const recurring = RECURRING[kind] ?? null;
  const sameInterval =
    !recurring ||
    (found?.recurring?.interval === recurring.interval &&
      (found?.recurring?.interval_count ?? 1) === recurring.interval_count);
  if (found && found.unit_amount === amount && found.currency === "usd" && sameInterval)
    return {
      lookup,
      id: found.id,
      product,
      state: found.product.name !== name ? "renamed" : "exists",
    };
  if (!product)
    product = (
      await stripe(key, "POST", "/v1/products", { name, metadata: { plan_id: plan.id, kind } })
    ).id;
  const price = await stripe(key, "POST", "/v1/prices", {
    product,
    currency: "usd",
    unit_amount: amount,
    lookup_key: lookup,
    transfer_lookup_key: true,
    nickname: name,
    metadata: { plan_id: plan.id, kind },
    ...(recurring ? { recurring } : {}),
  });
  return { lookup, id: price.id, product, state: found ? "replaced" : "created" };
}

/** Portal features the app relies on: plan changes happen in the app (its rules), not in the portal. */
export const PORTAL_FEATURES = {
  invoice_history: { enabled: true },
  payment_method_update: { enabled: true },
  customer_update: { enabled: true, allowed_updates: ["email", "address"] },
  subscription_cancel: { enabled: true, mode: "at_period_end" },
};
export function portalProblems(config) {
  const f = config?.features ?? {};
  const out = [];
  if (!f.invoice_history?.enabled) out.push("invoice history is off");
  if (!f.payment_method_update?.enabled) out.push("card update is off");
  if (!f.subscription_cancel?.enabled) out.push("cancellation is off");
  else if (f.subscription_cancel.mode !== "at_period_end")
    out.push("cancellation is not at the end of the period");
  if (f.subscription_update?.enabled) out.push("plan changes are on (they belong to the app)");
  return out;
}

/** Why a key cannot be used, or null. `accountId` is read from Stripe with that key. */
export function liveRefusal(key, { live, confirm, accountId }) {
  if (/^(sk|rk)_test_/.test(key))
    return live ? "refusing: --live was given but STRIPE_SECRET_KEY is a TEST key" : null;
  if (!/^(sk|rk)_live_/.test(key)) return "refusing: STRIPE_SECRET_KEY is not a Stripe secret key";
  if (!live) return "refusing: a LIVE key needs --live";
  if (!accountId || confirm !== `live:${accountId}`)
    return `refusing: set DQ_STRIPE_CONFIRM=live:${accountId ?? "<account id>"}`;
  return null;
}

async function ensurePortal(key) {
  const existing = await stripe(key, "GET", "/v1/billing_portal/configurations", {
    is_default: true,
    limit: 1,
  });
  if (existing.data[0]) {
    const problems = portalProblems(existing.data[0]);
    if (problems.length === 0) return { id: existing.data[0].id, state: "exists" };
    await stripe(key, "POST", `/v1/billing_portal/configurations/${existing.data[0].id}`, {
      features: { ...PORTAL_FEATURES, subscription_update: { enabled: false } },
    });
    return { id: existing.data[0].id, state: `updated (${problems.join("; ")})` };
  }
  const created = await stripe(key, "POST", "/v1/billing_portal/configurations", {
    business_profile: { headline: "Dinequora subscription" },
    features: PORTAL_FEATURES,
  });
  return { id: created.id, state: "created" };
}

async function ensureWebhook(key, url, secretOut) {
  const list = await stripe(key, "GET", "/v1/webhook_endpoints", { limit: 100 });
  const found = list.data.find((w) => w.url === url);
  if (found) return { id: found.id, state: "exists (signing secret unchanged)" };
  if (!secretOut) throw new Error("--secret-out is required to create the webhook endpoint");
  // Checked before creating: Stripe shows the signing secret only once.
  fs.accessSync(secretOut, fs.constants.W_OK);
  const created = await stripe(key, "POST", "/v1/webhook_endpoints", {
    url,
    enabled_events: WEBHOOK_EVENTS,
    api_version: API_VERSION,
    description: "Dinequora billing",
  });
  fs.appendFileSync(secretOut, `\nSTRIPE_WEBHOOK_SECRET=${created.secret}\n`);
  return { id: created.id, state: `created (signing secret appended to ${secretOut})` };
}

function args(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--webhook-url") out.webhookUrl = argv[++i];
    else if (argv[i] === "--secret-out") out.secretOut = argv[++i];
    else if (argv[i] === "--live") out.live = true;
    else throw new Error(`unknown argument ${argv[i]}`);
  }
  if (out.webhookUrl && !/^https:\/\/[^/]+\/api\/public\/stripe-webhook$/.test(out.webhookUrl))
    throw new Error("--webhook-url must be https://<host>/api/public/stripe-webhook");
  return out;
}

async function main(argv) {
  const opts = args(argv);
  const key = process.env.STRIPE_SECRET_KEY ?? "";
  const isLive = /^(sk|rk)_live_/.test(key);
  const refusal = liveRefusal(key, {
    live: opts.live === true,
    confirm: process.env.DQ_STRIPE_CONFIRM,
    accountId: isLive && opts.live ? (await stripe(key, "GET", "/v1/account")).id : null,
  });
  if (refusal) throw new Error(refusal);
  console.log(`mode: ${isLive ? "LIVE" : "test"}`);
  for (const plan of PLANS) {
    // The 6-month and yearly prices go on the monthly price's product (one product per plan).
    let planProduct = null;
    for (const kind of PRICE_KINDS) {
      const r = await ensurePrice(key, plan, kind, kind === "implementation" ? null : planProduct);
      if (kind === "monthly") planProduct = r.product;
      console.log(`price ${r.lookup}: ${r.state} (${r.id})`);
    }
  }
  const portal = await ensurePortal(key);
  console.log(`billing portal configuration: ${portal.state} (${portal.id})`);
  if (opts.webhookUrl) {
    const w = await ensureWebhook(key, opts.webhookUrl, opts.secretOut);
    console.log(`webhook ${opts.webhookUrl}: ${w.state} (${w.id})`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
