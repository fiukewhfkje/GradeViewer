import { useEffect, type RefObject } from "react";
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

export function measureFollowingRows(start: Element, boundary: Element) {
  const positions = Array.from(followingRows(start, boundary), (row) => {
    const translation = rowSlides.has(row) ? translationY(row) : 0;
    const layoutTop = row.getBoundingClientRect().top - translation;
    return { row, layoutTop, translation };
  });
  return () => {
    const offsets = positions.map(({ row, layoutTop, translation }) => {
      rowSlides.get(row)?.cancel();
      return {
        row,
        offset: layoutTop - row.getBoundingClientRect().top + translation,
      };
    });
    for (const { row, offset } of offsets) {
      if (!row.isConnected || Math.abs(offset) < 0.5) continue;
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
    ":scope > .disclosure-surface",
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
    const surfaceHeight = card.getBoundingClientRect().height;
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

    const expanded = { transform: translate(0), opacity: 1 };
    const collapsed = { transform: translate(-height), opacity: 0 };
    const fullSize = "scaleY(1)";
    const shortSize = `scaleY(${(surfaceHeight - height) / surfaceHeight})`;
    const rowStart = open ? -height : 0;
    const rowEnd = open ? 0 : -height;
    const animations = [
      body.animate(
        [
          bodyStart ?? (open ? collapsed : expanded),
          open ? expanded : collapsed,
        ],
        slideTiming,
      ),
      surface.animate(
        [
          { transform: surfaceStart ?? (open ? shortSize : fullSize) },
          { transform: open ? fullSize : shortSize },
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
    ":scope > :is(.connection-card-surface, .disclosure-surface)",
  );
  const previous = boundary && slides.get(boundary);
  if (!open && details.contains(document.activeElement))
    summary?.focus({ preventScroll: true });
  if (
    !boundary ||
    !clip ||
    !content ||
    !details.animate ||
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
  if (surface && expandedHeight > 0)
    animations.push(
      surface.animate(
        pair(
          { transform: `scale3d(1, ${collapsedHeight / expandedHeight}, 1)` },
          { transform: "scale3d(1, 1, 1)" },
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
      if (!slide.open && scroller) scroller.scrollTop = position;
      delete card.dataset.disclosureSlide;
    },
  };
  slides.set(boundary, slide);
  void animations[0].finished.then(slide.finish, slide.finish);
}

export function useDisclosureMotion(root: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const container = root.current;
    if (!container) return;
    const click = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        !(event.target instanceof Element) ||
        event.target.closest("a, button, input, select, textarea")
      )
        return;
      const details = event.target.closest("summary")?.parentElement;
      if (
        !(details instanceof HTMLDetailsElement) ||
        !details.matches(
          ".settings-provider, .password-help",
        )
      )
        return;
      event.preventDefault();
      setDisclosure(
        details,
        details.dataset.disclosureOpen === "false" || !details.open,
      );
    };
    const finish = () => {
      const main = container.querySelector("main");
      if (main) slides.get(main)?.finish();
    };
    container.addEventListener("click", click);
    window.addEventListener("resize", finish);
    return () => {
      container.removeEventListener("click", click);
      window.removeEventListener("resize", finish);
      finish();
    };
  }, [root]);
}
