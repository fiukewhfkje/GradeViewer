import { useId, useState } from "react";
import { percentText, scoreInput, type Course } from "./core/model";
import { requiredFinal } from "./core/calculator";

export function FinalCalculator({ course }: { course: Course }) {
  const [currentDraft, setCurrentDraft] = useState<string>(),
    [target, setTarget] = useState("90"),
    [weight, setWeight] = useState("20");
  const weightHintId = useId(),
    weightErrorId = useId();
  const current = currentDraft ?? course.grade.percent?.toString() ?? "";
  const c = scoreInput(current),
    t = scoreInput(target),
    w = scoreInput(weight);
  const invalidWeight =
    weight.trim() !== "" && (w === undefined || w <= 0 || w > 100);
  let value: number | undefined;
  let overflowError = false;
  try {
    if (
      !invalidWeight &&
      c !== undefined &&
      c >= 0 &&
      t !== undefined &&
      t >= 0 &&
      w !== undefined
    )
      value = requiredFinal(c, t, w / 100);
  } catch {
    overflowError = true;
  }
  return (
    <section className="final-calc final-card">
      <div className="final-grade-fields">
        {(
          [
            ["Current grade (%)", current, setCurrentDraft],
            ["Target grade (%)", target, setTarget],
          ] as const
        ).map(([label, val, set]) => (
          <label key={label}>
            {label}
            <input
              inputMode="decimal"
              value={val}
              onChange={(e) => set(e.target.value)}
            />
          </label>
        ))}
      </div>
      <div className="final-weight-field">
        <label>
          Final weight (%)
          <input
            inputMode="decimal"
            value={weight}
            aria-describedby={
              invalidWeight ? `${weightErrorId} ${weightHintId}` : weightHintId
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
              aria-pressed={weight === String(preset)}
              onClick={() => setWeight(String(preset))}
            >
              {preset}%
            </button>
          ))}
        </div>
        {invalidWeight && (
          <p id={weightErrorId} className="muted" role="status">
            Enter a final weight between 0 and 100%.
          </p>
        )}
        <p id={weightHintId} className="muted">
          Enter the final exam weight from your course syllabus.
        </p>
      </div>
      <div className="row final-result">
        <div className="row-text">
          <strong>Needed on final</strong>
        </div>
        <span className="grade final-grade-value">
          {value === undefined
            ? "—"
            : Math.abs(value) >= 1e5
              ? value.toExponential(2) + "%"
              : percentText(value)}
        </span>
      </div>
      {overflowError && (
        <p className="final-note" role="status">
          The required grade is outside the calculator’s supported range.
        </p>
      )}
      {value !== undefined && value > 100 && (
        <p className="final-note">Requires extra credit.</p>
      )}
      {value !== undefined && value < 0 && (
        <p className="final-note">
          A zero on the final still meets this target.
        </p>
      )}
    </section>
  );
}
