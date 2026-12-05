import { useLayoutEffect, useRef, type ReactNode } from "react";
import { AppearanceSettings, type useAppearance } from "./Appearance";
import { Dialog } from "./Dialogs";

export function SetupGuide({
  connected,
  busy,
  connection,
  courseStep,
  appearance,
  updateStep,
  openUpdates,
  connectUpdates,
  carmen,
  backToSchoology,
  openCarmen,
  install,
}: {
  connected: boolean;
  busy: boolean;
  connection: ReactNode;
  courseStep?: ReactNode;
  appearance: ReturnType<typeof useAppearance>;
  updateStep: boolean;
  openUpdates?: () => void;
  connectUpdates?: () => void;
  carmen?: ReactNode;
  backToSchoology: () => void;
  openCarmen: () => void;
  install: () => void;
}) {
  const stage = useRef<HTMLElement>(null);
  const title = updateStep
    ? "App updates"
    : courseStep ? "Classes and GPA" : connected
      ? "Appearance"
      : carmen ? "Connect CarmenCanvas" : "Connect your grades";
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
    <Dialog title={title} close={() => {}} dismissible={false} hideClose>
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
            <p>
              Connect GitHub to start updates automatically when new versions
              are released. You can skip this and get updates at midnight Eastern.
            </p>
            {connectUpdates && (
              <button className="primary full" onClick={connectUpdates}>
                Connect GitHub
              </button>
            )}
            <button
              className={connectUpdates ? "secondary full" : "primary full"}
              onClick={install}
            >
              {connectUpdates ? "Connect later" : "Continue"}
            </button>
          </>
        ) : courseStep ? courseStep : connected ? (
          <>
            <AppearanceSettings appearance={appearance} duringSetup />
            <button className="primary full" onClick={openUpdates ?? install}>
              Continue
            </button>
          </>
        ) : (
          <>
            {carmen ?? connection}
            <div className="button-row setup-actions">
              <button
                className="secondary"
                disabled={busy}
                onClick={carmen ? backToSchoology : openCarmen}
              >
                {carmen ? "Use Schoology" : "Use CarmenCanvas"}
              </button>
              <button
                className="secondary"
                disabled={busy}
                onClick={openUpdates ?? install}
              >
                Skip grades
              </button>
            </div>
          </>
        )}
      </section>
    </Dialog>
  );
}
