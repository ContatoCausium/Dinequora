/**
 * The menu sheet the owner downloads, as an Excel workbook in the app language:
 * - "Cardápio" / "Menu" (FIRST sheet: the one the importer reads): the header, ready-formatted rows,
 *   a hint on each column when a cell is selected, a yes/no list for availability, the
 *   restaurant's categories as a list (a new name is still accepted), money format for prices;
 *   empty for the template, or filled with the current menu ("download my current menu");
 * - "Como preencher" / "How to fill in": step by step, every column explained, add-on examples
 *   and common mistakes;
 * - "Exemplo" / "Example": a filled sample to copy from;
 * - "Categorias" / "Categories": the categories already registered.
 * Written as Office Open XML and zipped with fflate (the importer reads it back with read-table).
 */
import { strToU8, zipSync } from "fflate";
import type { MenuItem, ModifierGroup } from "@/lib/menu-service";
import { colName, sheetName, xmlEscape } from "@/lib/report-export/xlsx";
import { templateRows } from "./plan";

type Lang = "pt" | "en";
const BRAND = "B5452A"; // Dinequora ember
const ROWS_READY = 300; // formatted, validated rows in an empty template

/** Add-ons back to the sheet syntax ("Ponto*: Mal passado; Ao ponto | Extras: Bacon +4,00"). */
export function formatModifiers(groups: readonly ModifierGroup[], lang: Lang): string {
  const money = (cents: number) => {
    const s = (cents / 100).toFixed(2);
    return lang === "pt" ? s.replace(".", ",") : s;
  };
  return groups
    .map(
      (g) =>
        `${g.name}${g.required ? "*" : ""}: ${g.options
          .map((o) => (o.priceCents ? `${o.name} +${money(o.priceCents)}` : o.name))
          .join("; ")}`,
    )
    .join(" | ");
}

const WORDS = {
  pt: {
    sheetMenu: "Cardápio",
    sheetHelp: "Como preencher",
    sheetExample: "Exemplo",
    sheetCategories: "Categorias",
    yes: "sim",
    no: "não",
    helpTitle: "Como preencher o cardápio para importar no Dinequora",
    helpIntro:
      "Preencha a aba Cardápio (a primeira) com um produto por linha. Depois, no Dinequora, vá em Cardápio e Produtos › Importar planilha e envie este arquivo. Você revisa tudo antes de gravar.",
    steps: [
      "1. Na aba Cardápio, escreva um produto por linha, a partir da linha 2. Não mude os nomes das colunas.",
      "2. Categoria, Produto e Preço são obrigatórios. O resto pode ficar em branco.",
      "3. Use os mesmos nomes de categoria da aba Categorias. Um nome novo cria uma categoria nova.",
      "4. Salve o arquivo (.xlsx) e envie em Importar planilha. A primeira aba é a que é lida.",
      "5. Na revisão, cada linha aparece como Novo, Atualizar, Sem mudança ou Com erro, com o motivo. Só depois você confirma.",
    ],
    columnsTitle: "Colunas",
    tableHead: ["Coluna", "Obrigatória?", "O que colocar", "Exemplo"],
    required: "Sim",
    optional: "Não",
    modifiersTitle: "Adicionais: como escrever",
    modifiersRules: [
      "Cada grupo: nome do grupo, dois-pontos e as opções separadas por ponto e vírgula.",
      "Vários grupos: separe com uma barra vertical ( | ).",
      "Opção com preço: escreva + e o valor depois do nome da opção.",
      "Escolha obrigatória: coloque * logo depois do nome do grupo. O cliente escolhe exatamente uma opção.",
      "Sem *: o grupo é opcional e o cliente pode escolher quantas opções quiser.",
    ],
    modifierExamples: [
      ["Ponto da carne (obrigatório, uma opção)", "Ponto*: Mal passado; Ao ponto; Bem passado"],
      ["Extras com preço (opcional)", "Extras: Bacon +4,00; Queijo extra +3,50; Ovo +2,00"],
      ["Os dois juntos", "Ponto*: Mal passado; Ao ponto | Extras: Bacon +4,00"],
      ["Bebida (obrigatório)", "Sabor*: Cola; Guaraná; Limão"],
      ["Tamanho com preço diferente", "Tamanho*: Pequeno; Médio +3,00; Grande +6,00"],
    ],
    updateTitle: "Produto que já existe",
    updateRules: [
      "Um produto com o mesmo nome na mesma categoria é ATUALIZADO, não duplicado (acentos e maiúsculas não contam).",
      "Foto, unidades e histórico de vendas continuam como estão.",
      "Célula vazia mantém o valor atual. Para mudar só o preço, preencha Categoria, Produto e Preço.",
      "Importar a mesma planilha de novo não muda nada.",
    ],
    mistakesTitle: "Erros comuns",
    mistakes: [
      'Preço com texto (ex.: "doze reais"): use só o número, 12,00 ou 12.00.',
      "Disponível com outro valor: use sim ou não.",
      "Adicionais sem os dois-pontos depois do nome do grupo.",
      "Categoria arquivada no Dinequora: reative em Gerenciar Categorias antes de importar.",
      "O mesmo produto duas vezes na planilha: só a primeira linha vale.",
      "Mais de 1000 produtos: divida em mais de um arquivo.",
    ],
    columns: [
      ["Categoria", true, "Grupo do cardápio onde o produto aparece.", "Lanches"],
      ["Produto", true, "Nome do produto como o cliente vê (até 160 caracteres).", "X-Burger"],
      ["Preço", true, "Preço de venda. Pode usar vírgula ou ponto.", "32,90"],
      [
        "Descrição",
        false,
        "Texto curto mostrado no cardápio.",
        "Pão, carne 180 g, queijo e salada",
      ],
      ["Tempo de preparo (min)", false, "Minutos para preparar (0 a 600). Em branco: 10.", "15"],
      ["Disponível", false, "sim ou não. Em branco: sim.", "sim"],
      [
        "Adicionais",
        false,
        'Grupos de opções. Veja "Adicionais: como escrever" abaixo.',
        "Ponto*: Mal passado; Ao ponto",
      ],
    ] as [string, boolean, string, string][],
    prompts: [
      "Obrigatório. Use um nome da aba Categorias ou escreva um novo (será criado).",
      "Obrigatório. Nome do produto (até 160 caracteres).",
      "Obrigatório. Preço de venda, ex.: 32,90",
      "Opcional. Texto curto que aparece no cardápio.",
      "Opcional. Minutos de preparo (0 a 600). Em branco: 10.",
      "Opcional. sim ou não. Em branco: sim.",
      "Opcional. Ex.: Ponto*: Mal passado; Ao ponto | Extras: Bacon +4,00  (* = escolha obrigatória)",
    ],
    priceError: "Use um número maior ou igual a zero, ex.: 32,90",
    prepError: "Use minutos inteiros de 0 a 600.",
    newCategory:
      "Categoria nova: ela será criada na importação. Para usar uma existente, escolha na lista.",
    categoriesHead: "Categorias cadastradas",
    noCategories: "Nenhuma categoria cadastrada ainda: as categorias da planilha serão criadas.",
  },
  en: {
    sheetMenu: "Menu",
    sheetHelp: "How to fill in",
    sheetExample: "Example",
    sheetCategories: "Categories",
    yes: "yes",
    no: "no",
    helpTitle: "How to fill in the menu to import into Dinequora",
    helpIntro:
      "Fill in the Menu sheet (the first one) with one product per row. Then, in Dinequora, go to Menu & Products › Import sheet and upload this file. You review everything before it is saved.",
    steps: [
      "1. In the Menu sheet, write one product per row, starting on row 2. Do not rename the columns.",
      "2. Category, Product and Price are required. Everything else may be left blank.",
      "3. Use the category names from the Categories sheet. A new name creates a new category.",
      "4. Save the file (.xlsx) and upload it in Import sheet. The first sheet is the one that is read.",
      "5. In the review, each row shows as New, Update, No change or Error, with the reason. Only then do you confirm.",
    ],
    columnsTitle: "Columns",
    tableHead: ["Column", "Required?", "What to enter", "Example"],
    required: "Yes",
    optional: "No",
    modifiersTitle: "Add-ons: how to write them",
    modifiersRules: [
      "Each group: the group name, a colon and the options separated by semicolons.",
      "Several groups: separate them with a vertical bar ( | ).",
      "Option with a price: write + and the amount after the option name.",
      "Required choice: put * right after the group name. The guest picks exactly one option.",
      "Without *: the group is optional and the guest may pick any number of options.",
    ],
    modifierExamples: [
      ["Doneness (required, one option)", "Doneness*: Rare; Medium; Well done"],
      ["Paid extras (optional)", "Extras: Bacon +2.00; Extra cheese +1.50; Egg +1.00"],
      ["Both together", "Doneness*: Rare; Medium | Extras: Bacon +2.00"],
      ["Drink (required)", "Flavor*: Cola; Lemon-lime; Orange"],
      ["Size with different prices", "Size*: Small; Medium +1.00; Large +2.00"],
    ],
    updateTitle: "Products that already exist",
    updateRules: [
      "A product with the same name in the same category is UPDATED, not duplicated (accents and capitals do not count).",
      "Photo, locations and sales history are kept.",
      "An empty cell keeps the current value. To change only the price, fill in Category, Product and Price.",
      "Importing the same sheet again changes nothing.",
    ],
    mistakesTitle: "Common mistakes",
    mistakes: [
      'Price written as text (e.g. "twelve"): use only the number, 12.00 or 12,00.',
      "Available with another value: use yes or no.",
      "Add-ons without the colon after the group name.",
      "Category archived in Dinequora: reactivate it in Manage Categories before importing.",
      "The same product twice in the sheet: only the first row counts.",
      "More than 1000 products: split them into more than one file.",
    ],
    columns: [
      ["Category", true, "Menu section where the product appears.", "Burgers"],
      ["Product", true, "Product name as guests see it (up to 160 characters).", "Cheeseburger"],
      ["Price", true, "Sale price. A decimal point or comma both work.", "12.90"],
      [
        "Description",
        false,
        "Short text shown on the menu.",
        "Bun, 6 oz patty, cheese and lettuce",
      ],
      ["Prep time (min)", false, "Minutes to prepare (0 to 600). Blank: 10.", "15"],
      ["Available", false, "yes or no. Blank: yes.", "yes"],
      [
        "Add-ons",
        false,
        'Option groups. See "Add-ons: how to write them" below.',
        "Doneness*: Rare; Medium",
      ],
    ] as [string, boolean, string, string][],
    prompts: [
      "Required. Pick a name from the Categories sheet or type a new one (it will be created).",
      "Required. Product name (up to 160 characters).",
      "Required. Sale price, e.g. 12.90",
      "Optional. Short text shown on the menu.",
      "Optional. Prep minutes (0 to 600). Blank: 10.",
      "Optional. yes or no. Blank: yes.",
      "Optional. E.g. Doneness*: Rare; Medium | Extras: Bacon +2.00  (* = required choice)",
    ],
    priceError: "Use a number of zero or more, e.g. 12.90",
    prepError: "Use whole minutes from 0 to 600.",
    newCategory:
      "New category: it will be created when you import. To use an existing one, pick it from the list.",
    categoriesHead: "Registered categories",
    noCategories: "No categories yet: the categories in the sheet will be created.",
  },
} as const;

// ------------------------------------------------------------------ cells and styles

type Cell = { s: number; text?: string; num?: number };
/** cellXfs indexes in stylesXml(). */
const S = {
  base: 0,
  header: 1,
  headerOptional: 2,
  text: 3,
  money: 4,
  int: 5,
  title: 6,
  section: 7,
  wrap: 8,
  tableHead: 9,
  tableCell: 10,
  code: 11,
  muted: 12,
} as const;

function stylesXml(lang: Lang) {
  const moneyFmt = lang === "pt" ? "#,##0.00" : "#,##0.00";
  const font = (o: { sz?: number; b?: boolean; i?: boolean; color?: string; name?: string }) =>
    `<font>${o.b ? "<b/>" : ""}${o.i ? "<i/>" : ""}<sz val="${o.sz ?? 11}"/><color rgb="${o.color ?? "FF1F2328"}"/><name val="${o.name ?? "Calibri"}"/><family val="${o.name ? 3 : 2}"/></font>`;
  const fonts = [
    font({}), // 0
    font({ b: true, color: "FFFFFFFF" }), // 1 header
    font({ sz: 16, b: true, color: `FF${BRAND}` }), // 2 title
    font({ sz: 12, b: true }), // 3 section
    font({ b: true }), // 4 bold
    font({ name: "Consolas", sz: 10 }), // 5 code
    font({ sz: 10, color: "FF6B7280" }), // 6 muted
  ];
  const solid = (rgb: string) =>
    `<fill><patternFill patternType="solid"><fgColor rgb="${rgb}"/><bgColor indexed="64"/></patternFill></fill>`;
  const fills = [
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>',
    solid(`FF${BRAND}`), // 2 required header
    solid("FF6B7280"), // 3 optional header
    solid("FFF3F4F6"), // 4 table head
  ];
  const side = (n: string) => `<${n} style="thin"><color rgb="FFD1D5DB"/></${n}>`;
  const borders = [
    "<border><left/><right/><top/><bottom/><diagonal/></border>",
    `<border>${side("left")}${side("right")}${side("top")}${side("bottom")}<diagonal/></border>`,
  ];
  const xf = (o: {
    fmt?: number;
    font?: number;
    fill?: number;
    border?: number;
    wrap?: boolean;
    h?: string;
    v?: string;
  }) =>
    `<xf numFmtId="${o.fmt ?? 0}" fontId="${o.font ?? 0}" fillId="${o.fill ?? 0}" borderId="${o.border ?? 0}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">` +
    `<alignment vertical="${o.v ?? "center"}"${o.h ? ` horizontal="${o.h}"` : ""}${o.wrap ? ' wrapText="1"' : ""}/></xf>`;
  const xfs = [
    xf({}), // base
    xf({ font: 1, fill: 2, border: 1, wrap: true }), // header (required)
    xf({ font: 1, fill: 3, border: 1, wrap: true }), // header (optional)
    xf({ border: 1 }), // text
    xf({ fmt: 164, border: 1 }), // money
    xf({ fmt: 1, border: 1, h: "center" }), // int
    xf({ font: 2 }), // title
    xf({ font: 3 }), // section
    xf({ wrap: true, v: "top" }), // wrap
    xf({ font: 4, fill: 4, border: 1, wrap: true }), // table head
    xf({ border: 1, wrap: true, v: "top" }), // table cell
    xf({ font: 5, border: 1, wrap: true, v: "top" }), // code
    xf({ font: 6, wrap: true, v: "top" }), // muted
  ];
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<numFmts count="1"><numFmt numFmtId="164" formatCode="${moneyFmt}"/></numFmts>` +
    `<fonts count="${fonts.length}">${fonts.join("")}</fonts>` +
    `<fills count="${fills.length}">${fills.join("")}</fills>` +
    `<borders count="${borders.length}">${borders.join("")}</borders>` +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    `<cellXfs count="${xfs.length}">${xfs.join("")}</cellXfs>` +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
    "</styleSheet>"
  );
}

class Sheet {
  readonly rows = new Map<number, Map<number, Cell>>();
  readonly heights = new Map<number, number>();
  readonly merges: string[] = [];
  validations: string[] = [];
  freeze = false;
  constructor(
    readonly name: string,
    readonly widths: number[],
  ) {}
  put(c: number, r: number, cell: Cell) {
    if (!this.rows.has(r)) this.rows.set(r, new Map());
    this.rows.get(r)!.set(c, cell);
  }
  text(c: number, r: number, text: string, s: number = S.text) {
    this.put(c, r, { s, text });
  }
  get quoted() {
    return `'${this.name.replace(/'/g, "''")}'`;
  }
}

function sheetXml(sh: Sheet, selected: boolean) {
  const rows = [...sh.rows.keys()].sort((a, b) => a - b);
  const data = rows
    .map((r) => {
      const cells = [...sh.rows.get(r)!.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([c, cell]) => {
          const at = `r="${colName(c)}${r + 1}" s="${cell.s}"`;
          if (cell.text !== undefined)
            return `<c ${at} t="inlineStr"><is><t xml:space="preserve">${xmlEscape(cell.text)}</t></is></c>`;
          if (cell.num !== undefined) return `<c ${at}><v>${cell.num}</v></c>`;
          return `<c ${at}/>`;
        })
        .join("");
      const h = sh.heights.get(r);
      return `<row r="${r + 1}"${h ? ` ht="${h}" customHeight="1"` : ""}>${cells}</row>`;
    })
    .join("");
  const pane = sh.freeze
    ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/>'
    : "";
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' +
    `<sheetViews><sheetView workbookViewId="0"${selected ? ' tabSelected="1"' : ""}${sh.freeze ? "" : ' showGridLines="0"'}>${pane}</sheetView></sheetViews>` +
    '<sheetFormatPr defaultRowHeight="18"/>' +
    `<cols>${sh.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>` +
    `<sheetData>${data}</sheetData>` +
    (sh.merges.length
      ? `<mergeCells count="${sh.merges.length}">${sh.merges.map((m) => `<mergeCell ref="${m}"/>`).join("")}</mergeCells>`
      : "") +
    (sh.validations.length
      ? `<dataValidations count="${sh.validations.length}">${sh.validations.join("")}</dataValidations>`
      : "") +
    '<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/>' +
    '<pageSetup orientation="landscape" fitToWidth="1" fitToHeight="0"/>' +
    "</worksheet>"
  );
}

/** Excel caps the input-message title at 32 characters and the text at 255. */
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function validation(o: {
  sqref: string;
  type?: "list" | "decimal" | "whole";
  formula1?: string;
  formula2?: string;
  operator?: string;
  title: string;
  prompt: string;
  error?: string;
  errorStyle?: "stop" | "information";
}) {
  const attrs = [
    o.type ? `type="${o.type}"` : "",
    o.operator ? `operator="${o.operator}"` : "",
    o.errorStyle && o.errorStyle !== "stop" ? `errorStyle="${o.errorStyle}"` : "",
    'allowBlank="1"',
    'showInputMessage="1"',
    o.type ? 'showErrorMessage="1"' : "",
    `promptTitle="${xmlEscape(clip(o.title, 32))}"`,
    `prompt="${xmlEscape(clip(o.prompt, 255))}"`,
    o.error
      ? `errorTitle="${xmlEscape(clip(o.title, 32))}" error="${xmlEscape(clip(o.error, 255))}"`
      : "",
    `sqref="${o.sqref}"`,
  ]
    .filter(Boolean)
    .join(" ");
  const f1 = o.formula1 !== undefined ? `<formula1>${xmlEscape(o.formula1)}</formula1>` : "";
  const f2 = o.formula2 !== undefined ? `<formula2>${xmlEscape(o.formula2)}</formula2>` : "";
  return `<dataValidation ${attrs}>${f1}${f2}</dataValidation>`;
}

// ------------------------------------------------------------------ workbook

export function renderMenuTemplate(input: {
  lang: Lang;
  categories: readonly { id: string; name: string }[];
  /** The current menu, to download it filled in; omit for the empty template. */
  items?: readonly MenuItem[];
}): Uint8Array {
  const { lang } = input;
  const w = WORDS[lang];
  const header = templateRows(lang)[0]!;
  const catNames = [...new Set(input.categories.map((c) => c.name))].sort((a, b) =>
    a.localeCompare(b, lang === "pt" ? "pt-BR" : "en-US"),
  );
  const catName = new Map(input.categories.map((c) => [c.id, c.name]));
  const widths = [22, 30, 12, 44, 14, 12, 70];

  // 1. Menu (read by the importer)
  const menu = new Sheet(sheetName(w.sheetMenu), widths);
  menu.freeze = true;
  menu.heights.set(0, 32);
  header.forEach((h, c) => menu.text(c, 0, h, c < 3 ? S.header : S.headerOptional));
  const items = [...(input.items ?? [])].sort(
    (a, b) =>
      (catName.get(a.category) ?? "").localeCompare(catName.get(b.category) ?? "") ||
      a.name.localeCompare(b.name),
  );
  const filled = items.map((p) => [
    catName.get(p.category) ?? "",
    p.name,
    p.priceCents,
    p.description,
    p.prepTimeMinutes,
    p.active ? w.yes : w.no,
    formatModifiers(p.modifierGroups, lang),
  ]);
  const last = Math.max(ROWS_READY, filled.length + 50);
  for (let r = 1; r <= last; r++) {
    const row = filled[r - 1];
    menu.put(0, r, row ? { s: S.text, text: String(row[0]) } : { s: S.text });
    menu.put(1, r, row ? { s: S.text, text: String(row[1]) } : { s: S.text });
    menu.put(2, r, row ? { s: S.money, num: Number(row[2]) / 100 } : { s: S.money });
    menu.put(3, r, row && row[3] ? { s: S.text, text: String(row[3]) } : { s: S.text });
    menu.put(4, r, row ? { s: S.int, num: Number(row[4]) } : { s: S.int });
    menu.put(5, r, row ? { s: S.text, text: String(row[5]) } : { s: S.text });
    menu.put(6, r, row && row[6] ? { s: S.text, text: String(row[6]) } : { s: S.text });
  }
  const range = (c: number) => `${colName(c)}2:${colName(c)}${last + 1}`;
  const cats = new Sheet(sheetName(w.sheetCategories), [40]);
  menu.validations = [
    catNames.length
      ? validation({
          sqref: range(0),
          type: "list",
          formula1: `${cats.quoted}!$A$2:$A$${catNames.length + 1}`,
          title: header[0]!,
          prompt: w.prompts[0],
          error: w.newCategory,
          errorStyle: "information",
        })
      : validation({ sqref: range(0), title: header[0]!, prompt: w.prompts[0] }),
    validation({ sqref: range(1), title: header[1]!, prompt: w.prompts[1] }),
    validation({
      sqref: range(2),
      type: "decimal",
      operator: "greaterThanOrEqual",
      formula1: "0",
      title: header[2]!,
      prompt: w.prompts[2],
      error: w.priceError,
    }),
    validation({ sqref: range(3), title: header[3]!, prompt: w.prompts[3] }),
    validation({
      sqref: range(4),
      type: "whole",
      operator: "between",
      formula1: "0",
      formula2: "600",
      title: header[4]!,
      prompt: w.prompts[4],
      error: w.prepError,
    }),
    validation({
      sqref: range(5),
      type: "list",
      formula1: `"${w.yes},${w.no}"`,
      title: header[5]!,
      prompt: w.prompts[5],
      error: w.prompts[5],
    }),
    validation({ sqref: range(6), title: header[6]!, prompt: w.prompts[6] }),
  ];

  // 2. How to fill in
  const help = new Sheet(sheetName(w.sheetHelp), [26, 14, 52, 46]);
  let r = 0;
  /** A paragraph across the four columns; Excel does not grow merged rows, so the height is set. */
  const para = (text: string) => {
    help.text(0, r, text, S.wrap);
    help.merges.push(`A${r + 1}:D${r + 1}`);
    help.heights.set(r, 15 * Math.max(1, Math.ceil(text.length / 120)) + 5);
    r += 1;
  };
  const section = (title: string) => {
    r += 1;
    help.text(0, r, title, S.section);
    help.heights.set(r, 22);
    r += 1;
  };
  help.text(0, r, w.helpTitle, S.title);
  help.heights.set(r, 28);
  r += 1;
  para(w.helpIntro);
  r += 1;
  for (const step of w.steps) para(step);
  section(w.columnsTitle);
  w.tableHead.forEach((h, c) => help.text(c, r, h, S.tableHead));
  r += 1;
  for (const [name, req, what, ex] of w.columns) {
    help.text(0, r, name, S.tableCell);
    help.text(1, r, req ? w.required : w.optional, S.tableCell);
    help.text(2, r, what, S.tableCell);
    help.text(3, r, ex, S.code);
    help.heights.set(r, 32);
    r += 1;
  }
  section(w.modifiersTitle);
  for (const rule of w.modifiersRules) para(`• ${rule}`);
  r += 1;
  for (const [label, ex] of w.modifierExamples) {
    help.text(0, r, label, S.tableCell);
    help.merges.push(`A${r + 1}:B${r + 1}`);
    help.text(1, r, "", S.tableCell);
    help.text(2, r, ex, S.code);
    help.merges.push(`C${r + 1}:D${r + 1}`);
    help.text(3, r, "", S.code);
    help.heights.set(r, 22);
    r += 1;
  }
  section(w.updateTitle);
  for (const rule of w.updateRules) para(`• ${rule}`);
  section(w.mistakesTitle);
  for (const m of w.mistakes) para(`• ${m}`);

  // 3. Example
  const example = new Sheet(sheetName(w.sheetExample), widths);
  example.freeze = true;
  example.heights.set(0, 32);
  templateRows(lang).forEach((row, i) =>
    row.forEach((v, c) => {
      if (i === 0) return example.text(c, 0, v, c < 3 ? S.header : S.headerOptional);
      if (c === 2) return example.put(c, i, { s: S.money, num: Number(v.replace(",", ".")) });
      if (c === 4) return example.put(c, i, { s: S.int, num: Number(v) });
      example.text(c, i, v);
    }),
  );

  // 4. Categories
  cats.text(0, 0, w.categoriesHead, S.header);
  cats.heights.set(0, 24);
  if (catNames.length) catNames.forEach((n, i) => cats.text(0, i + 1, n));
  else cats.text(0, 1, w.noCategories, S.muted);

  const sheets = [menu, help, example, cats];
  // the empty template opens on the instructions; a downloaded menu opens on the menu itself
  const active = input.items?.length ? 0 : 1;
  return zipWorkbook(sheets, active, lang);
}

function zipWorkbook(sheets: Sheet[], active: number, lang: Lang): Uint8Array {
  const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const files: Record<string, Uint8Array> = {};
  sheets.forEach(
    (sh, i) => (files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(sh, i === active))),
  );
  files["xl/workbook.xml"] = strToU8(
    XML +
      `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><bookViews><workbookView activeTab="${active}"/></bookViews><sheets>` +
      sheets
        .map(
          (sh, i) => `<sheet name="${xmlEscape(sh.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`,
        )
        .join("") +
      "</sheets></workbook>",
  );
  files["xl/_rels/workbook.xml.rels"] = strToU8(
    XML +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      sheets
        .map(
          (_, i) =>
            `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
        )
        .join("") +
      `<Relationship Id="rId${sheets.length + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
  );
  files["xl/styles.xml"] = strToU8(stylesXml(lang));
  files["_rels/.rels"] = strToU8(
    XML +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      `<Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  );
  files["[Content_Types].xml"] = strToU8(
    XML +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      sheets
        .map(
          (_, i) =>
            `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
        )
        .join("") +
      "</Types>",
  );
  return zipSync(files, { level: 6 });
}
