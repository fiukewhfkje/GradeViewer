import { useMemo, useState, type FormEvent } from "react";
import {
  CourseLevelOptions,
  GpaToggle,
  parseSemesterCredits,
  readFormField,
  type GpaEdit,
} from "./GpaSummary";
import { type Course } from "./core/model";
import {
  estimateGpa,
  gpaSemesters,
  type GpaCourseSettings,
  type GpaSettings,
} from "./core/gpa";
import { physicalKey } from "./core/periods";

const defaults: GpaSettings = { weighting: "equal", courses: {} };

function schoologyGpaRows(courses: Course[], settings: GpaSettings) {
  const ids = new Map(
    courses
      .filter(
        (course) => (course.fields.provider ?? "schoology") === "schoology",
      )
      .map((course) => [course.id, physicalKey(course)]),
  );
  return gpaSemesters(courses).flatMap((term) =>
    estimateGpa(courses, term, settings).rows.flatMap((row) => {
      const section = ids.get(row.courseID);
      return section === undefined ? [] : [{ ...row, section }];
    }),
  );
}

export function SetupCourses({
  courses,
  hidden,
  visibilitySaving,
  visibilityError,
  setHidden,
  allowDublinGpa,
  gpa,
  saveGpa,
  disableGpa,
  next,
}: {
  courses: Course[];
  hidden: string[];
  visibilitySaving: boolean;
  visibilityError: string;
  setHidden: (course: Course, hidden: boolean) => Promise<void>;
  allowDublinGpa: boolean;
  gpa?: GpaSettings;
  saveGpa: (edit: GpaEdit) => Promise<boolean>;
  disableGpa?: () => Promise<boolean>;
  next: () => void;
}) {
  const roster = useMemo(
    () =>
      [
        ...new Map(
          courses
            .filter(
              (course) =>
                (course.fields.provider ?? "schoology") === "schoology",
            )
            .map((course) => [physicalKey(course), course]),
        ).entries(),
      ].sort(([, a], [, b]) => a.title.localeCompare(b.title)),
    [courses],
  );
  const suggestedRows = useMemo(
    () =>
      new Map(
        schoologyGpaRows(courses, gpa ?? defaults)
          .reverse()
          .map((row) => [row.section, row]),
      ),
    [courses, gpa],
  );
  const [optedIn, setEnabled] = useState(!!gpa);
  const enabled = allowDublinGpa && optedIn;
  const [weighting, setWeighting] = useState((gpa ?? defaults).weighting);
  const [excludedCourses, setExcludedCourses] = useState(
    () =>
      new Map(
        Array.from(suggestedRows, ([section, row]) => [
          section,
          !!row.override?.excluded,
        ]),
      ),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || visibilitySaving) return;
    if (!enabled) {
      if (gpa && disableGpa) {
        setSaving(true);
        setError("");
        try {
          const cleared = await disableGpa();
          if (cleared) next();
          else setError("Couldn’t save your GPA settings. Try again.");
        } finally {
          setSaving(false);
        }
        return;
      }
      return next();
    }
    const data = new FormData(event.currentTarget);
    const changes = new Map<string, GpaCourseSettings>();
    for (const [section] of roster) {
      if (hidden.includes(section) || !suggestedRows.has(section)) continue;
      const levelValue = readFormField(event.currentTarget, section + ":level");
      const level =
        levelValue === "regular" ||
        levelValue === "honors" ||
        levelValue === "advanced"
          ? levelValue
          : undefined;
      const excluded = data.has(section + ":exclude");
      const submittedCredits =
        weighting === "credits"
          ? readFormField(event.currentTarget, section + ":credits")
          : null;
      const credits = parseSemesterCredits(submittedCredits);
      const before = suggestedRows.get(section)?.override;
      const change: GpaCourseSettings = {};
      if (levelValue !== null && level !== before?.level) change.level = level;
      if (excluded !== !!before?.excluded) change.excluded = excluded;
      if (submittedCredits !== null && credits !== before?.credits)
        change.credits = credits;
      if (Object.keys(change).length) changes.set(section, change);
    }
    setSaving(true);
    setError("");
    try {
      const saved = await saveGpa((current = defaults, latestCourses) => {
        const overrides = { ...current.courses };
        for (const { section, key } of schoologyGpaRows(
          latestCourses,
          current,
        )) {
          const change = changes.get(section);
          if (!change) continue;
          const updated = { ...overrides[key], ...change };
          if (updated.level || updated.excluded || updated.credits)
            overrides[key] = updated;
          else delete overrides[key];
        }
        return { weighting, courses: overrides };
      });
      if (saved) next();
      else setError("Couldn’t save your GPA settings. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="setup-courses" onSubmit={(event) => void submit(event)}>
      <div className="setup-course-body">
        <p>
          Choose which Schoology classes appear in Grades.{" "}
          {allowDublinGpa && "Hidden classes are left out of GPA."}
        </p>
        {allowDublinGpa && (
          <GpaToggle
            checked={enabled}
            disabled={saving}
            onChange={(event) => setEnabled(event.currentTarget.checked)}
          >
            Use Dublin GPA scale
          </GpaToggle>
        )}
        {allowDublinGpa && !enabled && (
          <p className="muted">You can set this up later in Grades under Semester GPA.</p>
        )}
        {enabled && (
          <>
            <p className="muted">
              GradeViewer suggests levels from course names. Review them below
              for your GPA estimate.
            </p>
            <GpaToggle
              checked={weighting === "credits"}
              disabled={saving}
              onChange={(event) =>
                setWeighting(event.currentTarget.checked ? "credits" : "equal")
              }
            >
              Weight by semester credits
            </GpaToggle>
          </>
        )}
        {roster.length === 0 && (
          <p className="muted">No Schoology classes found yet.</p>
        )}
        {visibilityError && (
          <p className="notice error" role="alert">
            {visibilityError}
          </p>
        )}
        {roster.map(([section, course]) => {
          const visible = !hidden.includes(section);
          const row = suggestedRows.get(section);
          const excluded =
            excludedCourses.get(section) ?? !!row?.override?.excluded;
          return (
            <div
              className="setup-course"
              role="group"
              aria-label={course.title}
              key={section}
            >
              <div className="gpa-edit-course-header">
                <strong className="gpa-edit-course-title">
                  {course.title}
                </strong>
                <GpaToggle
                  checked={visible}
                  disabled={saving || visibilitySaving}
                  onChange={(event) =>
                    void setHidden(course, !event.currentTarget.checked)
                  }
                >
                  Show in Grades
                </GpaToggle>
              </div>
              {row && (
                <fieldset
                  className="gpa-form-fieldset"
                  hidden={!enabled || !visible}
                  disabled={!enabled || !visible || saving}
                >
                  <GpaToggle
                    name={section + ":exclude"}
                    checked={excluded}
                    onChange={({ currentTarget: { checked } }) =>
                      setExcludedCourses((current) =>
                        new Map(current).set(section, checked),
                      )
                    }
                  >
                    Exclude from GPA
                  </GpaToggle>
                  <div className="gpa-edit-fields">
                    <label>
                      Course level
                      <select
                        name={section + ":level"}
                        disabled={excluded}
                        defaultValue={row.override?.level ?? ""}
                      >
                        <CourseLevelOptions suggested={row.suggested} />
                      </select>
                    </label>
                    <label hidden={weighting !== "credits"}>
                      Semester credits
                      <input
                        name={section + ":credits"}
                        type="number"
                        autoComplete="off"
                        min="0.001"
                        max="100"
                        step="any"
                        inputMode="decimal"
                        defaultValue={row.override?.credits ?? ""}
                        disabled={weighting !== "credits" || excluded}
                      />
                    </label>
                  </div>
                </fieldset>
              )}
            </div>
          );
        })}
      </div>
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      <button className="primary full" disabled={saving || visibilitySaving}>
        {saving ? "Saving…" : "Continue"}
      </button>
    </form>
  );
}
