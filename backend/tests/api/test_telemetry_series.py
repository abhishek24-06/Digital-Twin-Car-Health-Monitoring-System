"""Chart-series endpoint: bounded windows, bucketing and honest values.

Covers the regression surface of ``GET /vehicles/{id}/telemetry/series``:
a bounded dataset that still represents the whole selected window, exact
window filtering, chronological points, aggregation that preserves
timestamps and real readings (spikes kept, nothing averaged or invented),
the edge cases around sparse/identical/empty data, and the shared
auth/validation contract of the telemetry routes.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from uuid import UUID

import httpx

from app.models.telemetry import TelemetryRecord
from app.repositories.telemetry_repository import TelemetryRepository

SPAN = timedelta(minutes=10)
SERIES_PATH = "/api/v1/vehicles/{vehicle_id}/telemetry/series"


def bounds() -> tuple[datetime, datetime]:
    """A whole-second 10-minute window ending now."""
    end = datetime.now(UTC).replace(microsecond=0)
    return end - SPAN, end


async def seed(
    session_factory,
    vehicle_id: str,
    samples: list[tuple[datetime, dict[str, float]]],
) -> None:
    """Persist samples in one bulk write so tests stay fast and exact."""
    async with session_factory() as session:
        records = [
            TelemetryRecord(
                id=uuid.uuid4(), vehicle_id=UUID(vehicle_id), timestamp=ts, **values
            )
            for ts, values in samples
        ]
        await TelemetryRepository(session).insert_many(records)
        await session.commit()


def timestamps_every(
    interval_seconds: int, start: datetime, end: datetime
) -> list[datetime]:
    stamps: list[datetime] = []
    current = start
    while current <= end:
        stamps.append(current)
        current += timedelta(seconds=interval_seconds)
    return stamps


async def get_series(
    client: httpx.AsyncClient,
    vehicle_id: str,
    start: datetime,
    end: datetime,
    **query: object,
) -> httpx.Response:
    return await client.get(
        SERIES_PATH.format(vehicle_id=vehicle_id),
        params={
            "start_time": start.isoformat(),
            "end_time": end.isoformat(),
            **query,
        },
    )


# --------------------------------------------------------------------------- #
# Auth and validation contract                                                #
# --------------------------------------------------------------------------- #


async def test_series_requires_auth(
    client: httpx.AsyncClient, sample_vehicle: dict
) -> None:
    start, end = bounds()

    response = await get_series(client, sample_vehicle["id"], start, end)

    assert response.status_code == 401


async def test_cross_user_series_denied(
    other_user_client: httpx.AsyncClient, sample_vehicle: dict
) -> None:
    """A non-owner gets 404 for another user's chart data, same as the list."""
    start, end = bounds()

    response = await get_series(other_user_client, sample_vehicle["id"], start, end)

    assert response.status_code == 404


async def test_series_unknown_vehicle(auth_client: httpx.AsyncClient) -> None:
    start, end = bounds()

    response = await get_series(auth_client, str(uuid.uuid4()), start, end)

    assert response.status_code == 404


async def test_series_rejects_naive_window(
    auth_client: httpx.AsyncClient, sample_vehicle: dict
) -> None:
    start, end = bounds()

    response = await auth_client.get(
        SERIES_PATH.format(vehicle_id=sample_vehicle["id"]),
        params={
            "start_time": start.replace(tzinfo=None).isoformat(),
            "end_time": end.isoformat(),
        },
    )

    assert response.status_code == 422


async def test_series_rejects_reversed_window(
    auth_client: httpx.AsyncClient, sample_vehicle: dict
) -> None:
    start, end = bounds()

    response = await get_series(auth_client, sample_vehicle["id"], end, start)

    assert response.status_code == 422


async def test_series_rejects_window_wider_than_the_cap(
    auth_client: httpx.AsyncClient, sample_vehicle: dict
) -> None:
    end = datetime.now(UTC)
    start = end - timedelta(days=8)

    response = await get_series(auth_client, sample_vehicle["id"], start, end)

    assert response.status_code == 422


async def test_series_rejects_max_points_outside_bounds(
    auth_client: httpx.AsyncClient, sample_vehicle: dict
) -> None:
    start, end = bounds()

    too_small = await get_series(
        auth_client, sample_vehicle["id"], start, end, max_points=0
    )
    too_large = await get_series(
        auth_client, sample_vehicle["id"], start, end, max_points=501
    )

    assert too_small.status_code == 422
    assert too_large.status_code == 422


# --------------------------------------------------------------------------- #
# Bounded, full-window, chronological output                                  #
# --------------------------------------------------------------------------- #


async def test_series_covers_full_window_bounded_and_chronological(
    auth_client: httpx.AsyncClient, sample_vehicle: dict, session_factory
) -> None:
    """The default budget bounds the points yet the series spans the window."""
    start, end = bounds()
    stamps = timestamps_every(1, start, end)  # 601 rows at a 1 Hz ingest rate
    await seed(
        session_factory,
        sample_vehicle["id"],
        [(ts, {"rpm": 1500.0, "speed": 60.0}) for ts in stamps],
    )

    response = await get_series(auth_client, sample_vehicle["id"], start, end)

    assert response.status_code == 200
    body = response.json()
    assert body["vehicle_id"] == sample_vehicle["id"]
    assert datetime.fromisoformat(body["start_time"]) == start
    assert datetime.fromisoformat(body["end_time"]) == end
    assert body["max_points"] == 300
    # 600 s / 300 points -> 2 s buckets, exactly the requested budget.
    assert body["bucket_seconds"] == 2
    assert body["point_count"] == 300
    assert len(body["points"]) == 300

    points = body["points"]
    moments = [datetime.fromisoformat(point["timestamp"]) for point in points]
    assert moments == sorted(moments)
    assert len(set(moments)) == len(moments)  # strictly increasing
    assert moments[0] == start
    assert (end - moments[-1]) <= timedelta(seconds=body["bucket_seconds"])
    # Every stored row is represented — including one stamped exactly at the
    # window's upper bound — while the payload stays bounded to the budget.
    assert sum(point["sample_count"] for point in points) == len(stamps)
    assert all(point["rpm"] == 1500.0 for point in points)
    assert all(point["speed"] == 60.0 for point in points)


async def test_series_honors_an_explicit_max_points_budget(
    auth_client: httpx.AsyncClient, sample_vehicle: dict, session_factory
) -> None:
    start, end = bounds()
    await seed(
        session_factory,
        sample_vehicle["id"],
        [(ts, {"rpm": 1000.0}) for ts in timestamps_every(5, start, end)],
    )

    response = await get_series(
        auth_client, sample_vehicle["id"], start, end, max_points=7
    )

    assert response.status_code == 200
    body = response.json()
    assert body["max_points"] == 7
    assert body["point_count"] <= 7
    assert body["point_count"] == 7
    assert body["bucket_seconds"] == 86  # ceil(600 / 7)


async def test_series_excludes_samples_outside_the_window(
    auth_client: httpx.AsyncClient, sample_vehicle: dict, session_factory
) -> None:
    start, end = bounds()
    outside = start - timedelta(hours=1), end + timedelta(hours=1)
    await seed(
        session_factory,
        sample_vehicle["id"],
        [
            (outside[0], {"rpm": 9999.0}),
            (outside[1], {"rpm": 9999.0}),
            (start + timedelta(seconds=30), {"rpm": 1200.0}),
            (start + timedelta(seconds=90), {"rpm": 1200.0}),
        ],
    )

    response = await get_series(auth_client, sample_vehicle["id"], start, end)

    assert response.status_code == 200
    points = response.json()["points"]
    assert sum(point["sample_count"] for point in points) == 2
    assert {point["rpm"] for point in points if point["sample_count"]} == {1200.0}
    assert all(point["rpm"] != 9999.0 for point in points)


async def test_series_points_stay_chronological_for_sparse_data(
    auth_client: httpx.AsyncClient, sample_vehicle: dict, session_factory
) -> None:
    """Fewer samples than buckets still yields an ordered, in-window grid."""
    start, end = bounds()
    samples = [
        (start + timedelta(seconds=30), {"rpm": 1000.0}),
        (start + timedelta(seconds=200), {"rpm": 2000.0}),
        (start + timedelta(seconds=450), {"rpm": 3000.0}),
    ]
    await seed(session_factory, sample_vehicle["id"], samples)

    response = await get_series(
        auth_client, sample_vehicle["id"], start, end, max_points=50
    )

    assert response.status_code == 200
    body = response.json()
    assert body["point_count"] == 50
    points = body["points"]
    moments = [datetime.fromisoformat(point["timestamp"]) for point in points]
    assert moments == sorted(moments) and len(set(moments)) == len(moments)
    assert moments[0] == start

    occupied = [point for point in points if point["sample_count"]]
    assert sum(point["sample_count"] for point in points) == 3
    assert len(occupied) == 3
    assert {point["rpm"] for point in occupied} == {1000.0, 2000.0, 3000.0}
    # Buckets without samples report a gap rather than a zero or a neighbour.
    empty = [point for point in points if point["sample_count"] == 0]
    assert len(empty) == 47
    assert all(point["rpm"] is None for point in empty)


# --------------------------------------------------------------------------- #
# Aggregation keeps real readings: spikes, transitions, honest gaps           #
# --------------------------------------------------------------------------- #


async def test_series_preserves_a_transient_spike(
    auth_client: httpx.AsyncClient, sample_vehicle: dict, session_factory
) -> None:
    """A one-sample spike survives bucketing at its real value."""
    start, end = bounds()
    samples = [(ts, {"rpm": 1000.0}) for ts in timestamps_every(10, start, end)]
    spike_at = start + timedelta(seconds=60)
    samples.append((spike_at, {"rpm": 7000.0}))
    await seed(session_factory, sample_vehicle["id"], samples)

    # 5 points over 600 s -> 120 s buckets, so the spike shares its bucket
    # with baseline readings and must not be averaged away.
    response = await get_series(
        auth_client, sample_vehicle["id"], start, end, max_points=5
    )

    assert response.status_code == 200
    points = response.json()["points"]
    rpms = {point["rpm"] for point in points}
    assert 7000.0 in rpms
    # Only real readings appear — no smoothed intermediate values.
    assert rpms <= {1000.0, 7000.0}


async def test_series_keeps_transitions_without_averaging(
    auth_client: httpx.AsyncClient, sample_vehicle: dict, session_factory
) -> None:
    """A step change inside a bucket lands on a real endpoint, not a mean."""
    start, end = bounds()
    step_at = start + timedelta(seconds=305)  # mid-bucket for 60 s buckets
    samples = [
        (ts, {"rpm": 1000.0 if ts < step_at else 5000.0})
        for ts in timestamps_every(10, start, end)
    ]
    await seed(session_factory, sample_vehicle["id"], samples)

    response = await get_series(
        auth_client, sample_vehicle["id"], start, end, max_points=10
    )

    assert response.status_code == 200
    points = response.json()["points"]
    rpms = [point["rpm"] for point in points]
    assert set(rpms) == {1000.0, 5000.0}  # never the 3000.0 average
    assert rpms[0] == 1000.0
    assert rpms[-1] == 5000.0


async def test_series_missing_readings_stay_null(
    auth_client: httpx.AsyncClient, sample_vehicle: dict, session_factory
) -> None:
    """A metric nobody published is null in every bucket — never 0."""
    start, end = bounds()
    await seed(
        session_factory,
        sample_vehicle["id"],
        [(ts, {"rpm": 2200.0}) for ts in timestamps_every(60, start, end)],
    )

    response = await get_series(auth_client, sample_vehicle["id"], start, end)

    assert response.status_code == 200
    points = response.json()["points"]
    assert all(point["speed"] is None for point in points)
    occupied = [point for point in points if point["sample_count"]]
    assert occupied and all(point["rpm"] == 2200.0 for point in occupied)
    # Empty buckets must not fabricate a 0 rpm either.
    for point in points:
        if point["sample_count"] == 0:
            assert point["rpm"] is None


async def test_series_empty_window_returns_an_honest_null_grid(
    auth_client: httpx.AsyncClient, sample_vehicle: dict
) -> None:
    """No data still tiles the window with count-0, all-null points."""
    start, end = bounds()

    response = await get_series(
        auth_client, sample_vehicle["id"], start, end, max_points=50
    )

    assert response.status_code == 200
    body = response.json()
    assert body["point_count"] == 50
    points = body["points"]
    moments = [datetime.fromisoformat(point["timestamp"]) for point in points]
    assert moments[0] == start
    assert moments == sorted(moments) and len(set(moments)) == len(moments)
    assert moments[-1] < end
    metric_keys = set(points[0]) - {"timestamp", "sample_count"}
    for point in points:
        assert point["sample_count"] == 0
        assert all(point[key] is None for key in metric_keys)


async def test_series_identical_timestamps_do_not_break_the_grid(
    auth_client: httpx.AsyncClient, sample_vehicle: dict, session_factory
) -> None:
    """Rows sharing one timestamp all count, and points stay ordered."""
    start, _end = bounds()
    shared = start + timedelta(seconds=5)
    await seed(
        session_factory,
        sample_vehicle["id"],
        [(shared, {"rpm": float(rpm)}) for rpm in (1000, 2000, 3000, 4000, 5000)],
    )

    response = await get_series(
        auth_client, sample_vehicle["id"], start, start + SPAN, max_points=10
    )

    assert response.status_code == 200
    points = response.json()["points"]
    assert sum(point["sample_count"] for point in points) == 5
    moments = [datetime.fromisoformat(point["timestamp"]) for point in points]
    assert moments == sorted(moments) and len(set(moments)) == len(moments)
    first_bucket = points[0]
    assert first_bucket["sample_count"] == 5
    assert first_bucket["rpm"] in {1000.0, 2000.0, 3000.0, 4000.0, 5000.0}
