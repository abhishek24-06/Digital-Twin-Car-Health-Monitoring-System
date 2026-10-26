# Digital Twin — Complete System Report

**Repository:** `C:\Users\Abhishek\Desktop\Digital Twin`
**Commit inspected:** `329b65524e386312c58ada5fa5ce17b26fc85c2d` (`main`, "Fix Alembic migration-managed index comparison")
**Working tree at inspection:** 62 changed entries — 46 modified, 16 untracked, 0 staged
**Report date:** 2026-10-25
**Purpose:** A source-grounded technical description of the system *as implemented in this working tree*, for engineers, reviewers and future maintainers.

---

## How this report was produced (and how to read it)

**Method.** Every claim below was checked against the repository — Python/TypeScript source, SQL migrations, YAML, TOML/JSON, committed logs and committed evaluation artifacts. Runtime services were left running and untouched. No application file, database row, migration state, commit or user change was modified while producing this report.

**Evidence labels used throughout**

| Label | Meaning |
|---|---|
| **Implemented & verified** | Code exists, is wired into a reachable path, and its behaviour was read directly (and, where noted, exercised). |
| **Partially implemented** | The code exists and runs, but a declared field/feature is never populated, a path is unreachable, or behaviour contradicts its own documentation. |
| **Planned / absent** | Referenced in docs, comments or naming, but no implementation exists. |
| **Unable to verify** | Would require running the full system (live broker, live LLM, live DB writes, browser) or data that is not in the repo. |

**Scope note.** The working tree contains substantial uncommitted work that is treated here as part of the current system:

- the **incident report** feature (`api/routes/incident.py`, `schemas/incident.py`, `services/incident_service.py`) is entirely untracked;
- the **alert analysis-window** feature (`services/alert_window.py`, plus edits to `rules.py`, `alert_service.py`, `schemas/alert.py`, `routes/alerts.py`) is new or modified;
- the **telemetry chart / zoom / measurements** frontend work is new or modified.

A clean checkout of `329b655` would not contain the incident feature at all, because `api/router.py` (modified) is what mounts it.

**What this report is not.** It does not certify correctness, safety, security or fitness for production. It does not treat README or `SYSTEM_DOCUMENTATION.md` as authoritative; where they disagree with code, code wins and the disagreement is recorded in §2.6.

---

## Contents

1. [Executive summary](#1-executive-summary)
2. [Repository inventory](#2-repository-inventory)
3. [Technology stack](#3-technology-stack)
4. [System architecture](#4-system-architecture)
5. [End-to-end workflows](#5-end-to-end-workflows)
6. [Database](#6-database)
7. [API reference](#7-api-reference)
8. [Telemetry data dictionary](#8-telemetry-data-dictionary)
9. [Vehicle-specification awareness](#9-vehicle-specification-awareness)
10. [Detection architecture assessment](#10-detection-architecture-assessment)
11. [Security and reliability](#11-security-and-reliability)
12. [Testing](#12-testing)
13. [Configuration](#13-configuration)
14. [Diagram set: deployment and runtime topology](#14-diagram-set-deployment-and-runtime-topology)
15. [Engineering file map](#15-engineering-file-map)
16. [Limitations register](#16-limitations-register)
17. [Future readiness](#17-future-readiness)
18. [Teaching guide](#18-teaching-guide)
19. [Summary](#19-summary)

---

# 1. Executive summary

## 1.1 What the system is

The Digital Twin is a **vehicle health monitoring platform** built around a deterministic rule engine, not a machine-learning classifier. A per-vehicle simulator publishes telemetry over MQTT; a backend subscriber persists it to PostgreSQL; a background monitor periodically evaluates each vehicle's *current session* with a fixed set of threshold and data-quality rules; the resulting findings are scored into a health status, stored as immutable snapshots, and materialised into a persistent alert lifecycle. A separate LangGraph agent — with optional retrieval over a pgvector-backed manufacturer-manual corpus — explains the deterministic findings in natural language, but cannot override the deterministically derived severity or confidence. A Next.js 16 application presents fleet, vehicle, telemetry, health, alert, incident, analytics, simulation, workflow and RAG screens.

The single most important architectural property: **the domain layer is deterministic and transport-agnostic, and the AI layer is an explainer over it, not the detector.** `HealthAnalysisEngine.analyze()` (`backend/app/intelligence/engine.py:158`) consumes typed telemetry points and never touches the database, MQTT, HTTP or an LLM. The LLM cannot set severity or confidence: those are derived in `backend/app/agent/determinism.py` and mirrored into the response.

## 1.2 Scale (verified counts)

| Measure | Value | How verified |
|---|---|---|
| Backend Python | **21,359** lines across **146** files under `backend/app/**/*.py` | `splitlines()` over the working tree |
| Frontend TypeScript/TSX | **31,310** lines across **170** files under `frontend/src/**/*.{ts,tsx}` | `splitlines()` over the working tree |
| HTTP operations | **51** across **16 mounted routers** | decorator scan across every `APIRouter` |
| ORM tables | **12** | `Base.metadata.tables` |
| Alembic migrations | **11**, head `e5f6a7b8c9d0` | `alembic/versions/*.py` revision chain |
| Backend test files | **84** containing **858** `test_*` functions | file/regex count |
| Frontend unit test files | **39** containing **426** `it(...)`/`test(...)` blocks | file/regex count |
| Playwright specs | **2** | `frontend/e2e/` |
| Next.js pages / route handlers / layouts | 18 / 5 / 3 | `frontend/src/app/` file tree |

## 1.3 What is genuinely implemented

- **Telemetry ingestion, two paths.** MQTT (`aiomqtt`, QoS 1, batched writes, idempotent on `(vehicle_id, source_event_id)`) and authenticated REST (`POST /vehicles/{id}/telemetry`). Both converge on the same service and table.
- **Bounded chart aggregation.** `GET .../telemetry/series` tiles an explicit window into at most `max_points` buckets, emits empty buckets as honest gaps, and selects a real reading per metric rather than an average (`resolve_series_value`, `backend/app/services/telemetry_service.py:41`).
- **Deterministic rule engine** with 9 detector rule IDs, 2 data-quality rules and 3 sufficiency notices (14 rule IDs total), centralised thresholds, per-category scoring cap, and a documented score model.
- **Current-session vs historical separation.** Live analysis is run-scoped (`simulation_run_id`) and gated by a 4-bound sufficiency policy; historical analysis is a 15-minute rolling window across runs. Historical analyses never create alerts (`AnalysisScope`, `backend/app/intelligence/models.py:40`; `alert_service` only ever runs from the live monitor).
- **Immutable health snapshots.** Each analysis inserts a new row; re-analysis never mutates prior evidence (`vehicle_health_snapshots`, `backend/app/models/health_snapshot.py`).
- **Persistent alert lifecycle** with dedup key `vehicle_id:rule_id`, recurrence counting, severity re-evaluation, manual acknowledge/resolve, auto-resolve on a definitive clean pass, and a full audit-event trail.
- **Incident report** composed read-only from vehicle, owner (PII-gated), alert, evidence, audit trail, bounded telemetry series and a printable layout.
- **LangGraph diagnosis** (5 nodes), provider fallback (OpenRouter → Groq), deterministic severity/confidence derivation, evidence grounding with a 10% value tolerance, citation indices, and persistence of every successful run with provider/latency/token/RAG provenance. Failed runs emit a workflow error event and raise; they do **not** persist a diagnosis row.
- **RAG** over `pgvector` with hybrid dense+lexical fusion, optional cross-encoder rerank, vehicle scope (`make`/`model`/`year`) filters in SQL, and a tier boost.
- **Observability**: process-local ring-buffer event bus + SSE stream + durable `workflow_events` history + a derived per-vehicle pipeline state endpoint.
- **Guardrailed tests**: hermetic DB, hosted-DB refusal, monitor and rate limiter disabled by default in tests, deterministic test secret.

## 1.4 What is partial, absent, or contradicted by the code

| Finding | Evidence | Classification |
|---|---|---|
| Rule thresholds are **global constants**, not vehicle-specific | `RuleThresholds` frozen dataclass, `backend/app/intelligence/rules.py:27-45` | Absent |
| No vehicle specification model (no displacement, capacities, torque, fuel type, region) | `vehicles` table has only `make/model/year/engine_type`; grep for spec terms finds only a comment | Absent |
| Rapid-rise rules fire during normal cold-start warm-up | committed evaluation: full-view detection accuracy **0.25**, all 5 normal episodes false-positive on both rapid rules | Implemented, behaviourally weak |
| Incident "Operating conditions at detection" is always empty | `extractConditions` reads 13 top-level keys (`incident-report.tsx:1007`) that never exist in a `Finding` (stats are nested under `evidence`) | Partially implemented |
| Incident "Likely cause" / "Recommended next checks" are **static frontend templates**, not agent output | `possibleCauseFor` / `recommendedChecksFor`, `incident-report.tsx:679-697` | Partially implemented |
| `IncidentTelemetryMeta.window_start/window_end/sample_count` declared but never populated | schema `:70-72`; service passes only `last_telemetry_at` (`incident_service.py:106`) | Partially implemented |
| `IncidentNoteRequest` is dead code (no endpoint uses it) | only definition exists, `schemas/incident.py:97` | Dead code |
| CI backend job very likely fails at "Apply migrations" | `alembic/env.py:25` calls `get_settings()`; `Settings` refuses an empty JWT secret without an explicit opt-in; CI sets neither | Implemented, misconfigured |
| ORM↔migration drift on `rag_chunks.created_at` | ORM declares it (`models/rag.py:193`), no migration adds it | Partially implemented |
| REST telemetry accepts `rpm`/`speed` with **no upper bound**, MQTT rejects above 10,000/400 | `TelemetryCreate` `:22-23` vs `TelemetryData` bounds | Inconsistent |
| No telemetry retention policy | only `workflow_events` has retention (72 h) | Absent |
| RAG `engine`/`region` scope axes never discriminate | `VehicleScope` has the fields; no chunk columns and no SQL predicate | Partially implemented |
| `agent_diagnoses.error_code` is always NULL and `status` is always `completed`; a failed run persists **no row** | `nodes.py:343-344`; on error the service emits a workflow event and re-raises (`service.py:210-224`) | Partially implemented |

## 1.5 Headline assessment

The platform is a **credible deterministic monitoring system with a well-separated AI explanation layer**, substantially more rigorous than its own README suggests in places (e.g. the current-session sufficiency policy and analysis-window provenance are genuinely thoughtful), and less capable than a "digital twin" label might imply (no vehicle model, no physics, no per-vehicle specifications, no learned detector).

Its detection quality is **honest about being synthetic-only**: the committed evaluation explicitly states that RQ2 is ordinal discrimination only, RQ5 (diagnosis correctness) is *not evaluable*, and the full-view false-positive rate from warm-up is expected. That honesty is a strength; the absence of any positive validation for the RPM and fuel rules is a gap.

**Overall confidence in this report:** high for structure, logic, thresholds, schema and API surface (all read directly); medium for anything requiring live execution (LLM output, real broker behaviour, browser rendering); low for claims about the live database's actual contents, which were not inspected by writing to it.

---

# 2. Repository inventory

## 2.1 Top-level layout

| Path | Contents | Notes |
|---|---|---|
| `.github/` | `workflows/ci.yml` | Single CI workflow |
| `backend/` | FastAPI app, Alembic, simulator, tests, evaluation, scripts, infra | The system's core |
| `frontend/` | Next.js 16 App Router application | TypeScript, Tailwind 4 |
| `scripts/` | `dt-start.ps1`, `dt-stop.ps1`, `dt-status.ps1` | Windows developer lifecycle helpers |
| `data/documents/` | `toyota_camry_2024_cooling.md` | Sample RAG corpus document |
| `docs/` | `assets/`, `research/results/` | Committed evaluation artifacts |
| `backups/` | SQL dumps | Present in tree |
| `README.md`, `SYSTEM_DOCUMENTATION.md` | Top-level docs | Partially stale; see §2.6 |
| `opencode.json`, `skills-lock.json`, `setup-opencode-digital-twin.ps1` | Agent-tooling config | Not part of the application runtime |
| `package-lock.json` at root | Stray lockfile | No root `package.json`; frontend has its own |

**Absent despite documentation:** a root `tasks/` directory is referenced by `README.md` but does not exist. `SYSTEM_DOCUMENTATION.md` describes "40 paths / 49 operations"; the code exposes **51**.

## 2.2 Backend tree (verified)

```
backend/
  app/
    main.py                 FastAPI app, lifespan, error handlers
    api/router.py           16 include_router mounts
    api/routes/             15 route modules (51 operations)
    core/                   config, database, db_target, exceptions, logging, rate_limit, security
    dependencies/           auth, database (service factories)
    intelligence/           models, statistics, trends, baselines, rules, scoring, engine, context
    models/                 12 SQLAlchemy ORM models
    mqtt/                   client, parser, topics, schemas, publisher, subscriber, exceptions
    rag/                    config, schemas, scope, chunking, embeddings, retrieval, repository,
                            ingestion, admin_documents, query_builder, parser/, reranker/
    repositories/           8 repositories
    schemas/                15 Pydantic schema modules
    services/               20 services (health, alerts, monitor, simulation, incident, ...)
    agent/                  graph, nodes, state, grounding, citations, determinism, prompts,
                            service, triggers, llm_service, providers/, tools/
  alembic/versions/         11 migrations
  simulator/                telemetry_generator, vehicle state machine, config, main
  tests/                    84 test files
  evaluation/               eda/, metrics/, pipeline/
  scripts/                  12 operational scripts
  infrastructure/mosquitto/ local broker config
  .env                      runtime secrets (gitignored; not reproduced here)
  .env.example              documented variable names
  alembic.ini, docker-compose.yml, Dockerfile, Makefile, pyproject.toml
  openapi.json              committed API snapshot
  pytest_full_run.log, uvicorn_e2e.log, uvicorn_e2e.err.log   committed logs
```

## 2.3 Frontend tree (verified)

```
frontend/src/
  app/
    (app)/dashboard, vehicles, vehicles/[id]/{overview,health,telemetry,diagnosis,alerts,
           analytics,history,simulation}, simulations, workflow, rag, admin/rag, profile
    (auth)/login, register
    api/session/{route,login,register}
    api/vehicles/[vehicleId]/telemetry/stream
    api/workflow/events/stream
    layout.tsx, page.tsx, globals.css
  components/
    admin/, auth/, dashboard/, diagnosis/, health/, layout/, profile/, rag/,
    simulations/, states/, telemetry/, ui/, vehicles/, workflow/
  hooks/     8 hooks (+ tests)
  lib/       12 modules (api-client, api-error, fleet, format, measurements, metrics,
             query-keys, session-server, session-store, telemetry-availability,
             telemetry-stream, utils)
  services/  7 API service modules
  stores/    providers, query-provider, theme-provider, vehicle-selection
  types/api.ts
```

## 2.4 Git state and uncommitted work

- **HEAD:** `329b655` on `main`.
- **62 working-tree entries**, none staged: 46 modified, 16 untracked.
- **Untracked (16, plus this report):** the entire incident feature (route, schema, service, 2 test modules), the alert-window service and its test, telemetry-series API tests, and **8 frontend files** (incident report, telemetry zoom bar, metric summary strip, measurement and availability helpers, plus 3 test modules).
- **Modified, notable:** `rules.py` (window threading), `alert_service.py`, `alert_window` integration, `schemas/alert.py`, `routes/alerts.py`, `routes/telemetry.py`, `telemetry_service.py`, `telemetry_repository.py`, `intelligence/models.py`, `api/router.py`, agent `grounding.py`/`prompts.py`/`schemas.py`, and multiple frontend health/telemetry views.
- The tree is **coherent as a system** (the incident route is mounted by the modified `router.py`), but it is not reproducible from a clean clone of `HEAD`.

## 2.5 Committed artifacts that matter

| Artifact | Why it matters |
|---|---|
| `backend/alembic/versions/*` | The only executable schema history |
| `docs/research/results/synthetic-eda-v1/` | EDA metrics + `EDA.md` + provenance |
| `docs/research/results/synthetic-pipeline-v1/metrics.json` | Alert recall/precision, latency, robustness — the most cited numbers |
| `docs/research/results/synthetic-scenarios-v1/`, `-v2/` | Per-scenario detection confusion matrices (steady vs full view) |
| `backend/evaluation/` | The harness that produced those results |
| `backend/openapi.json` | A snapshot; may lag the code (51 operations verified from code, not this file) |
| Committed `*.log` | Historical run output; **not** evidence of a current pass |

## 2.6 Documentation vs code — discrepancies

| Claim in docs | What the code shows | Verdict |
|---|---|---|
| "40 paths / 49 operations" (`SYSTEM_DOCUMENTATION.md`) | 51 operations / 16 routers | **Stale** |
| Root `tasks/` exists (`README.md`) | No `tasks/` directory | **Stale** |
| `.env.example` comments imply a Supabase-hosted database | `.env.example` still carries the old comment; `core/db_target.py` treats the configured URL as the runtime/dev target | **Stale comment** |
| README says to copy `.env.example` to `.env` and run | `.env.example` has `JWT_SECRET` commented out; `Settings` rejects an empty secret outside permissive envs unless `AUTH_ALLOW_INSECURE_DEV_SECRET=true` | **Setup trap** |
| README mentions a 20-minute access token | Confirmed: `auth_access_token_minutes = 20` | Accurate |
| "Health monitor runs every 10 s" | Confirmed interval 10 s, but per-vehicle minimum 60 s and only vehicles with newer telemetry than their last snapshot are due | Accurate but incomplete |
| Alert auto-resolve described as automatic | Only on a **definitive** (non-provisional) pass that no longer observes the rule | Accurate, nuance omitted |
| "Incident report includes operating conditions" | Frontend reads keys that never exist; section renders empty | **Contradicted** |
| `IncidentTelemetryMeta` docstring says it states the window and sample count | Service populates only `last_telemetry_at` | **Contradicted** |
| `SYSTEM_DOCUMENTATION.md` implies 14 tables | 12 ORM tables (+ `alembic_version`) | **Stale** |
| README references `tasks/` and a phase plan | No task files; phase history exists only in code comments | **Stale** |

---

# 3. Technology stack

## 3.1 Backend

| Component | Declared (`pyproject.toml`) | Installed in local venv | Role |
|---|---|---|---|
| Python | `>=3.12` | **3.14.7** | Runtime (CI/Docker pin 3.12) |
| FastAPI | `>=0.115.0` | 0.141.1 | HTTP API, OpenAPI, dependency injection |
| Uvicorn | `>=0.32.0` | 0.53.0 | ASGI server |
| SQLAlchemy | `>=2.0.36` (`asyncio`) | 2.0.54 | Async ORM + Core |
| asyncpg | `>=0.30.0` | 0.31.0 | PostgreSQL driver |
| Alembic | `>=1.14.0` | 1.20.0 | Schema migrations |
| Pydantic / settings | `>=2.9.0` / `>=2.6.0` | 2.13.5 / 2.15.0 | Validation and config |
| aiomqtt | `>=2.2.0` | 2.5.1 | Async MQTT client |
| LangGraph / LangChain | `>=0.2.0` / `>=0.3.0` | 1.2.12 / 1.6.4 | Agent graph |
| bcrypt / PyJWT | `>=4.0.0` / `>=2.8.0` | 5.0.0 / 2.15.0 | Password hashing, JWT |
| pgvector | `>=0.3.6` | 0.5.0 | `VECTOR(1024)` column type |
| numpy | `>=1.26` | 2.5.3 | Embedding/math support |
| `[rag]` extra | `sentence-transformers`, `torch`, `transformers`, `docling` (lazy) | not verified installed | BGE-M3 embeddings, reranker, PDF parsing |

**Local-vs-CI divergence:** the developer venv runs 3.14.7 while CI and the Dockerfile run 3.12. This is not necessarily a defect, but it means local test results are not bit-identical to CI's interpreter.

## 3.2 Frontend

| Component | Declared | Installed |
|---|---|---|
| Next.js | `^16.3.7` | 16.3.7 |
| React / React DOM | `^19.3.0` | 19.3.0 |
| TypeScript | (dev) | 5.9.3 |
| TanStack Query | `^5.104.0` | 5.104.0 |
| Recharts | `^3.10.1` | 3.10.1 |
| Tailwind CSS | (dev) | 4.3.3 |
| Zustand | `^5.0.8` | 5.x |
| Radix UI | dialog, dropdown, label, slot, tabs, tooltip | — |
| Vitest | (dev) | 4.1.11 |
| Playwright | `^1.64.0` | 1.64.0 |
| Node / npm | — | v24.19.0 / 11.17.0 |

The frontend `AGENTS.md` contains a harness-injected warning that this Next.js version has breaking changes relative to older knowledge; the code uses the App Router, route handlers and server components accordingly.

## 3.3 Infrastructure

| Component | Version / image | Where |
|---|---|---|
| PostgreSQL | 16 + pgvector (`pgvector/pgvector:pg16`) | `docker-compose.yml` |
| MQTT broker | Mosquitto, loopback + anonymous in local config | `backend/infrastructure/mosquitto/` |
| Container runtime | Docker Compose (postgres, backend, mosquitto, mqtt-subscriber, simulator) | `backend/docker-compose.yml` |
| CI | GitHub Actions, Ubuntu, Python 3.12, pgvector service | `.github/workflows/ci.yml` |

**Not containerised:** the frontend (run separately with `npm run dev`) and the health monitor (it runs *inside* the backend process, not as a compose service).

## 3.4 Language/tooling conventions

- Backend: `ruff` (lint + format), `line-length = 100`, pytest with pytest-asyncio, mypy-friendly typing, `from __future__ import annotations`.
- Frontend: ESLint, `tsc --noEmit`, Vitest, Playwright.
- API prefix: `/api/v1` (`api_v1_prefix`).
- Time: UTC everywhere internally; Pydantic schemas reject naive datetimes on ingest and on series/analytics queries.

---

# 4. System architecture

## 4.1 Layering

| Layer | Modules | Responsibility | Must not |
|---|---|---|---|
| Transport — HTTP | `app/api/routes/*` | Parse/validate request, enforce auth dependency, delegate | Contain business rules |
| Transport — MQTT | `app/mqtt/*` | Subscribe, parse envelope, batch, persist via service | Invent provenance, write raw SQL |
| Application services | `app/services/*` | Orchestration, ownership checks, transactions, lifecycle | Touch HTTP or MQTT types |
| Domain — intelligence | `app/intelligence/*` | Statistics, trends, baselines, rules, scoring, context | Touch DB/HTTP/MQTT/LLM |
| Domain — agent | `app/agent/*`, `app/rag/*` | Explain grounded findings, retrieve evidence | Override deterministic severity/confidence |
| Persistence | `app/models/*`, `app/repositories/*` | ORM and queries | Hold business decisions |
| Presentation | `frontend/src` | Render, cache, stream | Compute health verdicts |

This separation is enforced by construction: `HealthAnalysisEngine` imports only `app.intelligence.*`; `app/intelligence/rules.py` imports only models.

## 4.2 Container/context diagram

```mermaid
flowchart LR
  subgraph Edge["Edge / simulation"]
    SIM["Per-vehicle simulator subprocess"]
  end
  subgraph Broker["Message broker"]
    MQ["Mosquitto MQTT"]
  end
  subgraph Backend["FastAPI backend process"]
    SUB["MQTT subscriber"]
    REST["REST and SSE API"]
    MON["Health monitor loop"]
    AGENT["LangGraph agent and RAG"]
    BUS["Workflow event bus"]
  end
  PG[("PostgreSQL 16 with pgvector")]
  FE["Next.js frontend"]
  LLM["OpenRouter or Groq"]

  SIM -->|"publish telemetry QoS 1"| MQ
  MQ -->|"subscribe vehicles/+/telemetry"| SUB
  SUB -->|"batched INSERT"| PG
  REST -->|"read and write"| PG
  MON -->|"read telemetry, insert snapshots and alerts"| PG
  AGENT -->|"read context and corpus, persist diagnosis"| PG
  AGENT -->|"HTTPS chat completion"| LLM
  FE -->|"bearer token, JSON"| REST
  FE -->|"SSE telemetry and workflow"| REST
  REST -->|"spawn and stop simulator"| SIM
  SUB --> BUS
  MON --> BUS
  REST --> BUS
  BUS -->|"SSE"| FE
```

## 4.3 Runtime processes

| Process | Started by | Lifetime | Responsibility |
|---|---|---|---|
| `uvicorn app.main:app` | Developer / Compose | Long-lived | API, lifespan starts monitor task and ensures subscriber |
| `python -m app.mqtt.subscriber` | Backend lifespan (`SubscriberSupervisor.ensure_running`) or `dt-start.ps1` | Long-lived child | Consume MQTT, persist batches |
| `python -m simulator.main` | `SimulationManager` per start API call | Per run | Publish 1 Hz telemetry for one vehicle |
| Health monitor task | Backend lifespan | Long-lived asyncio task | Periodic due-vehicle evaluation |
| Workflow persistence task | Backend lifespan | Long-lived | Flush event bus to `workflow_events` |
| Next.js server | `npm run dev` / `next start` | Long-lived | UI + session proxy + SSE proxy |

## 4.4 Architectural invariants (as implemented)

1. **Deterministic detection.** Findings arise only from `HealthRuleEngine` over computed statistics. No probabilistic model participates in health status.
2. **Immutable evidence.** Health snapshots are append-only; alerts mutate status but preserve `evidence` and an `alert_events` audit trail.
3. **Current session ≠ history.** Live analysis filters by the active `simulation_run_id`; historical analysis explicitly spans runs and is labelled `historical_window`. Only live snapshots feed the alert engine.
4. **No fabricated values.** Empty chart buckets carry `sample_count: 0` and nulls; a failed RAG lookup returns an explicit degraded state, not an empty "success"; an unresolvable alert window renders as an empty state.
5. **Derived state is labelled derived.** `workflow/state` marks every stage `observation="derived"`; alert windows record `source: recorded | snapshot | derived`.
6. **Database is the authorization source of truth.** The JWT carries only `sub` and `type`; role and `is_active` are re-read per request (`dependencies/auth.py:1-7`).
7. **Ownership gates every vehicle-scoped resource.** `ensure_vehicle_access` is called in services, not only routers, so a missed router dependency still fails closed.

## 4.5 Access-control model

| Principal | Vehicles | Alerts/health/telemetry | RAG search | Admin RAG | Deployment status | Fleet |
|---|---|---|---|---|---|---|
| Anonymous | none | 401 | 401 | 401 | 401 | 401 |
| `user` | own (`owner_user_id`) | own only | yes | 403 | 403 | own fleet |
| `admin` | all | all | yes | yes | yes | all |

Admin bypass is implemented in `VehicleService.*_for_user`, `ensure_vehicle_access`, and `IncidentService` (PII additionally requires admin *or* owner-self).

# 5. End-to-end workflows

## 5.1 Startup and service topology

**Backend lifespan** (`backend/app/main.py:58-112`) executes, in order:

1. `configure_logging(debug=settings.is_debug)`.
2. `init_engine(settings)` — creates the async SQLAlchemy engine/session factory. A failed connection is logged as a warning; the API still starts, and `/health/db` reports `503 degraded`.
3. `_start_health_monitor()` — if `health_monitor_enabled` (default **true**), creates a task running `run_health_monitor_loop(interval_seconds=10)`. The monitor receives a `run_resolver` bound to `SimulationManager.active_run_id`, so it only evaluates vehicles with an **active simulator run**.
4. Workflow-event persistence — if enabled (default true), installs a persister with **72 h** retention onto the process-local event bus.
5. `simulation_manager.cleanup_stale()` — kills simulator child processes recorded in PID files by a previous backend instance.
6. `subscriber_supervisor.ensure_running()` — spawns `python -m app.mqtt.subscriber` **if not already running** (PID-file based, idempotent). Failure is logged, not fatal.
7. On shutdown: stop subscriber supervisor, stop all simulations, cancel the monitor task, dispose the engine.

**Local developer start** (`scripts/dt-start.ps1`): starts the MQTT broker (unless `DT_MOSQUITTO_EXE` unset and no binary found), the API on `:8000`, and the subscriber — **not** the frontend and **not** any simulator. Simulators are started per vehicle through the Simulation Control API. State/PIDs/logs live under `$env:TEMP\dtwin`; `dt-status.ps1` and `dt-stop.ps1` operate on the same records.

**Compose topology** (`backend/docker-compose.yml`): `postgres` (pgvector, healthcheck), `backend`, `mosquitto`, `mqtt-subscriber`, `simulator`. Because the backend *also* supervises a subscriber, running both compose's `mqtt-subscriber` service and the backend's supervisor would race for the same broker subscription; the supervisor's PID file prevents a second child only within one filesystem.

**Startup does not create users.** There is no boot-time seed/admin bootstrap in `main.py`; the demo vehicle is created by `backend/scripts/seed_demo_vehicle.py`, and registration is open through `POST /api/v1/auth/register` (self-registered users get role `user`).

## 5.2 Authentication and session lifecycle

### 5.2.1 Backend primitives

| Concern | Implementation | Evidence |
|---|---|---|
| Password hashing | bcrypt; rejects >72 UTF-8 bytes before hashing to avoid a 500 | `core/security.py:22-40`, `schemas/auth.py:26-31` |
| Access token | JWT, type `access`, `sub` = user id, 20-minute default | `core/security.py:19`, `core/config.py:auth_access_token_minutes` |
| Refresh token | Opaque random value; only its **SHA-256 hash** stored | `core/security.py:1-5`, `models/refresh_token.py` |
| Refresh rotation | Every refresh revokes the old row and issues a new pair | `auth_service.py:111-139` |
| Reuse detection | Presenting an already-revoked refresh token revokes **all** of that user's refresh tokens | `auth_service.py:121-125` |
| Logout | Revokes the presented refresh token; idempotent 204 | `auth_service.py:141-146` |
| Password change | Verifies current password, rehashes, revokes all sessions | `auth_service.py:148-162` |
| Authorization source | DB re-read of role + `is_active` on every request | `dependencies/auth.py:1-7` |
| Rate limiting | In-process sliding window per scope; default 10 requests / 60 s for login, register, refresh | `core/rate_limit.py`, `config.py:auth_rate_limit_*` |
| CORS | Explicit origin list; default `http://localhost:3000`; non-permissive envs refuse the default | `core/config.py` |

### 5.2.2 Flows

**Register** — `POST /api/v1/auth/register` accepts email (case-insensitive), password (8–72 bytes), optional full name. Role and `is_active` are never client-controlled (`schemas/auth.py:13-14`). Duplicate email yields `409 Conflict`. On success the service issues an access/refresh pair.

**Login** — `POST /auth/login` verifies bcrypt hash, requires `is_active`, then issues a pair. Failure is a generic authentication error (no user enumeration beyond timing).

**Refresh** — `POST /auth/refresh` with the opaque refresh token:
1. Hash the presented value and look up the row.
2. Reject if expired or revoked; if **revoked**, revoke all tokens for the user (theft signal).
3. Revoke the used row, mint a new access + refresh pair.

**Logout** — `POST /auth/logout` revokes the presented refresh token, always `204`.

**Password change** — `PATCH /auth/password` requires the current password; success revokes every refresh token for the account.

### 5.2.3 Browser session model

The backend sets **no cookies** and speaks bearer tokens only. The Next.js server is the cookie custodian (`frontend/src/lib/session-server.ts`):

| Cookie | Contents | Scope | TTL |
|---|---|---|---|
| `dt_at` | access token | `/` | 12 h (cookie) — the JWT itself expires in 20 min |
| `dt_rt` | refresh token | `/api/session` only | 30 days |

`POST /api/session/login` and `/register` proxy to the backend, then write both cookies. `GET /api/session` is the boot probe: if the access token is expired but the refresh cookie is valid, it rotates and returns a fresh pair; if the backend is unreachable it returns `503 {authenticated:false, detail:"Backend unavailable"}` deliberately, so the client does not mistake an outage for a logout (`app/api/session/route.ts:22-31`).

Browser data calls go through `lib/api-client.ts`, which:
- sends `Authorization: Bearer <access token>`;
- coalesces concurrent 401s into a single refresh (`performRefresh`);
- retries the original request once after a successful refresh;
- clears the session on a definitive refresh failure.

Note a documentation mismatch *inside the frontend*: `api-client.ts` says the access token is "never in localStorage" and kept in memory, while `session-server.ts` also stores it in the httpOnly `dt_at` cookie. Both statements are true of different stores; the cookie is what survives a reload.

## 5.3 Vehicle configuration and ownership

**Create** — `POST /api/v1/vehicles`:

| Field | Validation | Notes |
|---|---|---|
| `vin` | 5–50 chars, trimmed, unique | DB unique index; `409` on duplicate |
| `make`, `model` | 1–100 chars | Free text |
| `year` | 1900–2100 | Integer |
| `engine_type` | ≤100 chars, optional | **Free text**; only spec-like field |
| `source_type` | `simulator` or `real` | Defaults to `simulator` |
| `status` | `active` or `disabled` | Defaults to `active` |
| `simulation_enabled` | boolean | Whether the UI offers simulation controls |

Creation assigns `owner_user_id = current_user.id` for non-admin callers. An admin may operate on any vehicle.

**Update** — `PATCH /vehicles/{id}` accepts partial fields; the same validators apply. Ownership is enforced inside `VehicleService.update_vehicle_for_user`.

**Delete** — `DELETE /vehicles/{id}` removes the vehicle; dependent telemetry/snapshots/alerts are removed by FK cascade (see §6). A running simulator for that vehicle is **not** automatically stopped by the delete endpoint — stop it first via `DELETE /vehicles/{id}/simulation`.

**Read** — `GET /vehicles` is paginated and scoped to the caller; `GET /vehicles/{id}` is ownership-checked.

**What "configuration" does *not* include:** no per-vehicle thresholds, no normal operating ranges, no fuel type enum, no transmission/drivetrain, no capacity data, no region, no maintenance schedule. `engine_type` is used only for (a) a combustion keyword check in the incident report and (b) the RAG query scope field that the SQL filter ignores. See §9.

**Simulation lifecycle** — `POST /vehicles/{id}/simulation` with `scenario ∈ {normal, high_temperature, low_battery, high_engine_load}`, `interval_seconds` (default 1.0), optional `seed` (default 42):
1. Reject if a simulation for that vehicle is already starting/running/stopping (`409`).
2. Mint a **new** `run_id` (`uuid4`) — never reused across restarts.
3. Spawn `python -m simulator.main` as a child with `SIMULATOR_VEHICLE_ID`, `SIMULATOR_RUN_ID`, `SIMULATOR_SCENARIO`, `SIMULATOR_INTERVAL_SECONDS`, `SIMULATOR_SEED` and MQTT settings in the environment.
4. Write a PID file under `simulation_runtime_dir`; supervise the process; mark `running` after a 3 s grace, or `error` on early exit.
5. On stop: graceful terminate, then kill after `simulation_stop_timeout_seconds` (5 s).

`GET /simulations` lists status for all caller-accessible vehicles in one locked pass.

## 5.4 Telemetry ingestion

### 5.4.1 Two write paths

| Path | Entry point | Validation | Idempotency | Notes |
|---|---|---|---|---|
| MQTT | `TelemetryMessageParser` → `TelemetryService.ingest_batch` | Envelope `schema_version=2`, aware timestamp, bounds in `TelemetryData` | `(vehicle_id, source_event_id)` unique | Batched one INSERT |
| REST | `POST /vehicles/{id}/telemetry` | `TelemetryCreate`, `extra="forbid"` | Same unique key; duplicate returns the existing row | Single row |

### 5.4.2 MQTT topics and envelope

- Telemetry: `{prefix}/{vehicle_id}/telemetry` (default prefix `vehicles`).
- Status: `{prefix}/{vehicle_id}/status` — **built and published by the simulator, but never subscribed by the backend** (`topics.py:6-7`; subscriber subscribes only to `telemetry_subscribe_pattern`).
- Envelope (`mqtt/schemas.py:1-19`):

```json
{
  "schema_version": 2,
  "event_id": "ABC123",
  "vehicle_id": "uuid",
  "simulation_run_id": "urn:uuid:...",
  "timestamp": "2026-01-01T00:00:00Z",
  "telemetry": { "rpm": 812.5, "speed": 0.0, "...": "..." }
}
```

- `timestamp` must be timezone-aware; naive values are rejected.
- `simulation_run_id` is optional for legacy producers; when absent the column is `NULL` rather than invented.

### 5.4.3 Sequence

```mermaid
sequenceDiagram
  autonumber
  participant SIM as Simulator
  participant MQ as Mosquitto
  participant SUB as Subscriber
  participant SVC as TelemetryService
  participant DB as PostgreSQL
  participant BUS as Workflow bus

  SIM->>MQ: publish vehicles/ID/telemetry QoS 1
  MQ->>SUB: deliver message
  SUB->>SUB: parse topic and envelope
  alt invalid message
    SUB->>BUS: telemetry.validation_error event
    SUB->>SUB: drop message
  else valid message
    SUB->>SUB: add to bounded batch
    SUB->>SVC: ingest_batch items
    SVC->>DB: SELECT existing vehicle ids
    SVC->>DB: INSERT many ON CONFLICT DO NOTHING
    DB-->>SVC: inserted count
    SVC-->>SUB: submitted, inserted, duplicates, unknown
    SUB->>BUS: mqtt.received and telemetry.persisted events
  end
```

### 5.4.4 Batching, dedup and failure behaviour

- The subscriber collects up to `mqtt_batch_max_messages` (default **250**) or waits `mqtt_batch_flush_seconds` (default **0.25 s**) before writing one batch (`subscriber.py:128-138`).
- Unknown `vehicle_id`: the row is **skipped**, not inserted (FK-safe) and reported in `BatchIngestResult.unknown_vehicle_ids`.
- Duplicate `(vehicle_id, source_event_id)`: `ON CONFLICT DO NOTHING`; `duplicates = len(records) - inserted`.
- Malformed payload: dropped with a warning and a `telemetry.validation_error` workflow event; one bad message cannot abort a batch.
- Client: `clean_session=True`, no retained messages, QoS 1 (`mqtt/client.py:39-41`). Consequence: **no offline replay** — telemetry published while the subscriber is down is lost, not queued.
- Reconnect: `mqtt_reconnect_max_seconds` (30 s) with exponential backoff in `_run_connection`.

### 5.4.5 Read paths

| Endpoint | Behaviour |
|---|---|
| `GET /vehicles/{id}/telemetry` | Paginated raw rows, optional start/end, ownership-checked |
| `GET /vehicles/{id}/telemetry/series` | Bounded bucketed chart points (see §8.4) |
| `GET /vehicles/{id}/telemetry/stream` | SSE, starts from **now** — no backlog replay; polls newest rows and emits `telemetry` frames plus heartbeats |

The SSE endpoint resolves the user via `get_current_user_stream` (token in query string is not used; the frontend proxies the stream server-side so the bearer token never reaches the browser's EventSource).

### 5.4.6 Ingestion asymmetry worth flagging

`TelemetryData` (MQTT) enforces `rpm ≤ 10 000` and `speed ≤ 400`, while `TelemetryCreate` (REST) enforces only `rpm ≥ 0` and `speed ≥ 0` (`schemas/telemetry.py:22-23` vs `mqtt/schemas.py`). A REST client can therefore persist physically implausible values that MQTT would reject. Other bounds (engine load 0–100, temperatures −60–200 °C, battery 0–40 V) are consistent across both.

## 5.5 Persistence and data lifecycle

| Data | Write pattern | Mutability | Retention |
|---|---|---|---|
| `telemetry_records` | Insert per sample / batched insert | **Immutable** (no update path) | **None implemented** — grows without bound |
| `vehicle_health_snapshots` | Insert per analysis | **Immutable append**; re-analysis inserts a new row | None |
| `alerts` | Insert then mutate status/count/severity/last-seen | Mutable lifecycle | None |
| `alert_events` | Append-only audit | Immutable | None |
| `agent_diagnoses` | Insert per run (success or error) | Not updated by the service | None |
| `workflow_events` | Append + periodic retention delete | Immutable history | **72 h** default |
| `refresh_tokens` | Insert, revoke (`revoked_at`) | Soft-revoked | Retained (no cleanup job) |
| RAG documents/versions/chunks | Insert during ingestion; delete cascades | Versioned | Until deleted |

**Transaction boundaries.** Services commit at the operation boundary. The monitor gives each vehicle its own session so one failure cannot poison the rest of the pass (`health_monitor.py:136-138`).

**Provenance.** Telemetry rows may carry `source_event_id` (idempotency) and `simulation_run_id` (current-session identity). Health snapshots embed the whole `HealthContext` in `context_json`, including `analysis_scope`, `simulation_run_id`, `data_sufficiency`, `live_sufficiency`, `findings`, `statistics`, `trends` and `baselines` — so a snapshot remains self-describing even if the engine changes.

**No retention on telemetry** is a real operational limitation: a 1 Hz feed is 86,400 rows/vehicle/day. Nothing in the code prunes it.

## 5.6 Rule engine deep dive

**Location:** `backend/app/intelligence/rules.py` (engine), `backend/app/intelligence/engine.py` (orchestration and sufficiency), `backend/app/intelligence/statistics.py`, `trends.py`, `baselines.py`, `scoring.py`.
**Versions:** `RULE_ENGINE_VERSION = "1.0"`, `CONTEXT_SCHEMA_VERSION = "1.3"`.

### 5.6.1 Inputs

`HealthRuleEngine.evaluate(statistics, data_quality, window, expected_interval_seconds)` receives:

- `statistics: dict[metric → MetricStatistics]` computed over **non-null, finite** values. Each holds `count`, `min`, `max`, `mean`, `median`, `std_dev`, `first`, `last`, `range`, `p25`, `p75`, `coefficient_of_variation` (rounded to 6 dp).
- `data_quality`: `sample_count`, `expected_sample_count`, `coverage_ratio`, `first/last_timestamp`, `duration_seconds`, `missing_sample_estimate`, `max_gap_seconds`, `timestamp_order_valid`.
- `window`: `start`, `end`, `window_minutes`.
- `expected_interval_seconds`: default 1.0; configurable via `health_expected_interval_seconds`.

**Supported metrics (11):** `rpm, speed, engine_load, coolant_temperature, oil_temperature, battery_voltage, fuel_level, intake_air_temperature, throttle_position, engine_runtime, odometer` (`models.py:51-65`).

### 5.6.2 Threshold source

All rule thresholds are fields of one frozen dataclass, `RuleThresholds` (`rules.py:27-45`):

| Field | Default | Unit |
|---|---|---|
| `coolant_max_warning` | 100.0 | °C |
| `coolant_max_critical` | 110.0 | °C |
| `oil_max_warning` | 100.0 | °C |
| `oil_max_critical` | 110.0 | °C |
| `rapid_temp_rise_celsius` | 8.0 | °C over the window |
| `battery_min_warning` | 12.0 | V |
| `battery_min_critical` | 10.5 | V |
| `battery_max_warning` | 15.0 | V |
| `engine_load_mean_warning` | 40.0 | % |
| `engine_load_mean_critical` | 60.0 | % |
| `rpm_mean_warning` | 4500.0 | RPM |
| `fuel_min_warning` | 15.0 | % |
| `fuel_min_critical` | 5.0 | % |
| `gap_multiplier` | 3.0 | × expected interval |
| `coverage_minimum` | 0.5 | ratio |

These are **generic engineering heuristics**. No comment, document or dataset in the repo attributes them to a manufacturer, and there is no per-vehicle override. The module docstring explicitly limits the semantics of findings ("elevated relative to the configured threshold", never a mechanical diagnosis).

### 5.6.3 Detector catalogue

Comparisons are strict (`>` / `<`); a value exactly at a threshold does **not** fire. All 11 `HealthRuleEngine` rules are evaluated for every metric in `statistics.values()`, then data-quality rules once.

| # | Rule ID | Category | Severity | Condition (exact) | Metric used | Quantity |
|---|---|---|---|---|---|---|
| 1 | `COOLANT_TEMP_HIGH` | temperature | critical / warning | `max > 110` → critical; `elif max > 100` → warning | `coolant_temperature` | instantaneous |
| 2 | `OIL_TEMP_HIGH` | temperature | critical / warning | `max > 110` → critical; `elif max > 100` → warning | `oil_temperature` | instantaneous |
| 3 | `BATTERY_VOLTAGE_LOW` | electrical | critical / warning | `min < 10.5` → critical; `elif min < 12.0` → warning | `battery_voltage` | instantaneous |
| 4 | `BATTERY_VOLTAGE_HIGH` | electrical | warning | `max > 15.0` | `battery_voltage` | instantaneous |
| 5 | `ENGINE_LOAD_HIGH` | engine | critical / warning | `mean > 60` → critical; `elif mean > 40` → warning | `engine_load` | instantaneous |
| 6 | `RPM_UNUSUAL` | engine | warning | `mean > 4500` | `rpm` | instantaneous |
| 7 | `FUEL_LEVEL_LOW` | fuel | critical / warning | `min < 5` → critical; `elif min < 15` → warning | `fuel_level` | instantaneous |
| 8 | `RAPID_COOLANT_RISE` | temperature | warning | `count ≥ 3` and `round(last - first, 4) ≥ 8.0` | `coolant_temperature` | **change** |
| 9 | `RAPID_OIL_TEMP_RISE` | temperature | warning | `count ≥ 3` and `round(last - first, 4) ≥ 8.0` | `oil_temperature` | **change** |
| 10 | `TELEMETRY_GAP` | data_quality | info | `max_gap_seconds > 3 × expected_interval` | telemetry | duration |
| 11 | `LOW_DATA_COVERAGE` | data_quality | info | `coverage_ratio < 0.5` | telemetry | ratio |

Engine-level findings (not produced by `HealthRuleEngine`):

| # | Rule ID | Category | Severity | Condition | Effect |
|---|---|---|---|---|---|
| 12 | `INSUFFICIENT_DATA` | data_quality | info | `sample_count == 0` | score `None`, status `no_data`, confidence `None` |
| 13 | `LIMITED_DATA` | data_quality | info | `sample_count < minimum_samples` **or** live gate fails | status `limited_data`, provisional `true`, rating in `score_details.status` |
| 14 | `LIVE_DATA_SUFFICIENCY` | data_quality | info | live gate fails (live only) | evidence lists every failed bound and its actual/required value |

### 5.6.4 Per-rule notes, vehicle awareness and limitations

**1–2 · `COOLANT_TEMP_HIGH` / `OIL_TEMP_HIGH`**
- Input: window **maximum**.
- Uses one global pair of thresholds for every vehicle, fuel type and climate.
- Limitation: a legitimate high-load climb or a hot ambient day can exceed 100 °C without a fault; an EV has no oil temperature and simply never emits this rule. There is no rate-independent "sustained above X for N seconds" condition beyond the window maximum.
- Output: `observed_value = max`, `threshold = 110 or 100`, `unit = "C"`, evidence with full stats, window bounds.

**3–4 · `BATTERY_VOLTAGE_LOW` / `BATTERY_VOLTAGE_HIGH`**
- Uses the window **minimum** for low and **maximum** for high.
- A 12 V lead-acid system's acceptable range depends on whether the engine is running (charging ~13.5–14.5 V) vs cranking (~9–10 V). The rule does not condition on engine state, so a normal crank dip can approach the 10.5 V critical bound.
- High-voltage rule has **no critical tier**, although >15 V on a 12 V system is arguably more urgent than a warning.
- No battery chemistry, capacity, age or state-of-charge field exists (the frontend even lists `battery_state_of_charge` as a condition key, but no such telemetry column exists).

**5 · `ENGINE_LOAD_HIGH`**
- Uses the window **mean**, not a peak or a duration above threshold.
- 60 % mean is a high sustained load; because it is a mean, short full-throttle bursts do not fire it. Conversely a long climb at 65 % fires critical.
- Meaningless for an EV (no engine load signal), which would produce insufficient data.

**6 · `RPM_UNUSUAL`**
- Uses the window **mean > 4500**. A single redline pull does not fire; a sustained high-rev session does.
- No gear, speed or load context, so 4500 RPM at 120 km/h in top gear and 4500 RPM in second gear are treated identically.
- Never positively validated: the committed scenarios contain **no `engine_speed` episodes** (support 0 in the confusion matrix).

**7 · `FUEL_LEVEL_LOW`**
- Uses the window **minimum**, so any dip below 5 % during the window fires critical even if the tank was refuelled later inside the window.
- Fuel level is a percentage without tank capacity, so 5 % of a 40 L tank and 5 % of an 80 L tank are treated identically. No fuel type (petrol/diesel/EV) exists.
- Never positively validated: the committed scenarios contain **no `fuel` episodes** (support 0).

**8–9 · `RAPID_*_RISE`**
- Requires ≥3 valid samples; computes `last - first` over the window, not a regression slope.
- Fires at ≥8 °C total rise **regardless of window length or starting temperature**. This is the dominant false-positive source: a cold start warming from ambient to operating temperature exceeds 8 °C in every normal session. Committed evaluation: **all 5 normal episodes** in the `full` view were flagged by both rapid rules (§10.3).
- `quantity="change"` is correctly modelled so the UI can render "+8 °C" rather than "8 °C"; `observed_value` is the delta and `unit` is still `"C"` (the `quantity` disambiguates).

**10 · `TELEMETRY_GAP`**
- `gap_threshold = expected_interval_seconds × 3.0` (default 3 s).
- Purely informational, category `data_quality`, and explicitly excluded from alerts.
- Limitation: with a 0.25 s subscriber batch flush and 1 Hz publishing, normal jitter is far below 3 s; but any broker outage >3 s produces a finding for the whole window, and the rule cannot distinguish a producer gap from a consumer gap.

**11 · `LOW_DATA_COVERAGE`**
- `coverage < 0.5`, informational, excluded from alerts.
- Coverage is `min(1, sample_count / ceil(window_seconds / interval))`. For a live session the window shrinks to the observation span, which makes early coverage optimistic; the separate live gate uses the same ratio, so both move together.

**12–14 · Sufficiency findings**
- `INSUFFICIENT_DATA` is emitted instead of running rules when there are zero samples.
- `LIMITED_DATA` is emitted **in addition to** rule findings when there are some samples but not enough; this is why a first sample already yields a provisional rating.
- `LIVE_DATA_SUFFICIENCY` carries the complete gate evidence (reasons, counts, duration, coverage, age, maxima).
- All three are info-level (zero penalty) and excluded from alerts (`_EXCLUDED_RULES`).

### 5.6.5 Scoring

`score_findings` (`scoring.py:59-102`):

1. Start conceptually at 100.
2. For each finding: `info = 0`, `warning = 10`, `critical = 30`.
3. Accumulate penalties **per category**; cap each category at **40**.
4. `score = clamp(100 − Σ min(category_penalty, 40), 0, 100)`; if there are no findings, score `100.0`.

Status thresholds (`scoring.py:44-56`):

| Score | Status |
|---|---|
| ≥ 80 | `healthy` |
| 60 ≤ score < 80 | `attention` |
| < 60 | `critical` |
| no samples | `unknown` (score `None`) |

Consequences worth knowing:
- Two critical findings in **different** categories = 60 penalty → score 40 → `critical`.
- Two critical findings in the **same** category = 60 → capped 40 → score 60 → `attention`, not `critical`. A single category cannot take the vehicle below 60.
- Four+ warnings in one category also cap at 40.
- Because data-quality findings are info, telemetry gaps never lower the score; they lower **confidence** instead.

### 5.6.6 Confidence (distinct from health)

`compute_confidence` (`scoring.py:105-124`):

```
confidence = 0.10 + 0.90 × (
    0.30 × coverage
  + 0.25 × duration_ratio
  + 0.25 × sample_sufficiency
  + 0.20 × completeness
)
```

where `duration_ratio = observed_duration / window_duration`, `sample_sufficiency = sample_count / expected_sample_count`, `completeness = metrics_present / 11`. Bounded [0,1], rounded 4 dp. It measures confidence **in the assessment**, not the probability the vehicle is healthy (explicit in the module docstring).

Per-finding confidence is separate and simpler: `_data_confidence = round(min(0.95, 0.5 + 0.5 × coverage), 2)` (`rules.py:395-398`).

### 5.6.7 Data-quality computation

`compute_data_quality` (`engine.py:43-88`):

```
expected_sample_count = ceil(window_seconds / interval)     if window_seconds > 0 else 0
coverage_ratio        = min(1, sample_count / expected)     if expected > 0 else (1 if samples else 0)
duration_seconds      = last_ts - first_ts
max_gap_seconds       = max consecutive timestamp delta
missing_sample_estimate = max(0, expected - sample_count)
timestamp_order_valid = timestamps are non-decreasing
```

All rounding to 3 dp for durations, 4 dp for coverage.

### 5.6.8 Trends and baselines (context only, not rules)

**Trends** (`trends.py`): OLS regression of value against elapsed seconds; `normalized_slope = slope × span / |mean|`; direction uses `STABLE_EPSILON = 0.01`; strength thresholds on `|normalized|`: `< 0.01` none, `< 0.08` weak, `< 0.25` moderate, else strong. Fewer than `TREND_MIN_SAMPLES = 3` valid points → `insufficient_data`.

**Baselines** (`baselines.py`): centre = median of the vehicle's **own** prior history; spread = `1.4826 × MAD`; status `elevated`/`depressed` when `|current − centre| / spread > 2.0`; fewer than `BASELINE_MIN_SAMPLES = 5` history values → `insufficient_history`; zero spread → direction by simple comparison with a note. Baselines are informational context and do **not** create findings or affect the score.

The baseline is the **only** vehicle-personalised signal in the system, and it is statistical (own history), not a specification.

### 5.6.9 One rule traced end to end — `COOLANT_TEMP_HIGH`

1. **Produce.** The simulator advances a driving state machine and computes coolant temperature; the `high_temperature` scenario applies a positive modifier. It publishes an envelope to `vehicles/{id}/telemetry` at ~1 Hz.
2. **Transport.** Mosquitto delivers to the subscriber; `TelemetryMessageParser.parse` validates topic, JSON, schema version, aware timestamp and bounds.
3. **Persist.** `ingest_batch` inserts `TelemetryRecord` rows including `coolant_temperature` and `simulation_run_id`.
4. **Schedule.** The monitor's due query selects the vehicle only if its newest telemetry is newer than its newest snapshot and its last snapshot is older than 60 s; `_evaluate` resolves the active run id and skips if none.
5. **Window.** `analyze_live_vehicle` loads only rows with that exact `run_id` inside the 15-minute outer window, then narrows the window to `[max(outer_start, first_row_ts), now]`.
6. **Statistics.** `analyze_metrics` computes `maximum` over all non-null coolant values.
7. **Rule.** `max > 110` → critical finding; else `max > 100` → warning; else no finding.
8. **Finding construction.** `_finding` sets `rule_id`, `severity`, `category="temperature"`, `metric="coolant_temperature"`, `observed_value=max`, `threshold=110/100`, `unit="C"`, `quantity="instantaneous"`, `message`, `confidence` from coverage, `evidence={sample_count, mean, median, minimum, maximum, first, last}`, and `window_start/window_end`.
9. **Score.** A critical finding adds 30 to the `temperature` category (capped at 40). If oil also fired critical, the same category takes 60 → capped 40 → total penalty 40 → score 60 → `attention`.
10. **Context.** `build_context` sets `health_status` from the score (or `limited_data`/`no_data`), embeds `analysis_scope="current_session"`, and records the full context.
11. **Snapshot.** A new immutable `vehicle_health_snapshots` row is inserted with `window_start/end`, `sample_count`, `health_score`, `health_status`, `confidence`, `context_json`.
12. **Alert.** `AlertService.sync_from_snapshot` serialises findings to dicts, calls `is_alert_worthy` (warning/critical, category ≠ data_quality, rule not excluded) → true. Dedup key `"{vehicle_id}:{rule_id}"` is looked up among **active** alerts; none → create with title "Coolant temperature high", evidence, snapshot id, run id, `provisional` flag; writes a `created` alert event.
13. **API.** `GET /vehicles/{id}/alerts/{alert_id}` returns `AlertDetail`; `resolve_analysis_window` reads `evidence.window_start/window_end` first → `source="recorded"`; the chart queries the bounded series for exactly that range.
14. **Presentation.** The incident report reads stats from the nested `evidence` object (works) but reads operating conditions from top-level keys (always empty — §5.10).
15. **Explanation (optional).** The agent receives the same context, proposes evidence, and `ground_evidence` keeps only items traceable to a real finding/statistic; severity and confidence remain the deterministic values.
16. **Resolution.** On a later definitive pass that no longer contains the rule, `_auto_resolve` sets `resolved`, `resolved_by=None`, note `"Auto-resolved: condition no longer observed in a definitive evaluation."` and appends a `resolved` event.

## 5.7 Health evaluation, sufficiency and snapshots

### 5.7.1 Two analysis modes

| | Historical window (`analyze_vehicle`) | Live current session (`analyze_live_vehicle`) |
|---|---|---|
| Trigger | `POST /vehicles/{id}/health/analyze` | Monitor pass; `GET /vehicles/{id}/health/live` (with `persist=False`) |
| Window | now − 15 min → now | run's own span inside the 15-minute outer window |
| Row filter | all rows in window | `simulation_run_id = active run` only |
| Minimum samples | `health_minimum_samples = 10` | `max(10, live_health_minimum_samples = 30) = 30` |
| Sufficiency policy | none | 30 samples, 30 s duration, 50 % coverage, newest sample ≤15 s |
| `data_sufficiency` | `sufficient_data` or `limited_data` | adds the live gate; may be `limited_data` despite ≥10 samples |
| `analysis_scope` | `historical_window` | `current_session` |
| Snapshot | always persisted | persisted by monitor; not by the read endpoint |
| Alerts | never | yes, if the monitor created the snapshot |
| Baseline history | previous 360 min ending at window start | previous 360 min ending at outer start, **excluding** the current run |

### 5.7.2 Pipeline

```mermaid
flowchart TD
  A["Persisted telemetry rows"] --> B["Service loads bounded window"]
  B --> C["compute_data_quality"]
  C --> D["per-metric statistics"]
  D --> E["trends and baselines"]
  E --> F{"sample_count is 0"}
  F -- yes --> G["INSUFFICIENT_DATA, status no_data, score null"]
  F -- no --> H{"below minimum or live gate fails"}
  H -- yes --> I["run rules, add LIMITED_DATA and LIVE_DATA_SUFFICIENCY, status limited_data, provisional"]
  H -- no --> J["run rules, status from score"]
  I --> K["score_findings and compute_confidence"]
  J --> K
  K --> L["build context with schema and engine versions"]
  L --> M["insert immutable snapshot"]
  M --> N["sync alert lifecycle"]
```

### 5.7.3 Data-state semantics

| `health_status` | Meaning | `health_score` | `confidence` | `provisional` |
|---|---|---|---|---|
| `no_data` | zero samples in window | `null` | `null` | `false` |
| `limited_data` | some samples but below cutover or live gate failed | numeric | numeric | `true` |
| `healthy` | sufficient data, score ≥ 80 | numeric | numeric | `false` |
| `attention` | 60 ≤ score < 80 | numeric | numeric | `false` |
| `critical` | score < 60 | numeric | numeric | `false` |
| `unknown` | no score could be produced | `null` | — | — |

For `limited_data`, `score_details.status` and `provisional_rating` carry the best-available rating (e.g. `critical`), while the **definitive** status stays `limited_data`. Fleet attention logic uses `provisional_rating` for these (`fleet_overview.py:19-20`).

### 5.7.4 Fleet-level freshness and attention

- Telemetry freshness: newest persisted `timestamp` vs `STALE_AFTER_SECONDS = 30` (`telemetry_freshness.py:25-26`). `no_data` means never persisted; `unknown` is reserved for an uninterpretable timestamp.
- Snapshot staleness: `cadence + STALE_AFTER_SECONDS`, where `cadence = health_monitor_min_seconds + health_monitor_interval_seconds` (default 60 + 10 = 70), so **100 s** (`telemetry_freshness.py:29-44`).
- `requires_attention` = an **active** warning/critical alert **or** a *fresh* stored assessment rated attention/critical (using `provisional_rating` when limited). A stale assessment never counts.
- `/fleet/overview` batches queries rather than scanning histories (`fleet_overview.py:1-21`).

### 5.7.5 Monitor scheduling and isolation

`run_health_monitor_loop` sleeps `interval_seconds` (10 s) between passes. A pass:
1. Selects due vehicles: `last_telemetry_at > last_snapshot_at` **and** (`no snapshot` or `last_snapshot_at < now − 60 s`), limited to 25 vehicles.
2. For each: resolve active run → skip if none; open a **fresh session**; analyse; sync alerts (isolated try/except); publish workflow events.
3. Escalate only on a **definitive** `critical` (`should_escalate`). `attention`, `unknown`, `no_data`, `limited_data` are deliberately not escalated.

The 25-vehicle cap means a fleet larger than 25 with all vehicles due will be evaluated across multiple passes, oldest-first by the query's ordering (implementation detail: no explicit starvation guarantee).

### 5.7.6 Escalation to the agent

When `should_escalate` is true, the monitor calls `AgentService.run_critical_event(vehicle_id, rule_ids, user=None)` and records `escalated`. The critical-event path has a cooldown (`agent_critical_event_cooldown_seconds = 300`) and returns an existing diagnosis instead of calling the LLM again when the same vehicle + rule set recurs inside the window. Escalation failure is counted, not fatal.

## 5.8 Alert lifecycle

### 5.8.1 What becomes an alert

`is_alert_worthy(finding)` (`alert_service.py:85-96`) requires **all** of:

1. `severity ∈ {warning, critical}`;
2. `rule_id` is a string and not in `_EXCLUDED_RULES` (`INSUFFICIENT_DATA`, `LIMITED_DATA`, `LIVE_DATA_SUFFICIENCY`, `TELEMETRY_GAP`, `LOW_DATA_COVERAGE`);
3. `category != "data_quality"`.

So only the 9 detector rules can create alerts. Data-quality notices remain visible in findings but never page anyone.

### 5.8.2 Create / recur / auto-resolve

From one live snapshot (`sync_from_snapshot`, `alert_service.py:144-208`):

- Dedup key is `"{vehicle_id}:{rule_id}"`. Only **active** alerts (open or acknowledged) are candidates.
- No active alert → create with `occurrence_count=1`, `first_seen_at = last_seen_at = snapshot.generated_at`, severity/category/message/metric/observed/threshold/unit/confidence copied from the finding, `provisional` copied from the context, `evidence = finding` (the whole dict), `snapshot_id`, `simulation_run_id`; write a `created` event.
- Active alert exists → **recurrence**: overwrite severity/category/message/metric/value/threshold/unit/confidence/provisional/evidence/run/snapshot, increment `occurrence_count`, update `last_seen_at`, and write a `recurred` event whose note includes the severity transition when it changed.
- Auto-resolve: only when the evaluation is **definitive** (`provisional == False`). Any active alert whose dedup key was not seen is resolved with `resolved_by = NULL` and the note `"Auto-resolved: condition no longer observed in a definitive evaluation."` A provisional pass never auto-resolves anything ("insufficient data is not evidence that a condition has cleared").
- **A resolved alert is not reopened.** A later recurrence creates a *new* alert row; history remains intact as separate incidents.

### 5.8.3 State machine

```mermaid
stateDiagram-v2
  [*] --> open: alert-worthy finding on a live snapshot
  open --> open: recurrence increments count and refreshes severity
  acknowledged --> acknowledged: recurrence increments count
  open --> acknowledged: technician acknowledge
  open --> resolved: manual resolve
  acknowledged --> resolved: manual resolve
  open --> resolved: definitive pass no longer sees the rule
  acknowledged --> resolved: definitive pass no longer sees the rule
  resolved --> [*]
  note right of resolved
    A recurrence after resolution creates a new alert row,
    not a transition back to open.
  end note
```

Manual transitions are idempotent: acknowledging an already-acknowledged alert returns it unchanged; resolving an already-resolved alert returns it unchanged (`alert_service.py:386-416`).

### 5.8.4 Analysis-window provenance (uncommitted feature)

`resolve_analysis_window` (`services/alert_window.py:128-166`) tries, in order:

1. **`recorded`** — `evidence.window_start` / `evidence.window_end` on the finding.
2. **`snapshot`** — the producing health snapshot's `window_start`/`window_end`, looked up by `alert.snapshot_id`.
3. **`derived`** — `last_seen_at − derived_minutes`, where `derived_minutes` is the configured analysis window (15), capped at 1440.

Every candidate must be timezone-aware, forward-running, and at most **24 h** (`MAX_ALERT_WINDOW_MINUTES`). If none qualifies, the API returns `null` and the UI must render an honest empty state. The API response includes `source`, `derived`, `minutes` and a human description specifically so a derived range is never presented as recorded (`schemas/alert.py:12-32`).

Consequence: alerts created *before* window threading (legacy rows) usually fall back to `snapshot`, and if their snapshot is gone, to `derived`. The incident chart can therefore show a plausible but explicitly labelled range for old alerts.

### 5.8.5 Alert API surface

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/vehicles/{id}/alerts` | Paginated list; filters `status`, `severity` |
| `GET` | `/vehicles/{id}/alerts/{alert_id}` | Detail + `events` audit trail + resolved window |
| `POST` | `/vehicles/{id}/alerts/{alert_id}/acknowledge` | `{note?}` → acknowledged |
| `POST` | `/vehicles/{id}/alerts/{alert_id}/resolve` | `{note?}` → resolved |

All four are ownership-checked; a cross-vehicle alert id returns **404**, never "exists but forbidden" (`_get_scoped_alert`).

## 5.9 Diagnosis agent and RAG

### 5.9.1 Graph

`build_agent_graph` (`agent/graph.py:98-133`) compiles exactly five nodes. Nothing else participates.

```mermaid
flowchart TD
  S(["START"]) --> SUP["supervisor"]
  SUP -->|"needs_rag"| RAGN["rag"]
  SUP -->|"needs_llm"| REASON["reason"]
  SUP -->|"neither"| VALIDATE["validate"]
  RAGN -->|"evidence present or context present"| REASON
  RAGN -->|"nothing to reason over"| VALIDATE
  REASON --> VALIDATE
  VALIDATE --> PERSIST["persist"]
  PERSIST --> E(["END"])
```

The compiled graph is cached in a bounded LRU (16 entries) keyed by provider/tool configuration; per-request dependencies (tool, RAG tool, LLM service, repository, session) are injected through LangGraph's runtime context, so a cached graph carries no request state (`graph.py:136-169`).

### 5.9.2 Nodes

| Node | File | Does | Fails how |
|---|---|---|---|
| `supervisor` | `nodes.py:42-117` | Loads the latest health snapshot via `VehicleContextTool`; computes deterministic severity/confidence; sets `needs_llm = has_context`; sets `needs_rag` when a RAG tool exists and the query is non-empty | Never raises for missing context; returns `context_note` |
| `rag` | `nodes.py:133-184` | Calls `ManufacturerGuidanceTool.get_guidance`; merges evidence into state; upgrades `needs_llm` if evidence exists | Tool errors are caught by the tool; absent tool gives `manufacturer_guidance=None` |
| `reason` | `nodes.py:192-265` | One structured LLM call with context + guidance; extracts JSON; records provider/model/fallback/latency/tokens | Provider errors normalized to the agent taxonomy; fallback eligibility below |
| `validate` | `nodes.py:284-437` | Re-parses the model output into `DiagnosisContent`; **grounds every evidence item**; drops ungroundable evidence; clamps severity and confidence; validates citations and drops uncited manufacturer claims | `StructuredOutputError` on schema-invalid output |
| `persist` | `nodes.py:318-380` | Inserts `agent_diagnoses` (`status='completed'`, `error_code=None`) and returns the id | DB error propagates through the service |

### 5.9.3 Deterministic guardrails (the LLM cannot overrule the engine)

| Guardrail | Rule | If violated |
|---|---|---|
| Severity | `assessed_severity` must not exceed `rule_severity` or the `state.severity` derived from the context | Clamped **down**, warning appended |
| Confidence | Must be in `[0,1]` and within **±0.2** of the deterministic confidence | Clamped to the band, warning appended |
| Evidence | Each item must match a real finding (by `rule_id`) or a real metric statistic; numeric tolerance ``max(abs(value) * 0.10, 0.001)`` (`grounding.py:16,65`) | Item **removed**, warning appended |
| Manufacturer guidance | Requires at least one citation resolving to actually retrieved evidence | Guidance dropped (`nodes.py:474-476`) |
| Citations | Titles/pages/document ids are rebuilt app-side from the tool result | Invalid refs discarded |

This is why the incident report can say "detected condition, not confirmed failure" without lying: the explanatory layer is structurally prevented from inventing numbers.

### 5.9.4 Provider routing

- Primary: `llm_primary_provider` = **openrouter**; fallback: `llm_fallback_provider` = **groq**; `mock` is available for tests/offline.
- Temperature 0.1, max output tokens 1500, request timeout 60 s, up to 2 retries.
- Fallback is eligible for timeout, rate limit, connection, server, unknown and auth failures (`llm_service.py:53-59`); **bad request** and **invalid structured output** are not retried against the fallback (they would fail identically).
- Context JSON is truncated to 24,000 characters before prompting.

### 5.9.5 RAG

| Concern | Implementation |
|---|---|
| Corpus | Filesystem roots (`data/documents` default) ingested into `rag_documents` / `rag_document_versions` / `rag_chunks` |
| Chunking | 800 chars with 120 overlap |
| Embedding | `BAAI/bge-m3`, **1024** dimensions, normalized; `VECTOR(1024)` column |
| Retrieval | Dense + lexical hybrid, `alpha = 0.6` toward dense; scope tier boost; 25 candidates |
| Rerank | `BAAI/bge-reranker-v2-m3`, top 30 candidates, minimum score **0.2** |
| Final cut | Top **5** evidence items |
| Scope filter | `make`, `model`, `year` range applied in SQL (`rag/repository.py:66-70`); `engine` and `region` are **not** applied (no columns) |
| Degradation | Disabled or missing pgvector gives an explicit `503` with a stable detail string, never a fabricated empty result |
| Limits | 50 MB / 2,000 pages / 20,000 chunks per document; query ≤500 chars; evidence text trimmed to 1,800 chars |

`VehicleScope.matches()` exists and is unit-tested but is **never called** by application code; filtering is purely SQL-side. `engine`/`region` are therefore non-discriminating fields today.

### 5.9.6 Agent API

| Method | Path | LLM? | Rate limited |
|---|---|---|---|
| `POST` | `/vehicles/{id}/agent/query` | Yes | Analysis limiter (10/60 s) |
| `POST` | `/vehicles/{id}/agent/events/critical` | Yes, with 300 s cooldown dedup | No |
| `GET` | `/vehicles/{id}/agent/dashboard` | **No** — deterministic context only | No |
| `GET` | `/vehicles/{id}/agent/diagnoses` | No | No |
| `GET` | `/vehicles/{id}/agent/diagnoses/latest` | No | No |

A query for a vehicle with no snapshot still returns `200` with canned, grounded reasoning rather than calling a model — a deliberate cost/safety choice (`nodes.py:110-117`).

## 5.10 Incident report composition

### 5.10.1 Where it lives

The incident report is **not a route**. `IncidentReport` (`components/vehicles/incident-report.tsx`) is rendered inside the vehicle alerts view (`vehicle-alerts-view.tsx:387`), i.e. it is the printable detail of a selected alert. This matters because the filename and print styling suggest a standalone page.

### 5.10.2 Data sources

| Section | Source |
|---|---|
| Owner and vehicle | `GET /vehicles/{id}/incident-context` (new, untracked): VIN gated by `viewer_can_see_identity`; owner only for owner-self or admin |
| Detection summary | `GET /vehicles/{id}/alerts/{alert_id}` (`AlertDetail`) |
| Evidence statistics | Nested `alert.evidence` (`sample_count`, `minimum`, `maximum`, `mean`, `median`, `last`) |
| Operating conditions | `alert.evidence` **top-level** keys — see defect below |
| Telemetry chart | `GET /vehicles/{id}/telemetry/series` over `alert.analysis_window` (fallback: evidence `window_start/end`) |
| Diagnosis and checks | Frontend template functions, **not** the agent |
| Audit trail | `AlertDetail.events` |

### 5.10.3 Verified defects in the report

1. **Operating conditions are always empty.** `extractConditions` (`incident-report.tsx:1007-1020`) reads 13 top-level keys (`speed`, `rpm`, `engine_load`, `throttle_position`, `coolant_temperature`, `oil_temperature`, `battery_voltage`, `battery_state_of_charge`, `fuel_level`, and others). A serialized `Finding` has no such top-level keys — its numeric evidence is nested under `evidence` and consists of `{sample_count, mean, median, minimum, maximum, first, last}`. The section therefore renders its empty state for every alert. `battery_state_of_charge` does not exist anywhere in the system.
2. **Diagnosis is a template.** `possibleCauseFor` (`:679-684`) returns a sentence built from `alert.category` and `alert.metric`; `recommendedChecksFor` (`:686-697`) returns two generic checks plus a thermal branch. Neither reads an `AgentDiagnosis`, and `raw.rule_ids` / `raw.manufacturer_guidance` (`:592-595`) are never present in alert evidence.
3. **`IncidentTelemetryMeta` is half-populated.** The schema declares `window_start`, `window_end`, `sample_count`, `last_telemetry_at`; the service passes only `last_telemetry_at` (`incident_service.py:106`). The docstring claims the report states the window and count.
4. **`IncidentNoteRequest` is dead.** Declared at `schemas/incident.py:97`, used nowhere, and no note endpoint exists.
5. **Window facts in the print header ignore `analysis_window`.** `:797-798` read `raw.window_start/end`, while the chart (`:353-355`) correctly prefers `alert.analysis_window`. A legacy alert can therefore show an empty header while the chart renders a derived range.

## 5.11 Frontend

### 5.11.1 Routes

| Route | Purpose |
|---|---|
| `/` | Redirect/landing |
| `/login`, `/register` | Auth |
| `/dashboard` | Fleet KPIs, attention list, platform status |
| `/vehicles` | Vehicle list/create |
| `/vehicles/[id]` (Overview) | Vehicle summary |
| `.../health` | Live health, findings, score, confidence, sufficiency |
| `.../telemetry` | Explorer + chart + zoom + metric summary |
| `.../diagnosis` | Agent query + diagnosis history + dashboard context |
| `.../analytics` | Historical window presets/custom, trends, gaps, run segments |
| `.../history` | Health snapshot history |
| `.../alerts` | Alert list + detail + acknowledge/resolve + **incident report** |
| `.../simulation` | Start/stop/restart scenario, status |
| `/simulations` | All simulations |
| `/workflow` | Live workflow monitor + derived pipeline state |
| `/rag` | Corpus search (all users) |
| `/admin/rag` | Upload/list/delete/health (admin) |
| `/profile` | Profile and password change |

Vehicle sub-navigation is fixed at eight tabs (`VEHICLE_TABS`, `components/layout/nav-items.tsx:94-103`).

### 5.11.2 Data layer

- TanStack Query for server state; Zustand for selection/theme; no Redux.
- Query keys are centralised (`lib/query-keys.ts`); mutations invalidate by key prefix.
- API modules under `services/` mirror backend routers; `lib/api-client.ts` owns bearer injection, 401 coalescing and one retry.
- Route handlers: `/api/session` (GET boot probe, POST login), `/api/session/login`, `/api/session/register`, `/api/vehicles/[vehicleId]/telemetry/stream` (SSE proxy), `/api/workflow/events/stream` (SSE proxy).
- SSE hook (`hooks/use-telemetry-stream.ts`): 200-sample ring buffer, reconnect ladder `[1 s, 2.5 s, 5 s, 10 s, 15 s]` with the last value reused, status `connecting | live | reconnecting | error`.
- The telemetry SSE proxy **ignores its `_request`** (`app/api/vehicles/[vehicleId]/telemetry/stream/route.ts:59-60`), so a client-supplied `interval_seconds` is silently dropped and the backend default is always used.

### 5.11.3 Verified frontend defects

| Defect | Location | Effect |
|---|---|---|
| Mojibake in a nav label | `components/layout/nav-items.tsx:87` | Garbled text in navigation |
| Invalid CSS custom property `var(--signal-500)` | `components/auth/auth-layout.tsx:30`, `components/rag/rag-search-view.tsx:143` | Falls back to no value; styling silently wrong |
| `TelemetryResponse` type omits `simulation_run_id` | `types/api.ts:133-150` (backend schema has it) | Type-level drift; run column invisible to TypeScript |
| Access token exists in two stores | `lib/session-server.ts` cookie + `lib/api-client.ts` memory | Not a leak (the cookie is httpOnly), but the "never in localStorage" comment invites confusion |
| Incident conditions/diagnosis defects | see §5.10.3 | Empty/static report sections |

**No frontend test covers the incident report's conditions section** — the untracked tests target the telemetry chart, zoom bar and measurement helpers, not `incident-report.tsx`.

## 5.12 Background processing

| Worker | Cadence | Work | Failure handling |
|---|---|---|---|
| Health monitor | Every 10 s | Due vehicles (newer telemetry than snapshot, snapshot older than 60 s), at most 25 per pass | Per-vehicle session isolation; failures counted and logged; loop continues |
| Subscriber supervisor | Continuous | Ensures one `mqtt.subscriber` child; restarts on exit | Exponential backoff 1 to 16 s; PID file; owner-tagged markers |
| Workflow persister | Per event batch | Insert events, prune older than 72 h | Never raises into callers; prune rate-limited to at least 60 s |
| Simulation manager | Continuous | Supervises simulator children, detects unexpected exit, cleans stale PID files at startup | States `starting/running/stopping/stopped/error`; 3 s startup grace; 5 s stop timeout |
| Workflow state | On request | Derives pipeline stages from real DB/process signals | Never emits `WAITING`; omits stages with no signal |

**Escalation coupling.** The monitor can invoke the agent on a definitive `critical`. Because escalation runs inside the monitor pass, a slow LLM call lengthens that pass; the monitor does not run concurrent passes (`run_health_monitor_loop` awaits the pass before sleeping).

## 5.13 Observability

### 5.13.1 Workflow event bus

- Process-local `deque(maxlen=500)` plus up to 50 subscribers, each with a 100-item queue (`workflow_event_bus.py:51-60,159`).
- Publish is non-blocking; a slow subscriber is dropped (`QueueFull`).
- Seven workflows: `telemetry`, `rag_ingestion`, `rag_query`, `health`, `agent`, `simulation`, `system`.
- Statuses: `started`, `running`, `success`, `warning`, `degraded`, `error`, `cancelled` (no `waiting`, deliberately).
- Stages cover simulator, MQTT publish/receive, parse, persist, window load, sufficiency, baselines, rules, score, confidence, provisional status, snapshot, escalation, agent nodes and RAG.

### 5.13.2 Surfaces

| Endpoint | Returns |
|---|---|
| `GET /workflow/events/recent` | Filterable ring-buffer tail (`workflow`, `status`, `vehicle_id`, `document_id`, `correlation_id`, `limit`) |
| `GET /workflow/events/stream` | SSE of live events plus heartbeat |
| `GET /workflow/status` | Bus utilisation, subscriber health, persisted count, monitor state |
| `GET /workflow/state` | Per-vehicle derived stage list with `observation="derived"` |
| `GET /health` | Liveness only, no DB |
| `GET /health/db` | Admin; DB connectivity and pgvector availability |
| `GET /health/deployment` | Admin; build id, expected vs actual schema revision, feature flags |

### 5.13.3 Gaps

- No Prometheus/metrics endpoint, no OpenTelemetry traces, no structured log shipping.
- The event bus is **in-process**; a restart loses the live tail (durable history survives in `workflow_events`).
- SSE has no backlog replay: the stream starts at subscription time.
- No alerting on the monitor itself: a permanently failing monitor is visible in logs and in `/workflow/state` as degraded, but nothing pages.
- `/health/db` flags missing pgvector, but RAG failures are otherwise visible only via `/rag/health` and agent warnings.

# 6. Database

## 6.1 Table inventory (12 ORM tables)

| Table | Purpose | Key constraints |
|---|---|---|
| `users` | Accounts | `email` unique; `role`, `is_active` |
| `refresh_tokens` | Hashed refresh sessions | `token_hash` unique; FK user `CASCADE` |
| `vehicles` | Vehicle identity and ownership | `vin` unique; FK owner `SET NULL` |
| `telemetry_records` | Immutable raw samples | FK vehicle `CASCADE`; unique index `(vehicle_id, source_event_id)` |
| `vehicle_health_snapshots` | Immutable analyses | FK vehicle `CASCADE`; indexes on `(vehicle_id, generated_at)` and status |
| `alerts` | Current alert state | FK vehicle `CASCADE`; **no unique** on `dedup_key` (app-level) |
| `alert_events` | Append-only audit | FK alert `CASCADE`; FK actor `SET NULL` |
| `agent_diagnoses` | Every successful agent run | FK vehicle `CASCADE`; FK user `SET NULL` |
| `workflow_events` | Durable observability history | `event_id` unique; no FKs (deliberate) |
| `rag_documents` | Canonical corpus document | `canonical_source` unique |
| `rag_document_versions` | Parsed version | `(document_id, version)` unique |
| `rag_chunks` | Embedded chunk | `(document_version_id, chunk_index)` unique; `VECTOR(1024)` |

Alembic also creates `alembic_version`, which is not an ORM model.

## 6.2 Entity relationships

```mermaid
erDiagram
  USERS ||--o{ VEHICLES : "owns"
  USERS ||--o{ REFRESH_TOKENS : "has"
  USERS ||--o{ ALERT_EVENTS : "acts on"
  USERS ||--o{ AGENT_DIAGNOSES : "requests"
  VEHICLES ||--o{ TELEMETRY_RECORDS : "emits"
  VEHICLES ||--o{ VEHICLE_HEALTH_SNAPSHOTS : "is assessed by"
  VEHICLES ||--o{ ALERTS : "raises"
  VEHICLES ||--o{ AGENT_DIAGNOSES : "is explained by"
  ALERTS ||--o{ ALERT_EVENTS : "audits"
  RAG_DOCUMENTS ||--o{ RAG_DOCUMENT_VERSIONS : "has"
  RAG_DOCUMENT_VERSIONS ||--o{ RAG_CHUNKS : "is chunked into"

  USERS {
    uuid id PK
    varchar email
    varchar role
    boolean is_active
  }
  VEHICLES {
    uuid id PK
    varchar vin
    varchar make
    varchar model
    integer year
    varchar engine_type
    varchar source_type
    varchar status
    boolean simulation_enabled
    uuid owner_user_id FK
  }
  TELEMETRY_RECORDS {
    uuid id PK
    uuid vehicle_id FK
    timestamptz timestamp
    float coolant_temperature
    float oil_temperature
    uuid simulation_run_id
    varchar source_event_id
  }
  VEHICLE_HEALTH_SNAPSHOTS {
    uuid id PK
    uuid vehicle_id FK
    timestamptz generated_at
    timestamptz window_start
    timestamptz window_end
    integer sample_count
    float health_score
    varchar health_status
    float confidence
    jsonb context_json
  }
  ALERTS {
    uuid id PK
    uuid vehicle_id FK
    varchar dedup_key
    varchar rule_id
    varchar severity
    varchar status
    integer occurrence_count
    jsonb evidence
    uuid snapshot_id
    timestamptz first_seen_at
    timestamptz last_seen_at
  }
  ALERT_EVENTS {
    uuid id PK
    uuid alert_id FK
    varchar event_type
    varchar from_status
    varchar to_status
    uuid actor_user_id FK
  }
  AGENT_DIAGNOSES {
    uuid id PK
    uuid vehicle_id FK
    varchar trigger_type
    varchar severity
    varchar status
    varchar provider
    boolean fallback_used
    jsonb diagnosis
  }
  REFRESH_TOKENS {
    uuid id PK
    uuid user_id FK
    varchar token_hash
    timestamptz expires_at
    timestamptz revoked_at
  }
  RAG_DOCUMENTS {
    uuid id PK
    varchar canonical_source
    varchar manufacturer
    varchar make
    varchar model
  }
  RAG_DOCUMENT_VERSIONS {
    uuid id PK
    uuid document_id FK
    integer version
    varchar content_hash
    varchar ingestion_status
  }
  RAG_CHUNKS {
    uuid id PK
    uuid document_version_id FK
    integer chunk_index
    text content_plain
    vector embedding_store
  }
```

## 6.3 Column detail for the core tables

**`telemetry_records`** (18 columns): `id`, `vehicle_id`, `timestamp`, 11 metric floats (all nullable), `raw_payload` JSONB, `source_event_id`, `simulation_run_id`, `created_at`. Indexes: `(vehicle_id, simulation_run_id, timestamp)`, `(vehicle_id, timestamp)`, `(timestamp)`, `(vehicle_id)`, and the unique `(vehicle_id, source_event_id)`. The unique index tolerates NULL `source_event_id` because PostgreSQL treats NULLs as distinct — REST rows without an event id are therefore never deduplicated.

**`vehicle_health_snapshots`** (12 columns): `id`, `vehicle_id`, `generated_at`, `window_start`, `window_end`, `sample_count`, `health_score` (nullable for `no_data`), `health_status`, `confidence`, `context_schema_version`, `context_json`, `created_at`. **There is no `simulation_run_id` column** — run identity lives inside `context_json`.

**`alerts`** (29 columns): identity (`id`, `vehicle_id`, `dedup_key`, `rule_id`), classification (`category`, `severity`, `status`, `title`, `message`, `metric`, `observed_value`, `threshold`, `unit`, `confidence`, `provisional`), lifecycle (`occurrence_count`, `first_seen_at`, `last_seen_at`, `acknowledged_at/by/note`, `resolved_at/by/note`), provenance (`evidence`, `snapshot_id`, `simulation_run_id`), timestamps. `snapshot_id` is a bare UUID with **no FK** to `vehicle_health_snapshots`.

**`agent_diagnoses`** (25 columns): context (`vehicle_id`, `user_id`, `agent_run_id`, `trigger_type`, `user_query`, `context_timestamp`), result (`diagnosis` JSONB, `severity`, `confidence`, `status`, `error_code`), execution (`provider`, `model`, `fallback_used`, `latency_ms`, `input_tokens`, `output_tokens`), RAG (`rag_used`, `rag_evidence_count`, `rag_embedding_model`, `rag_reranker_model`, `rag_scope`).

## 6.4 Index inventory

| Table | Indexes |
|---|---|
| `telemetry_records` | 5 (two composite with vehicle, one timestamp-only, one on vehicle, one unique event) |
| `vehicle_health_snapshots` | 2 (vehicle+generated, vehicle+status+generated) |
| `alerts` | 3 (vehicle+status+last_seen, vehicle+severity+last_seen, vehicle+dedup_key) |
| `alert_events` | 1 (alert+created) |
| `agent_diagnoses` | 2 (vehicle+trigger+created, vehicle+created) |
| `workflow_events` | 4 (workflow+timestamp, timestamp, correlation, vehicle+timestamp) |
| `rag_chunks` | 3 (scope, version, `content_tsv`) + HNSW on `embedding_store` |
| `users`, `vehicles`, `refresh_tokens` | 1 each (`email`, `vin`+`owner_user_id`, `token_hash`+`user_id`+`expires_at`) |

## 6.5 Migration chain (11 revisions, verified)

| Order | Revision | Description |
|---|---|---|
| 1 | `e01c2724f67b` | Initial: `vehicles`, `telemetry_records` |
| 2 | `7e38f4f3d70b` | `source_event_id` on telemetry |
| 3 | `a1b2c3d4e5f6` | `vehicle_health_snapshots` |
| 4 | `c7f2e8a1b3d4` | `agent_diagnoses` |
| 5 | `4f9d3c2b1a8e` | RAG tables + pgvector |
| 6 | `b8c3e1d4a9f7` | RAG metadata on diagnoses |
| 7 | `d6a9b1c2e3f4` | Identity, roles, vehicle ownership |
| 8 | `b7d9f1e2a3c4` | HNSW index on chunk embeddings |
| 9 | `c3f7a2d5e9b1` | `simulation_run_id` on telemetry |
| 10 | `d4e5f6a7b8c9` | `workflow_events` |
| 11 | `e5f6a7b8c9d0` | `alerts` + `alert_events` (**head**) |

A stale compiled file for a deleted revision `c3d4e5f6a7b8` exists under `__pycache__`; it is not part of the chain.

## 6.6 ORM vs migration drift (verified)

| Drift | Detail | Impact |
|---|---|---|
| `rag_chunks.created_at` | ORM declares `DateTime(timezone=True)` with `server_default=now()` (`models/rag.py:193`); **no migration creates the column** (`4f9d3c2b1a8e` is the only RAG-chunk migration) | A database built **only** by migrations lacks the column; a database built by `create_all` has it. Tests use `create_all`, so tests never see this. |
| Naive RAG timestamps | Migration uses `sa.DateTime()` (naive) for `rag_documents`/`rag_document_versions`; ORM uses `timezone=True` | Timezone semantics differ between migration-built and ORM-built schemas |
| `alerts.snapshot_id` | No FK in either ORM or migration | A deleted snapshot leaves a dangling id; the window resolver handles the miss gracefully |
| `alerts.dedup_key` | Indexed but not unique | Two backend instances evaluating the same vehicle could both insert an alert |
| RAG FKs | No `ON DELETE CASCADE` on `rag_document_versions.document_id` or `rag_chunks.document_version_id` | Deletion must be ordered manually in the service |

`backend/alembic/env.py:25` imports `get_settings()` at module import time, so running Alembic requires a fully valid `Settings` — including a non-empty JWT secret unless `AUTH_ALLOW_INSECURE_DEV_SECRET=true`. This is the mechanism behind the likely CI failure described in §12.4.

## 6.7 Immutability, retention and deletion

| Behaviour | Implementation |
|---|---|
| Telemetry is append-only | No update endpoint, no update repository method |
| Snapshots are append-only | Each analysis inserts; history is never rewritten |
| Alerts mutate lifecycle only | Evidence and `first_seen_at` are preserved across recurrence |
| Alert audit is append-only | `alert_events` rows are never updated |
| Workflow retention | 72 h, pruned opportunistically (at most once per minute) |
| Telemetry retention | **None** |
| Snapshot retention | **None** |
| Diagnosis retention | **None** |
| Vehicle deletion | Cascades telemetry, snapshots, alerts, alert events, diagnoses; sets `refresh_tokens` untouched; RAG unaffected |

## 6.8 Data-integrity notes

- De-identified ownership: deleting a user sets `vehicles.owner_user_id` to NULL, so the vehicle survives as unowned rather than being deleted. Only an admin can then address it (a non-admin owner check fails).
- `alert_events.actor_user_id` is `SET NULL`, so an audit trail survives user deletion but loses the actor identity.
- `workflow_events` intentionally has no FKs so observability survives vehicle/document deletion.
- `telemetry_records.timestamp` is producer-supplied. A future-dated timestamp is accepted by the schema (only tz-awareness is enforced) and would skew windows, gaps and freshness.

---

# 7. API reference

## 7.1 Conventions

| Item | Value |
|---|---|
| Base path | `/api/v1` (`api_v1_prefix`) |
| Auth | `Authorization: Bearer <JWT>` except `/health`, `/auth/register`, `/auth/login`, `/auth/refresh`, `/auth/logout` |
| Roles | `user`, `admin`; admin bypasses ownership |
| Pagination | `page` (≥1), `page_size` (1–500); response `{items, total, page, page_size, pages}` |
| Errors | `{detail: ...}`; `401` unauthenticated, `403` forbidden, `404` not-found-or-unowned, `409` conflict, `422` validation, `429` rate limited, `503` degraded dependency |
| Datetimes | ISO 8601; naive values rejected where the schema validates them |
| OpenAPI | `/api/v1/openapi.json`, `/docs` (FastAPI defaults) |

## 7.2 Operations (51 verified)

**Health — prefix `/health`**

| Method | Path | Auth |
|---|---|---|
| GET | `/health` | Public |
| GET | `/health/db` | Admin |
| GET | `/health/deployment` | Admin |

**Auth — prefix `/auth`**

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/auth/register` | Public | Rate limited; role forced to `user` |
| POST | `/auth/login` | Public | Rate limited |
| POST | `/auth/refresh` | Public (token body) | Rotation + reuse detection |
| POST | `/auth/logout` | Public (token body) | Always 204 |
| GET | `/auth/me` | User | |
| PATCH | `/auth/password` | User | Revokes all sessions |

**Me — no prefix**

| Method | Path | Auth |
|---|---|---|
| GET | `/users/me` | User |
| PATCH | `/users/me` | User |

**Vehicles — prefix `/vehicles`**

| Method | Path | Auth |
|---|---|---|
| GET | `/vehicles` | User (own) / Admin (all) |
| POST | `/vehicles` | User |
| GET | `/vehicles/{vehicle_id}` | Owner / Admin |
| PATCH | `/vehicles/{vehicle_id}` | Owner / Admin |
| DELETE | `/vehicles/{vehicle_id}` | Owner / Admin |

**Telemetry — prefix `/vehicles/{vehicle_id}/telemetry`**

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `.../telemetry` | Owner / Admin | Single sample; `extra="forbid"` |
| GET | `.../telemetry` | Owner / Admin | Paginated raw rows |
| GET | `.../telemetry/series` | Owner / Admin | Bounded bucketed chart |
| GET | `.../telemetry/stream` | Owner / Admin (stream dependency) | SSE from now |

**Vehicle health — prefix `/vehicles/{vehicle_id}/health`**

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `.../health/analyze` | Owner / Admin | Analysis rate limit; historical window; persists a snapshot; **no alerts** |
| GET | `.../health` | Owner / Admin | Latest stored snapshot |
| GET | `.../health/history` | Owner / Admin | Paginated snapshots |
| GET | `.../health/live` | Owner / Admin | Current-session assessment; does not persist |

**Historical analytics — prefix `/vehicles/{vehicle_id}/historical-analytics`**

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `.../historical-analytics` | Owner / Admin | Presets 1h/24h/7d/30d/90d or custom (custom ≤180 d) |

**Agent — prefix `/vehicles/{vehicle_id}/agent`**

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `.../agent/query` | Owner / Admin | Analysis rate limit; LLM |
| POST | `.../agent/events/critical` | Owner / Admin | 300 s cooldown dedup |
| GET | `.../agent/dashboard` | Owner / Admin | No LLM |
| GET | `.../agent/diagnoses` | Owner / Admin | Paginated |
| GET | `.../agent/diagnoses/latest` | Owner / Admin | |

**Simulation — two mounts**

| Method | Path | Auth |
|---|---|---|
| POST | `/vehicles/{vehicle_id}/simulation` | Owner / Admin |
| GET | `/vehicles/{vehicle_id}/simulation` | Owner / Admin |
| DELETE | `/vehicles/{vehicle_id}/simulation` | Owner / Admin |
| POST | `/vehicles/{vehicle_id}/simulation/restart` | Owner / Admin |
| GET | `/simulations` | User (accessible vehicles) |

**Alerts — prefix `/vehicles/{vehicle_id}/alerts`**

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `.../alerts` | Owner / Admin | `status ∈ {open, acknowledged, resolved}`, `severity ∈ {info, warning, critical}` |
| GET | `.../alerts/{alert_id}` | Owner / Admin | Detail + events + `analysis_window` |
| POST | `.../alerts/{alert_id}/acknowledge` | Owner / Admin | `{note?}`; idempotent |
| POST | `.../alerts/{alert_id}/resolve` | Owner / Admin | `{note?}`; idempotent |

**Incident — prefix `/vehicles`**

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/vehicles/{vehicle_id}/incident-context` | Owner / Admin | Owner PII only for owner-self or admin |

**RAG — prefix `/rag`**

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/rag/health` | **Admin** | Diagnostics; no weights loaded |
| GET | `/rag/search` | User | `q`, `make`, `model`, `year`, `top_k ≤ 20`; no LLM |

**Admin RAG — prefix `/admin`**

| Method | Path | Auth |
|---|---|---|
| POST | `/admin/rag/documents` | Admin |
| GET | `/admin/rag/documents` | Admin |
| GET | `/admin/rag/documents/{document_id}` | Admin |
| DELETE | `/admin/rag/documents/{document_id}` | Admin |

**Fleet — prefix `/fleet`**

| Method | Path | Auth |
|---|---|---|
| GET | `/fleet/overview` | User (scoped) |

**Workflow — prefix `/workflow`** (router-level prefix plus mount at `""`)

| Method | Path | Auth |
|---|---|---|
| GET | `/workflow/events/recent` | User |
| GET | `/workflow/events/stream` | User |
| GET | `/workflow/status` | User |
| GET | `/workflow/state` | User |

## 7.3 Selected request/response shapes

**Create vehicle**

```json
{ "vin": "1HGBH41JXMN109186", "make": "Toyota", "model": "Camry", "year": 2024,
  "engine_type": "2.5L I4", "source_type": "simulator", "simulation_enabled": true }
```

**Telemetry series (response)**

```json
{
  "vehicle_id": "…", "start_time": "2026-01-01T00:00:00Z", "end_time": "2026-01-01T01:00:00Z",
  "bucket_seconds": 12, "max_points": 300, "point_count": 300,
  "points": [
    { "timestamp": "2026-01-01T00:00:00Z", "sample_count": 12,
      "rpm": 812.5, "speed": 0.0, "coolant_temperature": 88.2, "…": "…" },
    { "timestamp": "2026-01-01T00:00:12Z", "sample_count": 0, "rpm": null, "…": "null" }
  ]
}
```

**Alert detail**

```json
{
  "id": "…", "vehicle_id": "…", "rule_id": "COOLANT_TEMP_HIGH",
  "severity": "critical", "status": "open", "occurrence_count": 3,
  "observed_value": 112.4, "threshold": 110.0, "unit": "C",
  "evidence": { "sample_count": 42, "mean": 104.1, "median": 103.8,
                "minimum": 91.0, "maximum": 112.4, "first": 92.1, "last": 111.9,
                "window_start": "…", "window_end": "…" },
  "analysis_window": { "start": "…", "end": "…", "source": "recorded",
                       "derived": false, "minutes": 3.5, "description": "…" },
  "events": [ { "event_type": "created", "to_status": "open", "note": "Detected: Coolant temperature high" } ]
}
```

## 7.4 Error semantics

| Status | When | Example detail |
|---|---|---|
| 401 | Missing/expired/invalid token; wrong `type` claim | `"Could not validate credentials"` |
| 403 | Non-admin on an admin route | `"Administrator access required"` |
| 404 | Unknown **or** unowned vehicle/alert/document | Same 404 for both (no existence leak) |
| 409 | Duplicate VIN/email; simulation already running | `"A simulation is already running for this vehicle"` |
| 422 | Pydantic validation (bounds, naive datetime, unknown field) | FastAPI detail list |
| 429 | Sliding-window limiter | `"Too many requests"` |
| 503 | DB unavailable, RAG disabled, pgvector missing | `"RAG is disabled by configuration"` |

---

# 8. Telemetry data dictionary

## 8.1 Metric fields

Units are the engine's own (`METRIC_UNITS`), not manufacturer specifications.

| Field | Unit | MQTT bounds | REST bounds | Used by rules | Notes |
|---|---|---|---|---|---|
| `rpm` | RPM | 0–10,000 | ≥0 (no upper bound) | `RPM_UNUSUAL` (mean > 4,500) | Asymmetry is a verified defect |
| `speed` | km/h | 0–400 | ≥0 (no upper bound) | none | Display/context only |
| `engine_load` | % | 0–100 | 0–100 | `ENGINE_LOAD_HIGH` (mean > 40/60) | |
| `coolant_temperature` | °C | −60–200 | −60–200 | `COOLANT_TEMP_HIGH`, `RAPID_COOLANT_RISE` | |
| `oil_temperature` | °C | −60–200 | −60–200 | `OIL_TEMP_HIGH`, `RAPID_OIL_TEMP_RISE` | |
| `battery_voltage` | V | 0–40 | 0–40 | `BATTERY_VOLTAGE_LOW/HIGH` | |
| `fuel_level` | % | 0–100 | 0–100 | `FUEL_LEVEL_LOW` | No tank capacity |
| `intake_air_temperature` | °C | −60–120 | −60–120 | none | Context only |
| `throttle_position` | % | 0–100 | 0–100 | none | Context only |
| `engine_runtime` | s | ≥0 | ≥0 | none | Simulator-maintained |
| `odometer` | km | ≥0 | ≥0 | none | Monotonic in simulator |

All metric fields are **nullable**. A missing metric is excluded from that metric's statistics; it lowers `completeness` (of 11) and therefore confidence, but does not itself produce a finding.

## 8.2 Non-metric columns

| Column | Type | Meaning |
|---|---|---|
| `timestamp` | timestamptz | Producer time; must be timezone-aware |
| `source_event_id` | varchar(64) | Producer idempotency key; unique with `vehicle_id` |
| `simulation_run_id` | uuid | Provenance of the producing run; `NULL` for legacy/external producers |
| `raw_payload` | jsonb | Original envelope for audit/debug; never used by rules |
| `created_at` | timestamptz | Backend insert time |

## 8.3 MQTT envelope

| Field | Required | Constraint |
|---|---|---|
| `schema_version` | yes | 1–255; current is **2** |
| `event_id` | yes | 1–64 chars; becomes `source_event_id` |
| `vehicle_id` | yes | UUID; must equal the topic segment |
| `simulation_run_id` | no | UUID or absent |
| `timestamp` | yes | Timezone-aware |
| `telemetry` | yes | Object with the 11 nullable metrics; unknown keys rejected |

Topic shape: `{prefix}/{vehicle_id}/telemetry`; default prefix `vehicles`. A status topic `{prefix}/{vehicle_id}/status` is published by the simulator but never consumed.

## 8.4 Chart series semantics

| Property | Value |
|---|---|
| Window | Required start and end, aware, forward, **≤7 days** |
| Points | `max_points` 1–500, default 300 |
| Bucket size | `bucket_seconds = max(1, ceil(span_seconds / max_points))`; `point_count = max(1, ceil(span_seconds / bucket_seconds))` |
| Empty bucket | `sample_count: 0`, all metrics `null` — a gap is never interpolated |
| Value per bucket | `resolve_series_value`: constant bucket → the reading; a transient spike beyond **both** endpoints by more than **0.75** of the bucket range → the real extreme; otherwise the **newest** reading |
| `sample_count` | Count of persisted rows in the bucket, independent of null metric values |

## 8.5 Historical analytics payload

| Element | Meaning |
|---|---|
| `summary.*` | Per-metric min/max/mean/median/std/p25/p75/count over the window |
| `trends` | OLS trend per metric (direction, normalized slope, strength) |
| `gaps` | Gap count, total gap seconds, largest gap |
| `run_segments` | Contiguous spans grouped by `simulation_run_id` |
| `sample_counts` | Time-bucketed row counts |
| `health_snapshots` | Snapshot history inside the window |
| `freshness` | Newest telemetry age and staleness flag |

# 9. Vehicle-specification awareness

## 9.1 Short answer

The platform is **vehicle-identified, not vehicle-specification-aware**.

It knows *which* vehicle it is looking at (`vin`, `make`, `model`, `year`, free-text `engine_type`, `owner`) and it keeps every measurement, snapshot, alert and diagnosis partitioned by that identity. It does **not** know any physical or manufacturer specification of the vehicle: no fluid capacities, no normal operating ranges, no torque curve, no battery capacity, no thermal mass, no region/climate, no model-year service data.

Every detection threshold in the system is a **single global constant**. A 1.0 L three-cylinder city car and a 6.2 L V8 pickup are judged against the same 100 °C coolant warning line and the same 4,500 RPM mean.

There is exactly one form of per-vehicle personalisation, and it is statistical rather than specification-based: the **historical baseline** (`intelligence/baselines.py`) compares the current value to that vehicle's own previous median, with a robust spread of `1.4826 × MAD`. It is context-only and never creates a finding.

## 9.2 What the schema actually stores

`vehicles` has 12 columns. The only ones that describe the machine are:

| Column | Type | Constraint | Where it is used | Verdict |
|---|---|---|---|---|
| `vin` | varchar(50) | unique, required | Identity and display; masked in incident report for non-owners | Identifier only |
| `make` | varchar(100) | required | RAG SQL scope filter; display | Label |
| `model` | varchar(100) | required | RAG SQL scope filter; display | Label |
| `year` | integer | required | RAG SQL scope `year_start/year_end`; display | Label |
| `engine_type` | varchar(100) | optional | Incident report combustion gating; RAG `VehicleScope.engine` (never applied in SQL); display | Free text, weakly used |

`source_type` (`simulator` / `external`), `status`, `simulation_enabled` are operational flags. `owner_user_id` is access control. Nothing else exists.

## 9.3 Ten explicit questions

**Q1. Does the system store vehicle specifications?**
No. There is no specification table, no specification JSON, no specification column. A repository-wide search for specification vocabulary (`curb_weight`, `displacement`, `battery_capacity`, `tank_capacity`, `torque`, `climate`) finds no model or column. The only engineering-adjacent fields are the free-text `engine_type` column and an unused `region` field on the RAG `VehicleScope` (`rag/schemas.py:39`) that has no backing chunk column.

**Q2. Are detection thresholds derived from the vehicle?**
No. `RuleThresholds` is a frozen dataclass of 15 literal floats (`rules.py:28-45`) instantiated once with defaults. `VehicleHealthService` builds the engine without passing any vehicle data into the threshold layer. Occurrences of make/model/year in the health path are zero.

**Q3. Is any analysis personalised per vehicle?**
Yes, in exactly one dimension: the historical baseline. `compute_baseline` takes up to 360 minutes of that vehicle's own prior samples, computes a median and a scaled MAD, and reports `within` / `elevated` / `depressed` / `insufficient_history`. It feeds the context and the LLM narrative; **it does not alter any rule, severity or score**.

**Q4. Does the system distinguish powertrain types?**
Only by substring match on free text. `_is_combustion` (`incident_service.py:38-50`) checks for `("petrol", "gasoline", "diesel", "hybrid")` and treats empty/unknown as **not** combustion. This gates two combustion-only *report templates*; it does not gate any rule. There is no EV/hybrid rule set, no battery-state-of-charge metric, no high-voltage system concept. An EV with the label `"Electric"` would still be judged on oil temperature and fuel level (which would simply be null, lowering completeness).

**Q5. Does it know fluid capacities or fill volumes?**
No. `fuel_level` is a percentage only; a 5 % reading produces the same alert on a 40 L tank and a 120 L tank.

**Q6. Does it know model-specific normal ranges?**
No. `rpm` > 4,500 mean is "unusual" for every vehicle; `engine_load` > 40 / 60 is "high" for every vehicle; coolant > 100 / 110 °C is "hot" for every vehicle. Nothing is manufacturer-approved, and the code contains no citation to any manufacturer source for these numbers.

**Q7. Does it use manufacturer documentation at runtime?**
For **explanation only**. RAG retrieves corpus text and the agent may cite it; retrieval is filtered by make/model/year. Thresholds never come from the corpus, and a retrieved document cannot change a severity. There is one sample document in the repository (`data/documents/toyota_camry_2024_cooling.md`), so real corpus coverage is effectively empty.

**Q8. Does it know mass, gearing, torque or drivetrain?**
No. `engine_load` is interpreted as a raw percentage, not as a fraction of available torque, so the same 45 % load means different physical work on different vehicles.

**Q9. Does behaviour vary by region, climate or duty cycle?**
No. `VehicleScope` has `region`, the RAG chunk schema has no `region` column, and scope matching for region is therefore non-discriminating. Trip length, ambient temperature and towing duty are not modelled.

**Q10. Could a vehicle profile be expressed today without schema changes?**
Only by abusing `engine_type` as a free-text blob (≤100 chars). That would be unvalidated, unqueryable, invisible to rules, and would corrupt the one field the incident report uses for combustion gating. A real profile requires the changes in §9.6.

## 9.4 Field coverage matrix

Legend: **—** absent, **D** stored/displayed only, **U** used in logic, **R** used in rules.

| Capability | Stored today | Detection use | Explanation use | Needed for spec-aware detection |
|---|---|---|---|---|
| Identity (VIN) | Yes | — | D (masked) | — |
| Make / model / year | Yes | — | D + RAG filter | Profile key |
| Powertrain class (ICE/BEV/HEV/PHEV) | Free text only | U (report template gating) | D | Enum column |
| Engine displacement / cylinders | — | — | — | Idle/load expectations |
| Fuel type | Partly (`engine_type`) | — | D | Fuel-specific rules |
| Battery chemistry / capacity (kWh) | — | — | — | EV rules |
| 12 V battery specification | — | — | — | Voltage bands |
| Coolant type / capacity / thermostat | — | — | — | Thermal expectations |
| Oil grade / capacity | — | — | — | Oil temp expectations |
| Curb weight / GVWR | — | — | — | Load interpretation |
| Transmission / gearing | — | — | — | RPM expectations |
| Normal idle RPM band | — | — | — | Replace global 4,500 |
| Normal coolant band | — | — | — | Replace global 100/110 |
| Normal oil band | — | — | — | Replace global 100/110 |
| Normal charging voltage | — | — | — | Replace global 12.0/15.0 |
| Tank capacity / usable fuel | — | — | — | Percent → litres |
| Ambient design range | — | — | — | Climate adjustment |
| Region / market | (RAG scope only) | — | — | Regulatory/temperature variants |
| Service intervals / known issues | — | — | Partial via RAG | Grounded guidance |
| Sensor set actually present | — | — | — | Avoid penalising absent metrics |

The last row matters: `completeness` counts 11 fixed metrics, so a vehicle that legitimately lacks `oil_temperature` is permanently judged less confident, and a missing metric is indistinguishable from a failed sensor.

## 9.5 Where vehicle awareness exists today (complete list)

| Location | Awareness | Effect |
|---|---|---|
| `services/vehicle_access.py` | Ownership/admin | Authorisation, not engineering |
| `services/incident_service.py:38-50,99-100` | `engine_type` keyword match | Hides combustion-only report sections for non-combustion labels |
| `agent/tools/manufacturer_guidance.py:81` | `engine_type` → `VehicleScope.engine` | Passed to scope; **no SQL filter uses it** |
| `rag/repository.py:66-70` | make/model/year | Real SQL corpus filter |
| `intelligence/baselines.py` | Vehicle's own history | Context-only statistical comparison |
| `services/fleet_overview.py:193` | `engine_type` | Display only |
| Frontend vehicle forms | make/model/year/engine_type | Data entry and display |

That is the entire footprint. No rule, score, window or sufficiency decision reads any vehicle attribute.

## 9.6 Files that would have to change for a vehicle-profile feature

This is a scope estimate for a future implementation, **not** a description of existing behaviour.

**Schema and persistence**

1. `backend/app/models/vehicle.py` — add relationship to a new profile model (do not widen `engine_type`).
2. New `backend/app/models/vehicle_profile.py` — versioned profile row: powertrain class, fluid capacities, normal bands, tank capacity, mass, sensor set, region, source citation, `profile_version`.
3. New Alembic revision — create `vehicle_profiles` (and optionally `vehicle_profile_versions` for audit), backfill nothing.
4. `backend/app/schemas/vehicle.py` — create/update/read models; validation bounds and `profile` sub-object.
5. `backend/app/services/vehicle_service.py` — persist profile on create/update, bump version on change.

**Detection**

6. `backend/app/intelligence/rules.py` — accept resolved thresholds per metric instead of reading `RuleThresholds` defaults; keep the defaults as the fallback "generic profile".
7. `backend/app/intelligence/engine.py` — accept a profile, resolve thresholds once, and record which profile/version produced each finding.
8. `backend/app/intelligence/models.py` — add `threshold_source` (`generic` / `profile` / `baseline`) and `profile_version` to `Finding` so the UI can be honest about provenance.
9. `backend/app/services/vehicle_health_service.py` — load the profile for the vehicle, pass it into `build_context`/engine, include it in context JSON.
10. `backend/app/agent/tools/vehicle_context.py` — expose specification fields to the LLM narrative.
11. `backend/app/intelligence/context.py` — bump `CONTEXT_SCHEMA_VERSION` (currently `"1.3"`) because snapshot payload shape changes.

**Consumers and reporting**

12. `backend/app/services/alert_service.py` — persist threshold provenance on the alert.
13. `backend/app/services/incident_service.py` + `schemas/incident.py` — add a specification section; fix the existing empty `window_start/end/sample_count`.
14. `backend/app/services/fleet_overview.py` — optional profile completeness indicator.
15. `backend/app/rag/scope.py` + `rag/repository.py` — real `engine`/`region` filters (columns on `rag_chunks`).
16. `backend/app/api/routes/vehicles.py` — profile endpoints (or include profile in existing vehicle payloads).

**Frontend**

17. `frontend/src/types/api.ts` — profile types; also fix the existing `TelemetryResponse` omission.
18. `frontend/src/components/vehicles/vehicle-form-dialog.tsx` — profile capture UI.
19. `frontend/src/components/vehicles/vehicle-health-view.tsx`, `incident-report.tsx` — show profile provenance ("threshold from vehicle profile v3", "generic threshold").
20. `frontend/src/components/vehicles/vehicle-analytics-view.tsx` — band overlays per vehicle.

**Evaluation and docs**

21. `backend/tests/` — threshold-resolution tests, generic-fallback tests, schema-migration tests.
22. `docs/research/` — label/reference data must include the profile, otherwise evaluation compares a spec-aware system against spec-blind labels.
23. `README.md`, `SYSTEM_DOCUMENTATION.md`, this report — add an explicit statement that thresholds are global and not vehicle-specific. (Both documents already carry an honest "project-defined, not manufacturer-validated" disclaimer; the missing piece is the lack of vehicle specificity, not a false manufacturer claim.)

**Minimum viable version.** If only one thing were built, it should be a per-vehicle *threshold override table with a mandatory source field and a generic fallback*, surfaced in the UI as "generic" or "vehicle-specific". That delivers most of the accuracy benefit without pretending to a full manufacturer database. It does not fix warm-up false positives (see §10), which need a temporal guard instead.

---

# 10. Detection architecture assessment

## 10.1 What the design gets right

| Property | Evidence | Why it matters |
|---|---|---|
| Deterministic detection | No randomness, no LLM in the rule path | Identical input gives identical findings; auditable |
| Detection/explanation separation | Rules produce findings; LangGraph only explains; severity/confidence clamped to deterministic values | The narrative cannot inflate a fault |
| Honest data states | `insufficient_data` / `limited_data` / `sufficient_data`, `provisional` flag, `null` health score for `no_data` | The system can say "I do not know" |
| Window provenance | `recorded` / `snapshot` / `derived` resolution, never invented silently | Charts and reports do not fabricate ranges |
| Immutable history | Snapshots and telemetry are append-only | Post-hoc analysis is trustworthy |
| Bounded cost | ≤25 vehicles per pass, 500-point series, 7-day series window, 180-day analytics window, 24,000-char prompt cap, 5 evidence items | No unbounded query or prompt |
| Explicit degradation | RAG disabled / pgvector missing → 503 with a stable detail; DB down → `/health` still 200 | Failures are visible, not silent |
| Provenance on alerts | Rule id, metric, observed value, threshold, unit, snapshot id, run id, window | An operator can reproduce the decision |

## 10.2 Measured behaviour (committed evaluation artifacts)

**Provenance caveat.** Both datasets were generated at code revision `66674bdccc1b8c6d56cd813cc2bd1d0a2e895f31`, which is **not** the current HEAD (`329b655`), with `analysis_window_minutes=15`, `mqtt_batch_max_messages=1` and `mqtt_batch_flush_seconds=5` — different from the current 250 / 0.25 defaults. They are historical evidence, not a measurement of the current working tree. They are also **simulated**, not real-world.

**`synthetic-pipeline-v1`** — 12 episodes (3 seeds × 4 scenarios), 180 s each, full MQTT → subscriber → DB → monitor → alert path.

| Metric | Value |
|---|---|
| Positive episodes | 9 |
| Episodes detected | 9 (recall **1.00**) |
| Episode precision | **0.75** (3 normal episodes each produced 2 alerts) |
| Alerts total | 36 |
| Matching alerts | 12 |
| False-positive alerts | 24 |
| **Alert precision** | **0.333** |
| Expected-rule recall | 1.00 (12/12) |
| False alarms per vehicle-hour | 40.0 |
| Duplicate alert rows | 0 |
| Alerts provisional at creation | **30 / 36** |
| Median time to first detection | 22 s (min 1 s, max 46 s) |
| Alerts resolved in this harness | **0 / 36** |
| Median publish→alert latency | 21.8 ms (max 54.3 ms) |
| Ingest p95 / monitor-pass p95 | 6.76 ms / 22.93 ms |

**Recovery sub-harness (same artifact).** Three episodes ran a second 3-minute session on the same vehicle after the fault cleared. All **4** matching alerts auto-resolved at exactly **30 s** (the first definitive post-recovery pass), which confirms the resolution path works. All **6** rapid-rise alerts stayed `open` for the entire recovery session, because each new session starts cold and re-triggers the warm-up rise. Alert precision in this sub-harness was 0.40, with the same 40 false alarms per vehicle-hour.

**`synthetic-scenarios-v2`** — 20 episodes, two views of the same analyses.

| View | Accuracy | Macro F1 | Notes |
|---|---|---|---|
| `steady` (post-warm-up window) | **1.00** | **1.00** | Perfect separation; 0 false-positive episodes |
| `full` (includes cold start) | **0.25** | **0.10** | All 5 normal episodes flagged; thermal predicted for 20/20 |

Confusion in the full view: `thermal` has 15 false positives and 5 true positives (precision 0.40); every other family has zero predictions. Health scores in the full view: normal **80** (healthy, but only because 80 is the inclusive lower bound), electrical 70 (attention), engine load 70 (attention), thermal 60 (attention). AUC is 1.0 for anomaly-vs-normal and thermal-vs-nonthermal, but the manifest warns that the status buckets share thresholds with the rules and are therefore partly circular.

**Diagnosis quality (RQ5):** declared **NOT EVALUABLE** in the committed manifest — no expert-labelled reference diagnoses exist. Only the grounding contract can be measured.

## 10.3 The headline finding: false positives are concentrated in one mechanism

Every one of the 24 false-positive alerts in `synthetic-pipeline-v1`, and every one of the 15 thermal misclassifications in `synthetic-scenarios-v2`'s full view, comes from the same two rules:

- `RAPID_COOLANT_RISE`
- `RAPID_OIL_TEMP_RISE`

Each fires on all 12 pipeline episodes and on all 20 scenario episodes. The mechanism is structural, not a tuning miss:

1. The live session starts with a cold engine.
2. Within the **first ~10 samples** the coolant and oil climb from ambient toward operating temperature.
3. `detect_rapid_rise` takes `max(samples) − min(samples)` (plus optional OLS slope) over the **whole current session**, compares it to a flat 8 °C, and emits `warning`/`critical`.
4. A cold start legitimately produces 30–80 °C of rise. The rule cannot distinguish "warming up normally" from "overheating rapidly".
5. No warm-up concept exists anywhere in the engine. `engine_runtime` is ingested, stored, aggregated and displayed, but it is never read by a rule, a window decision or a sufficiency check; there is no `warm_up` state to consult.

**Observable consequence:** the 5 normal episodes in the full view all score exactly **80/100** — "healthy" only because the boundary is inclusive; one more warning-level finding would push them to "attention" — and the pipeline harness produces 40 false alarms per vehicle-hour. A demo that starts a normal simulation will show rapid-rise warnings within seconds.

**What would fix it** (not implemented): require the rise to occur *while already warm* (e.g. only evaluate when the session's minimum coolant is above a profile threshold), or gate on `engine_runtime` beyond a warm-up boundary (the field is already ingested and stored, just unused), or compare the rise against the vehicle's own baseline slope. The first two can be done inside `detect_rapid_rise` without schema changes; the third needs the baseline profile.

## 10.4 Validation coverage of the rule catalogue

| Rule | Positive control in the corpus | Verified in evaluation |
|---|---|---|
| `COOLANT_TEMP_HIGH` | `high_temperature` | Yes (5/5 seeds) |
| `OIL_TEMP_HIGH` | `high_temperature` | Yes (5/5 seeds) |
| `BATTERY_VOLTAGE_LOW` | `low_battery` | Yes (5/5 seeds) |
| `ENGINE_LOAD_HIGH` | `high_engine_load` | Yes (5/5 seeds) |
| `RAPID_COOLANT_RISE` | none (fires on all) | Only as a false positive |
| `RAPID_OIL_TEMP_RISE` | none (fires on all) | Only as a false positive |
| `BATTERY_VOLTAGE_HIGH` | none | **Never positively exercised** |
| `RPM_UNUSUAL` | none (`engine_speed` label has **zero support**) | **Never positively exercised** |
| `FUEL_LEVEL_LOW` | none (`fuel` label has **zero support**) | **Never positively exercised** |
| `TELEMETRY_GAP` | none | Unit-tested only |
| `LOW_DATA_COVERAGE` | none | Unit-tested only |
| `INSUFFICIENT_DATA` / `LIMITED_DATA` / `LIVE_DATA_SUFFICIENCY` | implicit in provisional counts | Indirectly |

So **4 of 9 detectors** have a positive control. Three listed rules (`BATTERY_VOLTAGE_HIGH`, `RPM_UNUSUAL`, `FUEL_LEVEL_LOW`) have **never been shown to fire correctly on any dataset in the repository**.

## 10.5 Structural limitations

| Limitation | Mechanism | Consequence |
|---|---|---|
| Single-sample threshold logic | One mean/max/min per rule over the window | No "sustained for N seconds" semantics; a single hot sample and a 10-minute overheat look similar at severity level |
| Fixed global thresholds | `RuleThresholds` literals | No vehicle specificity; false positives/negatives depend on the vehicle |
| No warm-up awareness | Rise rules span the whole session | Guaranteed cold-start false positives |
| No hysteresis | Alert created/resolved by presence of the rule in the latest snapshot | Flapping is possible; provisional passes suppress resolution but definitive noise can oscillate |
| Category severity cap | ≥2 criticals in one category cap that category at 40 | Two independent critical faults in one category yield **60 = attention**, not `critical` |
| Provisional alerts | `is_alert_worthy` does not check `provisional` | 83 % of evaluated alerts were created from limited data; they remain open until a later definitive pass clears them, so a vehicle that never reaches definitive sufficiency keeps them open indefinitely |
| Confidence is window-dependent | Coverage/duration/sufficiency/completeness | A clean short window can look as confident as a long rich one (floor 0.10, ceiling 1.00) |
| No cross-metric reasoning | Rules are independent | "Coolant hot **and** RPM falling **and** load dropping" cannot be expressed |
| No sensor-health model | Missing metric = null | A dead sensor is indistinguishable from an absent sensor |
| No retention | Telemetry never pruned | Cost growth; historical analytics eventually scans everything inside the window |
| Multi-instance unsafe | `dedup_key` not unique | Two API instances would double-create alerts |

## 10.6 Verdict by use case

| Use case | Verdict | Reason |
|---|---|---|
| Teaching / demonstrating an end-to-end telemetry-to-diagnosis pipeline | **Suitable** | Deterministic, observable, honest states, complete audit trail |
| Internal prototype / stakeholder demo | **Suitable with caveat** | Warm-up false positives surface as rapid-rise warnings and open alerts within seconds of a normal simulation, even though the score can remain at the healthy boundary; label them or fix §10.3 first |
| Fleet early-warning on real vehicles | **Not suitable as-is** | Alert precision 0.33 measured on synthetic data; generic thresholds; no validation against real faults |
| Safety or maintenance decisions | **Not suitable** | Explicitly "detected condition, not confirmed failure"; no expert-labelled ground truth |
| Regulated / manufacturer-approved diagnostics | **Not suitable** | No manufacturer approval, no specification model, no traceability to a manufacturer source |

## 10.7 Highest-leverage improvements, ranked

1. **Warm-up guard on rapid-rise rules** — removes 100 % of observed alert false positives; one function, no schema change.
2. **Positive controls for the three unvalidated rules** — add simulator scenarios for over-voltage, high RPM and low fuel so their behaviour is measurable at all.
3. **Sustained-condition requirement** (e.g. threshold breached in ≥70 % of buckets over 60 s) — converts point anomalies into conditions.
4. **Per-vehicle threshold overrides with provenance** — §9.6 minimum viable version.
5. **Provisional-aware alert creation** — either suppress alerts until definitive or mark them clearly and allow auto-resolution from a later definitive pass.
6. **Category cap review** — make the cap per-rule-family rather than per-category, or raise the critical floor for two independent criticals.
7. **Hysteresis / clear-count** — require N consecutive definitive passes before resolving.
8. **Unique `dedup_key` or advisory lock** — makes multi-instance deployment safe.
9. **Retention policy** — bounded telemetry and snapshot history.

---

# 11. Security and reliability

## 11.1 Identity and session mechanics

| Element | Implementation | Evidence |
|---|---|---|
| Password hashing | bcrypt with per-hash salt; passwords over 72 **bytes** are rejected before hashing (not truncated) | `core/security.py:25-51` |
| Password policy | Minimum 8 characters, maximum 72; no complexity or breach-list rule | `schemas/auth.py:20-26` |
| Access token | JWT `HS256`, claims `sub`, `type="access"`, `iat`, `exp`; TTL **20 min** | `core/security.py:54-62`, `config.py` |
| Role in token | **Not present.** Role and `is_active` are re-read from the database on every request | `dependencies/auth.py` |
| Refresh token | 48-byte `token_urlsafe`; only its SHA-256 hex digest is stored; TTL **30 days** | `core/security.py:65-72` |
| Rotation | Every refresh revokes the presented token and issues a new pair | `services/auth_service.py:111-139` |
| Reuse detection | Presenting an already-revoked refresh token revokes **all** tokens for that user | `services/auth_service.py:121-125` |
| Logout | Revokes the presented refresh token if active; always `204` (no existence oracle) | `services/auth_service.py:141-146` |
| Password change | Requires the current password, then revokes every session | `services/auth_service.py:148-160` |
| Token type confusion | `type` claim is checked; a refresh token cannot be used as a bearer | `dependencies/auth.py` |
| Browser cookies | `dt_at` httpOnly, path `/`, 12 h; `dt_rt` httpOnly, path `/api/session`, 30 d; `SameSite=Lax`; `Secure` only when `NODE_ENV=production` | `frontend/src/lib/session-server.ts:27-28,123-134` |

The access-token TTL (20 min) is shorter than the cookie TTL (12 h) by design: the cookie only needs to survive long enough for the Next.js session route to refresh it.

**No access-token denylist exists.** Logout and password change revoke refresh tokens, but an already-issued access token remains valid until `exp` (at most 20 minutes). This is a normal stateless-JWT trade-off, not a bug, but it should be a conscious decision.

## 11.2 Authorisation model

| Principal | Scope | Mechanism |
|---|---|---|
| Anonymous | `/health`, auth endpoints, OpenAPI | Router-level |
| `user` | Own vehicles and everything beneath them | `ensure_vehicle_access` on every vehicle-scoped route |
| `admin` | All vehicles, `/health/db`, `/health/deployment`, `/rag/health`, `/admin/rag/*` | `require_admin`, ownership bypass |
| RAG reader | `/rag/search` for any authenticated user | Query scope filter, not ownership |
| Workflow reader | Events filtered to owned vehicles; admin sees all | `_owned_vehicle_ids` (`routes/workflow.py:57-70`) |

Deliberate design choices verified in code:

- **Unowned resources return 404, not 403.** A non-owner cannot distinguish "does not exist" from "exists but is not mine".
- **Ownership is enforced below the router.** Routers take `vehicle_id` and the service resolves access, so a new route cannot accidentally skip the check by forgetting a dependency — as long as it calls the same service method.
- **PII gating in the incident report.** Owner name/email only for the owner themselves or an admin; VIN masked otherwise (`incident_service.py`).
- **Role escalation is impossible through registration.** `RegisterRequest` has no role field and the service hard-codes `role=user`, `is_active=True` (`auth_service.py:83-86`).

## 11.3 Abuse resistance

| Control | Value | Limitation |
|---|---|---|
| Auth rate limit | 10 requests / 60 s per client host | `RateLimitDependency`, enabled by default |
| Analysis rate limit | 10 requests / 60 s per authenticated user | Applies to `/health/analyze` and `/agent/query` |
| Limiter storage | In-process dict of arrival timestamps | Per worker; the code documents that multiple workers each enforce their own budget (`core/rate_limit.py:118-122`) |
| Account lockout | None | Only the IP-based limiter slows guessing |
| MFA | None | — |
| CSRF | No token | Relies on `SameSite=Lax`, httpOnly cookies, JSON bodies and bearer auth for direct API calls |
| Request body limits | Pydantic bounds per field; RAG upload 50 MB | No global body-size limit at the ASGI layer |
| SQL injection | ORM plus parameterised `sa.text`; the only f-string-assembled `WHERE` clause (`rag/repository.py:406-433`) joins constant fragments with all values bound | Filter values are never interpolated into SQL |
| Document parsing | `docling` on admin-uploaded files | Admin-only, but a malicious 50 MB PDF is still a CPU/memory risk |

## 11.4 Verified security findings

| # | Finding | Evidence | Severity | Impact |
|---|---|---|---|---|
| S1 | **User enumeration by timing.** Unknown email returns before any bcrypt work; known email pays a full bcrypt verification, so response time distinguishes them despite the identical 401 body | `services/auth_service.py:94-101` | Low | Account discovery on a public login form |
| S2 | **Per-process rate limiting** | `core/rate_limit.py:118-122` | Medium (only if scaled) | A multi-worker deployment multiplies the effective budget by worker count |
| S3 | **No TLS anywhere in the reference deployment.** Uvicorn is plain HTTP; Mosquitto listener 1883 has no TLS; Postgres 5432 is unauthenticated on the wire apart from passwords | `docker-compose.yml`, `mosquitto.conf` | High if exposed | Credentials and telemetry travel in clear text beyond localhost |
| S4 | **Any MQTT client with the dev credential can publish for any vehicle.** ACL is `topic readwrite vehicles/#`; `vehicle_id` in the payload is trusted | `mosquitto.acl` | Medium | Forged telemetry and forged alerts for any vehicle |
| S5 | **REST telemetry accepts arbitrary timestamps** with no timezone or future-date check (MQTT enforces tz-awareness) | `schemas/telemetry.py:21`, `mqtt/schemas.py:32-38` | Medium | An owner can backdate or future-date samples, distorting windows, gaps and analytics |
| S6 | **Compose backend cannot start with the committed configuration.** No `JWT_SECRET` is passed and the image contains no `.env`, so `alembic upgrade head` in the container command fails | `docker-compose.yml` backend env, `Dockerfile:14-20` | High (availability) | `docker compose up` backend is broken until the operator exports a secret |
| S7 | **Dev credentials are shared defaults** (`postgres/postgres`, `mqtt/mqtt`) and marked development-only in comments | `docker-compose.yml` | Medium if reused | Weak defaults likely to survive into a demo deployment |
| S8 | **Container runs as root**; no `USER` directive and no `.dockerignore` | `Dockerfile` | Low/Medium | Larger blast radius; `.env` is sent in the build context (though never copied into the image) |
| S9 | **No security headers** configured in Next.js (`poweredByHeader: false` only) | `frontend/next.config.ts` | Low | No CSP/HSTS/frame-ancestors from this layer |
| S10 | **Tracked backup TOC files name a hosted Supabase project** and its owner roles (`supabase_admin`, `pgbouncer`) | `backups/restore_core.list:15-20` | Low | Schema/owner disclosure in the repository; no row data or secrets |

Positive controls worth stating, because they are real: the JWT secret validator refuses anything under 32 characters unless `AUTH_ALLOW_INSECURE_DEV_SECRET=true`; `.env` is ignored by `backend/.gitignore:15` and untracked; the 15 MB database dump in `backups/` is ignored and untracked; cookies are httpOnly with a path-scoped refresh token; and refresh-token reuse triggers global revocation.

## 11.5 Reliability and failure modes

| Failure | Observed behaviour | Recovery |
|---|---|---|
| Database unreachable at startup | Logged as a warning; the app still starts (`main.py` lifespan) | Endpoints that need data fail cleanly; `/health` stays 200 |
| Database failure mid-monitor-pass | Per-vehicle session isolation; the error is counted and logged | Next pass retries after 10 s |
| Broker unreachable | Subscriber reconnects with `aiomqtt`; the supervisor restarts a dead child with exponential backoff 1 → 16 s | Automatic |
| Subscriber crash loop | Restart counter and PID marker recorded; no unbounded tight loop | Backoff caps at 16 s |
| LLM primary down | Falls back to the secondary provider for timeout/rate-limit/connection/server/auth failures | Automatic |
| Both LLM providers down | The graph raises; a workflow error event is emitted; **no diagnosis row is written** | User retries |
| RAG unavailable | `503` with a stable detail string (`RAG is disabled by configuration`, `pgvector is not available in the connected database`, or `RAG backend unavailable (pgvector missing)`) | Agent continues without guidance |
| Simulator crash | Status becomes `error`, the last log lines are folded into the reason, and a `simulation_process_exit` error event is recorded | **No automatic respawn** — the operator restarts explicitly and gets a new run id |
| SSE disconnect | Client reconnect ladder 1/2.5/5/10/15 s; no replay of missed events | Next event after reconnect |
| Duplicate MQTT delivery | Unique index `(vehicle_id, source_event_id)` plus `ON CONFLICT DO NOTHING` | Idempotent |
| Event-bus overflow | Oldest events dropped from the 500-entry ring; slow subscribers dropped | Durable history remains in `workflow_events` |
| Event-persistence failure | Swallowed (never raises into the caller); the in-memory tail still serves readers | Best-effort |
| Clock skew / future timestamps | Accepted from REST; windows and freshness use producer time | **No guard** — can suppress or fabricate windows |
| Process restart | Simulator PID markers survive and are reconciled on startup; health monitor and persister restart in the lifespan | Automatic |

## 11.6 Backup and recovery posture

- `backups/` contains a 15 MB `pg_dump` custom-format archive produced from a hosted Postgres 17.6 instance on 2026-10-13, plus three tracked `pg_restore` TOC listings and two small SQL snapshots.
- There is **no automated backup job, no retention policy, and no restore script** in the repository. Restoration would be a manual `pg_restore` against a compatible server.
- `Makefile db-reset-local` exists and is destructive by intent (local reset helper), not a recovery tool.
- No RPO/RTO is documented anywhere.

---

# 12. Testing

## 12.1 Toolchain and configuration

| Layer | Runner | Configuration |
|---|---|---|
| Backend unit/integration | `pytest` 9.1.1 (pinned in CI), `pytest-asyncio` auto mode | `pyproject.toml:57-64` |
| Backend lint/format | `ruff` 0.16.8, line length 100, target `py312` | `pyproject.toml:66-76` |
| Backend default selection | `addopts = "-q -m 'not mqtt_e2e and not mqtt_integration'"` | MQTT suites are **excluded by default** |
| Frontend unit | `vitest run` (jsdom, Testing Library) | `npm test` |
| Frontend types | `tsc --noEmit` | `npm run typecheck` |
| Frontend lint | ESLint 9 with `eslint-config-next` | `npm run lint` |
| Frontend E2E | Playwright, Chromium, 1 worker | `npm run test:e2e`, separate `e2e/` directory |

## 12.2 Backend test harness

`backend/tests/conftest.py` establishes a deliberately hermetic environment:

| Setting | Value | Reason |
|---|---|---|
| `APP_ENV` | forced `test` | Prevents dev-only behaviour |
| JWT secret | deterministic test value | No external secret needed |
| `RAG_ENABLED` | `false` | Avoids loading embedding/reranker models |
| `HEALTH_MONITOR_ENABLED` | `false` | No background loop during tests |
| `AUTH_RATE_LIMIT_ENABLED` | `false` | Rate limits do not break bulk tests |
| Test database | `digital_twin_test`, created if missing | Isolated from dev data |
| Hosted-database guard | Refuses hosts whose name contains `supabase` or `pooler` | Catches the documented accident (a managed Supabase URL), not an arbitrary remote host |
| Per-test isolation | Tables truncated between tests | Deterministic |
| Schema creation | **`Base.metadata.create_all`**, not Alembic | Fast, but invisible to migration drift |

That last row is the most consequential: the suite validates the ORM, not the migrations. A migration that omits a column or uses a naive timestamp will never fail a test. §6.6 lists the drift this has already allowed.

The guard is also narrower than it looks: it rejects only hostnames containing `supabase` or `pooler` (`conftest.py:23-28`). A `TEST_DATABASE_URL` pointing at any other remote PostgreSQL instance would pass the check and then truncate every table.

## 12.3 Inventory

| Suite | Files | Tests |
|---|---|---|
| Backend | **84** test modules | **858** `def test_` functions |
| Frontend unit | **39** modules | **426** `it`/`test` blocks |
| Playwright E2E | **2** specs (`vehicle-acceptance.spec.ts`, `workflow-filters.spec.ts`) | Scenario-level |

Backend modules cover repositories, services, routes, the rule engine, sufficiency policy, scoring, baselines, trends, alert lifecycle, alert windows, the health monitor, the incident service, MQTT parsing and subscription, agent grounding/determinism, and RAG retrieval/scope. Frontend modules cover query hooks, the SSE hook, chart/measurement helpers, the zoom bar, session handling, and workflow filters.

## 12.4 Coverage gaps (verified)

| Gap | Consequence |
|---|---|
| No coverage measurement or threshold (`pytest --cov` is not configured) | Coverage can regress silently |
| Migrations never run in the test suite | ORM↔migration drift is structurally undetectable (`rag_chunks.created_at`) |
| MQTT suites excluded by default `addopts` | The ingestion path is only tested when invoked explicitly |
| Playwright not in CI | Browser acceptance is manual |
| No real-vehicle telemetry anywhere | All validation is against the in-repo simulator |
| Three detectors lack a positive control | `BATTERY_VOLTAGE_HIGH`, `RPM_UNUSUAL`, `FUEL_LEVEL_LOW` are untested behaviourally |
| Incident-report conditions/diagnosis sections | No test exercises the broken extraction paths |
| Multi-instance behaviour | No test for the non-unique `dedup_key` race |
| Clock skew / future timestamps | No test asserting rejection (because no rejection exists) |

## 12.5 CI: a deterministic failure before any test runs

The workflow `.github/workflows/ci.yml` sets exactly one environment variable for the backend job (`DATABASE_URL`, line 40). The "Apply migrations" step runs `alembic upgrade head`, and `backend/alembic/env.py:25` calls `get_settings()` at import time.

I verified the outcome by execution rather than inference: with all application env vars cleared, `DATABASE_URL` set to a CI-like value, and `.env` disabled (`Settings(_env_file=None)`), construction raises exactly one validation error:

```
loc=() msg=Value error, JSON_WEB_TOKEN_SECRET is missing or too weak (need >= 32 random characters).
```

Therefore `alembic upgrade head` fails, the job stops at that step, and **`pytest` never executes in CI**. I did not observe a live GitHub Actions run; the conclusion is derived from the workflow file plus the executed settings probe.

The same root cause breaks the containerised stack: `docker-compose.yml` passes no JWT secret to the `backend` service, and `Dockerfile` copies only `pyproject.toml`, `README.md`, `alembic.ini`, `alembic/`, `app/`, `simulator/` and `scripts/` — no `.env`. The service command `alembic upgrade head && uvicorn ...` therefore fails on a clean checkout unless the operator exports `JWT_SECRET`.

Frontend CI (typecheck, lint, unit tests) does not have this problem, but it also never runs the Playwright suite.

## 12.6 Commands (documented, not executed during this task)

```bash
# Backend
cd backend
ruff check .
ruff format --check .
alembic upgrade head
python -m scripts.verify_pgvector
pytest -q
pytest -q -m mqtt_integration      # opt-in
pytest -q -m mqtt_e2e              # opt-in

# Frontend
cd frontend
npm run typecheck
npm run lint
npm test
npm run test:e2e
```

**No test suite was run while producing this report.** The only executed commands were read-only inspection, schema introspection and the isolated `Settings` probe above. No database was migrated, truncated or written.

---

# 13. Configuration

## 13.1 Loading model

Three independent `pydantic-settings` classes each read the same `.env` file from the process working directory (`backend/`), with no environment prefix:

| Class | File | Purpose |
|---|---|---|
| `Settings` | `app/core/config.py:42-45` | Application, database, MQTT, auth, health monitor, workflow |
| `AgentSettings` | `app/agent/config.py:19-22` | LLM providers, timeouts, cooldown |
| `RAGSettings` | `app/rag/config.py:29-32` | Embedding, reranker, retrieval, limits |

Process environment variables override `.env`. Field names are therefore the environment variable names (for example `database_url` ← `DATABASE_URL`, `json_web_token_secret` ← `JWT_SECRET`).

Validation that actually enforces something:

- `JWT_SECRET` must be at least 32 characters unless `AUTH_ALLOW_INSECURE_DEV_SECRET=true`.
- `LLM_MAX_RETRIES >= 0`, `LLM_REQUEST_TIMEOUT_SECONDS > 0`.
- `CORS_ORIGINS` is parsed as a JSON list.
- Most operational fields have safe defaults; the ones that look "required" in a naive introspection (database URL, MQTT credentials, expected schema revision) are optional `None` values, except for the JWT validator above.

## 13.2 Application settings (`Settings`)

| Group | Fields (default) | Effect |
|---|---|---|
| Identity | `APP_NAME`, `APP_VERSION`, `APP_ENV=development`, `DEBUG=false`, `BUILD_ID=unknown` | Display and `/health/deployment` |
| HTTP | `API_V1_PREFIX=/api/v1`, `CORS_ORIGINS=["http://localhost:3000"]` | Mount path and allowed browser origins |
| Database | `DATABASE_URL` | Async SQLAlchemy URL |
| Schema guard | `EXPECTED_SCHEMA_REVISION` | Compared against the live `alembic_version` by `/health/deployment` |
| MQTT | `MQTT_BROKER_HOST=localhost`, `PORT=1883`, `USERNAME`, `PASSWORD`, `CLIENT_ID`, `KEEPALIVE=60`, `QOS=1`, `TOPIC_PREFIX=vehicles`, `RECONNECT_MAX_SECONDS=30`, `MESSAGE_RETRY_ATTEMPTS=3` | Subscriber connection and topic scope |
| Batching | `MQTT_BATCH_MAX_MESSAGES=250`, `MQTT_BATCH_FLUSH_SECONDS=0.25` | Flush trigger |
| Historical analysis | `HEALTH_ANALYSIS_WINDOW_MINUTES=15`, `HEALTH_MINIMUM_SAMPLES=10`, `HEALTH_EXPECTED_INTERVAL_SECONDS=1`, `HEALTH_BASELINE_WINDOW_MINUTES=360`, `HEALTH_BASELINE_MINIMUM_SAMPLES=5` | Window and baseline |
| Live analysis | `LIVE_HEALTH_MINIMUM_SAMPLES=30`, `LIVE_HEALTH_MINIMUM_DURATION_SECONDS=30`, `LIVE_HEALTH_MINIMUM_COVERAGE=0.5`, `LIVE_HEALTH_MAX_SAMPLE_AGE_SECONDS=15` | `LiveSufficiencyPolicy` |
| Monitor | `HEALTH_MONITOR_ENABLED=true`, `INTERVAL_SECONDS=10`, `MIN_SECONDS=60`, `MAX_VEHICLES=25` | Background cadence |
| Auth | `JSON_WEB_TOKEN_SECRET`, `JWT_ALGORITHM=HS256`, `AUTH_ACCESS_TOKEN_MINUTES=20`, `AUTH_REFRESH_TOKEN_DAYS=30`, `AUTH_PASSWORD_MIN_LENGTH=8`, `AUTH_PASSWORD_MAX_LENGTH=72`, `AUTH_ALLOW_INSECURE_DEV_SECRET=false` | Session security |
| Rate limits | `AUTH_RATE_LIMIT_ENABLED=true`, `MAX_REQUESTS=10`, `WINDOW_SECONDS=60`; `ANALYSIS_RATE_LIMIT_ENABLED=true`, `MAX_REQUESTS=10`, `WINDOW_SECONDS=60` | Credential and analysis budgets |
| Streams | `TELEMETRY_STREAM_POLL_SECONDS=1.0` | SSE polling cadence |
| Simulation | `SIMULATION_STARTUP_GRACE_SECONDS=3.0`, `SIMULATION_STOP_TIMEOUT_SECONDS=5.0`, `SIMULATION_RUNTIME_DIR` | Child-process supervision |
| Workflow | `WORKFLOW_EVENT_BUFFER_SIZE=500`, `WORKFLOW_MAX_SUBSCRIBERS=50`, `WORKFLOW_SSE_HEARTBEAT_SECONDS=15`, `WORKFLOW_EVENT_PERSISTENCE_ENABLED=true`, `WORKFLOW_EVENT_RETENTION_HOURS=72` | Observability |

## 13.3 Agent settings

| Field | Default |
|---|---|
| `LLM_PRIMARY_PROVIDER` | `openrouter` |
| `LLM_FALLBACK_PROVIDER` | `groq` |
| `OPENROUTER_API_KEY`, `OPENROUTER_MODEL` | unset (provider default model) |
| `GROQ_API_KEY`, `GROQ_MODEL` | unset (provider default model) |
| `LLM_REQUEST_TIMEOUT_SECONDS` | `60.0` |
| `LLM_MAX_RETRIES` | `2` |
| `LLM_TEMPERATURE` | `0.1` |
| `LLM_MAX_TOKENS` | `1500` |
| `LLM_CONTEXT_MAX_CHARS` | `24000` |
| `AGENT_CRITICAL_EVENT_COOLDOWN_SECONDS` | `300` |
| `RUN_LLM_SMOKE_TEST` | `false` |

## 13.4 RAG settings

| Field | Default |
|---|---|
| `RAG_ENABLED` | `true` |
| `RAG_EMBEDDING_MODEL` | `BAAI/bge-m3` |
| `RAG_EMBEDDING_DIMENSION` | `1024` |
| `RAG_EMBEDDING_DEVICE`, `RAG_EMBEDDING_BATCH_SIZE`, `RAG_EMBEDDING_MAX_LENGTH`, `RAG_EMBEDDING_NORMALIZE` | `auto`, `16`, `1024`, `true` |
| `RAG_RERANKER_MODEL` | `BAAI/bge-reranker-v2-m3` |
| `RAG_CHUNK_SIZE`, `RAG_CHUNK_OVERLAP` | `800`, `120` |
| `RAG_RETRIEVAL_TOP_K`, `RAG_RERANK_TOP_K`, `RAG_FINAL_TOP_K` | `25`, `30`, `5` |
| `RAG_HYBRID_ALPHA` | `0.6` |
| `RAG_MIN_RERANK_SCORE`, `RAG_MIN_SCORE` | `0.2`, `0.0` |
| `RAG_DOCUMENT_ROOTS` | `("data/documents",)` |
| `RAG_MAX_DOCUMENT_BYTES`, `RAG_MAX_DOCUMENT_PAGES`, `RAG_MAX_CHUNKS` | `52428800`, `2000`, `20000` |
| `RAG_MAX_UPLOAD_SIZE_MB`, `RAG_QUERY_MAX_CHARS`, `RAG_EVIDENCE_MAX_CHARS` | `50`, `500`, `1800` |

Note the ordering oddity: the rerank candidate budget (30) exceeds the retrieval budget (25), so the rerank stage can never see more than 25 candidates. Harmless, but it means `RAG_RERANK_TOP_K` is currently inert.

## 13.5 Frontend and compose configuration

| Variable | Default | Where |
|---|---|---|
| `NEXT_PUBLIC_API_URL` | `http://localhost:8000/api/v1` | Browser API base and SSE proxy upstream |
| `BACKEND_API_URL` | falls back to `NEXT_PUBLIC_API_URL` | Server-side session routes |
| `E2E_BACKEND_PORT`, `E2E_FRONTEND_PORT` | `8010`, `3010` | Playwright |
| `E2E_DATABASE_URL` | `.../digital_twin_browser_test` | Playwright backend |
| `E2E_REUSE_SERVERS` | unset | Opt-in reuse of running servers |

Compose-specific variables: `POSTGRES_USER/PASSWORD/DB` (dev defaults), `MQTT_USERNAME/MQTT_PASSWORD` (dev defaults), `SIMULATOR_VEHICLE_ID`, `SIMULATOR_INTERVAL_SECONDS`, `SIMULATOR_SCENARIO`, `SIMULATOR_SEED`, and an overridable `DATABASE_URL`.

Local `backend/.env` (present, ignored, not tracked) contains names only: `APP_NAME`, `APP_ENV`, `DEBUG`, `API_V1_PREFIX`, `DATABASE_URL`, `CORS_ORIGINS`, `RUN_LLM_SMOKE_TEST`, `LLM_MAX_TOKENS`, `OPENROUTER_MODEL`, `OPENROUTER_API_KEY`, `GROQ_MODEL`, `GROQ_API_KEY`, `JWT_SECRET`, `JWT_ALGORITHM`, `AUTH_ACCESS_TOKEN_MINUTES`, `AUTH_REFRESH_TOKEN_DAYS`, `RAG_MAX_UPLOAD_SIZE_MB`.

## 13.6 Feature flags

| Flag | Default | Effect when changed |
|---|---|---|
| `HEALTH_MONITOR_ENABLED` | `true` | Disables the background evaluation loop entirely |
| `RAG_ENABLED` | `true` | RAG endpoints return 503; agent runs without guidance |
| `RUN_LLM_SMOKE_TEST` | `false` | Optional startup smoke test |
| `AUTH_RATE_LIMIT_ENABLED` | `true` | Off in tests |
| `ANALYSIS_RATE_LIMIT_ENABLED` | `true` | Off means unlimited LLM spend |
| `AUTH_ALLOW_INSECURE_DEV_SECRET` | `false` | Permits a weak/missing JWT secret (dev only) |
| `WORKFLOW_EVENT_PERSISTENCE_ENABLED` | `true` | Off keeps events in memory only |

## 13.7 Configuration hazards

1. **Two independent deployment paths both omit the JWT secret** (CI and compose), and the failure appears as a migration failure, not a configuration error (§12.5).
2. **Tests disable three flags that are on in production** (monitor, RAG, rate limits), so the tested configuration is not the shipped one.
3. **The monitor cadence is duplicated in behaviour**: `HEALTH_MONITOR_MIN_SECONDS=60` and `HEALTH_MONITOR_INTERVAL_SECONDS=10` jointly define both the due-check and the snapshot staleness ceiling (`70 + 30 = 100 s`). Changing one silently changes freshness semantics elsewhere.
4. **No schema for `.env`.** Three settings classes read the same file with no prefix, so a typo is silently ignored rather than rejected (`extra` is not `forbid`).
5. **`EXPECTED_SCHEMA_REVISION` is optional**, so the deployment health check cannot detect drift unless it is explicitly set.

---

# 14. Diagram set: deployment and runtime topology

## 14.1 Container topology (verified from `docker-compose.yml`)

```mermaid
flowchart LR
  subgraph HOST["Operator machine"]
    FE["Next.js frontend<br/>host process, port 3000"]
  end

  subgraph COMPOSE["docker compose"]
    PG["postgres<br/>pgvector/pgvector:pg16<br/>port 5432"]
    MQ["mosquitto 2<br/>port 1883<br/>password + ACL"]
    SUB["mqtt-subscriber<br/>python -m app.mqtt.subscriber"]
    API["backend<br/>uvicorn, port 8000<br/>migrations then serve"]
    SIM["simulator<br/>python -m simulator.main"]
  end

  BROWSER["Browser"] --> FE
  FE -->|"REST + SSE proxy<br/>bearer token"| API
  SIM -->|"MQTT publish vehicles/+/telemetry"| MQ
  MQ -->|"QoS 1 subscribe"| SUB
  SUB -->|"batched INSERT"| PG
  API -->|"SQL"| PG
  API -->|"resolve vehicle context"| PG
  SIM -.->|"status topic (no consumer)"| MQ
```

Notes that matter operationally:

- The **frontend is not containerised**. Compose starts five services and the UI is run with `npm run dev` or `next start` on the host.
- The **health monitor is not a service**. It runs inside the backend lifespan, so scaling the backend also scales the monitor — which is unsafe because `alerts.dedup_key` is not unique.
- The **subscriber is a separate process** supervised by the backend, and also runnable standalone (`python -m app.mqtt.subscriber`). In compose it is its own container and the backend's own supervisor is redundant but harmless (it checks the PID marker).
- The simulator publishes to a topic the platform never consumes (`…/status`); run state is inferred from `simulation_run_id` in telemetry instead.
- Ports 5432, 1883 and 8000 are published to the host, so "local" development is network-reachable on the LAN unless firewalled.

## 14.2 End-to-end timeline (one telemetry sample)

```mermaid
sequenceDiagram
  autonumber
  participant SIM as Simulator
  participant MQ as Mosquitto
  participant SUB as Subscriber
  participant PG as PostgreSQL
  participant MON as Health monitor
  participant AG as Agent
  participant API as FastAPI
  participant UI as Dashboard SSE

  SIM->>MQ: publish vehicles/ID/telemetry
  MQ->>SUB: QoS 1 delivery
  SUB->>SUB: parse envelope, validate bounds
  SUB->>PG: INSERT telemetry_records ON CONFLICT DO NOTHING
  MON->>PG: find due vehicles every 10 s
  MON->>PG: load session window and baselines
  MON->>MON: rules, score, confidence, sufficiency
  MON->>PG: INSERT vehicle_health_snapshots
  MON->>PG: upsert or resolve alerts plus events
  MON-->>AG: escalate on definitive critical
  AG->>PG: read context, write agent_diagnoses
  UI->>API: poll or stream snapshots and alerts
  API->>PG: read
```

The measured latency of the first half (publish → alert) in the committed evaluation was a median of **21.8 ms**, with a maximum of 54.3 ms, on the evaluation machine. The escalation leg is not included in that measurement and is dominated by the external LLM call (60 s timeout).

## 14.3 Local development path

`scripts/dt-start.ps1` starts three things only: the MQTT broker, the API and the subscriber. It does not start Postgres, the simulator or the frontend. `scripts/dt-status.ps1` and `scripts/dt-stop.ps1` provide status/teardown. The documented Makefile targets cover the rest (`docker-up`, `seed-demo-vehicle`, `simulator`, `mqtt-test`).

---

# 15. Engineering file map

## 15.1 Backend (`backend/`, 21,359 lines of application Python across 146 files in `app/**/*.py`)

| Path | Contents | Why a reader goes there |
|---|---|---|
| `app/main.py` | App factory, lifespan, middleware, router mounts | Startup order and background services |
| `app/core/` | `config.py`, `security.py`, `rate_limit.py`, `db_target.py`, logging | Settings, JWT/bcrypt, limits |
| `app/api/router.py` | Prefix map for all 16 routers | Where a URL comes from |
| `app/api/routes/` | 15 route modules | Request/response contracts |
| `app/dependencies/` | DB session, auth, service factories | How dependencies are wired |
| `app/models/` | 12 SQLAlchemy models | Schema truth |
| `app/schemas/` | Pydantic request/response/domain models | Validation and shape |
| `app/repositories/` | Query layer per aggregate | SQL semantics |
| `app/services/` | Business logic: auth, vehicles, telemetry, health, alerts, monitor, incident, fleet, simulation, workflow | Most behaviour lives here |
| `app/intelligence/` | `rules.py`, `engine.py`, `scoring.py`, `context.py`, `baselines.py`, `trends.py`, `statistics.py`, `models.py` | The detector |
| `app/agent/` | `graph.py`, `nodes.py`, `grounding.py`, `determinism.py`, `llm_service.py`, `providers/`, `tools/` | The explanation layer |
| `app/rag/` | `service.py`, `repository.py`, `retrieval.py`, `scope.py`, `chunking.py`, `embeddings/`, `reranker/`, `parsers/` | Retrieval and ingestion |
| `app/mqtt/` | `subscriber.py`, `parser.py`, `schemas.py`, `client.py`, `topics.py` | Ingestion |
| `simulator/` | `main.py`, `telemetry_generator.py` | Synthetic producer |
| `alembic/versions/` | 11 revisions | Migration history |
| `tests/` | 84 modules | Behavioural spec |
| `scripts/` | Verification, seeding, E2E backend, migration helpers | Operator tooling |

## 15.2 Frontend (`frontend/`, 31,310 lines of `.ts`/`.tsx` across 170 files under `src/`)

| Path | Contents |
|---|---|
| `src/app/` | 18 page routes, 3 layouts, 5 route handlers (session, SSE proxies) |
| `src/components/layout/` | Shell, sidebar, tabs (`VEHICLE_TABS`), nav items |
| `src/components/vehicles/` | Overview, health, telemetry, analytics, history, alerts, diagnosis, simulation, incident report, forms |
| `src/components/dashboard/`, `workflow/`, `rag/`, `admin/`, `auth/`, `profile/`, `simulations/`, `states/`, `ui/` | Feature and primitive components |
| `src/hooks/` | Query hooks, `use-telemetry-stream` |
| `src/lib/` | `api-client`, `session-server`, `query-keys`, `format`, `telemetry-stream`, visibility helpers |
| `src/services/` | Typed API clients mirroring backend routers |
| `src/stores/` | Zustand stores (selection, theme) |
| `src/types/api.ts` | Hand-maintained API types |
| `e2e/` | 2 Playwright specs |
| `playwright.config.ts` | Isolated backend + frontend servers |

## 15.3 Repository root

| Path | Purpose |
|---|---|
| `.github/workflows/ci.yml` | Backend and frontend CI |
| `backend/docker-compose.yml` | Five-service development stack |
| `backend/Dockerfile` | Python 3.12 image with `.[rag]` |
| `backend/Makefile` | 26 operator targets |
| `backups/` | Dump artifacts (3 TOC lists tracked) |
| `data/documents/` | Single sample RAG document |
| `docs/research/` | Evaluation datasets, metrics, EDA, figures |
| `scripts/dt-*.ps1` | Windows start/status/stop helpers |
| `README.md`, `SYSTEM_DOCUMENTATION.md` | Stale relative to code (see §2.6) |
| `DIGITAL_TWIN_SYSTEM_REPORT.md` | This document |

---

# 16. Limitations register

Every row below is verified against code or committed artifacts. Severity is engineering impact, not business criticality.

| # | Limitation | Evidence | Severity | Status |
|---|---|---|---|---|
| L1 | Rapid-rise rules fire on every cold start, producing all observed false positives | `synthetic-scenarios-v2` full view: 5/5 normal episodes flagged; `pipeline-v1`: 24/24 FP alerts | High | Open |
| L2 | No vehicle specification model; thresholds are global constants | §9 | High | Open |
| L3 | Measured alert precision 0.333 on synthetic pipeline data | `synthetic-pipeline-v1/metrics.json` | High | Open |
| L4 | CI cannot reach the test step (missing JWT secret) | §12.5 executed probe | High | Open |
| L5 | Compose backend cannot start (same root cause) | `docker-compose.yml` + `Dockerfile` | High | Open |
| L6 | Three detectors never positively validated | Zero support for `engine_speed` and `fuel` labels | Medium | Open |
| L7 | Incident report operating conditions always empty | `incident-report.tsx:1007` | Medium | Open |
| L8 | Incident diagnosis uses static templates, not agent output | `:679-697` | Medium | Open |
| L9 | Alerts can be created from provisional analyses and require a later definitive pass to resolve | 30/36 evaluated alerts provisional at creation; `_auto_resolve` gated on definitive | Medium | Open |
| L10 | Category severity cap can report 60 ("attention") for two independent criticals | `scoring.py` | Medium | Open |
| L11 | Tests bypass migrations via `create_all` | `tests/conftest.py` | Medium | Open |
| L12 | `rag_chunks.created_at` exists in ORM but in no migration | §6.6 | Medium | Open |
| L13 | REST and MQTT validation disagree (RPM, speed, timestamp awareness) | §8.1 | Medium | Open |
| L14 | No telemetry, snapshot or diagnosis retention | No prune code | Medium | Open |
| L15 | `alerts.dedup_key` not unique; multi-instance unsafe | §6.6 | Medium | Open |
| L16 | Any MQTT client with the dev credential can publish for any vehicle | `mosquitto.acl` | Medium | Open |
| L17 | No TLS in the reference deployment | compose/uvicorn/mosquitto | High if exposed | Open |
| L18 | `IncidentTelemetryMeta` window/count fields never populated | `incident_service.py:106` | Low | Open |
| L19 | `IncidentNoteRequest` dead code | `schemas/incident.py:97` | Low | Open |
| L20 | Print header ignores `analysis_window` | `incident-report.tsx:797-798` | Low | Open |
| L21 | `TelemetryResponse` TS type omits `simulation_run_id` | `types/api.ts:133` | Low | Open |
| L22 | SSE proxy drops `interval_seconds` | `.../telemetry/stream/route.ts:59-60` | Low | Open |
| L23 | `VehicleScope.matches()` never called; `engine`/`region` non-discriminating | `rag/scope.py` | Low | Open |
| L24 | Mojibake in a nav label | `nav-items.tsx:87` | Low | Open |
| L25 | Invalid `var(--signal-500)` | `auth-layout.tsx:30`, `rag-search-view.tsx:143` | Low | Open |
| L26 | Local Python 3.14.7 vs CI/Docker 3.12 | venv vs `Dockerfile`/`ci.yml` | Low | Open |
| L27 | `agent_diagnoses.error_code` always NULL; failed runs persist nothing | `nodes.py:343-344` | Low | Open |
| L28 | User enumeration by response timing | `auth_service.py:94-101` | Low | Open |
| L29 | E2E suite not run in CI | `ci.yml:97-104` | Low | Open |
| L30 | Naive RAG timestamps in migration vs aware ORM | `4f9d3c2b1a8e` | Low | Open |
| L31 | `RAG_RERANK_TOP_K` (30) exceeds retrieval budget (25), so it is inert | `rag/config.py` | Low | Open |
| L32 | README claims a `tasks/` directory that does not exist; `SYSTEM_DOCUMENTATION.md` claims 40 paths / 49 operations (actual 51) | §2.6 | Low | Open |
| L33 | Test-database guard rejects only `supabase`/`pooler` hostnames; any other remote host would be truncated | `tests/conftest.py:23-28` | Medium | Open |

---

# 17. Future readiness

## 17.1 What is structurally ready

| Capability | Ready because |
|---|---|
| Adding a vehicle profile table | Alembic chain is linear and additive; ORM/metadata discovery is clean |
| Versioning analysis payloads | `CONTEXT_SCHEMA_VERSION` is stored per snapshot and currently `1.3` |
| Changing detector behaviour safely | `RULE_ENGINE_VERSION` is a single constant; findings carry rule ids |
| Swapping LLM providers | Provider interface with a `mock` implementation and fallback routing |
| Improving retrieval | Scope, tiering, rerank and thresholds are separate pure functions with unit tests |
| Adding observability | Workflow bus, SSE, persisted events and derived state already exist |
| Multi-tenant scoping | Ownership is enforced below routers and reflected in list queries |

## 17.2 What blocks production readiness

| Blocker | Why it blocks | Prerequisite |
|---|---|---|
| Warm-up false positives | Operators lose trust within one cold start | Warm-up guard in `detect_rapid_rise` |
| No vehicle specification | Thresholds cannot be defended for any specific vehicle | Profile model + threshold resolution |
| No real-world validation | Every metric is synthetic | Real telemetry with labelled faults |
| Broken CI | Regressions cannot be caught | JWT secret in CI env (or a settings fixture) |
| Broken compose | The documented deployment path fails | JWT secret passed to the backend service |
| No retention | Storage grows without bound | Time-based prune job |
| Single-instance assumptions | Monitor duplication and rate-limit multiplication | Advisory locks or unique dedup key |

## 17.3 Recommended sequencing

1. **Unblock delivery** — fix the JWT configuration in CI and compose; add a smoke test that boots the app with the CI env.
2. **Restore trust in alerts** — warm-up guard, then re-run the committed evaluation harness and publish the new numbers.
3. **Validate the unvalidated** — add simulator scenarios for over-voltage, high RPM and low fuel.
4. **Add specification awareness** — minimum viable profile with provenance, falling back to generic thresholds.
5. **Harden operations** — retention, TLS, per-vehicle MQTT ACLs, unique dedup key.
6. **Prove it** — real telemetry, expert-labelled diagnoses, and a published precision/recall figure.

## 17.4 What not to build on

- Any assumption that thresholds are vehicle-type aware. They are not.
- The incident report as an authoritative document. Its conditions and diagnosis sections are empty or templated.
- The evaluation numbers as evidence of current behaviour. They were produced at a different revision with different batching settings.
- The compose stack as a deployment recipe. It does not start without manual secret injection.

---

# 18. Teaching guide

## 18.1 Reading order (for a new engineer)

| Step | Read | Goal |
|---|---|---|
| 1 | §1, §4, §14 | Mental model of the system and its processes |
| 2 | §5.4, §5.5, §8 | How a sample becomes a row |
| 3 | §5.6, §5.7 | How a row becomes a finding and a score |
| 4 | §5.8, §6 | How a finding becomes an alert, and where state lives |
| 5 | §9, §10 | What the detector cannot know, and how well it does |
| 6 | §5.9, §5.10 | How explanation is constrained by detection |
| 7 | §7, §11, §12, §13 | Contracts, safety, verification, knobs |

## 18.2 Concepts to internalise

| Term | Meaning in this codebase |
|---|---|
| Analysis scope | `current_session` (live, run-scoped) or `historical_window` (last N minutes) |
| Sufficiency | Whether there is enough data to make a **definitive** statement |
| Provisional | A rating derived from insufficient/limited data; never resolves alerts |
| Definitive | A rating with sufficient data; can create and resolve alerts |
| Finding | One rule's output with metric, observed value, threshold, evidence |
| Score | 100 minus capped per-category penalties |
| Confidence | Data-quality-derived number, independent of severity |
| Baseline | The vehicle's own past median ± scaled MAD; context only |
| Analysis window | The resolved time range for an alert, with provenance |
| Grounding | Removal of any LLM claim not supported by context |

## 18.3 Ten exercises (read-only)

1. **Trace a sample.** Publish one MQTT message and follow it to `telemetry_records`; note where `schema_version`, `vehicle_id` and `source_event_id` are checked.
2. **Break the bounds.** Send `rpm = 20,000` over MQTT, then over REST. Explain the asymmetry using §8.1.
3. **Force a provisional rating.** Analyse a vehicle with 5 samples; observe `limited_data`, low confidence and no alerts.
4. **Force a definitive critical.** Feed 40 samples above 110 °C; confirm severity, score 70 and one alert row.
5. **Repeat a critical.** Keep feeding; confirm `occurrence_count` rises and no duplicate row appears.
6. **Resolve then recur.** Clear the condition definitively, then reintroduce it; confirm a **new** alert row (resolved alerts are never reopened).
7. **Reproduce the warm-up bug.** Start a normal simulation and watch the rapid-rise findings appear within seconds.
8. **Watch grounding reject a claim.** Ask the agent a question with a number not present in context; inspect `validation_warnings` and confirm the evidence item disappears.
9. **Inspect the incident report.** Open an alert's report and confirm the operating-conditions section is empty while the chart renders — then find the line reading top-level keys.
10. **Prove the CI failure.** With `.env` disabled and only `DATABASE_URL` set, construct `Settings` and read the single validation error.

## 18.4 Debugging recipes

| Symptom | First check | Then |
|---|---|---|
| No alerts at all | Is `HEALTH_MONITOR_ENABLED` true? Is there an **active simulation run**? | Is telemetry newer than the newest snapshot and older than 60 s? |
| Alerts but no score change | Is the rating provisional? | Check `context_json.provisional` and `data_sufficiency` |
| Score stuck at 80 on a healthy vehicle | Two rapid-rise findings (20 points) | See L1 |
| Alert never resolves | Was the latest evaluation definitive? | Provisional passes never resolve |
| Agent returns no diagnosis | Was there a health snapshot? | No context means canned reasoning, not an LLM call |
| RAG returns 503 | `RAG_ENABLED`? pgvector installed? | `/health/db` and `/rag/health` |
| SSE silent | Backend stream reachable with the bearer token? | Proxy route drops `interval_seconds` |

---

# 19. Summary

## 19.1 What this system is

A single-tenant digital-twin platform that ingests vehicle telemetry over MQTT, persists it in PostgreSQL, evaluates it with a deterministic 14-rule engine, maintains immutable health snapshots, manages an alert lifecycle with an audit trail, and explains conditions with a grounded LLM agent backed by a pgvector RAG corpus. It exposes a 51-operation FastAPI surface and an 18-route Next.js frontend with live SSE and a printable incident report.

## 19.2 What is genuinely strong

- **Determinism with honest uncertainty.** The detector never guesses: it distinguishes sufficient from insufficient data and marks provisional ratings.
- **Separation of detection and explanation.** Severity and confidence are clamped to engine output; ungroundable LLM evidence is deleted.
- **Provenance everywhere.** Findings carry metric, threshold, observed value and window; alerts carry a snapshot id and run id; windows declare whether they were recorded, snapshotted or derived.
- **Immutable history.** Telemetry and snapshots are append-only; alert evidence survives recurrence.
- **Observable pipelines.** Workflow events, SSE and derived state make the system inspectable without a debugger.

## 19.3 What is not true (and must not be claimed)

- Thresholds are **not** vehicle-specific and **not** manufacturer-approved.
- Alert precision is **not** demonstrated in any real-world sense. The committed synthetic measurements are **0.333** (pipeline harness) and **0.40** (recovery sub-harness); the 1.00 steady-view score in `synthetic-scenarios-v2` depends on a post-hoc label projection, not on the alerts the system actually raised.
- The incident report's operating conditions and diagnosis sections are **broken or templated**.
- CI does **not** run the test suite, and the documented Docker stack does **not** start unmodified.
- Three of nine detectors have **never** been shown to fire correctly.

## 19.4 Final assessment

| Dimension | Rating | Basis |
|---|---|---|
| Architecture and separation of concerns | Strong | Clear layers, deterministic core, bounded cost |
| Code quality and consistency | Strong | Consistent patterns, extensive comments, 858 backend tests |
| Operational readiness | Weak | Broken CI/compose path, no retention, no TLS, single-instance assumptions |
| Detection quality | Weak as a diagnostic tool, adequate as a demonstration | Measured precision 0.333; warm-up false positives |
| Vehicle specificity | Absent | Generic thresholds only; free-text engine label |
| Honesty of presentation | Good on scope, stale on detail | Strong, repeated "project-defined, not manufacturer-validated" disclaimers; but README/docs carry stale counts and a `tasks/` reference that does not exist |

The system is best understood as a **well-engineered, honest prototype of a telemetry-to-explanation pipeline** whose detection layer needs warm-up handling, per-vehicle thresholds and real-world validation before any claim of diagnostic utility. Its most valuable property is that it is *legible*: every decision it makes can be traced, reproduced and challenged — which is exactly what a digital twin needs before it can be trusted.

