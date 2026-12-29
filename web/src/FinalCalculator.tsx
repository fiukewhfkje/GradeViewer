import { useId, useState } from "react";
import { percentText, scoreInput, type Course } from "./core/model";
import { requiredFinal } from "./core/calculator";
import { descriptor } from "./core/periods";

const gradeInputFormat = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 2,
  useGrouping: false,
});

function minimumPercent(value: number, digits: number) {
  const scale = 10 ** digits;
  const rounded = Math.ceil(Math.max(0, value - 1e-9) * scale) / scale;
  return percentText(rounded, digits);
}

const initialTarget = "90";
const initialWeight = "20";

export function FinalCalculator({
  course,
  whatIfPercent,
}: {
  course: Course;
  whatIfPercent?: number;
}) {
  const actual = course.grade.percent;
  const actualText = actual === undefined ? "" : gradeInputFormat.format(actual);
  const [currentDraft, setCurrentDraft] = useState<{
      text: string;
      percent?: number;
    }>(),
    [initialCurrent] = useState({ text: actualText, percent: actual }),
    [target, setTarget] = useState(initialTarget),
    [weight, setWeight] = useState(initialWeight);
  const id = useId(),
    currentLabelId = `${id}-current`,
    currentErrorId = `${id}-current-error`,
    targetLabelId = `${id}-target`,
    targetErrorId = `${id}-target-error`,
    weightHintId = `${id}-weight-hint`,
    weightErrorId = `${id}-weight-error`;
  const current = currentDraft?.text ?? actualText;
  const usingWhatIf =
    whatIfPercent !== undefined && currentDraft?.percent === whatIfPercent;
  const matchesOpening = current.trim() === initialCurrent.text;
  const isDirty =
    (currentDraft !== undefined &&
      (!matchesOpening ||
        (currentDraft.percent !== undefined &&
          currentDraft.percent !== initialCurrent.percent))) ||
    target !== initialTarget ||
    weight !== initialWeight;
  const c =
    currentDraft?.percent ??
    (matchesOpening
      ? initialCurrent.percent
      : currentDraft
        ? scoreInput(current)
        : actual);
  const t = scoreInput(target),
    w = scoreInput(weight);
  const invalidCurrent = c === undefined || c < 0;
  const invalidTarget = t === undefined || t < 0;
  const invalidWeight = w === undefined || w <= 0 || w > 100;
  let value: number | undefined;
  let overflowError = false;
  try {
    if (!invalidCurrent && !invalidTarget && !invalidWeight)
      value = Math.max(0, requiredFinal(c, t, w / 100));
  } catch {
    overflowError = true;
  }
  const context = descriptor(course);
  const needsExtraCredit = value !== undefined && value > 100;
  const baseline = !invalidCurrent && !invalidWeight ? c * (1 - w / 100) : 0;
  const needed =
    value === undefined
      ? "—"
      : Math.abs(value) >= 1e5
        ? value.toExponential(2) + "%"
        : needsExtraCredit && value < 100.005
          ? value < 100.000005
            ? `>${percentText(100)}`
            : minimumPercent(value, 5)
          : minimumPercent(value, 2);
  return (
    <section
      className="final-calc final-shell"
      data-dirty={isDirty ? "true" : undefined}
    >
      <div className="final-fields">
        <p className="muted final-context">
          {course.title} · {context.label}
          {context.kind === "semester" ? " overall" : ""}
        </p>
        <div className="final-grade-fields">
          <label>
            <span id={currentLabelId}>Current grade (%)</span>
            <input
              inputMode="decimal"
              autoComplete="off"
              value={current}
              aria-labelledby={currentLabelId}
              aria-invalid={invalidCurrent || undefined}
              aria-describedby={invalidCurrent ? currentErrorId : undefined}
              onChange={(e) => {
                if (e.target.value !== current)
                  setCurrentDraft({ text: e.target.value });
              }}
            />
            {invalidCurrent && (
              <span id={currentErrorId} className="final-error">
                Enter a current grade of 0% or higher.
              </span>
            )}
          </label>
          <label>
            <span id={targetLabelId}>Target grade (%)</span>
            <input
              inputMode="decimal"
              autoComplete="off"
              value={target}
              aria-labelledby={targetLabelId}
              aria-invalid={invalidTarget || undefined}
              aria-describedby={invalidTarget ? targetErrorId : undefined}
              onChange={(e) => setTarget(e.target.value)}
            />
            {invalidTarget && (
              <span id={targetErrorId} className="final-error">
                Enter a target grade of 0% or higher.
              </span>
            )}
          </label>
          {whatIfPercent !== undefined && (
            <button
              className="final-what-if"
              type="button"
              onClick={() =>
                setCurrentDraft(
                  usingWhatIf && actual !== undefined
                    ? undefined
                    : {
                        text: gradeInputFormat.format(whatIfPercent),
                        percent: whatIfPercent,
                      },
                )
              }
            >
              {usingWhatIf && actual !== undefined
                ? `Use actual grade (${percentText(actual)})`
                : `Use what-if (${percentText(whatIfPercent)})`}
            </button>
          )}
        </div>
        <div className="final-weight-field">
          <label>
            Final weight (%)
            <input
              inputMode="decimal"
              autoComplete="off"
              value={weight}
              aria-invalid={invalidWeight || undefined}
              aria-describedby={
                invalidWeight
                  ? `${weightErrorId} ${weightHintId}`
                  : weightHintId
              }
              onChange={(e) => setWeight(e.target.value)}
            />
          </label>
          <div
            className="final-weight-presets"
            role="group"
            aria-label="Final weight presets"
          >
            {[10, 15, 20, 25].map((preset) => (
              <button
                key={preset}
                type="button"
                aria-pressed={w === preset}
                onClick={() => setWeight(String(preset))}
              >
                {preset}%
              </button>
            ))}
          </div>
          {invalidWeight && (
            <p id={weightErrorId} className="final-error">
              Enter a final weight greater than 0% and at most 100%.
            </p>
          )}
          <p id={weightHintId} className="muted">
            Enter the final exam weight from your course syllabus.
          </p>
        </div>
      </div>
      <div
        className="row final-result"
        data-extra-credit={needsExtraCredit ? "true" : undefined}
        aria-live="polite"
        aria-atomic="true"
      >
        <strong>Needed on final</strong>
        <span className="grade final-grade-value">{needed}</span>
        {needsExtraCredit && w !== undefined && t !== undefined && (
          <p className="final-note">
            Requires extra credit. A 100% final would bring your course grade to{" "}
            {percentText(baseline + w) === percentText(t)
              ? "just below your target"
              : percentText(baseline + w)}.
          </p>
        )}
        {value === 0 && (
          <p className="final-note">
            Even with a zero on the final, your course grade would be {percentText(baseline)}.
          </p>
        )}
      </div>
      {overflowError && (
        <p className="final-note" role="status">
          The required grade is outside the calculator’s supported range.
        </p>
      )}
    </section>
  );
}
