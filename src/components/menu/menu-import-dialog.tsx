import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Loader2,
  Upload,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { saveFile } from "@/lib/report-export/logo";
import { renderMenuTemplate } from "@/lib/menu-import/template-xlsx";
import { saveOperationalMenu } from "@/lib/operational.functions";
import { menuErrorKey, reportMenuError } from "@/lib/menu-errors";
import { fmtMoneyCents } from "@/lib/format";
import { cn } from "@/lib/utils";
import { readTable, TableReadError } from "@/lib/menu-import/read-table";
import {
  MAX_IMPORT_ROWS,
  planMenuImport,
  type ExistingMenu,
  type ImportPlan,
  type RowPlan,
} from "@/lib/menu-import/plan";

type Step = "choose" | "review" | "saving" | "done";
type Failure = { line: number; name: string; reason: string };

/**
 * Import the menu from a sheet (migration from another system): download the template, upload a
 * CSV or Excel file, review every row (new, update, unchanged, error) and only then save. Each
 * product goes through the same save as the Menu screen; one refusal never stops the others.
 */
export function MenuImportDialog({
  open,
  onOpenChange,
  orgId,
  menu,
  onImported,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  orgId: string;
  menu: ExistingMenu;
  onImported: () => Promise<void> | void;
}) {
  const { t, i18n } = useTranslation("menu");
  const lng = i18n.language;
  const lang = lng.toLowerCase().startsWith("pt") ? "pt" : "en";
  const [step, setStep] = useState<Step>("choose");
  const [fileName, setFileName] = useState("");
  const [readError, setReadError] = useState<string | null>(null);
  const [plan, setPlan] = useState<ImportPlan | null>(null);
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [result, setResult] = useState<{ saved: number; failures: Failure[] } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const reset = () => {
    setStep("choose");
    setFileName("");
    setReadError(null);
    setPlan(null);
    setOnlyErrors(false);
    setResult(null);
    if (inputRef.current) inputRef.current.value = "";
  };
  const close = (next: boolean) => {
    if (step === "saving") return; // never interrupt a save half-way
    if (!next) reset();
    onOpenChange(next);
  };

  /** The Excel template (empty) or the current menu in the same format, to edit and import back. */
  function downloadSheet(current: boolean) {
    const bytes = renderMenuTemplate({
      lang,
      categories: menu.categories,
      ...(current ? { items: menu.items } : {}),
    });
    const day = new Date().toISOString().slice(0, 10);
    saveFile(
      current ? t("import.currentFile", { day }) : t("import.templateFile"),
      bytes,
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    setReadError(null);
    setFileName(file.name);
    try {
      const rows = readTable(file.name, new Uint8Array(await file.arrayBuffer()));
      const p = planMenuImport({
        rows,
        menu,
        orgId,
        newId: () => `item-${crypto.randomUUID()}`,
      });
      if (!p) return setReadError(t("import.read.noColumns"));
      setPlan(p);
      setStep("review");
    } catch (error) {
      const code = error instanceof TableReadError ? error.code : "unreadable";
      setReadError(t(`import.read.${code}`));
    }
  }

  async function save() {
    if (!plan) return;
    const toSave = plan.rows.filter(
      (r): r is RowPlan & { item: NonNullable<RowPlan["item"]> } => !!r.item,
    );
    setStep("saving");
    setProgress({ done: 0, total: plan.newCategories.length + toSave.length });
    const failures: Failure[] = [];
    let saved = 0;
    const failedCategories = new Map<string, string>();
    for (const c of plan.newCategories) {
      try {
        await saveOperationalMenu({
          data: { kind: "category", orgId, category: { op: "create", id: c.id, name: c.name } },
        });
      } catch (error) {
        reportMenuError("import.category", error);
        failedCategories.set(c.id, t(menuErrorKey(error)));
      }
      setProgress((p) => ({ ...p, done: p.done + 1 }));
    }
    // a few saves at a time: fast for a few hundred products, gentle with the database
    let next = 0;
    const worker = async () => {
      while (next < toSave.length) {
        const row = toSave[next++]!;
        const blocked = failedCategories.get(row.item.category);
        if (blocked) failures.push({ line: row.line, name: row.name, reason: blocked });
        else
          try {
            await saveOperationalMenu({ data: { kind: "product", orgId, item: row.item } });
            saved += 1;
          } catch (error) {
            reportMenuError("import.product", error);
            failures.push({ line: row.line, name: row.name, reason: t(menuErrorKey(error)) });
          }
        setProgress((p) => ({ ...p, done: p.done + 1 }));
      }
    };
    await Promise.all(Array.from({ length: 4 }, worker));
    failures.sort((a, b) => a.line - b.line);
    setResult({ saved, failures });
    setStep("done");
    await onImported();
  }

  const shown = useMemo(
    () => (plan ? plan.rows.filter((r) => !onlyErrors || r.status === "error") : []),
    [plan, onlyErrors],
  );
  const savable = plan ? plan.counts.new + plan.counts.update : 0;

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[90vh] overflow-x-hidden overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{t("import.title")}</DialogTitle>
          <DialogDescription>{t("import.subtitle")}</DialogDescription>
        </DialogHeader>

        {step === "choose" && (
          <div className="space-y-5 text-sm">
            <ol className="list-decimal space-y-1.5 pl-5 text-muted-foreground">
              <li>{t("import.steps.template")}</li>
              <li>{t("import.steps.fill")}</li>
              <li>{t("import.steps.upload")}</li>
            </ol>
            <div className="rounded-lg border bg-muted/40 p-4 text-xs leading-relaxed text-muted-foreground">
              <p className="mb-1 font-medium text-foreground">{t("import.columns.title")}</p>
              <p>{t("import.columns.required")}</p>
              <p>{t("import.columns.optional")}</p>
              <p className="mt-1">{t("import.columns.modifiers")}</p>
              <p className="mt-1">{t("import.columns.update")}</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" onClick={() => downloadSheet(false)}>
                <Download className="size-4" /> {t("import.downloadTemplate")}
              </Button>
              {menu.items.length > 0 && (
                <Button variant="outline" onClick={() => downloadSheet(true)}>
                  <FileSpreadsheet className="size-4" /> {t("import.downloadCurrent")}
                </Button>
              )}
              <Button onClick={() => inputRef.current?.click()}>
                <Upload className="size-4" /> {t("import.chooseFile")}
              </Button>
              <input
                ref={inputRef}
                type="file"
                accept=".csv,.xlsx,.txt,.tsv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                className="sr-only"
                aria-label={t("import.chooseFile")}
                onChange={(e) => void onFile(e.target.files?.[0])}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              {t("import.formats", { max: MAX_IMPORT_ROWS })}
            </p>
            {readError && (
              <p role="alert" className="flex items-start gap-2 text-sm text-destructive">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                <span>
                  {fileName && <strong className="mr-1">{fileName}:</strong>}
                  {readError}
                </span>
              </p>
            )}
          </div>
        )}

        {(step === "review" || step === "saving") && plan && (
          <div className="space-y-4 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <FileSpreadsheet className="size-4 text-muted-foreground" />
              <span className="font-medium">{fileName}</span>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Count label={t("import.status.new")} value={plan.counts.new} tone="good" />
              <Count label={t("import.status.update")} value={plan.counts.update} tone="info" />
              <Count label={t("import.status.unchanged")} value={plan.counts.unchanged} />
              <Count
                label={t("import.status.error")}
                value={plan.counts.error}
                tone={plan.counts.error ? "bad" : undefined}
              />
            </div>
            {plan.newCategories.length > 0 && (
              <p className="text-muted-foreground">
                {t("import.newCategories", {
                  count: plan.newCategories.length,
                  names: plan.newCategories.map((c) => c.name).join(", "),
                })}
              </p>
            )}
            {plan.truncated && (
              <p className="text-warning">{t("import.truncated", { max: MAX_IMPORT_ROWS })}</p>
            )}
            {plan.counts.error > 0 && (
              <label className="flex cursor-pointer items-center gap-2 text-xs">
                <Checkbox checked={onlyErrors} onCheckedChange={(v) => setOnlyErrors(v === true)} />
                {t("import.onlyErrors")}
              </label>
            )}
            <div className="max-h-[42vh] overflow-auto rounded-lg border">
              <table className="data-table w-full text-left text-xs">
                <thead className="sticky top-0 bg-card text-muted-foreground">
                  <tr className="border-b">
                    <th className="px-3 py-2 font-medium">{t("import.table.line")}</th>
                    <th className="px-3 py-2 font-medium">{t("import.table.category")}</th>
                    <th className="px-3 py-2 font-medium">{t("import.table.product")}</th>
                    <th className="px-3 py-2 text-right font-medium">{t("import.table.price")}</th>
                    <th className="px-3 py-2 font-medium">{t("import.table.status")}</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => (
                    <tr key={r.line} className="border-b align-top last:border-0">
                      <td className="tabular px-3 py-2 text-muted-foreground">{r.line}</td>
                      <td className="px-3 py-2">{r.categoryName || "—"}</td>
                      <td className="px-3 py-2">
                        {r.name || "—"}
                        {r.item && r.item.modifierGroups.length > 0 && (
                          <span className="block text-muted-foreground">
                            {t("import.modifierCount", { count: r.item.modifierGroups.length })}
                          </span>
                        )}
                      </td>
                      <td className="tabular px-3 py-2 text-right">
                        {r.priceCents == null ? "—" : fmtMoneyCents(r.priceCents, lng)}
                      </td>
                      <td className="px-3 py-2">
                        <StatusBadge status={r.status} label={t(`import.status.${r.status}`)} />
                        {r.errors.map((e) => (
                          <span key={e} className="mt-1 block text-destructive">
                            {t(`import.errors.${e}`)}
                          </span>
                        ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {step === "saving" && (
              <div className="space-y-1.5" aria-live="polite">
                <div className="h-2 overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full bg-primary transition-all"
                    style={{
                      width: `${progress.total ? (100 * progress.done) / progress.total : 0}%`,
                    }}
                  />
                </div>
                <p className="text-xs text-muted-foreground">
                  {t("import.saving", { done: progress.done, total: progress.total })}
                </p>
              </div>
            )}
          </div>
        )}

        {step === "done" && result && (
          <div className="space-y-4 text-sm" aria-live="polite">
            <p className="flex items-center gap-2 font-medium">
              <CheckCircle2 className="size-5 text-success" />
              {t("import.done", { count: result.saved })}
            </p>
            {result.failures.length > 0 && (
              <div className="rounded-lg border border-destructive/40 p-3">
                <p className="mb-2 font-medium text-destructive">
                  {t("import.failed", { count: result.failures.length })}
                </p>
                <ul className="max-h-48 space-y-1 overflow-auto text-xs">
                  {result.failures.map((f) => (
                    <li key={f.line}>
                      {t("import.failedRow", { line: f.line, name: f.name })} {f.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        <DialogFooter>
          {step === "review" && (
            <>
              <Button variant="outline" onClick={reset}>
                {t("import.otherFile")}
              </Button>
              <Button onClick={() => void save()} disabled={savable === 0}>
                {t("import.confirm", { count: savable })}
              </Button>
            </>
          )}
          {step === "saving" && (
            <Button disabled>
              <Loader2 className="size-4 animate-spin" /> {t("import.savingShort")}
            </Button>
          )}
          {step === "done" && (
            <>
              <Button variant="outline" onClick={reset}>
                {t("import.another")}
              </Button>
              <Button onClick={() => close(false)}>{t("import.close")}</Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Count({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone?: "good" | "info" | "bad" | undefined;
}) {
  return (
    <div className="rounded-lg border p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p
        className={cn(
          "tabular text-xl font-semibold",
          tone === "good" && "text-success",
          tone === "info" && "text-primary",
          tone === "bad" && "text-destructive",
        )}
      >
        {value}
      </p>
    </div>
  );
}

function StatusBadge({ status, label }: { status: RowPlan["status"]; label: string }) {
  return (
    <Badge
      variant="outline"
      className={cn(
        status === "new" && "border-success/40 text-success",
        status === "update" && "border-primary/40 text-primary",
        status === "unchanged" && "text-muted-foreground",
        status === "error" && "border-destructive/40 text-destructive",
      )}
    >
      {label}
    </Badge>
  );
}
