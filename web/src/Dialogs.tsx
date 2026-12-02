import {
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { X } from "lucide-react";
import {
  scenarioScore,
  scoreInput,
  type Assignment,
  type Category,
  type Course,
  type Scenario,
} from "./core/model";

export type Modal = { courseId: string; periodId: string; owner: Course } & (
  | { kind: "add"; category?: Category; group: HTMLDetailsElement }
  | { kind: "edit"; assignment: Assignment }
);
export type ScenarioEdit = (
  scenario: Scenario,
  course: Course,
) => Scenario | undefined;

export function Dialog({
  title,
  children,
  close,
  closeRef,
  initialInput,
  dismissible = true,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  closeRef?: RefObject<((immediate?: boolean) => void) | undefined>;
  initialInput?: RefObject<HTMLInputElement | null>;
  dismissible?: boolean;
}) {
  const titleId = useId();
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const closing = useRef<Animation | undefined>(undefined);
  useEffect(() => () => closing.current?.cancel(), []);
  function dismiss(immediate = false) {
    const dialog = ref.current;
    if (!dialog || (!immediate && !dismissible) || closing.current) return;
    const finish = () => {
      if (!dialog.isConnected) return;
      if (dialog.open) dialog.close();
      close();
      const restoreFocus = () => {
        if (
          (document.activeElement === document.body ||
            !document.activeElement?.isConnected) &&
          opener.current?.isConnected
        )
          opener.current.focus({ preventScroll: true });
      };
      restoreFocus();
      queueMicrotask(restoreFocus);
    };
    if (
      immediate ||
      document.documentElement.dataset.motion === "reduce" ||
      !dialog.animate
    ) {
      finish();
      return;
    }
    dialog.inert = true;
    dialog.dataset.closing = "true";
    const animation = dialog.animate(
      [
        { opacity: 1, transform: "translate3d(0, 0, 0) scale(1)" },
        { opacity: 0, transform: "translate3d(0, 8px, 0) scale(0.985)" },
      ],
      { duration: 150, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
    closing.current = animation;
    void animation.finished.then(finish, finish);
  }
  useImperativeHandle(closeRef, () => dismiss);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog || dialog.open) return;
    opener.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    dialog.showModal();
    const input = initialInput?.current;
    if (input) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  }, [initialInput]);
  return (
    <dialog
      ref={ref}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      aria-labelledby={titleId}
    >
      <div className="dialog-heading">
        <h2 id={titleId}>{title}</h2>
        <button
          type="button"
          className="icon"
          onClick={() => dismiss()}
          disabled={!dismissible}
          aria-label="Close dialog"
        >
          <X aria-hidden="true" />
        </button>
      </div>
      {children}
    </dialog>
  );
}

export function ScoreDialog({
  modal,
  scenario,
  close,
  save,
}: {
  modal: Modal;
  scenario: Scenario;
  close: () => void;
  save: (edit: ScenarioEdit) => Promise<boolean>;
}) {
  const a = modal.kind === "edit" ? modal.assignment : undefined,
    category = modal.kind === "add" ? modal.category : undefined,
    score =
      a &&
      scenarioScore(
        a.score,
        scenario.scores[a.id],
        scenario.possiblePoints?.[a.id],
      ),
    [title, setTitle] = useState(""),
    [earned, setEarned] = useState(score?.earned?.toString() ?? ""),
    [earnedDirty, setEarnedDirty] = useState(false),
    [possible, setPossible] = useState(
      a ? (score?.possible?.toString() ?? "") : "100",
    ),
    [possibleDirty, setPossibleDirty] = useState(false),
    [saving, setSaving] = useState(false),
    [error, setError] = useState(""),
    closeDialog = useRef<(immediate?: boolean) => void>(undefined),
    draftId = useRef<string>(undefined),
    scoreField = useRef<HTMLInputElement>(null);
  const n = scoreInput(earned),
    p = scoreInput(possible),
    valid = a
      ? (!earnedDirty || n !== undefined) &&
        (!possibleDirty ||
          (p !== undefined && p >= 0) ||
          (a.score.possible === undefined && !possible.trim())) &&
        (earnedDirty || possibleDirty || n !== undefined)
      : n !== undefined && !!title.trim() && p !== undefined && p > 0;
  const hasScoreInput = a
    ? earned.trim() !== "" || possible.trim() !== ""
    : earned.trim() !== "" || possible.trim() !== "100";
  return (
    <Dialog
      title={
        a
          ? "Edit Assignment Grade"
          : category
            ? `Add Grade · ${category.name}`
            : "Add Grade"
      }
      close={close}
      closeRef={closeDialog}
      initialInput={a ? scoreField : undefined}
      dismissible={!saving}
    >
      <form
        className="score-form"
        onInput={(event) => {
          event.currentTarget.dataset.dirty = "true";
        }}
        onSubmit={async (e) => {
          e.preventDefault();
          if (!valid || saving) return;
          const form = e.currentTarget;
          setSaving(true);
          setError("");
          try {
            const id =
              a?.id ?? (draftId.current ??= "local:" + crypto.randomUUID());
            const saved = await save((current, course) => {
              if (a) {
                const target =
                  current.added.find((row) => row.id === id) ??
                  course.assignments.find(
                    (row) => row.id === id && !course.removed.includes(id),
                  );
                if (!target) return;
                const scores = { ...current.scores };
                const possiblePoints = { ...current.possiblePoints };
                if (earnedDirty && n !== undefined) {
                  if (n === target.score.earned) delete scores[id];
                  else scores[id] = n;
                }
                if (possibleDirty) {
                  if (p === undefined || p === target.score.possible)
                    delete possiblePoints[id];
                  else possiblePoints[id] = p;
                }
                return { ...current, scores, possiblePoints };
              }
              if (n === undefined) return;
              if (
                category &&
                !course.categories.some(
                  (k) => k.id === category.id && !k.excluded,
                )
              )
                return;
              return {
                ...current,
                added: [
                  ...current.added.filter((row) => row.id !== id),
                  {
                    id,
                    title: title.trim(),
                    categoryID: category?.id,
                    score: { earned: n, possible: p, excused: false },
                    multiplier: 1,
                    excluded: false,
                    fields: {},
                  },
                ],
              };
            });
            if (!saved) throw new Error("storageFailed");
            delete form.dataset.dirty;
            if (modal.kind === "add") modal.group.open = true;
            closeDialog.current?.(true);
          } catch {
            setError(
              "Couldn’t save this grade. Your changes are still here. Try again.",
            );
          } finally {
            setSaving(false);
          }
        }}
      >
        {!a && (
          <label>
            Name
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              autoFocus
              maxLength={200}
              required
              disabled={saving}
            />
          </label>
        )}
        <div className="score-fields">
          <label>
            Score
            <input
              ref={scoreField}
              inputMode="decimal"
              value={earned}
              onChange={(e) => {
                setEarned(e.target.value);
                setEarnedDirty(true);
              }}
              disabled={saving}
            />
          </label>
          <label>
            Total points
            <input
              inputMode="decimal"
              value={possible}
              onChange={(e) => {
                setPossible(e.target.value);
                setPossibleDirty(true);
              }}
              disabled={saving}
            />
          </label>
        </div>
        {hasScoreInput && !valid && (
          <p className="muted" role="status">
            {a
              ? "Enter a numeric score and non-negative total points."
              : "Enter a name, numeric score, and total points greater than 0."}
          </p>
        )}
        {error && (
          <p role="alert" className="notice error">
            {error}
          </p>
        )}
        <button className="primary full" disabled={!valid || saving}>
          {a ? "Save" : "Add"}
        </button>
      </form>
    </Dialog>
  );
}
