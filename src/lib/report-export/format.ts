/** Number and date words shared by the PDF and Excel renderers (in the report's language). */
import { fmtMoneyCents, fmtMoneyAxis } from "@/lib/format";
import type { ReportDocument } from "./model";

export const money = (doc: ReportDocument, cents: number | null) =>
  cents == null || !Number.isFinite(cents) ? "—" : fmtMoneyCents(cents, doc.locale);

export const moneyAxis = (doc: ReportDocument, cents: number) => fmtMoneyAxis(cents, doc.locale);

export const count = (doc: ReportDocument, n: number | null | undefined) =>
  n == null || !Number.isFinite(n) ? "—" : new Intl.NumberFormat(doc.locale).format(n);

export const percent = (doc: ReportDocument, r: number | null | undefined, signed = false) =>
  r == null || !Number.isFinite(r)
    ? "—"
    : new Intl.NumberFormat(doc.locale, {
        style: "percent",
        maximumFractionDigits: 1,
        ...(signed ? { signDisplay: "exceptZero" as const } : {}),
      }).format(r);

/** "2026-11-28" -> 28 nov / Nov 28 (a store-local day: no time-zone shift). */
export const shortDay = (doc: ReportDocument, day: string) =>
  new Intl.DateTimeFormat(doc.locale, { day: "numeric", month: "short", timeZone: "UTC" }).format(
    new Date(`${day}T12:00:00Z`),
  );

export const longDay = (doc: ReportDocument, day: string) =>
  new Intl.DateTimeFormat(doc.locale, {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${day}T12:00:00Z`));

export const range = (doc: ReportDocument) =>
  doc.fromDay && doc.toDay ? `${longDay(doc, doc.fromDay)} – ${longDay(doc, doc.toDay)}` : "—";

export const generatedAt = (doc: ReportDocument) =>
  new Intl.DateTimeFormat(doc.locale, { dateStyle: "long", timeStyle: "short" }).format(
    doc.generatedAt,
  );
