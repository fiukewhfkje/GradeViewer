import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { ArrowRight, BookOpen, Paintbrush } from "lucide-react";
import { GradeDisplaySettings, type useAppearance } from "./Appearance";
import { Dialog } from "./Dialogs";
import "./setup.css";

const themes = [
  { label: "Device", value: "system" },
  { label: "Light", value: "light" },
  { label: "Dark", value: "dark" },
] as const;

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
  const themeGroup = useId();
  useLayoutEffect(() => {
    const intro = stage.current;
    intro?.closest("dialog")?.scrollTo({ top: 0 });
    intro?.focus({ preventScroll: true });
  }, [connected]);

  return (
    <Dialog title="Set up GradeViewer" close={close} dismissible={!busy}>
      <div className="setup-guide">
        <section
          key={String(connected)}
          className="setup-intro"
          ref={stage}
          tabIndex={-1}
          aria-labelledby="setup-stage"
        >
          <span className="setup-stage">{connected ? "2 of 2" : "1 of 2"}</span>
          <span className="setup-icon" aria-hidden="true">
            {connected ? <Paintbrush size={24} /> : <BookOpen size={24} />}
          </span>
          <h3 id="setup-stage">
            {connected ? "Make it yours" : "Connect your grades"}
          </h3>
          <p>
            {connected
              ? "Choose how GradeViewer looks. You can change this any time in Settings."
              : "Connect Schoology to import your classes. GradeViewer saves grades and what-if changes in this browser."}
          </p>
        </section>
        {connected ? (
          <>
            <fieldset className="grade-order setup-theme">
              <legend>Theme</legend>
              {themes.map(({ label, value }) => (
                <label key={value}>
                  <input
                    type="radio"
                    name={themeGroup}
                    checked={appearance.theme === value}
                    onChange={() => appearance.setTheme(value)}
                  />
                  {label}
                </label>
              ))}
            </fieldset>
            <GradeDisplaySettings appearance={appearance} />
            <button className="primary full setup-finish" onClick={close}>
              View my grades <ArrowRight size={17} aria-hidden="true" />
            </button>
            <button className="text-button" onClick={install}>
              Add to Home Screen
            </button>
          </>
        ) : (
          <>
            <div className="setup-connection">{connection}</div>
            <div className="setup-actions">
              <button
                className="text-button"
                disabled={busy}
                onClick={openCarmen}
              >
                Use CarmenCanvas instead
              </button>
              <button className="text-button" disabled={busy} onClick={close}>
                Skip setup
              </button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
