import type { TelemetrySeriesPoint, VehicleTelemetryState } from "@/types/api";

/**
 * Honest telemetry-availability derived from *real* backend signals only.
 *
 * Two independent sources feed the UI, and they are never conflated:
 *
 * - Coverage comes from the bounded chart series (`/telemetry/series`): the
 *   bucket timestamps and `sample_count` values the API actually returned.
 *   Buckets with no samples are empty — that emptiness is what the chart shows
 *   as a gap, and what these helpers describe in words.
 * - Simulator liveness comes from the derived workflow state
 *   (`/workflow/state`), whose `simulation_status` and `last_telemetry_at` are
 *   produced by the backend from real process and database signals. A vehicle
 *   is never called "live" merely because old samples exist.
 *
 * Everything here is pure so the wording can be unit-tested without a browser.
 */

/**
 * Mirrors the backend freshness window
 * (`app/services/telemetry_freshness.py::STALE_AFTER_SECONDS`) so the UI and
 * the backend agree on when a running simulator's feed counts as stale.
 */
export const TELEMETRY_STALE_AFTER_SECONDS = 30;
export const TELEMETRY_STALE_AFTER_MS = TELEMETRY_STALE_AFTER_SECONDS * 1_000;

export interface WindowBounds {
  startMs: number;
  endMs: number;
}

/** How much of a requested window actually holds persisted samples. */
export interface CoverageSummary {
  /** Oldest bucket holding ≥1 sample (`null` when the window is empty). */
  coveredStartMs: number | null;
  /** Upper edge of the newest covered bucket, clamped to the window end. */
  coveredEndMs: number | null;
  /** Sum of `sample_count` across every returned bucket. */
  sampleTotal: number;
  /** Uncovered time at the start / end of the window (0 = covered there). */
  leadingGapMs: number;
  trailingGapMs: number;
  /** Bucket duration used to tolerate boundary effects. */
  bucketMs: number;
  /** No returned bucket holds a single sample. */
  empty: boolean;
}

/**
 * Summarise which part of `[window]` the returned series actually covers.
 *
 * Only real `timestamp` + `sample_count` values are used. One bucket of slack
 * (`bucketMs`) counts as "covered" at each edge: the window's final bucket may
 * legitimately still be filling while the simulator runs, and the first sample
 * of a bucket falls somewhere inside it, not exactly on its start.
 */
export function summarizeCoverage(
  points: readonly TelemetrySeriesPoint[],
  window: WindowBounds,
  bucketSeconds: number,
): CoverageSummary {
  const bucketMs = Math.max(1, bucketSeconds) * 1_000;
  let coveredStartMs: number | null = null;
  let coveredEndMs: number | null = null;
  let sampleTotal = 0;

  for (const point of points) {
    sampleTotal += point.sample_count;
    if (point.sample_count <= 0) continue;
    const pointMs = Date.parse(point.timestamp);
    if (!Number.isFinite(pointMs)) continue;
    if (coveredStartMs === null || pointMs < coveredStartMs) coveredStartMs = pointMs;
    if (coveredEndMs === null || pointMs > coveredEndMs) coveredEndMs = pointMs;
  }

  if (coveredStartMs === null || coveredEndMs === null) {
    return {
      coveredStartMs: null,
      coveredEndMs: null,
      sampleTotal,
      leadingGapMs: 0,
      trailingGapMs: 0,
      bucketMs,
      empty: true,
    };
  }

  // The newest sample sits somewhere inside its bucket; the bucket's upper
  // edge is the latest instant coverage can honestly claim.
  const coveredEndUpperMs = Math.min(coveredEndMs + bucketMs, window.endMs);

  return {
    coveredStartMs,
    coveredEndMs: coveredEndUpperMs,
    sampleTotal,
    leadingGapMs: Math.max(0, coveredStartMs - window.startMs),
    trailingGapMs: Math.max(0, window.endMs - coveredEndUpperMs),
    bucketMs,
    empty: false,
  };
}

/**
 * One shared, locale-aware instant format ("Oct 20, 03:04 pm"-style) for every
 * timestamp the telemetry screen prints, so the window label, the last-sample
 * line and coverage strings can never drift apart visually.
 */
export function formatInstant(epochMs: number): string {
  return new Date(epochMs).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Compact "how long ago" copy for freshness: `3 s ago`, `12 min ago`, … */
export function formatAge(ageMs: number): string {
  const seconds = Math.max(0, Math.floor(ageMs / 1_000));
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds} s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

/**
 * Concise, honest description of partial coverage — or `null` when the window
 * is fully covered (the common case needs no caption) or completely empty
 * (the chart's empty state already says so).
 *
 * - Coverage that only reaches the end of the window →
 *   "Telemetry available for the last N minutes." (a simulator that started
 *   part-way through the window — the requested range holds less history);
 *   the unit scales to hours/days for wide windows so the number stays
 *   readable, and the "N minutes" wording holds for the common case.
 * - Any other partial shape (coverage stops early, or a hole in the middle
 *   after restarts) → "Telemetry available from X to Y."
 */
export function describeCoverage(
  coverage: CoverageSummary,
  window: WindowBounds,
): string | null {
  if (coverage.empty || coverage.coveredStartMs === null || coverage.coveredEndMs === null) {
    return null;
  }
  const { bucketMs } = coverage;
  const reachesEnd = coverage.trailingGapMs <= bucketMs;
  const startsLate = coverage.leadingGapMs > bucketMs;

  if (reachesEnd && !startsLate) {
    return null; // Full coverage within boundary tolerance — nothing to flag.
  }
  if (reachesEnd) {
    // Coverage only reaches the end of the window: the requested range holds
    // less history than asked for (simulator started part-way through).
    return `Telemetry available for the last ${spanPhrase(
      window.endMs - coverage.coveredStartMs,
    )}.`;
  }
  // Coverage stops before now (simulator stopped) or sits in the middle
  // (restart): pin the covered span with real timestamps.
  return `Telemetry available from ${formatInstant(coverage.coveredStartMs)} to ${formatInstant(coverage.coveredEndMs)}.`;
}

/**
 * Concise description of how much of the window the chart's *bucket grid* is
 * populated, framed so a reader can tell a gap from a steady signal.
 *
 * Unlike `describeCoverage` (which is about the requested window vs. the data
 * that exists), this speaks about the chart as rendered: how many of the drawn
 * buckets actually carry samples. Returns `null` when the grid is fully
 * populated (nothing to explain) — an empty grid is described by the chart's
 * own empty state, so it is left `null` here too.
 */
export function describeChartCoverage(coverage: {
  populated: number;
  empty: number;
  total: number;
  blank: boolean;
  full: boolean;
}): string | null {
  if (coverage.full || coverage.blank || coverage.total === 0) return null;
  const percent = Math.round((coverage.populated / coverage.total) * 100);
  return `${coverage.populated} of ${coverage.total} buckets have samples (${percent}%) — empty buckets are real gaps, not steady values.`;
}

/**
 * "19 minutes" / "17 hours" / "2 days" — the smallest unit that stays honest:
 * minute phrasing (the required wording) up to an hour, then the next unit up
 * so a 24-hour window never claims "the last 1042 minutes."
 */
function spanPhrase(spanMs: number): string {
  const totalMinutes = Math.max(1, Math.round(spanMs / 60_000));
  if (totalMinutes < 60) {
    return `${totalMinutes} minute${totalMinutes === 1 ? "" : "s"}`;
  }
  const totalHours = Math.round(totalMinutes / 60);
  if (totalHours < 24) {
    return `${totalHours} hour${totalHours === 1 ? "" : "s"}`;
  }
  const totalDays = Math.max(1, Math.round(totalHours / 24));
  return `${totalDays} day${totalDays === 1 ? "" : "s"}`;
}

/* ------------------------------------------------------------------ */
/* Simulator liveness (from backend-derived workflow state)            */
/* ------------------------------------------------------------------ */

export type SimulatorKind =
  | "running"
  | "starting"
  | "stopping"
  | "stopped"
  | "error"
  | "unknown";

export type TelemetryPresence =
  | "live"
  | "stale"
  | "running"
  | SimulatorKind;

export interface TelemetryStatus {
  presence: TelemetryPresence;
  /** Short badge copy. "Live" appears only when the feed really is live. */
  label: string;
  /** True only when the backend reports the simulator running *and* fresh data. */
  live: boolean;
  /** Exact newest persisted sample instant, when the backend knows one. */
  lastSampleMs: number | null;
  /** Age of `lastSampleMs` at `nowMs`, or `null` when unknown. */
  ageMs: number | null;
  freshness: "fresh" | "stale" | "unknown";
  /** Backend-provided failure detail, when present. */
  degradedReason: string | null;
}

/** Map the backend `simulation_status` onto known lifecycle states. */
export function simulatorKind(
  state: VehicleTelemetryState | null | undefined,
): SimulatorKind {
  switch (state?.simulation_status) {
    case "running":
    case "starting":
    case "stopping":
    case "stopped":
    case "error":
      return state.simulation_status;
    default:
      return "unknown";
  }
}

/**
 * Build the presence badge and freshness facts for one vehicle.
 *
 * Precedence is deliberate: lifecycle states the backend actually observes
 * ("stopped", "starting", "error", …) always win over freshness — a simulator
 * stopped five seconds ago is reported as *stopped*, not as a fresh feed.
 * "Live" is reserved for `running` + data newer than the shared staleness
 * window, and a `running` simulator whose feed has gone quiet is reported as
 * *stale* rather than being given the benefit of the doubt.
 */
export function buildTelemetryStatus(
  state: VehicleTelemetryState | null | undefined,
  nowMs: number,
): TelemetryStatus {
  const kind = simulatorKind(state);
  const parsedMs = state?.last_telemetry_at
    ? Date.parse(state.last_telemetry_at)
    : Number.NaN;
  const lastSampleMs = Number.isFinite(parsedMs) ? parsedMs : null;
  const ageMs = lastSampleMs === null ? null : Math.max(0, nowMs - lastSampleMs);
  const freshness: TelemetryStatus["freshness"] =
    ageMs === null
      ? "unknown"
      : ageMs <= TELEMETRY_STALE_AFTER_MS
        ? "fresh"
        : "stale";

  const live = kind === "running" && freshness === "fresh";

  const label: string =
    kind === "unknown"
      ? "Simulator state unavailable"
      : kind === "stopped"
        ? "Simulator stopped"
        : kind === "starting"
          ? "Simulator starting"
          : kind === "stopping"
            ? "Simulator stopping"
            : kind === "error"
              ? "Simulator error"
              : freshness === "fresh"
                ? "Live"
                : freshness === "stale"
                  ? "Stale"
                  : "Simulator running";

  const presence: TelemetryPresence = live
    ? "live"
    : kind === "running"
      ? freshness === "stale"
        ? "stale"
        : "running"
      : kind;

  return {
    presence,
    label,
    live,
    lastSampleMs,
    ageMs,
    freshness,
    degradedReason: state?.degraded_reason ?? null,
  };
}
