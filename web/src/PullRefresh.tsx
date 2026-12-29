import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { LoadingIndicator } from "./LoadingIndicator";

const phoneTouchQuery = "(max-width: 760px) and (pointer: coarse)";
const threshold = 56;
type Phase = "idle" | "pulling" | "refreshing" | "settling";

export function PullRefresh({
  container,
  content,
  active,
  enabled,
  refresh,
}: {
  container: RefObject<HTMLElement | null>;
  content: RefObject<HTMLDivElement | null>;
  active: boolean;
  enabled: boolean;
  refresh: () => Promise<void>;
}) {
  const [status, setStatus] = useState<{
    phase: Phase;
    armed: boolean;
    visible: boolean;
  }>({ phase: "idle", armed: false, visible: false });
  const indicator = useRef<HTMLDivElement>(null);
  const spinner = useRef<HTMLDivElement>(null);
  const latest = useRef({ active, enabled, refresh });
  const cancelPull = useRef<() => void>(() => {});
  const resetPull = useRef<() => void>(() => {});
  latest.current = { active, enabled, refresh };

  useLayoutEffect(() => {
    const element = content.current;
    if (!element) return;
    element.dataset.pulling = String(!active || status.phase === "pulling");
    element.style.willChange =
      active && (status.phase === "pulling" || status.phase === "settling")
        ? "transform"
        : "";
    if (!active) {
      element.style.transform = "";
      if (indicator.current)
        indicator.current.style.transform = "translate3d(0, -50px, 0)";
    }
  }, [active, content, status.phase]);

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const phone = matchMedia(phoneTouchQuery);
    let gesture:
      | {
          id: number;
          x: number;
          y: number;
          distance: number;
          captured: boolean;
        }
      | undefined;
    let phase: Phase = "idle",
      armed = false,
      visible = false,
      disposed = false,
      suppressClick = false,
      refreshId = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let clickTimer: ReturnType<typeof setTimeout> | undefined;
    let frame: number | undefined;

    const clearClickBlock = () => {
      if (!suppressClick && clickTimer === undefined) return;
      suppressClick = false;
      clearTimeout(clickTimer);
      clickTimer = undefined;
    };
    const armClickBlock = () => {
      clearClickBlock();
      suppressClick = true;
      clickTimer = setTimeout(clearClickBlock, 400);
    };
    const blockClick = (event: MouseEvent) => {
      if (!suppressClick) return;
      event.preventDefault();
      event.stopPropagation();
      clearClickBlock();
    };
    const cancelFrame = () => {
      if (frame === undefined) return;
      cancelAnimationFrame(frame);
      frame = undefined;
    };
    const applyDistance = (distance: number, nextPhase: Phase) => {
      const contentEl = content.current;
      if (contentEl) {
        contentEl.dataset.pulling = String(
          !latest.current.active || nextPhase === "pulling",
        );
        contentEl.style.transform =
          latest.current.active && distance > 0
            ? `translate3d(0, ${distance}px, 0)`
            : "";
      }
      if (indicator.current) {
        indicator.current.style.transform = `translate3d(0, ${distance - 50}px, 0)`;
      }
      if (spinner.current) {
        spinner.current.style.transform =
          nextPhase === "refreshing" ? "" : `rotate(${distance * 4}deg)`;
      }
    };
    const syncState = (distance: number, nextPhase: Phase) => {
      phase = nextPhase;
      const nextArmed = distance >= threshold;
      const nextVisible = distance > 0;
      applyDistance(distance, nextPhase);
      if (
        nextArmed !== armed ||
        nextVisible !== visible ||
        nextPhase !== statusPhase
      ) {
        armed = nextArmed;
        visible = nextVisible;
        statusPhase = nextPhase;
        setStatus({ phase: nextPhase, armed: nextArmed, visible: nextVisible });
      }
    };
    let statusPhase: Phase = "idle";

    const settle = () => {
      gesture = undefined;
      cancelFrame();
      clearTimeout(timer);
      const motion = document.documentElement.dataset.motion;
      if (
        motion === "reduce" ||
        (motion === undefined &&
          matchMedia("(prefers-reduced-motion: reduce)").matches)
      ) {
        syncState(0, "idle");
        return;
      }
      syncState(0, "settling");
      timer = setTimeout(() => syncState(0, "idle"), 240);
    };
    const reset = () => {
      refreshId++;
      gesture = undefined;
      cancelFrame();
      clearTimeout(timer);
      clearClickBlock();
      syncState(0, "idle");
    };
    const cancel = () => {
      const wasCaptured = Boolean(gesture?.captured);
      if (phase === "refreshing") return;
      if (phase === "pulling") settle();
      else {
        gesture = undefined;
        cancelFrame();
        if (wasCaptured && content.current) {
          content.current.dataset.pulling = String(!latest.current.active);
        }
      }
    };
    cancelPull.current = cancel;
    resetPull.current = reset;

    const move = (event: TouchEvent) => {
      if (!gesture) return;
      if (
        !latest.current.active ||
        !latest.current.enabled ||
        event.touches.length !== 1 ||
        element.scrollTop > 0
      )
        return cancel();
      const touch = event.touches[0];
      if (touch.identifier !== gesture.id) return cancel();
      const dy = touch.clientY - gesture.y,
        dx = Math.abs(touch.clientX - gesture.x);
      if (!gesture.captured) {
        if (dy < -4 || dx > Math.max(8, dy * 0.75)) return cancel();
        if (dy < 6) return;
        if (!event.cancelable) return cancel();
        gesture.captured = true;
        if (content.current) content.current.dataset.pulling = "true";
      }
      if (event.cancelable) event.preventDefault();
      gesture.distance = 96 * (1 - Math.exp(-Math.max(0, dy - 6) / 160));
      if (frame === undefined)
        frame = requestAnimationFrame(() => {
          frame = undefined;
          if (gesture) syncState(gesture.distance, "pulling");
        });
    };

    const start = (event: TouchEvent) => {
      clearClickBlock();
      if (phase === "refreshing") return;
      if (gesture || phase === "pulling") settle();
      gesture = undefined;
      if (
        !phone.matches ||
        !latest.current.active ||
        !latest.current.enabled ||
        event.touches.length !== 1 ||
        element.scrollTop > 0
      )
        return;
      const target = event.target instanceof Element ? event.target : null;
      if (
        target?.closest(
          "a,input,select,textarea,summary,dialog,[role=slider],[data-no-pull],.pills,.table-scroll,.install-body,.setup-course-body",
        )
      )
        return;
      if (phase !== "idle") {
        clearTimeout(timer);
        timer = undefined;
        syncState(0, "idle");
      }
      const touch = event.touches[0];
      gesture = {
        id: touch.identifier,
        x: touch.clientX,
        y: touch.clientY,
        distance: 0,
        captured: false,
      };
    };

    const end = () => {
      if (!gesture) return;
      const captured = gesture.captured;
      const ready =
        captured &&
        gesture.distance >= threshold &&
        latest.current.active &&
        latest.current.enabled;
      gesture = undefined;
      cancelFrame();
      if (captured) armClickBlock();
      if (!ready && phase !== "pulling") {
        if (captured && content.current) {
          content.current.dataset.pulling = String(!latest.current.active);
        }
        return;
      }
      if (!ready) return settle();
      const id = ++refreshId;
      syncState(54, "refreshing");

      void Promise.resolve()
        .then(() => latest.current.refresh())
        .catch(() => {})
        .finally(() => {
          if (!disposed && id === refreshId) settle();
        });
    };
    const visibility = () => {
      if (document.hidden) cancel();
    };
    element.addEventListener("touchstart", start, { passive: true });
    element.addEventListener("touchmove", move, { passive: false });
    element.addEventListener("touchend", end, { passive: true });
    element.addEventListener("touchcancel", cancel, { passive: true });
    element.addEventListener("click", blockClick, true);
    window.addEventListener("blur", cancel);
    window.addEventListener("resize", cancel);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      disposed = true;
      cancelFrame();
      clearTimeout(timer);
      clearClickBlock();
      element.removeEventListener("touchstart", start);
      element.removeEventListener("touchmove", move);
      element.removeEventListener("touchend", end);
      element.removeEventListener("touchcancel", cancel);
      element.removeEventListener("click", blockClick, true);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("resize", cancel);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [container, content]);

  useEffect(() => {
    if (!enabled) cancelPull.current();
  }, [enabled]);
  useLayoutEffect(() => {
    if (!active) resetPull.current();
  }, [active]);

  const refreshing = status.phase === "refreshing";
  return (
    <div
      ref={indicator}
      className="pull-refresh"
      role="status"
      aria-live="polite"
      data-armed={status.armed}
      data-visible={status.visible}
      data-phase={status.phase}
      style={{ transform: "translate3d(0, -50px, 0)" }}
    >
      <div ref={spinner} className="pull-refresh-spinner">
        <LoadingIndicator size={22} active={refreshing} progress={1} />
      </div>
      <span className="sr-only">{refreshing ? "Refreshing grades…" : ""}</span>
    </div>
  );
}
