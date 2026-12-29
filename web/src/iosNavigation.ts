import { useLayoutEffect, useRef, type RefObject } from "react";

type ElementRef = RefObject<HTMLElement | null>;
export const compactQuery = "(max-width: 999px)";
export const sheetQuery = "(max-width: 639px)";
export const iosEase = "cubic-bezier(0.32, 0.72, 0, 1)";

export function useScrollHeader(
  scroller: ElementRef,
  header: ElementRef,
  enabled: boolean,
  tab: string,
  selected: string | undefined,
  view: string,
) {
  useLayoutEffect(() => {
    const element = scroller.current;
    const bar = header.current;
    if (!enabled || !element || !bar) return;
    const update = () => {
      const scrolled = element.scrollTop >= 24;
      if (scrolled) {
        if (!bar.dataset.scrolled) bar.dataset.scrolled = "true";
      } else if (bar.dataset.scrolled) delete bar.dataset.scrolled;
    };
    update();
    element.addEventListener("scroll", update, { passive: true });
    return () => {
      element.removeEventListener("scroll", update);
      delete bar.dataset.scrolled;
    };
  }, [scroller, header, enabled, tab, selected, view]);
}

function attachDrag(
  container: HTMLElement,
  surface: HTMLElement,
  horizontal: boolean,
  allowed: () => boolean,
  finish: () => void,
) {
  const media = matchMedia(horizontal ? compactQuery : sheetQuery);
  let start: Touch | undefined;
  let distance = 0,
    velocity = 0,
    time = 0;
  let active = false;
  let permitted = true;
  let moveAttached = false;
  let frame: number | undefined;
  let pendingTransform: string | undefined;
  let animation: Animation | undefined;
  const translate = (px: number) =>
    horizontal ? `translate3d(${px}px, 0, 0)` : `translate3d(0, ${px}px, 0)`;
  const detachMove = () => {
    if (!moveAttached) return;
    moveAttached = false;
    container.removeEventListener("touchmove", move);
  };
  const cancelFrame = () => {
    if (frame === undefined) return;
    cancelAnimationFrame(frame);
    frame = undefined;
    pendingTransform = undefined;
  };
  function reset() {
    start = undefined;
    active = false;
    detachMove();
    cancelFrame();
    animation?.cancel();
    animation = undefined;
    surface.style.transform = "";
    surface.style.willChange = "";
    delete surface.dataset.swipingBack;
  }
  function begin(event: TouchEvent) {
    if (animation || surface.inert) return;
    if (start) return cancel();
    const target = event.target;
    if (
      !media.matches ||
      event.touches.length !== 1 ||
      !(target instanceof Element)
    )
      return;
    const touch = event.touches[0];
    const pills = target.closest(".pills");
    const pillsCanScrollLeft =
      pills instanceof HTMLElement &&
      pills.scrollWidth > pills.clientWidth + 1 &&
      pills.scrollLeft > 0;
    permitted = allowed();
    if (
      horizontal
        ? touch.clientX > 28 ||
          !permitted ||
          pillsCanScrollLeft ||
          target.closest('dialog,[role="slider"],input,select,textarea')
        : !target.closest(".dialog-grabber,.dialog-heading") ||
          target.closest("button")
    )
      return;
    start = touch;
    time = event.timeStamp;
    distance = velocity = 0;
    moveAttached = true;
    container.addEventListener("touchmove", move, { passive: false });
  }
  function move(event: TouchEvent) {
    if (!start) return detachMove();
    const touch = event.touches[0];
    if (
      event.touches.length !== 1 ||
      touch.identifier !== start.identifier ||
      !event.cancelable ||
      !media.matches ||
      (horizontal && !permitted)
    )
      return cancel();
    const dx = touch.clientX - start.clientX;
    const dy = touch.clientY - start.clientY;
    const delta = horizontal ? dx : dy;
    const cross = Math.abs(horizontal ? dy : dx);
    if (!active) {
      if (delta < -10 || (cross > 10 && delta <= cross * 1.25)) return cancel();
      if (delta <= 10 || delta <= cross * 1.25) return;
      active = true;
      surface.style.willChange = "transform";
      if (horizontal) surface.dataset.swipingBack = "true";
    }
    event.preventDefault();
    velocity = (delta - distance) / Math.max(1, event.timeStamp - time);
    time = event.timeStamp;
    distance = Math.max(0, delta);
    pendingTransform = translate(distance * (permitted ? 1 : 0.2));
    if (frame === undefined) {
      frame = requestAnimationFrame(() => {
        frame = undefined;
        if (pendingTransform !== undefined) {
          surface.style.transform = pendingTransform;
          pendingTransform = undefined;
        }
      });
    }
  }
  function settle(commit: boolean) {
    start = undefined;
    detachMove();
    cancelFrame();
    if (!active) return;
    active = false;
    if (commit && !horizontal) {
      surface.style.willChange = "";
      finish();
      return;
    }
    const done = () => {
      reset();
      if (commit && media.matches && allowed()) finish();
    };
    if (
      document.documentElement.dataset.motion === "reduce" ||
      !surface.animate
    )
      return done();
    const current = surface.animate(
      [
        { transform: surface.style.transform || translate(distance) },
        { transform: translate(commit ? window.innerWidth : 0) },
      ],
      { duration: 220, easing: iosEase },
    );
    animation = current;
    current.onfinish = () => {
      if (animation !== current) return;
      done();
    };
    current.oncancel = () => {
      if (animation !== current) return;
      animation = undefined;
      reset();
    };
  }
  function end(event: TouchEvent) {
    detachMove();
    if (!start) return;
    const flick =
      event.timeStamp - time < 90 && velocity > (horizontal ? 0.45 : 0.5);
    settle(
      allowed() &&
        (distance > (horizontal ? window.innerWidth * 0.32 : 88) || flick),
    );
  }
  function cancel() {
    settle(false);
  }
  function onVisibility() {
    if (document.hidden) cancel();
  }
  container.addEventListener("touchstart", begin, { passive: true });
  container.addEventListener("touchend", end, { passive: true });
  container.addEventListener("touchcancel", cancel, { passive: true });
  window.addEventListener("blur", cancel);
  window.addEventListener("resize", cancel);
  document.addEventListener("visibilitychange", onVisibility);
  return () => {
    container.removeEventListener("touchstart", begin);
    detachMove();
    container.removeEventListener("touchend", end);
    container.removeEventListener("touchcancel", cancel);
    window.removeEventListener("blur", cancel);
    window.removeEventListener("resize", cancel);
    document.removeEventListener("visibilitychange", onVisibility);
    reset();
  };
}

export function useEdgeSwipeBack({
  container,
  content,
  enabled,
  onBack,
}: {
  container: ElementRef;
  content: ElementRef;
  enabled: boolean;
  onBack: () => void;
}) {
  const completed = useRef(false);
  const back = useRef(onBack);
  back.current = onBack;
  useLayoutEffect(() => {
    if (!enabled || !container.current || !content.current) return;
    return attachDrag(
      container.current,
      content.current,
      true,
      () => !document.querySelector('dialog[open],[aria-modal="true"]'),
      () => {
        completed.current = true;
        back.current();
      },
    );
  }, [container, content, enabled]);
  return completed;
}

export function attachSheetDrag({
  dialog,
  canDismiss,
  onDismiss,
}: {
  dialog: HTMLDialogElement;
  canDismiss: boolean;
  onDismiss: () => void;
}) {
  return attachDrag(
    dialog,
    dialog,
    false,
    () =>
      canDismiss &&
      !dialog.inert &&
      !dialog.querySelector('[data-dirty="true"]'),
    onDismiss,
  );
}
