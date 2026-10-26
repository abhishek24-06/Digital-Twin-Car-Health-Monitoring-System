"""Vehicle health incident report read model.

Composes the authorized owner + vehicle identity and bounded telemetry
availability for one incident, without duplicating data the platform already
stores. Nothing here is derived from the caller's own identity: the owner shown
is the vehicle's recorded owner, never "whoever is signed in".

Authorization mirrors ``vehicle_access``: a non-admin caller may only address
their own vehicle (unknown/unowned → 404). Owner PII is additionally gated —
only the owner themself or an administrator sees the owner's name and email;
any other authorized viewer (there are none today, but the rule is explicit)
gets the vehicle identity without PII. The VIN follows the same gate.
"""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.exceptions import NotFoundError
from app.models.user import ROLE_ADMIN, User
from app.models.vehicle import Vehicle
from app.repositories.telemetry_repository import TelemetryRepository
from app.repositories.user_repository import UserRepository
from app.repositories.vehicle_repository import VehicleRepository
from app.schemas.incident import (
    COMBUSTION_ENGINE_KEYWORDS,
    IncidentContextResponse,
    IncidentOwner,
    IncidentTelemetryMeta,
    IncidentVehicle,
)
from app.services.vehicle_access import ensure_vehicle_access


def _is_combustion(engine_type: str | None) -> bool:
    """Whether a free-text engine description names a combustion engine.

    The platform stores engine type as an arbitrary label ("2.5L Petrol",
    "Electric", …), so this matches by keyword rather than exact equality.
    An unknown or empty label is treated as *not* combustion: combustion-only
    conditions are never shown unless the vehicle is positively identified as
    having a combustion engine.
    """
    if not engine_type:
        return False
    normalized = engine_type.strip().lower()
    return any(keyword in normalized for keyword in COMBUSTION_ENGINE_KEYWORDS)


class IncidentService:
    """Read-only composition for the incident report."""

    def __init__(
        self,
        session: AsyncSession,
        vehicle_repository: VehicleRepository,
        telemetry_repository: TelemetryRepository,
        user_repository: UserRepository,
    ) -> None:
        self._session = session
        self._vehicle_repository = vehicle_repository
        self._telemetry_repository = telemetry_repository
        self._user_repository = user_repository

    async def get_context_for_user(
        self,
        vehicle_id: UUID,
        user: User,
    ) -> IncidentContextResponse:
        """Authorized incident context: vehicle, owner (gated) and telemetry meta."""
        # Ownership (or admin bypass) is enforced below the router; unknown or
        # unowned vehicles surface as a 404, never a leak.
        await ensure_vehicle_access(self._vehicle_repository, vehicle_id, user)
        vehicle = await self._vehicle_repository.get_by_id(vehicle_id)
        if vehicle is None:  # pragma: no cover - ensure_vehicle_access already checked
            raise NotFoundError("Vehicle")

        is_admin = user.role == ROLE_ADMIN
        owner_user_id = vehicle.owner_user_id
        viewer_is_owner = owner_user_id is not None and owner_user_id == user.id
        can_see_identity = is_admin or viewer_is_owner

        owner = await self._resolve_owner(vehicle, can_see_identity)

        # Freshness comes from a single indexed aggregate, not a history scan.
        latest = await self._telemetry_repository.get_latest_timestamps([vehicle_id])
        last_telemetry_at = latest.get(vehicle_id)

        return IncidentContextResponse(
            vehicle=IncidentVehicle(
                id=vehicle.id,
                make=vehicle.make,
                model=vehicle.model,
                year=vehicle.year,
                display_name=f"{vehicle.make} {vehicle.model}".strip(),
                engine_type=vehicle.engine_type,
                combustion_engine=_is_combustion(vehicle.engine_type),
                vin=vehicle.vin if can_see_identity else None,
                source_type=vehicle.source_type,
                status=vehicle.status,
            ),
            owner=owner,
            telemetry=IncidentTelemetryMeta(last_telemetry_at=last_telemetry_at),
            viewer_can_see_identity=can_see_identity,
            generated_at=datetime.now(UTC),
        )

    async def _resolve_owner(
        self, vehicle: Vehicle, can_see_identity: bool
    ) -> IncidentOwner | None:
        """The vehicle's recorded owner, only when the viewer may see PII."""
        if not can_see_identity or vehicle.owner_user_id is None:
            return None
        owner_user = await self._user_repository.get_by_id(vehicle.owner_user_id)
        if owner_user is None:
            # An owner account may have been deleted (owner_user_id is SET NULL
            # on delete, but be defensive): report no owner rather than invent one.
            return None
        return IncidentOwner(
            user_id=owner_user.id,
            full_name=owner_user.full_name,
            email=owner_user.email,
        )
