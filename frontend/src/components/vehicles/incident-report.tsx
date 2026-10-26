"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  ChevronDown,
  Clipboard,
  ClipboardCheck,
  Clock,
  Gauge,
  Info,
  MapPin,
  ShieldAlert,
  UserRound,
  Wrench,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { ErrorState, InlineAlert } from "@/components/states/feedback";
import { SeverityBadge } from "@/components/health/health-visuals";
import {
  TelemetryChart,
  type ZoomInterval,
} from "@/components/health/telemetry-chart";
import {
  TELEMETRY_SERIES_MAX_POINTS,
  useIncidentContext,
} from "@/hooks/use-vehicle-data";
import { queryKeys } from "@/lib/query-keys";
import { telemetryApi } from "@/services/vehicles";
import { formatDateTime, formatPercent, humanizeKey } from "@/lib/format";
import {
  formatMeasurement,
  measurementFor,
  observedCaption,
  thresholdCaption,
  type Measurement,
} from "@/lib/measurements";
import { metricMeta } from "@/lib/metrics";
import { cn } from "@/lib/utils";
import type {
  AlertAnalysisWindow,
  AlertDetail,
  AlertEventItem,
  IncidentContextResponse,
  IncidentVehicle,
} from "@/types/api";

/**
 * Vehicle health incident report.
 *
 * A traceable, printable read model over records the platform already owns. It
 * upgrades the previously terse alert dialog without duplicating any data or
 * inventing any: every value is either a stored field, a recorded evidence
 * statistic, or an honest "Not available". Directly observed conditions,
 * inferred causes and confirmed results are kept visually distinct, and the
 * audit history is read-only.
 */

/** The analysis window padding, so the chart shows before/during/after context. */
const WINDOW_PAD_MS = 5 * 60_000;
/** Hard ceiling on the chart span, keeping the series request bounded. */
const MAX_CHART_SPAN_MS = 24 * 60 * 60_000;

/** Ordered status badges: the current status is visually distinct but accessible. */
const STATUS_TONE: Record<string, "critical" | "accent" | "healthy" | "neutral"> = {
  open: "critical",
  acknowledged: "accent",
  resolved: "healthy",
};

export interface IncidentReportProps {
  vehicleId: string;
  alert: AlertDetail;
  /** The optional operator note, owned by the parent so actions can submit it. */
  note: string;
  onNoteChange: (value: string) => void;
  /** Footer actions are supplied by the parent so lifecycle logic stays in one place. */
  footer: React.ReactNode;
}

export function IncidentReport({
  vehicleId,
  alert,
  note,
  onNoteChange,
  footer,
}: IncidentReportProps) {
  const incident = useIncidentContext(vehicleId);

  return (
    <div data-print-root className="flex min-h-0 flex-1 flex-col">
      <div className="border-b border-line px-5 pb-4 pt-5 print:border-0 print:px-0">
        <IncidentHeader alert={alert} />
      </div>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4 scrollbar-slim print:overflow-visible print:px-0">
        <OwnerVehicleSection query={incident} />
        <IncidentSummary alert={alert} />

        <TelemetryEvidenceSection
          vehicleId={vehicleId}
          alert={alert}
          combustionEngine={incident.data?.vehicle.combustion_engine ?? false}
        />

        <DiagnosisSection alert={alert} />

        <AuditHistorySection alert={alert} />

        <TechnicalDetailsSection alert={alert} />

        {alert.status !== "resolved" ? (
          <label className="block print:hidden">
            <span className="mb-1 block text-[0.62rem] uppercase tracking-wider text-ink-subtle">
              Note (optional, recorded in the audit history)
            </span>
            <textarea
              value={note}
              rows={2}
              maxLength={2000}
              placeholder="Add context for the next reader…"
              onChange={(event) => onNoteChange(event.target.value)}
              className="w-full rounded-md border border-line bg-surface-2 px-3 py-2 text-sm text-ink placeholder:text-ink-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal-400"
            />
          </label>
        ) : null}

        <p className="text-[0.62rem] text-ink-subtle print:block">
          Report generated {formatDateTime(incident.data?.generated_at ?? null)}
        </p>
      </div>

      {footer}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 1. Title, severity, status, concise summary                        */
/* ------------------------------------------------------------------ */

function IncidentHeader({ alert }: { alert: AlertDetail }) {
  return (
    <div>
      <div className="flex flex-wrap items-center gap-1.5">
        <SeverityBadge severity={alert.severity} />
        <Badge tone={STATUS_TONE[alert.status] ?? "neutral"} size="sm">
          {alert.status}
        </Badge>
        {alert.provisional ? (
          <Badge tone="unknown" size="sm">
            provisional
          </Badge>
        ) : null}
      </div>
      <h2 className="mt-2 text-base font-semibold tracking-tight text-ink">
        {alert.title}
      </h2>
      <p className="mt-1 text-sm leading-relaxed text-ink-muted">{alert.message}</p>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 2. Owner & Vehicle                                                 */
/* ------------------------------------------------------------------ */

function OwnerVehicleSection({
  query,
}: {
  query: ReturnType<typeof useIncidentContext>;
}) {
  return (
    <section aria-labelledby="incident-owner-vehicle">
      <SectionHeading id="incident-owner-vehicle" icon={<UserRound aria-hidden />}>
        Owner &amp; Vehicle
      </SectionHeading>

      {query.isPending ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <Skeleton className="h-28 w-full rounded-lg" />
          <Skeleton className="h-28 w-full rounded-lg" />
        </div>
      ) : query.isError ? (
        <ErrorState error={query.error} compact onRetry={() => query.refetch()} />
      ) : query.data ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <OwnerCard incident={query.data} />
          <VehicleCard incident={query.data} />
        </div>
      ) : null}
    </section>
  );
}

function OwnerCard({ incident }: { incident: IncidentContextResponse }) {
  const owner = incident.owner;

  if (!owner) {
    return (
      <div className="rounded-lg border border-line bg-surface-2 px-3 py-3">
        <CardLabel>Owner</CardLabel>
        {incident.viewer_can_see_identity ? (
          <p className="mt-1 text-xs text-ink-subtle">
            No owner is recorded for this vehicle.
          </p>
        ) : (
          <p className="mt-1 flex items-start gap-1.5 text-xs text-ink-subtle">
            <ShieldAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            Owner contact details are restricted to the owner and administrators.
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-line bg-surface-2 px-3 py-3">
      <CardLabel>Owner</CardLabel>
      <dl className="mt-1.5 space-y-1.5 text-xs">
        <Row label="Name" value={owner.full_name} />
        <Row label="Email" value={owner.email} mono />
      </dl>
      <p className="mt-2 text-[0.62rem] text-ink-subtle">
        No phone number is stored for this account.
      </p>
    </div>
  );
}

function VehicleCard({ incident }: { incident: IncidentContextResponse }) {
  const vehicle: IncidentVehicle = incident.vehicle;
  return (
    <div className="rounded-lg border border-line bg-surface-2 px-3 py-3">
      <CardLabel>Vehicle</CardLabel>
      <dl className="mt-1.5 space-y-1.5 text-xs">
        <Row label="Make" value={vehicle.make} />
        <Row label="Model" value={vehicle.model} />
        <Row label="Display name" value={vehicle.display_name} />
        <Row label="Model year" value={String(vehicle.year)} />
        <Row label="Engine" value={vehicle.engine_type} />
        <Row label="Vehicle ID" value={vehicle.id} mono />
        <Row
          label="VIN"
          value={vehicle.vin}
          mono
          restricted={!incident.viewer_can_see_identity}
        />
      </dl>
      <p className="mt-2 text-[0.62rem] text-ink-subtle">
        Registration number not stored for this vehicle.
      </p>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 3. Incident summary                                                */
/* ------------------------------------------------------------------ */

function IncidentSummary({ alert }: { alert: AlertDetail }) {
  const measurement = measurementFor({
    ruleId: alert.rule_id,
    metric: alert.metric,
    unit: alert.unit,
  });

  return (
    <section aria-labelledby="incident-summary">
      <SectionHeading id="incident-summary" icon={<Info aria-hidden />}>
        Incident summary
      </SectionHeading>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-xs sm:grid-cols-3">
        <Fact label="Incident ID" value={alert.id} mono />
        <Fact
          label="Severity"
          value={alert.severity === "info" ? "Informational" : titleWord(alert.severity)}
        />
        <Fact label="Status" value={titleWord(alert.status)} />
        <Fact label="Affected system" value={alert.category ?? "Unspecified"} />
        <Fact label="First occurrence" value={formatDateTime(alert.first_seen_at)} />
        <Fact label="Most recent occurrence" value={formatDateTime(alert.last_seen_at)} />
        <Fact label="Total occurrences" value={String(alert.occurrence_count)} />
        <Fact label="Affected metric" value={measurement.label} />
        <Fact
          label="Confidence"
          value={
            alert.confidence === null
              ? "—"
              : `${formatPercent(alert.confidence)} (rule-engine score, not a calibrated probability)`
          }
        />
        <Fact
          label="Rule"
          value={alert.rule_id}
          mono
          hint="Internal detector identifier"
        />
      </dl>
      <p className="mt-2 rounded-md border border-line bg-surface-2 px-3 py-2 text-xs leading-relaxed text-ink-muted">
        {describeCondition(alert, measurement)}
      </p>
    </section>
  );
}

/**
 * A plain-language description of the detected condition. Built only from the
 * stored message plus the rule-aware measurement, so it never asserts more than
 * the evidence supports.
 */
function describeCondition(alert: AlertDetail, measurement: Measurement): string {
  const parts: string[] = [];
  if (alert.metric) {
    parts.push(
      `The vehicle reported a ${measurement.quantity === "change" ? "change in" : "reading of"} ${
        measurement.label
      }${measurement.unit ? ` in ${measurement.unit}` : ""}.`,
    );
  }
  parts.push(
    `This is a detected condition (rule ${alert.rule_id}); it is not by itself a confirmed component failure.`,
  );
  return parts.join(" ");
}

/* ------------------------------------------------------------------ */
/* 4. Telemetry evidence + operating conditions + chart               */
/* ------------------------------------------------------------------ */

function TelemetryEvidenceSection({
  vehicleId,
  alert,
  combustionEngine,
}: {
  vehicleId: string;
  alert: AlertDetail;
  combustionEngine: boolean;
}) {
  const metricMeasurement = measurementFor({ metric: alert.metric, unit: alert.unit });
  const alertMeasurement = measurementFor({
    ruleId: alert.rule_id,
    metric: alert.metric,
    unit: alert.unit,
  });
  const raw = alert.evidence ?? {};
  const stats = extractStats(raw);
  // The backend resolves the bounded range the metric may be charted over and
  // states its provenance. Older payloads carry the range on the finding
  // itself, so fall back to that rather than dropping a usable window.
  const analysisWindow = alert.analysis_window ?? null;
  const windowStart = analysisWindow?.start ?? str(raw.window_start);
  const windowEnd = analysisWindow?.end ?? str(raw.window_end);

  return (
    <section aria-labelledby="incident-telemetry">
      <SectionHeading id="incident-telemetry" icon={<Activity aria-hidden />}>
        Telemetry evidence
      </SectionHeading>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-lg border border-line bg-surface-2 px-3 py-3 text-xs sm:grid-cols-3">
        <Fact
          label={observedCaption(alertMeasurement)}
          value={formatMeasurement(alert.observed_value, alertMeasurement)}
        />
        <Fact
          label={thresholdCaption(alert.rule_id)}
          value={formatMeasurement(alert.threshold, alertMeasurement)}
        />
        <StatFact label="Minimum" value={stats.minimum} measurement={metricMeasurement} />
        <StatFact label="Maximum" value={stats.maximum} measurement={metricMeasurement} />
        <StatFact label="Mean" value={stats.mean} measurement={metricMeasurement} />
        <StatFact label="Median" value={stats.median} measurement={metricMeasurement} />
        <StatFact
          label="Samples"
          value={stats.sample_count}
          measurement={metricMeasurement}
          dimensionless
        />
        {alertMeasurement.quantity !== "change" ? (
          <StatFact
            label="Latest reading"
            value={stats.last}
            measurement={metricMeasurement}
          />
        ) : null}
        <Fact label="Window start" value={formatDateTime(windowStart)} />
        <Fact label="Window end" value={formatDateTime(windowEnd)} />
      </dl>

      <TelemetryChartBlock
        vehicleId={vehicleId}
        metric={alert.metric}
        windowStart={windowStart}
        windowEnd={windowEnd}
        analysisWindow={analysisWindow}
      />

      <OperatingConditions alert={alert} combustionEngine={combustionEngine} />
    </section>
  );
}

/**
 * Bounded before/during/after chart for the affected metric, reusing the
 * existing telemetry series endpoint and chart component. The window is the one
 * the rule actually recorded, recovered from the snapshot, or derived from the
 * detection timestamp and clearly labelled if derived. When there is no metric
 * or a usable window, or the series is empty, an explicit empty state is shown
 * rather than a fabricated series.
 */
function TelemetryChartBlock({
  vehicleId,
  metric,
  windowStart,
  windowEnd,
  analysisWindow,
}: {
  vehicleId: string;
  metric: string | null;
  windowStart: string | null;
  windowEnd: string | null;
  analysisWindow: AlertAnalysisWindow | null;
}) {
  const [zoom, setZoom] = React.useState<ZoomInterval | null>(null);

  const range = React.useMemo(() => {
    if (!metric || !windowStart || !windowEnd) return null;
    const start = new Date(windowStart).getTime();
    const end = new Date(windowEnd).getTime();
    if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return null;
    let lo = start - WINDOW_PAD_MS;
    let hi = end + WINDOW_PAD_MS;
    if (hi - lo > MAX_CHART_SPAN_MS) {
      // Keep the incident's own window centred rather than silently widening.
      const mid = (start + end) / 2;
      lo = mid - MAX_CHART_SPAN_MS / 2;
      hi = mid + MAX_CHART_SPAN_MS / 2;
    }
    return { startMs: lo, endMs: hi, incidentStartMs: start, incidentEndMs: end };
  }, [metric, windowStart, windowEnd]);

  const series = useRangeSeriesQuery(vehicleId, range);

  if (!metric || !range) {
    return (
      <div className="mt-3">
        <ChartEmpty
          title="Chart unavailable"
          description="This alert recorded no metric or analysis window, so there is no bounded history to chart. The evidence above is the recorded observation."
        />
      </div>
    );
  }

  if (series.isPending) {
    return (
      <div className="mt-3">
        <Skeleton className="h-[220px] w-full rounded-lg" />
      </div>
    );
  }

  if (series.isError) {
    return (
      <div className="mt-3">
        <ErrorState error={series.error} compact onRetry={() => series.refetch()} />
      </div>
    );
  }

  const points = series.data?.points ?? [];
  const hasData = points.some((point) => point.sample_count > 0);
  if (!hasData) {
    return (
      <div className="mt-3">
        <ChartEmpty
          title="No telemetry recorded for this window"
          description="The analysis window has no stored samples for this vehicle, so the metric cannot be charted. The numeric evidence above is what the rule observed."
        />
      </div>
    );
  }

  const label = metricMeta(metric)?.label ?? humanizeKey(metric);

  return (
    <div
      data-print-keep
      className="mt-3 rounded-lg border border-line bg-surface-2 p-3"
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-[0.68rem] font-semibold uppercase tracking-wider text-ink-subtle">
          {label} — before, during and after the incident
        </p>
        <p className="tabular text-[0.65rem] text-ink-subtle">
          {formatDateTime(new Date(range.startMs).toISOString())} →{" "}
          {formatDateTime(new Date(range.endMs).toISOString())}
        </p>
      </div>
      <div data-print-chart className="h-[220px] min-h-[220px]">
        <TelemetryChart
          samples={points}
          metrics={[metric]}
          timeWindow={{ startMs: range.startMs, endMs: range.endMs }}
          zoom={zoom}
          onZoomSelect={setZoom}
        />
      </div>
      <p className="mt-2 text-[0.62rem] text-ink-subtle">
        Real stored readings in this window; gaps are shown as gaps, never
        interpolated.{" "}
        {analysisWindow?.description ??
          `The analysis window the rule used is ${formatDateTime(new Date(range.incidentStartMs).toISOString())} → ${formatDateTime(new Date(range.incidentEndMs).toISOString())}.`}
      </p>
    </div>
  );
}

/**
 * Operating conditions at the time of the event, read from the recorded
 * evidence and the latest sample metadata. Combustion-only fields are only
 * shown when the vehicle is positively identified as having a combustion
 * engine.
 */
function OperatingConditions({
  alert,
  combustionEngine,
}: {
  alert: AlertDetail;
  combustionEngine: boolean;
}) {
  const raw = alert.evidence ?? {};
  const conditions = extractConditions(raw);
  const entries = conditions.filter(
    ([key]) => combustionEngine || !COMBUSTION_ONLY.has(key),
  );

  return (
    <div className="mt-3">
      <p className="mb-1.5 flex items-center gap-1.5 text-[0.68rem] font-semibold uppercase tracking-wider text-ink-subtle">
        <Gauge className="size-3" aria-hidden />
        Operating conditions at detection
      </p>
      {entries.length === 0 ? (
        <p className="flex items-center gap-1.5 text-xs text-ink-subtle">
          <MapPin className="size-3.5" aria-hidden />
          No operating conditions were recorded with this alert.
        </p>
      ) : (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs sm:grid-cols-3">
          {entries.map(([key, value]) => {
            const meta = metricMeta(key);
            return (
              <div key={key} className="min-w-0">
                <dt className="text-[0.62rem] uppercase tracking-wider text-ink-subtle">
                  {meta?.label ?? humanizeKey(key)}
                </dt>
                <dd className="tabular mt-0.5 break-words text-ink">
                  {typeof value === "number"
                    ? `${value}${meta?.unit ? ` ${meta.unit}` : ""}`
                    : String(value)}
                </dd>
              </div>
            );
          })}
        </dl>
      )}
    </div>
  );
}

/** Metrics only meaningful for a combustion engine. */
const COMBUSTION_ONLY: ReadonlySet<string> = new Set([
  "rpm",
  "engine_load",
  "throttle_position",
  "oil_temperature",
  "intake_air_temperature",
  "fuel_level",
  "engine_runtime",
]);

/* ------------------------------------------------------------------ */
/* 5. Diagnosis & recommended actions                                 */
/* ------------------------------------------------------------------ */

function DiagnosisSection({ alert }: { alert: AlertDetail }) {
  const raw = alert.evidence ?? {};
  const ruleIds = Array.isArray(raw.rule_ids)
    ? (raw.rule_ids as unknown[]).filter((item): item is string => typeof item === "string")
    : [];
  const guidance = str(raw.manufacturer_guidance);

  return (
    <section aria-labelledby="incident-diagnosis">
      <SectionHeading id="incident-diagnosis" icon={<Wrench aria-hidden />}>
        Diagnosis &amp; recommended actions
      </SectionHeading>

      <InlineAlert tone="info" className="mb-2">
        This alert is a <strong>detected condition</strong>. Anything below is an
        inferred or rule-based suggestion, not a confirmed component failure.
      </InlineAlert>

      {ruleIds.length > 0 ? (
        <div className="rounded-lg border border-line bg-surface-2 px-3 py-2.5">
          <p className="text-[0.65rem] uppercase tracking-wider text-ink-subtle">
            Rules that contributed
          </p>
          <ul className="mt-1 flex flex-wrap gap-1.5">
            {ruleIds.map((rule) => (
              <li key={rule}>
                <Badge tone="neutral" size="sm">
                  <span className="font-mono">{rule}</span>
                </Badge>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="mt-2 space-y-2">
        <DiagnosisItem
          label="Likely cause"
          value={possibleCauseFor(alert)}
          tone="inferred"
        />
        <DiagnosisItem
          label="Recommended next checks"
          value={recommendedChecksFor(alert)}
          tone="suggested"
        />
        {guidance ? (
          <DiagnosisItem label="Manufacturer guidance" value={guidance} tone="suggested" />
        ) : null}
      </div>

      {alert.severity === "critical" || alert.severity === "warning" ? (
        <InlineAlert tone="attention" className="mt-2" title="Safety note">
          Treat this as a prompt to inspect, not as a clearance to keep driving.
          Follow the vehicle manufacturer&apos;s guidance for this condition; stop and
          seek professional help if symptoms escalate.
        </InlineAlert>
      ) : null}
    </section>
  );
}

function DiagnosisItem({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone: "inferred" | "suggested";
}) {
  return (
    <div className="rounded-lg border border-line bg-surface-2 px-3 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[0.65rem] uppercase tracking-wider text-ink-subtle">{label}</p>
        <Badge tone="neutral" size="sm">
          {tone === "inferred" ? "inferred" : "suggested"}
        </Badge>
      </div>
      <p className="mt-1 text-xs leading-relaxed text-ink-muted">{value}</p>
    </div>
  );
}

/**
 * A cautious, generic cause description derived from the alert's own category
 * and measurement. It never claims a component has failed; it points at what is
 * worth checking. When nothing specific can be said, it says so.
 */
function possibleCauseFor(alert: AlertDetail): string {
  if (alert.category) {
    return `The recorded category for this condition is "${alert.category}". The rule engine flagged an out-of-range ${alert.metric ?? "measurement"}; the underlying cause is not established by this alert alone and needs investigation.`;
  }
  return "No specific cause is established by this alert. It records a detected condition only; further diagnosis is needed.";
}

function recommendedChecksFor(alert: AlertDetail): string {
  const metric = alert.metric ? humanizeKey(alert.metric).toLowerCase() : "the affected metric";
  const checks = [
    `Confirm the ${metric} reading against a fresh telemetry sample.`,
    "Inspect the sensor and wiring associated with this measurement.",
  ];
  if (alert.category?.toLowerCase().includes("thermal") || alert.category?.toLowerCase().includes("temperature")) {
    checks.push("Check coolant or oil level and the cooling system for leaks or a failing thermostat.");
  }
  checks.push("If the condition persists, arrange a professional inspection.");
  return checks.join(" ");
}

/* ------------------------------------------------------------------ */
/* 6. Occurrence history / audit lifecycle                            */
/* ------------------------------------------------------------------ */

const EVENT_LABEL: Record<string, string> = {
  created: "Incident created",
  recurred: "Condition recurred",
  acknowledged: "Acknowledged",
  resolved: "Resolved",
};

function AuditHistorySection({ alert }: { alert: AlertDetail }) {
  // `actor_user_id` is the authoritative actor: null means the lifecycle
  // transition was performed by the system itself, not a person. The name of
  // the acting user is not exposed by the alert API, so it is not guessed at
  // from note text.
  const actor = (event: AlertEventItem): string =>
    event.actor_user_id === null ? "System" : "Technician";

  return (
    <section aria-labelledby="incident-audit">
      <SectionHeading id="incident-audit" icon={<Clock aria-hidden />}>
        Occurrence &amp; audit history
      </SectionHeading>

      {alert.occurrence_count > 1 ? (
        <p className="mb-2 text-xs text-ink-muted">
          This alert has recurred <strong>{alert.occurrence_count}</strong> times.
          A recurrence updates this incident; only a recurrence after resolution
          starts a new incident.
        </p>
      ) : null}

      {alert.events.length === 0 ? (
        <p className="text-xs text-ink-subtle">No transitions recorded yet.</p>
      ) : (
        <ul className="space-y-1.5">
          {alert.events.map((event) => (
            <li
              key={event.id}
              className="rounded-md border border-line bg-surface-2 px-3 py-2 text-xs"
            >
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="font-medium text-ink">
                  {EVENT_LABEL[event.event_type] ?? humanizeKey(event.event_type)}
                </span>
                {event.from_status || event.to_status ? (
                  <span className="text-[0.65rem] uppercase tracking-wider text-ink-subtle">
                    {event.from_status ?? "—"} → {event.to_status ?? "—"}
                  </span>
                ) : null}
                <span className="text-[0.65rem] text-ink-subtle">{actor(event)}</span>
                <span className="tabular ml-auto text-[0.65rem] text-ink-subtle">
                  {formatDateTime(event.created_at)}
                </span>
              </div>
              {event.note ? (
                <p className="mt-1 text-ink-muted">“{event.note}”</p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* 7. Technical details (collapsed by default)                        */
/* ------------------------------------------------------------------ */

function TechnicalDetailsSection({ alert }: { alert: AlertDetail }) {
  const raw = alert.evidence ?? {};
  const stats = extractStats(raw);

  return (
    <details className="group rounded-lg border border-line bg-surface-2">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3 py-2.5 text-[0.68rem] font-semibold uppercase tracking-wider text-ink-subtle focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal-400">
        <span>Technical details</span>
        <ChevronDown
          className="size-4 transition-transform group-open:rotate-180"
          aria-hidden
        />
      </summary>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 border-t border-line px-3 py-3 text-xs sm:grid-cols-3">
        <CopyFact label="Incident ID" value={alert.id} />
        <CopyFact label="Vehicle ID" value={alert.vehicle_id} />
        <CopyFact label="Rule ID" value={alert.rule_id} />
        <Fact label="Category" value={alert.category ?? "—"} />
        <CopyFact
          label="Analysis run ID"
          value={alert.simulation_run_id ?? "current session"}
        />
        <CopyFact
          label="Snapshot ID"
          value={alert.snapshot_id ?? "—"}
        />
        <Fact label="Detection timestamp" value={formatDateTime(alert.first_seen_at)} />
        <Fact label="Window start" value={formatDateTime(str(raw.window_start))} />
        <Fact label="Window end" value={formatDateTime(str(raw.window_end))} />
        <Fact
          label="Telemetry samples"
          value={stats.sample_count === null ? "—" : String(stats.sample_count)}
        />
        <Fact label="Last telemetry received" value={formatDateTime(alert.last_seen_at)} />
        <CopyFact label="Source event" value={str(raw.source_event_id) ?? "—"} />
      </dl>
    </details>
  );
}

/** A technical identifier rendered monospaced with a copy-to-clipboard button. */
function CopyFact({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = React.useState(false);
  const copyable = value !== "—" && value !== "current session";

  const copy = async () => {
    if (!copyable) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard access can be denied; the value stays selectable text.
    }
  };

  return (
    <div className="min-w-0">
      <dt className="text-[0.62rem] uppercase tracking-wider text-ink-subtle">{label}</dt>
      <dd className="mt-0.5 flex items-center gap-1.5">
        <span className="break-all font-mono text-[0.68rem] text-ink">{value}</span>
        {copyable ? (
          <button
            type="button"
            onClick={copy}
            aria-label={`Copy ${label}`}
            className="shrink-0 rounded p-0.5 text-ink-subtle transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal-400 print:hidden"
          >
            {copied ? (
              <ClipboardCheck className="size-3" aria-hidden />
            ) : (
              <Clipboard className="size-3" aria-hidden />
            )}
          </button>
        ) : null}
      </dd>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Shared building blocks                                             */
/* ------------------------------------------------------------------ */

function SectionHeading({
  id,
  icon,
  children,
}: {
  id: string;
  icon: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <h3
      id={id}
      className="mb-2 flex items-center gap-1.5 text-[0.68rem] font-semibold uppercase tracking-wider text-ink-subtle"
    >
      {icon}
      {children}
    </h3>
  );
}

function CardLabel({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-[0.62rem] font-semibold uppercase tracking-wider text-ink-subtle">
      {children}
    </p>
  );
}

function Row({
  label,
  value,
  mono = false,
  restricted = false,
}: {
  label: string;
  value: string | null | undefined;
  mono?: boolean;
  restricted?: boolean;
}) {
  return (
    <div className="flex flex-wrap gap-x-2">
      <dt className="text-ink-subtle">{label}</dt>
      <dd className={cn("min-w-0 break-words text-ink", mono && "font-mono text-[0.68rem]")}>
        {restricted && !value ? (
          <span className="text-ink-subtle">Restricted</span>
        ) : value ? (
          value
        ) : (
          <span className="text-ink-subtle">Not available</span>
        )}
      </dd>
    </div>
  );
}

function Fact({
  label,
  value,
  mono = false,
  hint,
}: {
  label: string;
  value: string;
  mono?: boolean;
  hint?: string;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-[0.62rem] uppercase tracking-wider text-ink-subtle">{label}</dt>
      <dd className={cn("mt-0.5 break-words text-ink", mono && "font-mono text-[0.68rem]")}>
        {value}
      </dd>
      {hint ? <p className="mt-0.5 text-[0.6rem] text-ink-subtle">{hint}</p> : null}
    </div>
  );
}

function StatFact({
  label,
  value,
  measurement,
  dimensionless = false,
}: {
  label: string;
  value: number | null;
  measurement: Measurement;
  dimensionless?: boolean;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-[0.62rem] uppercase tracking-wider text-ink-subtle">{label}</dt>
      <dd className="tabular mt-0.5 break-words text-ink">
        {value === null ? "—" : dimensionless ? String(value) : formatMeasurement(value, measurement)}
      </dd>
    </div>
  );
}

function ChartEmpty({ title, description }: { title: string; description: string }) {
  return (
    <div className="rounded-lg border border-dashed border-line px-3 py-6 text-center">
      <p className="text-xs font-medium text-ink">{title}</p>
      <p className="mx-auto mt-1 max-w-md text-[0.68rem] leading-relaxed text-ink-subtle">
        {description}
      </p>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

function str(value: unknown): string | null {
  if (typeof value === "string" && value.length > 0) return value;
  return null;
}

interface EvidenceStats {
  sample_count: number | null;
  minimum: number | null;
  maximum: number | null;
  mean: number | null;
  median: number | null;
  last: number | null;
}

/**
 * The per-sample statistics the rule engine records, read from the nested
 * `evidence` object. Missing values stay `null` — never zero — so the UI shows
 * an honest dash rather than a fabricated number.
 */
function extractStats(raw: Record<string, unknown>): EvidenceStats {
  const nested = raw.evidence;
  const source =
    nested && typeof nested === "object" && !Array.isArray(nested)
      ? (nested as Record<string, unknown>)
      : {};
  const num = (key: string): number | null => {
    const value = source[key] ?? raw[key];
    return typeof value === "number" ? value : null;
  };
  return {
    sample_count: num("sample_count"),
    minimum: num("minimum"),
    maximum: num("maximum"),
    mean: num("mean"),
    median: num("median"),
    last: num("last"),
  };
}

/** Recorded operating conditions present in the alert's finding. */
function extractConditions(raw: Record<string, unknown>): Array<[string, number | string]> {
  const keys = [
    "speed",
    "rpm",
    "engine_load",
    "throttle_position",
    "coolant_temperature",
    "oil_temperature",
    "battery_voltage",
    "battery_state_of_charge",
    "fuel_level",
    "intake_air_temperature",
    "engine_runtime",
    "odometer",
    "ignition_state",
  ];
  const out: Array<[string, number | string]> = [];
  for (const key of keys) {
    const value = raw[key];
    if (typeof value === "number" || typeof value === "string") {
      out.push([key, value]);
    }
  }
  return out;
}

function titleWord(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function useRangeSeriesQuery(
  vehicleId: string,
  range: { startMs: number; endMs: number } | null,
) {
  const startIso = range ? new Date(range.startMs).toISOString() : "";
  const endIso = range ? new Date(range.endMs).toISOString() : "";
  return useQuery({
    queryKey: queryKeys.telemetrySeries(vehicleId, "incident", startIso, endIso),
    queryFn: ({ signal }) =>
      telemetryApi.series(
        vehicleId,
        { startTime: startIso, endTime: endIso, maxPoints: TELEMETRY_SERIES_MAX_POINTS },
        signal,
      ),
    enabled: Boolean(vehicleId) && range !== null,
    refetchInterval: false,
    staleTime: 5_000,
  });
}
