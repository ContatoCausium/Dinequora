/**
 * CSV text for report tables. Excel reads a CSV with the separators of the computer's language, so
 * a Portuguese app writes ";" between columns and a decimal comma (Excel in Portuguese then opens
 * it in columns); any other language keeps "," and the decimal point.
 */
export function toCsv(header: string[], rows: (string | number)[][], lng = "en") {
  const pt = lng.toLowerCase().startsWith("pt");
  const sep = pt ? ";" : ",";
  const cell = (v: string | number) => {
    let s = String(v);
    if (pt && /^-?\d+\.\d+$/.test(s)) s = s.replace(".", ",");
    // quoted only when needed: a decimal comma in a ";" file stays a plain number for Excel
    const quote = s.includes(sep) || /["\r\n]/.test(s);
    return quote ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [header, ...rows].map((r) => r.map(cell).join(sep)).join("\r\n");
}
