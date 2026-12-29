import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Course } from "./core/model";
import { gradeCurve, recentProgression } from "./core/progression";
import { descriptor, overall } from "./core/periods";

const dateFormat = new Intl.DateTimeFormat();

const position = (x: number, rect: DOMRect) =>
  Math.max(0, Math.min(1, (x - rect.left) / Math.max(1, rect.width)));

function startsScrub(dx: number, dy: number) {
  const horizontal = Math.abs(dx);
  return horizontal >= 8 && Math.abs(dy) <= horizontal * 2;
}

const ChartSvg = memo(function ChartSvg({
  id,
  path,
  dimmed,
}: {
  id: string;
  path: string;
  dimmed: boolean;
}) {
  return (
    <svg viewBox="0 0 1000 154" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id={`${id}-fill`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="var(--grade)" stopOpacity="0.18" />
          <stop offset="100%" stopColor="var(--grade)" stopOpacity="0" />
        </linearGradient>
      </defs>
      {[38.5, 77, 115.5].map((y) => (
        <line
          key={y}
          x1="0"
          x2="1000"
          y1={y}
          y2={y}
          stroke="var(--line)"
          strokeOpacity="0.6"
          strokeDasharray="4 6"
          vectorEffect="non-scaling-stroke"
        />
      ))}
      <path
        className="chart-area"
        d={`${path} L1000,154 L0,154 Z`}
        fill={`url(#${id}-fill)`}
      />
      <path className="chart-line" d={path} opacity={dimmed ? 0.85 : 1} />
    </svg>
  );
});

export const GradeGraph = memo(function GradeGraph({
  course,
  all,
}: {
  course: Course;
  all: Course[];
}) {
  const curve = useMemo(
    () => gradeCurve(recentProgression(course, all)),
    [course, all],
  );
  const basis = useMemo(() => overall(course, all), [course, all]);
  const basisDescriptor = useMemo(() => descriptor(basis), [basis]);
  const [selection, setSelection] = useState<
    | {
        fraction: number;
        width: number;
        height: number;
        source: "pointer" | "hover" | "keyboard";
        closing?: string;
      }
    | undefined
  >();
  const chartRef = useRef<HTMLDivElement>(null),
    tipRef = useRef<HTMLOutputElement>(null),
    pointer = useRef<
      | {
          id: number;
          x: number;
          y: number;
          scrubbing: boolean;
        }
      | undefined
    >(undefined),
    frame = useRef<number | undefined>(undefined),
    pendingX = useRef(0);
  const labels = useMemo(
    () =>
      curve.points.map((point) => ({
        value: point.percent.toFixed(2),
        date: dateFormat.format(point.date),
      })),
    [curve],
  );
  const hasPoints = curve.points.length > 0;
  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || !hasPoints) return;
    const keepScrub = (event: TouchEvent) => {
      const held = pointer.current;
      if (!held || !event.cancelable || event.touches.length !== 1) return;
      const touch = event.touches[0];
      if (
        held.scrubbing ||
        startsScrub(touch.clientX - held.x, touch.clientY - held.y)
      ) {
        event.preventDefault();
      }
    };
    chart.addEventListener("touchmove", keepScrub, { passive: false });
    return () => chart.removeEventListener("touchmove", keepScrub);
  }, [hasPoints]);
  const cancelFrame = useCallback(() => {
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    frame.current = undefined;
  }, []);
  const clearSelection = useCallback((source?: "hover") => {
    cancelFrame();
    pointer.current = undefined;
    const reduced = document.documentElement.dataset.motion === "reduce";
    const opacity = !reduced && tipRef.current
      ? getComputedStyle(tipRef.current).opacity
      : "1";
    setSelection((previous) =>
      !previous || previous.closing || (source && previous.source !== source)
        ? previous
        : reduced
          ? undefined
          : { ...previous, closing: opacity },
    );
  }, [cancelFrame]);
  useEffect(() => cancelFrame, [cancelFrame]);
  const hasSelection = selection !== undefined && !selection.closing;
  const pointerTooltip = hasSelection && selection.source !== "keyboard";
  useEffect(() => {
    if (!pointerTooltip) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) clearSelection();
    };
    document.addEventListener("keydown", dismiss);
    return () => document.removeEventListener("keydown", dismiss);
  }, [clearSelection, pointerTooltip]);
  const closing = selection?.closing;
  useLayoutEffect(() => {
    const tip = tipRef.current;
    if (!closing || !tip) return;
    const animation = tip.animate(
      [{ opacity: closing }, { opacity: 0 }],
      { duration: 125, easing: "ease-out", fill: "forwards" },
    );
    let active = true;
    const finish = () => {
      if (active)
        setSelection((previous) => (previous?.closing ? undefined : previous));
    };
    void animation.finished.then(finish, finish);
    return () => {
      active = false;
      animation.cancel();
    };
  }, [closing]);
  useEffect(() => {
    const el = chartRef.current;
    if (!hasSelection || !el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const rect = el.getBoundingClientRect();
      setSelection((previous) =>
        previous &&
        (previous.width !== rect.width || previous.height !== rect.height)
          ? { ...previous, width: rect.width, height: rect.height }
          : previous,
      );
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasSelection]);
  const id = useId().replaceAll(":", "");
  const index = Math.round(
      (hasSelection ? selection.fraction : 1) * (curve.points.length - 1),
    ),
    { date, value } = labels[index] ?? {},
    tip =
      labels[
        Math.round((selection?.fraction ?? 1) * (curve.points.length - 1))
      ];
  function select(
    fraction: number,
    rect: DOMRect,
    source: "pointer" | "hover" | "keyboard",
  ) {
    setSelection((previous) =>
      (!previous?.closing &&
        source === "hover" &&
        previous?.source === "keyboard") ||
      (previous &&
        !previous.closing &&
        previous.fraction === fraction &&
        previous.width === rect.width &&
        previous.height === rect.height &&
        previous.source === source)
        ? previous
        : { fraction, width: rect.width, height: rect.height, source },
    );
  }
  const x = selection ? selection.fraction * selection.width : 0;
  const y = selection
    ? ((curve.trace(selection.fraction) ?? 77) / 154) * selection.height
    : 0;
  let tipTransform: string | undefined;
  if (selection) {
    const tipX = `clamp(8px, calc(${x}px - 50%), calc(${selection.width - 8}px - 100%))`;
    const tipY =
      y < selection.height / 2 ? `${y + 18}px` : `calc(${y - 18}px - 100%)`;
    tipTransform = `translate3d(${tipX}, ${tipY}, 0)`;
  }
  return (
    <section className="graph-section">
      <div className="section-heading">
        <h2>Grade Progression</h2>
        <span>
          {basisDescriptor.label}
          {basisDescriptor.kind === "semester" ? " overall" : ""}
        </span>
      </div>
      {hasPoints ? (
        <div
          ref={chartRef}
          className="chart"
          data-no-pull
          role="slider"
          tabIndex={0}
          aria-label="Explore grade history"
          aria-valuemin={0}
          aria-valuemax={curve.points.length - 1}
          aria-valuenow={index}
          aria-valuetext={`${value}% on ${date}`}
          onPointerDown={(e) => {
            if (e.pointerType === "mouse" || e.button !== 0 || pointer.current)
              return;
            e.currentTarget.setPointerCapture(e.pointerId);
            const rect = e.currentTarget.getBoundingClientRect();
            pointer.current = {
              id: e.pointerId,
              x: e.clientX,
              y: e.clientY,
              scrubbing: false,
            };
            select(position(e.clientX, rect), rect, "pointer");
          }}
          onPointerMove={(e) => {
            const held = pointer.current;
            if (held ? held.id !== e.pointerId : e.pointerType !== "mouse")
              return;
            if (held && !held.scrubbing) {
              if (!startsScrub(e.clientX - held.x, e.clientY - held.y)) return;
              held.scrubbing = true;
            }
            const target = e.currentTarget;
            pendingX.current = e.clientX;
            if (frame.current === undefined)
              frame.current = requestAnimationFrame(() => {
                frame.current = undefined;
                const rect = target.getBoundingClientRect();
                select(
                  position(pendingX.current, rect),
                  rect,
                  held ? "pointer" : "hover",
                );
              });
          }}
          onPointerLeave={(e) => {
            cancelFrame();
            if (e.pointerType === "mouse" && !pointer.current)
              clearSelection("hover");
          }}
          onPointerUp={(e) => {
            if (pointer.current?.id === e.pointerId) clearSelection();
            else if (e.pointerType === "mouse") clearSelection("hover");
          }}
          onPointerCancel={(e) => {
            if (pointer.current?.id === e.pointerId) clearSelection();
          }}
          onLostPointerCapture={(e) => {
            if (pointer.current?.id === e.pointerId) clearSelection();
          }}
          onBlur={() => clearSelection()}
          onKeyDown={(e) => {
            const step = 1 / Math.max(1, curve.points.length - 1);
            let next =
              hasSelection && selection.source === "keyboard"
                ? selection.fraction
                : 1;
            if (e.key === "ArrowLeft" || e.key === "ArrowDown") next -= step;
            else if (e.key === "ArrowRight" || e.key === "ArrowUp")
              next += step;
            else if (e.key === "Home") next = 0;
            else if (e.key === "End") next = 1;
            else if (e.key === "Escape") {
              if (hasSelection) e.preventDefault();
              clearSelection();
              return;
            } else return;
            e.preventDefault();
            cancelFrame();
            select(
              Math.max(0, Math.min(1, next)),
              e.currentTarget.getBoundingClientRect(),
              "keyboard",
            );
          }}
        >
          <div className="chart-plot">
            <ChartSvg id={id} path={curve.path} dimmed={hasSelection} />
            {hasSelection && (
              <>
                <div
                  className="chart-highlight"
                  aria-hidden="true"
                  style={{
                    transform: `translate3d(${x - selection.width}px, 0, 0)`,
                  }}
                >
                  <svg
                    aria-hidden="true"
                    viewBox="0 0 1000 154"
                    preserveAspectRatio="none"
                    style={{
                      transform: `translate3d(${selection.width - x}px, 0, 0)`,
                    }}
                  >
                    <path className="chart-line" d={curve.path} />
                  </svg>
                </div>
                <span
                  className="chart-marker"
                  style={{
                    transform: `translate(calc(${x}px - 50%), calc(${y}px - 50%))`,
                  }}
                />
              </>
            )}
            {selection && tip && (
              <output
                ref={tipRef}
                className={closing ? "chart-tooltip-leaving" : "chart-tooltip"}
                aria-hidden={!!closing || undefined}
                style={{ transform: tipTransform }}
              >
                <span className="chart-tooltip-grade">
                  <strong>{tip.value}</strong>%
                </span>
                <span>{tip.date}</span>
              </output>
            )}
          </div>
        </div>
      ) : (
        <p className="muted">No grade history in the last 60 days.</p>
      )}
    </section>
  );
});
