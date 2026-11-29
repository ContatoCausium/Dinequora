// Read-only check of a Stripe account against what Dinequora Billing needs (nothing is created,
// changed or charged): account able to charge, the eight prices, the billing portal, the webhook.
//
//   node --env-file=<secrets file with STRIPE_SECRET_KEY> scripts/stripe/preflight.mjs \
//        --expect test|live [--webhook-url https://app.dinequora.com/api/public/stripe-webhook]
//
// Prints OK / WARN / FAIL lines, never a key; exit 1 when something fails.
// docs/operations/stripe-live.md
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  API_VERSION,
  PLANS,
  PRICE_KINDS,
  RECURRING,
  WEBHOOK_EVENTS,
  lookupKeys,
  portalProblems,
  stripe,
} from "./setup-catalog.mjs";

/** Name shown to customers (the registered name, a personal name, is never shown). */
const PUBLIC_NAME = /FW AI Solutions|Dinequora/i;
const PERSONAL_NAME = /Filipi|Wanderley|Moraes/i;

/** Pure: the answers read from Stripe -> list of { level, text }. */
export function evaluate({ live, account, prices, portal, webhook, webhookUrl }) {
  const out = [];
  const add = (level, text) => out.push({ level, text });
  const must = (ok, text, otherwise) => add(ok ? "OK" : "FAIL", ok ? text : otherwise);
  const should = (ok, text, otherwise) => add(ok ? "OK" : "WARN", ok ? text : otherwise);

  add("OK", `account ${account.id}, country ${account.country}`);
  if (live) {
    must(account.details_submitted, "account details submitted", "account details NOT submitted");
    must(account.charges_enabled, "charges enabled", "charges NOT enabled");
    must(account.payouts_enabled, "payouts enabled", "payouts NOT enabled");
    const due = account.requirements?.currently_due ?? [];
    should(due.length === 0, "no pending requirement", `${due.length} pending requirement(s)`);
  }
  const name = account.business_profile?.name ?? "";
  const shown = [name, account.settings?.payments?.statement_descriptor ?? ""].join(" ");
  should(
    PUBLIC_NAME.test(name),
    "public business name",
    "public business name is not FW AI Solutions",
  );
  (live ? must : should)(
    !PERSONAL_NAME.test(shown),
    "no personal name shown to customers",
    "a personal name is shown to customers (public name or statement descriptor)",
  );
  should(
    !!account.business_profile?.support_email,
    "support e-mail set",
    "support e-mail not set (support@dinequora.com)",
  );
  if (account.country !== "US")
    add("WARN", `country ${account.country}: confirm with Stripe that cards are charged in USD`);

  for (const plan of PLANS)
    for (const kind of PRICE_KINDS) {
      const key = lookupKeys(plan.id)[kind];
      const p = prices.find((x) => x.lookup_key === key);
      const want = RECURRING[kind] ?? null;
      const ok =
        !!p &&
        p.active !== false &&
        p.livemode === live &&
        p.currency === "usd" &&
        p.unit_amount === plan[kind] &&
        (want
          ? p.recurring?.interval === want.interval &&
            (p.recurring?.interval_count ?? 1) === want.interval_count
          : !p.recurring);
      must(ok, `price ${key}`, `price ${key} ${p ? "does not match the plan" : "is missing"}`);
    }

  if (!portal) add("FAIL", "billing portal configuration is missing");
  else {
    const problems = portalProblems(portal);
    must(problems.length === 0, "billing portal", `billing portal: ${problems.join("; ")}`);
  }

  if (webhookUrl) {
    if (!webhook) add("FAIL", `webhook ${webhookUrl} is missing`);
    else {
      const missing = WEBHOOK_EVENTS.filter(
        (e) => !webhook.enabled_events.includes(e) && !webhook.enabled_events.includes("*"),
      );
      must(webhook.status === "enabled", "webhook enabled", "webhook is disabled");
      must(missing.length === 0, "webhook events", `webhook misses ${missing.join(", ")}`);
      must(
        webhook.api_version === API_VERSION,
        "webhook API version",
        `webhook API version is ${webhook.api_version}, not ${API_VERSION}`,
      );
    }
  }
  return out;
}

async function main(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--expect") opts.expect = argv[++i];
    else if (argv[i] === "--webhook-url") opts.webhookUrl = argv[++i];
    else throw new Error(`unknown argument ${argv[i]}`);
  }
  if (!["test", "live"].includes(opts.expect)) throw new Error("--expect test|live is required");
  const key = process.env.STRIPE_SECRET_KEY ?? "";
  const live = /^(sk|rk)_live_/.test(key);
  if (!live && !/^(sk|rk)_test_/.test(key)) throw new Error("STRIPE_SECRET_KEY is not set");
  if (live !== (opts.expect === "live"))
    throw new Error(`the key is ${live ? "LIVE" : "TEST"}, expected ${opts.expect}`);
  const account = await stripe(key, "GET", "/v1/account");
  const keys = PLANS.flatMap((p) => PRICE_KINDS.map((k) => lookupKeys(p.id)[k]));
  const prices = (
    await stripe(key, "GET", "/v1/prices", { lookup_keys: keys, active: true, limit: 100 })
  ).data;
  const portal = (
    await stripe(key, "GET", "/v1/billing_portal/configurations", { is_default: true, limit: 1 })
  ).data[0];
  const webhook = opts.webhookUrl
    ? (await stripe(key, "GET", "/v1/webhook_endpoints", { limit: 100 })).data.find(
        (w) => w.url === opts.webhookUrl,
      )
    : undefined;
  const lines = evaluate({ live, account, prices, portal, webhook, webhookUrl: opts.webhookUrl });
  for (const l of lines) console.log(`${l.level.padEnd(4)} ${l.text}`);
  const fails = lines.filter((l) => l.level === "FAIL").length;
  console.log(fails === 0 ? `PASS (${opts.expect})` : `FAIL (${opts.expect}): ${fails}`);
  process.exitCode = fails === 0 ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
