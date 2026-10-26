import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { TelemetryExplorer } from "@/components/telemetry/telemetry-explorer";
import { TELEMETRY_SERIES_MAX_POINTS } from "@/hooks/use-vehicle-data";
import { telemetryApi } from "@/services/vehicles";
import { workflowApi } from "@/services/workflow";
import { renderWithProviders, TEST_VEHICLE } from "@/test/utils";import type {
  PaginatedResponse,
  TelemetryResponse,
  TelemetrySeriesPoint,
  TelemetrySeriesResponse,
  VehicleTelemetryState,
} from "@/types/api";

/**
 * Behavioural tests for the explorer's telemetry wiring: one shared window
 * behind the label, the table query and the bounded chart series — chart and
 * table independent of each other, honest empty states, metric groups with
 * per-mode toggles, honest availability captions (coverage + simulator state
 * from real backend signals), and controls that keep working. Recharts cannot
 * render in jsdom, so the chart is a stub that reports exactly what it was
 * fed.
 */
vi.mock("@/components/health/telemetry-chart", async (importOriginal) => {
  const React = await import("react");
  const actual = await importOriginal<typeof import("@/components/health/telemetry-chart")>();
  interface StubProps {
    samples: readonly { timestamp: string }[];
    metrics: readonly string[];
    timeWindow?: { startMs: number; endMs: number } | null;
    zoom?: { startMs: number; endMs: number } | null;
    onZoomSelect?: (selection: { startMs: number; endMs: number } | null) => void;
  }
  const chartAttrs = (props: StubProps) => ({
    "data-point-count": String(props.samples.length),
    "data-first-timestamp": props.samples[0]?.timestamp ?? "",
    "data-last-timestamp":
      props.samples[props.samples.length - 1]?.timestamp ?? "",
    "data-metrics": [...props.metrics].join(","),
    "data-time-window": props.timeWindow
      ? `${props.timeWindow.startMs}|${props.timeWindow.endMs}`
      : "",
    "data-zoom": props.zoom ? `${props.zoom.startMs}|${props.zoom.endMs}` : "",
  });
  return {
    // Real pure helpers (buildChartRows, zoom maths, …) so the explorer's
    // summaries and zoom bar behave exactly as in production; only the two
    // recharts-rendering components are replaced, because jsdom cannot render
    // an SVG chart.
    ...actual,
    TelemetryChart: (props: StubProps) =>
      React.createElement("div", {
        "data-testid": "telemetry-chart",
        ...chartAttrs(props),
      }),
    // The combined view is stubbed separately so a test can assert the
    // explorer routes "All metrics" to the synchronized small multiples.
    TelemetryCharts: (props: StubProps) =>
      React.createElement(
        "div",
        { "data-testid": "telemetry-charts", ...chartAttrs(props) },
        // Stands in for a drag selection reported by any panel, so the test
        // can drive the explorer-owned zoom without simulating SVG pointer
        // geometry (which jsdom cannot render).
        React.createElement("button", {
          type: "button",
          "data-testid": "stub-zoom",
          onClick: () =>
            props.onZoomSelect?.({
              startMs: (props.timeWindow?.startMs ?? 0) + 10 * 60_000,
              endMs: (props.timeWindow?.startMs ?? 0) + 20 * 60_000,
            }),
        }),
      ),
  };
});

const TABLE_TOTAL = 2500;

/**
 * Fixed instant fixture metadata is stamped with, so fixture shapes stay
 * deterministic; freshness wording itself is derived from the live clock (the
 * explorer's window anchor), so tests use real relative offsets for ages.
 */
const ANCHOR_MS = Date.parse("2026-10-20T10:00:00.000Z");

function rowSample(offset: number): TelemetryResponse {
  const stamp = new Date(Date.parse("2026-10-20T10:00:00.000Z") + offset * 1000);
  return {
    id: `00000000-0000-4000-8000-${String(offset + 100).padStart(12, "0")}`,
    vehicle_id: TEST_VEHICLE.id,
    timestamp: stamp.toISOString(),
    rpm: 2500 + (offset % 100),
    speed: 70,
    engine_load: 45,
    coolant_temperature: 92,
    oil_temperature: 85,
    battery_voltage: 13.8,
    fuel_level: 61,
    intake_air_temperature: 29,
    throttle_position: 21,
    engine_runtime: 4000 + offset,
    odometer: 12345,
    raw_payload: null,
    source_event_id: null,
    created_at: stamp.toISOString(),
  };
}

/** Page-shaped list response for whatever page was requested. */
function listFixture(
  page: number,
  pageSize: number,
  overrides: Partial<PaginatedResponse<TelemetryResponse>> = {},
): PaginatedResponse<TelemetryResponse> {
  const remaining = Math.max(0, TABLE_TOTAL - (page - 1) * pageSize);
  return {
    items: Array.from({ length: Math.min(pageSize, remaining) }, (_, index) =>
      rowSample((page - 1) * pageSize + index),
    ),
    page,
    page_size: pageSize,
    total: TABLE_TOTAL,
    ...overrides,
  };
}

/** A full-budget series tiling exactly the requested window. */
function seriesFixture(
  startTime: string,
  endTime: string,
  maxPoints: number,
  overrides: Partial<TelemetrySeriesResponse> = {},
): TelemetrySeriesResponse {
  const start = Date.parse(startTime);
  const end = Date.parse(endTime);
  const step = (end - start) / Math.max(maxPoints - 1, 1);
  const points: TelemetrySeriesPoint[] = Array.from(
    { length: maxPoints },
    (_, index) => ({
      timestamp: new Date(start + index * step).toISOString(),
      sample_count: 3,
      rpm: 2100 + index,
      speed: 60,
      engine_load: 45,
      coolant_temperature: 90,
      oil_temperature: 84,
      battery_voltage: 14,
      fuel_level: 58,
      intake_air_temperature: 31,
      throttle_position: 22,
      engine_runtime: 900 + index,
      odometer: 40000 + index,
    }),
  );
  return {
    vehicle_id: TEST_VEHICLE.id,
    start_time: startTime,
    end_time: endTime,
    bucket_seconds: Math.max(1, Math.round((end - start) / 1000 / maxPoints)),
    max_points: maxPoints,
    point_count: maxPoints,
    points,
    ...overrides,
  };
}

/** All-null grid: a window with no rows (honest gaps, never zeroed). */
function nullGridFixture(
  startTime: string,
  endTime: string,
): TelemetrySeriesResponse {
  const start = Date.parse(startTime);
  const count = 50;
  const step = (Date.parse(endTime) - start) / (count - 1);
  return {
    vehicle_id: TEST_VEHICLE.id,
    start_time: startTime,
    end_time: endTime,
    bucket_seconds: Math.max(
      1,
      Math.round((Date.parse(endTime) - start) / 1000 / count),
    ),
    max_points: TELEMETRY_SERIES_MAX_POINTS,
    point_count: count,
    points: Array.from({ length: count }, (_, index) => ({
      timestamp: new Date(start + index * step).toISOString(),
      sample_count: 0,
      rpm: null,
      speed: null,
      engine_load: null,
      coolant_temperature: null,
      oil_temperature: null,
      battery_voltage: null,
      fuel_level: null,
      intake_air_temperature: null,
      throttle_position: null,
      engine_runtime: null,
      odometer: null,
    })),
  };
}

const SERIES_METRIC_KEYS = [
  "rpm",
  "speed",
  "engine_load",
  "coolant_temperature",
  "oil_temperature",
  "battery_voltage",
  "fuel_level",
  "intake_air_temperature",
  "throttle_position",
  "engine_runtime",
  "odometer",
] as const;

/** Series whose leading buckets are empty: a simulator that started late. */
function partialSeriesFixture(
  startTime: string,
  endTime: string,
  maxPoints: number,
  coveredFromIndex: number,
): TelemetrySeriesResponse {
  const full = seriesFixture(startTime, endTime, maxPoints);
  return {
    ...full,
    points: full.points.map((point, index) =>
      index < coveredFromIndex
        ? {
            ...point,
            sample_count: 0,
            ...Object.fromEntries(SERIES_METRIC_KEYS.map((key) => [key, null])),
          }
        : point,
    ),
  };
}

/** Derived `/workflow/state` payload for the vehicle under test. */
function pipelineFixture(
  overrides: Partial<VehicleTelemetryState> = {},
): VehicleTelemetryState {
  return {
    vehicle_id: TEST_VEHICLE.id,
    simulation_status: "running",
    stages: [],
    // Fresh relative to the live clock, so a real-time test that reads this
    // default sees a genuinely fresh feed rather than a stale one.
    last_telemetry_at: new Date().toISOString(),
    messages_received: 1_000,
    snapshot_at: null,
    degraded_reason: null,
    updated_at: new Date(ANCHOR_MS).toISOString(),
    ...overrides,
  };
}

/** Mirrors the explorer's window label formatting. */
function labelFor(startIso: string, endIso: string): string {
  const format = (value: string | number) =>
    new Date(value).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  return `${format(startIso)} → ${format(endIso)}`;
}

let listSpy: MockInstance<typeof telemetryApi.list>;
let seriesSpy: MockInstance<typeof telemetryApi.series>;
let workflowSpy: MockInstance<typeof workflowApi.getState>;

function renderExplorer() {
  return renderWithProviders(<TelemetryExplorer vehicleId={TEST_VEHICLE.id} />);
}

function chart() {
  return screen.getByTestId("telemetry-chart");
}

describe("TelemetryExplorer window wiring", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listSpy = vi.spyOn(telemetryApi, "list").mockImplementation(
      async (_vehicleId, params) =>
        listFixture(params?.page ?? 1, params?.pageSize ?? 100),
    );
    seriesSpy = vi
      .spyOn(telemetryApi, "series")
      .mockImplementation(async (_vehicleId, params) =>
        seriesFixture(
          params.startTime,
          params.endTime,
          params.maxPoints ?? TELEMETRY_SERIES_MAX_POINTS,
        ),
      );
    // Default: a running simulator with a just-persisted sample.
    workflowSpy = vi
      .spyOn(workflowApi, "getState")
      .mockImplementation(async () => ({ items: [pipelineFixture()] }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("feeds the chart a bounded full-window series while the table stays paginated", async () => {
    renderExplorer();

    await waitFor(() => expect(seriesSpy).toHaveBeenCalledTimes(1));
    const seriesArgs = seriesSpy.mock.calls[0][1];
    // Bounded budget, covering the whole default 1-hour window.
    expect(seriesArgs.maxPoints).toBe(TELEMETRY_SERIES_MAX_POINTS);
    expect(Date.parse(seriesArgs.endTime) - Date.parse(seriesArgs.startTime)).toBe(
      60 * 60_000,
    );
    // The list query observes the very same window (one source of truth).
    const listArgs = listSpy.mock.calls[0][1]!;
    expect(listArgs.startTime).toBe(seriesArgs.startTime);
    expect(listArgs.endTime).toBe(seriesArgs.endTime);

    await waitFor(() => expect(screen.queryByText(/No telemetry in this window/)).toBeNull());
    expect(chart().dataset.pointCount).toBe(String(TELEMETRY_SERIES_MAX_POINTS));
    // More than one page of rows — the chart is not the newest-100 rows.
    expect(Number(chart().dataset.pointCount)).toBeGreaterThan(100);
    // Chronological coverage of the window.
    expect(Date.parse(chart().dataset.firstTimestamp!)).toBeLessThan(
      Date.parse(chart().dataset.lastTimestamp!),
    );
    // The chart's axis is pinned to the exact queried window (same bounds as
    // the label/queries), and full coverage raises no availability caption.
    expect(chart().dataset.timeWindow).toBe(
      `${Date.parse(seriesArgs.startTime)}|${Date.parse(seriesArgs.endTime)}`,
    );
    expect(screen.queryByText(/Telemetry available/)).toBeNull();
    expect(
      await screen.findByText(`${TABLE_TOTAL.toLocaleString()} samples in range`),
    ).toBeTruthy();

    // Page change: the table re-queries page 2 of the *same window*...
    const before = { list: listSpy.mock.calls.length, series: seriesSpy.mock.calls.length };
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(listSpy.mock.calls.length).toBe(before.list + 1));
    const pageTwo = listSpy.mock.calls.at(-1)![1]!;
    expect(pageTwo.page).toBe(2);
    expect(pageTwo.startTime).toBe(seriesArgs.startTime);
    expect(pageTwo.endTime).toBe(seriesArgs.endTime);
    // ...and the chart does not refetch at all.
    expect(seriesSpy.mock.calls.length).toBe(before.series);
    expect(
      await screen.findByText(`Showing page 2 · 100 per page`),
    ).toBeTruthy();
  });

  it("keeps the label, table and series on one window — before and after refresh", async () => {
    renderExplorer();

    await waitFor(() => expect(seriesSpy).toHaveBeenCalledTimes(1));
    const first = seriesSpy.mock.calls[0][1];
    expect(screen.getByText(labelFor(first.startTime, first.endTime))).toBeTruthy();

    const before = { list: listSpy.mock.calls.length, series: seriesSpy.mock.calls.length };
    fireEvent.click(screen.getByRole("button", { name: "Refresh telemetry" }));

    await waitFor(() => expect(seriesSpy.mock.calls.length).toBe(before.series + 1));
    await waitFor(() => expect(listSpy.mock.calls.length).toBe(before.list + 1));

    const second = seriesSpy.mock.calls.at(-1)![1];
    expect(Date.parse(second.endTime)).toBeGreaterThan(Date.parse(first.endTime));
    // Label and both queries all refer to the *same new* window.
    expect(screen.getByText(labelFor(second.startTime, second.endTime))).toBeTruthy();
    const listSecond = listSpy.mock.calls.at(-1)![1]!;
    expect(listSecond.startTime).toBe(second.startTime);
    expect(listSecond.endTime).toBe(second.endTime);
  });

  it("follows the selected range: a 15-minute window queries and labels 15 minutes", async () => {
    renderExplorer();
    await waitFor(() => expect(seriesSpy).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("button", { name: "15 min" }));

    await waitFor(() => expect(seriesSpy).toHaveBeenCalledTimes(2));
    const args = seriesSpy.mock.calls[1][1];
    expect(Date.parse(args.endTime) - Date.parse(args.startTime)).toBe(15 * 60_000);
    expect(screen.getByText(labelFor(args.startTime, args.endTime))).toBeTruthy();
    const listArgs = listSpy.mock.calls.at(-1)![1]!;
    expect(listArgs.endTime).toBe(args.endTime);
  });

  it("advances the shared window on its 20-second tick", async () => {
    vi.useFakeTimers();
    renderExplorer();
    expect(seriesSpy).toHaveBeenCalledTimes(1);
    const first = seriesSpy.mock.calls[0][1];

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });

    expect(seriesSpy).toHaveBeenCalledTimes(2);
    const second = seriesSpy.mock.calls[1][1];
    expect(Date.parse(second.endTime)).toBeGreaterThan(Date.parse(first.endTime));
    expect(screen.getByText(labelFor(second.startTime, second.endTime))).toBeTruthy();
    expect(listSpy.mock.calls.at(-1)![1]!.endTime).toBe(second.endTime);
  });

  it("keeps the table usable when only the chart series fails", async () => {
    seriesSpy.mockRejectedValue(new Error("series down"));
    renderExplorer();

    // The chart card shows its own error state (copy deliberately not
    // asserted — the retry affordance is the contract)...
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByRole("button", { name: "Try again" })).toBeTruthy();
    // ...while the table still loads and renders its rows.
    expect(
      await screen.findByText(`${TABLE_TOTAL.toLocaleString()} samples in range`),
    ).toBeTruthy();
    expect(screen.getByRole("table")).toBeTruthy();

    const before = seriesSpy.mock.calls.length;
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(seriesSpy.mock.calls.length).toBeGreaterThan(before));
  });

  it("keeps the chart series flowing when the table query fails", async () => {
    listSpy.mockRejectedValue(new Error("list down"));
    renderExplorer();

    await waitFor(() => expect(screen.getByTestId("telemetry-chart")).toBeTruthy());
    expect(chart().dataset.pointCount).toBe(String(TELEMETRY_SERIES_MAX_POINTS));
    // The failure is surfaced, and the chart data is unaffected.
    expect(await screen.findByRole("alert")).toBeTruthy();
  });

  it("shows an honest empty state for a window without samples", async () => {
    listSpy.mockResolvedValue(listFixture(1, 100, { items: [], total: 0 }));
    seriesSpy.mockImplementation(async (_vehicleId, params) =>
      nullGridFixture(params.startTime, params.endTime),
    );
    renderExplorer();

    expect(await screen.findByText("No telemetry in this window")).toBeTruthy();
    // The chart still receives the honest null grid — no fabricated rows.
    await waitFor(() => expect(chart()).toBeTruthy());
    expect(Number(chart().dataset.pointCount)).toBe(50);
    // No misleading footer count for an empty window.
    expect(screen.queryByText(/samples in range/)).toBeNull();
  });

  it("passes metric toggles through to the chart, keeping labels and units", async () => {
    renderExplorer();
    await waitFor(() => expect(chart()).toBeTruthy());
    // The engine group is the default mode and shows its full family.
    expect(chart().dataset.metrics!.split(",")).toEqual(
      expect.arrayContaining(["rpm", "engine_load", "throttle_position", "speed"]),
    );

    // Name computed from adjacent label/unit spans ("Speed" + "km/h").
    const speedButton = screen.getByRole("button", { name: /Speed/ });
    expect(within(speedButton).getByText("km/h")).toBeTruthy();
    expect(speedButton.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(speedButton);

    await waitFor(() =>
      expect(chart().dataset.metrics!.split(",")).not.toContain("speed"),
    );
    expect(
      screen.getByRole("button", { name: /Speed/ }).getAttribute("aria-pressed"),
    ).toBe("false");
    // Range controls keep their labels.
    expect(screen.getByRole("button", { name: "1 hour" })).toBeTruthy();
  });
});

describe("TelemetryExplorer metric groups", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listSpy = vi.spyOn(telemetryApi, "list").mockImplementation(
      async (_vehicleId, params) =>
        listFixture(params?.page ?? 1, params?.pageSize ?? 100),
    );
    seriesSpy = vi
      .spyOn(telemetryApi, "series")
      .mockImplementation(async (_vehicleId, params) =>
        seriesFixture(
          params.startTime,
          params.endTime,
          params.maxPoints ?? TELEMETRY_SERIES_MAX_POINTS,
        ),
      );
    workflowSpy = vi
      .spyOn(workflowApi, "getState")
      .mockImplementation(async () => ({ items: [pipelineFixture()] }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("defaults to the engine group: only its series, chips and columns", async () => {
    renderExplorer();
    await waitFor(() => expect(chart()).toBeTruthy());

    expect(chart().dataset.metrics!.split(",")).toEqual([
      "rpm",
      "engine_load",
      "throttle_position",
      "speed",
    ]);
    // Only the group's chips are offered…
    expect(screen.getByRole("button", { name: /RPM/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Throttle/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Coolant/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Odometer/ })).toBeNull();
    // …and the selected group is marked for assistive tech.
    expect(
      screen.getByRole("button", { name: "Engine" }).getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("switches groups without refetching and restores per-group toggles", async () => {
    renderExplorer();
    await waitFor(() => expect(chart()).toBeTruthy());
    const windowLabel = screen.getByText(/→/).textContent;
    const callsAfterMount = seriesSpy.mock.calls.length;

    // Turn speed off in the engine group…
    fireEvent.click(screen.getByRole("button", { name: /Speed/ }));
    await waitFor(() =>
      expect(chart().dataset.metrics!.split(",")).not.toContain("speed"),
    );

    // …switch to temperatures: new series, same window, no new query.
    fireEvent.click(screen.getByRole("button", { name: "Temperatures" }));
    await waitFor(() =>
      expect(chart().dataset.metrics).toBe(
        "coolant_temperature,oil_temperature,intake_air_temperature",
      ),
    );
    expect(screen.getByRole("button", { name: /Coolant/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Speed/ })).toBeNull();
    expect(seriesSpy.mock.calls.length).toBe(callsAfterMount);
    expect(screen.getByText(/→/).textContent).toBe(windowLabel);

    // Back to engine: speed is still off — per-group choices survive.
    fireEvent.click(screen.getByRole("button", { name: "Engine" }));
    await waitFor(() =>
      expect(chart().dataset.metrics!.split(",")).toEqual([
        "rpm",
        "engine_load",
        "throttle_position",
      ]),
    );
    expect(
      screen.getByRole("button", { name: /Speed/ }).getAttribute("aria-pressed"),
    ).toBe("false");
    expect(seriesSpy.mock.calls.length).toBe(callsAfterMount);
  });

  it("offers every metric in the combined mode as synchronized small multiples", async () => {
    renderExplorer();
    await waitFor(() => expect(chart()).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "All metrics" }));

    // "All metrics" routes to the stacked small-multiples component (not the
    // single plot)…
    const charts = await screen.findByTestId("telemetry-charts");
    expect(screen.queryByTestId("telemetry-chart")).toBeNull();

    // …and still follows the registry order of every supported metric.
    await waitFor(() =>
      expect(charts.dataset.metrics!.split(",")).toEqual([
        "coolant_temperature",
        "oil_temperature",
        "battery_voltage",
        "engine_load",
        "rpm",
        "fuel_level",
        "speed",
        "intake_air_temperature",
        "throttle_position",
        "engine_runtime",
        "odometer",
      ]),
    );
    // Same shared window as the single-chart modes (the exact queried bounds).
    const seriesArgs = seriesSpy.mock.calls[0][1];
    expect(charts.dataset.timeWindow).toBe(
      `${Date.parse(seriesArgs.startTime)}|${Date.parse(seriesArgs.endTime)}`,
    );
  });

  it("owns one zoom interval for the combined view and resets it on a range change", async () => {
    renderExplorer();
    await waitFor(() => expect(chart()).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "All metrics" }));
    const charts = await screen.findByTestId("telemetry-charts");
    const [winStart] = charts.dataset.timeWindow!.split("|").map(Number);

    // No zoom initially — the panels span the whole selected window.
    expect(charts.dataset.zoom).toBe("");
    expect(screen.getByTestId("telemetry-zoom-label").textContent).toContain(
      "Full window",
    );

    // A zoom reported by a panel lands in the explorer's shared state and is
    // handed to every chart on the next render.
    fireEvent.click(screen.getByTestId("stub-zoom"));
    await waitFor(() =>
      expect(screen.getByTestId("telemetry-charts").dataset.zoom).toBe(
        `${winStart + 10 * 60_000}|${winStart + 20 * 60_000}`,
      ),
    );
    expect(screen.getByTestId("telemetry-zoom-label").textContent).not.toContain(
      "Full window",
    );

    // Swapping the focused group keeps the same shared zoom (the All view and
    // the focused view read the same interval).
    fireEvent.click(screen.getByRole("button", { name: "Engine" }));
    await waitFor(() => expect(chart().dataset.zoom).toBe(
      `${winStart + 10 * 60_000}|${winStart + 20 * 60_000}`,
    ));

    // Reset zoom returns every chart to the entire selected window.
    fireEvent.click(screen.getByRole("button", { name: "Reset zoom" }));
    await waitFor(() => expect(chart().dataset.zoom).toBe(""));
    expect(screen.getByTestId("telemetry-zoom-label").textContent).toContain(
      "Full window",
    );

    // Choosing a new time window discards any zoom interval entirely.
    fireEvent.click(screen.getByRole("button", { name: "All metrics" }));
    fireEvent.click(await screen.findByTestId("stub-zoom"));
    await waitFor(() =>
      expect(screen.getByTestId("telemetry-charts").dataset.zoom).not.toBe(""),
    );
    fireEvent.click(screen.getByRole("button", { name: "15 min" }));
    await waitFor(() =>
      expect(screen.getByTestId("telemetry-charts").dataset.zoom).toBe(""),
    );
  });

  it("clears the zoom interval on a manual refresh", async () => {
    renderExplorer();
    await waitFor(() => expect(chart()).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "All metrics" }));
    await screen.findByTestId("telemetry-charts");

    fireEvent.click(screen.getByTestId("stub-zoom"));
    await waitFor(() =>
      expect(screen.getByTestId("telemetry-charts").dataset.zoom).not.toBe(""),
    );

    const callsBefore = seriesSpy.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Refresh telemetry" }));
    await waitFor(() => expect(seriesSpy.mock.calls.length).toBe(callsBefore + 1));

    // Manual refresh re-anchors the window to "now" and clears the zoom, which
    // belonged to the previous window's span.
    await waitFor(() =>
      expect(screen.getByTestId("telemetry-charts").dataset.zoom).toBe(""),
    );
  });

  it("keeps the selected group, toggles and window across a refresh", async () => {
    renderExplorer();
    await waitFor(() => expect(chart()).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "Temperatures" }));
    await waitFor(() =>
      expect(chart().dataset.metrics).toBe(
        "coolant_temperature,oil_temperature,intake_air_temperature",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: /Oil temp/ }));
    await waitFor(() =>
      expect(chart().dataset.metrics).toBe(
        "coolant_temperature,intake_air_temperature",
      ),
    );

    const before = seriesSpy.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Refresh telemetry" }));

    // The window advances (new query) but the mode's selection is untouched.
    await waitFor(() => expect(seriesSpy.mock.calls.length).toBe(before + 1));
    await waitFor(() =>
      expect(chart().dataset.metrics).toBe(
        "coolant_temperature,intake_air_temperature",
      ),
    );
    expect(
      screen.getByRole("button", { name: "Temperatures" }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen.getByRole("button", { name: /Oil temp/ }).getAttribute("aria-pressed"),
    ).toBe("false");
  });
});

describe("TelemetryExplorer availability", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listSpy = vi.spyOn(telemetryApi, "list").mockImplementation(
      async (_vehicleId, params) =>
        listFixture(params?.page ?? 1, params?.pageSize ?? 100),
    );
    seriesSpy = vi
      .spyOn(telemetryApi, "series")
      .mockImplementation(async (_vehicleId, params) =>
        seriesFixture(
          params.startTime,
          params.endTime,
          params.maxPoints ?? TELEMETRY_SERIES_MAX_POINTS,
        ),
      );
    workflowSpy = vi
      .spyOn(workflowApi, "getState")
      .mockImplementation(async () => ({ items: [pipelineFixture()] }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("calls a fresh, running feed live and shows the last sample time", async () => {
    renderExplorer();

    expect(await screen.findByText("Live")).toBeTruthy();
    expect(screen.getByText(/^Last sample .* · just now$/)).toBeTruthy();
    // Full coverage raises no caption.
    expect(screen.queryByText(/Telemetry available/)).toBeNull();
  });

  it("flags a running simulator whose feed has gone quiet as stale, not live", async () => {
    // Ten minutes of silence crosses the freshness threshold, so the feed is
    // stale even though the simulator process is still reported as running.
    const lastSeen = new Date(Date.now() - 10 * 60_000).toISOString();
    workflowSpy.mockImplementation(async () => ({
      items: [pipelineFixture({ last_telemetry_at: lastSeen })],
    }));
    renderExplorer();

    expect(await screen.findByText("Stale")).toBeTruthy();
    expect(screen.queryByText("Live")).toBeNull();
    expect(screen.getByText(/^Last sample .* · 10 min ago$/)).toBeTruthy();
  });

  it("says the simulator is stopped without implying live production", async () => {
    const lastSeen = new Date(Date.now() - 12 * 60_000).toISOString();
    workflowSpy.mockImplementation(async () => ({
      items: [
        pipelineFixture({ simulation_status: "stopped", last_telemetry_at: lastSeen }),
      ],
    }));
    renderExplorer();

    expect(await screen.findByText("Simulator stopped")).toBeTruthy();
    expect(screen.queryByText("Live")).toBeNull();
    expect(screen.getByText(/^Last sample .* · 12 min ago$/)).toBeTruthy();
  });

  it("never claims live or stopped when pipeline state is unavailable", async () => {
    workflowSpy.mockImplementation(async () => ({ items: [] }));
    renderExplorer();

    expect(await screen.findByText("Simulator state unavailable")).toBeTruthy();
    expect(screen.queryByText("Live")).toBeNull();
    expect(screen.queryByText("Simulator stopped")).toBeNull();
    expect(screen.queryByText(/Last sample/)).toBeNull();
  });

  it("caps a window that holds less history than requested", async () => {
    seriesSpy.mockImplementation(async (_vehicleId, params) =>
      partialSeriesFixture(
        params.startTime,
        params.endTime,
        params.maxPoints ?? TELEMETRY_SERIES_MAX_POINTS,
        200,
      ),
    );
    renderExplorer();

    expect(
      await screen.findByText(/Telemetry available for the last \d+ minutes\./),
    ).toBeTruthy();
  });

  it("never captions a stale series against a window it does not describe", async () => {
    renderExplorer();
    await waitFor(() => expect(chart()).toBeTruthy());

    // Widen the range: the window on screen changes instantly, but the
    // series for it is still in flight and React Query keeps serving the
    // previous window's points. Their bounds no longer match, so coverage
    // must stay silent rather than claim the old span for the new window.
    seriesSpy.mockImplementation(() => new Promise(() => {}));
    fireEvent.click(screen.getByRole("button", { name: "24 hours" }));
    await waitFor(() =>
      expect(
        screen.getByText(/→/).textContent,
      ).not.toBe(chart().dataset.timeWindow?.replace("|", " → ")),
    );

    expect(screen.queryByText(/Telemetry available/)).toBeNull();
  });
});

describe("TelemetryExplorer zoom controls", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listSpy = vi.spyOn(telemetryApi, "list").mockImplementation(
      async (_vehicleId, params) =>
        listFixture(params?.page ?? 1, params?.pageSize ?? 100),
    );
    seriesSpy = vi
      .spyOn(telemetryApi, "series")
      .mockImplementation(async (_vehicleId, params) =>
        seriesFixture(
          params.startTime,
          params.endTime,
          params.maxPoints ?? TELEMETRY_SERIES_MAX_POINTS,
        ),
      );
    workflowSpy = vi
      .spyOn(workflowApi, "getState")
      .mockImplementation(async () => ({ items: [pipelineFixture()] }));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows a visible drag instruction and a zoom-mode toggle above the charts", async () => {
    renderExplorer();
    await waitFor(() => expect(chart()).toBeTruthy());
    expect(
      screen.getByText(/Drag across a chart to zoom into a time range/i),
    ).toBeTruthy();
    const mode = screen.getByTestId("telemetry-zoom-mode") as HTMLInputElement;
    expect(mode.checked).toBe(true);
    fireEvent.click(mode);
    expect(mode.checked).toBe(false);
  });

  it("zooms in and out through buttons, updating every chart's shared interval", async () => {
    renderExplorer();
    await waitFor(() => expect(chart()).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "All metrics" }));
    const charts = await screen.findByTestId("telemetry-charts");
    const [winStart, winEnd] = charts.dataset.timeWindow!.split("|").map(Number);
    expect(charts.dataset.zoom).toBe("");

    // Zoom in halves the visible span around the window centre.
    fireEvent.click(screen.getByTestId("telemetry-zoom-in"));
    await waitFor(() => expect(charts.dataset.zoom).not.toBe(""));
    const [zStart, zEnd] = charts.dataset.zoom!.split("|").map(Number);
    expect(zEnd - zStart).toBeCloseTo((winEnd - winStart) / 2, -2);
    // Every panel and the focused chart read the same shared interval.
    expect(screen.getByTestId("telemetry-zoom-label").textContent).not.toContain(
      "Full window",
    );

    // Zoom out widens it back toward the whole window.
    fireEvent.click(screen.getByTestId("telemetry-zoom-out"));
    await waitFor(() => {
      const after = charts.dataset.zoom;
      if (after) {
        const [s, e] = after.split("|").map(Number);
        expect(e - s).toBeGreaterThan(zEnd - zStart);
      }
    });
  });

  it("pans the zoom interval earlier and later without changing its width", async () => {
    renderExplorer();
    await waitFor(() => expect(chart()).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "All metrics" }));
    const charts = await screen.findByTestId("telemetry-charts");
    const [winStart, winEnd] = charts.dataset.timeWindow!.split("|").map(Number);

    // Start with a zoom that is not against either edge: take the centred
    // half-window, then nudge later once so there is room on both sides.
    fireEvent.click(screen.getByTestId("telemetry-zoom-in"));
    await waitFor(() => expect(charts.dataset.zoom).not.toBe(""));
    const [s0, e0] = charts.dataset.zoom!.split("|").map(Number);
    const width = e0 - s0;
    expect(s0).toBeGreaterThan(winStart);
    expect(e0).toBeLessThan(winEnd);

    fireEvent.click(screen.getByTestId("telemetry-zoom-earlier"));
    await waitFor(() => {
      const [s1, e1] = charts.dataset.zoom!.split("|").map(Number);
      expect(e1 - s1).toBeCloseTo(width, -2);
      expect(s1).toBeLessThan(s0);
    });

    const [s2] = charts.dataset.zoom!.split("|").map(Number);
    fireEvent.click(screen.getByTestId("telemetry-zoom-later"));
    await waitFor(() => {
      const [s3, e3] = charts.dataset.zoom!.split("|").map(Number);
      expect(e3 - s3).toBeCloseTo(width, -2);
      expect(s3).toBeGreaterThan(s2);
    });
  });

  it("disables zoom-out and pan until something is zoomed", async () => {
    renderExplorer();
    await waitFor(() => expect(chart()).toBeTruthy());
    expect((screen.getByTestId("telemetry-zoom-out") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("telemetry-zoom-earlier") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("telemetry-zoom-in"));
    await waitFor(() =>
      expect((screen.getByTestId("telemetry-zoom-out") as HTMLButtonElement).disabled).toBe(false),
    );
  });

  it("keeps metric toggles working while zoomed", async () => {
    renderExplorer();
    await waitFor(() => expect(chart()).toBeTruthy());
    fireEvent.click(screen.getByTestId("telemetry-zoom-in"));
    await waitFor(() => expect(chart().dataset.zoom).not.toBe(""));

    // Turning a metric off changes only the visible series; the zoom stays.
    fireEvent.click(screen.getByRole("button", { name: /Speed/ }));
    await waitFor(() =>
      expect(chart().dataset.metrics!.split(",")).not.toContain("speed"),
    );
    expect(chart().dataset.zoom).not.toBe("");
  });

  it("describes real bucket coverage so gaps are distinguishable from steady values", async () => {
    // A series whose leading half is empty: a simulator that started late.
    seriesSpy.mockImplementation(async (_vehicleId, params) =>
      partialSeriesFixture(
        params.startTime,
        params.endTime,
        params.maxPoints ?? TELEMETRY_SERIES_MAX_POINTS,
        150,
      ),
    );
    renderExplorer();
    const note = await screen.findByTestId("telemetry-coverage-note");
    expect(note.textContent).toMatch(/buckets have samples/);
    expect(note.textContent).toContain("real gaps, not steady values");
  });

  it("summarises the real observed range per metric above the charts", async () => {
    renderExplorer();
    await waitFor(() => expect(chart()).toBeTruthy());
    const summary = await screen.findByTestId("telemetry-metric-summary");
    // The engine fixture has rpm increasing by 1 per bucket, so the summary
    // reports a genuinely varying race with a min/max range.
    const rpm = within(summary).getByTestId("telemetry-summary-rpm");
    expect(rpm.dataset.state).toBe("varying");
    expect(rpm.textContent).toMatch(/rpm/);
  });

  it("keeps a valid zoom across a live window tick instead of erasing it", async () => {
    // Fake timers must be installed *before* render so the explorer's 20-second
    // interval is registered under the fake clock.
    vi.useFakeTimers();
    renderExplorer();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(chart()).toBeTruthy();
    const windowBefore = chart().dataset.timeWindow;

    // Zoom in, then let the 20-second live tick slide the window forward.
    fireEvent.click(screen.getByTestId("telemetry-zoom-in"));
    const zoomBefore = chart().dataset.zoom;
    expect(zoomBefore).not.toBe("");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });

    // The tick really did advance the window...
    expect(chart().dataset.timeWindow).not.toBe(windowBefore);
    // ...and the zoom, being an absolute interval that still overlaps it,
    // survives the refresh — NOT silently reset.
    expect(chart().dataset.zoom).toBe(zoomBefore);
    expect(screen.getByTestId("telemetry-zoom-label").textContent).not.toContain(
      "Full window",
    );
  });

  it("drops a zoom that the sliding window has left behind", async () => {
    vi.useFakeTimers();
    renderExplorer();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(chart()).toBeTruthy();

    // Narrow the window first so the overlap test needs a short slide, keeping
    // the test fast: a 15-minute window with a ~7.5-minute zoom is fully passed
    // after roughly 12 minutes of ticks.
    fireEvent.click(screen.getByRole("button", { name: "15 min" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });

    // A zoom anchored inside the current window: once the window slides far
    // enough forward it no longer overlaps, so it can no longer be shown
    // honestly and must be cleared rather than displayed against wrong data.
    fireEvent.click(screen.getByTestId("telemetry-zoom-in"));
    expect(chart().dataset.zoom).not.toBe("");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000 * 45);
    });

    expect(chart().dataset.zoom).toBe("");
    expect(screen.getByTestId("telemetry-zoom-label").textContent).toContain(
      "Full window",
    );
    // Firing dozens of interval ticks re-renders the whole explorer each time,
    // which is slow under a loaded parallel test run; allow a generous budget
    // rather than the 5s default.
  }, 30_000);
});
