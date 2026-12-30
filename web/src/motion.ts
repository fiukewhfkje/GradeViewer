export function lowFrameRate() {
  return document.documentElement.hasAttribute("data-low-frame-rate");
}

export function monitorFrameRate() {
  let frame: number | undefined;

  function sample() {
    if (document.hidden || frame !== undefined) return;
    let previous: number | undefined;
    let intervals = 0;
    let slow = false;
    let streak = 0;
    function tick(now: number) {
      if (previous !== undefined) {
        const isSlow = now - previous >= 25;
        streak = isSlow === slow ? streak + 1 : 1;
        slow = isSlow;
        intervals++;
      }
      previous = now;
      if (streak === 4 || intervals === 8) {
        frame = undefined;
        if (streak === 4 && slow !== lowFrameRate())
          document.documentElement.toggleAttribute("data-low-frame-rate", slow);
        return;
      }
      frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
  }

  document.addEventListener("visibilitychange", () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    sample();
  });
  document.addEventListener("pointerdown", sample, {
    passive: true,
    capture: true,
  });
  sample();
}
