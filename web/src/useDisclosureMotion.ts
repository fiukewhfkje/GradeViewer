import { lowFrameRate } from "./motion";
import { useLayoutEffect, useRef, type MouseEvent } from "react";
import { flushSync } from "react-dom";

const slideTiming = {
  duration: 210,
  easing: "cubic-bezier(0.25, 0.9, 0.35, 1)",
  fill: "both",
} as const;

const translate = (y: number) => `translate3d(0, ${y}px, 0)`;

function scrollClamp(scroller: HTMLElement, scrollTop: number) {
  const maxScrollAfterCollapse = scroller.scrollHeight - scroller.clientHeight;
  return Math.max(0, scrollTop - maxScrollAfterCollapse);
}

function translationY(row: HTMLElement) {
  const { transform } = getComputedStyle(row);
  return transform === "none" ? 0 : new DOMMatrixReadOnly(transform).m42;
}

export function* followingRows(start: Element, boundary: Element) {
  for (
    let node: Element | null = start;
    node && node !== boundary;
    node = node.parentElement
  ) {
    for (
      let next = node.nextElementSibling;
      next;
      next = next.nextElementSibling
    ) {
      if (next instanceof HTMLElement) yield next;
    }
  }
}

const rowSlides = new WeakMap<HTMLElement, Animation>();

export function measureRowMotion(rows: Iterable<HTMLElement>) {
  const positions = Array.from(rows, (row) => ({
    row,
    top: row.getBoundingClientRect().top,
  }));
  return () => {
    const offsets = positions.flatMap(({ row, top }) => {
      rowSlides.get(row)?.cancel();
      if (!row.isConnected || row.closest("[data-leaving]")) return [];
      return [{ row, offset: top - row.getBoundingClientRect().top }];
    });
    for (const { row, offset } of offsets) {
      if (Math.abs(offset) < 0.5) continue;
      const animation = row.animate(
        [{ transform: translate(offset) }, { transform: translate(0) }],
        slideTiming,
      );
      rowSlides.set(row, animation);
      const finish = () => {
        if (rowSlides.get(row) !== animation) return;
        rowSlides.delete(row);
        animation.cancel();
      };
      void animation.finished.then(finish, finish);
    }
  };
}

const categorySlides = new WeakMap<
  HTMLElement,
  { animations: Animation[]; shiftsScroll: boolean }
>();

export function measureCategoryDisclosure(
  panel: HTMLElement,
  open: boolean,
  removePanel: () => void,
) {
  const card = panel.closest<HTMLElement>(".assignment-group");
  const boundary = panel.closest("main");
  const surface = card?.querySelector<HTMLElement>(
    ".disclosure-surface-fill",
  );
  const body = panel.firstElementChild;
  if (
    !card ||
    !boundary ||
    !surface ||
    !(body instanceof HTMLElement) ||
    !body.animate
  )
    return;

  return () => {
    if (!panel.isConnected || panel.hidden) return;
    card.dataset.sliding = "";
    const height = panel.getBoundingClientRect().height;
    const followers = Array.from(followingRows(card, boundary));
    const previous = categorySlides.get(card);
    const currentBody = previous && getComputedStyle(body);
    const bodyStart = currentBody && {
      transform: currentBody.transform,
      opacity: currentBody.opacity,
    };
    const surfaceStart = previous && getComputedStyle(surface).transform;
    const followerStarts = previous && followers.map(translationY);
    const boundaryStart = previous?.shiftsScroll
      ? translationY(boundary)
      : undefined;
    previous?.animations.forEach((animation) => animation.cancel());
    const scrollStart =
      boundaryStart === undefined ? 0 : boundaryStart - translationY(boundary);
    const scroller = panel.closest<HTMLElement>(".app-scroll");
    const scrollTop = scroller?.scrollTop ?? 0;
    let clamp = 0;
    if (!open && scroller && scrollTop > 0) {
      panel.hidden = true;
      clamp = scrollClamp(scroller, scrollTop);
      panel.hidden = false;
      scroller.scrollTop = scrollTop;
    }

    const rowStart = open ? -height : 0;
    const rowEnd = open ? 0 : -height;
    const start = { transform: translate(rowStart), opacity: open ? 0 : 1 };
    const end = { transform: translate(rowEnd), opacity: open ? 1 : 0 };
    const animations = [
      body.animate([bodyStart ?? start, end], slideTiming),
      surface.animate(
        [
          { transform: surfaceStart ?? start.transform },
          { transform: end.transform },
        ],
        slideTiming,
      ),
      ...followers.map((row, index) => {
        const start = followerStarts
          ? followerStarts[index] - translationY(row)
          : rowStart;
        return row.animate(
          [{ transform: translate(start) }, { transform: translate(rowEnd) }],
          { ...slideTiming, composite: "add" },
        );
      }),
    ];
    const shiftsScroll = scrollStart !== 0 || clamp !== 0;
    if (shiftsScroll)
      animations.push(
        boundary.animate(
          [
            { transform: translate(scrollStart) },
            { transform: translate(clamp) },
          ],
          { ...slideTiming, composite: "add" },
        ),
      );
    const slide = { animations, shiftsScroll };
    categorySlides.set(card, slide);

    const finish = (completed: boolean) => {
      if (categorySlides.get(card) !== slide) return;
      categorySlides.delete(card);
      const reduced = document.documentElement.dataset.motion === "reduce";
      const settle = !open && panel.isConnected && (completed || reduced);
      const position = scroller?.scrollTop ?? 0;
      if (settle) flushSync(removePanel);
      for (const animation of animations) animation.cancel();
      if (settle && scroller) scroller.scrollTop = position;
      delete card.dataset.sliding;
    };
    void animations[0].finished.then(() => finish(true), () => finish(false));
  };
}

const slides = new WeakMap<
  HTMLElement,
  {
    details: HTMLDetailsElement;
    open: boolean;
    animations: Animation[];
    finish: () => void;
  }
>();

function setDisclosure(details: HTMLDetailsElement, open: boolean) {
  const summary = details.querySelector<HTMLElement>(":scope > summary");
  const boundary = details.closest("main");
  const card = details.closest<HTMLElement>(".settings-card") ?? details;
  const clip = details.querySelector<HTMLElement>(
    ":scope > :is(.connection-content, .disclosure-clip)",
  );
  const content = clip?.querySelector<HTMLElement>(
    ".connection-body, .disclosure-body",
  );
  const surface = card.querySelector<HTMLElement>(
    ".connection-card-surface-fill",
  );
  const previous = boundary && slides.get(boundary);
  if (!open && details.contains(document.activeElement))
    summary?.focus({ preventScroll: true });
  if (
    !boundary ||
    !clip ||
    !content ||
    !details.animate ||
    lowFrameRate() ||
    document.documentElement.dataset.motion === "reduce"
  ) {
    if (previous && previous.details === details) previous.finish();
    details.open = open;
    return;
  }

  if (previous && previous.details === details) {
    if (previous.open === open) return;
    previous.open = open;
    details.dataset.disclosureOpen = String(open);
    clip.inert = !open;
    for (const animation of previous.animations) animation.reverse();
    return;
  }
  if (details.open === open) return;
  previous?.finish();

  const followers = Array.from(followingRows(details, boundary));
  const scroller = details.closest<HTMLElement>(".app-scroll");
  const scrollTop = scroller?.scrollTop ?? 0;
  card.dataset.disclosureSlide = "";
  details.open = false;
  const collapsedHeight = card.getBoundingClientRect().height;
  const clamp = scroller ? scrollClamp(scroller, scrollTop) : 0;
  const collapsedScroll = scroller?.scrollTop ?? 0;
  const collapsedTops = followers.map(
    (row) => row.getBoundingClientRect().top + collapsedScroll,
  );
  details.open = true;
  const height = clip.getBoundingClientRect().height;
  const expandedHeight = card.getBoundingClientRect().height;
  if (scroller && scroller.scrollTop !== scrollTop)
    scroller.scrollTop = scrollTop;
  if (!height) {
    details.open = open;
    delete card.dataset.disclosureSlide;
    return;
  }
  const offsets = followers.map(
    (row, index) =>
      collapsedTops[index] - row.getBoundingClientRect().top - scrollTop,
  );
  details.dataset.disclosureOpen = String(open);
  clip.inert = !open;

  const pair = (closed: Keyframe, expanded: Keyframe) =>
    open ? [closed, expanded] : [expanded, closed];
  const animations = [
    content.animate(
      pair(
        { transform: translate(-height), opacity: 0.25 },
        { transform: translate(0), opacity: 1 },
      ),
      slideTiming,
    ),
  ];
  if (surface)
    animations.push(
      surface.animate(
        pair(
          { transform: translate(collapsedHeight - expandedHeight) },
          { transform: translate(0) },
        ),
        slideTiming,
      ),
    );
  followers.forEach((row, index) => {
    const offset = offsets[index];
    if (Math.abs(offset) < 0.5) return;
    animations.push(
      row.animate(
        pair({ transform: translate(offset) }, { transform: translate(0) }),
        slideTiming,
      ),
    );
  });
  if (clamp > 0)
    animations.push(
      boundary.animate(
        pair({ transform: translate(clamp) }, { transform: translate(0) }),
        { ...slideTiming, composite: "add" },
      ),
    );

  const slide = {
    details,
    open,
    animations,
    finish: () => {
      if (slides.get(boundary) !== slide) return;
      slides.delete(boundary);
      const position = scroller?.scrollTop ?? 0;
      details.open = slide.open;
      clip.inert = false;
      delete details.dataset.disclosureOpen;
      for (const animation of animations) animation.cancel();
      if (!slide.open && details.isConnected && scroller)
        scroller.scrollTop = position;
      delete card.dataset.disclosureSlide;
    },
  };
  slides.set(boundary, slide);
  void animations[0].finished.then(slide.finish, slide.finish);
}

export function useDisclosureMotion(
  open?: boolean,
  onToggle?: (open: boolean) => void,
) {
  const ref = useRef<HTMLDetailsElement>(null);
  useLayoutEffect(() => {
    const details = ref.current;
    const boundary = details?.closest("main");
    if (!boundary) return;
    const finish = () => {
      const slide = slides.get(boundary);
      if (slide && slide.details === details) slide.finish();
    };
    window.addEventListener("resize", finish);
    return () => {
      window.removeEventListener("resize", finish);
      finish();
    };
  }, []);
  useLayoutEffect(() => {
    const details = ref.current;
    if (
      !details ||
      open === undefined ||
      details.dataset.disclosureOpen === String(open)
    )
      return;
    const boundary = details.closest("main");
    const slide = boundary && slides.get(boundary);
    if (slide && slide.details === details) slide.finish();
    details.open = open;
  }, [open]);
  return {
    ref,
    toggle(event: MouseEvent<HTMLElement>) {
      const details = ref.current;
      if (!details || event.defaultPrevented || event.button !== 0) return;
      event.preventDefault();
      const next = details.dataset.disclosureOpen === "false" || !details.open;
      setDisclosure(details, next);
      onToggle?.(next);
    },
  };
}
