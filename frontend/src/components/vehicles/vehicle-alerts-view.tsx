"use client";

import * as React from "react";
import { useParams } from "next/navigation";
import {
  Bell,
  CheckCircle2,
  ChevronRight,
  Clock,
  ListChecks,
  Printer,
  ShieldAlert,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
} from "@/components/ui/dialog";
import { Pagination } from "@/components/ui/pagination";
import { SegmentedControl, type SelectOption } from "@/components/ui/select-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { EmptyState, ErrorState } from "@/components/states/feedback";
import { SEVERITY_ICON, SeverityBadge } from "@/components/health/health-visuals";
import { IncidentReport } from "@/components/vehicles/incident-report";
import { useAlertDetail, useVehicleAlerts } from "@/hooks/use-vehicle-data";
import { useAcknowledgeAlert, useResolveAlert } from "@/hooks/use-mutations";
import { formatDateTime } from "@/lib/format";
import { measurementFor } from "@/lib/measurements";
import type { AlertDetail, AlertItem, AlertStatus } from "@/types/api";

const PAGE_SIZE = 20;

type StatusFilter = "all" | AlertStatus;
type SeverityFilter = "all" | "warning" | "critical";

const STATUS_FILTER_OPTIONS: ReadonlyArray<SelectOption<StatusFilter>> = [
  { value: "all", label: "All", description: "Every alert regardless of status" },
  { value: "open", label: "Open", description: "Not yet acknowledged" },
  { value: "acknowledged", label: "Acknowledged", description: "Being handled" },
  { value: "resolved", label: "Resolved", description: "Closed" },
];

const SEVERITY_FILTER_OPTIONS: ReadonlyArray<SelectOption<SeverityFilter>> = [
  { value: "all", label: "Any severity" },
  { value: "warning", label: "Warning" },
  { value: "critical", label: "Critical" },
];

const STATUS_TONE: Record<AlertStatus, "critical" | "accent" | "healthy"> = {
  open: "critical",
  acknowledged: "accent",
  resolved: "healthy",
};

/**
 * Alerts tab: the persistent, vehicle-scoped alert records produced from the
 * current session. Findings inside a snapshot are immutable evidence; an alert
 * is the mutable record that carries a lifecycle (open → acknowledged →
 * resolved) and a permanent audit trail. Historical windowed analyses never
 * create alerts, and a resolved alert is never reopened — a recurrence creates
 * a new one.
 */
export function VehicleAlertsView() {
  const params = useParams<{ id: string }>();
  const vehicleId = typeof params?.id === "string" ? params.id : "";

  const [status, setStatus] = React.useState<StatusFilter>("all");
  const [severity, setSeverity] = React.useState<SeverityFilter>("all");
  const [page, setPage] = React.useState(1);
  const [selectedAlertId, setSelectedAlertId] = React.useState<string | null>(null);

  const query = useVehicleAlerts(vehicleId, {
    status: status === "all" ? undefined : status,
    severity: severity === "all" ? undefined : severity,
    page,
  });

  const acknowledge = useAcknowledgeAlert(vehicleId);
  const resolve = useResolveAlert(vehicleId);
  const mutationError = acknowledge.error ?? resolve.error;

  const items = query.data?.items ?? [];
  const hasFilters = status !== "all" || severity !== "all";
  const busy = acknowledge.isPending || resolve.isPending;

  const changeStatus = (next: StatusFilter) => {
    setStatus(next);
    setPage(1);
  };
  const changeSeverity = (next: SeverityFilter) => {
    setSeverity(next);
    setPage(1);
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <div className="flex items-start gap-3">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg border border-line bg-surface-2 text-signal-400">
              <Bell className="size-4" aria-hidden />
            </span>
            <div>
              <CardTitle>Alerts</CardTitle>
              <CardDescription>
                Persistent records from the current session, kept separate from
                historical analysis. Acknowledge to take ownership, resolve to
                close — every transition is recorded and a resolved alert is never
                reopened.
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="flex flex-wrap items-start gap-4">
          <div>
            <p className="mb-1 text-[0.62rem] uppercase tracking-wider text-ink-subtle">
              Status
            </p>
            <SegmentedControl
              value={status}
              options={STATUS_FILTER_OPTIONS}
              onChange={changeStatus}
              ariaLabel="Filter alerts by status"
            />
          </div>
          <div>
            <p className="mb-1 text-[0.62rem] uppercase tracking-wider text-ink-subtle">
              Severity
            </p>
            <SegmentedControl
              value={severity}
              options={SEVERITY_FILTER_OPTIONS}
              onChange={changeSeverity}
              ariaLabel="Filter alerts by severity"
            />
          </div>
        </CardContent>
      </Card>

      {mutationError ? <ErrorState error={mutationError} compact /> : null}

      <Card>
        <CardHeader>
          <div>
            <CardTitle>Alert log</CardTitle>
            <CardDescription>
              Most severe first, newest observation breaking ties
            </CardDescription>
          </div>
          {query.data ? (
            <Badge tone="neutral" size="sm">
              {query.data.total.toLocaleString()} total
            </Badge>
          ) : null}
        </CardHeader>

        <CardContent className="p-0">
          {query.isPending ? (
            <div className="space-y-2 p-4">
              {Array.from({ length: 4 }, (_, index) => (
                <Skeleton key={index} className="h-16 w-full" />
              ))}
            </div>
          ) : query.isError ? (
            <ErrorState
              error={query.error}
              className="m-4"
              onRetry={() => query.refetch()}
            />
          ) : items.length === 0 ? (
            <div className="p-4">
              <EmptyState
                icon={
                  hasFilters ? (
                    <ListChecks className="size-5" aria-hidden />
                  ) : (
                    <ShieldAlert className="size-5" aria-hidden />
                  )
                }
                title={hasFilters ? "No alerts match these filters" : "No alerts"}
                description={
                  hasFilters
                    ? "No persisted alerts match the selected status and severity. Clear a filter to widen the search."
                    : "Alerts appear when a current-session health evaluation raises a warning or critical finding. A stopped session produces no alerts."
                }
              />
            </div>
          ) : (
            <>
              <ul className="divide-y divide-[color:var(--line)]">
                {items.map((alert) => (
                  <AlertRow
                    key={alert.id}
                    alert={alert}
                    busy={busy}
                    onOpen={() => setSelectedAlertId(alert.id)}
                    onAcknowledge={() => acknowledge.mutate({ alertId: alert.id })}
                    onResolve={() => resolve.mutate({ alertId: alert.id })}
                  />
                ))}
              </ul>
              <Pagination
                page={query.data?.page ?? page}
                pageSize={query.data?.page_size ?? PAGE_SIZE}
                total={query.data?.total ?? 0}
                onPageChange={setPage}
                label="Alerts"
              />
            </>
          )}
        </CardContent>
      </Card>

      <AlertDetailDialog
        vehicleId={vehicleId}
        alertId={selectedAlertId}
        onOpenChange={(open) => {
          if (!open) setSelectedAlertId(null);
        }}
      />
    </div>
  );
}

function AlertRow({
  alert,
  busy,
  onOpen,
  onAcknowledge,
  onResolve,
}: {
  alert: AlertItem;
  busy: boolean;
  onOpen: () => void;
  onAcknowledge: () => void;
  onResolve: () => void;
}) {
  const Icon = SEVERITY_ICON[alert.severity];
  const resolved = alert.status === "resolved";
  // Rule-aware so a rapid-rise alert is not labelled like an absolute reading.
  const measurement = measurementFor({
    ruleId: alert.rule_id,
    metric: alert.metric,
    unit: alert.unit,
  });

  return (
    <li className="flex flex-wrap items-start gap-3 px-4 py-3 transition-colors hover:bg-surface-2 sm:px-5">
      <Icon
        className={
          alert.severity === "critical"
            ? "mt-0.5 size-4 shrink-0 text-[color:var(--color-critical)]"
            : "mt-0.5 size-4 shrink-0 text-[color:var(--color-attention)]"
        }
        aria-hidden
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <SeverityBadge severity={alert.severity} />
          <Badge tone={STATUS_TONE[alert.status]} size="sm">
            {alert.status}
          </Badge>
          {alert.provisional ? (
            <Badge tone="unknown" size="sm">
              provisional
            </Badge>
          ) : null}
          {alert.occurrence_count > 1 ? (
            <Badge tone="neutral" size="sm">
              ×{alert.occurrence_count}
            </Badge>
          ) : null}
        </div>

        <button
          type="button"
          onClick={onOpen}
          className="mt-1 block max-w-full text-left text-sm font-medium text-ink underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal-400"
        >
          {alert.title}
        </button>
        <p className="mt-0.5 text-xs leading-relaxed text-ink-muted">{alert.message}</p>
        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[0.65rem] text-ink-subtle">
          <span className="font-mono">{alert.rule_id}</span>
          {alert.category ? <span>· {alert.category}</span> : null}
          {alert.metric ? <span>· {measurement.label}</span> : null}
          <span className="inline-flex items-center gap-1">
            <Clock className="size-3" aria-hidden />· seen{" "}
            {formatDateTime(alert.first_seen_at)} → {formatDateTime(alert.last_seen_at)}
          </span>
        </p>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {alert.status === "open" ? (
          <Button size="sm" variant="outline" disabled={busy} onClick={onAcknowledge}>
            <Bell aria-hidden />
            Acknowledge
          </Button>
        ) : null}
        {!resolved ? (
          <Button size="sm" variant="outline" disabled={busy} onClick={onResolve}>
            <CheckCircle2 aria-hidden />
            Resolve
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" onClick={onOpen}>
          Details
          <ChevronRight aria-hidden />
        </Button>
      </div>
    </li>
  );
}

function AlertDetailDialog({
  vehicleId,
  alertId,
  onOpenChange,
}: {
  vehicleId: string;
  alertId: string | null;
  onOpenChange: (open: boolean) => void;
}) {
  const detail = useAlertDetail(vehicleId, alertId);
  const alert = detail.data ?? null;

  return (
    <Dialog open={Boolean(alertId)} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[92vh] w-[calc(100vw-2rem)] max-w-4xl flex-col overflow-hidden p-0 print:static print:max-h-none print:w-auto print:max-w-none print:border-0 print:bg-transparent print:shadow-none">
        {detail.isPending && alertId ? (
          <DialogBody className="space-y-3">
            <Skeleton className="h-5 w-64" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-32 w-full" />
          </DialogBody>
        ) : detail.isError ? (
          <DialogBody>
            <ErrorState error={detail.error} onRetry={() => detail.refetch()} />
          </DialogBody>
        ) : alert ? (
          <AlertEditor
            key={alert.id}
            vehicleId={vehicleId}
            alert={alert}
            onClose={() => onOpenChange(false)}
          />
        ) : (
          <DialogBody />
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Keyed by alert id so opening a different alert remounts fresh note/mutation
 * state. The detail query is bypassed after an action: the mutation result is
 * written into the same cache entry, so this re-renders with the new status.
 */
function AlertEditor({
  vehicleId,
  alert,
  onClose,
}: {
  vehicleId: string;
  alert: AlertDetail;
  onClose: () => void;
}) {
  const acknowledge = useAcknowledgeAlert(vehicleId);
  const resolve = useResolveAlert(vehicleId);
  const [note, setNote] = React.useState("");
  const actionError = acknowledge.error ?? resolve.error;
  const busy = acknowledge.isPending || resolve.isPending;

  return (
    <IncidentReport
      vehicleId={vehicleId}
      alert={alert}
      note={note}
      onNoteChange={setNote}
      footer={
        <DialogFooter className="flex-wrap print:hidden">
          {actionError ? (
            <div className="w-full">
              <ErrorState error={actionError} compact />
            </div>
          ) : null}
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          <Button variant="outline" onClick={() => printReport(alert)}>
            <Printer aria-hidden />
            Export report
          </Button>
          {alert.status === "open" ? (
            <Button
              variant="outline"
              loading={acknowledge.isPending}
              disabled={busy}
              onClick={() => acknowledge.mutate({ alertId: alert.id, note })}
            >
              Acknowledge
            </Button>
          ) : null}
          {alert.status !== "resolved" ? (
            <Button
              loading={resolve.isPending}
              disabled={busy}
              onClick={() => resolve.mutate({ alertId: alert.id, note })}
            >
              Resolve
            </Button>
          ) : null}
        </DialogFooter>
      }
    />
  );
}

/**
 * Browser-printable incident report.
 *
 * There is no PDF service in this application, so export uses the platform's
 * print path. The dialog's report content marks itself with `data-print-root`
 * (see `IncidentReport`), and the `@media print` block in `globals.css` hides
 * everything else — the app shell, the alerts list, the backdrop and the
 * modal's own controls — while resetting the dialog out of its fixed,
 * viewport-capped, internally-scrolling layout so the report paginates as
 * normal document flow.
 *
 * A short heading is written into the document title so the printed sheet and
 * any "Save as PDF" output are identifiable, then the previous title is
 * restored. The listener is removed on `afterprint`, and re-printing before the
 * first dialog closes cannot stack handlers because the previous listener
 * restores and removes itself exactly once.
 */
function printReport(alert: AlertDetail) {
  if (typeof window === "undefined") return;

  const previousTitle = document.title;
  const previousPrintState = document.documentElement.dataset.printing;

  document.title = `Incident ${alert.id}`;
  // Exposes the print-in-progress state to CSS/observers; the print stylesheet
  // itself keys off `@media print`, so this is purely a hook for the handler.
  document.documentElement.dataset.printing = "true";

  const cleanup = () => {
    document.title = previousTitle;
    if (previousPrintState === undefined) {
      delete document.documentElement.dataset.printing;
    } else {
      document.documentElement.dataset.printing = previousPrintState;
    }
    window.removeEventListener("afterprint", cleanup);
  };

  window.addEventListener("afterprint", cleanup);
  // `print()` is synchronous for the layout/style pass and blocks on the native
  // dialog, so the print root and print styles are already in effect here.
  window.print();
}

