/**
 * The downloadable period report (PDF and Excel) of the Reports page. Pure: it takes the figures
 * the page already shows (buildReport / buildPreviousReport) and the words of the app's current
 * language, and returns one document that both renderers draw. Nothing here is computed again or
 * invented: every number is the page's number.
 */
import type { ReportFigures } from "@/lib/report-metrics";

export type ReportLang = "en" | "pt";

/** The app language decides the report language ("pt-BR" -> pt, anything else -> en). */
export const reportLang = (lng: string): ReportLang =>
  lng.toLowerCase().startsWith("pt") ? "pt" : "en";

export interface ReportKpi {
  label: string;
  /** Money in cents, a count, or a 0..1 ratio, as `kind` says; null = not available ("—"). */
  value: number | null;
  kind: "money" | "count" | "ratio";
  /** The comparison period's value (same kind), when there is one. */
  previous?: number | null | undefined;
  hint?: string;
}

export interface ReportRow {
  label: string;
  orders?: number;
  qty?: number;
  cents: number;
  /** Part of the table total, 0..1. */
  share: number;
}

export interface ReportDocument {
  lang: ReportLang;
  /** BCP 47 tag used to format numbers and dates ("pt-BR" / "en-US"). */
  locale: string;
  orgName: string;
  /** Workspace primary color, "#rrggbb". */
  brandColor: string;
  title: string;
  periodLabel: string;
  /** First and last day of the period, "YYYY-MM-DD" (store-local days). */
  fromDay: string | null;
  toDay: string | null;
  scopeLabel: string;
  generatedAt: Date;
  kpis: ReportKpi[];
  daily: { day: string; cents: number; previousCents?: number }[];
  hasPrevious: boolean;
  byStore: ReportRow[];
  byChannel: ReportRow[];
  products: ReportRow[];
  pnl: { label: string; cents: number; sign: 1 | -1 | 0; strong?: boolean }[];
  resultCents: number;
  notes: string[];
  words: ReportWords;
}

/** Every fixed word of the report, already in the app's language. */
export interface ReportWords {
  summary: string;
  indicator: string;
  value: string;
  period: string;
  scope: string;
  generated: string;
  previousPeriod: string;
  thisPeriod: string;
  change: string;
  daily: string;
  byStore: string;
  byChannel: string;
  products: string;
  pnl: string;
  day: string;
  store: string;
  channel: string;
  product: string;
  orders: string;
  qty: string;
  sales: string;
  share: string;
  total: string;
  empty: string;
  page: string;
  footer: string;
  topProducts: string;
  sheetSummary: string;
  sheetDaily: string;
  sheetStores: string;
  sheetChannels: string;
  sheetProducts: string;
}

interface Pnl {
  revenueCents: number;
  cogsCents: number;
  grossProfitCents: number;
  expensesCents: number;
  resultCents: number;
}

const ratio = (part: number, total: number) => (total > 0 ? part / total : 0);

function rows<T extends { cents: number }>(list: readonly T[], label: (r: T) => string) {
  const total = list.reduce((s, r) => s + r.cents, 0);
  return list.map((r) => ({ row: r, label: label(r), share: ratio(r.cents, total) }));
}

export function buildReportDocument(input: {
  lng: string;
  orgName: string;
  brandColor: string;
  report: ReportFigures & Pnl & { cogsRate: number | null; grossMargin: number | null };
  previous: {
    revenueCents: number;
    cogsCents: number;
    orderCount: number;
    daily: { day: string; cents: number }[];
  } | null;
  /** Display name of a store slug. */
  storeName: (slug: string) => string;
  /** Display name of an order channel. */
  channelName: (channel: string) => string;
  scopeLabel: string;
  periodLabel: string;
  /** Translated words: the `reports:download.*` keys plus the page's own KPI / P&L labels. */
  t: (key: string, options?: Record<string, unknown>) => string;
  notes: string[];
  now?: Date;
}): ReportDocument {
  const { report: r, previous: prev, t } = input;
  const lang = reportLang(input.lng);
  const prevDaily = prev?.daily ?? [];
  const hasPrevious = !!prev && prevDaily.some((d) => d.cents > 0);
  const prevAvg =
    prev && prev.orderCount > 0 ? Math.round(prev.revenueCents / prev.orderCount) : null;
  const finite = (v: number) => (Number.isFinite(v) ? v : null);

  return {
    lang,
    locale: lang === "pt" ? "pt-BR" : "en-US",
    orgName: input.orgName,
    brandColor: /^#[0-9a-f]{6}$/i.test(input.brandColor) ? input.brandColor : "#b5452a",
    title: t("download.title"),
    periodLabel: input.periodLabel,
    fromDay: r.daily[0]?.day ?? null,
    toDay: r.daily[r.daily.length - 1]?.day ?? null,
    scopeLabel: input.scopeLabel,
    generatedAt: input.now ?? new Date(),
    kpis: [
      {
        label: t("kpi.netSales"),
        value: r.revenueCents,
        kind: "money",
        previous: prev ? prev.revenueCents : undefined,
      },
      {
        label: t("kpi.orders"),
        value: r.orderCount,
        kind: "count",
        previous: prev ? prev.orderCount : undefined,
      },
      {
        label: t("kpi.avgTicket"),
        value: finite(r.avgTicketCents),
        kind: "money",
        previous: prev ? prevAvg : undefined,
      },
      { label: t("kpi.cogsRate"), value: r.cogsRate, kind: "ratio" },
      { label: t("kpi.grossMargin"), value: r.grossMargin, kind: "ratio" },
      { label: t("pnl.result"), value: r.resultCents, kind: "money" },
    ],
    daily: r.daily.map((d, i) => ({
      day: d.day,
      cents: d.cents,
      ...(hasPrevious ? { previousCents: prevDaily[i]?.cents ?? 0 } : {}),
    })),
    hasPrevious,
    byStore: rows(r.byStore, (s) => input.storeName(s.locationId)).map((x) => ({
      label: x.label,
      orders: x.row.orders,
      cents: x.row.cents,
      share: x.share,
    })),
    byChannel: rows(r.byChannel, (c) => input.channelName(c.channel)).map((x) => ({
      label: x.label,
      orders: x.row.orders,
      cents: x.row.cents,
      share: x.share,
    })),
    products: rows(r.products, (p) => p.name).map((x) => ({
      label: x.label,
      qty: x.row.qty,
      cents: x.row.cents,
      share: x.share,
    })),
    pnl: [
      { label: t("pnl.revenue"), cents: r.revenueCents, sign: 0 },
      { label: t("pnl.cogs"), cents: r.cogsCents, sign: -1 },
      { label: t("pnl.gross"), cents: r.grossProfitCents, sign: 0, strong: true },
      { label: t("pnl.expenses"), cents: r.expensesCents, sign: -1 },
      { label: t("pnl.result"), cents: r.resultCents, sign: 0, strong: true },
    ],
    resultCents: r.resultCents,
    notes: input.notes,
    words: {
      summary: t("download.summary"),
      indicator: t("download.indicator"),
      value: t("download.value"),
      period: t("download.period"),
      scope: t("download.scope"),
      generated: t("download.generated"),
      previousPeriod: t("download.previousPeriod"),
      thisPeriod: t("download.thisPeriod"),
      change: t("download.change"),
      daily: t("daily.title"),
      byStore: t("byStore.title"),
      byChannel: t("byChannel.title"),
      products: t("products.title"),
      pnl: t("pnl.title"),
      day: t("csv.day"),
      store: t("csv.store"),
      channel: t("csv.channel"),
      product: t("csv.product"),
      orders: t("csv.orders"),
      qty: t("csv.qty"),
      sales: t("csv.sales"),
      share: t("products.share"),
      total: t("download.total"),
      empty: t("daily.empty"),
      page: t("download.page"),
      footer: t("download.footer"),
      topProducts: t("download.topProducts"),
      sheetSummary: t("download.sheets.summary"),
      sheetDaily: t("download.sheets.daily"),
      sheetStores: t("download.sheets.stores"),
      sheetChannels: t("download.sheets.channels"),
      sheetProducts: t("download.sheets.products"),
    },
  };
}

/** Change from the previous period as a ratio (0.12 = +12%); null when there is no base. */
export function changeRatio(current: number | null, previous: number | null | undefined) {
  if (current == null || previous == null || previous <= 0) return null;
  return (current - previous) / previous;
}

/** File name: org slug, report word, period and the day it was made ("marao-report-30d-2026-11-28"). */
export function reportFileName(doc: ReportDocument, period: string, ext: "pdf" | "xlsx") {
  const slug =
    doc.orgName
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .replace(/[^\w]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .toLowerCase() || "dinequora";
  const d = doc.generatedAt;
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return `${slug}-${doc.lang === "pt" ? "relatorio" : "report"}-${period}-${day}.${ext}`;
}

/** Text a white-or-black label needs on a colored fill (WCAG relative luminance). */
export function textOn(hex: string): "#ffffff" | "#1a1a1a" {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const l = c.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  const lum = 0.2126 * l[0]! + 0.7152 * l[1]! + 0.0722 * l[2]!;
  return 1.05 / (lum + 0.05) >= 4.5 ? "#ffffff" : "#1a1a1a";
}
