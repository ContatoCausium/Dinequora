/**
 * Menu import (migration from another system): turns the rows of an uploaded sheet into a plan the
 * owner reviews before anything is saved. Pure; the writes go through the same save_operational_menu
 * RPC as the Menu screen, which stays the authority (permissions, store scope, category rules).
 *
 * One row per product. Columns are recognized by their header in Portuguese or English (and the
 * usual names of other systems' exports). Rules:
 * - category and product name are required; the price is read in either decimal format
 *   ("12,50", "12.50", "$ 1,234.50", "R$ 1.234,50");
 * - a category that does not exist yet is created (same name rules as the screen: accents, case and
 *   punctuation ignored); one that is ARCHIVED is not touched: the row asks to reactivate it first;
 * - a product with the same name in the same category is UPDATED (its photo, notes, stores and
 *   history are kept; an empty cell keeps the current value); otherwise it is created;
 * - the same product twice in the sheet is refused on the second row;
 * - add-ons: "Group: Option +price; Option | Other group*: ..." ("*" = required, choose one).
 */
import { parseMoneyInput } from "@/lib/money";
import { categoryIdFromName, categoryKey, uniqueCategoryId } from "@/lib/menu-categories";
import type { MenuItem, ModifierGroup } from "@/lib/menu-service";
import type { TableRows } from "./read-table";

export const MAX_IMPORT_ROWS = 1000;
const NAME_MAX = 160;

export type ImportField =
  "category" | "name" | "price" | "description" | "prepTime" | "available" | "modifiers";

/** Header words per field (compared without accents, case or punctuation). */
const HEADERS: Record<ImportField, string[]> = {
  category: [
    "categoria",
    "category",
    "grupo",
    "menu group",
    "menu category",
    "secao",
    "section",
    "departamento",
    "department",
  ],
  name: [
    "produto",
    "nome",
    "nome do produto",
    "item",
    "item name",
    "name",
    "product",
    "product name",
    "prato",
  ],
  price: [
    "preco",
    "preco de venda",
    "valor",
    "price",
    "item price",
    "base price",
    "sale price",
    "unit price",
  ],
  description: ["descricao", "description", "item description", "detalhes", "details"],
  prepTime: [
    "tempo de preparo",
    "tempo de preparo min",
    "preparo",
    "preparo min",
    "prep time",
    "prep time min",
    "preparation time",
  ],
  available: [
    "disponivel",
    "ativo",
    "available",
    "active",
    "status",
    "visivel",
    "visible",
    "in stock",
  ],
  modifiers: [
    "adicionais",
    "opcoes",
    "complementos",
    "modificadores",
    "modifiers",
    "add ons",
    "addons",
    "options",
    "modifier groups",
  ],
};

const norm = (s: string) => categoryKey(s).replace(/-/g, " ");

export type ColumnMap = Partial<Record<ImportField, number>>;

/** Finds the header row (within the first 10 rows) and which column holds each field. */
export function detectColumns(rows: TableRows): { headerRow: number; columns: ColumnMap } | null {
  for (let r = 0; r < Math.min(rows.length, 10); r++) {
    const columns: ColumnMap = {};
    rows[r]!.forEach((cell, c) => {
      const key = norm(cell);
      for (const field of Object.keys(HEADERS) as ImportField[])
        if (columns[field] === undefined && HEADERS[field].includes(key)) columns[field] = c;
    });
    if (columns.category !== undefined && columns.name !== undefined && columns.price !== undefined)
      return { headerRow: r, columns };
  }
  return null;
}

export type RowError =
  | "category_required"
  | "name_required"
  | "name_too_long"
  | "price_required"
  | "price_invalid"
  | "prep_invalid"
  | "available_invalid"
  | "modifiers_invalid"
  | "duplicate_in_file"
  | "category_archived";

export type RowPlan = {
  /** Line number in the sheet (1 = first line), to point the owner at it. */
  line: number;
  status: "new" | "update" | "unchanged" | "error";
  errors: RowError[];
  categoryName: string;
  name: string;
  priceCents: number | null;
  /** The product to save (new or updated); absent when unchanged or with errors. */
  item?: MenuItem;
};

export type CategoryPlan = { id: string; name: string };

export type ImportPlan = {
  rows: RowPlan[];
  /** Categories that will be created, in sheet order. */
  newCategories: CategoryPlan[];
  counts: { new: number; update: number; unchanged: number; error: number };
  /** Rows beyond MAX_IMPORT_ROWS were left out. */
  truncated: boolean;
};

export type ExistingMenu = {
  categories: readonly { id: string; name: string }[];
  archived: readonly { id: string; name: string }[];
  items: readonly MenuItem[];
};

const YES = new Set([
  "sim",
  "s",
  "yes",
  "y",
  "true",
  "1",
  "ativo",
  "active",
  "disponivel",
  "available",
  "x",
  "verdadeiro",
]);
const NO = new Set([
  "nao",
  "n",
  "no",
  "false",
  "0",
  "inativo",
  "inactive",
  "indisponivel",
  "unavailable",
  "falso",
]);

export function parseAvailable(text: string): boolean | null | "invalid" {
  const k = norm(text);
  if (!k) return null;
  if (YES.has(k)) return true;
  if (NO.has(k)) return false;
  return "invalid";
}

/**
 * "Ponto*: Mal passado; Ao ponto | Extras: Bacon +3,00; Queijo +2,50". Groups split by "|", the
 * name before ":", options split by ";", an optional "+price" at the end of an option. A group
 * name ending in "*" is required (exactly one choice); otherwise any number of options, none
 * required. Ids are stable per product, group and option, so importing the same sheet again does
 * not create new add-ons.
 */
export function parseModifiers(text: string, productId: string): ModifierGroup[] | "invalid" {
  const t = text.trim();
  if (!t) return [];
  const groups: ModifierGroup[] = [];
  for (const [gi, raw] of t.split("|").entries()) {
    const part = raw.trim();
    if (!part) continue;
    const colon = part.indexOf(":");
    if (colon <= 0) return "invalid";
    let name = part.slice(0, colon).trim();
    const required = name.endsWith("*");
    if (required) name = name.slice(0, -1).trim();
    if (!name) return "invalid";
    const options = [];
    for (const [oi, o] of part
      .slice(colon + 1)
      .split(";")
      .entries()) {
      const opt = o.trim();
      if (!opt) continue;
      const m = /^(.*?)\s*\+\s*(.+)$/.exec(opt);
      const optName = (m ? m[1]! : opt).trim();
      const cents = m ? parseMoneyInput(m[2]!.trim()) : 0;
      if (!optName || cents === null) return "invalid";
      options.push({ id: `${productId}-g${gi + 1}-o${oi + 1}`, name: optName, priceCents: cents });
    }
    if (!options.length) return "invalid";
    groups.push({
      id: `${productId}-g${gi + 1}`,
      name,
      required,
      minSelections: required ? 1 : 0,
      maxSelections: required ? 1 : options.length,
      options,
    });
  }
  return groups;
}

/**
 * Same add-ons as far as a sheet can say (group names, required or not, option names and prices).
 * The finer limits set on the screen (e.g. "up to 2") are kept when the sheet repeats the same
 * add-ons, so exporting the menu and importing it back changes nothing.
 */
export const sameGroups = (a: ModifierGroup[], b: ModifierGroup[]) => {
  const shape = (g: ModifierGroup[]) =>
    JSON.stringify(
      g.map((x) => [x.name, x.required, x.options.map((o) => [o.name, o.priceCents])]),
    );
  return shape(a) === shape(b);
};

export function planMenuImport(input: {
  rows: TableRows;
  menu: ExistingMenu;
  orgId: string;
  /** New product ids (fixed for the plan, so a retry saves the same product, never a second one). */
  newId: () => string;
  now?: string;
}): ImportPlan | null {
  const found = detectColumns(input.rows);
  if (!found) return null;
  const { headerRow, columns } = found;
  const cell = (row: string[], f: ImportField) =>
    columns[f] === undefined ? undefined : (row[columns[f]!] ?? "").trim();

  const body = input.rows.slice(headerRow + 1);
  const truncated = body.length > MAX_IMPORT_ROWS;
  const active = new Map(input.menu.categories.map((c) => [categoryKey(c.name) || c.name, c]));
  const archived = new Map(input.menu.archived.map((c) => [categoryKey(c.name) || c.name, c]));
  const taken = [...input.menu.categories, ...input.menu.archived].map((c) => c.id);
  const created = new Map<string, CategoryPlan>();
  const seen = new Set<string>();
  const now = input.now ?? new Date().toISOString();

  const rows: RowPlan[] = body.slice(0, MAX_IMPORT_ROWS).map((row, i) => {
    const line = headerRow + 2 + i;
    const errors: RowError[] = [];
    const categoryName = cell(row, "category") ?? "";
    const name = cell(row, "name") ?? "";
    const priceText = cell(row, "price") ?? "";
    if (!categoryName) errors.push("category_required");
    if (!name) errors.push("name_required");
    else if (name.length > NAME_MAX) errors.push("name_too_long");
    const priceCents = priceText ? parseMoneyInput(priceText) : null;
    if (!priceText) errors.push("price_required");
    else if (priceCents === null) errors.push("price_invalid");

    const prepText = cell(row, "prepTime") ?? "";
    const prep = prepText ? Number(prepText.replace(",", ".")) : null;
    if (prep !== null && (!Number.isFinite(prep) || prep < 0 || prep > 600))
      errors.push("prep_invalid");
    const available = parseAvailable(cell(row, "available") ?? "");
    if (available === "invalid") errors.push("available_invalid");

    // category: existing active, archived (refused), or a new one shared by the next rows
    const ckey = categoryKey(categoryName) || categoryName.toLowerCase();
    let categoryId: string | undefined;
    if (categoryName) {
      const existing = active.get(ckey);
      if (existing) categoryId = existing.id;
      else if (archived.has(ckey)) errors.push("category_archived");
      else {
        let plan = created.get(ckey);
        if (!plan && errors.length === 0) {
          const id = uniqueCategoryId(
            categoryIdFromName(categoryName, () => `cat-${created.size + 1}`),
            [...taken, ...[...created.values()].map((c) => c.id)],
          );
          plan = { id, name: categoryName };
          created.set(ckey, plan);
        }
        categoryId = plan?.id;
      }
    }

    const pkey = `${ckey}|${categoryKey(name) || name.toLowerCase()}`;
    if (name && categoryName) {
      if (seen.has(pkey)) errors.push("duplicate_in_file");
      seen.add(pkey);
    }
    const current = categoryId
      ? input.menu.items.find(
          (p) =>
            p.category === categoryId &&
            (categoryKey(p.name) || p.name.toLowerCase()) ===
              (categoryKey(name) || name.toLowerCase()),
        )
      : undefined;
    const productId = current?.id ?? input.newId();
    const modifiersText = cell(row, "modifiers") ?? "";
    const modifiers = parseModifiers(modifiersText, productId);
    if (modifiers === "invalid") errors.push("modifiers_invalid");

    const base = { line, categoryName, name, priceCents };
    if (
      errors.length ||
      !categoryId ||
      priceCents === null ||
      modifiers === "invalid" ||
      available === "invalid"
    )
      return { ...base, status: "error" as const, errors };

    const description = cell(row, "description");
    const item: MenuItem = current
      ? {
          ...current,
          name,
          priceCents,
          description: description || current.description,
          prepTimeMinutes: prep === null ? current.prepTimeMinutes : Math.round(prep),
          active: available === null ? current.active : available,
          modifierGroups:
            modifiersText && !sameGroups(current.modifierGroups, modifiers)
              ? modifiers
              : current.modifierGroups,
        }
      : {
          id: productId,
          orgId: input.orgId,
          name,
          description: description ?? "",
          category: categoryId,
          priceCents,
          prepTimeMinutes: prep === null ? 10 : Math.round(prep),
          active: available === null ? true : available,
          // owners import: sold in every store (empty list), as a new product made by an owner
          locationIds: [],
          modifierGroups: modifiers,
          createdAt: now,
        };
    if (current) {
      delete (item as { otherStoreCount?: number }).otherStoreCount;
      const unchanged =
        current.name === item.name &&
        current.priceCents === item.priceCents &&
        current.description === item.description &&
        current.prepTimeMinutes === item.prepTimeMinutes &&
        current.active === item.active &&
        sameGroups(current.modifierGroups, item.modifierGroups);
      if (unchanged) return { ...base, status: "unchanged" as const, errors };
      return { ...base, status: "update" as const, errors, item };
    }
    return { ...base, status: "new" as const, errors, item };
  });

  // a category is created only if at least one of its rows will be saved
  const used = new Set(rows.filter((r) => r.item).map((r) => r.item!.category));
  const newCategories = [...created.values()].filter((c) => used.has(c.id));
  const counts = { new: 0, update: 0, unchanged: 0, error: 0 };
  for (const r of rows) counts[r.status] += 1;
  return { rows, newCategories, counts, truncated };
}

/** The template the owner downloads (CSV in the app language, ";" for Excel in Portuguese). */
export function templateRows(lang: "pt" | "en"): string[][] {
  return lang === "pt"
    ? [
        [
          "Categoria",
          "Produto",
          "Preço",
          "Descrição",
          "Tempo de preparo (min)",
          "Disponível",
          "Adicionais",
        ],
        [
          "Lanches",
          "X-Burger",
          "32,90",
          "Pão, carne 180 g, queijo e salada",
          "15",
          "sim",
          "Ponto*: Mal passado; Ao ponto; Bem passado | Extras: Bacon +4,00; Queijo extra +3,50",
        ],
        ["Lanches", "X-Salada", "29,90", "", "12", "sim", ""],
        [
          "Bebidas",
          "Refrigerante lata",
          "7,00",
          "350 ml",
          "1",
          "sim",
          "Sabor*: Cola; Guaraná; Limão",
        ],
        ["Sobremesas", "Pudim", "14,00", "Fatia", "2", "não", ""],
      ]
    : [
        ["Category", "Product", "Price", "Description", "Prep time (min)", "Available", "Add-ons"],
        [
          "Burgers",
          "Cheeseburger",
          "12.90",
          "Bun, 6 oz patty, cheese and lettuce",
          "15",
          "yes",
          "Doneness*: Rare; Medium; Well done | Extras: Bacon +2.00; Extra cheese +1.50",
        ],
        ["Burgers", "Veggie burger", "11.50", "", "12", "yes", ""],
        ["Drinks", "Soda can", "2.50", "12 oz", "1", "yes", "Flavor*: Cola; Lemon-lime; Orange"],
        ["Desserts", "Cheesecake", "6.00", "Slice", "2", "no", ""],
      ];
}
