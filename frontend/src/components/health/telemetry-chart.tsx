"use client";

import * as React from "react";
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceArea,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  XAxis,
  YAxis,
} from "recharts";
import { METRIC_PANELS, metricMeta } from "@/lib/metrics";
import { cn } from "@/lib/utils";

/**
 * Multi-metric telemetry chart.
 *
 * Recharts is rendered client-side only (see the `use client` boundary) and is
 * given an explicit `min-h` so the responsive container never collapses. Values
 * are ordered oldest → newest for the x-axis; the API returns newest first.
 */

export interface SeriesSpec {
  key: string;
  color: string;
  /** Override the palette when a metric appears twice. */
  axis?: "left" | "right";
}

/**
 * Series colour per telemetry metric, keyed by the metric identifiers in
 * `METRICS` (`@/lib/metrics`) and valued by the matching `--series-*` token
 * defined in `src/app/globals.css`.
 *
 * Colour is a pure function of the metric key — never of array position or
 * visibility — so a series keeps its colour when other series are reordered,
 * hidden or shown, and the legend, tooltip swatches, sparklines and metric
 * tiles all resolve the same colour through `seriesColor`. Every metric has
 * its own token; no two metrics share a colour. Unknown metrics fall back to
 * `SERIES_FALLBACK_COLOR` (dashed) via `seriesColor` rather than borrowing a
 * known metric's colour.
 */
export const SERIES_COLORS: Readonly<Record<string, string>> = {
  coolant_temperature: "var(--series-coolant-temperature)",
  oil_temperature: "var(--series-oil-temperature)",
  battery_voltage: "var(--series-battery-voltage)",
  engine_load: "var(--series-engine-load)",
  rpm: "var(--series-rpm)",
  fuel_level: "var(--series-fuel-level)",
  speed: "var(--series-speed)",
  intake_air_temperature: "var(--series-intake-air-temperature)",
  throttle_position: "var(--series-throttle-position)",
  engine_runtime: "var(--series-engine-runtime)",
  odometer: "var(--series-odometer)",
};

/** Deterministic colour for any metric, including ones with no token. */
export const SERIES_FALLBACK_COLOR = "var(--series-fallback)";

/** Unknown series are dashed so they never impersonate a known metric. */
export const UNKNOWN_SERIES_DASH = "4 3";

export function seriesColor(key: string): string {
  return SERIES_COLORS[key] ?? SERIES_FALLBACK_COLOR;
}

/** Dash pattern for a series: defined metrics are solid, unknowns dashed. */
export function seriesDash(key: string): string | undefined {
  return SERIES_COLORS[key] ? undefined : UNKNOWN_SERIES_DASH;
}

export interface SeriesAppearance {
  key: string;
  /** Legend/tooltip display name (metric label plus its unit, when known). */
  name: string;
  color: string;
  dash?: string;
}

/**
 * Name + colour per metric — the single source for the `<Line>` strokes
 * (which recharts' legend mirrors) and the tooltip swatches, so the legend
 * and the tooltip can never disagree about which colour a metric has.
 * Pure per key: reordering `metrics` never changes an entry's colour.
 */
export function buildSeriesAppearance(
  metrics: readonly string[],
): SeriesAppearance[] {
  return metrics.map((key) => {
    const meta = metricMeta(key);
    return {
      key,
      name: meta
        ? `${meta.label}${meta.unit ? ` (${meta.unit})` : ""}`
        : key,
      color: seriesColor(key),
      dash: seriesDash(key),
    };
  });
}

interface ChartRow extends Record<string, string | number | null> {
  ts: number;
}

export interface UnitAxisGroup {
  /** Display unit shared by every metric on this axis ("" when unknown). */
  unit: string;
  metrics: string[];
  /**
   * Shared explicit domain, set only when every metric in the group declares
   * the same one (e.g. the 0–100 percent metrics).
   */
  domain?: [number, number];
}

/**
 * Group metrics by display unit so incompatible units never share a scale.
 *
 * The chart used to alternate series across two axes by position, which put
 * RPM (0–8000) on the same auto domain as °C/V series and flattened them.
 * Groups preserve selection order: the first group takes the left axis, the
 * rest stack on the right.
 */
export function groupMetricsByUnit(metrics: readonly string[]): UnitAxisGroup[] {
  const groups: UnitAxisGroup[] = [];
  for (const key of metrics) {
    const unit = metricMeta(key)?.unit ?? "";
    let group = groups.find((candidate) => candidate.unit === unit);
    if (!group) {
      group = { unit, metrics: [] };
      groups.push(group);
    }
    group.metrics.push(key);
  }
  return groups.map((group) => {
    const domains = group.metrics.map((key) => metricMeta(key)?.domain);
    const first = domains[0];
    const shared =
      first !== undefined &&
      domains.every((domain) => domain?.[0] === first[0] && domain?.[1] === first[1])
        ? first
        : undefined;
    return { ...group, domain: shared };
  });
}

export function axisIdForUnit(unit: string): string {
  return `unit:${unit}`;
}

/* ------------------------------------------------------------------ */
/* Small multiples (combined "All metrics" mode)                       */
/* ------------------------------------------------------------------ */

/**
 * One unit's axis inside a panel, with a short human label.
 *
 * A panel can legitimately need more than one scale (engine mixes rpm, % and
 * km/h). Rather than leaving an unexplained column of ticks on the right, each
 * secondary axis carries a self-describing label — "rpm", "%", "km/h" — so a
 * tick value is never ambiguous. The first group is the panel's primary
 * (left) axis; the rest sit on the right with their unit spelled out.
 */
export interface PanelAxis {
  unit: string;
  /** Short axis caption, e.g. `rpm`, `%`, `km/h`, `°C`. */
  label: string;
  /** Which side of the plot the axis is drawn on. */
  orientation: "left" | "right";
  metrics: string[];
  /** Shared explicit domain, only when every metric in the group agrees. */
  domain?: [number, number];
  /** Axis identifier shared by its `<YAxis>` and every `<Line>` on it. */
  axisId: string;
}

/** A single compact chart in the stacked combined view. */
export interface ChartPanel {
  key: string;
  label: string;
  description: string;
  /** Metric keys actually plotted (already filtered to the visible ones). */
  metrics: string[];
  /** Left axis first, then any additional right-side axes. */
  axes: PanelAxis[];
}

/**
 * Assign metrics to axis groups and mark the left/right split.
 *
 * Reuses `groupMetricsByUnit` so an axis is still exactly one display unit —
 * rpm never shares a scale with °C or V — and adds the orientation and the
 * short axis label. The group that appears first in `metrics` order becomes
 * the primary left axis, keeping the layout stable and predictable.
 */
export function buildPanelAxes(metrics: readonly string[]): PanelAxis[] {
  return groupMetricsByUnit(metrics).map((group, index) => ({
    unit: group.unit,
    label: group.unit || "value",
    orientation: index === 0 ? "left" : "right",
    metrics: group.metrics,
    domain: group.domain,
    axisId: axisIdForUnit(group.unit),
  }));
}

/**
 * Split the visible metrics into the combined view's stacked panels.
 *
 * Uses the canonical `METRIC_PANELS` layout (derived from the focused groups)
 * and keeps only metrics that are both in the panel's family and currently
 * visible. Empty panels are dropped, so hiding every metric of one family
 * removes that chart instead of leaving an empty frame. Metrics that are not
 * part of any panel (unknown keys) fall into a trailing panel rather than
 * disappearing silently.
 *
 * The returned metrics keep the panel's registry order, not the selection
 * order: across panels, a stable reading order matters more than click order,
 * and colour is keyed by metric so order never changes appearance.
 */
export function chartPanelsFor(metrics: readonly string[]): ChartPanel[] {
  const visible = new Set(metrics);
  const assigned = new Set<string>();
  const panels: ChartPanel[] = [];

  for (const panel of METRIC_PANELS) {
    const panelMetrics = panel.metrics.filter((key) => visible.has(key));
    if (panelMetrics.length === 0) continue;
    panelMetrics.forEach((key) => assigned.add(key));
    panels.push({
      key: panel.key,
      label: panel.label,
      description: panel.description,
      metrics: panelMetrics,
      axes: buildPanelAxes(panelMetrics),
    });
  }

  const leftovers = metrics.filter((key) => !assigned.has(key));
  if (leftovers.length > 0) {
    panels.push({
      key: "other",
      label: "Other",
      description: "Metrics without a defined panel.",
      metrics: leftovers,
      axes: buildPanelAxes(leftovers),
    });
  }

  return panels;
}

/**
 * Fixed pixel width reserved for each right-side (secondary) axis.
 *
 * Every panel in the combined view reserves the same total right slot — the
 * widest panel's axis count times this value — so the *plot* area (and thus the
 * shared time axis) is pixel-identical across all stacked charts even when one
 * panel needs two secondary scales and another needs none. Without this the
 * panel with fewer axes would be wider and its time axis would drift out of
 * alignment with the others.
 */
export const RIGHT_AXIS_WIDTH = 52;

/** Left (primary) axis width, identical in every panel. */
export const LEFT_AXIS_WIDTH = 48;

/**
 * Unique ids for the invisible right axes that pad a panel out to a shared
 * right slot, so its plot aligns with the widest panel in the stack.
 *
 * Returns one id per *unused* right-axis slot; a panel already using every
 * reserved slot yields none. Ids are stable and cannot collide with a real
 * axis id (`unit:` prefixed), which keeps recharts' axis lookup unambiguous.
 */
export function spacerAxisIds(
  axes: readonly PanelAxis[],
  reservedRightAxes: number,
): string[] {
  const usedRight = axes.filter((axis) => axis.orientation === "right").length;
  const missing = Math.max(0, reservedRightAxes - usedRight);
  return Array.from({ length: missing }, (_, index) => `spacer:${index}`);
}

/**
 * Build chart rows oldest → newest from API samples (the paginated list
 * arrives newest first, the series is already chronological — sorting both
 * ways is harmless and keeps the x-axis honest). Non-numeric values become
 * gaps, and gaps are drawn as gaps (`TELEMETRY_LINE_PROPS` keeps
 * `connectNulls` off) — a bucket with no reading breaks the line, it is never
 * bridged with a fabricated straight segment and never rendered as zero.
 *
 * Only `timestamp` is required, so raw `TelemetryResponse` rows and
 * server-bucketed `TelemetrySeriesPoint`s (which carry `sample_count` and no
 * `id`) both fit.
 */
export function buildChartRows(
  samples: readonly { timestamp: string }[],
  metrics: readonly string[],
): ChartRow[] {
  return [...samples]
    .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime())
    .map((sample) => {
      const row: ChartRow = { ts: new Date(sample.timestamp).getTime() };
      const source: Record<string, unknown> = sample;
      for (const key of metrics) {
        const value = source[key];
        row[key] = typeof value === "number" ? value : null;
      }
      return row;
    });
}

/**
 * The plotted time domain follows the returned data — never a fixed range —
 * so short and wide windows alike start and end exactly where the data does.
 * This is the fallback for charts fed samples without an explicit window.
 */
export const X_AXIS_DOMAIN: ["dataMin", "dataMax"] = ["dataMin", "dataMax"];

/** The exact requested window, used to show coverage *within* the range. */
export interface TelemetryTimeWindow {
  startMs: number;
  endMs: number;
}

/**
 * X-axis domain for one chart.
 *
 * When the caller knows the requested window (the explorer always does — the
 * same bounds drive the label and the query), the axis spans that window
 * exactly, so telemetry that only covers its tail sits visibly at the right
 * edge instead of being stretched across the full width. Without a window the
 * axis follows the returned data. Exported for tests.
 */
export function xAxisDomainFor(
  timeWindow?: TelemetryTimeWindow | null,
): ["dataMin", "dataMax"] | [number, number] {
  return timeWindow ? [timeWindow.startMs, timeWindow.endMs] : X_AXIS_DOMAIN;
}

/**
 * One chart's share of the shared zoom, held by the explorer.
 *
 * Zoom is deliberately **not** per-chart state: a single interval in the
 * explorer drives every panel, so selecting a range in any chart narrows them
 * all and one Reset restores the whole window. Charts only ever *read* it (for
 * the x-domain) and *report* a new selection upwards.
 */
export interface ZoomInterval {
  startMs: number;
  endMs: number;
}

/**
 * Resolve the x-axis domain for one chart from the window plus optional zoom.
 *
 * Zoom is clamped to the window and rejected when it is degenerate or
 * effectively the whole window, so a stray click can never produce a collapsed
 * or inverted axis. Returns the plain window domain when there is no usable
 * zoom. Exported for tests.
 */
export function xAxisDomainForZoom(
  window: TelemetryTimeWindow | null | undefined,
  zoom: ZoomInterval | null | undefined,
): ["dataMin", "dataMax"] | [number, number] {
  const base = xAxisDomainFor(window);
  if (!window || !zoom) return base;
  const start = Math.max(window.startMs, Math.min(zoom.startMs, zoom.endMs));
  const end = Math.min(window.endMs, Math.max(zoom.startMs, zoom.endMs));
  // Ignore a collapsed span, and ignore a "zoom" that is the whole window.
  if (end - start < 1_000) return base;
  if (start <= window.startMs && end >= window.endMs) return base;
  return [start, end];
}

/**
 * Clamp a raw selection (e.g. from a brush or drag) to a usable zoom interval.
 *
 * Returns `null` when the selection is empty/collapsed or spans the whole
 * window — callers treat `null` as "no zoom", which is exactly what a
 * full-width selection or a Reset means. Exported for tests.
 */
export function clampZoom(
  selection: { startMs: number; endMs: number },
  window: TelemetryTimeWindow | null | undefined,
): ZoomInterval | null {
  const start = Math.min(selection.startMs, selection.endMs);
  const end = Math.max(selection.startMs, selection.endMs);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const clamped: ZoomInterval = {
    startMs: window ? Math.max(window.startMs, start) : start,
    endMs: window ? Math.min(window.endMs, end) : end,
  };
  if (clamped.endMs - clamped.startMs < 1_000) return null;
  if (window && clamped.startMs <= window.startMs && clamped.endMs >= window.endMs) {
    return null;
  }
  return clamped;
}

/**
 * Narrow an x-domain (which may be Recharts' `["dataMin","dataMax"]` sentinels)
 * to a concrete numeric interval for pixel↔time maths.
 *
 * Falls back to the plotted row span when the domain is not numeric, so callers
 * never have to distinguish the two union members themselves. Exported for
 * tests.
 */
export function domainInterval(
  domain: ["dataMin", "dataMax"] | [number, number],
  rows: readonly { ts: number }[],
): [number, number] {
  if (typeof domain[0] === "number" && typeof domain[1] === "number") {
    return [domain[0], domain[1]];
  }
  const first = rows[0]?.ts ?? 0;
  const last = rows[rows.length - 1]?.ts ?? first + 1;
  return [first, last === first ? first + 1 : last];
}

/* ------------------------------------------------------------------ */
/* Honest per-metric summaries and coverage                            */
/* ------------------------------------------------------------------ */

/**
 * Real, observed statistics for one metric over the *charted* rows.
 *
 * Every field is calculated from the actual returned readings — never
 * interpolated, never defaulted, never fabricated. `count` is how many rows
 * held a numeric value, which is exactly what makes a genuinely constant
 * signal distinguishable from a missing one:
 *
 * - `count > 0 && span === 0` → **constant**: the sensor really returned one
 *   value for every sample (the simulator's temperature set-point).
 * - `count === 0` → **missing**: no reading at all in the window, so there is
 *   nothing to summarise and the metric renders as an honest gap.
 * - `count > 0 && span > 0` → varying; `min`/`max` bound the real excursion.
 */
export interface MetricRangeSummary {
  key: string;
  label: string;
  unit: string;
  /** Digits used to render `latest`/`min`/`max` (from metric metadata). */
  decimals: number;
  /** Newest numeric reading in the window (`null` when the metric is absent). */
  latest: number | null;
  min: number | null;
  max: number | null;
  /** `max - min`; `0` for a genuinely constant series, `null` when absent. */
  span: number | null;
  /** Rows that carried a numeric value for this metric. */
  count: number;
  /** `count === 0` — the metric has no reading in this window (a true gap). */
  missing: boolean;
  /** `count > 0 && span === 0` — the sensor genuinely never moved. */
  constant: boolean;
}

/**
 * Summarise the real readings of every requested metric across `rows`.
 *
 * Rows are assumed oldest → newest (as `buildChartRows` produces); `latest` is
 * therefore the last numeric value in the array. Non-numeric/absent values are
 * skipped rather than treated as zero, so a metric with no samples reports
 * `missing` instead of a misleading flat line at 0.
 */
export function summarizeMetricRanges(
  rows: readonly Record<string, string | number | null>[],
  metrics: readonly string[],
): MetricRangeSummary[] {
  return metrics.map((key) => {
    const meta = metricMeta(key);
    let latest: number | null = null;
    let min: number | null = null;
    let max: number | null = null;
    let count = 0;
    for (const row of rows) {
      const value = row[key];
      if (typeof value !== "number" || !Number.isFinite(value)) continue;
      count += 1;
      latest = value;
      min = min === null ? value : Math.min(min, value);
      max = max === null ? value : Math.max(max, value);
    }
    const span = min === null || max === null ? null : max - min;
    return {
      key,
      label: meta?.label ?? key,
      unit: meta?.unit ?? "",
      decimals: meta?.decimals ?? 1,
      latest,
      min,
      max,
      span,
      count,
      missing: count === 0,
      constant: count > 0 && span === 0,
    };
  });
}

/** How much of a chart's bucket grid actually holds samples. */
export interface ChartCoverage {
  /** Buckets that carried ≥1 sample. */
  populated: number;
  /** Buckets on the grid with no sample (`sample_count === 0`). */
  empty: number;
  /** `populated + empty`. */
  total: number;
  /** `populated / total` in `[0, 1]`; `0` for an empty grid. */
  fraction: number;
  /** Every bucket is empty — no data at all in the window. */
  blank: boolean;
  /** Every bucket holds data — no gaps to explain. */
  full: boolean;
}

/**
 * Measure coverage from the real `sample_count` values of the returned series.
 *
 * This is deliberately independent of the metric values: it answers "how much
 * of the requested window actually has telemetry", which is what distinguishes
 * a *gap* (empty buckets → gap caption) from a *steady* signal (populated
 * buckets whose values happen not to move → "constant" caption). Accepts any
 * row carrying `sample_count`; the chart's own `ChartRow`s do not, so callers
 * pass the raw series points.
 */
export function chartCoverage(
  points: readonly { sample_count: number }[],
): ChartCoverage {
  let populated = 0;
  for (const point of points) {
    if (point.sample_count > 0) populated += 1;
  }
  const total = points.length;
  const empty = total - populated;
  return {
    populated,
    empty,
    total,
    fraction: total === 0 ? 0 : populated / total,
    blank: total > 0 && populated === 0,
    full: total > 0 && empty === 0,
  };
}

/* ------------------------------------------------------------------ */
/* Zoom helpers (keyboard-accessible alternatives to dragging)         */
/* ------------------------------------------------------------------ */

/**
 * Minimum drag span (ms) that counts as an intentional zoom selection.
 *
 * Below this the pointer movement is treated as a click and ignored, so an
 * ordinary hover/click on the plot can never arm or commit a zoom band. The
 * value is comfortably larger than pointer jitter yet far smaller than any
 * meaningful slice of the shortest window, so real drags are never rejected.
 */
export const MIN_SELECTION_MS = 2_000;

/**
 * Build a zoom interval by keeping a centred fraction of the current domain.
 *
 * This is the keyboard/button path: "Zoom in" halves the visible span around
 * its centre and "Zoom out" doubles it (bounded by the window). It always
 * returns a clammped, usable interval — or `null` when the result would be
 * degenerate or the whole window, which callers read as "no zoom".
 */
export function zoomByFactor(
  domain: [number, number],
  window: TelemetryTimeWindow | null | undefined,
  factor: number,
): ZoomInterval | null {
  const [lo, hi] = domain;
  const span = hi - lo;
  if (!Number.isFinite(span) || span <= 0) return null;
  const nextSpan = Math.min(span * factor, window ? window.endMs - window.startMs : span);
  const centre = lo + span / 2;
  return clampZoom(
    { startMs: centre - nextSpan / 2, endMs: centre + nextSpan / 2 },
    window,
  );
}

/**
 * Shift the current zoom interval by a fraction of its own span.
 *
 * Powers the keyboard "earlier"/"later" nudge: the selection keeps its width
 * and moves along the window, so a keyboard user can pan without dragging.
 * Returns `null` when there is no zoom to shift (nothing selected) or the
 * shifted interval falls outside the window's honest bounds.
 */
export function panZoom(
  zoom: ZoomInterval | null | undefined,
  window: TelemetryTimeWindow | null | undefined,
  direction: -1 | 1,
  fraction = 0.5,
): ZoomInterval | null {
  if (!zoom) return null;
  const span = zoom.endMs - zoom.startMs;
  const shift = span * fraction * direction;
  return clampZoom(
    { startMs: zoom.startMs + shift, endMs: zoom.endMs + shift },
    window,
  );
}

/** Shared tick format so every axis abbreviates large values the same way. */
function formatAxisNumber(value: number): string {
  return Math.abs(value) >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(value);
}

/**
 * Minimum pixel gap between x-axis tick labels for a given span.
 *
 * Keeps density honest to the window: a 15-minute chart keeps tight ticks so
 * fast engine transitions are readable, while a 6- or 24-hour chart widens the
 * gap so its labels never overlap into an unreadable column. Exported for
 * tests.
 */
export function tickGapForSpan(spanMinutes: number): number {
  if (spanMinutes > 720) return 64; // 24 h — date + time labels are wide.
  if (spanMinutes > 180) return 48; // 6 h.
  if (spanMinutes > 45) return 40; // 1 h.
  return 32; // 15/30 min — denser ticks, short labels.
}

/**
 * Shortest tick label that still distinguishes neighbouring ticks for the
 * window's span:
 *
 * - **< 10 minutes** — seconds, so sub-minute ticks never repeat;
 * - **10 min – 12 h** — `HH:MM`;
 * - **> 12 h** (e.g. the 24 h range) — date + `HH:MM`, because bare times
 *   recur across the date line.
 *
 * `spanMinutes` comes from the plotted data, so precision tracks the actual
 * x-axis domain. Exported for tests.
 */
export function formatClock(ts: number, spanMinutes: number): string {
  const date = new Date(ts);
  if (spanMinutes > 720) {
    return date.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }
  if (spanMinutes < 10) {
    return date.toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  }
  return date.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Legend layout (exported for tests).
 *
 * Deliberately carries **no fixed height**: recharts measures this wrapper to
 * reserve plot space, so a hard-coded `height` is exactly what let wrapped
 * legend rows overlap the lines at narrow widths. Height comes from the
 * content, and the wrapper spans the chart width so items wrap instead of
 * being clipped. Metrics keep their `SERIES_COLORS` mapping and clicking an
 * item still toggles that series' visibility.
 */
export const TELEMETRY_LEGEND_PROPS = {
  verticalAlign: "top",
  iconType: "plainline",
  wrapperStyle: { fontSize: 12 },
} as const;

/**
 * Shared `<Line>` behaviour (exported for tests).
 *
 * - `connectNulls: false` — honest gaps. Empty buckets (no samples in that
 *   interval) break the line; the chart never bridges unrelated points across
 *   a period without data.
 * - `isAnimationActive: false` — frequent live refreshes must not re-animate
 *   the whole chart on every poll.
 * - No dots by default: with up to 300 points per window they add noise
 *   (hover still surfaces an `activeDot` + tooltip).
 */
export const TELEMETRY_LINE_PROPS = {
  type: "monotone",
  strokeWidth: 1.75,
  dot: false,
  activeDot: { r: 3 },
  isAnimationActive: false,
  connectNulls: false,
} as const;

export function TelemetryChart({
  samples,
  metrics,
  timeWindow,
  zoom,
  onZoomSelect,
  syncId,
  className,
  height = 280,
}: {
  samples: readonly { timestamp: string }[];
  metrics: readonly string[];
  /** Exact requested window; the x-axis spans it so coverage gaps at the
   * edges of the range stay visible. Falls back to the data domain. */
  timeWindow?: TelemetryTimeWindow | null;
  /** Shared zoom interval (read-only here); clamps the x-axis when set. */
  zoom?: ZoomInterval | null;
  /** Called with a new selection when the user zooms by dragging. */
  onZoomSelect?: (selection: ZoomInterval | null) => void;
  /** Charts sharing an id share the hover cursor/tooltip position. */
  syncId?: string;
  className?: string;
  height?: number;
}) {
  const rows = React.useMemo<ChartRow[]>(
    () => buildChartRows(samples, metrics),
    [samples, metrics],
  );

  const activeMetrics = React.useMemo(
    () => metrics.filter((key) => rows.some((row) => typeof row[key] === "number")),
    [metrics, rows],
  );

  if (rows.length === 0 || activeMetrics.length === 0) {
    return (
      <div
        className={cn(
          "flex items-center justify-center rounded-lg border border-dashed border-line px-6 py-12 text-center",
          className,
        )}
        style={{ minHeight: height }}
      >
        <p className="max-w-sm text-xs leading-relaxed text-ink-subtle">
          No samples for the selected metrics in this time range. Choose a wider
          range, or wait for the telemetry pipeline to deliver more data.
        </p>
      </div>
    );
  }

  return (
    <div className={cn("w-full", className)} style={{ minHeight: height }}>
      <ChartSurface
        rows={rows}
        metrics={activeMetrics}
        timeWindow={timeWindow}
        zoom={zoom}
        onZoomSelect={onZoomSelect}
        syncId={syncId}
        height={height}
      />
    </div>
  );
}

/**
 * One recharts plot with the shared axis/tooltip/zoom behaviour.
 *
 * Shared by the single-chart modes and by every panel of the combined view, so
 * zoom, tick precision, gap handling and tooltip formatting are defined once.
 */
function ChartSurface({
  rows,
  metrics,
  timeWindow,
  zoom,
  onZoomSelect,
  syncId,
  height,
  reservedRightAxes = 0,
}: {
  rows: ChartRow[];
  metrics: readonly string[];
  timeWindow?: TelemetryTimeWindow | null;
  zoom?: ZoomInterval | null;
  onZoomSelect?: (selection: ZoomInterval | null) => void;
  syncId?: string;
  height: number;
  /**
   * Total right-side axes to reserve space for. Panels in the combined view
   * pass the widest panel's count so every plot shares the same width (and the
   * same visible time axis) even when a panel needs fewer secondary scales.
   */
  reservedRightAxes?: number;
}) {
  // Tick precision tracks the actual plotted domain: after a zoom the labels
  // must describe the *visible* span, not the whole window.
  const domain = xAxisDomainForZoom(timeWindow, zoom);
  const spanMinutes = (() => {
    const [lo, hi] = domainInterval(domain, rows);
    return (hi - lo) / 60_000;
  })();

  const axes = React.useMemo(() => buildPanelAxes(metrics), [metrics]);

  const dragRef = React.useRef<{ startMs: number; moved: boolean } | null>(null);
  const [selection, setSelection] = React.useState<ZoomInterval | null>(null);

  /**
   * Map a pointer position to a timestamp inside the *plot* area.
   *
   * The plot rect is read from the rendered x-axis line, which spans exactly
   * the plotting width (left margin + y-axis widths + plot + right margin).
   * Reading it from the DOM avoids hard-coding Recharts' internal margins and
   * keeps the mapping correct for every panel, whose axis widths differ.
   *
   * The axis is looked up from the wrapper (currentTarget), **not** from the
   * event target's own svg: Recharts renders each legend item's swatch as its
   * own `<svg class="recharts-surface">`, so anchoring on the target would map
   * a drag that starts on a legend entry to the swatch's geometry. Searching
   * the whole panel always finds the one plot axis.
   */
  const xValueAt = React.useCallback(
    (clientX: number, currentTarget: Element | null): number | null => {
      const root = currentTarget;
      if (!(root instanceof Element)) return null;
      const axisLine = root.querySelector(
        ".recharts-xAxis .recharts-cartesian-axis-line",
      );
      const svg = root.querySelector(".recharts-wrapper svg.recharts-surface");
      const rect = (axisLine ?? svg)?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return null;
      const [lo, hi] = domainInterval(domain, rows);
      const ratio = (clientX - rect.left) / rect.width;
      return lo + Math.max(0, Math.min(1, ratio)) * (hi - lo);
    },
    [domain, rows],
  );

  const zoomEnabled = Boolean(onZoomSelect);

  const startDrag = (clientX: number, currentTarget: Element | null) => {
    const at = xValueAt(clientX, currentTarget);
    if (at === null) return;
    // `moved` stays false until the pointer travels far enough to be a real
    // selection; a plain click therefore reports nothing (no accidental zoom).
    dragRef.current = { startMs: at, moved: false };
    setSelection(null);
  };

  const moveDrag = (clientX: number, currentTarget: Element | null) => {
    const drag = dragRef.current;
    if (!drag) return;
    const at = xValueAt(clientX, currentTarget);
    if (at === null) return;
    // ~6 s of a 15-min window is roughly one pixel on a desktop plot; require a
    // clearly intentional span (still well under a second of drag) so a jittery
    // click can never arm a zoom band.
    if (!drag.moved && Math.abs(at - drag.startMs) < MIN_SELECTION_MS) return;
    drag.moved = true;
    setSelection({ startMs: drag.startMs, endMs: at });
  };

  const endDrag = (clientX: number, currentTarget: Element | null) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    setSelection(null);
    if (!drag.moved) return; // A click, not a selection — leave the zoom alone.
    const at = xValueAt(clientX, currentTarget);
    if (at === null) return;
    const dragged = clampZoom({ startMs: drag.startMs, endMs: at }, timeWindow);
    if (dragged) onZoomSelect?.(dragged);
  };

  const cancelDrag = () => {
    dragRef.current = null;
    setSelection(null);
  };

  return (
    <div
      className={cn(
        "relative select-none",
        // Crosshair + in-progress band make zooming discoverable *and* visibly
        // distinct from ordinary hover, which the tooltip already owns.
        zoomEnabled && "cursor-crosshair",
      )}
      data-zooming={selection ? "true" : undefined}
      onMouseDown={
        zoomEnabled
          ? (event) => {
              if (event.button !== 0) return; // Left button only.
              startDrag(event.clientX, event.currentTarget);
            }
          : undefined
      }
      onMouseMove={
        zoomEnabled
          ? (event) => moveDrag(event.clientX, event.currentTarget)
          : undefined
      }
      onMouseUp={
        zoomEnabled
          ? (event) => {
              if (event.button !== 0) return;
              endDrag(event.clientX, event.currentTarget);
            }
          : undefined
      }
      // Leaving the plot mid-drag cancels it rather than committing a selection
      // that ended off-plot (where the pointer→time mapping is meaningless).
      onMouseLeave={zoomEnabled ? cancelDrag : undefined}
    >
      <ResponsiveContainer width="100%" height={height}>
        <LineChart
          data={rows}
          syncId={syncId}
          margin={{ top: 8, right: 16, bottom: 4, left: 0 }}
        >
          <CartesianGrid strokeDasharray="2 4" stroke="var(--line)" vertical={false} />
          <XAxis
            dataKey="ts"
            type="number"
            domain={domain}
            scale="time"
            allowDataOverflow
            tickFormatter={(value: number) => formatClock(value, spanMinutes)}
            stroke="var(--ink-subtle)"
            tick={{ fontSize: 11 }}
            tickLine={false}
            axisLine={{ stroke: "var(--line)" }}
            // Wider spans get a wider minimum gap, so a 24-hour axis shows a
            // handful of readable ticks instead of a wall of overlapping
            // labels. Short windows keep dense ticks to expose fast changes.
            minTickGap={tickGapForSpan(spanMinutes)}
          />

          {axes.map((axis) => (
            <YAxis
              key={axis.axisId}
              yAxisId={axis.axisId}
              orientation={axis.orientation}
              stroke="var(--ink-subtle)"
              tick={{ fontSize: 11 }}
              tickLine={false}
              axisLine={false}
              width={axis.orientation === "left" ? LEFT_AXIS_WIDTH : RIGHT_AXIS_WIDTH}
              domain={axis.domain ?? ["auto", "auto"]}
              tickFormatter={formatAxisNumber}
              label={
                axis.label
                  ? {
                      value: axis.label,
                      angle: axis.orientation === "left" ? -90 : 90,
                      position: axis.orientation === "left" ? "insideLeft" : "insideRight",
                      style: { fontSize: 10, fill: "var(--ink-subtle)" },
                    }
                  : undefined
              }
            />
          ))}

          {/* Reserve the unused share of the shared right slot with invisible
              axes, so this panel's plot width matches the widest panel's and
              every stacked chart lines up on the same time axis. */}
          {spacerAxisIds(axes, reservedRightAxes).map((axisId) => (
            <YAxis
              key={axisId}
              yAxisId={axisId}
              orientation="right"
              width={RIGHT_AXIS_WIDTH}
              tick={false}
              tickLine={false}
              axisLine={false}
              domain={["auto", "auto"]}
            />
          ))}

          <RechartsTooltip
            content={<TelemetryTooltip metrics={metrics} />}
            labelFormatter={(value) => new Date(Number(value)).toLocaleString()}
          />
          <Legend {...TELEMETRY_LEGEND_PROPS} />

          {/* In-progress zoom band. Rendered inside the plot so it lines up
              exactly with the axes without any pixel maths. `ifOverflow="hidden"`
              keeps a band clipped to the visible domain. */}
          {zoomEnabled && selection ? (
            <ReferenceArea
              x1={Math.min(selection.startMs, selection.endMs)}
              x2={Math.max(selection.startMs, selection.endMs)}
              fill="var(--color-signal-500)"
              fillOpacity={0.15}
              stroke="var(--color-signal-500)"
              strokeOpacity={0.4}
              ifOverflow="hidden"
            />
          ) : null}

          {buildSeriesAppearance(metrics).map((series) => (
            <Line
              key={series.key}
              {...TELEMETRY_LINE_PROPS}
              dataKey={series.key}
              name={series.name}
              stroke={series.color}
              strokeDasharray={series.dash}
              // One axis per display unit: rpm never shares a scale with °C/V.
              yAxisId={axisIdForUnit(metricMeta(series.key)?.unit ?? "")}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

/**
 * Combined "All metrics" view: the four focused families as synchronized small
 * multiples instead of one eleven-series plot.
 *
 * Every panel shares one x-domain (`timeWindow` + `zoom`), one recharts
 * `syncId` (so the hover cursor and tooltip identify the same instant across
 * charts) and the same metric-keyed colours. Panels are derived from the
 * visible metrics via `chartPanelsFor`, so hiding a metric removes exactly its
 * series and never reassigns another metric's axis or colour.
 */
export function TelemetryCharts({
  samples,
  metrics,
  timeWindow,
  zoom,
  onZoomSelect,
  className,
}: {
  samples: readonly { timestamp: string }[];
  metrics: readonly string[];
  timeWindow?: TelemetryTimeWindow | null;
  zoom?: ZoomInterval | null;
  onZoomSelect?: (selection: ZoomInterval | null) => void;
  className?: string;
}) {
  const rows = React.useMemo<ChartRow[]>(
    () => buildChartRows(samples, metrics),
    [samples, metrics],
  );

  // Keep only metrics that actually have a reading in this window, so a panel
  // whose metrics are all-null drops out instead of rendering an empty frame.
  const activeMetrics = React.useMemo(
    () => metrics.filter((key) => rows.some((row) => typeof row[key] === "number")),
    [metrics, rows],
  );

  const panels = React.useMemo(() => chartPanelsFor(activeMetrics), [activeMetrics]);

  // Every panel reserves the widest panel's right-axis slot, so all four plots
  // share an identical width and their time axes stay visually aligned.
  const reservedRightAxes = React.useMemo(
    () =>
      panels.reduce((max, panel) => {
        const right = panel.axes.filter((axis) => axis.orientation === "right").length;
        return Math.max(max, right);
      }, 0),
    [panels],
  );

  if (rows.length === 0 || panels.length === 0) {
    return (
      <div
        className={cn(
          "flex items-center justify-center rounded-lg border border-dashed border-line px-6 py-12 text-center",
          className,
        )}
      >
        <p className="max-w-sm text-xs leading-relaxed text-ink-subtle">
          No samples for the selected metrics in this time range. Choose a wider
          range, or wait for the telemetry pipeline to deliver more data.
        </p>
      </div>
    );
  }

  return (
    <div className={cn("space-y-4", className)}>
      {panels.map((panel) => (
        <section
          key={panel.key}
          data-testid={`telemetry-panel-${panel.key}`}
          className="rounded-lg border border-line bg-surface-2/40 p-3"
          style={{ minHeight: 220 }}
        >
          <header className="mb-2 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <h3 className="text-xs font-semibold text-ink">{panel.label}</h3>
            <p className="text-[0.68rem] text-ink-subtle">{panel.description}</p>
          </header>
          <ChartSurface
            rows={rows}
            metrics={panel.metrics}
            timeWindow={timeWindow}
            zoom={zoom}
            onZoomSelect={onZoomSelect}
            // One sync group shared by every panel: hovering any chart moves
            // the cursor/tooltip of all of them to the same timestamp.
            syncId="telemetry-all-metrics"
            height={200}
            reservedRightAxes={reservedRightAxes}
          />
        </section>
      ))}
    </div>
  );
}


export interface TooltipEntry {
  key: string;
  label: string;
  unit: string;
  value: string;
  color: string;
}

/**
 * Rows for the hover tooltip, coloured through `seriesColor` so a tooltip
 * swatch always matches the legend/line colour of the same metric, whatever
 * order recharts hands the payload rows in.
 */
export function buildTooltipEntries(
  payload:
    | ReadonlyArray<{ dataKey?: string | number; value?: number | string }>
    | undefined,
  metrics: readonly string[],
): TooltipEntry[] {
  if (!payload) return [];
  return payload
    .filter((entry) => metrics.includes(String(entry.dataKey)))
    .map((entry) => {
      const key = String(entry.dataKey);
      const meta = metricMeta(key);
      const value = typeof entry.value === "number" ? entry.value : Number(entry.value);
      return {
        key,
        label: meta?.label ?? key,
        unit: meta?.unit ?? "",
        value: Number.isFinite(value)
          ? value.toFixed(meta?.decimals ?? 1)
          : "—",
        color: seriesColor(key),
      };
    });
}

function TelemetryTooltip({
  active,
  label,
  payload,
  metrics,
}: {
  active?: boolean;
  label?: React.ReactNode;
  payload?: ReadonlyArray<{ dataKey?: string | number; value?: number | string }>;
  metrics: readonly string[];
}) {
  if (!active || !payload || payload.length === 0) return null;

  const entries = buildTooltipEntries(payload, metrics);

  if (entries.length === 0) return null;

  return (
    <div className="rounded-lg border border-line bg-surface px-3 py-2 shadow-[var(--shadow-pop)]">
      <p className="mb-1.5 text-[0.7rem] text-ink-subtle">{label}</p>
      <ul className="space-y-1">
        {entries.map((entry) => (
          <li key={entry.key} className="flex items-center gap-2 text-xs">
            <span
              className="size-2 shrink-0 rounded-full"
              style={{ background: entry.color }}
              aria-hidden
            />
            <span className="text-ink-muted">{entry.label}</span>
            <span className="tabular ml-auto font-medium text-ink">
              {entry.value}
              {entry.unit ? <span className="text-ink-subtle"> {entry.unit}</span> : null}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Tiny inline sparkline for dashboard tiles. Pure SVG so it stays cheap for the
 * six headline metrics.
 */
export function Sparkline({
  values,
  color = SERIES_FALLBACK_COLOR,
  width = 96,
  height = 28,
  className,
}: {
  values: readonly number[];
  color?: string;
  width?: number;
  height?: number;
  className?: string;
}) {
  const points = React.useMemo(() => {
    const clean = values.filter((value) => Number.isFinite(value));
    if (clean.length < 2) return "";
    const min = Math.min(...clean);
    const max = Math.max(...clean);
    const span = max - min || 1;
    return clean
      .map((value, index) => {
        const x = (index / (clean.length - 1)) * (width - 2) + 1;
        const y = height - 2 - ((value - min) / span) * (height - 4);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  }, [values, width, height]);

  if (!points) return null;

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className={className}
      aria-hidden
      focusable="false"
    >
      <polyline
        points={points}
        fill="none"
        stroke={color}
        strokeWidth={1.5}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
}
