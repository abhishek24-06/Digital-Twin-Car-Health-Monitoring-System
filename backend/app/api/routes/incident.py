"""Vehicle health incident report endpoints.

One composited, read-only endpoint backs the incident report's owner & vehicle
section. The alert itself, its evidence and its audit history continue to come
from the existing alert routes, and telemetry continues to come from the bounded
series endpoint — this endpoint exists only because owner identity is not (and
must not be) exposed on the general vehicle resource.

Authorization is enforced below the router in :class:`IncidentService`: a caller
who cannot address the vehicle gets a 404, and owner PII is returned only when
the caller is the owner themself or an administrator.
"""

from __future__ import annotations

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends

from app.dependencies.auth import get_current_user
from app.dependencies.database import get_incident_service
from app.models.user import User
from app.schemas.incident import IncidentContextResponse
from app.services.incident_service import IncidentService

router = APIRouter()


@router.get(
    "/{vehicle_id}/incident-context",
    response_model=IncidentContextResponse,
    summary="Authorized vehicle + owner identity for an incident report",
    description=(
        "The vehicle's stored identity plus its authorized owner. Owner name and "
        "email (and the VIN) are returned only to the owner themself or an "
        "administrator; every other authorized viewer gets vehicle identity "
        "without personal data. Unknown or unowned vehicles are a 404."
    ),
)
async def get_incident_context(
    vehicle_id: UUID,
    incident_service: Annotated[IncidentService, Depends(get_incident_service)],
    user: Annotated[User, Depends(get_current_user)],
) -> IncidentContextResponse:
    return await incident_service.get_context_for_user(vehicle_id, user)
