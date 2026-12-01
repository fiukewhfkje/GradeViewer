import { useEffect, useRef, useState, type ReactNode } from "react";
import { MoreVertical } from "lucide-react";
import { percentText } from "./core/model";

export function Grade({
  percent,
  letter,
  estimate = false,
  digits = 2,
  parentheses = true,
}: {
  percent?: number;
  letter?: string;
  estimate?: boolean;
  digits?: number;
  parentheses?: boolean;
}) {
  return (
    <span className="grade">
      {letter && <span>{letter}</span>}
      {(percent !== undefined || !letter) && (
        <span>
          {percent === undefined
            ? "—"
            : parentheses
              ? `(${percentText(percent, digits)})`
              : percentText(percent, digits)}
          {estimate ? "*" : ""}
        </span>
      )}
    </span>
  );
}

export function Menu({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  const pressing = useRef(false);
  const cleanup = useRef<(() => void) | undefined>(undefined);
  const stopPositioning = useRef<(() => void) | undefined>(undefined);
  const itemsRef = useRef<HTMLDivElement>(null);
  useEffect(
    () => () => {
      cleanup.current?.();
      stopPositioning.current?.();
    },
    [],
  );
  function positionMenu(details: HTMLDetailsElement, items: HTMLDivElement) {
    const summaryRect = details
      .querySelector("summary")
      ?.getBoundingClientRect();
    if (!summaryRect) return;
    const { top: visibleTop, bottom } = details
      .closest(".app-scroll")
      ?.getBoundingClientRect() ?? {
      top: 0,
      bottom: window.innerHeight,
    };
    const footerRect = details
      .closest(".app")
      ?.querySelector("footer")
      ?.getBoundingClientRect();
    const visibleBottom =
      footerRect && footerRect.height > 0 && footerRect.top > visibleTop + 100
        ? Math.min(bottom, footerRect.top)
        : bottom;
    if (
      summaryRect.height === 0 ||
      summaryRect.bottom <= visibleTop ||
      summaryRect.top >= visibleBottom
    ) {
      details.open = false;
      return;
    }
    const spaceBelow = Math.max(0, visibleBottom - summaryRect.bottom - 12);
    const spaceAbove = Math.max(0, summaryRect.top - visibleTop - 12);
    const contentHeight = items.scrollHeight;
    const above = contentHeight > spaceBelow && spaceAbove > spaceBelow;
    if (above) details.dataset.side = "above";
    else delete details.dataset.side;
    const space = above ? spaceAbove : spaceBelow;
    if (contentHeight > space)
      items.style.maxBlockSize = Math.max(120, Math.floor(space)) + "px";
    else items.style.removeProperty("max-block-size");
  }
  return (
    <details
      className="menu"
      name="grade-options"
      onToggle={(e) => {
        const details = e.currentTarget;
        if (e.target !== details) return;
        stopPositioning.current?.();
        stopPositioning.current = undefined;
        const items = itemsRef.current;
        if (!items) return;
        if (!details.open) {
          delete details.dataset.side;
          items.style.removeProperty("max-block-size");
          return;
        }
        const scroller = details.closest(".app-scroll") ?? window;
        const position = () => positionMenu(details, items);
        position();
        if (!details.open) return;
        scroller.addEventListener("scroll", position, { passive: true });
        window.addEventListener("resize", position);
        stopPositioning.current = () => {
          scroller.removeEventListener("scroll", position);
          window.removeEventListener("resize", position);
        };
      }}
      onPointerDown={() => {
        pressing.current = true;
        cleanup.current?.();
        const clear = () => {
          pressing.current = false;
          window.removeEventListener("pointerup", clear);
          window.removeEventListener("pointercancel", clear);
          cleanup.current = undefined;
        };
        cleanup.current = clear;
        window.addEventListener("pointerup", clear);
        window.addEventListener("pointercancel", clear);
      }}
      onBlur={(e) => {
        if (
          !pressing.current &&
          !e.currentTarget.contains(e.relatedTarget as Node | null)
        )
          e.currentTarget.open = false;
      }}
    >
      <summary aria-label={label}>
        <MoreVertical size={20} aria-hidden="true" />
      </summary>
      <div
        ref={itemsRef}
        className="menu-items"
        onClick={(e) => {
          if ((e.target as Element).closest("button")) {
            const menu = e.currentTarget.parentElement;
            menu?.removeAttribute("open");
            menu?.querySelector("summary")?.focus({ preventScroll: true });
          }
        }}
      >
        {children}
      </div>
    </details>
  );
}

export function WhatIfGrade({
  label,
  percent,
  delta,
}: {
  label: string;
  percent: number;
  delta?: number;
}) {
  return (
    <div className="grade what-if" role="group" aria-label={label}>
      <span>{percentText(percent)}</span>
      {delta !== undefined && (
        <small className="scenario-delta">
          {delta >= 0 ? "+" : ""}
          {delta.toFixed(2)}%
        </small>
      )}
    </div>
  );
}

export function CountdownSeconds({ until }: { until: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [until]);
  return <>{Math.max(0, Math.ceil((until - now) / 1000))}</>;
}
