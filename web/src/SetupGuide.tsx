import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Upload } from "lucide-react";
import { AppearanceSettings, type useAppearance } from "./Appearance";
import { Dialog } from "./Dialogs";

export type SetupStage =
  "open" | "carmen" | "import" | "courses" | "appearance" | "extras";

export function SetupGuide({
  stage,
  busy,
  hasGrades,
  connected,
  connection,
  courseStep,
  importStep,
  appearance,
  carmen,
  campus,
  backConnectionStage,
  advance,
  finish,
  allowDublinGpa,
}: {
  stage: SetupStage;
  busy: boolean;
  hasGrades: boolean;
  connected: boolean;
  connection: ReactNode;
  courseStep: ReactNode;
  importStep?: ReactNode;
  appearance: ReturnType<typeof useAppearance>;
  carmen?: ReactNode;
  campus?: ReactNode;
  backConnectionStage?: "open" | "carmen";
  advance: (step: SetupStage) => void;
  finish: () => void;
  allowDublinGpa: boolean;
}) {
  const section = useRef<HTMLElement>(null);
  const title = {
    open: "Connect Schoology",
    carmen: "Connect CarmenCanvas",
    import: "Import from personal GradeViewer",
    courses: allowDublinGpa ? "Classes and GPA" : "Visible classes",
    appearance: "Appearance",
    extras: "Finish setup",
  }[stage];
  const stepIndex =
    stage === "open" || stage === "carmen" || stage === "import"
      ? 1
      : stage === "courses"
        ? 2
        : stage === "appearance"
          ? hasGrades
            ? 3
            : 2
          : hasGrades
            ? 4
            : 3;
  const stepTotal = hasGrades ? 4 : 3;

  useLayoutEffect(() => {
    section.current?.closest("dialog")?.scrollTo({ top: 0 });
    section.current?.focus({ preventScroll: true });
  }, [stage]);

  return (
    <Dialog title={title} close={() => {}} dismissible={false} hideClose>
      <section
        className="dialog-form setup-guide"
        ref={section}
        tabIndex={-1}
        aria-label={title}
        onInputCapture={(e) => {
          const form = (e.target as HTMLElement).closest("form");
          if (form) form.dataset.dirty = "true";
        }}
      >
        {stage !== "import" && (
          <p
            className="setup-progress"
            aria-label={`Step ${stepIndex} of ${stepTotal}`}
          >
            Step {stepIndex} of {stepTotal}
          </p>
        )}
        {stage === "import" && importStep ? (
          importStep
        ) : stage === "courses" ? (
          courseStep
        ) : stage === "appearance" ? (
          <>
            {(connection || carmen) && (
              <button
                className="text-button"
                disabled={busy}
                onClick={() =>
                  advance(
                    hasGrades
                      ? "courses"
                      : backConnectionStage ?? (connection ? "open" : "carmen"),
                  )
                }
              >
                {hasGrades ? "Back to classes" : "Back to connections"}
              </button>
            )}
            <AppearanceSettings appearance={appearance} duringSetup />
            <button className="primary full" onClick={() => advance("extras")}>
              Continue
            </button>
          </>
        ) : stage === "extras" ? (
          <>
            <button
              className="text-button"
              disabled={busy}
              onClick={() => advance("appearance")}
            >
              Back to appearance
            </button>
            {(campus || carmen) && (
              <>
                <h3>Optional connections</h3>
                <div className="settings-card">
                  {campus}
                  {carmen}
                </div>
              </>
            )}
            {!connected && (
              <p>
                You can connect later in Settings. No grades will appear until
                you connect or import a backup.
              </p>
            )}
            <button className="primary full" disabled={busy} onClick={finish}>
              {connected ? "View my grades" : "Go to Settings"}
            </button>
          </>
        ) : (
          <>
            {stage === "carmen" ? carmen : connection}
            <div className="button-row setup-actions">
              {connection && carmen && (
                <button
                  className="secondary"
                  disabled={busy}
                  onClick={() =>
                    advance(stage === "carmen" ? "open" : "carmen")
                  }
                >
                  {stage === "carmen" ? "Use Schoology" : "Use CarmenCanvas"}
                </button>
              )}
              <button
                className="secondary"
                disabled={busy}
                onClick={() => advance(hasGrades ? "courses" : "appearance")}
              >
                Skip for now
              </button>
            </div>
            {importStep && (
              <div className="setup-import-callout">
                <button
                  type="button"
                  className="text-button"
                  disabled={busy}
                  onClick={() => advance("import")}
                >
                  <Upload size={15} aria-hidden="true" />
                  Moving from personal GradeViewer? Import your backup
                </button>
              </div>
            )}
          </>
        )}
      </section>
    </Dialog>
  );
}
