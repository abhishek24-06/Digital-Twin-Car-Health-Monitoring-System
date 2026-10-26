"use client";

import * as React from "react";
import {
  summarizeMetricRanges,
  type MetricRangeSummary,
} from "@/components/health/telemetry-chart";
import { cn } from "@/lib/utils";

/**
 * Compact per-metric readout above a chart: latest value, observed min/max and
 * the real span for the visible window.
 *
 * This exists to answer a question the line alone cannot: *is this flat because
 * the sensor is steady, or because nothing was recorded?* Every number comes
 * from actual returned readings (`summarizeMetricRanges` skips gaps instead of
 * zero-filling), and a genuinely constant series is labelled **Constant** — it
 * is never dressed up as a trend, and a metric with no readings is labelled
 * **No data** rather than drawn at zero.
 */

export interface MetricSummaryStripProps {
  rows: readonly Record<string, string | number | null>[];
  metrics: readonly string[];
  className?: string;
}

function formatValue(value: number | null, decimals: number): string {
  return value === null ? "—" : value.toFixed(decimals);
}

export function MetricSummaryStrip({ rows, metrics, className }: MetricSummaryStripProps) {
  const summaries = React.useMemo(
    () => summarizeMetricRanges(rows, metrics),
    [rows, metrics],
  );
  if (summaries.length === 0) return null;

  return (
    <ul
      className={cn("flex flex-wrap gap-x-4 gap-y-1", className)}
      data-testid="telemetry-metric-summary"
    >
      {summaries.map((summary) => (
        <MetricSummaryItem key={summary.key} summary={summary} />
      ))}
    </ul>
  );
}

function MetricSummaryItem({ summary }: { summary: MetricRangeSummary }) {
  const { decimals, unit } = summary;

  if (summary.missing) {
    return (
      <li
        className="text-[0.68rem] text-ink-subtle"
        data-testid={`telemetry-summary-${summary.key}`}
        data-state="missing"
      >
        <span className="text-ink-muted">{summary.label}</span> · No data
      </li>
    );
  }

  return (
    <li
      className="tabular flex items-baseline gap-1.5 text-[0.68rem] text-ink-subtle"
      data-testid={`telemetry-summary-${summary.key}`}
      data-state={summary.constant ? "constant" : "varying"}
    >
      <span className="font-medium text-ink-muted">{summary.label}</span>
      <span className="text-ink">
        {formatValue(summary.latest, decimals)}
        {unit ? <span className="text-ink-subtle"> {unit}</span> : null}
      </span>
      {summary.constant ? (
        <span
          className="rounded-sm bg-surface-3 px-1 py-px text-[0.62rem] text-ink-subtle"
          title={`Every one of the ${summary.count} samples in this window read the same value.`}
        >
          Constant
        </span>
      ) : (
        <span className="text-ink-subtle">
          · {formatValue(summary.min, decimals)}–{formatValue(summary.max, decimals)}
          {unit ? ` ${unit}` : ""}
        </span>
      )}
    </li>
  );
}
