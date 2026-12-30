import { lowFrameRate } from "./motion";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Accessibility,
  LayoutGrid,
  Percent,
  Rows3,
  SunMoon,
  type LucideIcon,
} from "lucide-react";
import { Grade } from "./GradePrimitives";
import { followingRows } from "./useDisclosureMotion";

type Theme = "system" | "light" | "dark";
type Motion = "system" | "reduce" | "full";

function savedPreference(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function useSavedChoice<Choice extends string>(
  key: string,
  fallback: Choice,
  alternative: Choice,
) {
  const [choice, setChoice] = useState<Choice>(() =>
    savedPreference(key) === alternative ? alternative : fallback,
  );
  useEffect(() => {
    try {
      if (localStorage.getItem(key) !== choice)
        localStorage.setItem(key, choice);
    } catch {}
  }, [key, choice]);
  return [choice, setChoice] as const;
}

function useMediaPreference(query: string) {
  const [matches, setMatches] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [query]);
  return matches;
}

export function useAppearance(userId: string) {
  const key = (name: string) => "gradeviewer-hosted:" + name + ":" + userId;
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = savedPreference(key("theme"));
    return saved === "light" || saved === "dark" ? saved : "system";
  });
  const [motion, setMotion] = useState<Motion>(() => {
    const saved = savedPreference(key("motion"));
    return saved === "reduce" || saved === "full" ? saved : "system";
  });
  const [gradeOrder, setGradeOrder] = useSavedChoice(
    key("gradeOrder"),
    "percent",
    "letter",
  );
  const [courseDensity, setCourseDensity] = useSavedChoice(
    key("courseDensity"),
    "comfortable",
    "compact",
  );
  const [courseLayout, setCourseLayout] = useSavedChoice(
    key("courseLayout"),
    "grid",
    "list",
  );
  const deviceDark = useMediaPreference("(prefers-color-scheme: dark)");
  const deviceReduced = useMediaPreference("(prefers-reduced-motion: reduce)");
  const dark = theme === "dark" || (theme === "system" && deviceDark);
  const reducedMotion =
    motion === "reduce" || (motion === "system" && deviceReduced);
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.motion = reducedMotion ? "reduce" : "full";
    for (const themeColor of document.querySelectorAll<HTMLMetaElement>(
      'meta[name="theme-color"]',
    ))
      themeColor.content = dark ? "#121211" : "#f6f4ef";
    if (reducedMotion) {
      for (const animation of document.getAnimations()) animation.cancel();
    }
    try {
      if (localStorage.getItem(key("theme")) !== theme)
        localStorage.setItem(key("theme"), theme);
      if (localStorage.getItem(key("motion")) !== motion)
        localStorage.setItem(key("motion"), motion);
    } catch {}
  }, [theme, dark, motion, reducedMotion]);
  return {
    theme,
    setTheme,
    dark,
    motion,
    setMotion,
    reducedMotion,
    gradeOrder,
    setGradeOrder,
    courseDensity,
    setCourseDensity,
    courseLayout,
    setCourseLayout,
  };
}

const gradeOrders = [
  { value: "percent", label: "Percentage first" },
  { value: "letter", label: "Letter first" },
] as const;

const courseDensities = [
  { value: "comfortable", label: "Comfortable" },
  { value: "compact", label: "Compact" },
] as const;

const courseLayouts = [
  { value: "grid", label: "Grid" },
  { value: "list", label: "List" },
] as const;

function AppearanceChoice<Choice extends string>({
  icon: Icon,
  label,
  value,
  choices,
  className,
  change,
}: {
  icon: LucideIcon;
  label: string;
  value: Choice;
  className?: string;
  choices: readonly { value: Choice; label: string }[];
  change: (value: Choice) => void;
}) {
  return (
    <label
      className={
        className
          ? `settings-row appearance-choice ${className}`
          : "settings-row appearance-choice"
      }
    >
      <span className="settings-icon">
        <Icon size={20} aria-hidden="true" />
      </span>
      <span className="settings-label">{label}</span>
      <select
        value={value}
        onChange={(event) => {
          const choice = choices.find(
            ({ value }) => value === event.target.value,
          );
          if (choice) change(choice.value);
        }}
      >
        {choices.map(({ value, label }) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function AppearanceSettings({
  appearance,
  duringSetup = false,
}: {
  appearance: ReturnType<typeof useAppearance>;
  duringSetup?: boolean;
}) {
  const { theme, setTheme, dark, motion, setMotion, reducedMotion } =
    appearance;
  const themeSwitch = useRef<HTMLButtonElement>(null);
  const motionSwitch = useRef<HTMLInputElement>(null);
  const pending = useRef<{
    tops: Map<HTMLElement, number>;
    reset: HTMLElement;
  }>(undefined);
  const animations = useRef<Animation[]>([]);
  function measureReset(row: HTMLElement | null) {
    const main = row?.closest("main, dialog");
    const reset = row?.nextElementSibling;
    if (lowFrameRate() || !main || !(reset instanceof HTMLElement)) return;
    const rows = [...followingRows(reset, main)];
    const tops = new Map(
      rows.map((item) => [item, item.getBoundingClientRect().top]),
    );
    pending.current = { tops, reset };
  }
  useLayoutEffect(() => {
    const measured = pending.current;
    pending.current = undefined;
    if (!measured || reducedMotion) return;
    for (const animation of animations.current) animation.cancel();
    const { tops, reset } = measured;
    const opening = reset.dataset.visible === "true";
    const timing = { duration: 170, easing: "cubic-bezier(0.22, 1, 0.36, 1)" };
    const translate = (y: number) => `translate3d(0, ${y}px, 0)`;
    const moves = Array.from(tops, ([item, before]) => ({
      item,
      offset: before - item.getBoundingClientRect().top,
    }));
    animations.current = moves.flatMap(({ item, offset }) =>
      Math.abs(offset) < 0.5
        ? []
        : [
            item.animate(
              [{ transform: translate(offset) }, { transform: translate(0) }],
              timing,
            ),
          ],
    );
    const body = reset.firstElementChild;
    if (!(body instanceof HTMLElement)) return;
    if (!opening) reset.dataset.leaving = "";
    const shown = { transform: translate(0), opacity: 1 };
    const hidden = { transform: translate(-8), opacity: 0 };
    const reveal = body.animate(
      opening ? [hidden, shown] : [shown, hidden],
      timing,
    );
    animations.current.push(reveal);
    const finish = () => {
      if (!opening) delete reset.dataset.leaving;
    };
    void reveal.finished.then(finish, finish);
  }, [theme, motion, reducedMotion]);
  useEffect(
    () => () => {
      for (const animation of animations.current) animation.cancel();
    },
    [],
  );
  return (
    <div className="settings-card appearance-card">
      <div className="settings-row">
        <span className="settings-icon">
          <SunMoon size={20} aria-hidden="true" />
        </span>
        <span className="settings-label">
          Theme
          <small>
            {dark ? "Dark" : "Light"}
            {theme === "system" ? " · Device" : ""}
          </small>
        </span>
        <button
          ref={themeSwitch}
          type="button"
          className="theme-scene"
          role="switch"
          aria-label="Dark mode"
          aria-checked={dark}
          title={dark ? "Switch to light mode" : "Switch to dark mode"}
          data-dark={dark}
          onClick={(event) => {
            if (theme === "system")
              measureReset(event.currentTarget.parentElement);
            setTheme(dark ? "light" : "dark");
          }}
        >
          <span className="theme-scenery" aria-hidden="true">
            <svg
              className="theme-landscape"
              viewBox="0 0 94 46"
              width="94"
              height="46"
              aria-hidden="true"
            >
              <g className="theme-stars" fill="#e3e9fb">
                <path d="M18 8l1.2 3.8L23 13l-3.8 1.2L18 18l-1.2-3.8L13 13l3.8-1.2zM37 21l.8 2.2L40 24l-2.2.8L37 27l-.8-2.2L34 24l2.2-.8zM13 29l.6 1.8L16 32l-2.4.6L13 35l-.6-2.4L10 32l2.4-1.2z" />
                <circle cx="30" cy="9" r="1" />
                <circle cx="26" cy="33" r="1" />
                <circle cx="44" cy="12" r=".8" />
              </g>
              <g className="theme-clouds">
                <path
                  d="M32 46v-8a9 9 0 0 1 10-9 10 10 0 0 1 18-7 10 10 0 0 1 16 2 10 10 0 0 1 18 6v16z"
                  fill="#fff"
                  opacity=".5"
                />
                <path
                  d="M40 46a9 9 0 0 1 9-10 9 9 0 0 1 15-5 10 10 0 0 1 17 1 9 9 0 0 1 13-1v15z"
                  fill="#fff"
                  opacity=".9"
                />
              </g>
            </svg>
            <span className="theme-orb" aria-hidden="true">
              <svg
                className="theme-craters"
                viewBox="0 0 34 34"
                width="34"
                height="34"
              >
                <circle cx="11" cy="12" r="4" />
                <circle cx="23" cy="22" r="5" />
                <circle cx="12" cy="25" r="2" />
              </svg>
            </span>
          </span>
        </button>
      </div>
      <div
        className="preference-reset"
        data-visible={theme !== "system"}
        inert={theme === "system"}
        aria-hidden={theme === "system"}
      >
        <div>
          <button
            type="button"
            className="device-preference"
            onClick={() => {
              measureReset(themeSwitch.current?.parentElement ?? null);
              setTheme("system");
              themeSwitch.current?.focus({ preventScroll: true });
            }}
          >
            Use device theme
          </button>
        </div>
      </div>
      {!duringSetup && (
        <>
          <label className="settings-row gpa-check motion-setting">
            <span className="settings-icon">
              <Accessibility size={20} aria-hidden="true" />
            </span>
            <span className="settings-label">
              Reduce motion
              <small id="motion-help">
                {motion === "system"
                  ? "Follows your device"
                  : reducedMotion
                    ? "Less animation and movement"
                    : "Full animations"}
              </small>
            </span>
            <input
              ref={motionSwitch}
              type="checkbox"
              role="switch"
              aria-label="Reduce motion"
              aria-describedby="motion-help"
              checked={reducedMotion}
              onChange={(event) => {
                if (motion === "system")
                  measureReset(event.currentTarget.parentElement);
                setMotion(event.target.checked ? "reduce" : "full");
              }}
            />
            <span className="gpa-toggle-track" aria-hidden="true" />
          </label>
          <div
            className="preference-reset"
            data-visible={motion !== "system"}
            inert={motion === "system"}
            aria-hidden={motion === "system"}
          >
            <div>
              <button
                type="button"
                className="device-preference"
                onClick={() => {
                  measureReset(motionSwitch.current?.parentElement ?? null);
                  setMotion("system");
                  motionSwitch.current?.focus({ preventScroll: true });
                }}
              >
                Use device motion setting
              </button>
            </div>
          </div>
        </>
      )}
      <AppearanceChoice
        icon={Percent}
        label="Grade display"
        value={appearance.gradeOrder}
        choices={gradeOrders}
        change={appearance.setGradeOrder}
      />
      <div className="settings-row grade-display-preview">
        <span className="settings-label">Example grade</span>
        <Grade
          percent={94.25}
          order={appearance.gradeOrder}
          dublinLetter="derived"
        />
      </div>
      {!duringSetup && (
        <>
          <AppearanceChoice
            icon={Rows3}
            label="Card density"
            value={appearance.courseDensity}
            choices={courseDensities}
            change={appearance.setCourseDensity}
          />
          <AppearanceChoice
            icon={LayoutGrid}
            className="desktop-only-preference"
            label="Desktop layout"
            value={appearance.courseLayout}
            choices={courseLayouts}
            change={appearance.setCourseLayout}
          />
        </>
      )}
    </div>
  );
}
