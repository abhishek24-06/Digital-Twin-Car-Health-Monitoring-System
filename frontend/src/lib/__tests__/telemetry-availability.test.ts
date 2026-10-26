import { describe, expect, it } from "vitest";
import {
  TELEMETRY_STALE_AFTER_MS,
  buildTelemetryStatus,
  describeChartCoverage,
  describeCoverage,
  formatAge,
  formatInstant,
  simulatorKind,
  summarizeCoverage,
  type WindowBounds,
} from "@/lib/telemetry-availability";
import type { TelemetrySeriesPoint, VehicleTelemetryState } from "@/types/api";

/**
 * Pure availability logic: coverage is derived only from returned bucket
 * timestamps + `sample_count`s, and liveness only from the backend's derived
 * workflow state. No fabricated readings, no "live" without real signals.
 */

const T0 = Date.parse("2026-10-20T10:00:00.000Z");
const MINUTE = 60_000;

function pointAt(offsetMs: number, sampleCount: number): TelemetrySeriesPoint {
  const value = sampleCount > 0 ? 2000 : null;
  return {
    timestamp: new Date(T0 + offsetMs).toISOString(),
    sample_count: sampleCount,
    rpm: value,
    speed: value,
    engine_load: null,
    coolant_temperature: null,
    oil_temperature: null,
    battery_voltage: null,
    fuel_level: null,
    intake_air_temperature: null,
    throttle_position: null,
    engine_runtime: null,
    odometer: null,
  };
}

function stateFixture(
  overrides: Partial<VehicleTelemetryState> = {},
): VehicleTelemetryState {
  return {
    vehicle_id: "11111111-2222-4333-8444-555555555555",
    simulation_status: "running",
    stages: [],
    last_telemetry_at: new Date(T0).toISOString(),
    messages_received: 100,
    snapshot_at: null,
    degraded_reason: null,
    updated_at: new Date(T0).toISOString(),
    ...overrides,
  };
}

describe("summarizeCoverage", () => {
  const hourWindow: WindowBounds = { startMs: T0, endMs: T0 + 60 * MINUTE };

  it("summarises full coverage of a window", () => {
    const points = [pointAt(0, 3), pointAt(30 * MINUTE, 2), pointAt(59 * MINUTE, 1)];
    const coverage = summarizeCoverage(points, hourWindow, 60);

    expect(coverage.empty).toBe(false);
    expect(coverage.sampleTotal).toBe(6);
    expect(coverage.coveredStartMs).toBe(T0);
    expect(coverage.leadingGapMs).toBe(0);
    // The newest covered bucket can honestly claim up to its upper edge.
    expect(coverage.coveredEndMs).toBe(T0 + 60 * MINUTE);
    expect(coverage.trailingGapMs).toBe(0);
  });

  it("measures a late start as a leading gap", () => {
    const points = [
      pointAt(0, 0),
      pointAt(0, 0),
      pointAt(41 * MINUTE, 2),
      pointAt(59 * MINUTE, 3),
    ];
    const coverage = summarizeCoverage(points, hourWindow, 60);

    expect(coverage.empty).toBe(false);
    expect(coverage.sampleTotal).toBe(5);
    expect(coverage.coveredStartMs).toBe(T0 + 41 * MINUTE);
    expect(coverage.leadingGapMs).toBe(41 * MINUTE);
    expect(coverage.trailingGapMs).toBe(0);
  });

  it("measures a stopped feed as a trailing gap", () => {
    const points = [pointAt(0, 1), pointAt(39 * MINUTE, 1), pointAt(50 * MINUTE, 0)];
    const coverage = summarizeCoverage(points, hourWindow, 60);

    expect(coverage.coveredEndMs).toBe(T0 + 40 * MINUTE);
    expect(coverage.trailingGapMs).toBe(20 * MINUTE);
  });

  it("reports an all-empty window without inventing coverage", () => {
    const points = [pointAt(0, 0), pointAt(30 * MINUTE, 0)];
    const coverage = summarizeCoverage(points, hourWindow, 60);

    expect(coverage.empty).toBe(true);
    expect(coverage.coveredStartMs).toBeNull();
    expect(coverage.coveredEndMs).toBeNull();
    expect(coverage.sampleTotal).toBe(0);
  });

  it("clamps the covered end to the window edge", () => {
    // Grid points can sit slightly before the end; the claim never exceeds it.
    const points = [pointAt(0, 1), pointAt(59 * MINUTE, 1)];
    const coverage = summarizeCoverage(points, hourWindow, 120);
    expect(coverage.coveredEndMs).toBeLessThanOrEqual(hourWindow.endMs);
  });
});

describe("describeCoverage", () => {
  const hourWindow: WindowBounds = { startMs: T0, endMs: T0 + 60 * MINUTE };

  it("stays silent on full coverage", () => {
    const coverage = summarizeCoverage(
      [pointAt(0, 2), pointAt(30 * MINUTE, 2), pointAt(59 * MINUTE, 2)],
      hourWindow,
      60,
    );
    expect(describeCoverage(coverage, hourWindow)).toBeNull();
  });

  it("stays silent on an empty window (the empty state says it already)", () => {
    const coverage = summarizeCoverage(
      [pointAt(0, 0), pointAt(30 * MINUTE, 0)],
      hourWindow,
      60,
    );
    expect(describeCoverage(coverage, hourWindow)).toBeNull();
  });

  it("describes trailing-only coverage as the last N minutes", () => {
    const coveredFrom = 41 * MINUTE;
    const points = [
      pointAt(0, 0),
      pointAt(coveredFrom - MINUTE, 0),
      pointAt(coveredFrom, 2),
      pointAt(59 * MINUTE, 3),
    ];
    const coverage = summarizeCoverage(points, hourWindow, 60);
    expect(describeCoverage(coverage, hourWindow)).toBe(
      "Telemetry available for the last 19 minutes.",
    );
  });

  it("uses the singular when exactly one minute is covered", () => {
    const coveredFrom = 59 * MINUTE;
    const points = [pointAt(0, 0), pointAt(coveredFrom, 1), pointAt(59 * MINUTE, 1)];
    const coverage = summarizeCoverage(points, hourWindow, 60);
    expect(describeCoverage(coverage, hourWindow)).toBe(
      "Telemetry available for the last 1 minute.",
    );
  });

  it("scales to hours beyond an hour of covered span", () => {
    // A 24-hour window whose simulator started three hours in: 21 hours of
    // coverage — never phrased as "1260 minutes".
    const dayWindow: WindowBounds = { startMs: T0, endMs: T0 + 24 * 60 * MINUTE };
    const coveredFrom = 3 * 60 * MINUTE;
    const points = [
      pointAt(0, 0),
      pointAt(coveredFrom, 2),
      pointAt(24 * 60 * MINUTE - MINUTE, 3),
    ];
    const coverage = summarizeCoverage(points, dayWindow, 60);
    expect(describeCoverage(coverage, dayWindow)).toBe(
      "Telemetry available for the last 21 hours.",
    );
  });

  it("scales to days beyond a day of covered span", () => {
    const twoDayWindow: WindowBounds = { startMs: T0, endMs: T0 + 48 * 60 * MINUTE };
    const points = [
      pointAt(0, 0),
      pointAt(4 * 60 * MINUTE, 2),
      pointAt(48 * 60 * MINUTE - 2 * MINUTE, 3),
    ];
    const coverage = summarizeCoverage(points, twoDayWindow, 120);
    expect(describeCoverage(coverage, twoDayWindow)).toBe(
      "Telemetry available for the last 2 days.",
    );
  });

  it("pins a stopped feed to its real covered span", () => {
    const points = [
      pointAt(0, 1),
      pointAt(39 * MINUTE, 1),
      pointAt(45 * MINUTE, 0),
      pointAt(59 * MINUTE, 0),
    ];
    const coverage = summarizeCoverage(points, hourWindow, 60);
    expect(describeCoverage(coverage, hourWindow)).toBe(
      `Telemetry available from ${formatInstant(T0)} to ${formatInstant(T0 + 40 * MINUTE)}.`,
    );
  });
});

describe("simulatorKind", () => {
  it.each([
    ["running", "running"],
    ["starting", "starting"],
    ["stopping", "stopping"],
    ["stopped", "stopped"],
    ["error", "error"],
    ["something-new", "unknown"],
  ])("maps %s to %s", (status, expected) => {
    expect(simulatorKind(stateFixture({ simulation_status: status }))).toBe(expected);
  });

  it("treats a missing state as unknown", () => {
    expect(simulatorKind(null)).toBe("unknown");
    expect(simulatorKind(undefined)).toBe("unknown");
  });
});

describe("buildTelemetryStatus", () => {
  const now = T0 + 5_000;

  it("claims live only for a running simulator with fresh samples", () => {
    const status = buildTelemetryStatus(stateFixture(), now);
    expect(status.live).toBe(true);
    expect(status.presence).toBe("live");
    expect(status.label).toBe("Live");
    expect(status.freshness).toBe("fresh");
    expect(status.lastSampleMs).toBe(T0);
    expect(status.ageMs).toBe(5_000);
  });

  it("marks a running simulator with a quiet feed stale, not live", () => {
    const status = buildTelemetryStatus(
      stateFixture({ last_telemetry_at: new Date(T0 - 10 * MINUTE).toISOString() }),
      T0,
    );
    expect(status.live).toBe(false);
    expect(status.presence).toBe("stale");
    expect(status.label).toBe("Stale");
    expect(status.freshness).toBe("stale");
  });

  it("lets lifecycle win over freshness: a just-stopped feed reads stopped", () => {
    const status = buildTelemetryStatus(
      stateFixture({ simulation_status: "stopped" }),
      now,
    );
    expect(status.live).toBe(false);
    expect(status.presence).toBe("stopped");
    expect(status.label).toBe("Simulator stopped");
    // The exact last sample is still reported honestly.
    expect(status.lastSampleMs).toBe(T0);
  });

  it("reports a running simulator that never persisted a sample without claiming live", () => {
    const status = buildTelemetryStatus(
      stateFixture({ last_telemetry_at: null }),
      now,
    );
    expect(status.live).toBe(false);
    expect(status.label).toBe("Simulator running");
    expect(status.freshness).toBe("unknown");
    expect(status.lastSampleMs).toBeNull();
  });

  it("never claims live or stopped when the backend state is unavailable", () => {
    for (const state of [null, undefined]) {
      const status = buildTelemetryStatus(state, now);
      expect(status.live).toBe(false);
      expect(status.presence).toBe("unknown");
      expect(status.label).toBe("Simulator state unavailable");
      expect(status.freshness).toBe("unknown");
    }
  });

  it("surfaces the backend's degraded reason on error", () => {
    const status = buildTelemetryStatus(
      stateFixture({
        simulation_status: "error",
        degraded_reason: "exited with code 1",
      }),
      now,
    );
    expect(status.presence).toBe("error");
    expect(status.label).toBe("Simulator error");
    expect(status.degradedReason).toBe("exited with code 1");
  });

  it("treats the staleness boundary itself as fresh, and a millisecond past as stale", () => {
    const fresh = buildTelemetryStatus(
      stateFixture({
        last_telemetry_at: new Date(now - TELEMETRY_STALE_AFTER_MS).toISOString(),
      }),
      now,
    );
    expect(fresh.freshness).toBe("fresh");
    const stale = buildTelemetryStatus(
      stateFixture({
        last_telemetry_at: new Date(now - TELEMETRY_STALE_AFTER_MS - 1).toISOString(),
      }),
      now,
    );
    expect(stale.freshness).toBe("stale");
  });

  it("clamps a future last-sample instant to a zero age (clock skew)", () => {
    const status = buildTelemetryStatus(
      stateFixture({ last_telemetry_at: new Date(now + 60_000).toISOString() }),
      now,
    );
    expect(status.ageMs).toBe(0);
    expect(status.freshness).toBe("fresh");
  });
});

describe("formatAge", () => {
  it.each([
    [0, "just now"],
    [3_999, "just now"],
    [12_000, "12 s ago"],
    [59_000, "59 s ago"],
    [125_000, "2 min ago"],
    [3 * 3_600_000 + 5 * MINUTE, "3 h ago"],
    [49 * 3_600_000, "2 d ago"],
    [-5_000, "just now"],
  ])("formats %d ms as %s", (ms, expected) => {
    expect(formatAge(ms)).toBe(expected);
  });
});

describe("formatInstant", () => {
  it("matches the shared locale-aware instant format", () => {
    expect(formatInstant(T0)).toBe(
      new Date(T0).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      }),
    );
  });
});

describe("describeChartCoverage", () => {
  it("says nothing when every bucket holds samples", () => {
    expect(
      describeChartCoverage({ populated: 300, empty: 0, total: 300, blank: false, full: true }),
    ).toBeNull();
  });

  it("says nothing for a completely empty grid (the chart's own empty state explains it)", () => {
    expect(
      describeChartCoverage({ populated: 0, empty: 300, total: 300, blank: true, full: false }),
    ).toBeNull();
  });

  it("counts populated buckets and warns that empty ones are real gaps", () => {
    const line = describeChartCoverage({
      populated: 44,
      empty: 256,
      total: 300,
      blank: false,
      full: false,
    });
    expect(line).toContain("44 of 300 buckets have samples");
    expect(line).toContain("15%");
    expect(line).toContain("real gaps, not steady values");
  });

  it("rounds the percentage to the nearest whole number", () => {
    const line = describeChartCoverage({
      populated: 263,
      empty: 37,
      total: 300,
      blank: false,
      full: false,
    });
    expect(line).toContain("88%");
  });
});
