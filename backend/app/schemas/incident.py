"""API schemas for the vehicle health incident report.

The incident report is a *read model* composed from records the platform
already owns — the vehicle, its authorized owner, the alert and its audit
trail, and bounded telemetry metadata. Nothing here is generated: a field is
present when an authoritative record backs it, and ``None`` when it is not.

Privacy is enforced in the service, not here: ``owner`` is only populated for a
caller who is the owner themself or an administrator, so an unauthorized viewer
never receives PII at all (rather than receiving it and being trusted to hide
it).
"""

from __future__ import annotations

from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

#: Vehicle types the platform treats as having a combustion engine. Free-text
#: engine descriptions are matched by keyword ("2.5L Petrol", "diesel", …), so
#: combustion-only operating conditions are neither shown for an electric
#: vehicle nor hidden from a combustion one.
COMBUSTION_ENGINE_KEYWORDS: tuple[str, ...] = ("petrol", "gasoline", "diesel", "hybrid")


class IncidentOwner(BaseModel):
    """The authorized owner identity for an incident report.

    Every field is optional: an account may have no display name, and fields the
    viewer is not authorized to see are omitted by the service entirely.
    """

    user_id: UUID
    full_name: str | None = None
    email: str | None = None

    model_config = ConfigDict(from_attributes=True)


class IncidentVehicle(BaseModel):
    """Vehicle identity as stored, independent of any owner PII."""

    id: UUID
    make: str
    model: str
    year: int
    display_name: str
    engine_type: str | None = None
    #: True when the vehicle's engine type is one the platform models as
    #: combustion (see ``COMBUSTION_ENGINE_TYPES``). The frontend uses this to
    #: decide whether combustion-only operating conditions apply.
    combustion_engine: bool
    #: The VIN is only included for a viewer authorized to see the vehicle's
    #: identifying data (owner or admin).
    vin: str | None = None
    source_type: str
    status: str


class IncidentTelemetryMeta(BaseModel):
    """Bounded telemetry availability metadata for the incident window.

    Deliberately small: the report never embeds raw telemetry history. It states
    only the analysis window the alert recorded, how many samples backed it, and
    when the newest sample for the vehicle landed (freshness).
    """

    window_start: datetime | None = None
    window_end: datetime | None = None
    sample_count: int | None = None
    last_telemetry_at: datetime | None = None

    model_config = ConfigDict(from_attributes=True)


class IncidentContextResponse(BaseModel):
    """Everything the incident report needs about the vehicle and its owner.

    One composited response so the report never issues a per-section query
    storm; the alert, its evidence and its audit history continue to come from
    the existing alert endpoints.
    """

    vehicle: IncidentVehicle
    #: Present only for an owner-self or admin viewer; omitted otherwise.
    owner: IncidentOwner | None = None
    telemetry: IncidentTelemetryMeta
    #: Whether the requesting user is authorized to see the vehicle's
    #: identifying data (VIN). Mirrors the owner-PII rule so the UI can render an
    #: honest "restricted" label rather than an empty one.
    viewer_can_see_identity: bool
    generated_at: datetime


class IncidentNoteRequest(BaseModel):
    """Operator note persisted through the existing alert lifecycle actions."""

    note: str | None = Field(default=None, max_length=2000)
