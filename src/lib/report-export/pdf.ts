/**
 * The period report as a PDF (A4): the restaurant's logo and color, the summary cards, the daily
 * sales chart, sales by store and by channel, the best-selling products and the period result.
 * Drawn with jsPDF vector shapes (no screenshots), loaded only when the owner downloads.
 */
import type { jsPDF as JsPdf } from "jspdf";
import { changeRatio, textOn, type ReportDocument, type ReportRow } from "./model";
import { count, generatedAt, money, moneyAxis, percent, range, shortDay } from "./format";

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const M = 40; // margin
const W = PAGE_W - 2 * M;
const INK = "#1f2328";
const MUTED = "#6b7280";
const LINE = "#e5e7eb";
const SOFT = "#f6f7f9";
const GOOD = "#15803d";
const BAD = "#b91c1c";

/**
 * The standard PDF fonts only carry Latin-1 (accents included). Typographic marks are turned into
 * plain ones and anything else (emoji, other scripts) is left out, so a product name never breaks
 * the page.
 */
const PDF_CHARS: Record<number, string> = {
  0xa0: " ",
  0x2007: " ",
  0x2009: " ",
  0x202f: " ",
  0x2012: "-",
  0x2013: "-",
  0x2014: "-",
  0x2015: "-",
  0x2212: "-",
  0x2022: "-",
  0x2018: "'",
  0x2019: "'",
  0x201a: "'",
  0x201c: '"',
  0x201d: '"',
  0x201e: '"',
  0x2026: "...",
};

export function pdfText(s: string): string {
  let out = "";
  for (const ch of s) {
    const cp = ch.codePointAt(0) ?? 0;
    out += PDF_CHARS[cp] ?? (cp <= 0xff ? ch : " ");
  }
  return out.replace(/ {2,}/g, " ").trim();
}

/** A lighter tint of the brand color for soft fills. */
function tint(hex: string, amount: number) {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return `#${c
    .map((v) =>
      Math.round(v + (255 - v) * amount)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

export async function renderReportPdf(
  doc: ReportDocument,
  logo: { dataUrl: string; width: number; height: number } | null,
): Promise<Uint8Array> {
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF({ unit: "pt", format: "a4", compress: true });
  pdf.setProperties({
    title: `${doc.title} - ${doc.orgName}`,
    subject: `${doc.periodLabel} (${range(doc)})`,
    creator: "Dinequora",
  });
  const brand = doc.brandColor;
  const w = doc.words;
  let y = M;

  const font = (size: number, style: "normal" | "bold" = "normal", color = INK) => {
    pdf.setFont("helvetica", style);
    pdf.setFontSize(size);
    pdf.setTextColor(color);
  };
  const text = (
    s: string,
    x: number,
    yy: number,
    opts: { align?: "left" | "right" | "center"; maxWidth?: number } = {},
  ) => {
    let t = pdfText(s);
    if (opts.maxWidth) t = fit(pdf, t, opts.maxWidth);
    pdf.text(t, x, yy, { align: opts.align ?? "left", baseline: "alphabetic" });
  };
  const ensure = (h: number) => {
    if (y + h <= PAGE_H - M - 24) return;
    pdf.addPage();
    y = M;
  };
  /** A section title, kept on the same page as the first `body` points of its content. */
  const heading = (title: string, body = 40) => {
    ensure(24 + body);
    pdf.setFillColor(brand);
    pdf.rect(M, y, 3, 14, "F");
    font(12.5, "bold");
    text(title, M + 10, y + 11);
    y += 24;
  };

  // ---------------------------------------------------------------- header
  pdf.setFillColor(brand);
  pdf.rect(0, 0, PAGE_W, 6, "F");
  y = M - 4;
  let titleX = M;
  if (logo) {
    const h = 46;
    const lw = Math.min(140, (logo.width / logo.height) * h);
    const lh = (logo.height / logo.width) * lw;
    pdf.addImage(logo.dataUrl, "PNG", M, y + (h - lh) / 2, lw, lh, undefined, "FAST");
    titleX = M + lw + 14;
  }
  font(17, "bold");
  text(doc.orgName, titleX, y + 18, { maxWidth: PAGE_W - M - titleX - 150 });
  font(10.5, "normal", MUTED);
  text(doc.title, titleX, y + 35);
  font(9, "bold", INK);
  text(doc.periodLabel, PAGE_W - M, y + 14, { align: "right" });
  font(8.5, "normal", MUTED);
  text(range(doc), PAGE_W - M, y + 27, { align: "right" });
  text(doc.scopeLabel, PAGE_W - M, y + 39, { align: "right", maxWidth: 220 });
  y += 58;
  pdf.setDrawColor(LINE);
  pdf.setLineWidth(0.75);
  pdf.line(M, y, PAGE_W - M, y);
  y += 18;

  // ---------------------------------------------------------------- summary cards (3 x 2)
  heading(w.summary);
  const gap = 10;
  const cardW = (W - 2 * gap) / 3;
  const cardH = 62;
  doc.kpis.forEach((k, i) => {
    const cx = M + (i % 3) * (cardW + gap);
    const cy = y + Math.floor(i / 3) * (cardH + gap);
    pdf.setFillColor(SOFT);
    pdf.setDrawColor(LINE);
    pdf.roundedRect(cx, cy, cardW, cardH, 6, 6, "FD");
    pdf.setFillColor(brand);
    pdf.rect(cx, cy + 10, 2.5, cardH - 20, "F");
    font(8, "normal", MUTED);
    text(k.label, cx + 12, cy + 17, { maxWidth: cardW - 20 });
    const value =
      k.kind === "money"
        ? money(doc, k.value)
        : k.kind === "count"
          ? count(doc, k.value)
          : percent(doc, k.value);
    font(15, "bold", k.label === doc.pnl[4]?.label && (k.value ?? 0) < 0 ? BAD : INK);
    text(value, cx + 12, cy + 38, { maxWidth: cardW - 20 });
    if (k.previous !== undefined) {
      const ch = changeRatio(k.value, k.previous);
      font(7.5, "normal", ch == null ? MUTED : ch >= 0 ? GOOD : BAD);
      text(
        ch == null ? `${w.previousPeriod}: —` : `${percent(doc, ch, true)} ${w.change}`,
        cx + 12,
        cy + 52,
        { maxWidth: cardW - 20 },
      );
    }
  });
  y += 2 * cardH + gap + 22;

  // ---------------------------------------------------------------- daily chart
  heading(w.daily, 190);
  drawDaily(pdf, doc, M, y, W, 170);
  y += 190;

  // ---------------------------------------------------------------- stores and channels
  const half = (W - 20) / 2;
  const blockH = (rows: ReportRow[]) => 26 + Math.max(1, Math.min(rows.length, 8)) * 32;
  const h = Math.max(blockH(doc.byStore), blockH(doc.byChannel));
  ensure(h + 30);
  const top = y;
  heading(w.byStore);
  drawRanked(pdf, doc, doc.byStore.slice(0, 8), M, y, half, brand, true);
  y = top;
  pdf.setFillColor(brand);
  pdf.rect(M + half + 20, y, 3, 14, "F");
  font(12.5, "bold");
  text(w.byChannel, M + half + 30, y + 11);
  drawRanked(
    pdf,
    doc,
    doc.byChannel.slice(0, 8),
    M + half + 20,
    y + 24,
    half,
    tint(brand, 0.35),
    true,
  );
  y = top + h + 16;

  // ---------------------------------------------------------------- products
  heading(w.products, 60);
  const products = doc.products.slice(0, 20);
  if (products.length === 0) {
    font(9, "normal", MUTED);
    text(w.empty, M, y + 4);
    y += 22;
  } else {
    const cols = [
      { label: w.product, x: M + 8, align: "left" as const },
      { label: w.qty, x: M + W * 0.62, align: "right" as const },
      { label: w.sales, x: M + W * 0.8, align: "right" as const },
      { label: w.share, x: M + W - 8, align: "right" as const },
    ];
    const header = () => {
      pdf.setFillColor(brand);
      pdf.rect(M, y, W, 20, "F");
      font(8.5, "bold", textOn(brand));
      cols.forEach((c) => text(c.label, c.x, y + 13.5, { align: c.align }));
      y += 20;
    };
    header();
    const max = Math.max(...products.map((p) => p.cents), 1);
    products.forEach((p, i) => {
      if (y + 20 > PAGE_H - M - 24) {
        pdf.addPage();
        y = M;
        header();
      }
      if (i % 2 === 1) {
        pdf.setFillColor(SOFT);
        pdf.rect(M, y, W, 20, "F");
      }
      // a thin bar under the name shows the product's weight at a glance
      pdf.setFillColor(tint(brand, 0.75));
      pdf.rect(M + 8, y + 15.5, Math.max(1, (W * 0.45 * p.cents) / max), 2, "F");
      font(8.5, "normal");
      text(`${i + 1}. ${p.label}`, cols[0]!.x, y + 12, { maxWidth: W * 0.5 });
      text(count(doc, p.qty), cols[1]!.x, y + 12, { align: "right" });
      font(8.5, "bold");
      text(money(doc, p.cents), cols[2]!.x, y + 12, { align: "right" });
      font(8.5, "normal", MUTED);
      text(percent(doc, p.share), cols[3]!.x, y + 12, { align: "right" });
      y += 20;
    });
    if (doc.products.length > products.length) {
      font(7.5, "normal", MUTED);
      text(w.topProducts, M, y + 12);
      y += 14;
    }
    y += 16;
  }

  // ---------------------------------------------------------------- result of the period
  heading(w.pnl, doc.pnl.length * 22 + 20);
  pdf.setDrawColor(LINE);
  pdf.setFillColor("#ffffff");
  pdf.roundedRect(M, y, W, doc.pnl.length * 22 + 10, 6, 6, "S");
  y += 5;
  doc.pnl.forEach((row, i) => {
    const last = i === doc.pnl.length - 1;
    if (last) {
      pdf.setFillColor(tint(brand, 0.88));
      pdf.rect(M + 1, y, W - 2, 22, "F");
    }
    font(9.5, row.strong ? "bold" : "normal", row.sign < 0 ? MUTED : INK);
    text(row.label, M + 12, y + 14.5, { maxWidth: W * 0.65 });
    const v = row.sign < 0 ? `- ${money(doc, row.cents)}` : money(doc, row.cents);
    font(
      last ? 11 : 9.5,
      row.strong ? "bold" : "normal",
      last && row.cents < 0 ? BAD : row.sign < 0 ? MUTED : INK,
    );
    text(v, PAGE_W - M - 12, y + 14.5, { align: "right" });
    y += 22;
  });
  y += 18;

  // ---------------------------------------------------------------- notes
  if (doc.notes.length) {
    font(7.5, "normal", MUTED);
    for (const n of doc.notes) {
      const lines = pdf.splitTextToSize(pdfText(`- ${n}`), W) as string[];
      ensure(lines.length * 10 + 4);
      pdf.text(lines, M, y);
      y += lines.length * 10 + 3;
    }
  }

  // ---------------------------------------------------------------- footer on every page
  const pages = pdf.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    pdf.setPage(p);
    pdf.setDrawColor(LINE);
    pdf.line(M, PAGE_H - M + 6, PAGE_W - M, PAGE_H - M + 6);
    font(7.5, "normal", MUTED);
    text(`${w.footer} · ${w.generated} ${generatedAt(doc)}`, M, PAGE_H - M + 20, {
      maxWidth: W - 80,
    });
    text(`${w.page} ${p}/${pages}`, PAGE_W - M, PAGE_H - M + 20, { align: "right" });
  }
  return new Uint8Array(pdf.output("arraybuffer"));
}

/** Cuts a line to the width with "..." (names never run into the next column). */
function fit(pdf: JsPdf, s: string, maxWidth: number) {
  if (pdf.getTextWidth(s) <= maxWidth) return s;
  let t = s;
  while (t.length > 1 && pdf.getTextWidth(`${t}...`) > maxWidth) t = t.slice(0, -1);
  return `${t.trimEnd()}...`;
}

function drawDaily(pdf: JsPdf, doc: ReportDocument, x: number, y: number, w: number, h: number) {
  const days = doc.daily;
  const brand = doc.brandColor;
  if (!days.length || days.every((d) => d.cents === 0 && !d.previousCents)) {
    pdf.setFillColor(SOFT);
    pdf.roundedRect(x, y, w, h, 6, 6, "F");
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(9);
    pdf.setTextColor(MUTED);
    pdf.text(pdfText(doc.words.empty), x + w / 2, y + h / 2, { align: "center" });
    return;
  }
  const axisW = 58;
  const legendH = doc.hasPrevious ? 14 : 0;
  const plotX = x + axisW;
  const plotW = w - axisW;
  const plotY = y + legendH;
  const plotH = h - 18 - legendH;
  const max = niceMax(Math.max(...days.map((d) => Math.max(d.cents, d.previousCents ?? 0)), 1));

  // grid and money axis
  pdf.setFontSize(7);
  pdf.setFont("helvetica", "normal");
  for (let i = 0; i <= 4; i++) {
    const gy = plotY + plotH - (plotH * i) / 4;
    pdf.setDrawColor(LINE);
    pdf.setLineWidth(0.5);
    pdf.line(plotX, gy, plotX + plotW, gy);
    pdf.setTextColor(MUTED);
    pdf.text(pdfText(moneyAxis(doc, (max * i) / 4)), plotX - 6, gy + 2.5, { align: "right" });
  }
  // bars
  const slot = plotW / days.length;
  const bw = Math.max(1.5, Math.min(18, slot * 0.66));
  pdf.setFillColor(brand);
  days.forEach((d, i) => {
    const bh = (plotH * Math.max(0, d.cents)) / max;
    if (bh > 0) pdf.rect(plotX + i * slot + (slot - bw) / 2, plotY + plotH - bh, bw, bh, "F");
  });
  // previous period as a line
  if (doc.hasPrevious) {
    pdf.setDrawColor(MUTED);
    pdf.setLineWidth(1);
    pdf.setLineDashPattern([2, 2], 0);
    days.forEach((d, i) => {
      if (i === 0) return;
      const px = (j: number) => plotX + j * slot + slot / 2;
      const py = (c: number) => plotY + plotH - (plotH * Math.max(0, c)) / max;
      pdf.line(px(i - 1), py(days[i - 1]!.previousCents ?? 0), px(i), py(d.previousCents ?? 0));
    });
    pdf.setLineDashPattern([], 0);
    // legend
    pdf.setFillColor(brand);
    pdf.rect(plotX, y + 2, 8, 8, "F");
    pdf.setTextColor(INK);
    pdf.text(pdfText(doc.words.thisPeriod), plotX + 12, y + 9);
    const lx = plotX + 24 + pdf.getTextWidth(pdfText(doc.words.thisPeriod));
    pdf.setDrawColor(MUTED);
    pdf.setLineDashPattern([2, 2], 0);
    pdf.line(lx, y + 6, lx + 12, y + 6);
    pdf.setLineDashPattern([], 0);
    pdf.text(pdfText(doc.words.previousPeriod), lx + 16, y + 9);
  }
  // day labels, spaced so they never overlap
  pdf.setTextColor(MUTED);
  pdf.setFontSize(6.5);
  const every = Math.max(1, Math.ceil(days.length / Math.floor(plotW / 34)));
  days.forEach((d, i) => {
    if (i % every !== 0) return;
    pdf.text(pdfText(shortDay(doc, d.day)), plotX + i * slot + slot / 2, plotY + plotH + 11, {
      align: "center",
    });
  });
}

function drawRanked(
  pdf: JsPdf,
  doc: ReportDocument,
  rows: ReportRow[],
  x: number,
  y: number,
  w: number,
  color: string,
  withOrders: boolean,
) {
  if (!rows.length) {
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(9);
    pdf.setTextColor(MUTED);
    pdf.text(pdfText(doc.words.empty), x, y + 10);
    return;
  }
  const max = Math.max(...rows.map((r) => r.cents), 1);
  rows.forEach((r, i) => {
    const ry = y + i * 32;
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(8.5);
    pdf.setTextColor(INK);
    pdf.text(fit(pdf, pdfText(r.label), w * 0.6), x, ry + 9);
    pdf.setFont("helvetica", "bold");
    pdf.text(pdfText(money(doc, r.cents)), x + w, ry + 9, { align: "right" });
    pdf.setFillColor(SOFT);
    pdf.roundedRect(x, ry + 13, w, 6, 3, 3, "F");
    pdf.setFillColor(color);
    pdf.roundedRect(x, ry + 13, Math.max(3, (w * Math.max(0, r.cents)) / max), 6, 3, 3, "F");
    if (withOrders && r.orders != null) {
      pdf.setFont("helvetica", "normal");
      pdf.setFontSize(7);
      pdf.setTextColor(MUTED);
      pdf.text(
        pdfText(
          `${count(doc, r.orders)} ${doc.words.orders.toLowerCase()} · ${percent(doc, r.share)}`,
        ),
        x,
        ry + 28,
      );
    }
  });
}

/** A round axis top (1, 2, 2.5, 5 x 10^n) above the largest value. */
export function niceMax(v: number) {
  const exp = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * exp >= v) return m * exp;
  return 10 * exp;
}
