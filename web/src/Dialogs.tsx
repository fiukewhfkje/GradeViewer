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
  | { kind: "add"; category?: Category; groupId: string }
  | { kind: "edit"; assignment: Assignment }
);
export type ScenarioEdit = (
  scenario: Scenario,
  course: Course,
) => Scenario | undefined;

function isOutside(x: number, y: number, rect: DOMRect) {
  return x < rect.left || x > rect.right || y < rect.top || y > rect.bottom;
}

export function Dialog({
  title,
  children,
  close,
  closeRef,
  initialInput,
  dismissible = true,
  hideClose = false,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  closeRef?: RefObject<((immediate?: boolean) => void) | undefined>;
  initialInput?: RefObject<HTMLInputElement | null>;
  dismissible?: boolean;
  hideClose?: boolean;
}) {
  const titleId = useId();
  const ref = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const backdropPress = useRef(false);
  const closing = useRef<Animation | undefined>(undefined);
  useEffect(() => () => closing.current?.cancel(), []);
  function dismiss(immediate = false) {
    const dialog = ref.current;
    if (!dialog || closing.current) return;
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
    const { opacity, transform } = getComputedStyle(dialog);
    dialog.style.setProperty(
      "--backdrop-exit-opacity",
      getComputedStyle(dialog, "::backdrop").opacity,
    );
    dialog.inert = true;
    dialog.dataset.closing = "true";
    const animation = dialog.animate(
      [
        {
          opacity,
          transform:
            transform === "none" ? "translate3d(0, 0, 0) scale(1)" : transform,
        },
        { opacity: 0, transform: "translate3d(0, 8px, 0) scale(0.985)" },
      ],
      {
        duration: 150,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
        fill: "forwards",
      },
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
        if (dismissible) dismiss();
      }}
      onPointerDown={(event) => {
        backdropPress.current =
          event.target === event.currentTarget &&
          isOutside(
            event.clientX,
            event.clientY,
            event.currentTarget.getBoundingClientRect(),
          );
      }}
      onPointerCancel={() => {
        backdropPress.current = false;
      }}
      onClick={(event) => {
        const startedOnBackdrop = backdropPress.current;
        backdropPress.current = false;
        if (
          dismissible &&
          startedOnBackdrop &&
          event.detail > 0 &&
          event.target === event.currentTarget &&
          isOutside(
            event.clientX,
            event.clientY,
            event.currentTarget.getBoundingClientRect(),
          ) &&
          !event.currentTarget.querySelector('[data-dirty="true"]')
        )
          dismiss();
      }}
      aria-labelledby={titleId}
    >
      <div className="dialog-heading">
        <h2 id={titleId}>{title}</h2>
        {!hideClose && (
          <button
            type="button"
            className="icon"
            onClick={() => dismiss()}
            disabled={!dismissible}
            aria-label="Close dialog"
          >
            <X aria-hidden="true" />
          </button>
        )}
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
    [{ initialEarned, initialPossible }] = useState(() => {
      const score =
        a &&
        scenarioScore(
          a.score,
          scenario.scores[a.id],
          scenario.possiblePoints?.[a.id],
        );
      return {
        initialEarned: score?.earned?.toString() ?? "",
        initialPossible: a ? (score?.possible?.toString() ?? "") : "100",
      };
    }),
    [title, setTitle] = useState(""),
    [earned, setEarned] = useState(initialEarned),
    [earnedDirty, setEarnedDirty] = useState(false),
    [possible, setPossible] = useState(initialPossible),
    [possibleDirty, setPossibleDirty] = useState(false),
    [saving, setSaving] = useState(false),
    [error, setError] = useState(""),
    closeDialog = useRef<(immediate?: boolean) => void>(undefined),
    draftId = useRef<string>(undefined),
    scoreField = useRef<HTMLInputElement>(null);
  const isDirty = a
    ? earned !== initialEarned || possible !== initialPossible
    : title.trim() !== "" || earned !== "" || possible !== "100";
  const nameId = useId();
  const scoreId = useId();
  const totalId = useId();
  const n = scoreInput(earned);
  const p = scoreInput(possible);
  const invalidTotal = a
    ? possibleDirty &&
      !(p !== undefined && p >= 0) &&
      !(a.score.possible === undefined && !possible.trim())
    : p === undefined || p <= 0;
  const nameError = !a && !title.trim() ? "Enter a grade name." : "";
  const scoreError =
    n === undefined && (!a || earnedDirty || !possibleDirty)
      ? "Enter a numeric score."
      : "";
  const totalError = invalidTotal
    ? a
      ? "Enter total points of 0 or higher."
      : "Enter total points greater than 0."
    : "";
  const valid = !nameError && !scoreError && !totalError;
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
        data-dirty={isDirty ? "true" : undefined}
        onSubmit={async (e) => {
          e.preventDefault();
          if (!valid || saving) return;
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
            closeDialog.current?.();
          } catch {
            setError(
              "Couldn’t save this grade. Your changes are still here. Try again.",
            );
          } finally {
            setSaving(false);
          }
        }}
      >
        {a ? (
          <p className="muted dialog-subtitle">{a.title}</p>
        ) : (
          <label>
            <span id={nameId}>Name</span>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              aria-labelledby={nameId}
              aria-invalid={!!nameError || undefined}
              aria-describedby={nameError ? nameId + "-error" : undefined}
              autoFocus
              maxLength={200}
              required
              disabled={saving}
            />
            {nameError && (
              <span id={nameId + "-error"} className="score-error">
                {nameError}
              </span>
            )}
          </label>
        )}
        <div className="score-fields">
          <label>
            <span id={scoreId}>Score</span>
            <input
              ref={scoreField}
              inputMode="decimal"
              value={earned}
              aria-labelledby={scoreId}
              aria-invalid={!!scoreError || undefined}
              aria-describedby={scoreError ? scoreId + "-error" : undefined}
              onChange={(e) => {
                setEarned(e.target.value);
                setEarnedDirty(true);
              }}
              disabled={saving}
            />
            {scoreError && (
              <span id={scoreId + "-error"} className="score-error">
                {scoreError}
              </span>
            )}
          </label>
          <label>
            <span id={totalId}>Total points</span>
            <input
              inputMode="decimal"
              value={possible}
              aria-labelledby={totalId}
              aria-invalid={!!totalError || undefined}
              aria-describedby={totalError ? totalId + "-error" : undefined}
              onChange={(e) => {
                setPossible(e.target.value);
                setPossibleDirty(true);
              }}
              disabled={saving}
            />
            {totalError && (
              <span id={totalId + "-error"} className="score-error">
                {totalError}
              </span>
            )}
          </label>
        </div>
        <p className="sr-only" aria-live="polite" aria-atomic="true">
          {[nameError, scoreError, totalError].filter(Boolean).join(" ")}
        </p>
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
