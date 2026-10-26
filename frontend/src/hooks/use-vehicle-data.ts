"use client";

import { useQuery } from "@tanstack/react-query";
import { ApiError } from "@/lib/api-error";
import { queryKeys } from "@/lib/query-keys";
import {
  agentApi,
  healthApi,
  historicalAnalyticsApi,
  liveHealthApi,
  telemetryApi,
  vehiclesApi,
} from "@/services/vehicles";
import { alertsApi } from "@/services/alerts";
import { workflowApi } from "@/services/workflow";
import type {
  AlertDetail,
  AlertItem,
  AlertStatus,
  DiagnosisResponse,
  HealthContextResponse,
  HistoricalAnalyticsResponse,
  HistoricalRangePreset,
  IncidentContextResponse,
  LiveHealthStatusResponse,
  PaginatedResponse,
  Severity,
  TelemetryResponse,
  VehicleResponse,
  WorkflowStateResponse,
} from "@/types/api";

/** Vehicles the signed-in user owns (backend filters by ownership). */
export function useVehicles(options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: queryKeys.vehicles,
    queryFn: ({ signal }) => vehiclesApi.list(1, 100, signal),
    select: (data: PaginatedResponse<VehicleResponse>) => data.items,
    enabled: options.enabled ?? true,
    staleTime: 30_000,
  });
}

export function useVehicle(vehicleId: string | null | undefined) {
  return useQuery({
    queryKey: queryKeys.vehicle(vehicleId ?? "none"),
    queryFn: ({ signal }) => vehiclesApi.get(vehicleId as string, signal),
    enabled: Boolean(vehicleId),
  });
}

/**
 * Latest persisted health context. A 404 means "no snapshot yet" — that is an
 * empty state, not an error, so it is normalised to `null` here.
 */
export function useHealthContext(vehicleId: string | null | undefined) {
  return useQuery({
    queryKey: queryKeys.health(vehicleId ?? "none"),
    queryFn: async ({ signal }): Promise<HealthContextResponse | null> => {
      try {
        return await healthApi.latest(vehicleId as string, signal);
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
    },
    enabled: Boolean(vehicleId),
    retry: 1,
  });
}

export interface TelemetryRangeSpec {
  key: string;
  minutes: number;
}

/**
 * One explicit telemetry window shared by the explorer's label, table and
 * chart queries — a single source of truth so they can never drift apart.
 * `endMs` is the window's anchor instant; advancing it re-fetches everything.
 */
export interface TelemetryWindow {
  startMs: number;
  endMs: number;
}

/** Point budget requested from `/telemetry/series` (bounded full-window chart). */
export const TELEMETRY_SERIES_MAX_POINTS = 300;

/**
 * Telemetry for a trailing window.
 *
 * By default the window is computed inside `queryFn` (not during render) so it
 * always reflects "the last N minutes" at request time. Pass an explicit
 * `window` to pin the query — and the query *key* — to one shared window: the
 * key then carries the bounds, so whoever advances the window triggers the
 * refresh and no request can quietly observe a different window than the one
 * on screen.
 */
export function useTelemetryWindow(
  vehicleId: string | null | undefined,
  range: TelemetryRangeSpec | null,
  options: {
    page?: number;
    pageSize?: number;
    enabled?: boolean;
    /** Explicit shared window; when present it drives the key and the query. */
    window?: TelemetryWindow;
  } = {},
) {
  const { page = 1, pageSize = 100, window } = options;
  const startIso = window ? new Date(window.startMs).toISOString() : "";
  const endIso = window ? new Date(window.endMs).toISOString() : "";
  return useQuery({
    queryKey: queryKeys.telemetry(
      vehicleId ?? "none",
      range?.key ?? "none",
      page,
      startIso,
      endIso,
    ),
    queryFn: ({ signal }) => {
      const end = window?.endMs ?? Date.now();
      const start = window?.startMs ?? end - (range?.minutes ?? 60) * 60_000;
      return telemetryApi.list(
        vehicleId as string,
        { page, pageSize, startTime: new Date(start).toISOString(), endTime: new Date(end).toISOString() },
        signal,
      );
    },
    enabled: Boolean(vehicleId) && Boolean(range) && (options.enabled ?? true),
    // Live-ish: the simulator streams continuously, so poll gently — unless an
    // explicit window is supplied, whose owner advances it (one shared cadence
    // for label + table + chart instead of two independent clocks).
    refetchInterval: window ? false : 20_000,
    refetchIntervalInBackground: false,
    placeholderData: (previous) => previous,
    staleTime: 5_000,
  });
}

/**
 * Full-window chart data (`GET /vehicles/{id}/telemetry/series`).
 *
 * Deliberately independent of `useTelemetryWindow`'s pagination: the series
 * tiles the whole shared window with at most `TELEMETRY_SERIES_MAX_POINTS`
 * server-bucketed points, so changing the table page never changes what the
 * chart shows and a 24-hour range never pulls ~86k raw rows into the browser.
 */
export function useTelemetrySeries(
  vehicleId: string | null | undefined,
  range: TelemetryRangeSpec | null,
  window: TelemetryWindow | null | undefined,
  options: { enabled?: boolean } = {},
) {
  const startIso = window ? new Date(window.startMs).toISOString() : "";
  const endIso = window ? new Date(window.endMs).toISOString() : "";
  return useQuery({
    queryKey: queryKeys.telemetrySeries(
      vehicleId ?? "none",
      range?.key ?? "none",
      startIso,
      endIso,
    ),
    queryFn: ({ signal }) =>
      telemetryApi.series(
        vehicleId as string,
        {
          startTime: startIso,
          endTime: endIso,
          maxPoints: TELEMETRY_SERIES_MAX_POINTS,
        },
        signal,
      ),
    enabled:
      Boolean(vehicleId) &&
      Boolean(range) &&
      Boolean(window) &&
      (options.enabled ?? true),
    // The shared window's advance is what refetches this; polling here would
    // be a second clock with its own (drifting) idea of "now".
    refetchInterval: false,
    refetchIntervalInBackground: false,
    placeholderData: (previous) => previous,
    staleTime: 5_000,
  });
}

/**
 * Derived telemetry-pipeline state for one vehicle (`GET /workflow/state`):
 * the backend's own view of the simulator lifecycle and the exact newest
 * persisted sample (`last_telemetry_at`), both from real process/database
 * signals. Polls on the explorer's cadence so "live" vs "stale" vs "stopped"
 * claims stay honest; shares its cache entry with the simulation-control view
 * (same query key shape).
 */
export function useTelemetryPipelineState(
  vehicleId: string | null | undefined,
) {
  return useQuery({
    queryKey: queryKeys.workflowState(vehicleId ?? "none"),
    queryFn: ({ signal }) =>
      workflowApi.getState({ vehicle_id: vehicleId as string }, signal),
    select: (data: WorkflowStateResponse) => data.items[0] ?? null,
    enabled: Boolean(vehicleId),
    refetchInterval: 20_000,
    refetchIntervalInBackground: false,
    placeholderData: (previous) => previous,
    staleTime: 5_000,
  });
}

/** The newest telemetry sample, derived from the first row (newest first). */
export function latestTelemetry(
  items: TelemetryResponse[] | undefined,
): TelemetryResponse | null {
  return items && items.length > 0 ? items[0] : null;
}

export function useHealthHistory(
  vehicleId: string | null | undefined,
  page = 1,
) {
  return useQuery({
    queryKey: queryKeys.healthHistory(vehicleId ?? "none", page),
    queryFn: ({ signal }) =>
      healthApi.history(vehicleId as string, { page, pageSize: 20 }, signal),
    enabled: Boolean(vehicleId),
  });
}

/**
 * Live current-session health. Polls gently while the page is open: the live
 * view reflects the fresh current run (fresh / collecting / stale / no session)
 * plus the definitive assessment once the sufficiency gate clears.
 */
export function useLiveHealth(vehicleId: string | null | undefined) {
  return useQuery({
    queryKey: queryKeys.liveHealth(vehicleId ?? "none"),
    queryFn: ({ signal }): Promise<LiveHealthStatusResponse> =>
      liveHealthApi.get(vehicleId as string, signal),
    enabled: Boolean(vehicleId),
    refetchInterval: 10_000,
    refetchIntervalInBackground: false,
    staleTime: 5_000,
  });
}

export interface HistoricalAnalyticsQuerySpec {
  range: HistoricalRangePreset;
  timezone: string;
  startTime?: string;
  endTime?: string;
}

/** Read-only historical analytics for one validated window (null spec = disabled). */
export function useHistoricalAnalytics(
  vehicleId: string | null | undefined,
  params: HistoricalAnalyticsQuerySpec | null,
) {
  return useQuery({
    queryKey: queryKeys.historicalAnalytics(
      vehicleId ?? "none",
      params?.range ?? "none",
      params?.timezone ?? "none",
    ),
    queryFn: ({ signal }): Promise<HistoricalAnalyticsResponse> =>
      historicalAnalyticsApi.get(vehicleId as string, params as HistoricalAnalyticsQuerySpec, signal),
    enabled: Boolean(vehicleId) && params !== null,
  });
}

export function useAgentDashboard(vehicleId: string | null | undefined) {
  return useQuery({
    queryKey: queryKeys.agentDashboard(vehicleId ?? "none"),
    queryFn: ({ signal }) => agentApi.dashboard(vehicleId as string, signal),
    enabled: Boolean(vehicleId),
  });
}

/** Latest diagnosis; 404 means none yet (empty state, not an error). */
export function useLatestDiagnosis(vehicleId: string | null | undefined) {
  return useQuery({
    queryKey: queryKeys.agentLatest(vehicleId ?? "none"),
    queryFn: async ({ signal }): Promise<DiagnosisResponse | null> => {
      try {
        return await agentApi.latest(vehicleId as string, signal);
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
    },
    enabled: Boolean(vehicleId),
    retry: 1,
  });
}

export function useAgentHistory(
  vehicleId: string | null | undefined,
  page = 1,
) {
  return useQuery({
    queryKey: queryKeys.agentHistory(vehicleId ?? "none", page),
    queryFn: ({ signal }) =>
      agentApi.history(vehicleId as string, { page, pageSize: 20 }, signal),
    enabled: Boolean(vehicleId),
  });
}

export interface VehicleAlertsSpec {
  status?: AlertStatus;
  severity?: Severity;
  page?: number;
}

/**
 * A vehicle's persistent alerts. Placeholder data keeps the current page
 * visible while a filter/page change is fetching, so the table never flashes
 * empty between requests — but it is scoped to the *same vehicle*, so a vehicle
 * switch can never briefly show another vehicle's alerts.
 */
export function useVehicleAlerts(
  vehicleId: string | null | undefined,
  spec: VehicleAlertsSpec = {},
) {
  const { status, severity, page = 1 } = spec;
  const scope = vehicleId ?? "none";
  return useQuery({
    queryKey: queryKeys.alerts(scope, status ?? "all", severity ?? "all", page),
    queryFn: ({ signal }): Promise<PaginatedResponse<AlertItem>> =>
      alertsApi.list(vehicleId as string, { status, severity, page, pageSize: 20 }, signal),
    enabled: Boolean(vehicleId),
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey?.[1] === scope ? previous : undefined,
  });
}

/** One alert's detail (raw evidence + audit history). Disabled without an id. */
export function useAlertDetail(
  vehicleId: string | null | undefined,
  alertId: string | null | undefined,
) {
  return useQuery({
    queryKey: queryKeys.alert(vehicleId ?? "none", alertId ?? "none"),
    queryFn: ({ signal }): Promise<AlertDetail> =>
      alertsApi.get(vehicleId as string, alertId as string, signal),
    enabled: Boolean(vehicleId) && Boolean(alertId),
  });
}

/**
 * Authorized owner + vehicle identity for the incident report. Loaded once per
 * vehicle; the backend already withholds owner PII the viewer may not see, so
 * the response can be rendered directly.
 */
export function useIncidentContext(vehicleId: string | null | undefined) {
  return useQuery({
    queryKey: queryKeys.incidentContext(vehicleId ?? "none"),
    queryFn: ({ signal }): Promise<IncidentContextResponse> =>
      alertsApi.incidentContext(vehicleId as string, signal),
    enabled: Boolean(vehicleId),
  });
}