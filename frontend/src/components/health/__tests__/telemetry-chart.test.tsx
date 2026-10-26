import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import {
  SERIES_COLORS,
  SERIES_FALLBACK_COLOR,
  TELEMETRY_LEGEND_PROPS,
  TELEMETRY_LINE_PROPS,
  UNKNOWN_SERIES_DASH,
  X_AXIS_DOMAIN,
  axisIdForUnit,
  buildChartRows,
  buildPanelAxes,
  buildSeriesAppearance,
  buildTooltipEntries,
  chartCoverage,
  chartPanelsFor,
  clampZoom,
  domainInterval,
  formatClock,
  groupMetricsByUnit,
  panZoom,
  seriesColor,
  seriesDash,
  spacerAxisIds,
  summarizeMetricRanges,
  tickGapForSpan,
  TelemetryChart,
  xAxisDomainFor,
  xAxisDomainForZoom,
  zoomByFactor,
} from "@/components/health/telemetry-chart";
import {
  DEFAULT_METRIC_GROUP_KEY,
  METRICS,
  METRIC_GROUPS,
  METRIC_PANELS,
  HEADLINE_METRICS,
  TIME_RANGES,
  metricGroup,
  metricMeta,
} from "@/lib/metrics";
import type { TelemetryResponse, TelemetrySeriesPoint } from "@/types/api";

const BASE_TS = Date.parse("2026-10-14T02:31:30.000Z");

function sample(
  secondsOffset: number,
  overrides: Partial<TelemetryResponse> = {},
): TelemetryResponse {
  return {
    id: `00000000-0000-4000-8000-${String(secondsOffset + 100).padStart(12, "0")}`,
    vehicle_id: "00000000-0000-4000-8000-000000000000",
    timestamp: new Date(BASE_TS + secondsOffset * 1000).toISOString(),
    rpm: 3000,
    speed: 80,
    engine_load: 40,
    coolant_temperature: 90,
    oil_temperature: 88,
    battery_voltage: 14,
    fuel_level: 60,
    intake_air_temperature: 30,
    throttle_position: 25,
    engine_runtime: 5000,
    odometer: 80000,
    raw_payload: null,
    source_event_id: null,
    created_at: new Date(BASE_TS + secondsOffset * 1000).toISOString(),
    ...overrides,
  };
}

/** A full series point with every metric present, for aggregation tests. */
function seriesPoint(secondsOffset: number): TelemetrySeriesPoint {
  const base = sample(secondsOffset);
  return {
    timestamp: base.timestamp,
    sample_count: 1,
    rpm: base.rpm,
    speed: base.speed,
    engine_load: base.engine_load,
    coolant_temperature: base.coolant_temperature,
    oil_temperature: base.oil_temperature,
    battery_voltage: base.battery_voltage,
    fuel_level: base.fuel_level,
    intake_air_temperature: base.intake_air_temperature,
    throttle_position: base.throttle_position,
    engine_runtime: base.engine_runtime,
    odometer: base.odometer,
  };
}

describe("groupMetricsByUnit", () => {
  it("isolates rpm on its own axis, away from temperature and voltage", () => {
    const groups = groupMetricsByUnit(HEADLINE_METRICS.map((metric) => metric.key));

    const axisOf = (key: string) =>
      axisIdForUnit(metricMeta(key)?.unit ?? "");
    const rpmAxis = axisOf("rpm");
    expect(rpmAxis).not.toBe(axisOf("coolant_temperature"));
    expect(rpmAxis).not.toBe(axisOf("oil_temperature"));
    expect(rpmAxis).not.toBe(axisOf("battery_voltage"));

    const rpmGroup = groups.find((group) => group.unit === "rpm");
    expect(rpmGroup?.metrics).toEqual(["rpm"]);
  });

  it("shares one axis per unit and keeps selection order", () => {
    const groups = groupMetricsByUnit([
      "coolant_temperature",
      "oil_temperature",
      "battery_voltage",
      "rpm",
    ]);
    expect(groups.map((group) => group.unit)).toEqual(["°C", "V", "rpm"]);
    expect(groups[0].metrics).toEqual(["coolant_temperature", "oil_temperature"]);
  });

  it("applies a shared explicit domain only when every metric agrees", () => {
    const percent = groupMetricsByUnit(["engine_load", "fuel_level"]);
    expect(percent).toHaveLength(1);
    expect(percent[0].domain).toEqual([0, 100]);

    // °C metrics declare no domain, so the data decides.
    const temps = groupMetricsByUnit(["coolant_temperature", "oil_temperature"]);
    expect(temps[0].domain).toBeUndefined();
  });

  it("puts unknown metrics on their own fallback axis", () => {
    const groups = groupMetricsByUnit(["rpm", "not_a_metric"]);
    expect(groups.map((group) => group.unit)).toEqual(["rpm", ""]);
  });
});

describe("buildChartRows", () => {
  it("orders newest-first API samples oldest-first for the x-axis", () => {
    const rows = buildChartRows(
      [sample(20), sample(0), sample(10)],
      ["rpm", "coolant_temperature"],
    );
    expect(rows.map((row) => row.ts)).toEqual([BASE_TS, BASE_TS + 10_000, BASE_TS + 20_000]);
    expect(rows[0].rpm).toBe(3000);
  });

  it("derives the x value from the sample timestamp field", () => {
    const rows = buildChartRows([sample(5)], ["rpm"]);
    expect(rows[0].ts).toBe(Date.parse("2026-10-14T02:31:35.000Z"));
  });

  it("maps non-numeric and unknown fields to gaps", () => {
    const rows = buildChartRows(
      [sample(0, { rpm: null, coolant_temperature: 91.5 })],
      ["rpm", "coolant_temperature", "not_a_metric"],
    );
    expect(rows[0].rpm).toBeNull();
    expect(rows[0].coolant_temperature).toBe(91.5);
    expect(rows[0].not_a_metric).toBeNull();
  });
});

describe("chart series field mapping", () => {
  it("covers every persisted sensor field with the right unit and precision", () => {
    const expected: Record<string, { unit: string; decimals: number }> = {
      coolant_temperature: { unit: "°C", decimals: 1 },
      oil_temperature: { unit: "°C", decimals: 1 },
      battery_voltage: { unit: "V", decimals: 1 },
      engine_load: { unit: "%", decimals: 1 },
      rpm: { unit: "rpm", decimals: 0 },
      fuel_level: { unit: "%", decimals: 1 },
      speed: { unit: "km/h", decimals: 0 },
      intake_air_temperature: { unit: "°C", decimals: 1 },
      throttle_position: { unit: "%", decimals: 1 },
      engine_runtime: { unit: "s", decimals: 0 },
      odometer: { unit: "km", decimals: 1 },
    };
    expect(METRICS.map((metric) => metric.key).sort()).toEqual(
      Object.keys(expected).sort(),
    );
    for (const [key, mapping] of Object.entries(expected)) {
      expect(metricMeta(key)?.unit).toBe(mapping.unit);
      expect(metricMeta(key)?.decimals).toBe(mapping.decimals);
    }
  });
});

describe("series colours", () => {
  const metricKeys = METRICS.map((metric) => metric.key);

  it("assigns an explicit colour to every defined telemetry metric, and no extras", () => {
    expect(Object.keys(SERIES_COLORS).sort()).toEqual([...metricKeys].sort());
    for (const key of metricKeys) {
      expect(SERIES_COLORS[key], `missing colour for ${key}`).toBeTruthy();
    }
  });

  it("gives every metric a distinct colour", () => {
    const colors = metricKeys.map((key) => seriesColor(key));
    expect(new Set(colors).size).toBe(colors.length);
  });

  it("resolves every colour token (including the fallback) against globals.css", () => {
    const globalsCss = readFileSync(
      path.join(process.cwd(), "src", "app", "globals.css"),
      "utf8",
    );
    const values = [...metricKeys.map((key) => seriesColor(key)), SERIES_FALLBACK_COLOR];
    for (const value of values) {
      const match = /^var\((--[a-z0-9-]+)\)$/.exec(value);
      expect(match, `colour "${value}" must be a var(--token) reference`).not.toBeNull();
      const token = match![1];
      expect(
        globalsCss,
        `token ${token} is not defined in src/app/globals.css`,
      ).toContain(`${token}:`);
    }
  });

  it("keeps each metric's colour stable regardless of series order", () => {
    const baseline = new Map(metricKeys.map((key) => [key, seriesColor(key)]));
    const reversed = [...metricKeys].reverse();
    // Rotate the visible series through several orders; per-key colours
    // must never move with position.
    for (let offset = 0; offset < reversed.length; offset += 1) {
      const order = [...reversed.slice(offset), ...reversed.slice(0, offset)];
      expect(order.map((key) => seriesColor(key))).toEqual(
        order.map((key) => baseline.get(key)),
      );
    }
  });

  it("resolves the same colour for a metric in the line list and the tooltip", () => {
    for (const key of metricKeys) {
      const [line] = buildSeriesAppearance([key]);
      const [tooltip] = buildTooltipEntries([{ dataKey: key, value: 1 }], [key]);
      expect(line.color).toBe(seriesColor(key));
      expect(tooltip.color).toBe(line.color);
    }
  });

  it("gives unknown metrics a deterministic fallback, never a known colour", () => {
    expect(seriesColor("not_a_metric")).toBe(SERIES_FALLBACK_COLOR);
    expect(seriesColor("not_a_metric")).toBe(seriesColor("also_not_a_metric"));
    expect(metricKeys.map((key) => seriesColor(key))).not.toContain(
      SERIES_FALLBACK_COLOR,
    );
  });

  it("renders unknown series dashed and known series solid", () => {
    for (const key of metricKeys) {
      expect(seriesDash(key)).toBeUndefined();
      expect(buildSeriesAppearance([key])[0].dash).toBeUndefined();
    }
    expect(seriesDash("not_a_metric")).toBe(UNKNOWN_SERIES_DASH);
    expect(buildSeriesAppearance(["not_a_metric"])[0].dash).toBe(UNKNOWN_SERIES_DASH);
    expect(buildSeriesAppearance(["not_a_metric"])[0].color).toBe(
      SERIES_FALLBACK_COLOR,
    );
  });
});

describe("buildSeriesAppearance", () => {
  it("labels each metric with its name and unit, unknown metrics with their key", () => {
    const series = buildSeriesAppearance(["coolant_temperature", "not_a_metric"]);
    expect(series[0].name).toBe("Coolant temperature (°C)");
    expect(series[1].name).toBe("not_a_metric");
  });

  it("does not change a metric's colour when the series order changes", () => {
    const forward = buildSeriesAppearance(["rpm", "coolant_temperature", "speed"]);
    const reversed = buildSeriesAppearance(["speed", "coolant_temperature", "rpm"]);
    const colorOf = (list: typeof forward, key: string) =>
      list.find((series) => series.key === key)?.color;
    expect(colorOf(reversed, "rpm")).toBe(colorOf(forward, "rpm"));
    expect(colorOf(reversed, "speed")).toBe(colorOf(forward, "speed"));
    expect(colorOf(reversed, "coolant_temperature")).toBe(
      colorOf(forward, "coolant_temperature"),
    );
  });
});

describe("buildTooltipEntries", () => {
  it("matches payload rows to the visible metrics, in payload order", () => {
    const entries = buildTooltipEntries(
      [
        { dataKey: "rpm", value: 3000 },
        { dataKey: "coolant_temperature", value: 91.5 },
        { dataKey: "ts", value: 1_760_000_000_000 },
      ],
      ["rpm", "coolant_temperature"],
    );
    expect(entries.map((entry) => entry.key)).toEqual([
      "rpm",
      "coolant_temperature",
    ]);
    expect(entries[1].label).toBe("Coolant temperature");
    expect(entries[1].unit).toBe("°C");
    expect(entries[1].value).toBe("91.5");
  });

  it("keeps a metric's tooltip colour when the payload order changes", () => {
    const a = buildTooltipEntries(
      [{ dataKey: "rpm", value: 3000 }],
      ["rpm", "coolant_temperature"],
    );
    const b = buildTooltipEntries(
      [
        { dataKey: "coolant_temperature", value: 91.5 },
        { dataKey: "rpm", value: 3000 },
      ],
      ["rpm", "coolant_temperature"],
    );
    expect(a[0].color).toBe(b.find((entry) => entry.key === "rpm")?.color);
    expect(a[0].color).toBe(seriesColor("rpm"));
  });

  it("uses the fallback colour for unknown metrics", () => {
    const entries = buildTooltipEntries(
      [{ dataKey: "not_a_metric", value: 3 }],
      ["not_a_metric"],
    );
    expect(entries[0].color).toBe(SERIES_FALLBACK_COLOR);
    expect(entries[0].label).toBe("not_a_metric");
  });

  it("returns no entries when the payload is empty or undefined", () => {
    expect(buildTooltipEntries([], ["rpm"])).toEqual([]);
    expect(buildTooltipEntries(undefined, ["rpm"])).toEqual([]);
  });
});

/** Reference formatters, kept in sync with what `formatClock` should pick. */
const hhmm = (ts: number) =>
  new Date(ts).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
const hhmmss = (ts: number) =>
  new Date(ts).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
const dateHhmm = (ts: number) =>
  new Date(ts).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

describe("formatClock (adaptive x-axis tick precision)", () => {
  it("labels unique ticks correctly for every selectable range", () => {
    // 15m/30m/1h/6h → HH:MM; 24h (> 12 h) → date + HH:MM.
    const expected: Record<string, (ts: number) => string> = {
      "15m": hhmm,
      "30m": hhmm,
      "1h": hhmm,
      "6h": hhmm,
      "24h": dateHhmm,
    };
    expect(TIME_RANGES.map((range) => range.key)).toEqual([
      "15m",
      "30m",
      "1h",
      "6h",
      "24h",
    ]);

    for (const range of TIME_RANGES) {
      const start = Date.parse("2026-10-20T10:07:45.000Z");
      const step = (range.minutes * 60_000) / 6;
      const ticks = Array.from({ length: 7 }, (_, index) => start + index * step);
      const labels = ticks.map((ts) => formatClock(ts, range.minutes));

      // Every tick matches the precision its window calls for...
      for (const label of labels) {
        const ts = ticks[labels.indexOf(label)];
        expect(label, `${range.key} tick`).toBe(expected[range.key](ts));
      }
      // ...and no two ticks repeat the same label.
      expect(new Set(labels).size, `${range.key} labels`).toBe(labels.length);
    }
  });

  it("uses seconds below ten minutes so ticks within a minute never repeat", () => {
    const a = Date.parse("2026-10-14T02:00:00.000Z");
    const b = a + 30_000;
    // Minute-only labels would collide on these two ticks.
    expect(hhmm(a)).toBe(hhmm(b));
    expect(formatClock(a, 5)).toBe(hhmmss(a));
    expect(formatClock(b, 5)).toBe(hhmmss(b));
    expect(formatClock(a, 5)).not.toBe(formatClock(b, 5));
  });

  it("switches at the 10-minute and 12-hour boundaries", () => {
    const ts = Date.parse("2026-10-14T02:07:30.000Z");
    expect(formatClock(ts, 9)).toBe(hhmmss(ts));
    expect(formatClock(ts, 10)).toBe(hhmm(ts));
    expect(formatClock(ts, 720)).toBe(hhmm(ts));
    expect(formatClock(ts, 721)).toBe(dateHhmm(ts));
  });

  it("adds the date beyond twelve hours so times past midnight stay distinct", () => {
    const dayOne = Date.parse("2026-10-14T02:00:00.000Z");
    const dayTwo = Date.parse("2026-10-15T02:00:00.000Z");
    // Bare clock times recur across the date line on a 24-hour window...
    expect(hhmm(dayOne)).toBe(hhmm(dayTwo));
    // ...so the 24-hour range must disambiguate them.
    expect(formatClock(dayOne, 1440)).not.toBe(formatClock(dayTwo, 1440));
    expect(formatClock(dayOne, 1440)).toBe(dateHhmm(dayOne));
    // Shorter windows keep the compact form.
    expect(formatClock(dayOne, 60)).toBe(hhmm(dayOne));
  });
});

describe("server-bucketed series points", () => {
  function point(
    secondsOffset: number,
    overrides: Partial<TelemetrySeriesPoint> = {},
  ): TelemetrySeriesPoint {
    return {
      timestamp: new Date(BASE_TS + secondsOffset * 1000).toISOString(),
      sample_count: 3,
      rpm: 2100,
      speed: 60,
      engine_load: 45,
      coolant_temperature: null,
      oil_temperature: null,
      battery_voltage: null,
      fuel_level: null,
      intake_air_temperature: null,
      throttle_position: null,
      engine_runtime: null,
      odometer: null,
      ...overrides,
    };
  }

  it("accepts series rows (timestamp + metrics + sample_count) unchanged", () => {
    const rows = buildChartRows([point(60), point(0), point(30)], [
      "rpm",
      "speed",
    ]);
    expect(rows.map((row) => row.ts)).toEqual([
      BASE_TS,
      BASE_TS + 30_000,
      BASE_TS + 60_000,
    ]);
    expect(rows[0].rpm).toBe(2100);
    expect(rows[1].speed).toBe(60);
  });

  it("keeps empty buckets as gaps — never as zero", () => {
    const rows = buildChartRows(
      [point(0), point(30, { sample_count: 0, rpm: null, speed: null })],
      ["rpm", "speed"],
    );
    expect(rows).toHaveLength(2);
    expect(rows[1].rpm).toBeNull();
    expect(rows[1].speed).toBeNull();
  });

  it("tolerates identical timestamps without dropping rows", () => {
    const rows = buildChartRows([point(0), point(0, { rpm: 5000 })], ["rpm"]);
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => row.ts)).toEqual([BASE_TS, BASE_TS]);
    expect(rows.map((row) => row.rpm)).toContain(5000);
  });
});

describe("x-axis domain and legend layout", () => {
  it("plots exactly the returned data domain — never a fixed range", () => {
    expect(X_AXIS_DOMAIN).toEqual(["dataMin", "dataMax"]);
    // Without an explicit window the chart still follows its data.
    expect(xAxisDomainFor(null)).toBe(X_AXIS_DOMAIN);
    expect(xAxisDomainFor(undefined)).toEqual(["dataMin", "dataMax"]);
  });

  it("spans the exact queried window when one is known", () => {
    // The explorer passes the same bounds that drive the label and the
    // query, so uncovered stretches of the range stay visible as empty
    // space instead of being stretched to fit the data.
    const domain = xAxisDomainFor({ startMs: 1_000, endMs: 61_000 });
    expect(domain).toEqual([1_000, 61_000]);
  });

  it("never fixes the legend height, so wrapped rows cannot overlap the plot", () => {
    // A hard-coded height (the old `height={28}`) is what let a second
    // wrapped legend row collide with the lines; height must come from
    // content so recharts reserves the right space.
    expect("height" in TELEMETRY_LEGEND_PROPS).toBe(false);
    expect("height" in TELEMETRY_LEGEND_PROPS.wrapperStyle).toBe(false);
    expect(TELEMETRY_LEGEND_PROPS.verticalAlign).toBe("top");
    expect(TELEMETRY_LEGEND_PROPS.wrapperStyle.fontSize).toBe(12);
    // Only font sizing is set — no fixed height, no width constraint that
    // would clip wrapping items.
    expect(Object.keys(TELEMETRY_LEGEND_PROPS.wrapperStyle)).toEqual(["fontSize"]);
  });

  it("draws honest gaps and never re-animates live refreshes", () => {
    // connectNulls would bridge a line across buckets with no samples —
    // exactly the dishonesty the null grid exists to prevent.
    expect(TELEMETRY_LINE_PROPS.connectNulls).toBe(false);
    expect(TELEMETRY_LINE_PROPS.isAnimationActive).toBe(false);
    expect(TELEMETRY_LINE_PROPS.dot).toBe(false);
    expect(TELEMETRY_LINE_PROPS.type).toBe("monotone");
  });
});

describe("metric groups", () => {
  it("covers every registry metric exactly once across the focused groups", () => {
    const focused = METRIC_GROUPS.filter((group) => group.key !== "all");
    expect(focused.map((group) => group.key)).toEqual([
      "engine",
      "temperatures",
      "electrical",
      "usage",
    ]);
    const keys = focused.flatMap((group) => [...group.metrics]);
    expect(new Set(keys).size).toBe(keys.length);
    expect([...keys].sort()).toEqual(METRICS.map((metric) => metric.key).sort());
    // The combined mode offers every registry metric.
    expect(new Set(metricGroup("all").metrics)).toEqual(
      new Set(METRICS.map((metric) => metric.key)),
    );
  });

  it("defaults to a focused group and falls back to it for unknown keys", () => {
    expect(metricGroup(DEFAULT_METRIC_GROUP_KEY).key).toBe("engine");
    expect(metricGroup("bogus").key).toBe("engine");
    expect(metricGroup(null).key).toBe("engine");
  });

  it("keeps each metric's colour identical in every group", () => {
    for (const group of METRIC_GROUPS) {
      const appearance = buildSeriesAppearance(group.metrics);
      for (const series of appearance) {
        expect(series.color, `${group.key}/${series.key}`).toBe(
          SERIES_COLORS[series.key] ?? SERIES_FALLBACK_COLOR,
        );
        expect(series.color, `${group.key}/${series.key}`).toBe(
          seriesColor(series.key),
        );
        // Known metrics stay solid — no accidental dashed "unknown" styling.
        expect(series.dash, `${group.key}/${series.key}`).toBeUndefined();
      }
    }
  });

  it("assigns one axis per display unit inside every group", () => {
    expect(
      groupMetricsByUnit(metricGroup("engine").metrics).map((group) => group.unit),
    ).toEqual(["rpm", "%", "km/h"]);
    expect(
      groupMetricsByUnit(metricGroup("temperatures").metrics).map(
        (group) => group.unit,
      ),
    ).toEqual(["°C"]);
    expect(
      groupMetricsByUnit(metricGroup("electrical").metrics).map(
        (group) => group.unit,
      ),
    ).toEqual(["V", "%"]);
    expect(
      groupMetricsByUnit(metricGroup("usage").metrics).map((group) => group.unit),
    ).toEqual(["s", "km"]);
  });

  it("never shares an axis between different units, in any group", () => {
    for (const group of METRIC_GROUPS) {
      const axisOf = (key: string) => axisIdForUnit(metricMeta(key)?.unit ?? "");
      for (const a of group.metrics) {
        for (const b of group.metrics) {
          const sameAxis = axisOf(a) === axisOf(b);
          const sameUnit = metricMeta(a)?.unit === metricMeta(b)?.unit;
          expect(sameAxis, `${group.key}: ${a} vs ${b}`).toBe(sameUnit);
        }
      }
    }
  });
});

describe("empty windows", () => {
  it("shows an honest empty state when every value is null", () => {
    const nullPoints = [0, 60, 120].map((offset) => ({
      timestamp: new Date(BASE_TS + offset * 1000).toISOString(),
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
    }));
    render(<TelemetryChart samples={nullPoints} metrics={["rpm"]} />);
    expect(
      screen.getByText(/No samples for the selected metrics/),
    ).toBeTruthy();
  });

  it("shows the empty state for an empty series", () => {
    render(<TelemetryChart samples={[]} metrics={["rpm"]} />);
    expect(
      screen.getByText(/No samples for the selected metrics/),
    ).toBeTruthy();
  });
});

/* ------------------------------------------------------------------ */
/* Combined "All metrics" small multiples                              */
/* ------------------------------------------------------------------ */

const ALL_METRIC_KEYS = METRICS.map((metric) => metric.key);

describe("METRIC_PANELS", () => {
  it("defines exactly the four focused families, in a stable order", () => {
    expect(METRIC_PANELS.map((panel) => panel.key)).toEqual([
      "temperatures",
      "engine",
      "electrical",
      "usage",
    ]);
    expect(METRIC_PANELS.map((panel) => panel.label)).toEqual([
      "Temperatures",
      "Engine",
      "Electrical & fuel",
      "Usage",
    ]);
  });

  it("partitions every registry metric exactly once (no loss, no invention)", () => {
    const assigned = METRIC_PANELS.flatMap((panel) => [...panel.metrics]);
    expect([...assigned].sort()).toEqual([...ALL_METRIC_KEYS].sort());
    expect(new Set(assigned).size).toBe(assigned.length);
  });

  it("matches the focused groups it is derived from", () => {
    for (const panel of METRIC_PANELS) {
      expect([...panel.metrics]).toEqual([...metricGroup(panel.key).metrics]);
    }
  });
});

describe("chartPanelsFor", () => {
  it("splits all metrics into the four intended panels", () => {
    const panels = chartPanelsFor(ALL_METRIC_KEYS);
    expect(panels.map((panel) => panel.key)).toEqual([
      "temperatures",
      "engine",
      "electrical",
      "usage",
    ]);
  });

  it("assigns each metric to the panel that owns its family", () => {
    const panels = chartPanelsFor(ALL_METRIC_KEYS);
    const panelOf = (key: string) =>
      panels.find((panel) => panel.metrics.includes(key))?.key;
    expect(panelOf("coolant_temperature")).toBe("temperatures");
    expect(panelOf("oil_temperature")).toBe("temperatures");
    expect(panelOf("intake_air_temperature")).toBe("temperatures");
    expect(panelOf("rpm")).toBe("engine");
    expect(panelOf("engine_load")).toBe("engine");
    expect(panelOf("throttle_position")).toBe("engine");
    expect(panelOf("speed")).toBe("engine");
    expect(panelOf("battery_voltage")).toBe("electrical");
    expect(panelOf("fuel_level")).toBe("electrical");
    expect(panelOf("engine_runtime")).toBe("usage");
    expect(panelOf("odometer")).toBe("usage");
  });

  it("drops a panel whose metrics are all hidden and keeps the rest intact", () => {
    // Hide every temperature metric: only that chart disappears.
    const visible = ALL_METRIC_KEYS.filter(
      (key) => metricMeta(key)?.unit !== "°C",
    );
    const panels = chartPanelsFor(visible);
    expect(panels.map((panel) => panel.key)).toEqual([
      "engine",
      "electrical",
      "usage",
    ]);
    // The surviving panels keep their metrics and order.
    expect(panels.find((panel) => panel.key === "engine")?.metrics).toEqual([
      "rpm",
      "engine_load",
      "throttle_position",
      "speed",
    ]);
  });

  it("keeps unknown metrics rather than losing them silently", () => {
    const panels = chartPanelsFor(["rpm", "not_a_metric"]);
    expect(panels.map((panel) => panel.key)).toEqual(["engine", "other"]);
    expect(panels.at(-1)?.metrics).toEqual(["not_a_metric"]);
  });
});

describe("buildPanelAxes", () => {
  it("keeps one axis per unit and labels each unit explicitly", () => {
    const axes = buildPanelAxes(["rpm", "engine_load", "throttle_position", "speed"]);
    expect(axes.map((axis) => axis.unit)).toEqual(["rpm", "%", "km/h"]);
    expect(axes.map((axis) => axis.label)).toEqual(["rpm", "%", "km/h"]);
  });

  it("makes the first unit the primary left axis and the rest explicit right axes", () => {
    const axes = buildPanelAxes(["rpm", "engine_load", "speed"]);
    expect(axes[0].orientation).toBe("left");
    expect(axes.slice(1).every((axis) => axis.orientation === "right")).toBe(true);
  });

  it("gives the temperature panel a single shared °C axis", () => {
    const axes = buildPanelAxes([
      "coolant_temperature",
      "oil_temperature",
      "intake_air_temperature",
    ]);
    expect(axes).toHaveLength(1);
    expect(axes[0].unit).toBe("°C");
    expect(axes[0].metrics).toEqual([
      "coolant_temperature",
      "oil_temperature",
      "intake_air_temperature",
    ]);
  });

  it("never places incompatible units on one axis", () => {
    for (const panel of METRIC_PANELS) {
      for (const axis of buildPanelAxes([...panel.metrics])) {
        const units = new Set(
          axis.metrics.map((key) => metricMeta(key)?.unit ?? ""),
        );
        expect(units.size, `${panel.key}/${axis.unit}`).toBe(1);
      }
    }
  });
});

describe("xAxisDomainForZoom / clampZoom / domainInterval", () => {
  const window = { startMs: 1_000_000, endMs: 1_000_000 + 3_600_000 };

  it("falls back to the whole window when there is no zoom", () => {
    expect(xAxisDomainForZoom(window, null)).toEqual([
      window.startMs,
      window.endMs,
    ]);
  });

  it("narrows the domain to the zoom interval, clamped to the window", () => {
    expect(
      xAxisDomainForZoom(window, {
        startMs: window.startMs + 600_000,
        endMs: window.startMs + 1_200_000,
      }),
    ).toEqual([window.startMs + 600_000, window.startMs + 1_200_000]);
  });

  it("ignores a degenerate or full-window zoom", () => {
    expect(
      xAxisDomainForZoom(window, { startMs: window.startMs, endMs: window.startMs + 100 }),
    ).toEqual([window.startMs, window.endMs]);
    expect(
      xAxisDomainForZoom(window, { startMs: window.startMs, endMs: window.endMs }),
    ).toEqual([window.startMs, window.endMs]);
  });

  it("clamps a selection to the window and rejects unusable ones", () => {
    expect(
      clampZoom({ startMs: window.startMs - 5_000, endMs: window.endMs + 5_000 }, window),
    ).toBeNull();
    expect(
      clampZoom({ startMs: window.startMs + 120_000, endMs: window.startMs + 60_000 }, window),
    ).toEqual({ startMs: window.startMs + 60_000, endMs: window.startMs + 120_000 });
    expect(clampZoom({ startMs: 10, endMs: 10 }, window)).toBeNull();
  });

  it("resolves a numeric interval, falling back to the plotted row span", () => {
    expect(domainInterval(["dataMin", "dataMax"], [])).toEqual([0, 1]);
    expect(
      domainInterval(["dataMin", "dataMax"], [{ ts: 500 }, { ts: 900 }]),
    ).toEqual([500, 900]);
    expect(domainInterval([100, 200], [{ ts: 0 }])).toEqual([100, 200]);
  });
});

describe("stable colors across panels and groups", () => {
  it("gives each metric the same colour in every panel it can appear in", () => {
    const colourOf = new Map<string, string>();
    for (const key of ALL_METRIC_KEYS) {
      colourOf.set(key, seriesColor(key));
    }
    // Re-derive from the panels: a metric's colour is keyed by its own key, so
    // moving it between panels (or hiding its neighbours) never changes it.
    for (const panel of chartPanelsFor(ALL_METRIC_KEYS)) {
      for (const series of buildSeriesAppearance(panel.metrics)) {
        expect(series.color).toBe(colourOf.get(series.key));
      }
    }
  });

  it("keeps a metric's colour when its panel-mates are hidden", () => {
    const before = seriesColor("rpm");
    chartPanelsFor(["rpm"]);
    expect(seriesColor("rpm")).toBe(before);
  });
});

describe("honest gaps in the combined view", () => {
  it("keeps null readings as gaps across every panel", () => {
    const points: TelemetrySeriesPoint[] = [0, 60, 120].map((offset) => ({
      timestamp: new Date(BASE_TS + offset * 1000).toISOString(),
      sample_count: 1,
      rpm: offset === 60 ? null : 3000,
      speed: 80,
      engine_load: 40,
      coolant_temperature: offset === 60 ? null : 90,
      oil_temperature: 88,
      battery_voltage: 14,
      fuel_level: 60,
      intake_air_temperature: 30,
      throttle_position: 25,
      engine_runtime: 5000,
      odometer: 80000,
    }));
    const rows = buildChartRows(points, ALL_METRIC_KEYS);
    // The gap stays a gap (null), never a fabricated zero or interpolation.
    expect(rows[1].rpm).toBeNull();
    expect(rows[1].coolant_temperature).toBeNull();
    // The line props explicitly refuse to connect across the gap.
    expect(TELEMETRY_LINE_PROPS.connectNulls).toBe(false);
  });
});

describe("summarizeMetricRanges (honest per-metric summary)", () => {
  it("preserves the real variation of an aggregated series", () => {
    const rows = buildChartRows(
      [
        sample(0, { coolant_temperature: 88.2 }),
        sample(60, { coolant_temperature: 91.5 }),
        sample(120, { coolant_temperature: 89.9 }),
      ],
      ["coolant_temperature"],
    );
    const [summary] = summarizeMetricRanges(rows, ["coolant_temperature"]);
    expect(summary.count).toBe(3);
    expect(summary.min).toBe(88.2);
    expect(summary.max).toBe(91.5);
    expect(summary.span).toBeCloseTo(3.3, 5);
    expect(summary.latest).toBe(89.9);
    expect(summary.constant).toBe(false);
    expect(summary.missing).toBe(false);
  });

  it("labels a genuinely constant series as constant — not a trend", () => {
    const rows = buildChartRows(
      [sample(0, { coolant_temperature: 90 }), sample(60, { coolant_temperature: 90 })],
      ["coolant_temperature"],
    );
    const [summary] = summarizeMetricRanges(rows, ["coolant_temperature"]);
    expect(summary.span).toBe(0);
    expect(summary.constant).toBe(true);
    expect(summary.min).toBe(90);
    expect(summary.max).toBe(90);
    expect(summary.count).toBe(2);
  });

  it("reports a metric with no readings as missing, never as zero", () => {
    const rows = buildChartRows(
      [sample(0, { oil_temperature: null }), sample(60, { oil_temperature: null })],
      ["oil_temperature"],
    );
    const [summary] = summarizeMetricRanges(rows, ["oil_temperature"]);
    expect(summary.missing).toBe(true);
    expect(summary.count).toBe(0);
    expect(summary.latest).toBeNull();
    expect(summary.min).toBeNull();
    expect(summary.span).toBeNull();
    expect(summary.constant).toBe(false);
  });

  it("ignores empty buckets so a gap is not counted as a value", () => {
    const points: TelemetrySeriesPoint[] = [
      { ...seriesPoint(0), rpm: 3000 },
      { ...seriesPoint(60), rpm: null, sample_count: 0 },
      { ...seriesPoint(120), rpm: 3200 },
    ];
    const rows = buildChartRows(points, ["rpm"]);
    const [summary] = summarizeMetricRanges(rows, ["rpm"]);
    expect(summary.count).toBe(2);
    expect(summary.min).toBe(3000);
    expect(summary.max).toBe(3200);
    expect(summary.latest).toBe(3200);
  });

  it("carries label, unit and decimals from metric metadata", () => {
    const rows = buildChartRows([sample(0)], ["battery_voltage"]);
    const [summary] = summarizeMetricRanges(rows, ["battery_voltage"]);
    const meta = metricMeta("battery_voltage")!;
    expect(summary.label).toBe(meta.label);
    expect(summary.unit).toBe(meta.unit);
    expect(summary.decimals).toBe(meta.decimals);
  });
});

describe("chartCoverage (gaps vs steady values)", () => {
  it("counts populated and empty buckets from real sample counts", () => {
    const points = [1, 0, 5, 0, 2].map((n, i) => ({ ...seriesPoint(i * 60), sample_count: n }));
    const coverage = chartCoverage(points);
    expect(coverage.populated).toBe(3);
    expect(coverage.empty).toBe(2);
    expect(coverage.total).toBe(5);
    expect(coverage.fraction).toBeCloseTo(0.6, 5);
    expect(coverage.full).toBe(false);
    expect(coverage.blank).toBe(false);
  });

  it("reports a full grid as full and an empty one as blank", () => {
    const full = chartCoverage([1, 1, 1].map((n, i) => ({ ...seriesPoint(i * 60), sample_count: n })));
    expect(full.full).toBe(true);
    const blank = chartCoverage([0, 0].map((n, i) => ({ ...seriesPoint(i * 60), sample_count: n })));
    expect(blank.blank).toBe(true);
    expect(blank.fraction).toBe(0);
  });

  it("handles an empty grid without dividing by zero", () => {
    const coverage = chartCoverage([]);
    expect(coverage.total).toBe(0);
    expect(coverage.fraction).toBe(0);
    expect(coverage.blank).toBe(false);
    expect(coverage.full).toBe(false);
  });
});

describe("tickGapForSpan", () => {
  it("widens the gap as the window grows so labels never collide", () => {
    expect(tickGapForSpan(15)).toBe(32);
    expect(tickGapForSpan(30)).toBe(32);
    expect(tickGapForSpan(60)).toBe(40);
    expect(tickGapForSpan(360)).toBe(48);
    expect(tickGapForSpan(1440)).toBe(64);
  });

  it("is monotonically non-decreasing with the span", () => {
    const spans = [5, 15, 30, 60, 180, 360, 720, 1440];
    const gaps = spans.map(tickGapForSpan);
    for (let i = 1; i < gaps.length; i += 1) {
      expect(gaps[i]).toBeGreaterThanOrEqual(gaps[i - 1]);
    }
  });
});

describe("zoomByFactor / panZoom (keyboard-accessible zoom)", () => {
  const window = { startMs: 1_000_000, endMs: 1_000_000 + 3_600_000 };

  it("zooms in by keeping a centred fraction of the current domain", () => {
    const zoom = zoomByFactor([window.startMs, window.endMs], window, 0.5);
    expect(zoom).not.toBeNull();
    expect(zoom!.endMs - zoom!.startMs).toBe(1_800_000);
    expect((zoom!.startMs + zoom!.endMs) / 2).toBe(window.startMs + 1_800_000);
  });

  it("zooms out and clamps at the full window", () => {
    const inner = { startMs: window.startMs + 600_000, endMs: window.startMs + 1_200_000 };
    // Doubling a 10-minute span still fits in the window.
    const out = zoomByFactor([inner.startMs, inner.endMs], window, 2);
    expect(out).toEqual({ startMs: window.startMs + 300_000, endMs: window.startMs + 1_500_000 });
    // Doubling repeatedly clamps to the window, which reads as "no zoom".
    const whole = zoomByFactor([window.startMs, window.endMs], window, 2);
    expect(whole).toBeNull();
  });

  it("returns null for a degenerate domain", () => {
    expect(zoomByFactor([500, 500], window, 0.5)).toBeNull();
  });

  it("pans a zoom interval without changing its width", () => {
    const zoom = { startMs: window.startMs + 1_000_000, endMs: window.startMs + 1_600_000 };
    const earlier = panZoom(zoom, window, -1);
    expect(earlier).not.toBeNull();
    expect(earlier!.endMs - earlier!.startMs).toBe(600_000);
    expect(earlier!.startMs).toBe(zoom.startMs - 300_000);
    const later = panZoom(zoom, window, 1);
    expect(later!.startMs).toBe(zoom.startMs + 300_000);
  });

  it("returns null when there is no zoom to pan", () => {
    expect(panZoom(null, window, 1)).toBeNull();
    expect(panZoom(undefined, window, -1)).toBeNull();
  });

  it("clamps a pan that would slide past the window edge", () => {
    const zoom = { startMs: window.startMs, endMs: window.startMs + 600_000 };
    const earlier = panZoom(zoom, window, -1);
    // Sliding left of the window edge clamps back to the window start (or
    // reads as no zoom when the span collapses onto an edge).
    if (earlier) expect(earlier.startMs).toBeGreaterThanOrEqual(window.startMs);
  });
});

describe("aligned time axes across stacked panels", () => {
  it("pads a panel out to the shared right-axis slot", () => {
    // The engine panel has two right axes; the temperature panel has none.
    const engine = buildPanelAxes(metricGroup("engine").metrics);
    const temps = buildPanelAxes(metricGroup("temperatures").metrics);
    expect(engine.filter((a) => a.orientation === "right")).toHaveLength(2);
    expect(temps.filter((a) => a.orientation === "right")).toHaveLength(0);

    expect(spacerAxisIds(engine, 2)).toEqual([]);
    expect(spacerAxisIds(temps, 2)).toEqual(["spacer:0", "spacer:1"]);
  });

  it("never collides a spacer id with a real axis id", () => {
    const axes = buildPanelAxes(metricGroup("engine").metrics);
    const real = new Set(axes.map((axis) => axis.axisId));
    for (const id of spacerAxisIds(buildPanelAxes(["coolant_temperature"]), 3)) {
      expect(real.has(id)).toBe(false);
    }
  });

  it("reserves exactly the widest panel's right-axis count for every panel", () => {
    const panels = chartPanelsFor(ALL_METRIC_KEYS);
    const reserved = panels.reduce(
      (max, panel) => Math.max(max, panel.axes.filter((a) => a.orientation === "right").length),
      0,
    );
    // Two right axes (the engine panel's % and km/h) — every panel gets exactly
    // this many right-axis slots once spacers are added.
    expect(reserved).toBe(2);
    for (const panel of panels) {
      const used = panel.axes.filter((a) => a.orientation === "right").length;
      const slots = used + spacerAxisIds(panel.axes, reserved).length;
      expect(slots).toBe(reserved);
    }
  });
});
