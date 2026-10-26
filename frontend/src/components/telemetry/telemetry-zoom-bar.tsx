"use client";

import * as React from "react";
import { Maximize2, Minus, Plus, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  MIN_SELECTION_MS,
  domainInterval,
  panZoom,
  xAxisDomainForZoom,
  zoomByFactor,
  type TelemetryTimeWindow,
  type ZoomInterval,
} from "@/components/health/telemetry-chart";
import { formatInstant } from "@/lib/telemetry-availability";
import { cn } from "@/lib/utils";

/**
 * Visible, keyboard-accessible zoom control for the telemetry charts.
 *
 * Drag-to-zoom alone was undiscoverable: there was no affordance, no mode
 * toggle and no alternative for keyboard users. This bar makes zoom explicit —
 * it states the gesture, toggles zoom mode on/off, offers zoom in / out and
 * pan buttons (a full keyboard path), and always shows the selected interval in
 * readable timestamps with a Reset. It is pure presentation around the same
 * shared `zoom` interval the charts read, so a drag in any chart and a button
 * press here move exactly one piece of state.
 */

export interface TelemetryZoomBarProps {
  /** Exact queried window; the domain buttons zoom within it. */
  timeWindow: TelemetryTimeWindow;
  /** Current shared zoom interval, or `null` for the full window. */
  zoom: ZoomInterval | null;
  /** Applies a new interval (`null` resets to the full window). */
  onZoomChange: (zoom: ZoomInterval | null) => void;
  /**
   * Rows currently plotted, used to narrow the domain for the zoom-in/out
   * buttons when there is no explicit window domain.
   */
  rows?: readonly { ts: number }[];
  className?: string;
}

export function TelemetryZoomBar({
  timeWindow,
  zoom,
  onZoomChange,
  rows = [],
  className,
}: TelemetryZoomBarProps) {
  // Zoom mode: when off, dragging a chart pans/hovers normally and only the
  // explicit buttons change the interval. Defaults on, because the hint text
  // directly above the charts invites dragging.
  const [zoomMode, setZoomMode] = React.useState(true);

  const domain = React.useMemo(
    () => xAxisDomainForZoom(timeWindow, zoom),
    [timeWindow, zoom],
  );
  const interval = React.useMemo(() => domainInterval(domain, rows), [domain, rows]);

  const zoomed = Boolean(zoom);
  const spanMs = interval[1] - interval[0];

  const zoomIn = () => onZoomChange(zoomByFactor(interval, timeWindow, 0.5));
  const zoomOut = () => onZoomChange(zoomByFactor(interval, timeWindow, 2));
  const panEarlier = () => onZoomChange(panZoom(zoom, timeWindow, -1));
  const panLater = () => onZoomChange(panZoom(zoom, timeWindow, 1));

  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-line bg-surface-2/40 px-3 py-2",
        className,
      )}
      data-testid="telemetry-zoom-bar"
    >
      <p className="text-[0.7rem] leading-snug text-ink-subtle">
        Drag across a chart to zoom into a time range
        <span className="hidden sm:inline"> — or use the buttons</span>.
      </p>

      <label className="inline-flex cursor-pointer items-center gap-1.5 text-[0.7rem] text-ink-subtle">
        <input
          type="checkbox"
          className="size-3.5 accent-signal-500"
          checked={zoomMode}
          onChange={(event) => setZoomMode(event.target.checked)}
          data-testid="telemetry-zoom-mode"
        />
        Zoom mode
      </label>

      <div role="group" aria-label="Zoom controls" className="flex items-center gap-1">
        <Button
          size="iconSm"
          variant="outline"
          onClick={zoomIn}
          disabled={spanMs <= MIN_SELECTION_MS}
          aria-label="Zoom in"
          data-testid="telemetry-zoom-in"
        >
          <Plus aria-hidden />
        </Button>
        <Button
          size="iconSm"
          variant="outline"
          onClick={zoomOut}
          disabled={!zoomed}
          aria-label="Zoom out"
          data-testid="telemetry-zoom-out"
        >
          <Minus aria-hidden />
        </Button>
        <Button
          size="iconSm"
          variant="outline"
          onClick={panEarlier}
          disabled={!zoomed}
          aria-label="Pan zoom earlier"
          data-testid="telemetry-zoom-earlier"
        >
          <span aria-hidden className="text-[0.7rem]">
            ◀
          </span>
        </Button>
        <Button
          size="iconSm"
          variant="outline"
          onClick={panLater}
          disabled={!zoomed}
          aria-label="Pan zoom later"
          data-testid="telemetry-zoom-later"
        >
          <span aria-hidden className="text-[0.7rem]">
            ▶
          </span>
        </Button>
      </div>

      {zoomed ? (
        <div className="flex flex-wrap items-center gap-2">
          <span
            className="tabular inline-flex items-center gap-1 text-[0.7rem] text-ink"
            data-testid="telemetry-zoom-label"
          >
            <Maximize2 className="size-3 text-signal-400" aria-hidden />
            {formatInstant(zoom!.startMs)} → {formatInstant(zoom!.endMs)}
          </span>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => onZoomChange(null)}
            aria-label="Reset zoom"
            data-testid="telemetry-zoom-reset"
          >
            <RotateCcw aria-hidden />
            Reset zoom
          </Button>
        </div>
      ) : (
        <span className="text-[0.7rem] text-ink-subtle" data-testid="telemetry-zoom-label">
          Full window
        </span>
      )}
    </div>
  );
}
