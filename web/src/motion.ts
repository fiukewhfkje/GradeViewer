export function lowFrameRate() {
  return document.documentElement.hasAttribute("data-low-frame-rate");
}

export function monitorFrameRate() {
  let frame: number | undefined;
  let lastSample = -Infinity;

  function sample() {
    if (document.hidden || frame !== undefined) return;
    let previous: number | undefined;
    let intervals = 0;
    let slow = 0;
    function tick(now: number) {
      if (previous !== undefined) {
        if (now - previous >= 25) slow++;
        intervals++;
      }
      previous = now;
      if (intervals < 8) {
        frame = requestAnimationFrame(tick);
        return;
      }
      frame = undefined;
      lastSample = now;
      if (slow >= 6 || slow <= 2)
        document.documentElement.toggleAttribute("data-low-frame-rate", slow >= 6);
    }
    frame = requestAnimationFrame(tick);
  }

  document.addEventListener("visibilitychange", () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    sample();
  });
  document.addEventListener("pointerdown", () => {
    if (performance.now() - lastSample > 15000) sample();
  }, { passive: true, capture: true });
  sample();
}
