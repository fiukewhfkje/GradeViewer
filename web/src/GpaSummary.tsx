import { lowFrameRate } from "./motion";
import "./gpa.css";
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  RotateCcw,
  SlidersHorizontal,
} from "lucide-react";
import {
  Component,
  createRef,
  memo,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type FormEvent,
  type ReactNode,
} from "react";
import { sameCourseScope, type Course, type SourceCourse } from "./core/model";
import {
  estimateGpa,
  validSemesterCredits,
  gpaLetters,
  osuLetters,
  type GpaPolicy,
  gpaSemesters,
  type CourseLevel,
  type GpaLetter,
  type GpaCourseSettings,
  type GpaSettings,
} from "./core/gpa";
import { descriptor } from "./core/periods";
import { Dialog } from "./Dialogs";

export function parseSemesterCredits(
  value: FormDataEntryValue | null | undefined,
) {
  const credits = Number(value);
  return validSemesterCredits(credits) ? credits : undefined;
}

export function readFormField(
  form: HTMLFormElement,
  name: string,
): string | null {
  const field = form.elements.namedItem(name);
  return field instanceof HTMLInputElement || field instanceof HTMLSelectElement
    ? field.value
    : null;
}

const labels: Record<CourseLevel, string> = {
  regular: "Regular",
  honors: "Honors",
  advanced: "AP / IB / CCP",
};
const dublinGuide =
  "https://www.dublinschools.net/fs/resource-manager/view/9fee7ad1-f701-493e-96cf-32b6901e5015";
const osuGuide =
  "https://registrar.osu.edu/student-hub/transcripts-and-verifications/transcript-key/";
const date = new Intl.DateTimeFormat(undefined, {
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
export type GpaEdit = (
  current: GpaSettings | undefined,
  courses: Course[],
) => GpaSettings | undefined;

type DialogView = "setup" | "overview" | "edit";

type GpaShellProps = {
  view: DialogView;
  compact: boolean;
  projected: boolean;
  children: ReactNode;
};

type GpaTransitionStart = { incoming?: Keyframe; outgoing?: Keyframe };

type GpaMotionSnapshot =
  | {
      panel: HTMLElement;
      start: GpaTransitionStart;
      scrollPositions: number[];
      selections: number[];
    }
  | { bar: HTMLElement; listTop: number };

const gpaMotion = { duration: 190, easing: "cubic-bezier(0.22, 1, 0.36, 1)" };
const gpaScrollers = ".gpa-scroll, .gpa-edit-list";

function gpaPanelPose(panel: Element) {
  const { opacity, transform } = getComputedStyle(panel);
  return { opacity, transform };
}

function swapGpaContent(
  incoming: HTMLElement,
  outgoing: HTMLElement,
  x: number,
  y: number,
  start?: GpaTransitionStart,
) {
  const rest = "translate3d(0, 0, 0)";
  incoming.animate(
    [
      start?.incoming ?? {
        opacity: 0,
        transform: `translate3d(${x}px, ${y}px, 0)`,
      },
      { opacity: 1, transform: rest },
    ],
    gpaMotion,
  );
  const animation = outgoing.animate(
    [
      start?.outgoing ?? { opacity: 1, transform: rest },
      { opacity: 0, transform: `translate3d(${-x}px, ${-y}px, 0)` },
    ],
    gpaMotion,
  );
  const remove = () => outgoing.remove();
  void animation.finished.then(remove, remove);
}

class GpaShell extends Component<GpaShellProps> {
  private panel = createRef<HTMLDivElement>();
  private panelExit = createRef<HTMLDivElement>();
  private exitingView?: DialogView;
  private listMotion?: Animation;

  getSnapshotBeforeUpdate(previous: GpaShellProps): GpaMotionSnapshot | null {
    const panel = this.panel.current;
    if (
      !panel?.animate ||
      (previous.view === this.props.view &&
        previous.projected === this.props.projected)
    )
      return null;

    const motion = document.documentElement.dataset.motion;
    const reduced =
      lowFrameRate() ||
      motion === "reduce" ||
      (motion === undefined &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches);

    if (previous.view !== this.props.view) {
      const exitingPanel = this.panelExit.current?.firstElementChild;
      const panelAnimations = panel.getAnimations();
      const exitAnimations = exitingPanel?.getAnimations() ?? [];
      const blockSize = reduced ? "" : getComputedStyle(panel).blockSize;
      const start = reduced
        ? undefined
        : {
            outgoing: panelAnimations.length ? gpaPanelPose(panel) : undefined,
            incoming:
              exitingPanel &&
              exitAnimations.length &&
              this.exitingView === this.props.view
                ? gpaPanelPose(exitingPanel)
                : undefined,
          };
      for (const animation of [...panelAnimations, ...exitAnimations])
        animation.cancel();
      this.listMotion?.cancel();
      this.listMotion = undefined;
      exitingPanel?.remove();
      if (!start) return null;

      const copy = panel.cloneNode(true);
      if (!(copy instanceof HTMLElement)) return null;
      copy.style.blockSize = blockSize;
      copy.querySelector(".gpa-whatif-exit")?.replaceChildren();
      copy.querySelector("[data-dirty]")?.removeAttribute("data-dirty");
      return {
        panel: copy,
        start,
        scrollPositions: Array.from(
          panel.querySelectorAll(gpaScrollers),
          (scroller) => scroller.scrollTop,
        ),
        selections: Array.from(
          panel.querySelectorAll("select"),
          (select) => select.selectedIndex,
        ),
      };
    }

    if (reduced) return null;
    const list = panel.querySelector(".gpa-overview-courses");
    const copy = panel
      .querySelector(".gpa-whatif > .gpa-whatif-bar")
      ?.cloneNode(true);
    if (!list || !(copy instanceof HTMLElement)) return null;
    const reset = copy.querySelector(".gpa-reset");
    if (reset) {
      const label = document.createElement("span");
      label.className = reset.className;
      label.replaceChildren(...reset.childNodes);
      reset.replaceWith(label);
    }
    return { bar: copy, listTop: list.getBoundingClientRect().top };
  }

  componentDidUpdate(
    previous: GpaShellProps,
    _state: unknown,
    snapshot: GpaMotionSnapshot | null,
  ) {
    if (!snapshot || !this.panel.current) return;
    const panel = this.panel.current;
    if ("panel" in snapshot) {
      this.exitingView = previous.view;
      this.panelExit.current?.replaceChildren(snapshot.panel);
      snapshot.panel.querySelectorAll(gpaScrollers).forEach((scroller, index) => {
        scroller.scrollTop = snapshot.scrollPositions[index];
      });
      snapshot.panel.querySelectorAll("select").forEach((select, index) => {
        select.selectedIndex = snapshot.selections[index];
      });
      const forward = previous.view !== "edit" && this.props.view !== "setup";
      swapGpaContent(
        panel,
        snapshot.panel,
        forward ? 16 : -16,
        0,
        snapshot.start,
      );
      return;
    }

    const bar = panel.querySelector<HTMLElement>(
      ".gpa-whatif > .gpa-whatif-bar",
    );
    const list = panel.querySelector<HTMLElement>(".gpa-overview-courses");
    if (!bar || !list) return;
    panel.querySelector(".gpa-whatif-exit")?.replaceChildren(snapshot.bar);
    swapGpaContent(bar, snapshot.bar, 0, this.props.projected ? -4 : 4);
    this.listMotion?.cancel();
    const dy = snapshot.listTop - list.getBoundingClientRect().top;
    if (dy) {
      this.listMotion = list.animate(
        [
          { transform: `translate3d(0, ${dy}px, 0)` },
          { transform: "translate3d(0, 0, 0)" },
        ],
        gpaMotion,
      );
    }
  }

  render() {
    return (
      <div
        className="gpa-shell"
        data-view={this.props.view}
        data-compact={this.props.compact ? "" : undefined}
        data-dirty={this.props.projected ? "true" : undefined}
      >
        <div className="gpa-panel" key={this.props.view} ref={this.panel}>
          {this.props.children}
        </div>
        <div
          className="gpa-panel-exit"
          ref={this.panelExit}
          inert
          aria-hidden="true"
        />
      </div>
    );
  }
}

function semesterLabel(course: SourceCourse, osu: boolean) {
  const { ordinal, start } = descriptor(course);
  const name = osu
    ? course.term.name
    : ordinal === undefined
      ? "Semester"
      : `Semester ${ordinal}`;
  return start === undefined ? name : `${name} · ${date.format(start)}`;
}

export function GpaToggle({
  children,
  ...props
}: Omit<ComponentProps<"input">, "type"> & { children: ReactNode }) {
  return (
    <label className="gpa-check">
      <input {...props} type="checkbox" role="switch" />
      <span className="gpa-toggle-track" aria-hidden="true" />
      {children}
    </label>
  );
}

export function CourseLevelOptions({ suggested }: { suggested: CourseLevel }) {
  return (
    <>
      <option value="">Auto · {labels[suggested]}</option>
      {Object.entries(labels).map(([id, label]) => (
        <option key={id} value={id}>{label}</option>
      ))}
    </>
  );
}

function GpaStat({
  label,
  value,
  actual,
  projected,
}: {
  label: string;
  value?: number;
  actual?: number;
  projected: boolean;
}) {
  const delta =
    projected && value !== undefined && actual !== undefined
      ? Number((value - actual).toFixed(2))
      : undefined;
  const [lastDelta, setLastDelta] = useState<number>();
  if (delta !== undefined && lastDelta !== delta) setLastDelta(delta);
  return (
    <div className="gpa-stat">
      <span className="gpa-stat-label">{label}</span>
      <div className="gpa-stat-score">
        <strong>{value?.toFixed(2) ?? "—"}</strong>
        <span className="gpa-delta" aria-hidden={delta === undefined}>
          {lastDelta !== undefined &&
            `${lastDelta >= 0 ? "+" : ""}${lastDelta.toFixed(2)}`}
        </span>
      </div>
      <small className="gpa-stat-actual" aria-hidden={delta === undefined}>
        {actual !== undefined && `Actual ${actual.toFixed(2)}`}
      </small>
    </div>
  );
}

export const GpaSummary = memo(function GpaSummary({
  courses,
  settings,
  save,
  policy = "dublin",
}: {
  policy?: GpaPolicy;
  courses: Course[];
  settings?: GpaSettings;
  save: (edit: GpaEdit) => Promise<boolean>;
}) {
  const osu = policy === "osu",
    letters = osu ? osuLetters : gpaLetters;
  const title = osu ? "Ohio State semester GPA" : "Semester GPA";
  const [open, setOpen] = useState(false);
  const [period, setPeriod] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [editing, setEditing] = useState<{
    settings: GpaSettings;
    courses: Course[];
    termId: string;
    termLabel: string;
    rows: ReturnType<typeof estimateGpa>["rows"];
  }>();
  const editButton = useRef<HTMLButtonElement>(null);
  const overviewBody = useRef<HTMLDivElement>(null);
  const weightingInput = useRef<HTMLInputElement>(null);
  const lastChangedCourse = useRef<string>(undefined);
  const [weighting, setWeighting] = useState(
    settings?.weighting ?? (osu ? "credits" : "equal"),
  );
  const [excludedCourses, setExcludedCourses] = useState(
    () => new Set<string>(),
  );
  const [projectedGrades, setProjectedGrades] = useState<
    Partial<Record<string, GpaLetter>>
  >({});
  const terms = useMemo(() => gpaSemesters(courses), [courses]);
  const term = terms.find(({ id }) => id === period) ?? terms[0];
  if (period && period !== term?.id) setPeriod("");
  const result = useMemo(
    () =>
      term && settings
        ? estimateGpa(courses, term, settings, {}, policy)
        : undefined,
    [courses, term, settings, policy],
  );
  const overrides = useMemo(() => {
    const eligible: Partial<Record<string, GpaLetter>> = {};
    for (const { key, canProject } of result?.rows ?? []) {
      const letter = projectedGrades[key];
      if (canProject && letter) eligible[key] = letter;
    }
    return eligible;
  }, [result, projectedGrades]);
  const changedCount = Object.keys(overrides).length;
  const hasProjection = changedCount > 0;
  if (Object.keys(projectedGrades).length !== changedCount)
    setProjectedGrades(overrides);
  const projection = useMemo(
    () =>
      term && settings && hasProjection
        ? estimateGpa(courses, term, settings, overrides, policy)
        : undefined,
    [courses, term, settings, hasProjection, overrides, policy],
  );
  const activeResult = hasProjection && result ? projection : result;
  const view: DialogView | undefined =
    open && (term || editing)
      ? editing
        ? "edit"
        : settings
          ? "overview"
          : "setup"
      : undefined;
  const previousView = useRef<DialogView>(undefined);
  useLayoutEffect(() => {
    const previous = previousView.current;
    previousView.current = view;
    if (view === "edit") weightingInput.current?.focus({ preventScroll: true });
    if (view === "overview" && previous)
      editButton.current?.focus({ preventScroll: true });
  }, [view]);

  if (!term && !editing) return null;
  function closeDialog() {
    setOpen(false);
    setEditing(undefined);
    setSaveError("");
    lastChangedCourse.current = undefined;
    setProjectedGrades({});
  }
  function resetProjection() {
    const pickers = Array.from(
      overviewBody.current?.querySelectorAll("select") ?? [],
    ).filter((picker) => picker.dataset.courseKey !== undefined);
    const last = pickers.find(
      (picker) => picker.dataset.courseKey === lastChangedCourse.current,
    );
    (last ?? pickers[0] ?? editButton.current)?.focus();
    setProjectedGrades({});
  }
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!editing || saving) return;
    setSaveError("");
    const form = e.currentTarget,
      data = new FormData(form);
    const weighting = data.get("weighting") === "credits" ? "credits" : "equal";
    const edits: { key: string; course?: Course; change: GpaCourseSettings }[] =
      [];
    for (const row of editing.rows) {
      const level = osu ? null : readFormField(form, row.key + ":level"),
        submittedCredits =
          weighting === "credits"
            ? readFormField(form, row.key + ":credits")
            : null,
        excluded = data.has(row.key + ":exclude"),
        letter = osu
          ? osuLetters.find(
              (l) => l === readFormField(form, row.key + ":letter"),
            )
          : undefined;
      const override =
        level === "regular" || level === "honors" || level === "advanced"
          ? level
          : undefined;
      const before = editing.settings.courses[row.key];
      const credit = parseSemesterCredits(submittedCredits);
      const change: GpaCourseSettings = {
        ...(level !== null && override !== before?.level
          ? { level: override }
          : {}),
        ...(submittedCredits !== null && credit !== before?.credits
          ? { credits: credit }
          : {}),
        ...(excluded !== !!before?.excluded ? { excluded } : {}),
        ...(osu && letter !== before?.letter ? { letter } : {}),
      };
      if (Object.keys(change).length)
        edits.push({
          key: row.key,
          course: editing.courses.find((c) => c.id === row.courseID),
          change,
        });
    }
    setSaving(true);
    try {
      if (
        await save((current, latestCourses) => {
          if (!current) return;
          const next = { ...current, courses: { ...current.courses } };
          if (weighting !== editing.settings.weighting)
            next.weighting = weighting;
          const latestTerms = edits.length ? gpaSemesters(latestCourses) : [];
          const sameTerm = latestTerms.find((t) => t.id === editing.termId);
          const rows = (sameTerm ? [sameTerm] : latestTerms).flatMap(
            (t) => estimateGpa(latestCourses, t, current, {}, policy).rows,
          );
          for (const { key, course, change } of edits) {
            const liveCourse =
              course && latestCourses.find((c) => sameCourseScope(course, c));
            if (!liveCourse) return;
            const matches = rows.filter(
              (row) => row.courseID === liveCourse.id,
            );
            if (matches.length !== 1) return;
            const targetKey = matches[0].key;
            const updated = {
              ...(next.courses[targetKey] ?? next.courses[key]),
              ...change,
            };
            if (key !== targetKey) delete next.courses[key];
            if (
              updated.level ||
              updated.credits ||
              updated.excluded ||
              updated.letter
            )
              next.courses[targetKey] = updated;
            else delete next.courses[targetKey];
          }
          return next;
        })
      ) {
        delete form.dataset.dirty;
        setEditing(undefined);
      } else {
        setSaveError(
          "Couldn’t save GPA settings because the course list changed. Cancel and reopen Edit courses to try again.",
        );
      }
    } finally {
      setSaving(false);
    }
  }
  return (
    <>
      <button
        type="button"
        className="gpa-card gpa-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={(event) => {
          event.currentTarget.focus({ preventScroll: true });
          setOpen(true);
        }}
      >
        <span className="gpa-trigger-main">
          <strong>{title}</strong>
        </span>
        <span className="gpa-trigger-meta">
          {result?.weighted !== undefined && result.unweighted !== undefined ? (
            <span className="gpa-trigger-scores">
              {!osu && (
                <span>
                  <strong>{result.weighted.toFixed(2)}</strong>
                  <small aria-hidden="true">W</small>
                  <span className="sr-only">weighted</span>
                </span>
              )}
              <span>
                <strong>{result.unweighted.toFixed(2)}</strong>
                {!osu && (
                  <>
                    <small aria-hidden="true">UW</small>
                    <span className="sr-only">unweighted</span>
                  </>
                )}
              </span>
            </span>
          ) : settings ? (
            <span>Unavailable</span>
          ) : (
            <span className="gpa-setup-badge">Set up</span>
          )}
          <ChevronRight size={16} aria-hidden="true" />
        </span>
      </button>
      {view && (
        <Dialog title={title} close={closeDialog} dismissible={!saving}>
          <GpaShell
            view={view}
            compact={
              view !== "setup" &&
              (editing?.rows.length ?? result?.rows.length ?? 0) <= 2
            }
            projected={hasProjection}
          >
            {editing ? (
              <form
                key={editing.termId}
                className="gpa-edit-form"
                data-backdrop-guard="true"
                onInput={({ currentTarget: form }) => {
                  const dirty = Array.from(form.elements).some((field) => {
                    if (field instanceof HTMLSelectElement)
                      return !field.selectedOptions[0]?.defaultSelected;
                    if (!(field instanceof HTMLInputElement)) return false;
                    if (field === weightingInput.current)
                      return (
                        field.checked !== (editing.settings.weighting === "credits")
                      );
                    if (field.type === "checkbox")
                      return field.checked !== field.defaultChecked;
                    return (
                      field.validity.badInput || field.value !== field.defaultValue
                    );
                  });
                  if (dirty) form.dataset.dirty = "true";
                  else delete form.dataset.dirty;
                }}
                onSubmit={submit}
              >
                <div className="gpa-edit-body gpa-scroll">
                  <div className="gpa-edit-intro">
                    <strong>Editing · {editing.termLabel}</strong>
                    <p className="muted">
                      {osu
                        ? "Use the semester credits from your schedule."
                        : "Check the suggested level for each course."}
                    </p>
                  </div>
                  {saveError && (
                    <p className="notice" role="alert">
                      {saveError}
                    </p>
                  )}
                  <fieldset className="gpa-form-fieldset" disabled={saving}>
                    <div className="gpa-weighting">
                      <GpaToggle
                        ref={weightingInput}
                        name="weighting"
                        value="credits"
                        checked={weighting === "credits"}
                        onChange={(e) =>
                          setWeighting(e.target.checked ? "credits" : "equal")
                        }
                      >
                        Weight by semester credits
                      </GpaToggle>
                    </div>
                    <div className="gpa-edit-list">
                      {editing.rows.map((row) => (
                        <div
                          key={row.key}
                          role="group"
                          aria-label={row.title}
                          className="gpa-edit-course"
                        >
                          <div className="gpa-edit-course-header">
                            <strong className="gpa-edit-course-title">
                              {row.title}
                            </strong>
                            <GpaToggle
                              name={row.key + ":exclude"}
                              defaultChecked={
                                editing.settings.courses[row.key]?.excluded
                              }
                              onChange={({ currentTarget: { checked } }) => {
                                setExcludedCourses((current) => {
                                  const next = new Set(current);
                                  if (checked) next.add(row.key);
                                  else next.delete(row.key);
                                  return next;
                                });
                              }}
                            >
                              Exclude from GPA
                            </GpaToggle>
                          </div>
                          <div className="gpa-edit-fields">
                            <label hidden={osu}>
                              Level
                              <select
                                name={row.key + ":level"}
                                disabled={osu || excludedCourses.has(row.key)}
                                defaultValue={
                                  editing.settings.courses[row.key]?.level ?? ""
                                }
                              >
                                <CourseLevelOptions suggested={row.suggested} />
                              </select>
                            </label>
                            {osu && (
                              <label>
                                GPA letter override
                                <select
                                  name={row.key + ":letter"}
                                  disabled={excludedCourses.has(row.key)}
                                  defaultValue={
                                    editing.settings.courses[row.key]?.letter ??
                                    ""
                                  }
                                >
                                  <option value="">Use Carmen letter</option>
                                  {osuLetters.map((letter) => (
                                    <option key={letter}>{letter}</option>
                                  ))}
                                </select>
                              </label>
                            )}
                            <label hidden={weighting !== "credits"}>
                              Semester credits
                              <input
                                name={row.key + ":credits"}
                                type="number"
                                autoComplete="off"
                                disabled={
                                  weighting !== "credits" ||
                                  excludedCourses.has(row.key)
                                }
                                min="0.001"
                                max="100"
                                step="any"
                                inputMode="decimal"
                                defaultValue={
                                  editing.settings.courses[row.key]?.credits ??
                                  ""
                                }
                              />
                            </label>
                          </div>
                        </div>
                      ))}
                    </div>
                  </fieldset>
                </div>
                <div className="button-row gpa-edit-footer">
                  <button
                    type="button"
                    className="secondary"
                    disabled={saving}
                    onClick={(e) => {
                      const form = e.currentTarget.closest("form");
                      if (form) delete form.dataset.dirty;
                      setSaveError("");
                      setEditing(undefined);
                    }}
                  >
                    Cancel
                  </button>
                  <button className="primary" disabled={saving}>
                    Save GPA settings
                  </button>
                </div>
              </form>
            ) : (
              <div className="gpa-overview-body gpa-scroll" ref={overviewBody}>
                {!settings ? (
                  <div className="gpa-setup">
                    <p className="muted">
                      {osu
                        ? "Estimate GPA using Ohio State letter points. Enter semester credits and any missing letters here. Your estimate may differ from your transcript."
                        : "Estimate your weighted and unweighted GPA using the Dublin City Schools scale."}
                    </p>
                    <button
                      type="button"
                      className="primary full"
                      disabled={saving}
                      onClick={async () => {
                        if (saving) return;
                        setSaving(true);
                        try {
                          await save(
                            (current) =>
                              current ?? {
                                weighting: osu ? "credits" : "equal",
                                courses: {},
                              },
                          );
                        } finally {
                          setSaving(false);
                        }
                      }}
                    >
                      {saving
                        ? "Saving…"
                        : osu
                          ? "Use Ohio State GPA scale"
                          : "Use Dublin GPA scale"}
                    </button>
                  </div>
                ) : (
                  term && (
                    <>
                      <div className="gpa-dialog-bar">
                        {terms.length > 1 ? (
                          <select
                            aria-label="Semester"
                            value={term.id}
                            onChange={(e) => {
                              setPeriod(e.currentTarget.value);
                              lastChangedCourse.current = undefined;
                              setProjectedGrades({});
                            }}
                          >
                            {terms.map(({ id, course }) => (
                              <option key={id} value={id}>
                                {semesterLabel(course, osu)}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <span className="muted">
                            {semesterLabel(term.course, osu)}
                          </span>
                        )}
                        <button
                          ref={editButton}
                          type="button"
                          className="secondary gpa-edit-button"
                          onClick={() => {
                            if (!result) return;
                            setSaveError("");
                            setWeighting(settings.weighting);
                            setExcludedCourses(
                              new Set(
                                result.rows
                                  .filter((row) => row.override?.excluded)
                                  .map((row) => row.key),
                              ),
                            );
                            setEditing({
                              settings,
                              courses,
                              termId: term.id,
                              termLabel: semesterLabel(term.course, osu),
                              rows: result.rows,
                            });
                          }}
                        >
                          <SlidersHorizontal size={16} aria-hidden="true" />
                          Edit courses
                        </button>
                      </div>
                      <div
                        className={
                          hasProjection ? "gpa-hero is-projected" : "gpa-hero"
                        }
                        role="status"
                        aria-label={
                          hasProjection
                            ? "What-if GPA estimate"
                            : "Semester GPA estimate"
                        }
                      >
                        <div className="gpa-hero-grid">
                          {!osu && (
                            <GpaStat
                              label="Weighted"
                              value={activeResult?.weighted}
                              actual={result?.weighted}
                              projected={hasProjection}
                            />
                          )}
                          <GpaStat
                            label={osu ? "Semester GPA" : "Unweighted"}
                            value={activeResult?.unweighted}
                            actual={result?.unweighted}
                            projected={hasProjection}
                          />
                        </div>
                        <div className="gpa-whatif">
                          <div
                            className={
                              hasProjection
                                ? "gpa-whatif-bar is-projected"
                                : "gpa-whatif-bar"
                            }
                          >
                            {hasProjection ? (
                              <>
                                <span>
                                  What-if · {changedCount}{" "}
                                  {changedCount === 1 ? "course" : "courses"}{" "}
                                  changed
                                </span>
                                <button
                                  type="button"
                                  className="gpa-reset"
                                  onClick={resetProjection}
                                >
                                  <RotateCcw size={14} aria-hidden="true" />
                                  Reset
                                </button>
                              </>
                            ) : (
                              <span>
                                Change any course grade below to test a what-if
                                GPA.
                              </span>
                            )}
                          </div>
                          <div
                            className="gpa-whatif-exit"
                            inert
                            aria-hidden="true"
                          />
                        </div>
                      </div>
                    </>
                  )
                )}
                <div className="gpa-overview-courses">
                  {settings && term && (
                    <>
                      {activeResult && activeResult.incomplete > 0 && (
                        <p className="muted gpa-partial" role="status">
                          Partial estimate · {activeResult.incomplete}{" "}
                          {activeResult.incomplete === 1 ? "course" : "courses"}{" "}
                          missing grades or credits
                        </p>
                      )}
                      <ul className="gpa-course-list">
                        {(result?.rows ?? []).map((row) => {
                          const override = overrides[row.key];
                          const level = row.override?.level ?? row.suggested;
                          return (
                            <li key={row.key}>
                              <div className="gpa-course-info">
                                <strong>{row.title}</strong>
                                <small>
                                  {row.reason ??
                                    (osu
                                      ? row.override?.letter
                                        ? "Local GPA letter"
                                        : "Carmen letter"
                                      : labels[level])}
                                  {settings.weighting === "credits" &&
                                  row.override?.credits
                                    ? ` · ${row.override.credits} cr`
                                    : ""}
                                  {row.conflict &&
                                    " · Letter and percent differ"}
                                </small>
                              </div>
                              <div className="gpa-course-grade">
                                {row.canProject ? (
                                  <>
                                    {override && (
                                      <span className="gpa-grade-origin">
                                        {row.grade ?? "—"} →
                                      </span>
                                    )}
                                    <div
                                      className={
                                        override
                                          ? "gpa-grade-picker is-projected"
                                          : "gpa-grade-picker"
                                      }
                                    >
                                      <span
                                        className="gpa-grade-pill-label"
                                        aria-hidden="true"
                                      >
                                        {override ?? row.grade ?? "—"}
                                      </span>
                                      <ChevronDown
                                        size={14}
                                        aria-hidden="true"
                                      />
                                      <select
                                        className="gpa-grade-select"
                                        aria-label={`What-if grade for ${row.title}`}
                                        data-course-key={row.key}
                                        value={override ?? ""}
                                        onChange={(e) => {
                                          const letter = letters.find(
                                            (value) =>
                                              value === e.target.value &&
                                              value !== row.grade,
                                          );
                                          lastChangedCourse.current = row.key;
                                          setProjectedGrades((current) => {
                                            const next = { ...current };
                                            if (letter) next[row.key] = letter;
                                            else delete next[row.key];
                                            return next;
                                          });
                                        }}
                                      >
                                        <option value="">
                                          {row.grade
                                            ? `${row.grade} (current)`
                                            : "No grade"}
                                        </option>
                                        {letters.map((letter) => (
                                          <option key={letter} value={letter}>
                                            {letter}
                                          </option>
                                        ))}
                                      </select>
                                    </div>
                                  </>
                                ) : (
                                  <strong className="gpa-grade-static">
                                    {row.grade ?? "—"}
                                  </strong>
                                )}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    </>
                  )}
                  <p className="gpa-footer">
                    <a
                      href={osu ? osuGuide : dublinGuide}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {osu ? "Ohio State scale" : "Dublin scale"}
                      <ExternalLink size={13} aria-hidden="true" />
                    </a>
                    {settings && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>
                          {settings.weighting === "equal"
                            ? "Courses count equally"
                            : "Weighted by credits"}
                        </span>
                      </>
                    )}
                  </p>
                </div>
              </div>
            )}
          </GpaShell>
        </Dialog>
      )}
    </>
  );
});
