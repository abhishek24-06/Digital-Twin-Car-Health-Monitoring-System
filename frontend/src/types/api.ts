/**
 * TypeScript mirrors of the Digital Twin backend contract.
 *
 * Every shape here was read from the live `backend/openapi.json` and the
 * backend Pydantic schemas (`app/schemas/*`, `app/intelligence/models.py`,
 * `app/agent/schemas.py`, `app/rag/schemas.py`). Do not invent fields: if the
 * backend does not return them, they are not here.
 */

/* ---------------------------------------------------------------- */
/* Primitives + envelopes                                            */
/* ---------------------------------------------------------------- */

export type UUID = string;

/** ISO 8601 timestamp string, always UTC-suffixed (`2026-01-01T00:00:00Z`). */
export type IsoDateTime = string;

export interface PaginatedResponse<T> {
  items: T[];
  page: number;
  page_size: number;
  total: number;
}

/** FastAPI validation error as returned by the global 422 handler. */
export interface ValidationErrorItem {
  type: string;
  loc: string[];
  msg: string;
  input?: unknown;
}

export interface ApiErrorBody {
  detail: string | ValidationErrorItem[];
  error_code?: string;
}

/* ---------------------------------------------------------------- */
/* Auth + user                                                       */
/* ---------------------------------------------------------------- */

export type UserRole = "user" | "admin";

export interface UserResponse {
  id: UUID;
  email: string;
  role: UserRole;
  full_name: string | null;
  is_active: boolean;
  created_at: IsoDateTime;
}

export interface RegisterRequest {
  email: string;
  password: string;
  full_name?: string | null;
}

export interface LoginRequest {
  email: string;
  password: string;
}

export interface RefreshRequest {
  refresh_token: string;
}

export interface TokenResponse {
  access_token: string;
  refresh_token: string;
  token_type: "bearer";
  expires_in: number;
  user: UserResponse;
}

export interface UserProfileUpdate {
  full_name?: string | null;
}

/**
 * Shape returned by the Next.js session proxy (`/api/session*`). When
 * `authenticated` is false the other fields are absent — that is a signed-out
 * response, not an error.
 */
export interface SessionResponse {
  authenticated: boolean;
  access_token?: string;
  /** ISO timestamp; derived from the JWT `exp` claim or `expires_in`. */
  expires_at?: string;
  expires_in?: number;
  user?: UserResponse;
}

/* ---------------------------------------------------------------- */
/* Vehicles                                                          */
/* ---------------------------------------------------------------- */

export interface VehicleResponse {
  id: UUID;
  vin: string;
  make: string;
  model: string;
  year: number;
  engine_type: string | null;
  created_at: IsoDateTime;
  updated_at: IsoDateTime;
  owner_user_id: UUID | null;
  source_type: string;
  status: string;
  simulation_enabled: boolean;
}

export interface VehicleCreate {
  vin: string;
  make: string;
  model: string;
  year: number;
  engine_type?: string | null;
}

export interface VehicleUpdate {
  make?: string;
  model?: string;
  year?: number;
  engine_type?: string | null;
}

/* ---------------------------------------------------------------- */
/* Telemetry                                                         */
/* ---------------------------------------------------------------- */

export interface TelemetryResponse {
  id: UUID;
  vehicle_id: UUID;
  timestamp: IsoDateTime;
  rpm: number | null;
  speed: number | null;
  engine_load: number | null;
  coolant_temperature: number | null;
  oil_temperature: number | null;
  battery_voltage: number | null;
  fuel_level: number | null;
  intake_air_temperature: number | null;
  throttle_position: number | null;
  engine_runtime: number | null;
  odometer: number | null;
  raw_payload: Record<string, unknown> | null;
  source_event_id: string | null;
  created_at: IsoDateTime;
}

/**
 * One SSE frame pushed on `GET /vehicles/{id}/telemetry/stream`.
 *
 * `server_time` is the backend's wall clock when the frame was produced; it is
 * coarse (the stream poll interval) and feeds the "live" indicator rather than
 * the telemetry data itself.
 */
export interface TelemetryStreamPayload {
  timestamp: IsoDateTime;
  server_time: IsoDateTime;
  events: TelemetryResponse[];
}

export interface TelemetryCreate {
  timestamp: IsoDateTime;
  rpm?: number | null;
  speed?: number | null;
  engine_load?: number | null;
  coolant_temperature?: number | null;
  oil_temperature?: number | null;
  battery_voltage?: number | null;
  fuel_level?: number | null;
  intake_air_temperature?: number | null;
  throttle_position?: number | null;
  engine_runtime?: number | null;
  odometer?: number | null;
  source_event_id?: string | null;
}

/**
 * One bucket of `GET /vehicles/{id}/telemetry/series` — the chart's data.
 *
 * `timestamp` is the bucket start (UTC) inside the requested window and
 * `sample_count` is how many persisted rows fell in the bucket; `0` means an
 * empty bucket whose metrics are honestly `null` (a gap is shown as a gap,
 * never as an invented reading). Values are real readings picked
 * server-side — spikes keep their extreme, everything else the newest value.
 */
export interface TelemetrySeriesPoint {
  timestamp: IsoDateTime;
  sample_count: number;
  rpm: number | null;
  speed: number | null;
  engine_load: number | null;
  coolant_temperature: number | null;
  oil_temperature: number | null;
  battery_voltage: number | null;
  fuel_level: number | null;
  intake_air_temperature: number | null;
  throttle_position: number | null;
  engine_runtime: number | null;
  odometer: number | null;
}

/**
 * Bounded chart series covering one explicit window in chronological order.
 *
 * Independently paginated from the table: `points` always tile the whole
 * `[start_time, end_time]` window with at most `max_points` entries, so the
 * chart shows the full selected range regardless of which table page is open.
 */
export interface TelemetrySeriesResponse {
  vehicle_id: UUID;
  start_time: IsoDateTime;
  end_time: IsoDateTime;
  bucket_seconds: number;
  max_points: number;
  point_count: number;
  points: TelemetrySeriesPoint[];
}

/* ---------------------------------------------------------------- */
/* Vehicle health context (Phase 3 deterministic engine)             */
/* ---------------------------------------------------------------- */

export type HealthStatus =
  | "healthy"
  | "attention"
  | "critical"
  | "unknown"
  | "no_data"
  | "limited_data";

export type DataSufficiency = "no_data" | "limited_data" | "sufficient_data";
/**
 * Scope of an assessment's evidence: a run-scoped `current_session` or a
 * bounded `historical_window` (which may span runs and legacy rows).
 */
export type AnalysisScope = "current_session" | "historical_window";
export type Severity = "info" | "warning" | "critical";
export type TrendDirection =
  | "increasing"
  | "decreasing"
  | "stable"
  | "insufficient_data";
export type TrendStrength = "none" | "weak" | "moderate" | "strong";
export type BaselineStatus =
  | "within"
  | "elevated"
  | "depressed"
  | "insufficient_history";

export interface AnalysisWindow {
  start: IsoDateTime;
  end: IsoDateTime;
  window_minutes: number;
}

export interface MetricStatistics {
  metric: string;
  unit: string;
  count: number;
  minimum: number | null;
  maximum: number | null;
  mean: number | null;
  median: number | null;
  std_dev: number | null;
  first: number | null;
  last: number | null;
  range: number | null;
  percentile_25: number | null;
  percentile_75: number | null;
  coefficient_of_variation: number | null;
}

export interface DataQuality {
  sample_count: number;
  expected_sample_count: number;
  coverage_ratio: number | null;
  first_timestamp: IsoDateTime | null;
  last_timestamp: IsoDateTime | null;
  duration_seconds: number | null;
  missing_sample_estimate: number;
  max_gap_seconds: number | null;
  timestamp_order_valid: boolean;
}

export interface TrendInsight {
  metric: string;
  unit: string;
  direction: TrendDirection;
  slope: number | null;
  normalized_slope: number | null;
  strength: TrendStrength | null;
  sample_count: number;
}

export interface BaselineInsight {
  metric: string;
  unit: string;
  center: number | null;
  spread: number | null;
  sample_count: number;
  current_value: number | null;
  normalized_deviation: number | null;
  status: BaselineStatus;
  note: string | null;
}

/**
 * What kind of quantity a finding/evidence value represents. Mirrors
 * `app.intelligence.models.ValueQuantity`; `null` on legacy data means
 * "treat as instantaneous".
 */
export type ValueQuantity =
  | "instantaneous"
  | "change"
  | "ratio"
  | "duration"
  | "count"
  | "score";

export interface Finding {
  rule_id: string;
  severity: Severity;
  category: string;
  metric: string | null;
  observed_value: number | null;
  threshold: number | null;
  unit: string | null;
  quantity?: ValueQuantity | null;
  message: string;
  confidence: number | null;
  evidence: Record<string, unknown>;
  window_start: IsoDateTime | null;
  window_end: IsoDateTime | null;
}

export interface PenaltyComponent {
  category: string;
  severity: Severity;
  finding_count: number;
  penalty: number;
  capped: boolean;
}

export interface ScoreDetails {
  score: number | null;
  status: HealthStatus;
  starting_score: number;
  total_penalty: number;
  components: PenaltyComponent[];
  notes: string[];
}

export interface HealthContextResponse {
  vehicle_id: UUID;
  context_schema_version: string;
  rule_engine_version: string;
  generated_at: IsoDateTime;
  analysis_duration_ms: number | null;
  analysis_window: AnalysisWindow;
  data_quality: DataQuality;
  statistics: Record<string, MetricStatistics>;
  trends: TrendInsight[];
  baselines: BaselineInsight[];
  findings: Finding[];
  health_score: number | null;
  health_status: HealthStatus;
  confidence: number | null;
  score_details: ScoreDetails;
  data_sufficiency: DataSufficiency;
  provisional: boolean;
  provisional_rating: HealthStatus | null;
  /** Simulator-run provenance of the assessment evidence (live analyses only). */
  simulation_run_id?: UUID | null;
  /** Live sufficiency outcome (present only for live current-session analysis). */
  live_sufficiency?: LiveSufficiencyState | null;
  /**
   * Scope of the assessment evidence. `current_session` only for a run-scoped
   * live evaluation; window analyses (and legacy snapshots) are
   * `historical_window`. Optional so pre-1.2 snapshots still type-check.
   */
  analysis_scope?: AnalysisScope;
}

/* ---------------------------------------------------------------- */
/* Live current-session health (Phase 2)                             */
/* ---------------------------------------------------------------- */

export type LiveFreshnessState =
  | "no_session"
  | "no_data"
  | "collecting"
  | "stale"
  | "fresh";

export interface LiveSufficiencyState {
  policy_met: boolean;
  sample_count: number;
  required_sample_count: number;
  observation_duration_seconds: number | null;
  required_duration_seconds: number;
  coverage_ratio: number | null;
  required_coverage: number;
  latest_sample_age_seconds: number | null;
  max_sample_age_seconds: number;
  reasons: string[];
}

/**
 * Honest live view: the assessment is only present for a *fresh, sufficient*
 * current run. A stopped vehicle, a collecting session or a stale feed never
 * reuses an old snapshot as if it were current.
 */
export interface LiveHealthStatusResponse {
  vehicle_id: UUID;
  run_id: UUID | null;
  simulator_state: SimulationState;
  live_state: LiveFreshnessState;
  latest_source_timestamp: IsoDateTime | null;
  latest_persisted_at: IsoDateTime | null;
  sample_count: number;
  required_sample_count: number;
  observation_duration_seconds: number | null;
  required_duration_seconds: number;
  coverage_ratio: number | null;
  required_coverage: number;
  latest_sample_age_seconds: number | null;
  max_sample_age_seconds: number;
  sample_timestamp_order_valid: boolean;
  insufficiency_reasons: string[];
  assessment: HealthContextResponse | null;
  last_evaluated_at: IsoDateTime | null;
  message: string | null;
}

/* ---------------------------------------------------------------- */
/* Historical analytics (Phase 3)                                    */
/* ---------------------------------------------------------------- */

export type HistoricalRangePreset = "1h" | "24h" | "7d" | "30d" | "90d" | "custom";

export interface HistoricalMetricSummary {
  metric: string;
  valid_samples: number;
  min_value: number | null;
  max_value: number | null;
  mean_value: number | null;
  median_value: number | null;
  stddev_value: number | null;
  delta_value: number | null;
  first_timestamp: IsoDateTime | null;
  last_timestamp: IsoDateTime | null;
}

export interface HistoricalSampleBucket {
  bucket_start: IsoDateTime;
  bucket_end: IsoDateTime;
  sample_count: number;
}

export interface HistoricalGapSummary {
  max_gap_seconds: number | null;
  gap_count: number;
  expected_interval_seconds: number;
}

export interface HistoricalRunSegment {
  run_id: UUID | null;
  samples: number;
  first_timestamp: IsoDateTime | null;
  last_timestamp: IsoDateTime | null;
  is_legacy: boolean;
}

export interface HistoricalTrendSummaryItem {
  metric: string;
  direction: string;
  strength: string | null;
  slope: number | null;
}

export interface HistoricalAnalyticsResponse {
  vehicle_id: UUID;
  range: HistoricalRangePreset;
  window_start: IsoDateTime;
  window_end: IsoDateTime;
  duration_seconds: number;
  timezone: string;
  total_samples: number;
  earliest_sample_at: IsoDateTime | null;
  latest_sample_at: IsoDateTime | null;
  metrics: HistoricalMetricSummary[];
  trends: HistoricalTrendSummaryItem[];
  buckets: HistoricalSampleBucket[];
  gaps: HistoricalGapSummary;
  run_segments: HistoricalRunSegment[];
  snapshot_count: number;
  snapshots_present: boolean;
}

export interface HealthSnapshotItem {
  id: UUID;
  vehicle_id: UUID;
  generated_at: IsoDateTime;
  window_start: IsoDateTime;
  window_end: IsoDateTime;
  sample_count: number;
  health_score: number | null;
  health_status: HealthStatus;
  confidence: number | null;
  context_schema_version: string;
}

/* ---------------------------------------------------------------- */
/* Persistent alerts (Phase 3 backend, Phase 4 tab)                  */
/* ---------------------------------------------------------------- */

/**
 * Lifecycle status. `resolved` is terminal: a recurrence after resolution
 * creates a *new* alert rather than reopening the old one.
 */
export type AlertStatus = "open" | "acknowledged" | "resolved";

/** One entry in an alert's append-only audit history. */
export interface AlertEventItem {
  id: UUID;
  event_type: string;
  from_status: AlertStatus | string | null;
  to_status: AlertStatus | string | null;
  /** `null` means the transition was automated (not a user action). */
  actor_user_id: UUID | null;
  note: string | null;
  created_at: IsoDateTime;
}

/**
 * A persistent alert as returned by the list endpoint: queryable columns only,
 * no raw evidence (that is only on the detail response).
 */
export interface AlertItem {
  id: UUID;
  vehicle_id: UUID;
  /** Simulator run the finding came from; alerts are current-session only. */
  simulation_run_id: UUID | null;
  rule_id: string;
  category: string | null;
  severity: Severity;
  status: AlertStatus;
  title: string;
  message: string;
  metric: string | null;
  observed_value: number | null;
  threshold: number | null;
  unit: string | null;
  confidence: number | null;
  /** True when the alert originated from a provisional (low-confidence) finding. */
  provisional: boolean;
  occurrence_count: number;
  first_seen_at: IsoDateTime;
  last_seen_at: IsoDateTime;
  snapshot_id: UUID | null;
  acknowledged_at: IsoDateTime | null;
  acknowledged_by: UUID | null;
  acknowledge_note: string | null;
  resolved_at: IsoDateTime | null;
  resolved_by: UUID | null;
  resolution_note: string | null;
  created_at: IsoDateTime;
  updated_at: IsoDateTime;
}

/**
 * The bounded time range an alert's metric may be charted over.
 *
 * `source` states where the range came from so a derived range is never
 * presented as the original recorded analysis window:
 *
 * - `recorded` — stored on the finding itself.
 * - `snapshot` — stored on the health snapshot that produced the finding.
 * - `derived`  — computed from the detection timestamp (the alert stored none).
 */
export interface AlertAnalysisWindow {
  start: IsoDateTime;
  end: IsoDateTime;
  source: "recorded" | "snapshot" | "derived";
  /** True only for a derived range. */
  derived: boolean;
  /** Human-readable statement of what the range is. */
  description: string;
  /** Length of the range in minutes. */
  minutes: number;
}

/** One alert plus its raw evidence and full audit history. */
export interface AlertDetail extends AlertItem {
  /** Raw finding evidence; `null` when the source finding carried none. */
  evidence: Record<string, unknown> | null;
  events: AlertEventItem[];
  /**
   * The bounded range the alert's metric may be charted over, with its
   * provenance. `null` when no valid range could be established, in which case
   * the report shows an honest empty state instead of a chart.
   */
  analysis_window?: AlertAnalysisWindow | null;
}

/** Optional note body for acknowledge/resolve. */
export interface AlertActionRequest {
  note?: string | null;
}

/* ---------------------------------------------------------------- */
/* Incident report context (authorized owner + vehicle identity)     */
/* ---------------------------------------------------------------- */

/**
 * The vehicle's authorized owner identity. Present only when the caller is the
 * owner themself or an administrator; the backend omits it entirely otherwise,
 * so the UI never receives PII it is not allowed to show.
 */
export interface IncidentOwner {
  user_id: UUID;
  full_name: string | null;
  email: string | null;
}

export interface IncidentVehicle {
  id: UUID;
  make: string;
  model: string;
  year: number;
  /** e.g. "Honda Civic". */
  display_name: string;
  engine_type: string | null;
  /** True when combustion-only operating conditions apply to this vehicle. */
  combustion_engine: boolean;
  /** Only present for a viewer authorized to see the vehicle's identity. */
  vin: string | null;
  source_type: string;
  status: string;
}

/**
 * Bounded telemetry availability for the incident window. The report never
 * embeds raw history here — chart data comes from the bounded series endpoint.
 */
export interface IncidentTelemetryMeta {
  window_start: IsoDateTime | null;
  window_end: IsoDateTime | null;
  sample_count: number | null;
  last_telemetry_at: IsoDateTime | null;
}

/** One composited response backing the incident report's owner/vehicle section. */
export interface IncidentContextResponse {
  vehicle: IncidentVehicle;
  owner: IncidentOwner | null;
  telemetry: IncidentTelemetryMeta;
  /** Whether the caller may see the vehicle's identifying data (VIN). */
  viewer_can_see_identity: boolean;
  generated_at: IsoDateTime;
}

/* ---------------------------------------------------------------- */
/* Agent diagnosis (Phase 4)                                         */
/* ---------------------------------------------------------------- */

export type Likelihood = "high" | "medium" | "low";
export type ActionPriority = "immediate" | "high" | "medium" | "low";
export type ActionCategory =
  | "mechanical"
  | "inspection"
  | "logistics"
  | "operator"
  | "other";

export interface EvidenceItem {
  rule_id: string | null;
  metric: string | null;
  observed_value: number | null;
  threshold: number | null;
  unit: string | null;
  quantity?: ValueQuantity | null;
  message: string;
  severity: Severity | null;
  window_start?: IsoDateTime | null;
  window_end?: IsoDateTime | null;
}

export interface Hypothesis {
  cause: string;
  likelihood: Likelihood;
  matching_evidence: string[];
  recommended_actions: string[];
}

export interface RecommendedAction {
  action: string;
  priority: ActionPriority;
  category: ActionCategory;
}

export interface SeverityAnalysis {
  assessed_severity: Severity;
  rule_severity: Severity;
  rationale: string;
}

export interface ConfidenceAnalysis {
  assessed_confidence: number;
  deterministic_confidence: number;
  score_quality: string;
  data_quality: string;
  rationale: string;
  validation_warnings: string[];
}

export interface Citation {
  index: number;
  document_id: UUID;
  document_version_id: UUID;
  document_version: number;
  chunk_id: UUID;
  source_filename: string | null;
  title: string;
  section_title: string;
  page_start: number | null;
  page_end: number | null;
}

export interface ManufacturerEvidence {
  index: number;
  source_filename: string | null;
  title: string;
  section_title: string;
  page_start: number | null;
  page_end: number | null;
  scope: string | null;
  dense_score: number | null;
  lexical_score: number | null;
  hybrid_score: number | null;
  rerank_score: number | null;
  excerpt: string;
}

export interface DiagnosisContent {
  summary: string;
  possible_causes: Hypothesis[];
  recommended_actions: RecommendedAction[];
  evidence: EvidenceItem[];
  severity_analysis: SeverityAnalysis;
  confidence_analysis: ConfidenceAnalysis;
  context_note: string;
  manufacturer_guidance: string;
  cited_sources: number[];
  citations: Citation[];
  manufacturer_evidence: ManufacturerEvidence[];
}

export interface ExecutionMetadata {
  latency_ms: number;
  provider: string;
  model: string;
  fallback_used: boolean;
  fallback_reason: string | null;
  input_tokens: number;
  output_tokens: number;
  attempts: number;
  deduplicated: boolean;
  rule_ids: string[];
  rag_used: boolean;
  rag_evidence_count: number;
  rag_embedding_model: string | null;
  rag_reranker_model: string | null;
  rag_scope: Record<string, unknown>;
  rag_reason: string;
}

export interface DiagnosisResponse {
  id: UUID | null;
  vehicle_id: UUID;
  trigger_type: string;
  user_query: string;
  diagnosis: DiagnosisContent;
  severity: Severity;
  confidence: number;
  context_timestamp: IsoDateTime | null;
  generated_at: IsoDateTime;
  execution: ExecutionMetadata;
  correlation_id?: string | null;
}

export interface AgentDiagnosisItem {
  id: UUID;
  vehicle_id: UUID;
  trigger_type: string;
  severity: Severity;
  confidence: number | null;
  status: string;
  error_code: string | null;
  provider: string | null;
  model: string | null;
  fallback_used: boolean;
  latency_ms: number | null;
  rag_used: boolean;
  rag_evidence_count: number;
  rag_embedding_model: string | null;
  rag_reranker_model: string | null;
  user_id: UUID | null;
  created_at: IsoDateTime;
}

export interface DashboardResponse {
  vehicle_id: UUID;
  generated_at: IsoDateTime;
  health_context: HealthContextResponse | null;
  latest_diagnosis: DiagnosisResponse | null;
  diagnosis_age_seconds: number | null;
}

/* ---------------------------------------------------------------- */
/* RAG (Phase 5 read-only + Phase 6.x admin)                         */
/* ---------------------------------------------------------------- */

export type ScopeTier = "EXACT_VEHICLE" | "MODEL" | "MAKE" | "GENERIC";

export interface VehicleScope {
  make: string | null;
  model: string | null;
  year: number | null;
  engine: string | null;
  region: string | null;
}

export interface RetrievedEvidence {
  chunk_id: UUID;
  document_id: UUID;
  document_version_id: UUID;
  document_version: number;
  title: string;
  manufacturer: string | null;
  make: string | null;
  model: string | null;
  model_year_start: number | null;
  model_year_end: number | null;
  document_type: string;
  source_filename: string | null;
  section_title: string;
  heading_path: string[];
  page_start: number | null;
  page_end: number | null;
  content: string;
  scope: ScopeTier;
  dense_score: number | null;
  lexical_score: number | null;
  hybrid_score: number | null;
  rerank_score: number | null;
  metadata: Record<string, unknown>;
}

export interface RAGSearchResult {
  query: string;
  vehicle_scope: VehicleScope | null;
  results: RetrievedEvidence[];
  available: boolean;
  reason: string;
  metrics: Record<string, unknown>;
  correlation_id?: string | null;
}

export interface RagHealthResponse {
  rag_enabled: boolean;
  pgvector_available: boolean;
  embedding_adapter: Record<string, unknown>;
  reranker_adapter: Record<string, unknown>;
  embedding_model: string | null;
  embedding_dimension: number | null;
  corpus_documents: number;
  corpus_versions: number;
  corpus_completed_chunks: number;
}

export interface RagDocumentSummary {
  id: UUID;
  source_type: string;
  canonical_source: string | null;
  source_uri: string | null;
  manufacturer: string | null;
  make: string | null;
  model: string | null;
  model_year_start: number | null;
  model_year_end: number | null;
  document_type: string;
  title: string;
  language: string | null;
  created_at: IsoDateTime;
  updated_at: IsoDateTime;
  version_count: number;
}

export interface RagVersionSummary {
  id: UUID;
  document_id: UUID;
  version: number;
  content_hash: string;
  source_filename: string;
  parser_name: string;
  parser_version: string | null;
  language: string | null;
  page_count: number | null;
  embedding_model: string;
  embedding_dimension: number;
  chunking_version: string;
  ingestion_status: string;
  error_message: string | null;
  created_at: IsoDateTime;
  chunk_count: number;
}

export interface RagDocumentDetail extends RagDocumentSummary {
  versions: RagVersionSummary[];
  latest_version: RagVersionSummary | null;
}

export interface AdminRagUploadResponse {
  id: UUID | null;
  status: "ingested" | "unchanged";
  filename: string;
  canonical: string;
  make: string | null;
  model: string | null;
  year: number | null;
  version: number | null;
  chunks_created: number;
  content_hash: string;
  parser_name: string | null;
  embedding_model: string | null;
  embedding_dimension: number | null;
  correlation_id?: string | null;
}

export interface AdminRagUploadForm {
  canonical: string;
  make?: string;
  model?: string;
  year?: number;
  manufacturer?: string;
  title?: string;
  source_uri?: string;
  source_type?: string;
  document_type?: string;
  year_end?: number;
  language?: string;
}

/* ---------------------------------------------------------------- */
/* Simulation control                                                */
/* ---------------------------------------------------------------- */

/** Scenario identifiers the simulator's telemetry generator understands. */
export type SimulationScenario =
  | "normal"
  | "high_temperature"
  | "low_battery"
  | "high_engine_load";

export type SimulationState =
  | "stopped"
  | "starting"
  | "running"
  | "stopping"
  | "degraded"
  | "error";

export interface SimulationStartRequest {
  scenario: SimulationScenario;
  /** Publish cadence in seconds (backend clamps to 0 < interval <= 60). */
  interval_seconds?: number;
  /** Optional randomness seed; the backend defaults to 42. */
  seed?: number;
}

/**
 * Simulator state for one vehicle. Process details (PID, environment,
 * command line) are intentionally never exposed across the API. The backend
 * reports `degraded` (with a reason in `error`) whenever the process is alive
 * but telemetry is not reaching the database -- e.g. the backend subscriber is
 * offline or the feed has gone stale.
 */
export interface SimulationStatusResponse {
  vehicle_id: UUID;
  status: SimulationState;
  scenario: SimulationScenario | null;
  interval_seconds: number | null;
  seed: number | null;
  started_at: IsoDateTime | null;
  error: string | null;
  /** Newest telemetry row for the vehicle. */
  last_telemetry_at: IsoDateTime | null;
  /**
   * Persistent id of the active simulator run. Present only while the run is
   * active (starting/running/stopping); stopped/error vehicles report null.
   * Persisted telemetry keeps the run id forever, so history stays linkable.
   */
  run_id: UUID | null;
}

/* ---------------------------------------------------------------- */
/* Workflow observability                                            */
/* ---------------------------------------------------------------- */

export type WorkflowType =
  | "telemetry"
  | "rag_ingestion"
  | "rag_query"
  | "health"
  | "agent"
  | "simulation"
  | "system";

export type WorkflowStage =
  // Telemetry
  | "simulator_started"
  | "telemetry_generated"
  | "mqtt_publish_started"
  | "mqtt_published"
  | "mqtt_received"
  | "telemetry_parsed"
  | "telemetry_validation_success"
  | "telemetry_validation_error"
  | "telemetry_persist_started"
  | "telemetry_persisted"
  | "health_analysis_started"
  | "telemetry_window_loaded"
  | "data_sufficiency_evaluated"
  | "baseline_comparison_completed"
  | "rules_evaluated"
  | "health_score_calculated"
  | "confidence_calculated"
  | "provisional_status_assigned"
  | "health_snapshot_created"
  | "telemetry_error"
  // Simulation
  | "simulation_start_requested"
  | "simulation_started"
  | "simulation_restart_requested"
  | "simulation_restarted"
  | "simulation_stop_requested"
  | "simulation_stopped"
  | "simulation_error"
  | "simulation_process_exit"
  // RAG Ingestion
  | "document_upload_started"
  | "document_received"
  | "document_parse_started"
  | "document_parsed"
  | "text_extracted"
  | "sections_detected"
  | "chunking_started"
  | "chunks_created"
  | "metadata_attached"
  | "embedding_started"
  | "embeddings_generated"
  | "vector_storage_started"
  | "chunks_stored"
  | "index_ready"
  | "ingestion_completed"
  | "ingestion_error"
  // RAG Query
  | "query_received"
  | "query_embedding_started"
  | "query_embedding_completed"
  | "vector_search_started"
  | "vector_search_completed"
  | "candidates_retrieved"
  | "reranking_started"
  | "reranking_completed"
  | "context_assembled"
  | "answer_generation_started"
  | "answer_generated"
  | "sources_attached"
  | "rag_query_completed"
  | "rag_query_error"
  // Agent
  | "agent_request_received"
  | "supervisor_started"
  | "supervisor_completed"
  | "vehicle_context_loaded"
  | "health_context_loaded"
  | "manufacturer_context_requested"
  | "rag_context_received"
  | "reasoning_started"
  | "tool_completed"
  | "response_generated"
  | "agent_completed"
  | "agent_error"
  // System
  | "subscriber_started"
  | "subscriber_stopped"
  | "subscriber_error"
  | "stream_connected"
  | "stream_disconnected";

export type WorkflowStatus =
  | "started"
  | "running"
  | "success"
  | "warning"
  | "degraded"
  | "skipped"
  | "error";

export interface WorkflowEvent {
  event_id: UUID;
  timestamp: IsoDateTime;
  workflow: WorkflowType;
  stage: WorkflowStage;
  status: WorkflowStatus;
  message: string;
  vehicle_id: UUID | null;
  document_id: UUID | null;
  correlation_id: string | null;
  duration_ms: number | null;
  metadata: Record<string, unknown>;
}

export interface WorkflowEventResponse {
  event_id: UUID;
  timestamp: IsoDateTime;
  workflow: WorkflowType;
  stage: WorkflowStage;
  status: WorkflowStatus;
  message: string;
  vehicle_id: UUID | null;
  document_id: UUID | null;
  correlation_id: string | null;
  duration_ms: number | null;
  metadata: Record<string, unknown>;
}

export interface WorkflowRecentResponse {
  items: WorkflowEventResponse[];
  total: number;
  limit: number;
  offset: number;
}

export interface WorkflowStatusResponse {
  telemetry_pipeline_active: boolean;
  rag_pipeline_active: boolean;
  agent_pipeline_active: boolean;
  subscriber_running: boolean;
  active_simulations: number;
  events_in_buffer: number;
  oldest_event_ts: IsoDateTime | null;
  newest_event_ts: IsoDateTime | null;
  // Durable audit store disclosure. The buffer counted above is process-local
  // and lost on restart; these describe the bounded persisted history.
  event_persistence_enabled?: boolean;
  event_retention_hours?: number | null;
  persisted_events?: number | null;
}

export interface WorkflowEventFilters {
  workflow?: WorkflowType | null;
  stage?: WorkflowStage | null;
  status?: WorkflowStatus | null;
  vehicle_id?: UUID | null;
  document_id?: UUID | null;
  correlation_id?: string | null;
  since?: IsoDateTime | null;
  until?: IsoDateTime | null;
  limit: number;
  offset: number;
}

/**
 * Presentation-only stages of the telemetry pipeline (mirrors the backend
 * `TelemetryStage`). These are NOT event types: `/workflow/state` reports how
 * far a vehicle's telemetry actually flowed, derived from real process/database
 * signals. A stage with no signal is omitted; a missing stage is rendered as
 * "waiting" by the UI, never persisted.
 */
export type TelemetryStage =
  | "simulator"
  | "mqtt_publish"
  | "mqtt_broker"
  | "mqtt_subscriber"
  | "parser"
  | "postgres"
  | "health_engine"
  | "health_snapshot";

export interface StageState {
  stage: TelemetryStage;
  status: WorkflowStatus;
  /** Always explicit: derived state is never shown as directly observed. */
  observation: "observed" | "derived";
  at: IsoDateTime | null;
  detail: string | null;
}

export interface VehicleTelemetryState {
  vehicle_id: UUID;
  simulation_status: string;
  stages: StageState[];
  last_telemetry_at: IsoDateTime | null;
  messages_received: number;
  snapshot_at: IsoDateTime | null;
  degraded_reason: string | null;
  updated_at: IsoDateTime;
}

export interface WorkflowStateResponse {
  items: VehicleTelemetryState[];
}

/* ---------------------------------------------------------------- */
/* Service health                                                    */
/* ---------------------------------------------------------------- */

export interface HealthResponse {
  status: string;
  service: string;
}

export interface HealthDbResponse {
  status: string;
  service: string;
  database: string;
}

/* ---------------------------------------------------------------- */
/* Fleet overview                                                    */
/* ---------------------------------------------------------------- */

/**
 * Telemetry freshness for one vehicle, classified by the backend.
 *
 * `recent` and `stale` are relative to the backend's telemetry window;
 * `no_data` means the vehicle never persisted a sample; `unknown` is reserved
 * for a timestamp that could not be interpreted and is never a stand-in for
 * "we did not check".
 */
export type TelemetryFreshness = "recent" | "stale" | "no_data" | "unknown";

/** How current a stored health assessment is relative to the monitor cadence. */
export type AssessmentFreshness = "fresh" | "stale" | "none";

/** The most recent stored assessment. Historical evidence, always timestamped. */
export interface FleetAssessmentSummary {
  health_status: HealthStatus;
  /**
   * The vehicle-condition rating when `health_status` is a data-state label
   * (e.g. `limited_data` with a `critical` provisional rating). Null otherwise.
   */
  provisional_rating: HealthStatus | null;
  health_score: number | null;
  confidence: number | null;
  generated_at: IsoDateTime;
  provisional: boolean;
  data_sufficiency: DataSufficiency | null;
  analysis_scope: AnalysisScope | null;
  sample_count: number | null;
}

/** One fleet row: identity, simulator state, freshness and assessment. */
export interface FleetVehicleSummary {
  vehicle_id: UUID;
  vin: string;
  make: string;
  model: string;
  year: number;
  engine_type: string | null;
  status: string;
  simulation_state: SimulationState;
  simulation_scenario: SimulationScenario | null;
  simulation_started_at: IsoDateTime | null;
  simulation_error: string | null;
  last_telemetry_at: IsoDateTime | null;
  telemetry_freshness: TelemetryFreshness;
  assessment: FleetAssessmentSummary | null;
  assessment_freshness: AssessmentFreshness;
  open_alerts: number;
  critical_open_alerts: number;
  warning_open_alerts: number;
  requires_attention: boolean;
}

/** Fleet KPI counts, each derived from one documented signal. */
export interface FleetTotals {
  vehicles: number;
  vehicles_with_recent_telemetry: number;
  vehicles_requiring_attention: number;
  vehicles_with_open_alerts: number;
  active_simulations: number;
  open_alerts: number;
  critical_open_alerts: number;
}

/** Single-round-trip fleet snapshot backing the dashboard. */
export interface FleetOverviewResponse {
  generated_at: IsoDateTime;
  telemetry_stale_after_seconds: number;
  assessment_stale_after_seconds: number;
  totals: FleetTotals;
  vehicles: FleetVehicleSummary[];
}