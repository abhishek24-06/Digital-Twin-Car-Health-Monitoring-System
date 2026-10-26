import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  TELEMETRY_SERIES_MAX_POINTS,
  useHealthContext,
  useLatestDiagnosis,
  useTelemetrySeries,
  useTelemetryWindow,
  useVehicles,
} from "@/hooks/use-vehicle-data";
import { agentApi, healthApi, telemetryApi, vehiclesApi } from "@/services/vehicles";
import { ApiError } from "@/lib/api-error";
import { TEST_VEHICLE, createTestQueryClient } from "@/test/utils";
import type { TelemetrySeriesResponse } from "@/types/api";
import type { ReactNode } from "react";

function wrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

/** A small chronological `/telemetry/series` payload. */
function seriesFixture(): TelemetrySeriesResponse {
  const startIso = "2026-10-14T02:00:00.000Z";
  return {
    vehicle_id: TEST_VEHICLE.id,
    start_time: startIso,
    end_time: "2026-10-14T02:15:00.000Z",
    bucket_seconds: 30,
    max_points: 300,
    point_count: 30,
    points: Array.from({ length: 30 }, (_, index) => ({
      timestamp: new Date(Date.parse(startIso) + index * 30_000).toISOString(),
      sample_count: 2,
      rpm: 2000 + index,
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

describe("vehicle data hooks", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it("unwraps the vehicle list for consumers", async () => {
    vi.spyOn(vehiclesApi, "list").mockResolvedValue({
      items: [TEST_VEHICLE],
      page: 1,
      page_size: 100,
      total: 1,
    });

    const { result } = renderHook(() => useVehicles(), { wrapper });

    await waitFor(() => expect(result.current.data).toHaveLength(1));
    expect(result.current.data?.[0].vin).toBe(TEST_VEHICLE.vin);
  });

  it("normalises a missing health snapshot (404) to null", async () => {
    vi.spyOn(healthApi, "latest").mockRejectedValue(
      new ApiError(404, "No health snapshot"),
    );

    const { result } = renderHook(() => useHealthContext(TEST_VEHICLE.id), {
      wrapper,
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toBeNull();
    expect(result.current.isError).toBe(false);
  });

  it("propagates a real health failure instead of masking it as empty", async () => {
    vi.spyOn(healthApi, "latest").mockRejectedValue(
      new ApiError(503, "The service is temporarily unavailable."),
    );

    const { result } = renderHook(() => useHealthContext(TEST_VEHICLE.id), {
      wrapper,
    });

    // The hook retries once, so allow for the backoff.
    await waitFor(() => expect(result.current.isError).toBe(true), {
      timeout: 4000,
    });
    expect(result.current.data).toBeUndefined();
  });

  it("normalises a missing diagnosis (404) to null", async () => {
    vi.spyOn(agentApi, "latest").mockRejectedValue(
      new ApiError(404, "Diagnosis not found"),
    );

    const { result } = renderHook(() => useLatestDiagnosis(TEST_VEHICLE.id), {
      wrapper,
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toBeNull();
  });

  it("requests a trailing window computed at fetch time, not at render", async () => {
    const before = Date.now();
    const list = vi.spyOn(telemetryApi, "list").mockResolvedValue({
      items: [],
      page: 1,
      page_size: 100,
      total: 0,
    });

    const { result } = renderHook(
      () =>
        useTelemetryWindow(TEST_VEHICLE.id, { key: "1h", minutes: 60 }, {
          page: 2,
          pageSize: 50,
        }),
      { wrapper },
    );

    await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
    const params = list.mock.calls[0][1];
    expect(params).toMatchObject({ page: 2, pageSize: 50 });

    const start = new Date(params!.startTime as string).getTime();
    const end = new Date(params!.endTime as string).getTime();
    expect(end - start).toBe(60 * 60_000);
    expect(end).toBeGreaterThanOrEqual(before);
    // placeholderData keeps the previous page on screen while refetching, so
    // the settled state is asserted via the fetched flag rather than isSuccess.
    await waitFor(() => expect(result.current.isFetched).toBe(true));
    expect(result.current.error).toBeNull();
  });

  it("keeps the query disabled without a vehicle id", async () => {
    const list = vi.spyOn(telemetryApi, "list");
    renderHook(
      () => useTelemetryWindow(null, { key: "1h", minutes: 60 }),
      { wrapper },
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(list).not.toHaveBeenCalled();
  });

  it("pins the table query to one explicit window when given", async () => {
    const list = vi.spyOn(telemetryApi, "list").mockResolvedValue({
      items: [],
      page: 1,
      page_size: 100,
      total: 0,
    });
    const startMs = Date.parse("2026-10-14T02:00:00.000Z");
    const endMs = startMs + 60 * 60_000;

    const { result } = renderHook(
      () =>
        useTelemetryWindow(TEST_VEHICLE.id, { key: "1h", minutes: 60 }, {
          page: 3,
          pageSize: 50,
          window: { startMs, endMs },
        }),
      { wrapper },
    );

    await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
    const params = list.mock.calls[0][1];
    expect(params).toMatchObject({ page: 3, pageSize: 50 });
    expect(params?.startTime).toBe(new Date(startMs).toISOString());
    expect(params?.endTime).toBe(new Date(endMs).toISOString());
    await waitFor(() => expect(result.current.isFetched).toBe(true));
  });

  it("refetches the table when the explicit window advances (keyed by it)", async () => {
    const list = vi.spyOn(telemetryApi, "list").mockResolvedValue({
      items: [],
      page: 1,
      page_size: 100,
      total: 0,
    });
    const firstEnd = Date.parse("2026-10-14T03:00:00.000Z");

    const { rerender } = renderHook(
      ({ anchor }: { anchor: number }) =>
        useTelemetryWindow(TEST_VEHICLE.id, { key: "1h", minutes: 60 }, {
          window: { startMs: anchor - 60 * 60_000, endMs: anchor },
        }),
      { wrapper, initialProps: { anchor: firstEnd } },
    );

    await waitFor(() => expect(list).toHaveBeenCalledTimes(1));

    rerender({ anchor: firstEnd + 20_000 });

    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    expect(list.mock.calls[1][1]?.endTime).toBe(
      new Date(firstEnd + 20_000).toISOString(),
    );
    expect(list.mock.calls[1][1]?.startTime).toBe(
      new Date(firstEnd + 20_000 - 60 * 60_000).toISOString(),
    );
  });

  it("requests a bounded, full-window chart series for the exact shared window", async () => {
    const series = vi
      .spyOn(telemetryApi, "series")
      .mockResolvedValue(seriesFixture());
    const startMs = Date.parse("2026-10-14T02:00:00.000Z");
    const endMs = startMs + 15 * 60_000;

    const { result } = renderHook(
      () =>
        useTelemetrySeries(TEST_VEHICLE.id, { key: "15m", minutes: 15 }, {
          startMs,
          endMs,
        }),
      { wrapper },
    );

    await waitFor(() => expect(series).toHaveBeenCalledTimes(1));
    expect(series.mock.calls[0][1]).toEqual({
      startTime: new Date(startMs).toISOString(),
      endTime: new Date(endMs).toISOString(),
      maxPoints: TELEMETRY_SERIES_MAX_POINTS,
    });
    await waitFor(() => expect(result.current.data).toBeDefined());
    expect(result.current.data?.points[0].timestamp).toBe(
      new Date(startMs).toISOString(),
    );
    expect(result.current.data?.point_count).toBe(result.current.data?.points.length);
  });

  it("keeps the series query disabled without a vehicle id or window", async () => {
    const series = vi.spyOn(telemetryApi, "series");
    renderHook(
      () => useTelemetrySeries(null, { key: "1h", minutes: 60 }, { startMs: 0, endMs: 1 }),
      { wrapper },
    );
    renderHook(
      () => useTelemetrySeries(TEST_VEHICLE.id, { key: "1h", minutes: 60 }, null),
      { wrapper },
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(series).not.toHaveBeenCalled();
  });
});

describe("query cache config", () => {
  it("creates a client with retries disabled for deterministic tests", () => {
    const client = createTestQueryClient();
    expect(
      client.getDefaultOptions().queries?.retry,
    ).toBe(false);
  });
});
