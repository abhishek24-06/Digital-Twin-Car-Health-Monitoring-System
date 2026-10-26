"""Service-level tests for the incident-report read model.

The route can only be reached by an owner or an admin today, so the
"authorized viewer who is neither" gate is impossible to exercise over HTTP.
These tests call the service directly and neutralize the *access* check to
prove the *PII* gate independently: an authorized viewer who is not the owner
and not an admin still receives no owner PII, and the VIN is withheld.
"""

from __future__ import annotations

from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.models.user import ROLE_ADMIN, ROLE_USER, User
from app.models.vehicle import Vehicle
from app.repositories.telemetry_repository import TelemetryRepository
from app.repositories.user_repository import UserRepository
from app.repositories.vehicle_repository import VehicleRepository
from app.services import incident_service as incident_module
from app.services.incident_service import IncidentService
from tests.conftest import unique_vin


@pytest_asyncio.fixture
async def session(session_factory: async_sessionmaker[AsyncSession], clean_db) -> AsyncSession:
    async with session_factory() as s:
        yield s


def _service(session: AsyncSession) -> IncidentService:
    return IncidentService(
        session=session,
        vehicle_repository=VehicleRepository(session),
        telemetry_repository=TelemetryRepository(session),
        user_repository=UserRepository(session),
    )


async def _create_user(session: AsyncSession, *, role: str = ROLE_USER) -> User:
    user = User(
        email=f"incident.{uuid4().hex[:8]}@example.com",
        password_hash="not-used",
        role=role,
        full_name="Incident Owner",
        is_active=True,
    )
    session.add(user)
    await session.commit()
    await session.refresh(user)
    return user


async def _create_vehicle(
    session: AsyncSession, owner_id: UUID | None, *, engine_type: str | None = "2.5L Petrol"
) -> Vehicle:
    vehicle = Vehicle(
        vin=unique_vin(),
        make="Toyota",
        model="Camry",
        year=2024,
        engine_type=engine_type,
        owner_user_id=owner_id,
    )
    session.add(vehicle)
    await session.commit()
    await session.refresh(vehicle)
    return vehicle


@pytest.fixture
def bypass_access(monkeypatch: pytest.MonkeyPatch) -> None:
    """Skip the *access* check so only the *PII* gate is exercised."""

    async def _allow(*_args, **_kwargs) -> None:
        return None

    monkeypatch.setattr(incident_module, "ensure_vehicle_access", _allow)


async def test_non_owner_authorized_viewer_gets_no_pii(
    session: AsyncSession, bypass_access: None
) -> None:
    owner = await _create_user(session)
    stranger = await _create_user(session)
    vehicle = await _create_vehicle(session, owner.id)

    context = await _service(session).get_context_for_user(vehicle.id, stranger)

    assert context.viewer_can_see_identity is False
    assert context.owner is None
    assert context.vehicle.vin is None
    # Vehicle identity (non-PII) is still present.
    assert context.vehicle.display_name == "Toyota Camry"
    assert context.vehicle.make == "Toyota"


async def test_owner_sees_pii_without_admin_role(
    session: AsyncSession, bypass_access: None
) -> None:
    owner = await _create_user(session)
    vehicle = await _create_vehicle(session, owner.id)

    context = await _service(session).get_context_for_user(vehicle.id, owner)

    assert context.viewer_can_see_identity is True
    assert context.owner is not None
    assert context.owner.user_id == owner.id
    assert context.owner.email == owner.email
    assert context.vehicle.vin == vehicle.vin


async def test_admin_sees_pii_for_another_users_vehicle(
    session: AsyncSession, bypass_access: None
) -> None:
    owner = await _create_user(session)
    admin = await _create_user(session, role=ROLE_ADMIN)
    vehicle = await _create_vehicle(session, owner.id)

    context = await _service(session).get_context_for_user(vehicle.id, admin)

    assert context.viewer_can_see_identity is True
    assert context.owner is not None
    assert context.owner.email == owner.email


async def test_vehicle_without_owner_reports_no_owner(
    session: AsyncSession, bypass_access: None
) -> None:
    admin = await _create_user(session, role=ROLE_ADMIN)
    vehicle = await _create_vehicle(session, None)

    context = await _service(session).get_context_for_user(vehicle.id, admin)

    # Even a viewer allowed to see PII gets no owner when there is genuinely none.
    assert context.owner is None
    assert context.vehicle.vin == vehicle.vin


async def test_electric_engine_is_not_combustion(
    session: AsyncSession, bypass_access: None
) -> None:
    owner = await _create_user(session)
    vehicle = await _create_vehicle(session, owner.id, engine_type="Electric")

    context = await _service(session).get_context_for_user(vehicle.id, owner)

    assert context.vehicle.combustion_engine is False
