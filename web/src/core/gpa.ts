import { type SourceCourse, normalize } from "./model";
import { boundary, day, descriptor, physicalKey, semester } from "./periods";

export type CourseLevel = "regular" | "honors" | "advanced";
export interface GpaCourseSettings {
  level?: CourseLevel;
  credits?: number;
  excluded?: boolean;
  letter?: GpaLetter;
}
export interface GpaSettings {
  weighting: "equal" | "credits";
  courses: Record<string, GpaCourseSettings>;
}

const scale = [
  ["A", 93, 4],
  ["A-", 90, 3.67],
  ["B+", 87, 3.33],
  ["B", 83, 3],
  ["B-", 80, 2.67],
  ["C+", 77, 2.33],
  ["C", 73, 2],
  ["C-", 70, 1.67],
  ["D+", 67, 1.33],
  ["D", 63, 1],
  ["D-", 60, 0.67],
  ["F", 0, 0],
] as const;
export type GpaLetter = (typeof scale)[number][0] | "E";
export type GpaPolicy = "dublin" | "osu";
const osuScale = [
  ["A", 0, 4],
  ["A-", 0, 3.7],
  ["B+", 0, 3.3],
  ["B", 0, 3],
  ["B-", 0, 2.7],
  ["C+", 0, 2.3],
  ["C", 0, 2],
  ["C-", 0, 1.7],
  ["D+", 0, 1.3],
  ["D", 0, 1],
  ["E", 0, 0],
] as const;
export const osuLetters = osuScale.map(([letter]) => letter);
export const gpaLetters = scale.map(([letter]) => letter);

export function validSemesterCredits(
  value: number | undefined,
): value is number {
  return (
    value !== undefined && Number.isFinite(value) && value > 0 && value <= 100
  );
}

export function dublinGrade(percent: number | undefined) {
  if (percent === undefined || percent < 0 || !Number.isFinite(percent)) return;
  const rounded = Math.round(percent);
  return scale.find(([, cutoff]) => rounded >= cutoff);
}

export function suggestLevel(title: string): CourseLevel {
  const name = normalize(title);
  if (
    /\b(?:ap|advanced placement|ib)\b/.test(
      name.replace(/\bpre[ -]+(?:ap|ib)\b/g, ""),
    )
  )
    return "advanced";
  return /\bhonou?rs\b/.test(name) ? "honors" : "regular";
}

function semesterKey(c: SourceCourse) {
  const { kind, ordinal, start, end } = descriptor(c);
  if (kind !== "semester") return;
  if (c.fields.provider === "carmen")
    return JSON.stringify([
      "carmen",
      c.fields.provider_account,
      c.fields.enrollment_term_id,
    ]);
  return start !== undefined && end !== undefined
    ? JSON.stringify([ordinal, day(start), day(end)])
    : JSON.stringify([ordinal, c.term.id]);
}

function campusSemesterMatches(a: SourceCourse, b: SourceCourse) {
  const providers = new Set([
    a.fields.provider ?? "schoology",
    b.fields.provider ?? "schoology",
  ]);
  if (!providers.has("campus") || !providers.has("schoology")) return false;
  const x = descriptor(a),
    y = descriptor(b);
  if (
    x.kind !== "semester" ||
    y.kind !== "semester" ||
    x.ordinal === undefined ||
    x.ordinal !== y.ordinal ||
    x.start === undefined ||
    x.end === undefined ||
    y.start === undefined ||
    y.end === undefined
  )
    return false;
  const duration = Math.max(x.end - x.start, y.end - y.start);
  return (
    duration > 0 &&
    Math.min(x.end, y.end) - Math.max(x.start, y.start) >= duration * 0.75
  );
}
function semesterAssignments(courses: SourceCourse[]) {
  const terms = new Map<string, SourceCourse>();
  const assignments = new Map<SourceCourse, string>();
  const campus = new Map<SourceCourse, string>();
  for (const course of courses) {
    const id = semesterKey(course);
    if (id === undefined) continue;
    if (course.fields.provider === "campus") campus.set(course, id);
    else {
      terms.set(id, course);
      assignments.set(course, id);
    }
  }
  const schoology = [...terms].filter(
    ([, course]) => (course.fields.provider ?? "schoology") === "schoology",
  );
  const otherTermIDs = new Set(terms.keys());
  for (const [course, key] of campus) {
    const matches = schoology.filter(([, term]) =>
      campusSemesterMatches(course, term),
    );
    const id =
      matches.length === 1
        ? matches[0][0]
        : otherTermIDs.has(key)
          ? JSON.stringify(["campus", key])
          : key;
    if (matches.length !== 1) terms.set(id, course);
    assignments.set(course, id);
  }
  return { terms, assignments };
}

export function gpaSemesters(courses: SourceCourse[], now = Date.now()) {
  const { terms } = semesterAssignments(courses);
  const descriptors = new Map<string, ReturnType<typeof descriptor>>();
  const rows: { id: string; course: SourceCourse }[] = [];
  for (const [id, course] of terms) {
    if ((boundary(course, false) ?? -Infinity) <= now) {
      descriptors.set(id, descriptor(course));
      rows.push({ id, course });
    }
  }
  return rows.sort(
    (a, b) =>
      (descriptors.get(b.id)!.start ?? -Infinity) -
        (descriptors.get(a.id)!.start ?? -Infinity) ||
      (descriptors.get(b.id)!.ordinal ?? 0) -
        (descriptors.get(a.id)!.ordinal ?? 0) ||
      a.id.localeCompare(b.id),
  );
}

export type GpaSemester = ReturnType<typeof gpaSemesters>[number];

export function estimateGpa(
  courses: SourceCourse[],
  term: GpaSemester,
  settings: GpaSettings,
  projectedGrades: Partial<Record<string, GpaLetter>> = {},
  policy: GpaPolicy = "dublin",
) {
  const gradingScale: ReadonlyArray<readonly [string, number, number]> =
    policy === "osu" ? osuScale : scale;
  const { start, end } = descriptor(term.course);
  const { assignments } = semesterAssignments(courses);
  let coursesByKey: Map<string, SourceCourse[]> | undefined;
  const siblingsFor = (c: SourceCourse) => {
    if (!coursesByKey) {
      coursesByKey = new Map();
      for (const item of courses) {
        const key = physicalKey(item);
        const list = coursesByKey.get(key);
        if (list) list.push(item);
        else coursesByKey.set(key, [item]);
      }
    }
    return coursesByKey.get(physicalKey(c)) ?? courses;
  };
  const roster = new Map<
    string,
    { source: SourceCourse; semesters: SourceCourse[] }
  >();
  for (const c of courses) {
    const d = descriptor(c),
      isSemester = assignments.get(c) === term.id;
    const assignedParent =
      d.kind === "quarter" && c.fields.provider === "campus"
        ? semester(c, siblingsFor(c))
        : undefined;
    const isQuarter =
      d.kind === "quarter" &&
      (assignedParent
        ? assignments.get(assignedParent) === term.id
        : start !== undefined &&
          end !== undefined &&
          d.start !== undefined &&
          d.end !== undefined &&
          day(d.start) >= day(start) &&
          day(d.end) <= day(end));
    if (!isSemester && !isQuarter) continue;
    const id = physicalKey(c);
    const row = roster.get(id) ?? { source: c, semesters: [] };
    if (isSemester) row.semesters.push(c);
    roster.set(id, row);
  }
  let weighted = 0,
    unweighted = 0,
    total = 0,
    incomplete = 0;
  const rows = [...roster]
    .map(([id, { source, semesters }]) => {
      const course = semesters.length === 1 ? semesters[0] : undefined,
        title = course?.title ?? source.title,
        key = JSON.stringify([term.id, id]),
        override = settings.courses[key],
        suggested = suggestLevel(title),
        level = override?.level ?? suggested,
        credits = override?.credits,
        reportedMark = course?.grade.letter
          ?.trim()
          .toUpperCase()
          .replaceAll("−", "-"),
        nonGpa =
          !!reportedMark && /^(S|U|P|PASS|NP|WAIVED)$/.test(reportedMark),
        canProject = !override?.excluded && !nonGpa && semesters.length <= 1,
        projection = canProject ? projectedGrades[key] : undefined,
        mark =
          projection ??
          (policy === "osu" ? override?.letter : undefined) ??
          (policy === "osu" && reportedMark === "EN" ? "E" : reportedMark),
        percent = course?.grade.percent,
        fromPercent = policy === "dublin" ? dublinGrade(percent) : undefined,
        grade = mark
          ? gradingScale.find(([letter]) => letter === mark)
          : fromPercent,
        weight = settings.weighting === "equal" ? 1 : credits;
      let reason: string | undefined;
      if (override?.excluded) reason = "Excluded";
      else if (nonGpa) reason = "Non-GPA grade";
      else if (!course && !projection)
        reason = semesters.length
          ? "Multiple semester grades"
          : "No semester grade";
      else if (!grade)
        reason = mark
          ? "Unsupported grade"
          : policy === "osu"
            ? "Letter grade needed"
            : "No usable grade";
      else if (!validSemesterCredits(weight))
        reason = "Credits needed";

      const points = grade?.[2];
      const bonus =
        policy === "dublin" && points !== undefined && points >= 1.67
          ? level === "advanced"
            ? 1
            : level === "honors"
              ? 0.5
              : 0
          : 0;
      if (reason) {
        if (reason !== "Excluded" && reason !== "Non-GPA grade") incomplete++;
      } else {
        weighted += (points! + bonus) * weight!;
        unweighted += points! * weight!;
        total += weight!;
      }
      return {
        key,
        courseID: (course ?? source).id,
        title,
        canProject,
        suggested,
        override,
        reason,
        percent,
        grade: mark ?? grade?.[0],
        inferredGrade: !mark && !!fromPercent,
        conflict:
          !projection &&
          !!mark &&
          !!grade &&
          !!fromPercent &&
          grade !== fromPercent,
        weightedPoints: points === undefined ? undefined : points + bonus,
        points,
      };
    })
    .sort((a, b) => a.title.localeCompare(b.title));
  return {
    rows,
    incomplete,
    weighted: total > 0 ? weighted / total : undefined,
    unweighted: total > 0 ? unweighted / total : undefined,
  };
}
