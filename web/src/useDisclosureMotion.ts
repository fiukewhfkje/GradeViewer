import { useEffect, type RefObject } from "react";
import { COMPACT_MOTION_QUERY } from "./Appearance";

const phoneSlide = {
  duration: 210,
  easing: "cubic-bezier(0.25, 0.9, 0.35, 1)",
  fill: "both",
} as const;

function* followingRows(start: Element, boundary: Element) {
  for (let node: Element | null = start; node; node = node.parentElement) {
    if (node === boundary) break;
    for (
      let next = node.nextElementSibling;
      next;
      next = next.nextElementSibling
    )
      yield next;
  }
}

export function useDisclosureMotion(root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const container = root.current;
    if (!container) return;
    const compact = matchMedia(COMPACT_MOTION_QUERY);
    let phoneActive:
      | {
          details: HTMLDetailsElement;
          open: boolean;
          animations: Animation[];
          finish: () => void;
        }
      | undefined;
    function slidePhone(details: HTMLDetailsElement, summary: HTMLElement) {
      const settings = details.matches(".settings-provider");
      const card = settings ? details.parentElement : details;
      const boundary = details.closest("main");
      const clip = settings
        ? details.querySelector<HTMLElement>(":scope > .connection-content")
        : details.querySelector<HTMLElement>(":scope > .disclosure-clip");
      const content = settings
        ? clip?.querySelector<HTMLElement>(".connection-body")
        : clip?.querySelector<HTMLElement>(":scope > .disclosure-body");
      const surface = settings
        ? card?.querySelector<HTMLElement>(":scope > .connection-card-surface")
        : details.querySelector<HTMLElement>(":scope > .disclosure-surface");
      if (
        !card ||
        (settings && !card.matches(".settings-card")) ||
        !boundary ||
        !clip ||
        !content ||
        !surface
      )
        return false;

      const previous = phoneActive;
      const open = !(previous?.details === details
        ? previous.open
        : details.open);
      if (!open && details.contains(document.activeElement))
        summary.focus({ preventScroll: true });
      if (previous?.details === details) {
        previous.open = open;
        details.dataset.disclosureOpen = String(open);
        clip.inert = !open;
        for (const animation of previous.animations) animation.reverse();
        return true;
      }
      previous?.finish();
      details.dataset.disclosureOpen = String(open);
      details.open = true;
      const height = clip.getBoundingClientRect().height;
      if (!height) {
        details.open = open;
        delete details.dataset.disclosureOpen;
        return true;
      }

      const expandedHeight = card.getBoundingClientRect().height;
      const collapsedRatio = Math.max(
        0.05,
        (expandedHeight - height) / expandedHeight,
      );
      const followStart = settings
        ? details
        : (details.closest(".assignment-category") ?? details);
      const followers = Array.from(followingRows(followStart, boundary)).filter(
        (node): node is HTMLElement => node instanceof HTMLElement,
      );
      card.dataset.disclosureSlide = "";
      clip.inert = !open;
      surface.style.willChange = "transform";
      content.style.willChange = "transform, opacity";
      for (const row of followers) row.style.willChange = "transform";
      void card.offsetHeight;

      const pair = (closed: Keyframe, expanded: Keyframe) =>
        open ? [closed, expanded] : [expanded, closed];
      const animations = [
        surface.animate(
          pair(
            { transform: `scale3d(1, ${collapsedRatio}, 1)` },
            { transform: "scale3d(1, 1, 1)" },
          ),
          phoneSlide,
        ),
        content.animate(
          pair(
            { transform: `translate3d(0, -${height}px, 0)`, opacity: 0.25 },
            { transform: "translate3d(0, 0, 0)", opacity: 1 },
          ),
          phoneSlide,
        ),
        ...followers.map((row) =>
          row.animate(
            pair(
              { transform: `translate3d(0, -${height}px, 0)` },
              { transform: "translate3d(0, 0, 0)" },
            ),
            phoneSlide,
          ),
        ),
      ];
      const startTime = animations[0]?.startTime;
      if (startTime !== null && startTime !== undefined) {
        for (let i = 1; i < animations.length; i++)
          animations[i].startTime = startTime;
      }
      const slide = {
        details,
        open,
        animations,
        finish: () => {
          if (phoneActive !== slide) return;
          phoneActive = undefined;
          details.open = slide.open;
          clip.inert = false;
          delete details.dataset.disclosureOpen;
          delete card.dataset.disclosureSlide;
          surface.style.willChange = "";
          content.style.willChange = "";
          for (const row of followers) row.style.willChange = "";
          for (const animation of animations) animation.cancel();
        },
      };
      phoneActive = slide;
      void animations[0].finished.then(slide.finish, slide.finish);
      return true;
    }
    const active = new Map<
      HTMLDetailsElement,
      {
        animation: Animation;
        open: boolean;
        finish: () => void;
      }
    >();
    const click = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        !(event.target instanceof Element)
      )
        return;
      const summary = event.target.closest("summary");
      const details = summary?.parentElement;
      if (
        !(details instanceof HTMLDetailsElement) ||
        !details.matches(
          ".settings-provider, .assignment-group, .gpa-card, .password-help",
        ) ||
        document.documentElement.dataset.motion === "reduce" ||
        !details.animate
      )
        return;
      if (event.target.closest("a, button, input, select, textarea")) return;
      if (compact.matches) {
        if (slidePhone(details, summary!)) event.preventDefault();
        else if (details.open && details.contains(document.activeElement))
          summary!.focus({ preventScroll: true });
        return;
      }
      event.preventDefault();
      const previous = active.get(details);
      const open = !(previous?.open ?? details.open);
      const start = details.getBoundingClientRect().height;
      if (previous) {
        active.delete(details);
        previous.animation.cancel();
      }

      const body = Array.from(details.children).filter(
        (child): child is HTMLElement =>
          child instanceof HTMLElement &&
          child !== summary &&
          !child.matches(".disclosure-surface"),
      );
      details.open = true;
      const style = getComputedStyle(details);
      const collapsed =
        summary!.getBoundingClientRect().height +
        parseFloat(style.borderTopWidth) +
        parseFloat(style.borderBottomWidth) +
        parseFloat(style.paddingTop) +
        parseFloat(style.paddingBottom);
      const end = open ? details.getBoundingClientRect().height : collapsed;
      if (!open && details.contains(document.activeElement))
        summary!.focus({ preventScroll: true });
      for (const child of body) child.inert = !open;
      details.dataset.disclosureOpen = String(open);
      details.style.overflow = "clip";
      const animation = details.animate(
        [{ height: `${start}px` }, { height: `${end}px` }],
        { duration: 180, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
      );
      const finish = () => {
        if (active.get(details)?.animation !== animation) return;
        active.delete(details);
        details.open = open;
        for (const child of body) child.inert = false;
        details.style.removeProperty("overflow");
        delete details.dataset.disclosureOpen;
      };
      active.set(details, { animation, open, finish });
      void animation.finished.then(finish, finish);
    };
    const finishActive = () => {
      phoneActive?.finish();
      for (const entry of [...active.values()]) {
        entry.finish();
        entry.animation.cancel();
      }
    };
    compact.addEventListener("change", finishActive);
    container.addEventListener("click", click);
    return () => {
      container.removeEventListener("click", click);
      compact.removeEventListener("change", finishActive);
      finishActive();
    };
  }, [root]);
}
