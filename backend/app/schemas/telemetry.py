from datetime import datetime
from typing import Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

#: Widest window the chart-series endpoint aggregates in one request, so a
#: single call can never scan an unbounded history.
MAX_SERIES_WINDOW_DAYS = 7
#: Hard ceiling for ``max_points`` — no series response can exceed it.
MAX_SERIES_POINTS = 500
#: Point budget used when the client does not choose one.
DEFAULT_SERIES_POINTS = 300


class TelemetryCreate(BaseModel):
    """A single raw telemetry sample submitted for a vehicle."""

    model_config = ConfigDict(extra="forbid")

    timestamp: datetime
    rpm: float | None = Field(default=None, ge=0)
    speed: float | None = Field(default=None, ge=0)
    engine_load: float | None = Field(default=None, ge=0, le=100)
    coolant_temperature: float | None = Field(default=None, ge=-60, le=200)
    oil_temperature: float | None = Field(default=None, ge=-60, le=200)
    battery_voltage: float | None = Field(default=None, ge=0, le=40)
    fuel_level: float | None = Field(default=None, ge=0, le=100)
    intake_air_temperature: float | None = Field(default=None, ge=-60, le=120)
    throttle_position: float | None = Field(default=None, ge=0, le=100)
    engine_runtime: float | None = Field(default=None, ge=0)
    odometer: float | None = Field(default=None, ge=0)
    raw_payload: dict[str, Any] | None = None
    source_event_id: str | None = Field(default=None, min_length=1, max_length=64)
    # Client-declared simulator-run provenance (optional). When absent the row
    # is persisted with NULL: the backend never invents a run identity.
    simulation_run_id: UUID | None = None


class TelemetryResponse(BaseModel):
    id: UUID
    vehicle_id: UUID
    timestamp: datetime
    rpm: float | None
    speed: float | None
    engine_load: float | None
    coolant_temperature: float | None
    oil_temperature: float | None
    battery_voltage: float | None
    fuel_level: float | None
    intake_air_temperature: float | None
    throttle_position: float | None
    engine_runtime: float | None
    odometer: float | None
    raw_payload: dict[str, Any] | None
    source_event_id: str | None
    simulation_run_id: UUID | None
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class TelemetrySeriesParams(BaseModel):
    """Query parameters for the bounded chart-series endpoint.

    Both bounds are required and must be timezone-aware (naive input is
    rejected, mirroring ``HistoricalAnalyticsParams``); the window must run
    forward and stay within ``MAX_SERIES_WINDOW_DAYS``. ``max_points`` is the
    explicit budget that bounds how many bucketed points one response may
    contain.
    """

    start_time: datetime
    end_time: datetime
    max_points: int = Field(
        default=DEFAULT_SERIES_POINTS, ge=1, le=MAX_SERIES_POINTS
    )

    @field_validator("start_time", "end_time")
    @classmethod
    def _validate_aware(cls, value: datetime) -> datetime:
        if value.tzinfo is None:
            raise ValueError("start_time/end_time must be timezone-aware")
        return value

    @model_validator(mode="after")
    def _validate_window(self) -> TelemetrySeriesParams:
        if self.end_time <= self.start_time:
            raise ValueError("end_time must be after start_time")
        span_days = (self.end_time - self.start_time).total_seconds() / 86400.0
        if span_days > MAX_SERIES_WINDOW_DAYS:
            raise ValueError(f"window must not exceed {MAX_SERIES_WINDOW_DAYS} days")
        return self


class TelemetrySeriesPoint(BaseModel):
    """One chart bucket: real readings from that slice of the window.

    ``timestamp`` is the bucket start (UTC, aligned to the requested window)
    and ``sample_count`` is how many persisted rows fell inside the bucket.
    An empty bucket carries ``sample_count: 0`` and null metric values — a
    gap in the data is reported as a gap, never as an invented reading.
    """

    timestamp: datetime
    sample_count: int = Field(ge=0)
    rpm: float | None = None
    speed: float | None = None
    engine_load: float | None = None
    coolant_temperature: float | None = None
    oil_temperature: float | None = None
    battery_voltage: float | None = None
    fuel_level: float | None = None
    intake_air_temperature: float | None = None
    throttle_position: float | None = None
    engine_runtime: float | None = None
    odometer: float | None = None


class TelemetrySeriesResponse(BaseModel):
    """Bounded, chronological chart series covering one explicit window.

    ``points`` always tile ``[start_time, end_time]`` in order with at most
    ``max_points`` entries, independently of the paginated list endpoint: the
    chart shows the whole selected window regardless of which table page is
    open.
    """

    vehicle_id: UUID
    start_time: datetime
    end_time: datetime
    bucket_seconds: int = Field(ge=1)
    max_points: int = Field(ge=1)
    point_count: int = Field(ge=0)
    points: list[TelemetrySeriesPoint]
