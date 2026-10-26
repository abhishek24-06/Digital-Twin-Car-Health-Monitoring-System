/**
 * Query keys, centralised so invalidation after a mutation can never drift
 * from the key a component reads.
 */
export const queryKeys = {
  vehicles: ["vehicles"] as const,
  vehicle: (vehicleId: string) => ["vehicles", vehicleId] as const,

  simulations: ["simulations"] as const,

  /**
   * Paginated table rows. Optional window bounds pin the page to one shared
   * window (they belong to the key, so advancing that window refetches).
   */
  telemetry: (
    vehicleId: string,
    rangeKey: string,
    page: number,
    startIso = "",
    endIso = "",
  ) => ["telemetry", vehicleId, rangeKey, page, startIso, endIso] as const,
  telemetryWindow: (vehicleId: string, rangeKey: string) =>
    ["telemetry-window", vehicleId, rangeKey] as const,
  /**
   * Chart series keyed by the *exact* window bounds, so advancing the shared
   * window (refresh/interval) always refetches and the chart can never show
   * data from a window other than the one the label describes.
   */
  telemetrySeries: (
    vehicleId: string,
    rangeKey: string,
    startIso: string,
    endIso: string,
  ) => ["telemetry-series", vehicleId, rangeKey, startIso, endIso] as const,

  health: (vehicleId: string) => ["health", vehicleId] as const,
  healthHistory: (vehicleId: string, page: number) =>
    ["health-history", vehicleId, page] as const,
  liveHealth: (vehicleId: string) => ["live-health", vehicleId] as const,
  historicalAnalytics: (vehicleId: string, range: string, timezone: string) =>
    ["historical-analytics", vehicleId, range, timezone] as const,

  agentDashboard: (vehicleId: string) => ["agent-dashboard", vehicleId] as const,
  agentLatest: (vehicleId: string) => ["agent-latest", vehicleId] as const,
  agentHistory: (vehicleId: string, page: number) =>
    ["agent-history", vehicleId, page] as const,

  /**
   * Persistent alerts. `alertsRoot` is the prefix used to invalidate every
   * page/filter at once after a lifecycle mutation.
   */
  alertsRoot: (vehicleId: string) => ["alerts", vehicleId] as const,
  alerts: (vehicleId: string, status: string, severity: string, page: number) =>
    ["alerts", vehicleId, status, severity, page] as const,
  alert: (vehicleId: string, alertId: string) =>
    ["alerts", vehicleId, "detail", alertId] as const,
  /** Authorized owner + vehicle identity for an incident report. */
  incidentContext: (vehicleId: string) =>
    ["incident-context", vehicleId] as const,

  ragSearch: (vehicleId: string | null, query: string) =>
    ["rag-search", vehicleId, query] as const,
  ragHealth: ["rag-health"] as const,
  ragDocuments: ["rag-documents"] as const,
  ragDocument: (documentId: string) => ["rag-documents", documentId] as const,

  /** Fleet-level read models (the dashboard). */
  fleetOverview: ["fleet-overview"] as const,

  /** Platform probes and workflow status, keyed apart so one can fail alone. */
  apiLiveness: ["system", "api-liveness"] as const,
  databaseHealth: ["system", "database-health"] as const,
  workflowSystemStatus: ["system", "workflow-status"] as const,
  /**
   * Derived per-vehicle pipeline state (`/workflow/state`). The key shape is
   * shared with the simulation-control view so both read one cache entry.
   */
  workflowState: (vehicleId: string) => ["workflow-state", vehicleId] as const,
};