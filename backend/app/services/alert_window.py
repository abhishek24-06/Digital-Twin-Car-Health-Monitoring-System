"""Effective analysis window for a persisted alert.

A telemetry chart needs a *bounded time range* for the metric the alert is
about. The rule engine records that range on every finding
(``window_start``/``window_end``), but findings created before the engine
threaded the analysis window into the absolute-threshold rules carry no range
at all — those alerts have summary statistics (minimum/maximum/mean) but no
timestamps, so a chart cannot be built from them.

This module resolves the range an alert *can* legitimately be charted over,
from three sources, in decreasing order of precision:

1. ``recorded`` — the range stored on the finding itself
   (``evidence.window_start``/``evidence.window_end``). This is the original
   recorded analysis window.
2. ``snapshot`` — the range recorded on the health snapshot that produced the
   finding (``alert.snapshot_id``). This is still a *recorded* range, not a
   guess: it is the very window the rule was evaluated over, one hop away.
3. ``derived`` — a deterministic fallback built from the alert's detection
   timestamp and the platform's configured analysis-window length. This is
   explicitly *not* the original recorded window and is labelled as derived
   everywhere it is surfaced.

Every candidate must satisfy the same invariants before it is used: both
bounds timezone-aware, ``end`` strictly after ``start``, and a span within
:data:`MAX_ALERT_WINDOW_MINUTES`. A candidate that fails is skipped in favour
of the next source, so an inverted or unbounded range can never reach a chart.

Nothing here invents telemetry: the resolved window only *selects* stored
readings. A window with no readings produces an empty chart, not a fabricated
series.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

#: The range was recorded on the finding itself — the original analysis window.
WINDOW_SOURCE_RECORDED = "recorded"
#: The range was recorded on the health snapshot that produced the finding.
WINDOW_SOURCE_SNAPSHOT = "snapshot"
#: The range was derived from the detection timestamp and a configured duration.
WINDOW_SOURCE_DERIVED = "derived"

#: Hard ceiling on any resolved window (24h). It matches the incident report's
#: own chart span and keeps a single telemetry-series query bounded.
MAX_ALERT_WINDOW_MINUTES = 24 * 60


@dataclass(frozen=True)
class ResolvedAnalysisWindow:
    """A validated time range an alert can be charted over, plus its origin."""

    start: datetime
    end: datetime
    source: str

    @property
    def derived(self) -> bool:
        """Whether the range was derived rather than recorded."""
        return self.source == WINDOW_SOURCE_DERIVED

    @property
    def minutes(self) -> float:
        return (self.end - self.start).total_seconds() / 60.0

    def describe(self) -> str:
        """A human-readable statement of what this range is."""
        if self.source == WINDOW_SOURCE_RECORDED:
            return "Recorded analysis window — the exact range the rule was evaluated over."
        if self.source == WINDOW_SOURCE_SNAPSHOT:
            return (
                "Recorded analysis window — recovered from the health snapshot "
                "that produced this finding."
            )
        return (
            "Derived window — this alert did not store an analysis window, so "
            f"the range {self.minutes:.0f} minutes ending at the last "
            "observation was used instead."
        )


def _as_aware(value: Any) -> datetime | None:
    """Coerce a stored timestamp into a timezone-aware datetime, or ``None``.

    Naive timestamps are rejected: the telemetry series endpoint requires
    timezone-aware bounds, and silently assuming UTC would shift the window.
    """
    if isinstance(value, datetime):
        return value if value.tzinfo is not None else None
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return None
        try:
            parsed = datetime.fromisoformat(text)
        except ValueError:
            return None
        return parsed if parsed.tzinfo is not None else None
    return None


def _valid_range(start: datetime | None, end: datetime | None) -> bool:
    """Whether a candidate range is usable as-is (aware, forward, bounded)."""
    if start is None or end is None:
        return False
    if start.tzinfo is None or end.tzinfo is None:
        return False
    if end <= start:
        return False
    span = end - start
    return span <= timedelta(minutes=MAX_ALERT_WINDOW_MINUTES)


def _from_evidence(
    evidence: dict[str, Any] | None,
) -> tuple[datetime | None, datetime | None]:
    if not isinstance(evidence, dict):
        return None, None
    return (
        _as_aware(evidence.get("window_start")),
        _as_aware(evidence.get("window_end")),
    )


def resolve_analysis_window(
    *,
    evidence: dict[str, Any] | None,
    snapshot_window: tuple[datetime | None, datetime | None] | None = None,
    detected_at: datetime | None = None,
    derived_minutes: float = 15.0,
) -> ResolvedAnalysisWindow | None:
    """Resolve the analysis window an alert may be charted over.

    ``evidence`` is the alert's raw finding evidence, ``snapshot_window`` the
    recorded range of the producing health snapshot and ``detected_at`` the
    alert's detection timestamp (``last_seen_at``). ``derived_minutes`` is the
    platform's configured analysis-window length, used only for the derived
    fallback.

    Returns ``None`` when no source yields a valid range — the caller must
    then show an honest empty state rather than an invented one.
    """
    start, end = _from_evidence(evidence)
    if _valid_range(start, end):
        return ResolvedAnalysisWindow(start=start, end=end, source=WINDOW_SOURCE_RECORDED)

    if snapshot_window is not None:
        snap_start, snap_end = snapshot_window
        if _valid_range(snap_start, snap_end):
            return ResolvedAnalysisWindow(
                start=snap_start, end=snap_end, source=WINDOW_SOURCE_SNAPSHOT
            )

    if detected_at is not None and detected_at.tzinfo is not None:
        minutes = min(float(derived_minutes), float(MAX_ALERT_WINDOW_MINUTES))
        if minutes > 0:
            derived_start = detected_at - timedelta(minutes=minutes)
            if _valid_range(derived_start, detected_at):
                return ResolvedAnalysisWindow(
                    start=derived_start, end=detected_at, source=WINDOW_SOURCE_DERIVED
                )

    return None
