import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { VehicleAlertsView } from "@/components/vehicles/vehicle-alerts-view";
import { alertsApi } from "@/services/alerts";
import { telemetryApi } from "@/services/vehicles";
import { renderWithProviders, TEST_VEHICLE } from "@/test/utils";
import type {
  AlertAnalysisWindow,
  AlertDetail,
  AlertItem,
  TelemetrySeriesResponse,
} from "@/types/api";

const params = vi.hoisted(() => ({
  id: "22222222-2222-4222-8222-222222222222",
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: params.id }),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/vehicles/1/alerts",
}));

vi.mock("@/services/alerts", () => ({
  alertsApi: {
    list: vi.fn(),
    get: vi.fn(),
    acknowledge: vi.fn(),
    resolve: vi.fn(),
    incidentContext: vi.fn(),
  },
}));

const INCIDENT_CONTEXT = {
  vehicle: {
    id: TEST_VEHICLE.id,
    make: TEST_VEHICLE.make,
    model: TEST_VEHICLE.model,
    year: TEST_VEHICLE.year,
    display_name: `${TEST_VEHICLE.make} ${TEST_VEHICLE.model}`,
    engine_type: TEST_VEHICLE.engine_type,
    combustion_engine: true,
    vin: TEST_VEHICLE.vin,
    source_type: TEST_VEHICLE.source_type,
    status: TEST_VEHICLE.status,
  },
  owner: {
    user_id: "99999999-9999-4999-8999-999999999999",
    full_name: "Alex Owner",
    email: "alex.owner@example.com",
  },
  telemetry: {
    window_start: null,
    window_end: null,
    sample_count: null,
    last_telemetry_at: "2026-01-01T10:04:00Z",
  },
  viewer_can_see_identity: true,
  generated_at: "2026-01-01T10:06:00Z",
};

const VEHICLE_ID = TEST_VEHICLE.id;

const OPEN_ALERT: AlertItem = {
  id: "aaaaaaaa-0000-4000-8000-000000000001",
  vehicle_id: VEHICLE_ID,
  simulation_run_id: "bbbbbbbb-0000-4000-8000-000000000001",
  rule_id: "COOLANT_TEMP_HIGH",
  category: "thermal",
  severity: "critical",
  status: "open",
  title: "Coolant temperature above safe range",
  message: "Coolant reached 108.2°C, above the 105°C limit.",
  metric: "coolant_temperature",
  observed_value: 108.2,
  threshold: 105,
  unit: "C",
  confidence: 0.9,
  provisional: false,
  occurrence_count: 3,
  first_seen_at: "2026-01-01T10:00:00Z",
  last_seen_at: "2026-01-01T10:05:00Z",
  snapshot_id: "cccccccc-0000-4000-8000-000000000001",
  acknowledged_at: null,
  acknowledged_by: null,
  acknowledge_note: null,
  resolved_at: null,
  resolved_by: null,
  resolution_note: null,
  created_at: "2026-01-01T10:05:01Z",
  updated_at: "2026-01-01T10:05:01Z",
};

const RESOLVED_ALERT: AlertItem = {
  ...OPEN_ALERT,
  id: "aaaaaaaa-0000-4000-8000-000000000002",
  rule_id: "OIL_TEMP_HIGH",
  severity: "warning",
  status: "resolved",
  title: "Oil temperature elevated",
  message: "Oil temperature stayed above its warning threshold.",
  resolved_at: "2026-01-01T11:00:00Z",
  resolved_by: null,
  resolution_note: "Condition cleared on the next evaluation.",
};

const OPEN_ALERT_DETAIL: AlertDetail = {
  ...OPEN_ALERT,
  // The real `evidence` payload is the raw rule finding.
  evidence: {
    rule_id: "COOLANT_TEMP_HIGH",
    severity: "critical",
    category: "thermal",
    metric: "coolant_temperature",
    observed_value: 108.2,
    threshold: 105,
    unit: "C",
    quantity: "instantaneous",
    message: "Coolant reached 108.2°C, above the 105°C limit.",
    confidence: 0.9,
    evidence: { sample_count: 42, mean: 96.1, median: 95.4, minimum: 88, maximum: 108.2 },
    window_start: "2026-01-01T10:00:00Z",
    window_end: "2026-01-01T10:05:00Z",
  },
  events: [
    {
      id: "e0000000-0000-4000-8000-000000000001",
      event_type: "created",
      from_status: null,
      to_status: "open",
      actor_user_id: null,
      note: null,
      created_at: "2026-01-01T10:05:01Z",
    },
    {
      id: "e0000000-0000-4000-8000-000000000002",
      event_type: "acknowledged",
      from_status: "open",
      to_status: "acknowledged",
      actor_user_id: "99999999-9999-4999-8999-999999999999",
      note: "Booking a service slot",
      created_at: "2026-01-01T10:10:00Z",
    },
  ],
  analysis_window: {
    start: "2026-01-01T10:00:00Z",
    end: "2026-01-01T10:05:00Z",
    source: "recorded",
    derived: false,
    description: "Recorded analysis window — the exact range the rule was evaluated over.",
    minutes: 5,
  },
};

const RAPID_RISE_ALERT: AlertItem = {
  ...OPEN_ALERT,
  id: "aaaaaaaa-0000-4000-8000-000000000003",
  rule_id: "RAPID_COOLANT_RISE",
  severity: "warning",
  title: "Rapid coolant temperature rise",
  message: "Coolant temperature rose 64.0 °C over the analysis window.",
  observed_value: 64.0,
  threshold: 8.0,
};

const RAPID_RISE_DETAIL: AlertDetail = {
  ...RAPID_RISE_ALERT,
  // A rapid-rise finding reuses the coolant metric/unit but the observed value
  // is a *delta*, not a reading, so `quantity` is "change".
  evidence: {
    rule_id: "RAPID_COOLANT_RISE",
    severity: "warning",
    category: "thermal",
    metric: "coolant_temperature",
    observed_value: 64.0,
    threshold: 8.0,
    unit: "C",
    quantity: "change",
    message: "Coolant temperature has shown a rapid increase over the analysis window.",
    confidence: 0.9,
    evidence: { sample_count: 5, mean: 76.4, minimum: 45, maximum: 109 },
    window_start: "2026-01-01T10:00:00Z",
    window_end: "2026-01-01T10:05:00Z",
  },
  events: [],
  analysis_window: {
    start: "2026-01-01T10:00:00Z",
    end: "2026-01-01T10:05:00Z",
    source: "recorded",
    derived: false,
    description: "Recorded analysis window — the exact range the rule was evaluated over.",
    minutes: 5,
  },
};

function page(items: AlertItem[], total = items.length) {
  return { items, page: 1, page_size: 20, total };
}

/** A bounded `/telemetry/series` payload with real coolant readings. */
function coolantSeriesFixture(): TelemetrySeriesResponse {
  const startIso = "2026-01-01T09:55:00.000Z";
  return {
    vehicle_id: TEST_VEHICLE.id,
    start_time: startIso,
    end_time: "2026-01-01T10:10:00.000Z",
    bucket_seconds: 30,
    max_points: 300,
    point_count: 12,
    points: Array.from({ length: 12 }, (_, index) => ({
      timestamp: new Date(Date.parse(startIso) + index * 30_000).toISOString(),
      sample_count: 2,
      rpm: null,
      speed: null,
      engine_load: null,
      coolant_temperature: 90 + index,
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

describe("VehicleAlertsView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    params.id = TEST_VEHICLE.id;
    vi.mocked(alertsApi.list).mockResolvedValue(page([]));
    vi.mocked(alertsApi.incidentContext).mockResolvedValue(INCIDENT_CONTEXT);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders persisted alerts with their severity, status and rule", async () => {
    vi.mocked(alertsApi.list).mockResolvedValue(page([OPEN_ALERT]));
    renderWithProviders(<VehicleAlertsView />);

    expect(
      await screen.findByText("Coolant temperature above safe range"),
    ).toBeTruthy();
    const row = within(screen.getByRole("list")).getByText("Coolant temperature above safe range");
    expect(within(row.closest("li")!).getByText("Critical")).toBeTruthy();
    expect(screen.getByText("open")).toBeTruthy();
    expect(screen.getByText("COOLANT_TEMP_HIGH")).toBeTruthy();
    expect(screen.getByText("×3")).toBeTruthy();
  });

  it("shows the honest empty state when there are no alerts", async () => {
    renderWithProviders(<VehicleAlertsView />);

    expect(await screen.findByText("No alerts")).toBeTruthy();
    expect(
      screen.getByText(/Alerts appear when a current-session health evaluation/),
    ).toBeTruthy();
  });

  it("asks the backend for an alert's detail and shows the incident report sections", async () => {
    const user = userEvent.setup();
    vi.mocked(alertsApi.list).mockResolvedValue(page([OPEN_ALERT]));
    vi.mocked(alertsApi.get).mockResolvedValue(OPEN_ALERT_DETAIL);

    renderWithProviders(<VehicleAlertsView />);

    await user.click(
      await screen.findByRole("button", {
        name: "Coolant temperature above safe range",
      }),
    );

    // The report is organised into the documented sections, in order.
    expect(await screen.findByText("Owner & Vehicle")).toBeTruthy();
    expect(screen.getByText("Incident summary")).toBeTruthy();
    expect(screen.getByText("Telemetry evidence")).toBeTruthy();
    expect(screen.getByText("Diagnosis & recommended actions")).toBeTruthy();
    expect(screen.getByText("Occurrence & audit history")).toBeTruthy();
    expect(screen.getByText("Technical details")).toBeTruthy();

    // Structured, human-readable evidence: units attached, and no raw
    // database/API field names leaking into the UI.
    expect(screen.getByText("Observed")).toBeTruthy();
    expect(screen.getByText("Threshold (maximum)")).toBeTruthy();
    expect(screen.getByText("105.0 °C")).toBeTruthy();
    expect(screen.getAllByText("108.2 °C").length).toBeGreaterThan(0);
    expect(screen.queryByText("observed_value")).toBeNull();
    expect(screen.queryByText("threshold")).toBeNull();
    // Per-sample statistics are labelled and carry the metric's unit.
    expect(screen.getByText("Samples")).toBeTruthy();
    expect(screen.getAllByText("42").length).toBeGreaterThan(0);
    expect(screen.getByText("96.1 °C")).toBeTruthy();
    // The creation event is attributed to the system, not a person.
    expect(screen.getByText("System")).toBeTruthy();
    // "Acknowledged" is both a status-filter option and the audit event label.
    expect(screen.getAllByText("Acknowledged").length).toBeGreaterThan(1);
    expect(screen.getByText(/Booking a service slot/)).toBeTruthy();
    // Recurrence is stated explicitly rather than left implicit.
    expect(screen.getByText(/recurred/i)).toBeTruthy();

    await waitFor(() =>
      expect(alertsApi.get).toHaveBeenCalledWith(
        VEHICLE_ID,
        OPEN_ALERT.id,
        expect.anything(),
      ),
    );
  });

  it("renders the authorized owner and vehicle identity from the backend", async () => {
    const user = userEvent.setup();
    vi.mocked(alertsApi.list).mockResolvedValue(page([OPEN_ALERT]));
    vi.mocked(alertsApi.get).mockResolvedValue(OPEN_ALERT_DETAIL);

    renderWithProviders(<VehicleAlertsView />);

    await user.click(
      await screen.findByRole("button", {
        name: "Coolant temperature above safe range",
      }),
    );

    // Owner identity is fetched from the authoritative endpoint, not inferred
    // from the signed-in user.
    expect(await screen.findByText("Alex Owner")).toBeTruthy();
    expect(screen.getByText("alex.owner@example.com")).toBeTruthy();
    // Vehicle identity is present, including the VIN the viewer may see.
    expect(screen.getByText(TEST_VEHICLE.vin)).toBeTruthy();
    expect(screen.getByText("Honda Civic")).toBeTruthy();
    // The model has no phone/registration field, and the report says so rather
    // than inventing one.
    expect(screen.getByText(/No phone number is stored/)).toBeTruthy();
    expect(screen.getByText(/Registration number not stored/)).toBeTruthy();

    await waitFor(() =>
      expect(alertsApi.incidentContext).toHaveBeenCalledWith(
        VEHICLE_ID,
        expect.anything(),
      ),
    );
  });

  it("withholds owner PII the backend did not return, without inferring it", async () => {
    const user = userEvent.setup();
    vi.mocked(alertsApi.list).mockResolvedValue(page([OPEN_ALERT]));
    vi.mocked(alertsApi.get).mockResolvedValue(OPEN_ALERT_DETAIL);
    // A viewer who is neither the owner nor an admin: the backend omits owner.
    vi.mocked(alertsApi.incidentContext).mockResolvedValue({
      ...INCIDENT_CONTEXT,
      owner: null,
      viewer_can_see_identity: false,
      vehicle: { ...INCIDENT_CONTEXT.vehicle, vin: null },
    });

    renderWithProviders(<VehicleAlertsView />);

    await user.click(
      await screen.findByRole("button", {
        name: "Coolant temperature above safe range",
      }),
    );

    expect(await screen.findByText("Owner & Vehicle")).toBeTruthy();
    expect(
      screen.getByText(/Owner contact details are restricted/),
    ).toBeTruthy();
    // The VIN is shown as restricted, not silently blank or fabricated.
    expect(screen.getByText("Restricted")).toBeTruthy();
    expect(screen.queryByText("alex.owner@example.com")).toBeNull();
  });

  it("keeps technical details available but collapsed, with copyable ids", async () => {
    const user = userEvent.setup();
    vi.mocked(alertsApi.list).mockResolvedValue(page([OPEN_ALERT]));
    vi.mocked(alertsApi.get).mockResolvedValue(OPEN_ALERT_DETAIL);

    renderWithProviders(<VehicleAlertsView />);

    await user.click(
      await screen.findByRole("button", {
        name: "Coolant temperature above safe range",
      }),
    );

    const details = await screen.findByText("Technical details");
    // Collapsed by default: the surrounding `<details>` is not open.
    expect(details.closest("details")?.open).toBe(false);

    await user.click(details);

    expect(screen.getByText("Rule ID")).toBeTruthy();
    expect(screen.getByText("Analysis run ID")).toBeTruthy();
    expect(screen.getByText("Detection timestamp")).toBeTruthy();
    // Rule and vehicle identifiers are copyable, not just shown.
    expect(
      screen.getByRole("button", { name: "Copy Incident ID" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy Rule ID" })).toBeTruthy();
  });

  it("presents a rapid-rise alert as a temperature change, with its window", async () => {
    const user = userEvent.setup();
    vi.mocked(alertsApi.list).mockResolvedValue(page([RAPID_RISE_ALERT]));
    vi.mocked(alertsApi.get).mockResolvedValue(RAPID_RISE_DETAIL);

    renderWithProviders(<VehicleAlertsView />);

    await user.click(
      await screen.findByRole("button", { name: "Rapid coolant temperature rise" }),
    );

    expect(await screen.findByText("Telemetry evidence")).toBeTruthy();
    // The delta is labelled as an increase, never as an absolute reading...
    expect(screen.getByText("Observed increase")).toBeTruthy();
    expect(screen.getByText("64.0 °C")).toBeTruthy();
    expect(screen.getByText("Threshold (increase)")).toBeTruthy();
    expect(screen.getByText("8.0 °C")).toBeTruthy();
    // ...and, being a change, it shows the window it was measured over.
    expect(screen.getAllByText("Window start").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Window end").length).toBeGreaterThan(0);
    // The underlying per-sample statistics keep the metric's own (absolute) unit.
    expect(screen.getByText("Minimum")).toBeTruthy();
    expect(screen.getByText("45.0 °C")).toBeTruthy();
    expect(screen.getByText("109.0 °C")).toBeTruthy();
  });

  it("shows an honest empty state when the recorded window has no chartable data", async () => {
    const user = userEvent.setup();
    vi.mocked(alertsApi.list).mockResolvedValue(page([OPEN_ALERT]));
    // Evidence with no recorded analysis window at all.
    vi.mocked(alertsApi.get).mockResolvedValue({
      ...OPEN_ALERT_DETAIL,
      evidence: { ...OPEN_ALERT_DETAIL.evidence, window_start: null, window_end: null },
      analysis_window: null,
    });

    renderWithProviders(<VehicleAlertsView />);
    await user.click(
      await screen.findByRole("button", {
        name: "Coolant temperature above safe range",
      }),
    );

    // The chart is explicitly unavailable rather than fabricated, and the
    // numeric evidence the rule recorded is still shown.
    expect(await screen.findByText("Chart unavailable")).toBeTruthy();
    expect(
      screen.getByText(/no metric or analysis window/i),
    ).toBeTruthy();
    expect(screen.getByText("Samples")).toBeTruthy();
  });

  it("hides combustion-only conditions on a non-combustion vehicle", async () => {
    const user = userEvent.setup();
    vi.mocked(alertsApi.list).mockResolvedValue(page([OPEN_ALERT]));
    // The alert carries both a combustion-only reading and a vehicle-type
    // reading; only the latter should survive for an electric vehicle.
    vi.mocked(alertsApi.get).mockResolvedValue({
      ...OPEN_ALERT_DETAIL,
      evidence: { ...OPEN_ALERT_DETAIL.evidence, rpm: 3200, battery_voltage: 12.6 },
    });
    vi.mocked(alertsApi.incidentContext).mockResolvedValue({
      ...INCIDENT_CONTEXT,
      vehicle: { ...INCIDENT_CONTEXT.vehicle, combustion_engine: false, engine_type: "Electric" },
    });

    renderWithProviders(<VehicleAlertsView />);
    await user.click(
      await screen.findByRole("button", {
        name: "Coolant temperature above safe range",
      }),
    );

    expect(await screen.findByText("Operating conditions at detection")).toBeTruthy();
    expect(screen.getByText("12.6 V")).toBeTruthy();
    expect(screen.queryByText("3200 rpm")).toBeNull();
  });

  it("shows combustion-only conditions on a combustion vehicle", async () => {
    const user = userEvent.setup();
    vi.mocked(alertsApi.list).mockResolvedValue(page([OPEN_ALERT]));
    vi.mocked(alertsApi.get).mockResolvedValue({
      ...OPEN_ALERT_DETAIL,
      evidence: { ...OPEN_ALERT_DETAIL.evidence, rpm: 3200, battery_voltage: 12.6 },
    });

    renderWithProviders(<VehicleAlertsView />);
    await user.click(
      await screen.findByRole("button", {
        name: "Coolant temperature above safe range",
      }),
    );

    expect(await screen.findByText("Operating conditions at detection")).toBeTruthy();
    expect(screen.getByText("3200 rpm")).toBeTruthy();
    expect(screen.getByText("12.6 V")).toBeTruthy();
  });
  it("acknowledges an alert (recording the action) without opening the dialog", async () => {
    const user = userEvent.setup();
    vi.mocked(alertsApi.list).mockResolvedValue(page([OPEN_ALERT]));
    vi.mocked(alertsApi.acknowledge).mockResolvedValue({
      ...OPEN_ALERT_DETAIL,
      status: "acknowledged",
      acknowledged_at: "2026-01-01T10:10:00Z",
    });

    renderWithProviders(<VehicleAlertsView />);

    await user.click(
      await screen.findByRole("button", { name: "Acknowledge" }),
    );

    await waitFor(() =>
      expect(alertsApi.acknowledge).toHaveBeenCalledWith(
        VEHICLE_ID,
        OPEN_ALERT.id,
        undefined,
      ),
    );
  });

  it("offers no acknowledge or resolve action on a resolved alert", async () => {
    vi.mocked(alertsApi.list).mockResolvedValue(page([RESOLVED_ALERT]));
    renderWithProviders(<VehicleAlertsView />);

    expect(await screen.findByText("Oil temperature elevated")).toBeTruthy();
    expect(screen.getByText("resolved")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Acknowledge" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Resolve" })).toBeNull();
    // The record is still inspectable.
    expect(screen.getByRole("button", { name: /Details/ })).toBeTruthy();
  });

  it("passes the selected status filter to the backend request", async () => {
    const user = userEvent.setup();
    renderWithProviders(<VehicleAlertsView />);

    const group = await screen.findByRole("group", {
      name: "Filter alerts by status",
    });
    await user.click(within(group).getByRole("button", { name: "Open" }));

    await waitFor(() =>
      expect(alertsApi.list).toHaveBeenCalledWith(
        VEHICLE_ID,
        expect.objectContaining({ status: "open", page: 1 }),
        expect.anything(),
      ),
    );
  });

  it("never shows one vehicle's alerts while another vehicle's are loading", async () => {
    vi.mocked(alertsApi.list).mockImplementation((vehicleId) =>
      Promise.resolve(vehicleId === VEHICLE_ID ? page([OPEN_ALERT]) : page([])),
    );

    const { rerender } = renderWithProviders(<VehicleAlertsView />);
    expect(
      await screen.findByText("Coolant temperature above safe range"),
    ).toBeTruthy();

    // Navigate to a different vehicle; the placeholder must be scoped, so the
    // previous vehicle's alert cannot leak into the new vehicle's view.
    params.id = "dddddddd-0000-4000-8000-000000000002";
    rerender(<VehicleAlertsView />);

    await waitFor(() =>
      expect(
        screen.queryByText("Coolant temperature above safe range"),
      ).toBeNull(),
    );
    expect(await screen.findByText("No alerts")).toBeTruthy();
  });
});

describe("VehicleAlertsView — print / export incident report", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    params.id = TEST_VEHICLE.id;
    vi.mocked(alertsApi.list).mockResolvedValue(page([OPEN_ALERT]));
    vi.mocked(alertsApi.get).mockResolvedValue(OPEN_ALERT_DETAIL);
    vi.mocked(alertsApi.incidentContext).mockResolvedValue(INCIDENT_CONTEXT);
    vi.spyOn(telemetryApi, "series").mockResolvedValue(coolantSeriesFixture());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Opens the detail dialog for the default coolant alert. */
  async function openReport(user: ReturnType<typeof userEvent.setup>) {
    await user.click(
      await screen.findByRole("button", {
        name: "Coolant temperature above safe range",
      }),
    );
    await screen.findByText("Incident summary");
  }

  it("invokes the browser print action exactly once per Export click", async () => {
    const user = userEvent.setup();
    const print = vi.spyOn(window, "print").mockImplementation(() => {});

    renderWithProviders(<VehicleAlertsView />);
    await openReport(user);

    await user.click(screen.getByRole("button", { name: /Export report/ }));

    expect(print).toHaveBeenCalledTimes(1);
  });

  it("targets the selected incident by marking only the report as the print root", async () => {
    const user = userEvent.setup();
    vi.spyOn(window, "print").mockImplementation(() => {});

    renderWithProviders(<VehicleAlertsView />);
    await openReport(user);

    // Exactly one print root, and it is the report container — not the page.
    const printRoots = document.querySelectorAll("[data-print-root]");
    expect(printRoots).toHaveLength(1);

    const printRoot = printRoots[0] as HTMLElement;
    expect(within(printRoot).getByText("Incident summary")).toBeTruthy();
    expect(within(printRoot).getByText("Owner & Vehicle")).toBeTruthy();
    expect(within(printRoot).getByText("Technical details")).toBeTruthy();
    expect(within(printRoot).getByText("Occurrence & audit history")).toBeTruthy();

    // The print root is the dialog's report content, not the whole app shell or
    // the alerts list: those are outside it.
    expect(printRoot.closest('[data-slot="dialog-content"]')).not.toBeNull();
    // The report does not nest a second print root.
    expect(printRoot.querySelector("[data-print-root]")).toBeNull();
    // The page-level "Alert log" list card is outside the print root.
    const alertLogHeading = screen.getByText("Alert log");
    expect(printRoot.contains(alertLogHeading)).toBe(false);
    expect(printRoot.contains(alertLogHeading.closest("section, div") as Node)).toBe(
      false,
    );
  });

  it("excludes the alerts list and application navigation from the print root", async () => {
    const user = userEvent.setup();

    renderWithProviders(<VehicleAlertsView />);
    await openReport(user);

    const printRoot = document.querySelector("[data-print-root]") as HTMLElement;
    // The alerts list lives on the page, outside the print root. The alert's
    // title appears both in the page list and in the report, so locate the page
    // list as the list element that is *not* inside the print root.
    const pageList = Array.from(document.querySelectorAll("ul")).find(
      (list) =>
        !printRoot.contains(list) &&
        list.textContent?.includes("Coolant temperature above safe range"),
    );
    expect(pageList).toBeTruthy();
    expect(printRoot.contains(pageList as Node)).toBe(false);
    // The page card heading is likewise outside the print root.
    expect(printRoot.textContent).not.toMatch(/Alert log/i);
  });

  it("keeps the modal header/footer controls and interactive chrome out of print", async () => {
    const user = userEvent.setup();

    renderWithProviders(<VehicleAlertsView />);
    await openReport(user);

    const printRoot = document.querySelector("[data-print-root]") as HTMLElement;

    // The action buttons live in the footer, which is marked print:hidden so the
    // print stylesheet removes it even though it is inside the report subtree.
    const footer = screen
      .getByRole("button", { name: /Export report/ })
      .closest(".print\\:hidden");
    expect(footer).not.toBeNull();
    expect((footer as HTMLElement).className).toContain("print:hidden");

    // Interactive affordances inside the report are explicitly print-hidden.
    await user.click(screen.getByText("Technical details"));
    expect(
      screen.getByRole("button", { name: "Copy Incident ID" }).className,
    ).toContain("print:hidden");

    // Every action control in the report subtree is either inside the
    // `print:hidden` footer or individually print-hidden (the copy controls).
    // The print stylesheet additionally hides any residual `button`/`textarea`.
    const reportButtons = Array.from(printRoot.querySelectorAll("button"));
    expect(reportButtons.length).toBeGreaterThan(0);
    for (const button of reportButtons) {
      const individuallyHidden = button.className.includes("print:hidden");
      const insideHiddenFooter = footer?.contains(button) ?? false;
      expect(individuallyHidden || insideHiddenFooter).toBe(true);
    }
  });

  it("does not constrain the report by the screen modal's scroll height in print", async () => {
    const user = userEvent.setup();

    renderWithProviders(<VehicleAlertsView />);
    await openReport(user);

    const printRoot = document.querySelector("[data-print-root]") as HTMLElement;
    expect(printRoot.contains(screen.getByText("Incident summary"))).toBe(true);

    const dialogContent = document.querySelector('[data-slot="dialog-content"]');
    expect(dialogContent).not.toBeNull();
    // Screen-only modal constraints exist on screen...
    expect(dialogContent?.className).toContain("max-h-[92vh]");
    expect(dialogContent?.className).toContain("overflow-hidden");
    // ...and are released for print via the print variants/stylesheet hooks.
    expect(dialogContent?.className).toContain("print:max-h-none");
    expect(dialogContent?.className).toContain("print:static");

    // The report's own scroll region releases overflow in print.
    const scrollRegion = screen
      .getByText("Owner & Vehicle")
      .closest("div.overflow-y-auto");
    expect(scrollRegion?.className).toContain("print:overflow-visible");
  });

  it("marks the telemetry chart with a printable container hook when data exists", async () => {
    const user = userEvent.setup();

    renderWithProviders(<VehicleAlertsView />);
    await openReport(user);

    // With a recorded window, the chart block is present and carries the
    // data-print-chart hook the print stylesheet sizes.
    await waitFor(() =>
      expect(document.querySelector("[data-print-chart]")).not.toBeNull(),
    );
    const printRoot = document.querySelector("[data-print-root]") as HTMLElement;
    expect(printRoot.querySelector("[data-print-chart]")).not.toBeNull();
    // The telemetry number evidence remains present regardless of chart render.
    expect(screen.getByText("Samples")).toBeTruthy();
  });

  it("keeps the telemetry chart card together so it never splits across pages", async () => {
    const user = userEvent.setup();

    renderWithProviders(<VehicleAlertsView />);
    await openReport(user);

    await waitFor(() =>
      expect(document.querySelector("[data-print-chart]")).not.toBeNull(),
    );
    // The whole chart card (title, plot and caption) is marked print-keep so
    // the print stylesheet can move it whole to the next page instead of
    // splitting the plot from its axis labels and legend.
    const chart = document.querySelector("[data-print-chart]") as HTMLElement;
    const card = chart.closest("[data-print-keep]");
    expect(card).not.toBeNull();
    expect(card?.contains(chart)).toBe(true);
    // The caption travels with the card.
    expect(
      card?.textContent?.includes("before, during and after the incident"),
    ).toBe(true);
  });

  it("prints an honest, readable no-data state when the window has no chartable samples", async () => {
    const user = userEvent.setup();
    vi.mocked(alertsApi.get).mockResolvedValue({
      ...OPEN_ALERT_DETAIL,
      evidence: {
        ...OPEN_ALERT_DETAIL.evidence,
        window_start: null,
        window_end: null,
      },
      analysis_window: null,
    } as AlertDetail);

    renderWithProviders(<VehicleAlertsView />);
    await openReport(user);

    // The empty state is inside the print root, so it prints as text rather than
    // a blank area, and no chart hook is fabricated.
    const printRoot = document.querySelector("[data-print-root]") as HTMLElement;
    expect(within(printRoot).getByText("Chart unavailable")).toBeTruthy();
    expect(
      within(printRoot).getByText(/no metric or analysis window/i),
    ).toBeTruthy();
    expect(document.querySelector("[data-print-chart]")).toBeNull();
  });

  it("includes technical details and audit history in the print root", async () => {
    const user = userEvent.setup();

    renderWithProviders(<VehicleAlertsView />);
    await openReport(user);

    const printRoot = document.querySelector("[data-print-root]") as HTMLElement;
    // Audit history is rendered in the report, including real notes.
    expect(within(printRoot).getByText(/Booking a service slot/)).toBeTruthy();
    expect(within(printRoot).getByText("System")).toBeTruthy();
    // Technical details section is present in the print root.
    expect(within(printRoot).getByText("Technical details")).toBeTruthy();
  });

  it("keeps the collapsible technical details inside the print root so print can expand it", async () => {
    const user = userEvent.setup();

    renderWithProviders(<VehicleAlertsView />);
    await openReport(user);

    const printRoot = document.querySelector("[data-print-root]") as HTMLElement;
    const details = within(printRoot).getByText("Technical details").closest(
      "details",
    );
    expect(details).not.toBeNull();
    // The disclosure is collapsed on screen, but it lives inside the print root
    // so the print stylesheet can reveal its body (otherwise the technical
    // fields would silently vanish from the exported report).
    expect(details?.hasAttribute("open")).toBe(false);
    expect(printRoot.contains(details as Node)).toBe(true);
    // The technical field values are present in the DOM, ready to print.
    expect(details?.textContent).toContain("Incident ID");
    expect(details?.textContent).toContain("Rule ID");
  });

  it("does not stack print handlers or mutate report state across repeated exports", async () => {
    const user = userEvent.setup();
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    const addSpy = vi.spyOn(window, "addEventListener");

    renderWithProviders(<VehicleAlertsView />);
    await openReport(user);

    const exportButton = screen.getByRole("button", { name: /Export report/ });

    const afterprintCalls = () =>
      addSpy.mock.calls.filter(([type]) => type === "afterprint").length;

    await user.click(exportButton);
    const firstCount = afterprintCalls();
    expect(firstCount).toBeGreaterThan(0);

    // Simulate the browser finishing the print, which triggers cleanup.
    window.dispatchEvent(new Event("afterprint"));
    const countAfterCleanup = afterprintCalls();

    await user.click(exportButton);
    expect(print).toHaveBeenCalledTimes(2);

    // The second export added at most the same number of listeners as the first
    // (one handler per open dialog), never accumulating unboundedly.
    const listenerDelta = afterprintCalls() - countAfterCleanup;
    expect(listenerDelta).toBeLessThanOrEqual(firstCount);

    // Exporting never changes the alert status or the report's audit history.
    const printRoot = document.querySelector("[data-print-root]") as HTMLElement;
    expect(within(printRoot).getByText("System")).toBeTruthy();
    expect(alertsApi.acknowledge).not.toHaveBeenCalled();
    expect(alertsApi.resolve).not.toHaveBeenCalled();
  });

  it("restores the document title after the print dialog closes", async () => {
    const user = userEvent.setup();
    vi.spyOn(window, "print").mockImplementation(() => {});

    const originalTitle = document.title;
    renderWithProviders(<VehicleAlertsView />);
    await openReport(user);

    await user.click(screen.getByRole("button", { name: /Export report/ }));
    // While printing, the title identifies the incident.
    expect(document.title).toBe(`Incident ${OPEN_ALERT.id}`);

    window.dispatchEvent(new Event("afterprint"));
    expect(document.title).toBe(originalTitle);
  });
});
