import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  SERIES_FALLBACK_COLOR,
  seriesColor,
} from "@/components/health/telemetry-chart";
import { MetricTile } from "@/components/health/metric-tile";
import { TEST_VEHICLE } from "@/test/utils";
import type { MetricStatistics, TelemetryResponse } from "@/types/api";

const BASE_TS = Date.parse("2026-10-14T02:31:30.000Z");

function sample(rpm: number, secondsOffset: number): TelemetryResponse {
  const timestamp = new Date(BASE_TS + secondsOffset * 1000).toISOString();
  return {
    id: `00000000-0000-4000-8000-${String(secondsOffset + 200).padStart(12, "0")}`,
    vehicle_id: TEST_VEHICLE.id,
    timestamp,
    rpm,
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
    raw_payload: null,
    source_event_id: null,
    created_at: timestamp,
  };
}

function statistics(): MetricStatistics {
  return {
    metric: "rpm",
    unit: "rpm",
    count: 3,
    minimum: 10,
    maximum: 30,
    mean: 20,
    median: 20,
    std_dev: 10,
    first: 10,
    last: 30,
    range: 20,
    percentile_25: 15,
    percentile_75: 25,
    coefficient_of_variation: 0.5,
  };
}

function points(): { x: number; y: number }[] {
  const polyline = document.querySelector("svg polyline");
  expect(polyline).not.toBeNull();
  return (polyline?.getAttribute("points") ?? "")
    .split(" ")
    .map((pair) => {
      const [x, y] = pair.split(",").map(Number);
      return { x, y };
    });
}

describe("MetricTile sparkline", () => {
  it("draws newest-first samples oldest-first along the x-axis", () => {
    // API order: newest (30) first, oldest (10) last.
    render(
      <MetricTile
        metric="rpm"
        latest={null}
        statistics={statistics()}
        samples={[sample(30, 20), sample(20, 10), sample(10, 0)]}
      />,
    );

    expect(screen.getByText("30")).toBeInTheDocument();
    const [first, , last] = points();
    // Chronological rise 10 -> 30: the trace climbs upward (smaller y) left to right.
    expect(first.x).toBeLessThan(last.x);
    expect(first.y).toBeGreaterThan(last.y);
  });

  it("shows the min-max band as a numeric range with its unit", () => {
    render(
      <MetricTile
        metric="rpm"
        latest={null}
        statistics={statistics()}
        samples={[sample(30, 20), sample(20, 10), sample(10, 0)]}
      />,
    );

    // Previously this printed the literal word "band" plus a bare unit.
    expect(screen.getByText("10–30")).toBeInTheDocument();
    expect(screen.queryByText(/^band\b/)).toBeNull();
  });
});

function fuelSample(level: number, secondsOffset: number): TelemetryResponse {
  return { ...sample(level, secondsOffset), rpm: null, fuel_level: level };
}

describe("MetricTile series colours", () => {
  it("draws the sparkline in its metric's own series colour", () => {
    render(
      <MetricTile
        metric="rpm"
        latest={null}
        statistics={statistics()}
        samples={[sample(30, 20), sample(20, 10), sample(10, 0)]}
      />,
    );

    expect(document.querySelector("svg polyline")?.getAttribute("stroke")).toBe(
      seriesColor("rpm"),
    );
  });

  it("fills the percent bar with the metric's own series colour", () => {
    render(
      <MetricTile
        metric="fuel_level"
        latest={fuelSample(55, 0)}
        statistics={undefined}
        samples={[fuelSample(55, 0), fuelSample(60, 10)]}
      />,
    );

    const bar = document.querySelector("span.h-full");
    expect(bar).not.toBeNull();
    const style = bar?.getAttribute("style") ?? "";
    expect(style).toContain(seriesColor("fuel_level"));
    expect(style).toContain("55%");
  });

  it("uses the deterministic fallback colour for metrics with no token", () => {
    const unknown = (value: number, secondsOffset: number) =>
      ({ ...sample(value, secondsOffset), not_a_metric: value }) as TelemetryResponse;

    render(
      <MetricTile
        metric="not_a_metric"
        latest={null}
        statistics={undefined}
        samples={[unknown(3, 20), unknown(2, 10), unknown(1, 0)]}
      />,
    );

    expect(document.querySelector("svg polyline")?.getAttribute("stroke")).toBe(
      SERIES_FALLBACK_COLOR,
    );
    expect(SERIES_FALLBACK_COLOR).not.toBe(seriesColor("rpm"));
  });
});
