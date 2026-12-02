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
import {
  sameCourseScope,
  type Course,
  type SourceCourse,
} from "./core/model";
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

const labels: Record<CourseLevel, string> = {
  regular: "Regular",
  honors: "Honors",
  advanced: "AP / IB / eligible CCP",
};
const dublinGuide =
  "https://www.dublinschools.net/fs/resource-manager/view/9fee7ad1-f701-493e-96cf-32b6901e5015";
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
  const [projectedGrades, setProjectedGrades] =
    useState<Partial<Record<string, GpaLetter>>>();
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
      term && settings && projectedGrades
        ? estimateGpa(courses, term, settings, projectedGrades, policy)
        : undefined,
    [courses, term, settings, projectedGrades, policy],
  );
  if (!term && !editing) return null;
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
            const matches = rows.filter((row) => row.courseID === liveCourse.id);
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
    <details className="gpa-card">
      <summary>
        <strong>{osu ? "Ohio State semester GPA" : "Semester GPA"}</strong>
        <span className={result?.weighted !== undefined ? "grade" : "muted"}>
          {result?.weighted !== undefined
            ? osu
              ? result.unweighted!.toFixed(2)
              : `${result.weighted.toFixed(2)} / ${result.unweighted!.toFixed(2)}`
            : settings
              ? "Unavailable"
              : "Set up"}
        </span>
      </summary>
      <div className="disclosure-surface" aria-hidden="true" />
      <div className="disclosure-clip">
        <div className="gpa-content disclosure-body">
          {result?.weighted !== undefined && (
          <p className="muted">
            {osu
              ? "Estimate · enter credits from your schedule"
              : "Weighted / unweighted estimate"}
          </p>
        )}
        {!editing && (!settings || !result) ? (
          <>
            <p className="muted">
              {osu
                ? "Estimate GPA using Ohio State letter points. Course credits and any missing letters are entered locally. Carmen totals are estimates, not transcript grades."
                : "Estimate your GPA with the Dublin City Schools scale."}
            </p>
            <button
              className="primary"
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
          <>
            <div className="gpa-toolbar">
              {terms.length > 1 ? (
                <select
                  aria-label="Semester"
                  value={editing?.termId ?? term?.id}
                  disabled={!!editing}
                  onChange={(e) => {
                    setPeriod(e.target.value);
                    if (projectedGrades) setProjectedGrades({});
                  }}
                >
                  {editing ? (
                    <option value={editing.termId}>
                      {editing.termLabel}
                    </option>
                  ) : (
                    terms.map(({ id, course }) => (
                      <option key={id} value={id}>
                        {semesterLabel(course, osu)}
                      </option>
                    ))
                  )}
                </select>
              ) : (
                <span>
                  {editing?.termLabel ??
                    (term && semesterLabel(term.course, osu))}
                </span>
              )}
              {!editing && (
                <div className="gpa-actions">
                  {!projectedGrades && (
                    <button
                      ref={editButton}
                      className="gpa-edit"
                      onClick={() => {
                        if (!settings || !term || !result) return;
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
                      Edit courses
                    </button>
                  )}
                  <button
                    className="gpa-edit"
                    onClick={() =>
                      setProjectedGrades(projectedGrades ? undefined : {})
                    }
                  >
                    {projectedGrades ? "Done" : "What-if GPA"}
                  </button>
                </div>
              )}
            </div>
            {result && result.incomplete > 0 && (
              <p className="muted" role="status">
                Partial estimate · {result.incomplete}{" "}
                {result.incomplete === 1 ? "course" : "courses"} missing
                grades or credits
              </p>
            )}
            {editing ? (
              <form key={editing.termId} onSubmit={submit}>
                {saveError && (
                  <p className="notice" role="alert">
                    {saveError}
                  </p>
                )}
                <fieldset className="gpa-form-fieldset" disabled={saving}>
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
                  {editing.rows.map((row) => (
                    <fieldset key={row.key} className="gpa-course">
                      <legend>{row.title}</legend>
                      <div className="gpa-fields">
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
                              {osuLetters.map((l) => (
                                <option key={l}>{l}</option>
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
                      <GpaToggle
                        name={row.key + ":exclude"}
                        defaultChecked={
                          editing.settings.courses[row.key]?.excluded
                        }
                      >
                        Exclude from GPA
                      </GpaToggle>
                    </fieldset>
                  ))}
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
            ) : (
              <>
                {projection && (
                  <div
                    className="gpa-projection"
                    role="status"
                    aria-label="What-if GPA estimate"
                  >
                    <strong>What-if GPA</strong>
                    <span className="grade">
                      {projection.weighted === undefined
                        ? "Unavailable"
                        : osu
                          ? projection.unweighted!.toFixed(2)
                          : `${projection.weighted.toFixed(2)} / ${projection.unweighted!.toFixed(2)}`}
                    </span>
                    {projection.incomplete > 0 && (
                      <small className="muted">Partial estimate</small>
                    )}
                  </div>
                )}
                <ul className="gpa-list">
                  {result?.rows.map((row) => (
                    <li key={row.key}>
                      <span>
                        {row.title}
                        <small>
                          {row.reason ??
                            (osu
                              ? row.override?.letter
                                ? "Local GPA letter"
                                : "Carmen letter"
                              : labels[row.override?.level ?? row.suggested])}
                          {row.conflict && " · Letter and percent differ"}
                        </small>
                      </span>
                      {projectedGrades && row.canProject ? (
                        <select
                          className="gpa-letter"
                          aria-label={`What-if grade for ${row.title}`}
                          value={projectedGrades[row.key] ?? ""}
                          onChange={(e) => {
                            const letter = letters.find(
                              (value) => value === e.target.value,
                            );
                            setProjectedGrades({
                              ...projectedGrades,
                              [row.key]: letter,
                            });
                          }}
                        >
                          <option value="">
                            {row.grade
                              ? `${row.grade} (current)`
                              : "No grade"}
                          </option>
                          {letters.map((letter) => (
                            <option key={letter}>{letter}</option>
                          ))}
                        </select>
                      ) : (
                        <strong>{row.grade ?? "—"}</strong>
                      )}
                    </li>
                  ))}
                </ul>
              </>
            )}
            <p className="muted gpa-footer">
              <a
                href={
                  osu
                    ? "https://registrar.osu.edu/student-hub/transcripts-and-verifications/transcript-key/"
                    : dublinGuide
                }
                target="_blank"
                rel="noopener noreferrer"
              >
                {osu ? "Ohio State scale" : "Dublin scale"}
              </a>
              {" · "}
              {(editing?.settings ?? settings)?.weighting === "equal"
                ? "Courses count equally"
                : "Weighted by credits"}
            </p>
          </>
        )}
        </div>
      </div>
    </details>
  );
});
