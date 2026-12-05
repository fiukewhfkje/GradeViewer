import { useLayoutEffect, useRef, type ReactNode } from "react";
import { AppearanceSettings, type useAppearance } from "./Appearance";
import { Dialog } from "./Dialogs";

export function SetupGuide({
  connected,
  busy,
  connection,
  appearance,
  updateStep,
  openUpdates,
  connectUpdates,
  updatesConnected,
  close,
  openCarmen,
  install,
}: {
  connected: boolean;
  busy: boolean;
  connection: ReactNode;
  appearance: ReturnType<typeof useAppearance>;
  updateStep: boolean;
  openUpdates?: () => void;
  connectUpdates?: () => void;
  updatesConnected?: boolean;
  close: () => void;
  openCarmen: () => void;
  install: () => void;
}) {
  const stage = useRef<HTMLElement>(null);
  const title = updateStep
    ? "App updates"
    : connected
      ? "Appearance"
      : "Connect your grades";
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

  const finish = (
    <>
      <button
        className={
          updateStep && connectUpdates ? "secondary full" : "primary full"
        }
        onClick={close}
      >
        {connected ? "View my grades" : "Finish setup"}
      </button>
      {connected && (
        <button className="secondary full" onClick={install}>
          Add to Home Screen
        </button>
      )}
    </>
  );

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
        {updateStep ? (
          <>
            {updatesConnected ? (
              <p role="status">
                GitHub connected. You can start updates from Settings.
              </p>
            ) : (
              <p>
                GradeViewer checks for updates every night. Connect GitHub
                if you’d like to start updates from Settings.
              </p>
            )}
            {connectUpdates && (
              <button className="primary full" onClick={connectUpdates}>
                Connect GitHub
              </button>
            )}
            {finish}
          </>
        ) : connected ? (
          <>
            <AppearanceSettings appearance={appearance} duringSetup />
            {openUpdates ? (
              <button className="primary full" onClick={openUpdates}>
                Continue
              </button>
            ) : finish}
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
              <button
                className="secondary"
                disabled={busy}
                onClick={openUpdates ?? close}
              >
                {openUpdates ? "Skip grades" : "Skip setup"}
              </button>
            </div>
          </>
        )}
      </section>
    </Dialog>
  );
}
