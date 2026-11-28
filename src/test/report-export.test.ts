import { describe, expect, it } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import en from "@/locales/en-US/reports.json";
import pt from "@/locales/pt-BR/reports.json";
import { toCsv } from "@/lib/csv";
import {
  buildReportDocument,
  changeRatio,
  reportFileName,
  reportLang,
  textOn,
  type ReportDocument,
} from "@/lib/report-export/model";
import { pdfText, renderReportPdf, niceMax } from "@/lib/report-export/pdf";
import {
  colName,
  excelDay,
  renderReportXlsx,
  sheetName,
  xmlEscape,
} from "@/lib/report-export/xlsx";

/** i18next-like lookup over the real locale files ("download.title", "{{count}}" filled in). */
const tFor = (dict: Record<string, unknown>) => (key: string, opts?: Record<string, unknown>) => {
  const v = key.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], dict);
  if (typeof v !== "string") throw new Error(`missing ${key}`);
  return v.replace(/{{(\w+)}}/g, (_, k: string) => String(opts?.[k] ?? ""));
};

const figures = {
  revenueCents: 1_234_56,
  cogsCents: 40_000,
  orderCount: 12,
  avgTicketCents: 10_288,
  daily: [
    { day: "2026-11-26", cents: 50_000 },
    { day: "2026-11-27", cents: 0 },
    { day: "2026-11-28", cents: 73_456 },
  ],
  daysWithSales: 2,
  byStore: [
    { locationId: "centro", cents: 90_000, orders: 8 },
    { locationId: "praia", cents: 33_456, orders: 4 },
  ],
  byChannel: [
    { channel: "dine_in", cents: 100_000, orders: 9 },
    { channel: "takeout", cents: 23_456, orders: 3 },
  ],
  products: [
    { name: "Moqueca “da casa” 🍲", qty: 5, cents: 60_000 },
    { name: "Café & <bolo>", qty: 10, cents: 20_000 },
  ],
  complete: true,
  expensesCents: 30_000,
  grossProfitCents: 83_456,
  resultCents: 53_456,
  grossMargin: 83_456 / 123_456,
  cogsRate: 40_000 / 123_456,
};

function makeDoc(lng: "pt-BR" | "en-US", withPrevious = true): ReportDocument {
  const t = tFor(lng === "pt-BR" ? pt : en);
  return buildReportDocument({
    lng,
    orgName: "Marão Bistrô",
    brandColor: "#b5452a",
    report: figures,
    previous: withPrevious
      ? {
          revenueCents: 100_000,
          cogsCents: 30_000,
          orderCount: 10,
          daily: [
            { day: "2026-11-23", cents: 30_000 },
            { day: "2026-11-24", cents: 30_000 },
            { day: "2026-11-25", cents: 40_000 },
          ],
        }
      : null,
    storeName: (s) => (s === "centro" ? "Centro" : "Praia"),
    channelName: (c) => (c === "dine_in" ? "Salão" : "Retirada"),
    scopeLabel: t("download.allStores", { count: 2 }),
    periodLabel: `${t("download.period")}: ${t("periods.7d")}`,
    t,
    notes: [t("pnl.cogsNote")],
    now: new Date("2026-11-28T15:30:00Z"),
  });
}

describe("report document", () => {
  it("follows the app language", () => {
    expect(reportLang("pt-BR")).toBe("pt");
    expect(reportLang("pt")).toBe("pt");
    expect(reportLang("en-US")).toBe("en");
    expect(makeDoc("pt-BR").title).toBe("Relatório de vendas e resultado");
    expect(makeDoc("en-US").title).toBe("Sales and results report");
    expect(makeDoc("pt-BR").words.sheetDaily).toBe("Vendas por dia");
    expect(makeDoc("en-US").words.sheetDaily).toBe("Sales by day");
  });

  it("keeps the page's numbers and computes shares and the comparison", () => {
    const doc = makeDoc("pt-BR");
    expect(doc.kpis[0]).toMatchObject({ value: 123_456, previous: 100_000, kind: "money" });
    expect(changeRatio(123_456, 100_000)).toBeCloseTo(0.23456);
    expect(changeRatio(5, 0)).toBeNull();
    expect(doc.byStore.map((s) => s.label)).toEqual(["Centro", "Praia"]);
    expect(doc.byStore[0]!.share).toBeCloseTo(90_000 / 123_456);
    expect(doc.daily[0]).toEqual({ day: "2026-11-26", cents: 50_000, previousCents: 30_000 });
    expect(doc.pnl.at(-1)).toMatchObject({ cents: 53_456, strong: true });
    expect(makeDoc("pt-BR", false).hasPrevious).toBe(false);
  });

  it("names the file in the app language", () => {
    expect(reportFileName(makeDoc("pt-BR"), "7d", "pdf")).toBe(
      "marao-bistro-relatorio-7d-2026-11-28.pdf",
    );
    expect(reportFileName(makeDoc("en-US"), "30d", "xlsx")).toBe(
      "marao-bistro-report-30d-2026-11-28.xlsx",
    );
  });

  it("picks readable text on the brand color", () => {
    expect(textOn("#b5452a")).toBe("#ffffff");
    expect(textOn("#f2e8a0")).toBe("#1a1a1a");
  });
});

describe("CSV", () => {
  it("uses ; and a decimal comma in Portuguese so Excel opens it in columns", () => {
    expect(toCsv(["Dia", "Vendas líquidas"], [["2026-11-28", "12.50"]], "pt-BR")).toBe(
      "Dia;Vendas líquidas\r\n2026-11-28;12,50",
    );
    expect(toCsv(["Day", "Net sales"], [["2026-11-28", "12.50"]], "en-US")).toBe(
      "Day,Net sales\r\n2026-11-28,12.50",
    );
    expect(toCsv(["a"], [['x;"y"']], "pt-BR")).toBe('a\r\n"x;""y"""');
  });
});

describe("PDF", () => {
  it("keeps Latin-1 accents and replaces what the standard fonts cannot draw", () => {
    expect(pdfText("Relatório — “ação” ç 🍲 …")).toBe('Relatório - "ação" ç ...');
  });

  it("rounds the chart axis top", () => {
    expect(niceMax(73_456)).toBe(100_000);
    expect(niceMax(180)).toBe(200);
    expect(niceMax(2_400)).toBe(2_500);
  });

  it("produces a PDF in each language", async () => {
    for (const lng of ["pt-BR", "en-US"] as const) {
      const bytes = await renderReportPdf(makeDoc(lng), null);
      expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
      expect(bytes.length).toBeGreaterThan(3000);
      saveSample(`sample-${lng}.pdf`, bytes);
    }
  });
});

describe("Excel workbook", () => {
  const files = (doc: ReportDocument, withLogo = false) =>
    unzipSync(renderReportXlsx(doc, withLogo ? { png: PNG_1X1, width: 1, height: 1 } : null));
  const text = (f: Record<string, Uint8Array>, name: string) => strFromU8(f[name]!);

  it("has a sheet per table, in the app language, and a native chart for each", () => {
    const f = files(makeDoc("pt-BR"));
    const wb = text(f, "xl/workbook.xml");
    for (const name of ["Resumo", "Vendas por dia", "Por unidade", "Por canal", "Produtos"])
      expect(wb).toContain(`name="${name}"`);
    // Summary + days + stores + channels + products
    expect(Object.keys(f).filter((k) => /^xl\/charts\/chart\d+\.xml$/.test(k))).toHaveLength(5);
    expect(text(f, "[Content_Types].xml")).toContain("drawingml.chart+xml");
    expect(text(files(makeDoc("en-US")), "xl/workbook.xml")).toContain('name="Sales by day"');
  });

  it("writes real numbers, dates, totals as formulas and escapes text", () => {
    const f = files(makeDoc("pt-BR"));
    const days = text(f, "xl/worksheets/sheet2.xml");
    expect(days).toContain(`<v>${excelDay("2026-11-26")}</v>`);
    expect(days).toContain("<v>734.56</v>");
    expect(days).toContain("<f>SUM(B2:B4)</f>");
    const products = text(f, "xl/worksheets/sheet5.xml");
    expect(products).toContain("Café &amp; &lt;bolo&gt;");
    expect(text(f, "xl/styles.xml")).toContain("&quot;US$ &quot;#,##0.00");
    expect(text(files(makeDoc("en-US")), "xl/styles.xml")).toContain("&quot;$&quot;#,##0.00");
    // the daily chart reads the sheet's own cells
    const charts = Object.keys(f).filter((k) => k.startsWith("xl/charts/"));
    expect(charts.some((k) => text(f, k).includes("'Vendas por dia'!$B$2:$B$4"))).toBe(true);
  });

  it("parses as XML everywhere", () => {
    const f = files(makeDoc("pt-BR"), true);
    for (const [name, bytes] of Object.entries(f)) {
      if (!/\.(xml|rels)$/.test(name)) continue;
      const parsed = new DOMParser().parseFromString(strFromU8(bytes), "application/xml");
      expect(parsed.getElementsByTagName("parsererror"), name).toHaveLength(0);
    }
    expect(f["xl/media/image1.png"]).toBeDefined();
    saveSample("sample-pt-BR.xlsx", renderReportXlsx(makeDoc("pt-BR"), null));
    saveSample("sample-en-US.xlsx", renderReportXlsx(makeDoc("en-US", false), null));
  });

  it("helpers", () => {
    expect(colName(0)).toBe("A");
    expect(colName(25)).toBe("Z");
    expect(colName(26)).toBe("AA");
    expect(excelDay("1900-03-01")).toBe(61);
    expect(sheetName("a/b:c?")).toBe("a b c");
    expect(xmlEscape("a\u0001b")).toBe("ab");
  });
});

// A 30-day report with a logo, only to look at by hand (REPORT_SAMPLE_DIR + REPORT_SAMPLE_LOGO).
it.runIf(!!process.env["REPORT_SAMPLE_DIR"] && !!process.env["REPORT_SAMPLE_LOGO"])(
  "sample: 30 days with a logo",
  async () => {
    const png = new Uint8Array(readFileSync(process.env["REPORT_SAMPLE_LOGO"]!));
    const dataUrl = `data:image/png;base64,${Buffer.from(png).toString("base64")}`;
    const logo = { png, dataUrl, width: 360, height: 120 };
    const days = Array.from({ length: 30 }, (_, i) => {
      const d = new Date(Date.UTC(2026, 9, 30 + i));
      return { day: d.toISOString().slice(0, 10), cents: ((i * 7919) % 50_000) + 8_000 };
    });
    const total = days.reduce((s, d) => s + d.cents, 0);
    for (const lng of ["pt-BR", "en-US"] as const) {
      const base = makeDoc(lng);
      const doc: ReportDocument = {
        ...base,
        periodLabel: lng === "pt-BR" ? "Período: 30 dias" : "Period: 30 days",
        fromDay: days[0]!.day,
        toDay: days.at(-1)!.day,
        daily: days.map((d, i) => ({ ...d, previousCents: ((i * 3571) % 40_000) + 5_000 })),
        products: Array.from({ length: 26 }, (_, i) => ({
          label: `Prato ${i + 1}`,
          qty: 40 - i,
          cents: Math.round(total / (i + 2)),
          share: 1 / (i + 2),
        })),
      };
      saveSample(`sample30-${lng}.pdf`, await renderReportPdf(doc, logo));
      saveSample(`sample30-${lng}.xlsx`, renderReportXlsx(doc, logo));
    }
  },
);

// A 1x1 transparent PNG.
const PNG_1X1 = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  ),
  (c) => c.charCodeAt(0),
);

/** Writes sample files for a manual look when REPORT_SAMPLE_DIR is set (never in CI). */
function saveSample(name: string, bytes: Uint8Array) {
  const dir = process.env["REPORT_SAMPLE_DIR"];
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, name), bytes);
}
