import "./gpa.css";
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  RotateCcw,
  SlidersHorizontal,
} from "lucide-react";
import {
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

function semesterLabel(course: SourceCourse, osu: boolean) {
  const { ordinal, start } = descriptor(course);
  const name = osu
    ? course.term.name
    : ordinal === undefined
      ? "Semester"
      : `Semester ${ordinal}`;
  return start === undefined ? name : `${name} · ${date.format(start)}`;
}

function GpaToggle({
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

function GpaStat({
  label,
  value,
  actual,
}: {
  label: string;
  value?: number;
  actual?: number;
}) {
  const delta =
    value !== undefined && actual !== undefined
      ? Number((value - actual).toFixed(2))
      : undefined;
  return (
    <div className="gpa-stat">
      <span className="gpa-stat-label">{label}</span>
      <div className="gpa-stat-score">
        <strong>{value?.toFixed(2) ?? "—"}</strong>
        {delta !== undefined && (
          <span className="gpa-delta">
            {delta >= 0 ? "+" : ""}
            {delta.toFixed(2)}
          </span>
        )}
      </div>
      {delta !== undefined && (
        <small className="gpa-stat-actual">Actual {actual?.toFixed(2)}</small>
      )}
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
  const weightingInput = useRef<HTMLInputElement>(null);
  const restoreEditFocus = useRef(false);
  useLayoutEffect(() => {
    if (editing) {
      restoreEditFocus.current = true;
      weightingInput.current?.focus({ preventScroll: true });
    } else if (restoreEditFocus.current) {
      restoreEditFocus.current = false;
      editButton.current?.focus({ preventScroll: true });
    }
  }, [editing]);
  const [weighting, setWeighting] = useState(
    settings?.weighting ?? (osu ? "credits" : "equal"),
  );
  const [projectedGrades, setProjectedGrades] = useState<
    Partial<Record<string, GpaLetter>>
  >({});
  const changedCount = Object.values(projectedGrades).filter(Boolean).length;
  const hasProjection = changedCount > 0;
  const terms = useMemo(() => gpaSemesters(courses), [courses]);
  const term = terms.find(({ id }) => id === period) ?? terms[0];
  const result = useMemo(
    () =>
      term && settings
        ? estimateGpa(courses, term, settings, {}, policy)
        : undefined,
    [courses, term, settings, policy],
  );
  const projection = useMemo(
    () =>
      term && settings && hasProjection
        ? estimateGpa(courses, term, settings, projectedGrades, policy)
        : undefined,
    [courses, term, settings, hasProjection, projectedGrades, policy],
  );
  const activeResult = hasProjection && result ? projection : result;
  if (!term && !editing) return null;
  function closeDialog() {
    setOpen(false);
    setEditing(undefined);
    setSaveError("");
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
      const level = data.get(row.key + ":level"),
        credits = Number(data.get(row.key + ":credits")),
        excluded = data.has(row.key + ":exclude"),
        letter = osuLetters.find((l) => l === data.get(row.key + ":letter"));
      const override =
        level === "regular" || level === "honors" || level === "advanced"
          ? level
          : undefined;
      const before = editing.settings.courses[row.key];
      const credit = credits > 0 ? credits : undefined;
      const change: GpaCourseSettings = {
        ...(!osu && override !== before?.level ? { level: override } : {}),
        ...(credit !== before?.credits ? { credits: credit } : {}),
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
        onClick={() => setOpen(true)}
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
      {open && (
        <Dialog title={title} close={closeDialog} dismissible={!saving}>
          <div className="gpa-dialog-body">
            {editing ? (
              <form
                key={editing.termId}
                className="gpa-edit-form"
                onSubmit={submit}
              >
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
                          >
                            Exclude from GPA
                          </GpaToggle>
                        </div>
                        <div className="gpa-edit-fields">
                          <label hidden={osu}>
                            Level
                            <select
                              name={row.key + ":level"}
                              defaultValue={
                                editing.settings.courses[row.key]?.level ?? ""
                              }
                            >
                              <option value="">
                                Auto · {labels[row.suggested]}
                              </option>
                              {Object.entries(labels).map(([id, label]) => (
                                <option key={id} value={id}>
                                  {label}
                                </option>
                              ))}
                            </select>
                          </label>
                          {osu && (
                            <label>
                              GPA letter override
                              <select
                                name={row.key + ":letter"}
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
                              min={
                                weighting === "credits" ? "0.001" : undefined
                              }
                              max={weighting === "credits" ? "100" : undefined}
                              step="any"
                              inputMode="decimal"
                              defaultValue={
                                editing.settings.courses[row.key]?.credits ?? ""
                              }
                            />
                          </label>
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="button-row">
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
                </fieldset>
              </form>
            ) : !settings ? (
              <>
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
              </>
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
                          actual={hasProjection ? result?.weighted : undefined}
                        />
                      )}
                      <GpaStat
                        label={osu ? "Semester GPA" : "Unweighted"}
                        value={activeResult?.unweighted}
                        actual={hasProjection ? result?.unweighted : undefined}
                      />
                    </div>
                    <div className="gpa-whatif-bar">
                      {hasProjection ? (
                        <>
                          <span>
                            What-if · {changedCount}{" "}
                            {changedCount === 1 ? "course" : "courses"} changed
                          </span>
                          <button
                            type="button"
                            className="gpa-reset"
                            onClick={() => setProjectedGrades({})}
                          >
                            <RotateCcw size={14} aria-hidden="true" />
                            Reset
                          </button>
                        </>
                      ) : (
                        <span>
                          Change any course grade below to test a what-if GPA.
                        </span>
                      )}
                    </div>
                  </div>
                  {activeResult && activeResult.incomplete > 0 && (
                    <p className="muted gpa-partial" role="status">
                      Partial estimate · {activeResult.incomplete}{" "}
                      {activeResult.incomplete === 1 ? "course" : "courses"}{" "}
                      missing grades or credits
                    </p>
                  )}
                  <ul className="gpa-course-list">
                    {(result?.rows ?? []).map((row) => {
                      const override = projectedGrades[row.key];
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
                              {row.conflict && " · Letter and percent differ"}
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
                                  <ChevronDown size={14} aria-hidden="true" />
                                  <select
                                    className="gpa-grade-select"
                                    aria-label={`What-if grade for ${row.title}`}
                                    value={override ?? ""}
                                    onChange={(e) => {
                                      const letter = letters.find(
                                        (value) =>
                                          value === e.target.value &&
                                          value !== row.grade,
                                      );
                                      setProjectedGrades((current) => ({
                                        ...current,
                                        [row.key]: letter,
                                      }));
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
              )
            )}
            {!editing && (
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
            )}
          </div>
        </Dialog>
      )}
    </>
  );
});
