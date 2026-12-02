import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import type { Course } from "./core/model";
import { gradeCurve, recentProgression } from "./core/progression";
import { descriptor, overall } from "./core/periods";

const position = (x: number, rect: DOMRect) =>
  Math.max(0, Math.min(1, (x - rect.left) / Math.max(1, rect.width)));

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
      <path className="chart-line" d={path} opacity={dimmed ? 0.35 : 1} />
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
  const [selection, setSelection] = useState<
    | {
        fraction: number;
        width: number;
        height: number;
        source: "pointer" | "hover" | "keyboard";
      }
    | undefined
  >();
  const chartRef = useRef<HTMLDivElement>(null),
    tipRef = useRef<HTMLOutputElement>(null),
    pointer = useRef<{ id: number } | undefined>(undefined),
    frame = useRef<number | undefined>(undefined),
    pendingX = useRef(0);
  const labels = useMemo(
    () =>
      curve.points.map((point) => ({
        value: point.percent.toFixed(2),
        date: new Date(point.date).toLocaleDateString(),
      })),
    [curve],
  );
  function cancelFrame() {
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    frame.current = undefined;
  }
  function clearSelection() {
    cancelFrame();
    pointer.current = undefined;
    setSelection(undefined);
  }
  useEffect(() => cancelFrame, []);
  const hasSelection = selection !== undefined;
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
      (selection?.fraction ?? 1) * (curve.points.length - 1),
    ),
    { date, value } = labels[index] ?? {};
  function select(
    fraction: number,
    rect: DOMRect,
    source: "pointer" | "hover" | "keyboard",
  ) {
    setSelection((previous) =>
      (source === "hover" && previous?.source === "keyboard") ||
      (previous?.fraction === fraction &&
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
  const tipWidth = selection
    ? Math.min(
        selection.width - 16,
        Math.max(136, tipRef.current?.offsetWidth ?? 164),
      )
    : 164;
  const tipHalf = tipWidth / 2;
  const tipX = selection
    ? Math.max(tipHalf + 8, Math.min(selection.width - tipHalf - 8, x))
    : 0;
  let tipTransform: string | undefined;
  if (selection) {
    if (y <= selection.height / 2) {
      const belowY = Math.min(selection.height - 38, Math.max(8, y + 19));
      tipTransform = `translate(calc(${tipX}px - 50%), ${belowY}px)`;
    } else {
      const aboveY = Math.max(38, y - 19);
      tipTransform = `translate(calc(${tipX}px - 50%), calc(${aboveY}px - 100%))`;
    }
  }
  return (
    <section className="graph-section">
      <div className="section-heading">
        <h2>Grade Progression</h2>
        <span>
          {descriptor(basis).label}
          {descriptor(basis).kind === "semester" ? " overall" : ""}
        </span>
      </div>
      {curve.points.length ? (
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
            e.preventDefault();
            e.currentTarget.setPointerCapture(e.pointerId);
            const rect = e.currentTarget.getBoundingClientRect();
            pointer.current = { id: e.pointerId };
            select(position(e.clientX, rect), rect, "pointer");
          }}
          onPointerMove={(e) => {
            const held = pointer.current;
            if (held ? held.id !== e.pointerId : e.pointerType !== "mouse")
              return;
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
              setSelection((previous) =>
                previous?.source === "hover" ? undefined : previous,
              );
          }}
          onPointerUp={(e) => {
            if (pointer.current?.id === e.pointerId) clearSelection();
          }}
          onPointerCancel={(e) => {
            if (pointer.current?.id === e.pointerId) clearSelection();
          }}
          onLostPointerCapture={(e) => {
            if (pointer.current?.id === e.pointerId) clearSelection();
          }}
          onBlur={clearSelection}
          onKeyDown={(e) => {
            const step = 1 / Math.max(1, curve.points.length - 1);
            let next =
              selection?.source === "keyboard" ? selection.fraction : 1;
            if (e.key === "ArrowLeft" || e.key === "ArrowDown") next -= step;
            else if (e.key === "ArrowRight" || e.key === "ArrowUp")
              next += step;
            else if (e.key === "Home") next = 0;
            else if (e.key === "End") next = 1;
            else if (e.key === "Escape") {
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
            <ChartSvg
              id={id}
              path={curve.path}
              dimmed={selection !== undefined}
            />
            {selection !== undefined && (
              <>
                <div
                  className="chart-highlight"
                  aria-hidden="true"
                  style={{
                    transform: `translate3d(${x - selection.width}px, 0, 0)`,
                  }}
                >
                  <svg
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
          </div>
          {selection !== undefined && (
            <output
              ref={tipRef}
              className="chart-tooltip"
              style={{ transform: tipTransform }}
            >
              <strong>{value}</strong>
              <span>{date}</span>
            </output>
          )}
        </div>
      ) : (
        <p className="muted">No grade history in the last 60 days.</p>
      )}
    </section>
  );
});
