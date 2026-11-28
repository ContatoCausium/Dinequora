import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import {
  columnIndex,
  decodeText,
  readCsv,
  readTable,
  TableReadError,
} from "@/lib/menu-import/read-table";
import {
  detectColumns,
  parseAvailable,
  parseModifiers,
  planMenuImport,
  templateRows,
  type ExistingMenu,
} from "@/lib/menu-import/plan";
import type { MenuItem } from "@/lib/menu-service";
import { menuItemSchema } from "@/lib/operational-contracts";
import { formatModifiers, renderMenuTemplate } from "@/lib/menu-import/template-xlsx";
import { strFromU8, unzipSync } from "fflate";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

let n = 0;
const newId = () => `item-new-${++n}`;
const NOW = "2026-11-28T12:00:00.000Z";

const burger: MenuItem = {
  id: "item-burger",
  orgId: "org",
  name: "X-Búrguer",
  description: "Antigo",
  category: "lanches",
  priceCents: 3000,
  prepTimeMinutes: 15,
  imageUrl: "https://example.test/x.jpg",
  notes: "sem cebola",
  active: true,
  locationIds: ["loja-1"],
  modifierGroups: [],
  createdAt: "2026-01-01T00:00:00.000Z",
};
const menu: ExistingMenu = {
  categories: [{ id: "lanches", name: "Lanches" }],
  archived: [{ id: "sobremesas", name: "Sobremesas" }],
  items: [burger],
};
const plan = (rows: string[][], m: ExistingMenu = menu) =>
  planMenuImport({ rows, menu: m, orgId: "org", newId, now: NOW })!;

describe("reading the file", () => {
  it("reads CSV with ; (Excel in Portuguese), , or tab, quotes and line breaks", () => {
    expect(readCsv('Categoria;Produto;Preço\r\nLanches;"X ""Especial""";32,90\r\n')).toEqual([
      ["Categoria", "Produto", "Preço"],
      ["Lanches", 'X "Especial"', "32,90"],
    ]);
    expect(readCsv('Category,Product,Price\nBurgers,"Fries, large",4.50')).toEqual([
      ["Category", "Product", "Price"],
      ["Burgers", "Fries, large", "4.50"],
    ]);
    expect(readCsv("a\tb\n1\t2")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
    expect(readCsv('a;b\n"linha\ndois";x')[1]).toEqual(["linha\ndois", "x"]);
  });

  it("decodes UTF-8 with BOM and old Windows-1252 files", () => {
    expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x50, 0xc3, 0xa3, 0x6f]))).toBe("Pão");
    expect(decodeText(new Uint8Array([0x50, 0xe3, 0x6f]))).toBe("Pão");
  });

  it("reads the first sheet of an .xlsx (shared and inline strings, numbers)", () => {
    const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
    const file = zipSync({
      "xl/workbook.xml": strToU8(
        `<workbook ${NS} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Cardápio" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      ),
      "xl/_rels/workbook.xml.rels": strToU8(
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="x" Target="worksheets/sheet1.xml"/></Relationships>',
      ),
      "xl/sharedStrings.xml": strToU8(
        `<sst ${NS}><si><t>Categoria</t></si><si><t>Produto</t></si><si><r><t>Pre</t></r><r><t>ço</t></r></si><si><t>Bebidas</t></si></sst>`,
      ),
      "xl/worksheets/sheet1.xml": strToU8(
        `<worksheet ${NS}><sheetData>` +
          '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>' +
          '<row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2" t="inlineStr"><is><t>Suco &amp; água</t></is></c><c r="D2"><v>7.5</v></c></row>' +
          "</sheetData></worksheet>",
      ),
    });
    expect(readTable("menu.xlsx", file)).toEqual([
      ["Categoria", "Produto", "Preço"],
      ["Bebidas", "Suco & água", "", "7.5"],
    ]);
    expect(columnIndex("AB12")).toBe(27);
  });

  it("refuses other formats, empty and broken files", () => {
    const err = (f: () => unknown): string | undefined => {
      try {
        f();
        return undefined;
      } catch (e) {
        return (e as TableReadError).code;
      }
    };
    expect(err(() => readTable("menu.pdf", new Uint8Array([1])))).toBe("unsupported");
    expect(err(() => readTable("menu.csv", strToU8(" ; \n")))).toBe("empty");
    expect(err(() => readTable("menu.xlsx", strToU8("not a zip")))).toBe("unreadable");
    expect(err(() => readTable("menu.csv", new Uint8Array(3 * 1024 * 1024)))).toBe("too_large");
  });
});

describe("columns", () => {
  it("finds the header in Portuguese, English or another system's export, below a title row", () => {
    expect(
      detectColumns([["Cardápio da casa"], ["Categoria", "Produto", "Preço", "Descrição"]]),
    ).toEqual({
      headerRow: 1,
      columns: { category: 0, name: 1, price: 2, description: 3 },
    });
    expect(
      detectColumns([["Item Name", "Menu Group", "Base Price", "Modifiers"]])?.columns,
    ).toEqual({
      name: 0,
      category: 1,
      price: 2,
      modifiers: 3,
    });
    expect(detectColumns([["foo", "bar"]])).toBeNull();
  });
});

describe("plan", () => {
  it("creates new categories and products, matching names without accents or case", () => {
    const p = plan([
      ["Categoria", "Produto", "Preço", "Tempo de preparo (min)", "Disponível"],
      ["Bebidas", "Suco de laranja", "R$ 9,50", "3", "sim"],
      ["bebidas", "Água", "4", "", ""],
      ["LANCHES", "X-Salada", "1.234,50", "", "não"],
    ]);
    expect(p.counts).toEqual({ new: 3, update: 0, unchanged: 0, error: 0 });
    expect(p.newCategories).toEqual([{ id: "bebidas", name: "Bebidas" }]);
    const [suco, agua, salada] = p.rows.map((r) => r.item!);
    expect(suco).toMatchObject({
      category: "bebidas",
      priceCents: 950,
      prepTimeMinutes: 3,
      active: true,
      locationIds: [],
      createdAt: NOW,
    });
    expect(agua).toMatchObject({
      category: "bebidas",
      priceCents: 400,
      prepTimeMinutes: 10,
      active: true,
    });
    expect(salada).toMatchObject({ category: "lanches", priceCents: 123450, active: false });
  });

  it("updates the product with the same name in the same category and keeps what the sheet leaves empty", () => {
    const p = plan([
      ["Category", "Product", "Price", "Description"],
      ["lanches", "x-burguer", "32.90", ""],
    ]);
    expect(p.counts.update).toBe(1);
    expect(p.rows[0]!.item).toEqual({ ...burger, name: "x-burguer", priceCents: 3290 });
    // same values again: nothing to save
    const same = plan([
      ["Categoria", "Produto", "Preço"],
      ["Lanches", "X-Búrguer", "30,00"],
    ]);
    expect(same.counts).toEqual({ new: 0, update: 0, unchanged: 1, error: 0 });
    expect(same.rows[0]!.item).toBeUndefined();
  });

  it("explains every row it cannot save, and never creates a category only for those rows", () => {
    const p = plan([
      ["Categoria", "Produto", "Preço", "Disponível", "Adicionais", "Tempo de preparo"],
      ["", "Sem categoria", "1", "", "", ""],
      ["Pratos", "", "1", "", "", ""],
      ["Pratos", "Sem preço", "", "", "", ""],
      ["Pratos", "Preço ruim", "doze", "", "", ""],
      ["Pratos", "Disponível ruim", "1", "talvez", "", ""],
      ["Pratos", "Adicional ruim", "1", "", "sem dois pontos", ""],
      ["Pratos", "Preparo ruim", "1", "", "", "-3"],
      ["Sobremesas", "Pudim", "8", "", "", ""],
      ["Lanches", "Novo", "10", "", "", ""],
      ["lanches", "NOVO", "11", "", "", ""],
    ]);
    expect(p.rows.map((r) => r.errors)).toEqual([
      ["category_required"],
      ["name_required"],
      ["price_required"],
      ["price_invalid"],
      ["available_invalid"],
      ["modifiers_invalid"],
      ["prep_invalid"],
      ["category_archived"],
      [],
      ["duplicate_in_file"],
    ]);
    expect(p.rows.map((r) => r.line)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(p.newCategories).toEqual([]);
    expect(p.counts).toEqual({ new: 1, update: 0, unchanged: 0, error: 9 });
  });

  it("gives a new category a free id when another category already uses it", () => {
    const p = plan(
      [
        ["Categoria", "Produto", "Preço"],
        ["Bebidas", "Suco", "5"],
      ],
      { categories: [{ id: "bebidas", name: "Drinks antigos" }], archived: [], items: [] },
    );
    expect(p.newCategories).toEqual([{ id: "bebidas-2", name: "Bebidas" }]);
  });

  it("caps one import at 1000 products", () => {
    const rows = [
      ["Categoria", "Produto", "Preço"],
      ...Array.from({ length: 1005 }, (_, i) => ["A", `P${i}`, "1"]),
    ];
    const p = plan(rows);
    expect(p.rows).toHaveLength(1000);
    expect(p.truncated).toBe(true);
  });

  it("produces products the save accepts as they are (same contract as the Menu screen)", () => {
    const p = plan(templateRows("pt"), { categories: [], archived: [], items: [burger] });
    for (const r of p.rows) expect(menuItemSchema.safeParse(r.item).success, r.name).toBe(true);
  });

  it("reads the downloadable template in both languages without errors", () => {
    for (const lang of ["pt", "en"] as const) {
      const p = plan(templateRows(lang), { categories: [], archived: [], items: [] });
      expect(p.counts).toEqual({ new: 4, update: 0, unchanged: 0, error: 0 });
      expect(p.newCategories).toHaveLength(3);
    }
  });
});

describe("add-ons and availability", () => {
  it("parses groups, required choice and option prices in either format", () => {
    const g = parseModifiers(
      "Ponto*: Mal passado; Ao ponto | Extras: Bacon +4,00; Queijo + 2.50",
      "item-1",
    );
    expect(g).toEqual([
      {
        id: "item-1-g1",
        name: "Ponto",
        required: true,
        minSelections: 1,
        maxSelections: 1,
        options: [
          { id: "item-1-g1-o1", name: "Mal passado", priceCents: 0 },
          { id: "item-1-g1-o2", name: "Ao ponto", priceCents: 0 },
        ],
      },
      {
        id: "item-1-g2",
        name: "Extras",
        required: false,
        minSelections: 0,
        maxSelections: 2,
        options: [
          { id: "item-1-g2-o1", name: "Bacon", priceCents: 400 },
          { id: "item-1-g2-o2", name: "Queijo", priceCents: 250 },
        ],
      },
    ]);
    expect(parseModifiers("", "x")).toEqual([]);
    expect(parseModifiers("Grupo:", "x")).toBe("invalid");
    expect(parseModifiers("Grupo: Opção +abc", "x")).toBe("invalid");
  });

  it("reads yes/no in both languages", () => {
    expect(["Sim", "yes", "TRUE", "1", "x"].map(parseAvailable)).toEqual([
      true,
      true,
      true,
      true,
      true,
    ]);
    expect(["Não", "no", "FALSE", "0", "inativo"].map(parseAvailable)).toEqual([
      false,
      false,
      false,
      false,
      false,
    ]);
    expect(parseAvailable("")).toBeNull();
    expect(parseAvailable("talvez")).toBe("invalid");
  });
});

describe("Excel template and current menu", () => {
  const withAddOns: MenuItem = {
    ...burger,
    id: "item-combo",
    name: "Combo",
    priceCents: 4590,
    description: "",
    active: false,
    modifierGroups: [
      {
        id: "g-old",
        name: "Ponto",
        required: true,
        minSelections: 1,
        maxSelections: 1,
        options: [
          { id: "o1", name: "Mal passado", priceCents: 0 },
          { id: "o2", name: "Ao ponto", priceCents: 0 },
        ],
      },
      {
        // a limit the sheet cannot express ("up to 2"): kept on re-import
        id: "g-extras",
        name: "Extras",
        required: false,
        minSelections: 0,
        maxSelections: 2,
        options: [
          { id: "o3", name: "Bacon", priceCents: 400 },
          { id: "o4", name: "Queijo", priceCents: 350 },
          { id: "o5", name: "Ovo", priceCents: 200 },
        ],
      },
    ],
  };
  const current: ExistingMenu = { ...menu, items: [burger, withAddOns] };

  it("writes add-ons back in the sheet syntax", () => {
    expect(formatModifiers(withAddOns.modifierGroups, "pt")).toBe(
      "Ponto*: Mal passado; Ao ponto | Extras: Bacon +4,00; Queijo +3,50; Ovo +2,00",
    );
    expect(formatModifiers(withAddOns.modifierGroups, "en")).toContain("Bacon +4.00");
  });

  it("the empty template has the four sheets in the app language and imports nothing", () => {
    for (const lang of ["pt", "en"] as const) {
      const bytes = renderMenuTemplate({ lang, categories: menu.categories });
      const files = unzipSync(bytes);
      const wb = strFromU8(files["xl/workbook.xml"]!);
      const names =
        lang === "pt"
          ? ["Cardápio", "Como preencher", "Exemplo", "Categorias"]
          : ["Menu", "How to fill in", "Example", "Categories"];
      for (const n of names) expect(wb).toContain(`name="${n}"`);
      const sheet1 = strFromU8(files["xl/worksheets/sheet1.xml"]!);
      expect(sheet1).toContain("<dataValidations");
      expect(sheet1).toContain(lang === "pt" ? "&quot;sim,não&quot;" : "&quot;yes,no&quot;");
      expect(sheet1).toContain(lang === "pt" ? "'Categorias'!$A$2:$A$2" : "'Categories'!$A$2:$A$2");
      const rows = readTable("modelo.xlsx", bytes);
      expect(rows).toHaveLength(1); // only the header
      expect(plan(rows).rows).toEqual([]);
      for (const [name, f] of Object.entries(files))
        if (name.endsWith(".xml")) {
          const doc = new DOMParser().parseFromString(strFromU8(f), "application/xml");
          expect(doc.getElementsByTagName("parsererror"), name).toHaveLength(0);
        }
      saveSample(`modelo-${lang}.xlsx`, bytes);
    }
  });

  it("the downloaded current menu imports back with no change at all", () => {
    for (const lang of ["pt", "en"] as const) {
      const bytes = renderMenuTemplate({
        lang,
        categories: current.categories,
        items: current.items,
      });
      const p = plan(readTable("cardapio.xlsx", bytes), current);
      expect(p.counts).toEqual({ new: 0, update: 0, unchanged: 2, error: 0 });
      saveSample(`cardapio-atual-${lang}.xlsx`, bytes);
    }
  });

  it("an edited price in the downloaded menu becomes an update that keeps the add-on limits", () => {
    const bytes = renderMenuTemplate({
      lang: "pt",
      categories: current.categories,
      items: current.items,
    });
    const rows = readTable("cardapio.xlsx", bytes);
    const combo = rows.find((r) => r[1] === "Combo")!;
    combo[2] = "49,90";
    const p = plan(rows, current);
    expect(p.counts).toMatchObject({ update: 1, unchanged: 1 });
    const item = p.rows.find((r) => r.status === "update")!.item!;
    expect(item.priceCents).toBe(4990);
    expect(item.modifierGroups).toBe(withAddOns.modifierGroups);
  });
});

/** Sample files for a look in Excel when MENU_SAMPLE_DIR is set (never in CI). */
function saveSample(name: string, bytes: Uint8Array) {
  const dir = process.env["MENU_SAMPLE_DIR"];
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, name), bytes);
}
