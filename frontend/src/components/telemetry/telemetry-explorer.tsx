"use client";

import * as React from "react";
import { Check, RefreshCw } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription, CardFooter } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/select-menu";
import { Pagination } from "@/components/ui/pagination";
import { EmptyState, ErrorState } from "@/components/states/feedback";
import { Skeleton } from "@/components/ui/skeleton";
import {
  TelemetryChart,
  TelemetryCharts,
  buildChartRows,
  chartCoverage,
  type ZoomInterval,
} from "@/components/health/telemetry-chart";
import { TelemetryZoomBar } from "@/components/telemetry/telemetry-zoom-bar";
import { MetricSummaryStrip } from "@/components/telemetry/metric-summary-strip";
import { TelemetryTable } from "@/components/telemetry/telemetry-table";
import {
  useTelemetryPipelineState,
  useTelemetrySeries,
  useTelemetryWindow,
  type TelemetryRangeSpec,
  type TelemetryWindow,
} from "@/hooks/use-vehicle-data";
import { cn } from "@/lib/utils";
import {
  DEFAULT_METRIC_GROUP_KEY,
  METRIC_GROUPS,
  TIME_RANGES,
  metricGroup,
  metricMeta,
} from "@/lib/metrics";
import {
  buildTelemetryStatus,
  describeChartCoverage,
  describeCoverage,
  formatAge,
  formatInstant,
  summarizeCoverage,
  type TelemetryPresence,
} from "@/lib/telemetry-availability";

const PAGE_SIZE = 100;
/** How often the shared window advances while the tab is visible. */
const WINDOW_TICK_MS = 20_000;

/**
 * Telemetry explorer: time range + chart group + metric selection + chart +
 * paginated table.
 *
 * One shared window (`telemetryWindow`) drives the label, the table query and
 * the chart-series query, so they always describe the same range — including
 * during refresh, when the window anchor advances for all three at once. The
 * chart uses the server-bucketed `/telemetry/series` path (bounded to a fixed
 * point budget, independent of the table's page); the table keeps its own
 * pagination. Time windows map directly onto the backend's `start_time` /
 * `end_time` filters; there is no client-side resampling or interpolation.
 *
 * Metric groups keep the chart readable: each mode shows only its own family
 * of metrics (individually still toggleable, per mode, surviving refreshes and
 * mode switches), with the combined "All metrics" view kept available. Colours
 * stay keyed by metric, so a series looks identical in every mode.
 *
 * Availability is reported honestly from backend signals: coverage captions
 * come from the returned buckets' timestamps and `sample_count`s, while
 * "Live"/"Stale"/"Simulator stopped" comes from `/workflow/state` — never
 * inferred from the mere presence of old samples.
 */
export function TelemetryExplorer({
  vehicleId,
  className,
  initialRangeKey = "1h",
  initialGroupKey = DEFAULT_METRIC_GROUP_KEY,
}: {
  vehicleId: string;
  className?: string;
  initialRangeKey?: string;
  /** Chart mode opened by default; unknown keys fall back to the engine group. */
  initialGroupKey?: string;
}) {
  const [rangeKey, setRangeKey] = React.useState(initialRangeKey);
  // One selection list per chart mode, so switching groups (or refreshing)
  // never silently drops a user's per-metric choices.
  const [selections, setSelections] = React.useState<Record<string, string[]>>(
    () =>
      Object.fromEntries(
        METRIC_GROUPS.map((group) => [group.key, [...group.metrics]]),
      ),
  );
  const [groupKey, setGroupKey] = React.useState(() =>
    metricGroup(initialGroupKey).key,
  );
  const [page, setPage] = React.useState(1);
  // One zoom interval shared by every chart on screen. Selecting a range in
  // any panel narrows them all to the same span; it is reset whenever the
  // underlying window changes (range switch, refresh, window tick) because a
  // pixel→time selection only means something inside one window.
  const [zoom, setZoom] = React.useState<ZoomInterval | null>(null);

  // The window's anchor instant: advanced by refresh/manual actions and by the
  // tick below (visible tabs only), and read by the label *and* both queries —
  // one clock, so nothing can drift apart (F4).
  const [windowAnchor, setWindowAnchor] = React.useState(() => Date.now());

  const range = React.useMemo<TelemetryRangeSpec>(() => {
    const option = TIME_RANGES.find((item) => item.key === rangeKey) ?? TIME_RANGES[2];
    return { key: option.key, minutes: option.minutes };
  }, [rangeKey]);

  const telemetryWindow = React.useMemo<TelemetryWindow>(
    () => ({ startMs: windowAnchor - range.minutes * 60_000, endMs: windowAnchor }),
    [windowAnchor, range.minutes],
  );

  React.useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState === "visible") setWindowAnchor(Date.now());
    }, WINDOW_TICK_MS);
    return () => clearInterval(id);
  }, []);

  const tableQuery = useTelemetryWindow(vehicleId, range, {
    page,
    pageSize: PAGE_SIZE,
    window: telemetryWindow,
  });
  const seriesQuery = useTelemetrySeries(vehicleId, range, telemetryWindow);
  const pipelineQuery = useTelemetryPipelineState(vehicleId);

  const items = tableQuery.data?.items ?? [];
  const total = tableQuery.data?.total ?? 0;
  const series = seriesQuery.data;
  const pipelineState = pipelineQuery.data ?? null;

  const refreshing =
    (tableQuery.isFetching && Boolean(tableQuery.data)) ||
    (seriesQuery.isFetching && Boolean(series));

  const group = metricGroup(groupKey);
  const selected = React.useMemo(
    () => selections[groupKey] ?? [...group.metrics],
    [selections, groupKey, group.metrics],
  );

  // Presence is derived from the window anchor — already an impure-free state
  // value the tick refreshes every 20s — so freshness wording tracks elapsed
  // time without calling an impure clock during render.
  const status = buildTelemetryStatus(pipelineState, windowAnchor);
  // Coverage is only summarised when the returned series actually describes
  // the window on screen. While a new window's query is in flight, React
  // Query keeps the previous window's points (`placeholderData`) — captioning
  // those against the new bounds would claim a span the response never
  // covered. The endpoint echoes the requested bounds verbatim, so an exact
  // match is a reliable identity check; during the gap the caption simply
  // hides until honest data arrives.
  const seriesDescribesWindow =
    series !== undefined &&
    Date.parse(series.start_time) === telemetryWindow.startMs &&
    Date.parse(series.end_time) === telemetryWindow.endMs;
  const coverage = seriesDescribesWindow
    ? summarizeCoverage(series.points, telemetryWindow, series.bucket_seconds)
    : null;
  const coverageLine = coverage ? describeCoverage(coverage, telemetryWindow) : null;

  // Live ticks slide the window forward while the user may be zoomed in. The
  // zoom is an absolute interval, so it simply stays where it is; it is only
  // abandoned once it no longer overlaps the (sliding) window at all, when it
  // can no longer be displayed honestly.
  const activeZoom =
    zoom &&
    zoom.endMs > telemetryWindow.startMs &&
    zoom.startMs < telemetryWindow.endMs
      ? zoom
      : null;

  // Chart rows for the visible metrics, and how much of the chart's bucket
  // grid they actually cover. Coverage is derived from the *real*
  // `sample_count`s, so an empty bucket is reported as a gap while a populated
  // bucket whose value never moves is left to the per-metric "Constant" label.
  const chartMetrics = selected;
  const chartRows = React.useMemo(
    () =>
      series ? buildChartRows(series.points, chartMetrics) : [],
    [series, chartMetrics],
  );
  const gridCoverageLine = React.useMemo(() => {
    if (!series) return null;
    return describeChartCoverage(chartCoverage(series.points));
  }, [series]);

  const toggleMetric = (key: string) => {
    setSelections((current) => {
      const active = current[groupKey] ?? [...group.metrics];
      if (!active.includes(key)) {
        return { ...current, [groupKey]: [...active, key] };
      }
      // Never allow emptying a mode entirely — a chart with no series helps
      // nobody; turn the last one off by switching group instead.
      if (active.length === 1) return current;
      return { ...current, [groupKey]: active.filter((item) => item !== key) };
    });
  };

  const changeRange = (key: string) => {
    setRangeKey(key);
    setPage(1);
    setWindowAnchor(Date.now());
    // Changing the parent time window discards any zoom, which belonged to
    // the previous window's span.
    setZoom(null);
  };

  const refresh = () => {
    setWindowAnchor(Date.now());
    // Manual refresh re-anchors the window to "now"; the zoom belonged to the
    // old span, so it is cleared too (the user explicitly asked for new data).
    setZoom(null);
  };

  return (
    <div className={cn("space-y-4", className)}>
      <Card>
        <CardHeader>
          <div>
            <CardTitle>Telemetry</CardTitle>
            <CardDescription>
              Raw samples from the ingestion pipeline · newest first
            </CardDescription>
          </div>
          <div className="flex items-center gap-2">
            {refreshing ? (
              <span className="inline-flex items-center gap-1.5 text-[0.68rem] text-ink-subtle">
                <RefreshCw className="size-3 animate-spin" aria-hidden />
                updating
              </span>
            ) : null}
            <Button
              size="iconSm"
              variant="outline"
              onClick={refresh}
              aria-label="Refresh telemetry"
            >
              <RefreshCw aria-hidden />
            </Button>
          </div>
        </CardHeader>

        <div className="flex flex-col gap-3 border-b border-line px-4 py-3 sm:px-5">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <SegmentedControl
              ariaLabel="Time range"
              value={rangeKey}
              options={TIME_RANGES.map((item) => ({
                value: item.key,
                label: item.label,
              }))}
              onChange={changeRange}
            />
            <SegmentedControl
              ariaLabel="Chart group"
              className="flex-wrap"
              value={groupKey}
              options={METRIC_GROUPS.map((item) => ({
                value: item.key,
                label: item.label,
              }))}
              onChange={(key) => setGroupKey(key)}
            />
            <p className="tabular text-[0.68rem] text-ink-subtle">
              {formatWindow(telemetryWindow.startMs)} →{" "}
              {formatWindow(telemetryWindow.endMs)}
            </p>
          </div>

          {/* Availability: real backend state only — the badge never says
              "Live" unless the simulator is running with fresh samples. */}
          <div
            className="flex flex-wrap items-center gap-x-3 gap-y-1"
            data-testid="telemetry-availability"
          >
            <span
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[0.68rem] font-medium",
                PRESENCE_STYLES[status.presence],
              )}
            >
              <span className="size-1.5 rounded-full bg-current" aria-hidden />
              {status.label}
            </span>
            {status.lastSampleMs !== null ? (
              <span className="tabular text-[0.68rem] text-ink-subtle">
                Last sample {formatInstant(status.lastSampleMs)} ·{" "}
                {formatAge(status.ageMs ?? 0)}
              </span>
            ) : pipelineState ? (
              <span className="text-[0.68rem] text-ink-subtle">
                No samples recorded yet
              </span>
            ) : null}
            {status.presence === "error" && status.degradedReason ? (
              <span className="text-[0.68rem] text-ink-subtle">
                {status.degradedReason}
              </span>
            ) : null}
            {coverageLine ? (
              <span className="text-[0.68rem] text-ink-subtle">{coverageLine}</span>
            ) : null}
            {gridCoverageLine ? (
              <span
                className="text-[0.68rem] text-ink-subtle"
                data-testid="telemetry-coverage-note"
              >
                {gridCoverageLine}
              </span>
            ) : null}
          </div>

          <fieldset className="flex flex-wrap items-center gap-1.5">
            <legend className="sr-only">Visible metrics in this group</legend>
            {group.metrics.map((key) => {
              const meta = metricMeta(key);
              if (!meta) return null;
              const active = selected.includes(meta.key);
              return (
                <button
                  key={meta.key}
                  type="button"
                  onClick={() => toggleMetric(meta.key)}
                  aria-pressed={active}
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[0.68rem] transition-colors",
                    "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal-400",
                    active
                      ? "border-signal-500/60 bg-signal-500/10 text-ink"
                      : "border-line bg-surface-2 text-ink-subtle hover:text-ink",
                  )}
                >
                  <span
                    className={cn(
                      "grid size-3 place-items-center rounded-[3px] border",
                      active ? "border-signal-400 bg-signal-500/30" : "border-line",
                    )}
                    aria-hidden
                  >
                    {active ? <Check className="size-2.5 text-signal-200" /> : null}
                  </span>
                  {meta.shortLabel}
                  <span className="text-ink-subtle">{meta.unit}</span>
                </button>
              );
            })}
          </fieldset>
        </div>

        <CardContent className="px-2 py-4 sm:px-3">
          {seriesQuery.isError ? (
            <ErrorState
              error={seriesQuery.error}
              onRetry={() => seriesQuery.refetch()}
              className="mx-2"
            />
          ) : !series ? (
            <div className="space-y-3 px-2">
              <Skeleton className="h-[280px] w-full rounded-lg" />
              <Skeleton className="h-3 w-40" />
            </div>
          ) : (
            <div className="space-y-3">
              {/* Discovery + keyboard path for zoom, and a readable summary of
                  the real observed range per metric (so a genuinely constant
                  line reads as "Constant", never as a missing one). */}
              <TelemetryZoomBar
                timeWindow={telemetryWindow}
                zoom={activeZoom}
                onZoomChange={setZoom}
                rows={chartRows}
                className="mx-2"
              />
              <MetricSummaryStrip
                rows={chartRows}
                metrics={chartMetrics}
                className="mx-2"
              />
              {groupKey === "all" ? (
                // Combined mode: the eleven metrics split into four compact,
                // synchronized small multiples instead of one crowded plot. All
                // panels share the window, the zoom interval and the metric-keyed
                // colours.
                <TelemetryCharts
                  samples={series.points}
                  metrics={chartMetrics}
                  timeWindow={telemetryWindow}
                  zoom={activeZoom}
                  onZoomSelect={setZoom}
                />
              ) : (
                // Focused groups keep the single-chart experience. Full-window,
                // page-independent chart data (bounded server buckets); the axis
                // spans the queried window so uncovered stretches stay visible
                // instead of being stretched to fit.
                <TelemetryChart
                  samples={series.points}
                  metrics={chartMetrics}
                  timeWindow={telemetryWindow}
                  zoom={activeZoom}
                  onZoomSelect={setZoom}
                />
              )}
            </div>
          )}
        </CardContent>

        {total > 0 ? (
          <CardFooter className="justify-between gap-3 border-t border-line px-4 sm:px-5">
            <p className="tabular text-xs text-ink-subtle">
              {total.toLocaleString()} sample{total === 1 ? "" : "s"} in range
            </p>
            <p className="text-[0.68rem] text-ink-subtle">
              Showing page {page} · {PAGE_SIZE} per page
            </p>
          </CardFooter>
        ) : null}
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Samples</CardTitle>
          <CardDescription>
            Every value is stored telemetry — nothing here is generated in the browser.
          </CardDescription>
        </CardHeader>
        <CardContent className="p-0">
          {tableQuery.isError ? (
            <ErrorState
              error={tableQuery.error}
              onRetry={() => tableQuery.refetch()}
              className="m-4"
            />
          ) : !tableQuery.data ? (
            <div className="space-y-2 p-4">
              {Array.from({ length: 6 }, (_, index) => (
                <Skeleton key={index} className="h-8 w-full" />
              ))}
            </div>
          ) : items.length === 0 ? (
            <div className="p-4">
              <EmptyState
                icon={<RefreshCw className="size-5" aria-hidden />}
                title="No telemetry in this window"
                description={
                  <>
                    The vehicle has no stored samples between{" "}
                    <span className="text-ink-muted">
                      {formatWindow(telemetryWindow.startMs)}
                    </span>{" "}
                    and{" "}
                    <span className="text-ink-muted">
                      {formatWindow(telemetryWindow.endMs)}
                    </span>
                    . Widen the range, or check that the ingestion pipeline is
                    publishing for this VIN.
                  </>
                }
                action={
                  <Button size="sm" variant="outline" onClick={() => changeRange("24h")}>
                    Widen to 24 hours
                  </Button>
                }
              />
            </div>
          ) : (
            <>
              <TelemetryTable samples={items} metrics={selected} />
              <Pagination
                page={tableQuery.data.page ?? page}
                pageSize={tableQuery.data.page_size ?? PAGE_SIZE}
                total={total}
                onPageChange={setPage}
                label="Telemetry samples"
              />
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

/** Badge styling per presence; neutral tokens for lifecycle states. */
const PRESENCE_STYLES: Record<TelemetryPresence, string> = {
  live: "border-[color:color-mix(in_oklab,var(--color-healthy)_42%,transparent)] bg-[color:color-mix(in_oklab,var(--color-healthy)_16%,transparent)] text-[color:var(--color-healthy)]",
  stale: "border-[color:color-mix(in_oklab,var(--color-attention)_42%,transparent)] bg-[color:color-mix(in_oklab,var(--color-attention)_16%,transparent)] text-[color:var(--color-attention)]",
  error:
    "border-[color:color-mix(in_oklab,var(--color-critical)_42%,transparent)] bg-[color:color-mix(in_oklab,var(--color-critical)_16%,transparent)] text-[color:var(--color-critical)]",
  running: "border-line bg-surface-2 text-ink-subtle",
  starting: "border-line bg-surface-2 text-ink-subtle",
  stopping: "border-line bg-surface-2 text-ink-subtle",
  stopped: "border-line bg-surface-2 text-ink-subtle",
  unknown: "border-line bg-surface-2 text-ink-subtle",
};

function formatWindow(value: string | number): string {
  const ms = new Date(value).getTime();
  return Number.isNaN(ms) ? String(value) : formatInstant(ms);
}
