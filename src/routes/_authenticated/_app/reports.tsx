import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import {
  Download,
  FileBarChart,
  FileSpreadsheet,
  FileText,
  Loader2,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";

import { useScopedLocations, useWorkspace } from "@/components/app/workspace-context";
import { PageHeader, Panel, Segmented } from "@/components/app/page";
import { StatTile } from "@/components/app/stat-tile";
import {
  EmptyState,
  LedgerIncompleteNotice,
  OrdersTruncatedNotice,
  Skeleton,
  StateCard,
} from "@/components/app/states";
import { ColumnSeries, RankedBars, downloadCsv } from "@/components/app/charts";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { buildReportDocument, reportFileName } from "@/lib/report-export/model";
import { logoAsPng, saveFile } from "@/lib/report-export/logo";
import { fetchLedgerSummary, fetchOperationalResources } from "@/lib/operational.functions";
import { mapResources } from "@/lib/operational-mappers";
import { fetchAllOrders } from "@/lib/recorded-data";
import { buildPreviousReport, buildReport, ordersReadSince } from "@/lib/report-metrics";
import { PERIOD, readSpanDays } from "@/lib/financial-period";
import { recognizedInStoreWindows, storeWindows } from "@/lib/financial-summary";
import { financialResult } from "@/lib/expense-metrics";
import { fmtDate, fmtMoneyAxis, fmtMoneyCents, fmtNumber, fmtPercent } from "@/lib/format";
import { cn } from "@/lib/utils";
import { kpiDelta } from "@/lib/period-compare";
import { centsToDecimalString } from "@/lib/money";

export const Route = createFileRoute("/_authenticated/_app/reports")({
  head: () => ({
    meta: [
      { title: "Reports · Dinequora" },
      { name: "description", content: "Sales, product and result reports from recorded data." },
    ],
  }),
  component: ReportsPage,
});

type Period = "7d" | "30d" | "90d";

function ReportsPage() {
  const { t, i18n } = useTranslation("reports");
  const { t: tOrders } = useTranslation("orders");
  const lng = i18n.language;
  const { org, locationId, role, brand } = useWorkspace();
  const scopedStores = useScopedLocations();
  const [period, setPeriod] = useState<Period>("30d");
  // Each store's own last N local days (same selectors as Overview, Finance and Insights).
  const spec = useMemo(() => PERIOD.days(Number(period.replace("d", ""))), [period]);
  const reportStores = useMemo(
    () =>
      scopedStores.map((l) => ({
        slug: l.id,
        dbId: l.dbId,
        timeZone: l.timezone || "America/New_York",
      })),
    [scopedStores],
  );

  const query = useQuery({
    queryKey: ["reports", org.id, locationId, period],
    enabled: role !== "staff",
    queryFn: async () => {
      // One complete ledger read covers the period and the comparison period before it.
      const [orders, resources, ledger] = await Promise.all([
        fetchAllOrders(org.id, locationId, ordersReadSince(reportStores, spec)),
        fetchOperationalResources({ data: { orgId: org.id, locationId } }),
        fetchLedgerSummary({ data: { orgId: org.id, locationId, days: readSpanDays(spec, true) } }),
      ]);
      return {
        orders: orders.orders,
        ordersTotal: orders.total,
        ordersTruncated: orders.truncated,
        resources,
        ledger,
      };
    },
  });

  const report = useMemo(() => {
    if (!query.data) return null;
    const { ledger } = query.data;
    const r = buildReport({
      orders: query.data.orders,
      summary: ledger,
      spec,
      stores: reportStores,
    });
    const windows = storeWindows(ledger, spec);
    const dbIdOf = new Map(reportStores.map((st) => [st.slug, st.dbId]));
    const expenses = recognizedInStoreWindows(mapResources(query.data.resources).expenses, (e) => {
      const id = dbIdOf.get(e.locationId);
      return id ? windows.get(id) : null;
    }).reduce((sum, e) => sum + e.amountCents, 0);
    return {
      ...r,
      expensesCents: expenses,
      ...financialResult({
        revenueCents: r.revenueCents,
        cogsCents: r.cogsCents,
        expensesCents: expenses,
      }),
    };
  }, [query.data, spec, reportStores]);

  // Previous-period comparison from the same complete ledger read (no second query); none when
  // the read was partial.
  const { t: tc } = useTranslation();
  const prev =
    query.data && query.data.ledger.complete ? buildPreviousReport(query.data.ledger, spec) : null;
  const delta = (current: number, previous: number | undefined) =>
    !query.data
      ? undefined
      : kpiDelta(current, previous, {
          lng,
          caption: tc(`compare.vs.${period}`),
          unavailable: tc(`compare.none.${period}`),
        });

  // The full report as a file (PDF or Excel), in the app's current language, with the same numbers
  // as this page. The renderers are loaded only when the owner asks for a file.
  const [exporting, setExporting] = useState<"pdf" | "xlsx" | null>(null);
  const downloadReport = async (kind: "pdf" | "xlsx") => {
    if (!report || !query.data) return;
    setExporting(kind);
    try {
      const names = new Map(org.locations.map((l) => [l.id, l.name]));
      const scope =
        locationId !== "all"
          ? (names.get(locationId) ?? locationId)
          : scopedStores.length === 1
            ? scopedStores[0]!.name
            : t("download.allStores", { count: scopedStores.length });
      const notes = [
        ...(query.data.ledger.complete ? [] : [t("download.partial")]),
        ...(query.data.ordersTruncated
          ? [
              t("download.truncated", {
                shown: query.data.orders.length,
                total: query.data.ordersTotal,
              }),
            ]
          : []),
        t("pnl.cogsNote"),
        t("pnl.purchasesNote"),
      ];
      const doc = buildReportDocument({
        lng,
        orgName: org.name,
        brandColor: brand.primary,
        report,
        previous: prev,
        storeName: (slug) => names.get(slug) ?? slug,
        channelName: (channel) => tOrders(`types.${channel}`),
        scopeLabel: scope,
        periodLabel: `${t("download.period")}: ${t(`periods.${period}`)}`,
        t: (key, options) => t(key, options ?? {}),
        notes,
      });
      const logo = await logoAsPng(brand.logoUrl);
      if (kind === "pdf") {
        const { renderReportPdf } = await import("@/lib/report-export/pdf");
        saveFile(
          reportFileName(doc, period, "pdf"),
          await renderReportPdf(doc, logo),
          "application/pdf",
        );
      } else {
        const { renderReportXlsx } = await import("@/lib/report-export/xlsx");
        saveFile(
          reportFileName(doc, period, "xlsx"),
          renderReportXlsx(doc, logo),
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        );
      }
    } catch {
      toast.error(t("download.failed"));
    } finally {
      setExporting(null);
    }
  };

  if (role === "staff") {
    return (
      <div className="mx-auto max-w-[900px]">
        <EmptyState
          icon={<ShieldAlert className="size-5" />}
          title={t("title")}
          body={t("loadFailed")}
        />
      </div>
    );
  }

  const money = (c: number) => fmtMoneyCents(c, lng);
  const storeName = (slug: string) => org.locations.find((l) => l.id === slug)?.name ?? slug;
  const dayLabel = (d: string) => fmtDate(d, lng, { day: "numeric", month: "short" });
  const file = (name: string) =>
    `${org.name.replace(/[^\w]+/g, "-").toLowerCase()}-${name}-${period}.csv`;

  return (
    <div className="mx-auto max-w-[1440px] space-y-6">
      <PageHeader
        eyebrow={<span className="eyebrow">{org.name}</span>}
        title={t("title")}
        description={t("subtitle")}
        actions={
          <>
            <Segmented
              label={t("period")}
              value={period}
              onChange={setPeriod}
              options={(["7d", "30d", "90d"] as const).map((p) => ({
                value: p,
                label: t(`periods.${p}`),
              }))}
            />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button disabled={!report || exporting !== null}>
                  {exporting ? <Loader2 className="size-4 animate-spin" /> : <Download />}
                  {exporting ? t("download.preparing") : t("download.button")}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-72">
                <DropdownMenuItem onSelect={() => void downloadReport("pdf")}>
                  <FileText className="text-primary" />
                  <span className="flex flex-col">
                    <span className="font-medium">{t("download.pdf")}</span>
                    <span className="text-xs text-muted-foreground">{t("download.pdfHint")}</span>
                  </span>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void downloadReport("xlsx")}>
                  <FileSpreadsheet className="text-primary" />
                  <span className="flex flex-col">
                    <span className="font-medium">{t("download.excel")}</span>
                    <span className="text-xs text-muted-foreground">{t("download.excelHint")}</span>
                  </span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              variant="outline"
              size="icon"
              aria-label={t("retry")}
              onClick={() => void query.refetch()}
              disabled={query.isFetching}
            >
              <RefreshCw className={cn("size-4", query.isFetching && "animate-spin")} />
            </Button>
          </>
        }
      />

      {query.error ? (
        <div className="surface">
          <StateCard
            tone="danger"
            icon={<FileBarChart className="size-5" />}
            title={t("loadFailed")}
            action={
              <Button variant="outline" onClick={() => void query.refetch()}>
                {t("retry")}
              </Button>
            }
          />
        </div>
      ) : !report ? (
        <div className="grid gap-4 lg:grid-cols-4">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-[92px] rounded-xl" />
          ))}
          <Skeleton className="h-72 rounded-xl lg:col-span-4" />
        </div>
      ) : (
        <>
          {query.data && !query.data.ledger.complete && (
            <div className="mb-4">
              <LedgerIncompleteNotice summary={query.data.ledger} />
            </div>
          )}
          {query.data?.ordersTruncated && (
            <div className="mb-4">
              <OrdersTruncatedNotice
                shown={query.data.orders.length}
                total={query.data.ordersTotal}
                truncated
              />
            </div>
          )}
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <StatTile
              label={t("kpi.netSales")}
              value={money(report.revenueCents)}
              delta={delta(report.revenueCents, prev?.revenueCents)}
              hint={t("kpi.netSalesHint")}
              trend={report.daily.map((d) => d.cents)}
            />
            <StatTile
              label={t("kpi.orders")}
              value={fmtNumber(report.orderCount, lng)}
              delta={delta(report.orderCount, prev?.orderCount)}
              hint={`${t("kpi.avgTicket")}: ${money(report.avgTicketCents)}`}
            />
            <StatTile
              label={t("kpi.cogsRate")}
              value={report.cogsRate == null ? "—" : fmtPercent(report.cogsRate, lng)}
              hint={report.cogsRate == null ? t("kpi.noRevenue") : t("kpi.cogsRateHint")}
            />
            <StatTile
              label={t("kpi.grossMargin")}
              value={report.grossMargin == null ? "—" : fmtPercent(report.grossMargin, lng)}
              hint={money(report.grossProfitCents)}
            />
          </div>

          <Panel
            title={t("daily.title")}
            subtitle={t("daily.subtitle")}
            action={
              <CsvButton
                label={t("exportCsv")}
                onClick={() =>
                  downloadCsv(
                    file("daily"),
                    [t("csv.day"), t("csv.sales")],
                    report.daily.map((d) => [d.day, centsToDecimalString(d.cents)]),
                    lng,
                  )
                }
              />
            }
          >
            {report.daysWithSales === 0 ? (
              <p className="py-10 text-center text-sm text-muted-foreground">{t("daily.empty")}</p>
            ) : (
              <>
                <ColumnSeries
                  caption={t("daily.title")}
                  format={money}
                  formatAxis={(c) => fmtMoneyAxis(c, lng)}
                  points={report.daily.map((d) => ({
                    key: d.day,
                    label: dayLabel(d.day),
                    value: d.cents,
                  }))}
                  previous={
                    prev && prev.daysWithSales > 0
                      ? {
                          values: prev.daily.map((d) => d.cents),
                          labels: prev.daily.map((d) => dayLabel(d.day)),
                          currentLabel: tc("compare.thisPeriod"),
                          previousLabel: tc("compare.previousPeriod"),
                          tableLabel: tc("compare.previousPeriod"),
                        }
                      : undefined
                  }
                />
                {report.daysWithSales === 1 && (
                  <p className="mt-3 text-xs text-muted-foreground">{t("daily.singleDay")}</p>
                )}
              </>
            )}
          </Panel>

          <div className="grid gap-6 lg:grid-cols-2">
            <Panel
              title={t("byStore.title")}
              action={
                <CsvButton
                  label={t("exportCsv")}
                  onClick={() =>
                    downloadCsv(
                      file("stores"),
                      [t("csv.store"), t("csv.orders"), t("csv.sales")],
                      report.byStore.map((s) => [
                        storeName(s.locationId),
                        s.orders,
                        centsToDecimalString(s.cents),
                      ]),
                      lng,
                    )
                  }
                />
              }
            >
              <RankedBars
                caption={t("byStore.title")}
                format={money}
                empty={t("byStore.empty")}
                rows={report.byStore.map((s) => ({
                  key: s.locationId,
                  label: storeName(s.locationId),
                  value: s.cents,
                  hint: `${fmtNumber(s.orders, lng)} ${t("kpi.orders").toLowerCase()}`,
                }))}
              />
            </Panel>
            <Panel title={t("byChannel.title")}>
              <RankedBars
                caption={t("byChannel.title")}
                format={money}
                empty={t("byChannel.empty")}
                rows={report.byChannel.map((c) => ({
                  key: c.channel,
                  label: tOrders(`types.${c.channel}`),
                  value: c.cents,
                  hint: `${fmtNumber(c.orders, lng)} ${t("kpi.orders").toLowerCase()}`,
                }))}
              />
            </Panel>
          </div>

          <div className="grid gap-6 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] lg:items-start">
            <Panel
              title={t("products.title")}
              subtitle={t("products.subtitle")}
              bodyClassName="p-0 pt-3"
              action={
                <CsvButton
                  label={t("exportCsv")}
                  onClick={() =>
                    downloadCsv(
                      file("products"),
                      [t("csv.product"), t("csv.qty"), t("csv.sales")],
                      report.products.map((p) => [p.name, p.qty, centsToDecimalString(p.cents)]),
                      lng,
                    )
                  }
                />
              }
            >
              {report.products.length === 0 ? (
                <p className="px-5 pb-5 text-sm text-muted-foreground">{t("products.empty")}</p>
              ) : (
                <table className="data-table">
                  <thead className="text-left text-xs text-muted-foreground">
                    <tr className="border-y">
                      <th className="px-5 py-2 font-medium">{t("products.product")}</th>
                      <th className="px-5 py-2 text-right font-medium">{t("products.qty")}</th>
                      <th className="px-5 py-2 text-right font-medium">{t("products.sales")}</th>
                      <th className="px-5 py-2 text-right font-medium">{t("products.share")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(() => {
                      const total = report.products.reduce((s, p) => s + p.cents, 0);
                      return report.products.map((p) => (
                        <tr key={p.name} className="border-b last:border-0">
                          <td className="px-5 py-2.5">{p.name}</td>
                          <td className="tabular px-5 py-2.5 text-right">
                            {fmtNumber(p.qty, lng)}
                          </td>
                          <td className="tabular px-5 py-2.5 text-right font-medium">
                            {money(p.cents)}
                          </td>
                          <td className="tabular px-5 py-2.5 text-right text-muted-foreground">
                            {fmtPercent(total ? p.cents / total : 0, lng)}
                          </td>
                        </tr>
                      ));
                    })()}
                  </tbody>
                </table>
              )}
            </Panel>

            <Panel title={t("pnl.title")} subtitle={t("pnl.subtitle")}>
              <dl className="space-y-2.5 text-sm">
                <PnlRow label={t("pnl.revenue")} value={money(report.revenueCents)} />
                <PnlRow label={t("pnl.cogs")} value={`− ${money(report.cogsCents)}`} muted />
                <PnlRow label={t("pnl.gross")} value={money(report.grossProfitCents)} strong />
                <PnlRow
                  label={t("pnl.expenses")}
                  value={`− ${money(report.expensesCents)}`}
                  muted
                />
                <div className="flex items-baseline justify-between border-t pt-3">
                  <dt className="font-semibold">{t("pnl.result")}</dt>
                  <dd
                    className={cn(
                      "tabular text-lg font-semibold",
                      report.resultCents < 0 && "text-destructive",
                    )}
                  >
                    {money(report.resultCents)}
                  </dd>
                </div>
              </dl>
              <ul className="mt-4 space-y-1.5 text-xs text-muted-foreground">
                <li>{t("pnl.cogsNote")}</li>
                <li>{t("pnl.purchasesNote")}</li>
              </ul>
            </Panel>
          </div>
        </>
      )}
    </div>
  );
}

function CsvButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button variant="ghost" size="sm" onClick={onClick}>
      <Download /> {label}
    </Button>
  );
}

function PnlRow({
  label,
  value,
  muted,
  strong,
}: {
  label: string;
  value: string;
  muted?: boolean;
  strong?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className={cn(muted ? "text-muted-foreground" : "", strong && "font-medium")}>{label}</dt>
      <dd className={cn("tabular", strong && "font-medium")}>{value}</dd>
    </div>
  );
}
