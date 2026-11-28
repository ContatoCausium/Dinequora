/**
 * Reads the first table of a spreadsheet the owner uploads (CSV or Excel .xlsx) into rows of text.
 * Pure apart from DOMParser (browser and jsdom); no network, nothing is sent anywhere. Formulas are
 * read through their cached value, as Excel saved it.
 */
import { strFromU8, unzipSync } from "fflate";

export type TableRows = string[][];

/** Largest file accepted: a menu sheet is a few hundred kilobytes at most. */
export const MAX_FILE_BYTES = 2 * 1024 * 1024;

export class TableReadError extends Error {
  constructor(readonly code: "too_large" | "unsupported" | "unreadable" | "empty") {
    super(code);
  }
}

export function readTable(name: string, bytes: Uint8Array): TableRows {
  if (bytes.length > MAX_FILE_BYTES) throw new TableReadError("too_large");
  const lower = name.toLowerCase();
  let rows: TableRows;
  if (lower.endsWith(".xlsx")) rows = readXlsx(bytes);
  else if (lower.endsWith(".csv") || lower.endsWith(".txt") || lower.endsWith(".tsv"))
    rows = readCsv(decodeText(bytes));
  else throw new TableReadError("unsupported");
  const kept = rows.map((r) => r.map((c) => c.trim())).filter((r) => r.some((c) => c !== ""));
  if (kept.length === 0) throw new TableReadError("empty");
  return kept;
}

/** UTF-8 (with or without BOM); a file that is not valid UTF-8 is read as Windows-1252 (old Excel). */
export function decodeText(bytes: Uint8Array): string {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/**
 * CSV with the separator detected from the first line (";" from Excel in Portuguese, "," or tab),
 * quoted fields, doubled quotes and line breaks inside quotes.
 */
export function readCsv(text: string): TableRows {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  const counts = [";", ",", "\t"].map((s) => [s, countOutsideQuotes(firstLine, s)] as const);
  const sep = counts.sort((a, b) => b[1] - a[1])[0]![1] > 0 ? counts[0]![0] : ",";
  const rows: TableRows = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === sep) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function countOutsideQuotes(line: string, sep: string) {
  let n = 0;
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === sep) n++;
  }
  return n;
}

const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

/** The first worksheet of an .xlsx: shared strings, inline strings, numbers and booleans. */
export function readXlsx(bytes: Uint8Array): TableRows {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      // only the parts needed here are inflated (a workbook may carry large images)
      filter: (f) =>
        f.name === "xl/workbook.xml" ||
        f.name === "xl/_rels/workbook.xml.rels" ||
        f.name === "xl/sharedStrings.xml" ||
        f.name.startsWith("xl/worksheets/sheet"),
    });
  } catch {
    throw new TableReadError("unreadable");
  }
  const xml = (name: string) => {
    const f = files[name];
    if (!f) return null;
    const doc = new DOMParser().parseFromString(strFromU8(f), "application/xml");
    if (doc.getElementsByTagName("parsererror").length) throw new TableReadError("unreadable");
    return doc;
  };
  const sheetPath = firstSheetPath(xml("xl/workbook.xml"), xml("xl/_rels/workbook.xml.rels"));
  const sheet = sheetPath ? xml(sheetPath) : null;
  if (!sheet) throw new TableReadError("unreadable");

  const shared: string[] = [];
  const sst = xml("xl/sharedStrings.xml");
  if (sst)
    for (const si of Array.from(sst.getElementsByTagNameNS(NS, "si")))
      shared.push(
        Array.from(si.getElementsByTagNameNS(NS, "t"))
          // phonetic runs (<rPh>) are not part of the visible text
          .filter((t) => t.parentElement?.localName !== "rPh")
          .map((t) => t.textContent ?? "")
          .join(""),
      );

  const rows: TableRows = [];
  for (const r of Array.from(sheet.getElementsByTagNameNS(NS, "row"))) {
    const rowIndex = Number(r.getAttribute("r") ?? rows.length + 1) - 1;
    const row: string[] = [];
    for (const c of Array.from(r.getElementsByTagNameNS(NS, "c"))) {
      const at = c.getAttribute("r");
      const col = at ? columnIndex(at) : row.length;
      const type = c.getAttribute("t");
      const v = c.getElementsByTagNameNS(NS, "v")[0]?.textContent ?? "";
      let text: string;
      if (type === "s") text = shared[Number(v)] ?? "";
      else if (type === "inlineStr")
        text = Array.from(c.getElementsByTagNameNS(NS, "t"))
          .map((t) => t.textContent ?? "")
          .join("");
      else if (type === "b") text = v === "1" ? "TRUE" : "FALSE";
      else if (type === "e") text = "";
      else text = v;
      row[col] = text;
    }
    rows[rowIndex] = Array.from(row, (x) => x ?? "");
  }
  return Array.from(rows, (r) => r ?? []);
}

function firstSheetPath(workbook: Document | null, rels: Document | null): string | null {
  const first = workbook?.getElementsByTagNameNS(NS, "sheet")[0];
  const rid = first?.getAttributeNS(
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "id",
  );
  if (rid && rels) {
    for (const rel of Array.from(rels.getElementsByTagName("Relationship")))
      if (rel.getAttribute("Id") === rid) {
        const target = rel.getAttribute("Target") ?? "";
        return target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`;
      }
  }
  return "xl/worksheets/sheet1.xml";
}

/** "C12" -> 2. */
export function columnIndex(ref: string): number {
  const letters = /^[A-Z]+/.exec(ref.toUpperCase())?.[0] ?? "A";
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}
