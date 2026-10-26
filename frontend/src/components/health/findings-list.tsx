"use client";

import * as React from "react";
import { ChevronRight, Gauge, Wrench } from "lucide-react";
import { SeverityBadge } from "@/components/health/health-visuals";
import { SEVERITY_RANK } from "@/lib/metrics";
import {
  formatMeasurement,
  measurementFor,
  observedCaption,
  thresholdCaption,
  type Measurement,
} from "@/lib/measurements";
import { cn } from "@/lib/utils";
import type { Finding } from "@/types/api";

/**
 * Deterministic rule findings from the health engine.
 *
 * These come from `HealthContextResponse.findings`, i.e. the rule engine — never
 * from the LLM. Each finding shows the observed value against the threshold that
 * triggered it so a driver can judge it themselves. Units and semantics come
 * from the shared measurement registry, so a temperature *change* is never shown
 * as an absolute temperature and a coverage ratio is shown as a percentage.
 */
export function FindingsList({
  findings,
  className,
  dense = false,
}: {
  findings: readonly Finding[];
  className?: string;
  dense?: boolean;
}) {
  const sorted = React.useMemo(
    () =>
      [...findings].sort(
        (a, b) =>
          SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
          a.category.localeCompare(b.category),
      ),
    [findings],
  );

  if (sorted.length === 0) {
    return (
      <p className={cn("text-xs leading-relaxed text-ink-subtle", className)}>
        No rule fired in this window. Every monitored metric stayed inside its
        expected range.
      </p>
    );
  }

  return (
    <ul className={cn("space-y-2", className)}>
      {sorted.map((finding, index) => (
        <li key={`${finding.rule_id}-${finding.metric ?? "none"}-${index}`}>
          <FindingRow finding={finding} dense={dense} />
        </li>
      ))}
    </ul>
  );
}

function FindingRow({ finding, dense }: { finding: Finding; dense: boolean }) {
  // The observed/threshold values carry the rule's semantics (an absolute
  // reading vs. a change vs. a ratio).
  const measurement = measurementFor({
    ruleId: finding.rule_id,
    metric: finding.metric,
    unit: finding.unit,
    quantity: finding.quantity ?? null,
  });
  // The rule evidence block holds absolute statistics of the underlying metric,
  // so it is rendered with the metric's own unit — never the change semantics.
  const metricMeasurement = measurementFor({
    metric: finding.metric,
    unit: finding.unit,
  });

  return (
    <details className="group rounded-lg border border-line bg-surface-2 transition-colors open:border-line-strong">
      <summary className="flex cursor-pointer list-none items-start gap-2.5 rounded-lg px-3 py-2.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal-400">
        <ChevronRight
          className="mt-0.5 size-3.5 shrink-0 text-ink-subtle transition-transform group-open:rotate-90"
          aria-hidden
        />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <SeverityBadge severity={finding.severity} />
            <span className="text-xs text-ink-muted">{finding.category}</span>
            {finding.metric ? (
              <span className="rounded border border-line px-1 text-[0.62rem] text-ink-subtle">
                {measurement.label}
              </span>
            ) : null}
          </span>
          <span className="mt-1.5 block text-sm leading-snug text-ink">
            {finding.message}
          </span>
          {!dense ? (
            <span className="tabular mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.68rem] text-ink-subtle">
              {finding.observed_value !== null ? (
                <span>
                  {observedCaption(measurement)}{" "}
                  <span className="font-medium text-ink-muted">
                    {formatMeasurement(finding.observed_value, measurement)}
                  </span>
                </span>
              ) : null}
              {finding.threshold !== null ? (
                <span>
                  {thresholdCaption(finding.rule_id)}{" "}
                  <span className="font-medium text-ink-muted">
                    {formatMeasurement(finding.threshold, measurement)}
                  </span>
                </span>
              ) : null}
              {finding.confidence !== null ? (
                <span>
                  confidence{" "}
                  <span className="font-medium text-ink-muted">
                    {(finding.confidence * 100).toFixed(0)}%
                  </span>
                </span>
              ) : null}
            </span>
          ) : null}
        </span>
      </summary>

      <div className="border-t border-line px-3 py-2.5 text-xs text-ink-subtle">
        <p className="mb-1.5 font-mono text-[0.65rem] uppercase tracking-wider">
          {finding.rule_id}
        </p>
        {finding.window_start && finding.window_end ? (
          <p className="mb-1.5">
            analysis window {formatTime(finding.window_start)} →{" "}
            {formatTime(finding.window_end)}
          </p>
        ) : null}
        {Object.keys(finding.evidence ?? {}).length > 0 ? (
          <details className="group/ev">
            <summary className="inline-flex cursor-pointer items-center gap-1 rounded text-[0.68rem] text-ink-muted hover:text-ink">
              <Gauge className="size-3" aria-hidden />
              rule evidence
            </summary>
            <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 font-mono text-[0.65rem]">
              {Object.entries(finding.evidence ?? {}).map(([key, value]) => (
                <React.Fragment key={key}>
                  <dt className="text-ink-subtle">{EVIDENCE_LABEL[key] ?? key}</dt>
                  <dd className="break-all text-ink-muted">
                    {renderEvidenceValue(key, value, metricMeasurement)}
                  </dd>
                </React.Fragment>
              ))}
            </dl>
          </details>
        ) : null}
      </div>
    </details>
  );
}

/** Human labels for the keys the rule engine puts in `Finding.evidence`. */
const EVIDENCE_LABEL: Record<string, string> = {
  sample_count: "Samples",
  mean: "Mean",
  median: "Median",
  minimum: "Minimum",
  maximum: "Maximum",
};

function renderEvidenceValue(
  key: string,
  value: unknown,
  measurement: Measurement,
): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "number") {
    // Absolute per-sample statistics carry the metric's physical unit;
    // sample counts are dimensionless integers.
    if (key === "sample_count") return String(value);
    return formatMeasurement(value, measurement);
  }
  if (typeof value === "string" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

function formatTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Compact list of suggested next steps, ordered by priority. */
export function ActionHints({ hints }: { hints: readonly string[] }) {
  if (hints.length === 0) return null;
  return (
    <ul className="space-y-1.5">
      {hints.map((hint) => (
        <li key={hint} className="flex gap-2 text-xs leading-relaxed text-ink-muted">
          <Wrench className="mt-0.5 size-3 shrink-0 text-ink-subtle" aria-hidden />
          <span>{hint}</span>
        </li>
      ))}
    </ul>
  );
}
