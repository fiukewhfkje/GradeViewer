import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { MoreHorizontal } from "lucide-react";
import { dublinGrade } from "./core/gpa";
import { percentText, type Course } from "./core/model";
import { descriptor } from "./core/periods";

type GradeOrder = "percent" | "letter";

type GradeProps = {
  percent?: number;
  letter?: string;
  estimate?: boolean;
  digits?: number;
  order?: GradeOrder;
  dublinLetter?: "derived" | "fallback";
};

function gradeValue({
  percent,
  letter: reportedLetter,
  estimate = false,
  digits = 2,
  order = "percent",
  dublinLetter,
}: GradeProps) {
  const derivedLetter = dublinLetter ? dublinGrade(percent)?.[0] : undefined;
  const letter =
    dublinLetter === "derived" ? derivedLetter : (reportedLetter ?? derivedLetter);
  const percentage =
    percent === undefined
      ? undefined
      : percentText(percent, digits) + (estimate ? "*" : "");
  const [primary, secondary] =
    order === "letter" ? [letter, percentage] : [percentage, letter];
  return (
    <>
      <span>{primary || secondary || "—"}</span>
      {primary && secondary && (
        <span className="grade-secondary">{secondary}</span>
      )}
    </>
  );
}

export function Grade(props: GradeProps) {
  return <span className="grade">{gradeValue(props)}</span>;
}

export function measureFeedbackExit(node: HTMLElement) {
  const parent = node.offsetParent ?? document.documentElement;
  const rect = node.getBoundingClientRect();
  const container = parent.getBoundingClientRect();
  return {
    node,
    top: rect.top - container.top - parent.clientTop + parent.scrollTop,
    left: rect.left - container.left - parent.clientLeft + parent.scrollLeft,
    width: rect.width,
  };
}

export function QuarterSummary({
  show,
  exitPlacement,
  children,
}: {
  show: boolean;
  exitPlacement: RefObject<ReturnType<typeof measureFeedbackExit> | undefined>;
  children: ReactNode;
}) {
  const element = useRef<HTMLElement>(null);
  const latest = useRef<ReactNode>(undefined);
  const [retained, setRetained] = useState<ReactNode>();
  useLayoutEffect(() => {
    if (show) latest.current = children;
    else if (latest.current !== undefined) {
      setRetained(latest.current);
      latest.current = undefined;
    }
  }, [show, children]);
  useLayoutEffect(() => {
    if (show || retained === undefined) return;
    const node = element.current;
    if (!node) {
      setRetained(undefined);
      return;
    }
    const { opacity } = getComputedStyle(node);
    const captured = exitPlacement.current;
    const { top, left, width } =
      captured?.node === node ? captured : measureFeedbackExit(node);
    node.style.setProperty("--exit-top", `${top}px`);
    node.style.setProperty("--exit-left", `${left}px`);
    node.style.setProperty("--exit-width", `${width}px`);
    node.dataset.leaving = "";
    const animation = node.animate(
      [
        { opacity, transform: "translate3d(0, 0, 0)" },
        { opacity: 0, transform: "translate3d(0, 4px, 0)" },
      ],
      { duration: 140, easing: "ease-out", fill: "forwards" },
    );
    let active = true;
    const finish = () => {
      if (active) setRetained(undefined);
    };
    void animation.finished.then(finish, finish);
    return () => {
      active = false;
      delete node.dataset.leaving;
      node.style.removeProperty("--exit-top");
      node.style.removeProperty("--exit-left");
      node.style.removeProperty("--exit-width");
      animation.cancel();
    };
  }, [show, retained, exitPlacement]);
  const exiting = latest.current ?? retained;
  if (
    !show &&
    (exiting === undefined ||
      document.documentElement.dataset.motion === "reduce")
  )
    return null;
  return (
    <section
      ref={element}
      className="quarter-summary row"
      inert={!show}
      aria-hidden={!show || undefined}
    >
      {show ? children : exiting}
    </section>
  );
}

const menuClosures = new WeakMap<HTMLDetailsElement, Animation>();
const menuExitTiming = {
  duration: 120,
  easing: "cubic-bezier(0.22, 1, 0.36, 1)",
  fill: "forwards",
} as const;

function cancelMenuClose(
  menu: HTMLDetailsElement,
  items: HTMLDivElement | null,
) {
  const animation = menuClosures.get(menu);
  menuClosures.delete(menu);
  animation?.cancel();
  delete menu.dataset.closing;
  if (!items) return;
  items.inert = false;
  if (!menu.open) {
    delete menu.dataset.side;
    items.style.removeProperty("max-block-size");
    items.style.removeProperty("--menu-enter-opacity");
    items.style.removeProperty("--menu-enter-transform");
  }
}

function closeMenu(menu: HTMLDetailsElement, immediate = false) {
  const items = menu.querySelector<HTMLDivElement>(":scope > .menu-items");
  if (menu.open && items?.contains(document.activeElement))
    menu.querySelector("summary")?.focus({ preventScroll: true });
  if (
    immediate ||
    !menu.open ||
    document.documentElement.dataset.motion === "reduce" ||
    !items?.animate
  ) {
    menu.open = false;
    cancelMenuClose(menu, items);
    return;
  }
  if (menuClosures.has(menu)) return;
  const above = menu.dataset.side === "above";
  const { opacity, transform } = getComputedStyle(items);
  menu.dataset.closing = "true";
  items.inert = true;
  const animation = items.animate(
    [
      {
        opacity,
        transform:
          transform === "none" ? "translate3d(0, 0, 0) scale(1)" : transform,
      },
      {
        opacity: 0,
        transform: `translate3d(0, ${above ? 4 : -4}px, 0) scale(0.96)`,
      },
    ],
    menuExitTiming,
  );
  menuClosures.set(menu, animation);
  const finish = () => {
    if (menuClosures.get(menu) !== animation) return;
    menu.open = false;
    cancelMenuClose(menu, items);
  };
  void animation.finished.then(finish, finish);
}

export function useMenuDismissal(root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    let touch:
      | { menu: HTMLDetailsElement; id: number; x: number; y: number }
      | undefined;
    const openMenu = () =>
      root.current?.querySelector<HTMLDetailsElement>(
        ".menu[open]:not([data-closing])",
      );
    const outside = (menu: HTMLDetailsElement, event: Event) =>
      event.target instanceof Node && !menu.contains(event.target);
    const pointerDown = (event: PointerEvent) => {
      const menu = openMenu();
      touch = undefined;
      if (!menu || !outside(menu, event)) return;
      if (event.pointerType === "touch") {
        touch = { menu, id: event.pointerId, x: event.clientX, y: event.clientY };
      } else closeMenu(menu);
    };
    const moved = (event: PointerEvent) =>
      touch && Math.hypot(event.clientX - touch.x, event.clientY - touch.y) >= 10;
    const pointerMove = (event: PointerEvent) => {
      if (touch?.id === event.pointerId && moved(event)) touch = undefined;
    };
    const pointerEnd = (event: PointerEvent) => {
      if (!touch || touch.id !== event.pointerId) return;
      const menu = touch.menu;
      const tapped = event.type === "pointerup" && !moved(event);
      touch = undefined;
      if (tapped && menu === openMenu() && outside(menu, event)) closeMenu(menu);
    };
    const focusIn = (event: FocusEvent) => {
      const menu = openMenu();
      if (menu && !touch && outside(menu, event)) closeMenu(menu);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const menu = openMenu();
      if (!menu) return;
      event.preventDefault();
      closeMenu(menu);
      menu.querySelector("summary")?.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", pointerDown, true);
    document.addEventListener("pointermove", pointerMove, true);
    document.addEventListener("pointerup", pointerEnd, true);
    document.addEventListener("pointercancel", pointerEnd, true);
    document.addEventListener("focusin", focusIn);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", pointerDown, true);
      document.removeEventListener("pointermove", pointerMove, true);
      document.removeEventListener("pointerup", pointerEnd, true);
      document.removeEventListener("pointercancel", pointerEnd, true);
      document.removeEventListener("focusin", focusIn);
      document.removeEventListener("keydown", escape);
    };
  }, [root]);
}

export function Menu({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  const stopPositioning = useRef<(() => void) | undefined>(undefined);
  const itemsRef = useRef<HTMLDivElement>(null);
  useEffect(() => () => stopPositioning.current?.(), []);
  function positionMenu(details: HTMLDetailsElement, items: HTMLDivElement) {
    if (!details.open || details.dataset.closing) return;
    const summaryRect = details
      .querySelector("summary")
      ?.getBoundingClientRect();
    if (!summaryRect) return;
    const { top, bottom } = details
      .closest(".app-scroll")
      ?.getBoundingClientRect() ?? {
      top: 0,
      bottom: window.innerHeight,
    };
    const bar = details.closest(".app")?.querySelector(".ios-nav-bar");
    const visibleTop = Math.max(top, bar?.getBoundingClientRect().bottom ?? 0);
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
      closeMenu(details);
      return;
    }
    const spaceBelow = Math.max(0, visibleBottom - summaryRect.bottom - 12);
    const spaceAbove = Math.max(0, summaryRect.top - visibleTop - 12);
    const contentHeight = items.scrollHeight + 2;
    const side = details.dataset.side;
    const above = side
      ? side === "above"
      : contentHeight > spaceBelow && spaceAbove > spaceBelow;
    const space = above ? spaceAbove : spaceBelow;
    if (side) {
      if (items.offsetHeight > space + 1) closeMenu(details);
      return;
    }
    if (space < 44) {
      closeMenu(details, true);
      return;
    }
    if (contentHeight > space)
      items.style.maxBlockSize = Math.floor(space) + "px";
    details.dataset.side = above ? "above" : "below";
  }
  return (
    <details
      className="menu"
      onToggle={(e) => {
        const details = e.currentTarget;
        if (e.target !== details) return;
        stopPositioning.current?.();
        stopPositioning.current = undefined;
        const items = itemsRef.current;
        if (!items) return;
        if (!details.open) {
          if (!menuClosures.has(details)) cancelMenuClose(details, items);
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
    >
      <summary
        aria-label={label}
        onClick={(event) => {
          const menu = event.currentTarget.parentElement;
          if (!(menu instanceof HTMLDetailsElement)) return;
          const items = itemsRef.current;
          if (items && menuClosures.has(menu)) {
            event.preventDefault();
            const { opacity, transform } = getComputedStyle(items);
            items.style.setProperty("--menu-enter-opacity", opacity);
            items.style.setProperty("--menu-enter-transform", transform);
            menu.open = true;
            cancelMenuClose(menu, items);
          } else if (menu.open) {
            event.preventDefault();
            closeMenu(menu);
          } else if (items) {
            event.preventDefault();
            menu
              .closest(".app")
              ?.querySelectorAll<HTMLDetailsElement>(
                ".menu[open]:not([data-closing])",
              )
              .forEach((other) => closeMenu(other));
            menu.open = true;
            positionMenu(menu, items);
          }
        }}
      >
        <MoreHorizontal size={20} aria-hidden="true" />
      </summary>
      <div
        ref={itemsRef}
        className="menu-items"
        onClick={(e) => {
          if (
            !(e.target instanceof Element) ||
            !e.target.closest("button:not(:disabled)")
          )
            return;
          const items = e.currentTarget;
          const menu = items.parentElement;
          if (!(menu instanceof HTMLDetailsElement)) return;
          menu.querySelector("summary")?.focus({ preventScroll: true });
          closeMenu(menu);
          const exit = menuClosures.get(menu);
          if (!exit || !(exit.effect instanceof KeyframeEffect)) return;
          const effect = exit.effect;
          const { x, y, width, height } = items.getBoundingClientRect();
          const { transformOrigin } = getComputedStyle(items);
          requestAnimationFrame(() => {
            if (
              menu.isConnected ||
              exit.playState === "finished" ||
              document.documentElement.dataset.motion === "reduce"
            )
              return;
            const frames = effect.getKeyframes();
            const clone = items.cloneNode(true);
            if (!(clone instanceof HTMLElement)) return;
            clone.inert = true;
            clone.setAttribute("aria-hidden", "true");
            Object.assign(clone.style, {
              position: "fixed",
              inset: `${y}px auto auto ${x}px`,
              inlineSize: `${width}px`,
              blockSize: `${height}px`,
              maxBlockSize: "none",
              pointerEvents: "none",
              transformOrigin,
            });
            document.body.appendChild(clone);
            const animation = clone.animate(
              [{ opacity: frames[0].opacity, transform: "none" }, frames[1]],
              menuExitTiming,
            );
            const remove = () => clone.remove();
            void animation.finished.then(remove, remove);
          });
        }}
      >
        {children}
      </div>
    </details>
  );
}

export function PeriodPills({
  periods,
  active,
  select,
}: {
  periods: Course[];
  active: string;
  select: (id: string) => void;
}) {
  const groupRef = useRef<HTMLDivElement>(null);
  const periodIds = periods.map((p) => p.id).join("\0");
  const indicatorRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const group = groupRef.current;
    const indicator = indicatorRef.current;
    if (!group || !indicator) return;
    const button = group.querySelector<HTMLButtonElement>(
      'button[aria-pressed="true"]',
    );
    const position = () => {
      indicator.style.transform = `translate3d(${button?.offsetLeft ?? 0}px, 0, 0)`;
      indicator.style.width = `${button?.offsetWidth ?? 0}px`;
    };
    position();
    const frame = indicator.dataset.ready
      ? undefined
      : requestAnimationFrame(() => {
          indicator.dataset.ready = "true";
        });
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(position);
    observer?.observe(group);
    group.querySelectorAll("button").forEach((item) => observer?.observe(item));
    window.addEventListener("resize", position);
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener("resize", position);
    };
  }, [active, periodIds]);
  return (
    <div
      ref={groupRef}
      className="pills"
      role="group"
      aria-label="Assignment periods"
    >
      <span ref={indicatorRef} className="pills-indicator" aria-hidden="true" />
      {periods.map((course) => (
        <button
          key={course.id}
          type="button"
          aria-pressed={course.id === active}
          onClick={() => select(course.id)}
        >
          {descriptor(course).label}
        </button>
      ))}
    </div>
  );
}

export function SummaryGrade({
  label,
  order,
  projection,
  actual = {},
  dublinLetter,
}: {
  label: string;
  order: GradeOrder;
  projection?: { percent: number; delta?: number };
  actual?: Omit<GradeProps, "order" | "dublinLetter">;
  dublinLetter?: GradeProps["dublinLetter"];
}) {
  const delta = projection?.delta;
  return (
    <div
      className={projection ? "grade what-if" : "grade"}
      role={projection ? "group" : undefined}
      aria-label={projection ? label : undefined}
    >
      {gradeValue({ ...(projection ?? actual), order, dublinLetter })}
      {delta !== undefined && (
        <small className="scenario-delta">
          {`${delta >= 0 ? "+" : ""}${delta.toFixed(2)}%`}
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
