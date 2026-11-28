/**
 * The period report as an Excel workbook (.xlsx): a Summary sheet with the restaurant's logo, the
 * indicators and the period result, then one sheet per table (days, stores, channels, products),
 * each with real numbers, money / date / percent formats, a total row with SUM formulas and a
 * native Excel chart that reads the sheet's own cells (so it updates if the numbers are edited).
 *
 * Written by hand as Office Open XML and zipped with fflate: no spreadsheet library ships native
 * charts, and the format is small enough to keep under test here.
 */
import { strToU8, zipSync } from "fflate";
import { changeRatio, textOn, type ReportDocument, type ReportRow } from "./model";
import { generatedAt, range } from "./format";

// ------------------------------------------------------------------ XML helpers

/** XML 1.0 allows tab, line feed, carriage return and everything from space up (but U+FFFE/F). */
const xmlAllowed = (cp: number) =>
  cp === 0x9 || cp === 0xa || cp === 0xd || (cp >= 0x20 && cp !== 0xfffe && cp !== 0xffff);

export const xmlEscape = (s: string) =>
  [...s]
    .filter((ch) => xmlAllowed(ch.codePointAt(0) ?? 0))
    .join("")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS_MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const NS_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const NS_A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const NS_C = "http://schemas.openxmlformats.org/drawingml/2006/chart";
const NS_XDR = "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/** 0 -> A, 25 -> Z, 26 -> AA. */
export function colName(c: number): string {
  let s = "";
  for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26))
    s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}
const ref = (c: number, r: number) => `${colName(c)}${r + 1}`;
const absRef = (c: number, r: number) => `$${colName(c)}$${r + 1}`;

/** Excel serial date of a "YYYY-MM-DD" day (days since 1899-12-30). */
export const excelDay = (day: string) => Date.parse(`${day}T00:00:00Z`) / 86_400_000 + 25_569;

/** Sheet names: at most 31 characters and none of []:*?/\ . */
export const sheetName = (s: string) =>
  s
    .replace(/[[\]:*?/\\]/g, " ")
    .trim()
    .slice(0, 31) || "Sheet";

// ------------------------------------------------------------------ styles

/** Cell style indexes of styles.xml (cellXfs). */
const S = {
  base: 0,
  title: 1,
  muted: 2,
  header: 3,
  text: 4,
  money: 5,
  int: 6,
  pct: 7,
  date: 8,
  totalText: 9,
  totalMoney: 10,
  section: 11,
  change: 12,
  headerRight: 13,
  totalInt: 14,
  totalPct: 15,
  subtitle: 16,
} as const;

const argb = (hex: string) => `FF${hex.replace("#", "").toUpperCase()}`;

function stylesXml(doc: ReportDocument) {
  const moneyFmt =
    doc.lang === "pt" ? '"US$ "#,##0.00;-"US$ "#,##0.00' : '"$"#,##0.00;-"$"#,##0.00';
  const dateFmt = doc.lang === "pt" ? "dd/mm/yyyy" : "mm/dd/yyyy";
  const brand = argb(doc.brandColor);
  const onBrand = argb(textOn(doc.brandColor));
  const font = (o: { sz?: number; b?: boolean; color?: string }) =>
    `<font>${o.b ? "<b/>" : ""}<sz val="${o.sz ?? 11}"/><color rgb="${o.color ?? "FF1F2328"}"/><name val="Calibri"/><family val="2"/></font>`;
  const fonts = [
    font({}), // 0
    font({ b: true }), // 1
    font({ sz: 20, b: true, color: brand }), // 2 title
    font({ sz: 10, color: "FF6B7280" }), // 3 muted
    font({ b: true, color: onBrand }), // 4 header
    font({ sz: 13, b: true }), // 5 section
    font({ sz: 12, color: "FF374151" }), // 6 subtitle
  ];
  const fills = [
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>',
    `<fill><patternFill patternType="solid"><fgColor rgb="${brand}"/><bgColor indexed="64"/></patternFill></fill>`,
    '<fill><patternFill patternType="solid"><fgColor rgb="FFF3F4F6"/><bgColor indexed="64"/></patternFill></fill>',
  ];
  const side = (n: string) => `<${n} style="thin"><color rgb="FFE5E7EB"/></${n}>`;
  const borders = [
    "<border><left/><right/><top/><bottom/><diagonal/></border>",
    `<border>${side("left")}${side("right")}${side("top")}${side("bottom")}<diagonal/></border>`,
  ];
  const xf = (o: { fmt?: number; font?: number; fill?: number; border?: number; h?: string }) =>
    `<xf numFmtId="${o.fmt ?? 0}" fontId="${o.font ?? 0}" fillId="${o.fill ?? 0}" borderId="${o.border ?? 0}" xfId="0"` +
    ' applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">' +
    `<alignment vertical="center"${o.h ? ` horizontal="${o.h}"` : ""}/></xf>`;
  const xfs = [
    xf({}), // base
    xf({ font: 2 }), // title
    xf({ font: 3 }), // muted
    xf({ font: 4, fill: 2, border: 1 }), // header
    xf({ border: 1 }), // text
    xf({ fmt: 164, border: 1 }), // money
    xf({ fmt: 3, border: 1 }), // int
    xf({ fmt: 165, border: 1 }), // pct
    xf({ fmt: 166, border: 1, h: "left" }), // date
    xf({ font: 1, fill: 3, border: 1 }), // total text
    xf({ fmt: 164, font: 1, fill: 3, border: 1 }), // total money
    xf({ font: 5 }), // section
    xf({ fmt: 167, border: 1 }), // change
    xf({ font: 4, fill: 2, border: 1, h: "right" }), // header right
    xf({ fmt: 3, font: 1, fill: 3, border: 1 }), // total int
    xf({ fmt: 165, font: 1, fill: 3, border: 1 }), // total pct
    xf({ font: 6 }), // subtitle
  ];
  return (
    XML +
    `<styleSheet xmlns="${NS_MAIN}">` +
    `<numFmts count="4"><numFmt numFmtId="164" formatCode="${xmlEscape(moneyFmt)}"/>` +
    '<numFmt numFmtId="165" formatCode="0.0%"/>' +
    `<numFmt numFmtId="166" formatCode="${dateFmt}"/>` +
    '<numFmt numFmtId="167" formatCode="+0.0%;-0.0%;0.0%"/></numFmts>' +
    `<fonts count="${fonts.length}">${fonts.join("")}</fonts>` +
    `<fills count="${fills.length}">${fills.join("")}</fills>` +
    `<borders count="${borders.length}">${borders.join("")}</borders>` +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    `<cellXfs count="${xfs.length}">${xfs.join("")}</cellXfs>` +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
    "</styleSheet>"
  );
}

// ------------------------------------------------------------------ sheets

type Cell =
  | { s: number; text: string }
  | { s: number; num: number }
  | { s: number; formula: string; num: number };

interface Anchor {
  col: number;
  row: number;
  toCol: number;
  toRow: number;
}

interface ChartSpec {
  anchor: Anchor;
  xml: (sheetRef: string) => string;
}

class Sheet {
  readonly cells = new Map<number, Map<number, Cell>>();
  readonly heights = new Map<number, number>();
  readonly merges: string[] = [];
  readonly charts: ChartSpec[] = [];
  logo: { col: number; row: number; widthPx: number; heightPx: number } | null = null;
  freezeHeader = false;
  constructor(
    readonly name: string,
    readonly widths: number[],
  ) {}
  set(c: number, r: number, cell: Cell) {
    if (!this.cells.has(r)) this.cells.set(r, new Map());
    this.cells.get(r)!.set(c, cell);
  }
  text(c: number, r: number, text: string, s: number = S.text) {
    this.set(c, r, { s, text });
  }
  num(c: number, r: number, num: number, s: number) {
    this.set(c, r, { s, num });
  }
  /** Quoted name for formulas and chart references ('Vendas por dia'). */
  get quoted() {
    return `'${this.name.replace(/'/g, "''")}'`;
  }
}

function sheetXml(sh: Sheet, drawingRel: string | null) {
  const rows = [...sh.cells.keys()].sort((a, b) => a - b);
  const data = rows
    .map((r) => {
      const cols = [...sh.cells.get(r)!.entries()].sort((a, b) => a[0] - b[0]);
      const h = sh.heights.get(r);
      const cells = cols
        .map(([c, cell]) => {
          const at = `r="${ref(c, r)}" s="${cell.s}"`;
          if ("formula" in cell)
            return `<c ${at}><f>${xmlEscape(cell.formula)}</f><v>${cell.num}</v></c>`;
          if ("num" in cell)
            return Number.isFinite(cell.num) ? `<c ${at}><v>${cell.num}</v></c>` : `<c ${at}/>`;
          return `<c ${at} t="inlineStr"><is><t xml:space="preserve">${xmlEscape(cell.text)}</t></is></c>`;
        })
        .join("");
      return `<row r="${r + 1}"${h ? ` ht="${h}" customHeight="1"` : ""}>${cells}</row>`;
    })
    .join("");
  const pane = sh.freezeHeader
    ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/>'
    : "";
  return (
    XML +
    `<worksheet xmlns="${NS_MAIN}" xmlns:r="${NS_R}">` +
    '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' +
    `<sheetViews><sheetView workbookViewId="0" showGridLines="0">${pane}</sheetView></sheetViews>` +
    '<sheetFormatPr defaultRowHeight="18" customHeight="1"/>' +
    `<cols>${sh.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>` +
    `<sheetData>${data}</sheetData>` +
    (sh.merges.length
      ? `<mergeCells count="${sh.merges.length}">${sh.merges.map((m) => `<mergeCell ref="${m}"/>`).join("")}</mergeCells>`
      : "") +
    '<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/>' +
    '<pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/>' +
    (drawingRel ? `<drawing r:id="${drawingRel}"/>` : "") +
    "</worksheet>"
  );
}

const EMU = 9525; // per pixel

function drawingXml(sh: Sheet, chartRels: string[], imageRel: string | null) {
  const pos = (tag: string, c: number, r: number) =>
    `<xdr:${tag}><xdr:col>${c}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${r}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:${tag}>`;
  let id = 2;
  const charts = sh.charts
    .map(
      (ch, i) =>
        '<xdr:twoCellAnchor editAs="oneCell">' +
        pos("from", ch.anchor.col, ch.anchor.row) +
        pos("to", ch.anchor.toCol, ch.anchor.toRow) +
        `<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${id++}" name="Chart ${i + 1}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>` +
        '<xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>' +
        `<a:graphic><a:graphicData uri="${NS_C}"><c:chart r:id="${chartRels[i]}"/></a:graphicData></a:graphic>` +
        "</xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>",
    )
    .join("");
  const logo =
    sh.logo && imageRel
      ? "<xdr:oneCellAnchor>" +
        `<xdr:from><xdr:col>${sh.logo.col}</xdr:col><xdr:colOff>${6 * EMU}</xdr:colOff><xdr:row>${sh.logo.row}</xdr:row><xdr:rowOff>${6 * EMU}</xdr:rowOff></xdr:from>` +
        `<xdr:ext cx="${sh.logo.widthPx * EMU}" cy="${sh.logo.heightPx * EMU}"/>` +
        `<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${id++}" name="Logo" descr="Logo"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>` +
        `<xdr:blipFill><a:blip r:embed="${imageRel}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>` +
        `<xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${sh.logo.widthPx * EMU}" cy="${sh.logo.heightPx * EMU}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr>` +
        "</xdr:pic><xdr:clientData/></xdr:oneCellAnchor>"
      : "";
  return (
    XML +
    `<xdr:wsDr xmlns:xdr="${NS_XDR}" xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:c="${NS_C}">${logo}${charts}</xdr:wsDr>`
  );
}

// ------------------------------------------------------------------ charts

interface Series {
  name: string;
  nameRef: string;
  catRef: string;
  valRef: string;
  cats: string[] | number[];
  vals: number[];
  color: string;
}

const hex = (c: string) => c.replace("#", "").toUpperCase();

function rich(text: string, sz = 1200) {
  return (
    `<c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${sz}" b="1"/></a:pPr>` +
    `<a:r><a:rPr lang="en-US" sz="${sz}" b="1"><a:solidFill><a:srgbClr val="1F2328"/></a:solidFill></a:rPr><a:t>${xmlEscape(text)}</a:t></a:r></a:p></c:rich></c:tx>`
  );
}

function catXml(s: Series, dateFmt: string) {
  if (typeof s.cats[0] === "number")
    return (
      `<c:cat><c:numRef><c:f>${xmlEscape(s.catRef)}</c:f><c:numCache><c:formatCode>${dateFmt}</c:formatCode><c:ptCount val="${s.cats.length}"/>` +
      (s.cats as number[]).map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join("") +
      "</c:numCache></c:numRef></c:cat>"
    );
  return (
    `<c:cat><c:strRef><c:f>${xmlEscape(s.catRef)}</c:f><c:strCache><c:ptCount val="${s.cats.length}"/>` +
    (s.cats as string[])
      .map((v, i) => `<c:pt idx="${i}"><c:v>${xmlEscape(v)}</c:v></c:pt>`)
      .join("") +
    "</c:strCache></c:strRef></c:cat>"
  );
}

function valXml(s: Series) {
  return (
    `<c:val><c:numRef><c:f>${xmlEscape(s.valRef)}</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${s.vals.length}"/>` +
    s.vals.map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join("") +
    "</c:numCache></c:numRef></c:val>"
  );
}

const txXml = (s: Series) =>
  `<c:tx><c:strRef><c:f>${xmlEscape(s.nameRef)}</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>${xmlEscape(s.name)}</c:v></c:pt></c:strCache></c:strRef></c:tx>`;

const GRID =
  '<c:majorGridlines><c:spPr><a:ln w="6350"><a:solidFill><a:srgbClr val="E5E7EB"/></a:solidFill></a:ln></c:spPr></c:majorGridlines>';
const AXIS_TEXT =
  '<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="900"><a:solidFill><a:srgbClr val="6B7280"/></a:solidFill></a:defRPr></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr>';
const NO_LINE = "<c:spPr><a:ln><a:noFill/></a:ln></c:spPr>";

function chartSpace(title: string, plot: string, legend: boolean) {
  return (
    XML +
    `<c:chartSpace xmlns:c="${NS_C}" xmlns:a="${NS_A}" xmlns:r="${NS_R}"><c:roundedCorners val="0"/>` +
    `<c:chart><c:title>${rich(title)}<c:overlay val="0"/></c:title><c:autoTitleDeleted val="0"/>` +
    `<c:plotArea><c:layout/>${plot}</c:plotArea>` +
    (legend ? '<c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend>' : "") +
    '<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart>' +
    '<c:spPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:ln w="9525"><a:solidFill><a:srgbClr val="E5E7EB"/></a:solidFill></a:ln></c:spPr>' +
    "</c:chartSpace>"
  );
}

/** Columns (days) or horizontal bars (rankings), optionally with a dashed comparison line. */
export function barChartXml(o: {
  title: string;
  horizontal: boolean;
  bars: Series;
  line?: Series;
  valueFmt: string;
  dateFmt: string;
}) {
  const bar =
    `<c:barChart><c:barDir val="${o.horizontal ? "bar" : "col"}"/><c:grouping val="clustered"/><c:varyColors val="0"/>` +
    `<c:ser><c:idx val="0"/><c:order val="0"/>${txXml(o.bars)}<c:spPr><a:solidFill><a:srgbClr val="${hex(o.bars.color)}"/></a:solidFill></c:spPr>` +
    `<c:invertIfNegative val="0"/>${catXml(o.bars, o.dateFmt)}${valXml(o.bars)}</c:ser>` +
    `<c:gapWidth val="${o.horizontal ? 50 : 70}"/><c:axId val="5001"/><c:axId val="5002"/></c:barChart>`;
  const line = o.line
    ? '<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>' +
      `<c:ser><c:idx val="1"/><c:order val="1"/>${txXml(o.line)}` +
      `<c:spPr><a:ln w="19050"><a:solidFill><a:srgbClr val="${hex(o.line.color)}"/></a:solidFill><a:prstDash val="dash"/></a:ln></c:spPr>` +
      `<c:marker><c:symbol val="none"/></c:marker>${catXml(o.line, o.dateFmt)}${valXml(o.line)}<c:smooth val="0"/></c:ser>` +
      '<c:marker val="1"/><c:axId val="5001"/><c:axId val="5002"/></c:lineChart>'
    : "";
  const catAx =
    '<c:catAx><c:axId val="5001"/>' +
    `<c:scaling><c:orientation val="${o.horizontal ? "maxMin" : "minMax"}"/></c:scaling><c:delete val="0"/>` +
    `<c:axPos val="${o.horizontal ? "l" : "b"}"/>` +
    `<c:numFmt formatCode="${o.horizontal ? "General" : o.dateFmt}" sourceLinked="0"/>` +
    `<c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/>${NO_LINE}${AXIS_TEXT}` +
    '<c:crossAx val="5002"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>';
  const valAx =
    '<c:valAx><c:axId val="5002"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/>' +
    `<c:axPos val="${o.horizontal ? "b" : "l"}"/>${GRID}` +
    `<c:numFmt formatCode="${xmlEscape(o.valueFmt)}" sourceLinked="0"/>` +
    `<c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/>${NO_LINE}${AXIS_TEXT}` +
    `<c:crossAx val="5001"/><c:crosses val="${o.horizontal ? "max" : "autoZero"}"/><c:crossBetween val="between"/></c:valAx>`;
  return chartSpace(o.title, bar + line + catAx + valAx, !!o.line);
}

/** Share of sales by channel. */
export function doughnutChartXml(o: { title: string; series: Series; colors: string[] }) {
  const pts = o.series.vals
    .map(
      (_, i) =>
        `<c:dPt><c:idx val="${i}"/><c:bubble3D val="0"/><c:spPr><a:solidFill><a:srgbClr val="${hex(o.colors[i % o.colors.length]!)}"/></a:solidFill>` +
        '<a:ln w="12700"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:ln></c:spPr></c:dPt>',
    )
    .join("");
  const labels =
    '<c:dLbls><c:numFmt formatCode="0%" sourceLinked="0"/><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>' +
    '<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="900" b="1"/></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr>' +
    '<c:showLegendKey val="0"/><c:showVal val="0"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="1"/><c:showBubbleSize val="0"/><c:showLeaderLines val="1"/></c:dLbls>';
  const plot =
    '<c:doughnutChart><c:varyColors val="1"/>' +
    `<c:ser><c:idx val="0"/><c:order val="0"/>${txXml(o.series)}${pts}${labels}${catXml(o.series, "General")}${valXml(o.series)}</c:ser>` +
    '<c:firstSliceAng val="0"/><c:holeSize val="55"/></c:doughnutChart>';
  return chartSpace(o.title, plot, true);
}

/** The brand color, its tints and two neutrals: distinct slices that still look like the brand. */
export function palette(brand: string): string[] {
  const c = [1, 3, 5].map((i) => parseInt(brand.slice(i, i + 2), 16));
  const mix = (a: number) =>
    `#${c
      .map((v) =>
        Math.round(v + (255 - v) * a)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")}`;
  const dark = `#${c
    .map((v) =>
      Math.round(v * 0.6)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
  return [brand, mix(0.45), dark, mix(0.7), "#6b7280", "#9ca3af", mix(0.25), "#374151"];
}

// ------------------------------------------------------------------ workbook

export function renderReportXlsx(
  doc: ReportDocument,
  logo: { png: Uint8Array; width: number; height: number } | null,
): Uint8Array {
  const w = doc.words;
  const pt = doc.lang === "pt";
  const dateFmt = pt ? "dd/mm" : "mm/dd";
  const valueFmt = pt ? '"US$ "#,##0' : '"$"#,##0';
  const toMoney = (cents: number) => Math.round(cents) / 100;
  const sheets: Sheet[] = [];

  // ---------------------------------------------------------------- 1. Summary
  const sum = new Sheet(
    sheetName(w.sheetSummary),
    [46, 20, 20, 22, 3, 12, 12, 12, 12, 12, 12, 12, 12],
  );
  sheets.push(sum);
  let r = 0;
  const tc = logo ? 1 : 0; // the title goes beside the logo
  if (logo) {
    const h = 64;
    const lw = Math.min(200, Math.round((logo.width / logo.height) * h));
    sum.logo = {
      col: 0,
      row: 0,
      widthPx: lw,
      heightPx: Math.round((logo.height / logo.width) * lw),
    };
  }
  sum.heights.set(0, 30);
  sum.text(tc, 0, doc.orgName, S.title);
  sum.heights.set(1, 20);
  sum.text(tc, 1, doc.title, S.subtitle);
  sum.text(tc, 2, `${doc.periodLabel} · ${range(doc)}`, S.muted);
  r = 4;
  sum.text(0, r, `${w.scope}: ${doc.scopeLabel}`, S.muted);
  sum.text(0, r + 1, `${w.generated}: ${generatedAt(doc)}`, S.muted);
  r += 3;
  sum.text(0, r, w.summary, S.section);
  r += 1;
  [w.indicator, w.thisPeriod, w.previousPeriod, w.change].forEach((h, i) =>
    sum.text(i, r, h, i === 0 ? S.header : S.headerRight),
  );
  for (const k of doc.kpis) {
    r += 1;
    const style = k.kind === "money" ? S.money : k.kind === "count" ? S.int : S.pct;
    const v = (x: number | null | undefined) =>
      x == null || !Number.isFinite(x) ? Number.NaN : k.kind === "money" ? toMoney(x) : x;
    sum.text(0, r, k.label);
    sum.num(1, r, v(k.value), style);
    sum.num(2, r, k.previous === undefined ? Number.NaN : v(k.previous), style);
    const ch = changeRatio(k.value, k.previous);
    sum.num(3, r, ch ?? Number.NaN, S.change);
  }
  r += 2;
  sum.text(0, r, w.pnl, S.section);
  r += 1;
  sum.text(0, r, w.indicator, S.header);
  sum.text(1, r, w.value, S.headerRight);
  const pnlTop = r + 1;
  doc.pnl.forEach((row, i) => {
    r += 1;
    const last = i === doc.pnl.length - 1;
    sum.text(0, r, row.label, row.strong ? S.totalText : S.text);
    const value = toMoney(row.sign < 0 ? -row.cents : row.cents);
    if (last) {
      // Result = revenue - COGS - expenses, written as a formula over the rows above
      sum.set(1, r, {
        s: S.totalMoney,
        formula: `B${pnlTop + 1}+B${pnlTop + 2}+B${pnlTop + 4}`,
        num: value,
      });
    } else sum.num(1, r, value, row.strong ? S.totalMoney : S.money);
  });
  r += 2;
  for (const n of doc.notes) {
    sum.text(0, r, `• ${n}`, S.muted);
    r += 1;
  }

  // ---------------------------------------------------------------- 2. Days
  const days = new Sheet(sheetName(w.sheetDaily), [16, 18, doc.hasPrevious ? 20 : 3]);
  days.freezeHeader = true;
  sheets.push(days);
  days.text(0, 0, w.day, S.header);
  days.text(1, 0, w.sales, S.headerRight);
  if (doc.hasPrevious) days.text(2, 0, w.previousPeriod, S.headerRight);
  doc.daily.forEach((d, i) => {
    days.num(0, i + 1, excelDay(d.day), S.date);
    days.num(1, i + 1, toMoney(d.cents), S.money);
    if (doc.hasPrevious) days.num(2, i + 1, toMoney(d.previousCents ?? 0), S.money);
  });
  const nDays = doc.daily.length;
  if (nDays) {
    days.text(0, nDays + 1, w.total, S.totalText);
    days.set(1, nDays + 1, {
      s: S.totalMoney,
      formula: `SUM(B2:B${nDays + 1})`,
      num: toMoney(doc.daily.reduce((s, d) => s + d.cents, 0)),
    });
    if (doc.hasPrevious)
      days.set(2, nDays + 1, {
        s: S.totalMoney,
        formula: `SUM(C2:C${nDays + 1})`,
        num: toMoney(doc.daily.reduce((s, d) => s + (d.previousCents ?? 0), 0)),
      });
    const dayRange = (c: number) => `${days.quoted}!${absRef(c, 1)}:${absRef(c, nDays)}`;
    const series = (c: number, name: string, vals: number[], color: string): Series => ({
      name,
      nameRef: `${days.quoted}!${absRef(c, 0)}`,
      catRef: dayRange(0),
      valRef: dayRange(c),
      cats: doc.daily.map((d) => excelDay(d.day)),
      vals,
      color,
    });
    const bars = series(
      1,
      w.sales,
      doc.daily.map((d) => toMoney(d.cents)),
      doc.brandColor,
    );
    const line = doc.hasPrevious
      ? series(
          2,
          w.previousPeriod,
          doc.daily.map((d) => toMoney(d.previousCents ?? 0)),
          "#6b7280",
        )
      : undefined;
    const chart = (anchor: Anchor): ChartSpec => ({
      anchor,
      xml: () =>
        barChartXml({
          title: w.daily,
          horizontal: false,
          bars,
          ...(line ? { line } : {}),
          valueFmt,
          dateFmt,
        }),
    });
    days.charts.push(chart({ col: 4, row: 1, toCol: 16, toRow: 22 }));
    // the same chart on the Summary, beside the indicators
    sum.charts.push(chart({ col: 5, row: 4, toCol: 13, toRow: Math.max(24, pnlTop + 6) }));
  }

  // ---------------------------------------------------------------- 3-5. Rankings
  const ranking = (
    name: string,
    title: string,
    labelHeader: string,
    rows: ReportRow[],
    kind: "orders" | "qty",
    chart: "bars" | "doughnut",
  ) => {
    const numbered = kind === "qty";
    const sh = new Sheet(sheetName(name), numbered ? [6, 38, 14, 18, 14] : [32, 14, 18, 14]);
    sh.freezeHeader = true;
    sheets.push(sh);
    const c0 = numbered ? 1 : 0;
    if (numbered) sh.text(0, 0, "#", S.header);
    sh.text(c0, 0, labelHeader, S.header);
    sh.text(c0 + 1, 0, kind === "qty" ? w.qty : w.orders, S.headerRight);
    sh.text(c0 + 2, 0, w.sales, S.headerRight);
    sh.text(c0 + 3, 0, w.share, S.headerRight);
    if (!rows.length) {
      sh.text(c0, 1, w.empty, S.muted);
      return;
    }
    rows.forEach((row, i) => {
      if (numbered) sh.num(0, i + 1, i + 1, S.int);
      sh.text(c0, i + 1, row.label);
      sh.num(c0 + 1, i + 1, (kind === "qty" ? row.qty : row.orders) ?? 0, S.int);
      sh.num(c0 + 2, i + 1, toMoney(row.cents), S.money);
      sh.num(c0 + 3, i + 1, row.share, S.pct);
    });
    const n = rows.length;
    const col = (c: number) => colName(c);
    sh.text(c0, n + 1, w.total, S.totalText);
    if (numbered) sh.text(0, n + 1, "", S.totalText);
    sh.set(c0 + 1, n + 1, {
      s: S.totalInt,
      formula: `SUM(${col(c0 + 1)}2:${col(c0 + 1)}${n + 1})`,
      num: rows.reduce((s, x) => s + ((kind === "qty" ? x.qty : x.orders) ?? 0), 0),
    });
    sh.set(c0 + 2, n + 1, {
      s: S.totalMoney,
      formula: `SUM(${col(c0 + 2)}2:${col(c0 + 2)}${n + 1})`,
      num: toMoney(rows.reduce((s, x) => s + x.cents, 0)),
    });
    sh.set(c0 + 3, n + 1, {
      s: S.totalPct,
      formula: `SUM(${col(c0 + 3)}2:${col(c0 + 3)}${n + 1})`,
      num: 1,
    });
    const top = Math.min(n, 10); // the chart shows the first 10 rows
    const series: Series = {
      name: w.sales,
      nameRef: `${sh.quoted}!${absRef(c0 + 2, 0)}`,
      catRef: `${sh.quoted}!${absRef(c0, 1)}:${absRef(c0, top)}`,
      valRef: `${sh.quoted}!${absRef(c0 + 2, 1)}:${absRef(c0 + 2, top)}`,
      cats: rows.slice(0, top).map((x) => x.label),
      vals: rows.slice(0, top).map((x) => toMoney(x.cents)),
      color: doc.brandColor,
    };
    const start = c0 + 5;
    sh.charts.push({
      anchor: { col: start, row: 1, toCol: start + 9, toRow: Math.max(18, top * 2 + 4) },
      xml: () =>
        chart === "doughnut"
          ? doughnutChartXml({ title, series, colors: palette(doc.brandColor) })
          : barChartXml({ title, horizontal: true, bars: series, valueFmt, dateFmt }),
    });
  };
  ranking(w.sheetStores, w.byStore, w.store, doc.byStore, "orders", "bars");
  ranking(w.sheetChannels, w.byChannel, w.channel, doc.byChannel, "orders", "doughnut");
  ranking(w.sheetProducts, w.products, w.product, doc.products, "qty", "bars");

  // ---------------------------------------------------------------- package
  const files: Record<string, Uint8Array> = {};
  const put = (path: string, xml: string) => (files[path] = strToU8(xml));
  const overrides: string[] = [];
  const override = (part: string, type: string) =>
    overrides.push(
      `<Override PartName="/${part}" ContentType="application/vnd.openxmlformats-officedocument.${type}"/>`,
    );

  let chartNo = 0;
  let drawingNo = 0;
  sheets.forEach((sh, i) => {
    const n = i + 1;
    const hasDrawing = sh.charts.length > 0 || !!sh.logo;
    if (hasDrawing) {
      drawingNo += 1;
      const rels: string[] = [];
      const chartRels = sh.charts.map((ch) => {
        chartNo += 1;
        put(`xl/charts/chart${chartNo}.xml`, ch.xml(sh.quoted));
        override(`xl/charts/chart${chartNo}.xml`, "drawingml.chart+xml");
        const id = `rId${rels.length + 1}`;
        rels.push(
          `<Relationship Id="${id}" Type="${REL}/chart" Target="../charts/chart${chartNo}.xml"/>`,
        );
        return id;
      });
      let imageRel: string | null = null;
      if (sh.logo && logo) {
        files["xl/media/image1.png"] = logo.png;
        imageRel = `rId${rels.length + 1}`;
        rels.push(
          `<Relationship Id="${imageRel}" Type="${REL}/image" Target="../media/image1.png"/>`,
        );
      }
      put(`xl/drawings/drawing${drawingNo}.xml`, drawingXml(sh, chartRels, imageRel));
      put(`xl/drawings/_rels/drawing${drawingNo}.xml.rels`, relsXml(rels));
      override(`xl/drawings/drawing${drawingNo}.xml`, "drawing+xml");
      put(
        `xl/worksheets/_rels/sheet${n}.xml.rels`,
        relsXml([
          `<Relationship Id="rId1" Type="${REL}/drawing" Target="../drawings/drawing${drawingNo}.xml"/>`,
        ]),
      );
    }
    put(`xl/worksheets/sheet${n}.xml`, sheetXml(sh, hasDrawing ? "rId1" : null));
    override(`xl/worksheets/sheet${n}.xml`, "spreadsheetml.worksheet+xml");
  });
  put(
    "xl/workbook.xml",
    XML +
      `<workbook xmlns="${NS_MAIN}" xmlns:r="${NS_R}"><bookViews><workbookView activeTab="0"/></bookViews><sheets>` +
      sheets
        .map(
          (sh, i) => `<sheet name="${xmlEscape(sh.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`,
        )
        .join("") +
      "</sheets></workbook>",
  );
  put(
    "xl/_rels/workbook.xml.rels",
    relsXml([
      ...sheets.map(
        (_, i) =>
          `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
      ),
      `<Relationship Id="rId${sheets.length + 1}" Type="${REL}/styles" Target="styles.xml"/>`,
    ]),
  );
  put("xl/styles.xml", stylesXml(doc));
  put(
    "docProps/core.xml",
    XML +
      '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
      `<dc:title>${xmlEscape(`${doc.title} - ${doc.orgName}`)}</dc:title><dc:creator>Dinequora</dc:creator>` +
      `<dcterms:created xsi:type="dcterms:W3CDTF">${doc.generatedAt.toISOString().replace(/\.\d+Z$/, "Z")}</dcterms:created>` +
      "</cp:coreProperties>",
  );
  put(
    "docProps/app.xml",
    XML +
      '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Dinequora</Application></Properties>',
  );
  put(
    "_rels/.rels",
    relsXml([
      `<Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/>`,
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>',
      `<Relationship Id="rId3" Type="${REL}/extended-properties" Target="docProps/app.xml"/>`,
    ]),
  );
  put(
    "[Content_Types].xml",
    XML +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Default Extension="png" ContentType="image/png"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
      '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>' +
      overrides.join("") +
      "</Types>",
  );
  return zipSync(files, { level: 6 });
}

function relsXml(rels: string[]) {
  return (
    XML +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    rels.join("") +
    "</Relationships>"
  );
}
