import { useLayoutEffect, useRef, type ReactNode } from "react";
import { AppearanceSettings, type useAppearance } from "./Appearance";
import { Dialog } from "./Dialogs";

export function SetupGuide({
  connected,
  busy,
  connection,
  appearance,
  close,
  openCarmen,
  install,
}: {
  connected: boolean;
  busy: boolean;
  connection: ReactNode;
  appearance: ReturnType<typeof useAppearance>;
  close: () => void;
  openCarmen: () => void;
  install: () => void;
}) {
  const stage = useRef<HTMLElement>(null);
  const title = connected ? "Appearance" : "Connect your grades";
  useLayoutEffect(() => {
    stage.current?.closest("dialog")?.scrollTo({ top: 0 });
    stage.current?.focus({ preventScroll: true });
  }, [title]);
  useLayoutEffect(() => {
    const guide = stage.current;
    if (busy || connected || !guide) return;
    const active = document.activeElement;
    if (active === document.body || active === guide.closest("dialog"))
      guide.querySelector<HTMLButtonElement>("form > button.primary")?.focus();
  }, [busy, connected]);

  return (
    <Dialog title={title} close={close} dismissible={!busy}>
      <section
        className="dialog-form setup-guide"
        ref={stage}
        tabIndex={-1}
        aria-label={title}
        onInputCapture={(event) => {
          const form = (event.target as HTMLElement).closest("form");
          if (form) form.dataset.dirty = "true";
        }}
      >
        {connected ? (
          <>
            <AppearanceSettings appearance={appearance} duringSetup />
            <button className="primary full" onClick={close}>
              View my grades
            </button>
            <button className="secondary full" onClick={install}>
              Add to Home Screen
            </button>
          </>
        ) : (
          <>
            {connection}
            <div className="button-row setup-actions">
              <button
                className="secondary"
                disabled={busy}
                onClick={openCarmen}
              >
                Use CarmenCanvas
              </button>
              <button className="secondary" disabled={busy} onClick={close}>
                Skip setup
              </button>
            </div>
          </>
        )}
      </section>
    </Dialog>
  );
}
