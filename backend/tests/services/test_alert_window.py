"""Resolution of the bounded analysis window an alert may be charted over."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from app.services.alert_window import (
    MAX_ALERT_WINDOW_MINUTES,
    WINDOW_SOURCE_DERIVED,
    WINDOW_SOURCE_RECORDED,
    WINDOW_SOURCE_SNAPSHOT,
    resolve_analysis_window,
)

NOW = datetime(2026, 10, 21, 8, 41, 8, tzinfo=UTC)


def _iso(value: datetime) -> str:
    return value.isoformat()


def test_recorded_window_is_preferred() -> None:
    start = NOW - timedelta(minutes=15)
    window = resolve_analysis_window(
        evidence={
            "window_start": _iso(start),
            "window_end": _iso(NOW),
        },
        snapshot_window=(start, NOW),
        detected_at=NOW,
        derived_minutes=15.0,
    )
    assert window is not None
    assert window.source == WINDOW_SOURCE_RECORDED
    assert window.derived is False
    assert window.start == start
    assert window.end == NOW


def test_snapshot_window_is_used_when_the_finding_has_none() -> None:
    start = NOW - timedelta(minutes=5)
    window = resolve_analysis_window(
        evidence={"metric": "coolant_temperature", "evidence": {"sample_count": 632}},
        snapshot_window=(start, NOW),
        detected_at=NOW,
        derived_minutes=15.0,
    )
    assert window is not None
    assert window.source == WINDOW_SOURCE_SNAPSHOT
    assert window.derived is False
    assert window.start == start


def test_derived_window_is_used_when_nothing_was_recorded() -> None:
    window = resolve_analysis_window(
        evidence={"metric": "coolant_temperature"},
        snapshot_window=None,
        detected_at=NOW,
        derived_minutes=15.0,
    )
    assert window is not None
    assert window.source == WINDOW_SOURCE_DERIVED
    assert window.derived is True
    assert window.end == NOW
    assert window.start == NOW - timedelta(minutes=15)
    assert window.minutes == 15.0


def test_derived_window_is_explicitly_labelled_as_derived() -> None:
    window = resolve_analysis_window(
        evidence=None,
        detected_at=NOW,
        derived_minutes=15.0,
    )
    assert window is not None
    assert "Derived window" in window.describe()


def test_no_window_when_the_source_data_is_insufficient() -> None:
    assert (
        resolve_analysis_window(
            evidence=None,
            snapshot_window=None,
            detected_at=None,
            derived_minutes=15.0,
        )
        is None
    )


def test_reversed_recorded_window_is_rejected_and_falls_through() -> None:
    start = NOW - timedelta(minutes=15)
    snapshot_start = NOW - timedelta(minutes=5)
    window = resolve_analysis_window(
        evidence={"window_start": _iso(NOW), "window_end": _iso(start)},
        snapshot_window=(snapshot_start, NOW),
        detected_at=NOW,
        derived_minutes=15.0,
    )
    assert window is not None
    assert window.source == WINDOW_SOURCE_SNAPSHOT


def test_window_with_zero_length_is_rejected() -> None:
    window = resolve_analysis_window(
        evidence={"window_start": _iso(NOW), "window_end": _iso(NOW)},
        detected_at=NOW,
        derived_minutes=15.0,
    )
    assert window is not None
    assert window.source == WINDOW_SOURCE_DERIVED


def test_naive_timestamps_are_rejected() -> None:
    naive_start = NOW.replace(tzinfo=None) - timedelta(minutes=5)
    naive_end = NOW.replace(tzinfo=None)
    window = resolve_analysis_window(
        evidence={"window_start": naive_start.isoformat(), "window_end": naive_end.isoformat()},
        snapshot_window=None,
        detected_at=None,
        derived_minutes=15.0,
    )
    assert window is None


def test_window_longer_than_the_cap_is_rejected() -> None:
    start = NOW - timedelta(minutes=MAX_ALERT_WINDOW_MINUTES + 1)
    window = resolve_analysis_window(
        evidence={"window_start": _iso(start), "window_end": _iso(NOW)},
        snapshot_window=None,
        detected_at=NOW,
        derived_minutes=15.0,
    )
    assert window is not None
    # The oversized recorded window is skipped in favour of a bounded source.
    assert window.source == WINDOW_SOURCE_DERIVED
    assert window.minutes <= MAX_ALERT_WINDOW_MINUTES


def test_derived_duration_is_capped_at_the_maximum_span() -> None:
    window = resolve_analysis_window(
        evidence=None,
        detected_at=NOW,
        derived_minutes=10_000.0,
    )
    assert window is not None
    assert window.source == WINDOW_SOURCE_DERIVED
    assert window.minutes == float(MAX_ALERT_WINDOW_MINUTES)


def test_non_positive_derived_duration_yields_no_window() -> None:
    window = resolve_analysis_window(
        evidence=None,
        detected_at=NOW,
        derived_minutes=0.0,
    )
    assert window is None


def test_malformed_timestamp_is_ignored() -> None:
    window = resolve_analysis_window(
        evidence={"window_start": "not-a-timestamp", "window_end": _iso(NOW)},
        detected_at=NOW,
        derived_minutes=15.0,
    )
    assert window is not None
    assert window.source == WINDOW_SOURCE_DERIVED
