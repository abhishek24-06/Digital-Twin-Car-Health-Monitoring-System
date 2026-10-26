/**
 * Central unit and measurement registry.
 *
 * The backend is the source of truth for *numbers* and their canonical,
 * machine-readable units (`app/intelligence/models.py::METRIC_UNITS` and
 * `Finding.quantity`). This module is the single place that turns one of those
 * numbers into something a human can read: a name, a display unit, a precision,
 * and - crucially - *what kind of quantity it is*.
 *
 * The distinction matters. `"C"` on its own cannot tell an absolute coolant
 * temperature apart from a coolant temperature *change*; a `0.5` cannot tell a
 * 0-1 ratio apart from a count. So callers pass the metric id, the unit and the
 * rule id, and this module decides how to render them - never the other way
 * round. Nothing here mutates stored values; the only transformation is the
 * presentation-only ratio -> percentage conversion, which happens in exactly
 * one place.
 */

import { metricMeta, type MetricMeta } from "@/lib/metrics";
import { formatNumber, humanizeKey } from "@/lib/format";

/** What kind of quantity a number represents. */
export type Quantity =
  | "instantaneous"
  | "change"
  | "ratio"
  | "duration"
  | "count"
  | "score"
  | "unknown";

/** A resolved, renderable measurement. */
export interface Measurement {
  /** Human-readable name of what is measured, e.g. "Coolant temperature increase". */
  label: string;
  /** Display unit; "" when the quantity is dimensionless or unknown. */
  unit: string;
  /** Digits after the decimal point (ignored for ratio-as-percent rendering). */
  decimals: number;
  quantity: Quantity;
  /** Render a stored 0..1 ratio as a percentage. Presentation only. */
  ratioAsPercent: boolean;
  /** True when a real unit or semantics could be established. */
  known: boolean;
}

const DEFAULT_DECIMALS = 1;

/**
 * Canonical backend unit -> display unit.
 *
 * The backend keeps ASCII units as stable machine identifiers ("C", "RPM");
 * the UI renders the typographically correct form. Only the display changes.
 */
const UNIT_DISPLAY: Readonly<Record<string, string>> = {
  C: "°C",
  "°C": "°C",
  RPM: "rpm",
  rpm: "rpm",
  V: "V",
  "%": "%",
  "km/h": "km/h",
  km: "km",
  s: "s",
};

/** A stored ratio is shown as a percentage; everything else keeps its unit. */
const RATIO_UNIT = "%";

/** Best-effort quantity inferred from a lone unit (used for unknown metrics). */
function quantityFromUnit(unit: string | null | undefined): Quantity | null {
  if (!unit) return null;
  if (unit === "ratio") return "ratio";
  if (unit === "s") return "duration";
  if (unit in UNIT_DISPLAY) return "instantaneous";
  return null;
}

/** Map a canonical unit to its display form without inventing one. */
export function displayUnit(unit: string | null | undefined): string {
  if (!unit) return "";
  return UNIT_DISPLAY[unit] ?? unit;
}

interface RuleMeasurement {
  /** Unit is borrowed from this metric's display unit when none is supplied. */
  metric: string;
  /** Names the *derived* quantity, not the underlying metric. */
  label: string;
  quantity: Quantity;
  decimals?: number;
}

/**
 * Rules whose observed/threshold values are a different quantity from the
 * metric they are based on. Verified against `app/intelligence/rules.py`:
 * the rapid-rise rules reuse the temperature metric/unit for a *delta*.
 */
const RULE_MEASUREMENTS: Readonly<Record<string, RuleMeasurement>> = {
  RAPID_COOLANT_RISE: {
    metric: "coolant_temperature",
    label: "Coolant temperature increase",
    quantity: "change",
  },
  RAPID_OIL_TEMP_RISE: {
    metric: "oil_temperature",
    label: "Oil temperature increase",
    quantity: "change",
  },
  LOW_DATA_COVERAGE: {
    metric: "telemetry",
    label: "Telemetry coverage",
    quantity: "ratio",
  },
  TELEMETRY_GAP: {
    metric: "telemetry",
    label: "Telemetry gap",
    quantity: "duration",
  },
};

/** Labels for derived, non-telemetry metrics the rule engine reports. */
const PSEUDO_METRICS: Readonly<Record<string, string>> = {
  telemetry: "Telemetry",
};

export interface MeasurementInput {
  metric?: string | null;
  unit?: string | null;
  ruleId?: string | null;
  /** Backend `Finding.quantity`, when present (health context / diagnosis). */
  quantity?: Quantity | null;
}

/**
 * Resolve how to render an observed value / threshold.
 *
 * Resolution order:
 *  1. a known rule that reports a derived quantity (change/ratio/duration);
 *  2. a known telemetry metric (uses the metric registry);
 *  3. an unknown metric with a unit we understand;
 *  4. otherwise an unknown quantity, rendered with **no** fabricated unit.
 */
export function measurementFor(input: MeasurementInput): Measurement {
  const rule = input.ruleId ? RULE_MEASUREMENTS[input.ruleId] : undefined;

  if (rule) {
    const unit = displayUnit(input.unit ?? metricMeta(rule.metric)?.unit);
    const quantity = input.quantity ?? rule.quantity;
    return {
      label: rule.label,
      unit: quantity === "ratio" ? RATIO_UNIT : unit,
      decimals: rule.decimals ?? metricMeta(rule.metric)?.decimals ?? DEFAULT_DECIMALS,
      quantity,
      ratioAsPercent: quantity === "ratio",
      known: true,
    };
  }

  const meta: MetricMeta | undefined = metricMeta(input.metric);
  if (meta) {
    return {
      label: meta.label,
      unit: meta.unit,
      decimals: meta.decimals,
      quantity: input.quantity ?? "instantaneous",
      ratioAsPercent: false,
      known: true,
    };
  }

  const quantity = input.quantity ?? quantityFromUnit(input.unit) ?? "unknown";
  const label =
    (input.metric ? PSEUDO_METRICS[input.metric] ?? humanizeKey(input.metric) : "") ||
    "Value";
  const ratioAsPercent = quantity === "ratio" || input.unit === "ratio";

  return {
    label,
    unit: ratioAsPercent ? RATIO_UNIT : displayUnit(input.unit),
    decimals:
      quantity === "duration"
        ? 1
        : quantity === "count"
          ? 0
          : DEFAULT_DECIMALS,
    quantity,
    ratioAsPercent,
    known: quantity !== "unknown" || Boolean(input.unit),
  };
}

/** 0.1189 -> "11.89", 0.5 -> "50" (ratio), 3200 -> "3,200" (rpm). */
export function numericText(
  value: number | null | undefined,
  measurement: Measurement,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  if (measurement.ratioAsPercent) return trimZeros((value * 100).toFixed(2));
  return formatNumber(value, measurement.decimals);
}

/** A value with its unit, e.g. "11.89%" or "108.2 °C". */
export function formatMeasurement(
  value: number | null | undefined,
  measurement: Measurement,
): string {
  const text = numericText(value, measurement);
  if (text === "—") return text;
  if (!measurement.unit) return text;
  // "11.89%" reads better than "11.89 %".
  return measurement.unit === "%" ? `${text}%` : `${text} ${measurement.unit}`;
}

function trimZeros(text: string): string {
  return text.includes(".") ? text.replace(/\.?0+$/, "") : text;
}

/**
 * The canonical presentation of a stored 0–1 ratio: a percentage with up to two
 * decimals, trailing zeros trimmed (0.1189 -> "11.89%", 0.5 -> "50%").
 *
 * Coverage and similar ratios must render identically whether they appear in a
 * finding, an alert, a health summary or a simulation gate, so they all go
 * through this one helper rather than each multiplying by 100 themselves.
 */
export const RATIO_MEASUREMENT: Measurement = {
  label: "Ratio",
  unit: RATIO_UNIT,
  decimals: 2,
  quantity: "ratio",
  ratioAsPercent: true,
  known: true,
};

/** Format a stored 0–1 ratio as a percentage. */
export function formatRatioPercent(value: number | null | undefined): string {
  return formatMeasurement(value, RATIO_MEASUREMENT);
}

/* ------------------------------------------------------------------ */
/* Direction and rule vocabulary                                       */
/* ------------------------------------------------------------------ */

export type ThresholdDirection = "minimum" | "maximum" | "increase" | "limit";

/**
 * Which way a rule's threshold points, derived from the stable rule id
 * (verified against `app/intelligence/rules.py`).
 */
export function thresholdDirection(ruleId: string | null | undefined): ThresholdDirection {
  if (!ruleId) return "limit";
  if (ruleId === "LOW_DATA_COVERAGE") return "minimum";
  if (ruleId.startsWith("RAPID_") || ruleId.endsWith("_RISE")) return "increase";
  if (ruleId.endsWith("_LOW")) return "minimum";
  if (ruleId.endsWith("_HIGH") || ruleId.endsWith("_UNUSUAL")) return "maximum";
  return "limit";
}

/** "Threshold", "Threshold (minimum)", "Configured increase threshold". */
export function thresholdCaption(ruleId: string | null | undefined): string {
  switch (thresholdDirection(ruleId)) {
    case "minimum":
      return "Threshold (minimum)";
    case "maximum":
      return "Threshold (maximum)";
    case "increase":
      return "Threshold (increase)";
    default:
      return "Threshold";
  }
}

/** Long-form threshold description used in prose contexts. */
export function thresholdDescription(ruleId: string | null | undefined): string {
  switch (thresholdDirection(ruleId)) {
    case "minimum":
      return "Configured minimum";
    case "maximum":
      return "Configured maximum";
    case "increase":
      return "Configured increase threshold";
    default:
      return "Configured threshold";
  }
}

/** Caption for the observed value; makes a change explicit. */
export function observedCaption(measurement: Measurement): string {
  return measurement.quantity === "change" ? "Observed increase" : "Observed";
}

/**
 * Human-readable titles per rule id. Mirrors
 * `app/services/alert_service.py::_RULE_TITLES` and adds the data-sufficiency
 * rules, so a raw `matching_evidence` rule id is never shown verbatim.
 */
const RULE_TITLES: Readonly<Record<string, string>> = {
  COOLANT_TEMP_HIGH: "Coolant temperature high",
  OIL_TEMP_HIGH: "Oil temperature high",
  BATTERY_VOLTAGE_LOW: "Battery voltage low",
  BATTERY_VOLTAGE_HIGH: "Battery voltage high",
  ENGINE_LOAD_HIGH: "Engine load high",
  RPM_UNUSUAL: "Engine speed unusual",
  FUEL_LEVEL_LOW: "Fuel level low",
  RAPID_COOLANT_RISE: "Rapid coolant temperature rise",
  RAPID_OIL_TEMP_RISE: "Rapid oil temperature rise",
  TELEMETRY_GAP: "Telemetry gap",
  LOW_DATA_COVERAGE: "Low telemetry coverage",
  INSUFFICIENT_DATA: "Insufficient data",
  LIMITED_DATA: "Limited data",
  LIVE_DATA_SUFFICIENCY: "Live data sufficiency",
};

const RULE_ID_PATTERN = /^[A-Z][A-Z0-9_]{2,}$/;

export function ruleLabel(ruleId: string): string {
  return RULE_TITLES[ruleId] ?? humanizeKey(ruleId);
}

/**
 * Render one `matching_evidence` entry. The value is model prose, so it is
 * never parsed for numbers; the only normalisation is turning a bare rule id
 * into its human title.
 */
export function matchingEvidenceLabel(value: string): string {
  const trimmed = value.trim();
  return RULE_ID_PATTERN.test(trimmed) ? ruleLabel(trimmed) : value;
}
