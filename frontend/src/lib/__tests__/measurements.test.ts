import { describe, expect, it } from "vitest";
import {
  displayUnit,
  formatMeasurement,
  formatRatioPercent,
  matchingEvidenceLabel,
  measurementFor,
  numericText,
  observedCaption,
  thresholdCaption,
  thresholdDirection,
} from "@/lib/measurements";

describe("displayUnit", () => {
  it("maps canonical backend units to display spellings without changing values", () => {
    expect(displayUnit("C")).toBe("°C");
    expect(displayUnit("°C")).toBe("°C");
    expect(displayUnit("RPM")).toBe("rpm");
    expect(displayUnit("rpm")).toBe("rpm");
    expect(displayUnit("V")).toBe("V");
    expect(displayUnit("%")).toBe("%");
    expect(displayUnit("km/h")).toBe("km/h");
    expect(displayUnit("s")).toBe("s");
  });

  it("never invents a unit for an unrecognised or missing one", () => {
    expect(displayUnit(null)).toBe("");
    expect(displayUnit(undefined)).toBe("");
    expect(displayUnit("")).toBe("");
    // A unit we do not understand is passed through verbatim, not guessed at.
    expect(displayUnit("furlongs")).toBe("furlongs");
  });
});

describe("measurementFor", () => {
  it("resolves known telemetry metrics with their label, unit and precision", () => {
    const voltage = measurementFor({ metric: "battery_voltage" });
    expect(voltage.label).toBe("Battery voltage");
    expect(voltage.unit).toBe("V");
    expect(voltage.decimals).toBe(1);
    expect(voltage.quantity).toBe("instantaneous");

    const rpm = measurementFor({ metric: "rpm" });
    expect(rpm.unit).toBe("rpm");
    expect(rpm.decimals).toBe(0);
  });

  it("renders the rapid-rise rule as a temperature change, not an absolute reading", () => {
    // The backend reuses the coolant_temperature metric/unit ("C") for a delta,
    // so only the rule id distinguishes the two.
    const rise = measurementFor({
      ruleId: "RAPID_COOLANT_RISE",
      metric: "coolant_temperature",
      unit: "C",
    });
    expect(rise.label).toBe("Coolant temperature increase");
    expect(rise.quantity).toBe("change");
    expect(rise.unit).toBe("°C");
    expect(observedCaption(rise)).toBe("Observed increase");
    expect(formatMeasurement(64.0, rise)).toBe("64.0 °C");
    expect(formatMeasurement(8.0, rise)).toBe("8.0 °C");
  });

  it("renders an absolute temperature rule as an instantaneous reading", () => {
    const absolute = measurementFor({
      ruleId: "COOLANT_TEMP_HIGH",
      metric: "coolant_temperature",
      unit: "C",
    });
    expect(absolute.quantity).toBe("instantaneous");
    expect(absolute.label).toBe("Coolant temperature");
    expect(formatMeasurement(115, absolute)).toBe("115.0 °C");
    expect(thresholdCaption("COOLANT_TEMP_HIGH")).toBe("Threshold (maximum)");
  });

  it("renders the coverage ratio as a percentage", () => {
    const coverage = measurementFor({
      ruleId: "LOW_DATA_COVERAGE",
      metric: "telemetry",
      unit: "ratio",
    });
    expect(coverage.quantity).toBe("ratio");
    expect(coverage.label).toBe("Telemetry coverage");
    expect(coverage.unit).toBe("%");
    // 0.1189 must read as 11.89%, and the 0.5 threshold as 50% - the stored
    // values are untouched.
    expect(formatMeasurement(0.1189, coverage)).toBe("11.89%");
    expect(formatMeasurement(0.5, coverage)).toBe("50%");
    expect(thresholdCaption("LOW_DATA_COVERAGE")).toBe("Threshold (minimum)");
  });

  it("renders the telemetry gap as a duration", () => {
    const gap = measurementFor({
      ruleId: "TELEMETRY_GAP",
      metric: "telemetry",
      unit: "s",
    });
    expect(gap.quantity).toBe("duration");
    expect(gap.unit).toBe("s");
    expect(formatMeasurement(30, gap)).toBe("30.0 s");
  });

  it("honours an explicit quantity supplied by the backend", () => {
    const m = measurementFor({
      ruleId: "RAPID_OIL_TEMP_RISE",
      metric: "oil_temperature",
      unit: "C",
      quantity: "change",
    });
    expect(m.quantity).toBe("change");
  });

  it("uses the provided unit for an unknown metric rather than guessing", () => {
    const m = measurementFor({ metric: "mystery_metric", unit: "C" });
    expect(m.quantity).toBe("instantaneous");
    expect(m.unit).toBe("°C");
    expect(m.label).toBe("Mystery Metric");
    expect(m.known).toBe(true);
  });

  it("fabricates nothing for a fully unknown metric", () => {
    const m = measurementFor({ metric: "mystery_metric" });
    expect(m.unit).toBe("");
    expect(m.quantity).toBe("unknown");
    expect(m.known).toBe(false);
    expect(formatMeasurement(1.234, m)).toBe("1.2");
  });
});

describe("formatMeasurement", () => {
  it("formats voltage and temperature with one decimal", () => {
    expect(formatMeasurement(10.99, measurementFor({ metric: "battery_voltage" }))).toBe(
      "11.0 V",
    );
    expect(formatMeasurement(87.443, measurementFor({ metric: "coolant_temperature" }))).toBe(
      "87.4 °C",
    );
  });

  it("formats rpm as a grouped integer with the unit", () => {
    expect(formatMeasurement(3200, measurementFor({ metric: "rpm" }))).toBe("3,200 rpm");
    expect(formatMeasurement(3200.6, measurementFor({ metric: "rpm" }))).toBe("3,201 rpm");
  });

  it("formats a percentage metric without a space before the sign", () => {
    expect(formatMeasurement(61.44, measurementFor({ metric: "engine_load" }))).toBe("61.4%");
  });

  it("renders the unit exactly once", () => {
    const rendered = formatMeasurement(87.4, measurementFor({ metric: "coolant_temperature" }));
    expect(rendered.match(/°C/g)).toHaveLength(1);
  });

  it("handles zero, negatives and large magnitudes", () => {
    expect(formatMeasurement(0, measurementFor({ metric: "engine_load" }))).toBe("0.0%");
    expect(formatMeasurement(-5.25, measurementFor({ metric: "coolant_temperature" }))).toBe(
      "-5.3 °C",
    );
    expect(formatMeasurement(81234.4, measurementFor({ metric: "odometer" }))).toBe(
      "81,234.4 km",
    );
  });

  it("renders a placeholder for null, undefined and non-finite values", () => {
    const m = measurementFor({ metric: "coolant_temperature" });
    expect(formatMeasurement(null, m)).toBe("—");
    expect(formatMeasurement(undefined, m)).toBe("—");
    expect(formatMeasurement(Number.NaN, m)).toBe("—");
    expect(formatMeasurement(Number.POSITIVE_INFINITY, m)).toBe("—");
  });
});

describe("numericText", () => {
  it("returns just the number, using the measurement's precision", () => {
    expect(numericText(3200, measurementFor({ metric: "rpm" }))).toBe("3,200");
    expect(numericText(0.1189, measurementFor({ ruleId: "LOW_DATA_COVERAGE", unit: "ratio" }))).toBe(
      "11.89",
    );
  });
});

describe("formatRatioPercent", () => {
  it("renders a stored 0-1 ratio as a trimmed percentage", () => {
    expect(formatRatioPercent(0.1189)).toBe("11.89%");
    expect(formatRatioPercent(0.5)).toBe("50%");
    expect(formatRatioPercent(0.8)).toBe("80%");
    expect(formatRatioPercent(1)).toBe("100%");
    expect(formatRatioPercent(0)).toBe("0%");
    expect(formatRatioPercent(null)).toBe("—");
  });
});

describe("thresholdDirection / captions", () => {
  it("derives the threshold direction from the rule id", () => {
    expect(thresholdDirection("BATTERY_VOLTAGE_LOW")).toBe("minimum");
    expect(thresholdDirection("COOLANT_TEMP_HIGH")).toBe("maximum");
    expect(thresholdDirection("RPM_UNUSUAL")).toBe("maximum");
    expect(thresholdDirection("RAPID_OIL_TEMP_RISE")).toBe("increase");
    expect(thresholdDirection("SOMETHING_ELSE")).toBe("limit");
    expect(thresholdDirection(null)).toBe("limit");
  });

  it("labels the threshold meaningfully", () => {
    expect(thresholdCaption("FUEL_LEVEL_LOW")).toBe("Threshold (minimum)");
    expect(thresholdCaption("ENGINE_LOAD_HIGH")).toBe("Threshold (maximum)");
    expect(thresholdCaption("RAPID_COOLANT_RISE")).toBe("Threshold (increase)");
    expect(thresholdCaption("UNKNOWN_RULE")).toBe("Threshold");
  });
});

describe("matchingEvidenceLabel", () => {
  it("turns a bare rule id into its human title", () => {
    expect(matchingEvidenceLabel("BATTERY_VOLTAGE_LOW")).toBe("Battery voltage low");
    expect(matchingEvidenceLabel("RAPID_COOLANT_RISE")).toBe("Rapid coolant temperature rise");
  });

  it("leaves free-form prose untouched", () => {
    const prose = "Coolant temperature rose 64.0 °C over the window";
    expect(matchingEvidenceLabel(prose)).toBe(prose);
  });
});
