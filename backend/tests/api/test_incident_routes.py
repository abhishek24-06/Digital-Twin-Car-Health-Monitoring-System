"""Backend tests for the incident-report context endpoint.

Covers owner/vehicle association, resource-level authorization, owner-PII
gating, combustion-engine applicability and telemetry freshness — all against
the designated test database, never production.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import httpx

from tests.conftest import unique_vin

INCIDENT_BASE = "/api/v1/vehicles/{vehicle_id}/incident-context"


async def test_owner_sees_their_own_identity(
    auth_client: httpx.AsyncClient, auth_user: dict, sample_vehicle: dict
) -> None:
    response = await auth_client.get(INCIDENT_BASE.format(vehicle_id=sample_vehicle["id"]))
    assert response.status_code == 200, response.text
    body = response.json()

    assert body["vehicle"]["id"] == sample_vehicle["id"]
    assert body["vehicle"]["display_name"] == "Toyota Camry"
    assert body["vehicle"]["make"] == "Toyota"
    assert body["vehicle"]["model"] == "Camry"
    assert body["vehicle"]["year"] == 2024
    # The VIN is identifying data the owner may see.
    assert body["vehicle"]["vin"] == sample_vehicle["vin"]
    assert body["viewer_can_see_identity"] is True

    # The owner shown is the *recorded* owner, not merely "whoever is signed in".
    assert body["owner"]["user_id"] == auth_user["id"]
    assert body["owner"]["full_name"] == auth_user["full_name"]
    assert body["owner"]["email"] == auth_user["email"]


async def test_admin_sees_owner_identity_for_any_vehicle(
    auth_client: httpx.AsyncClient,
    admin_client: httpx.AsyncClient,
    auth_user: dict,
    sample_vehicle: dict,
) -> None:
    response = await admin_client.get(INCIDENT_BASE.format(vehicle_id=sample_vehicle["id"]))
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["viewer_can_see_identity"] is True
    assert body["owner"]["email"] == auth_user["email"]
    assert body["vehicle"]["vin"] == sample_vehicle["vin"]


async def test_other_user_cannot_address_the_vehicle(
    other_user_client: httpx.AsyncClient, sample_vehicle: dict
) -> None:
    # Cross-vehicle access is a 404, never a leak of owner PII.
    response = await other_user_client.get(INCIDENT_BASE.format(vehicle_id=sample_vehicle["id"]))
    assert response.status_code == 404


async def test_unknown_vehicle_is_404(auth_client: httpx.AsyncClient) -> None:
    response = await auth_client.get(INCIDENT_BASE.format(vehicle_id=uuid4()))
    assert response.status_code == 404


async def test_unauthenticated_is_401(client: httpx.AsyncClient, sample_vehicle: dict) -> None:
    response = await client.get(INCIDENT_BASE.format(vehicle_id=sample_vehicle["id"]))
    assert response.status_code == 401


async def test_combustion_engine_flag_matches_engine_description(
    auth_client: httpx.AsyncClient,
) -> None:
    petrol = await auth_client.post(
        "/api/v1/vehicles",
        json={
            "vin": unique_vin(),
            "make": "Ford",
            "model": "Focus",
            "year": 2022,
            "engine_type": "2.0L Petrol",
        },
    )
    assert petrol.status_code == 201, petrol.text
    petrol_body = (
        await auth_client.get(INCIDENT_BASE.format(vehicle_id=petrol.json()["id"]))
    ).json()
    assert petrol_body["vehicle"]["combustion_engine"] is True

    electric = await auth_client.post(
        "/api/v1/vehicles",
        json={
            "vin": unique_vin(),
            "make": "Kia",
            "model": "EV6",
            "year": 2023,
            "engine_type": "Electric",
        },
    )
    assert electric.status_code == 201, electric.text
    electric_body = (
        await auth_client.get(INCIDENT_BASE.format(vehicle_id=electric.json()["id"]))
    ).json()
    assert electric_body["vehicle"]["combustion_engine"] is False


async def test_missing_engine_type_is_not_combustion(auth_client: httpx.AsyncClient) -> None:
    response = await auth_client.post(
        "/api/v1/vehicles",
        json={"vin": unique_vin(), "make": "Kia", "model": "EV6", "year": 2023},
    )
    assert response.status_code == 201, response.text
    body = (await auth_client.get(INCIDENT_BASE.format(vehicle_id=response.json()["id"]))).json()
    assert body["vehicle"]["engine_type"] is None
    assert body["vehicle"]["combustion_engine"] is False


async def test_telemetry_freshness_is_reported_when_samples_exist(
    auth_client: httpx.AsyncClient, sample_vehicle: dict
) -> None:
    vehicle_id = sample_vehicle["id"]
    # No samples yet: freshness is honestly null, not fabricated.
    empty = (await auth_client.get(INCIDENT_BASE.format(vehicle_id=vehicle_id))).json()
    assert empty["telemetry"]["last_telemetry_at"] is None

    stamp = datetime.now(UTC) - timedelta(minutes=1)
    ingest = await auth_client.post(
        f"/api/v1/vehicles/{vehicle_id}/telemetry",
        json={"timestamp": stamp.isoformat(), "coolant_temperature": 90.0},
    )
    assert ingest.status_code == 201, ingest.text

    fresh = (await auth_client.get(INCIDENT_BASE.format(vehicle_id=vehicle_id))).json()
    assert fresh["telemetry"]["last_telemetry_at"] is not None
    # The response also carries a generated-at timestamp.
    assert fresh["generated_at"] is not None
