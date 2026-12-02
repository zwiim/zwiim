// The shapes a setting takes in the settings dialog, one kit for every page:
// a title (and description) on the left and the control on the right, a
// switch, a select, a segmented control or a stepper. Each row reads its title
// and description from its registry entry, so what search matches is what the
// row shows, and each marks its root with the setting's id for deep links.
//
// Everything saves as it changes. A change that saves tells the dialog, whose
// header then says "Saved"; one that fails keeps what was chosen or typed and
// says why under its control. Text is a draft until it saves: it saves a moment
// after typing stops, when it loses focus, and when the page or the dialog
// closes (Esc included) or the window goes away, so a draft is never dropped.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Minus, Plus, RotateCcw } from "lucide-react";
import { SegmentedControl } from "@/components/ui/segmented";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { errorMessage } from "@/lib/host-context";
import { cn } from "@/lib/utils";
import type { SettingMeta } from "@/settings/registry";

/** How long typing must pause before a draft saves. */
export const DRAFT_SAVE_MS = 800;

/** Tells the dialog a change was saved, so its header says so. Nothing outside the dialog. */
export const SavedContext = createContext<() => void>(() => {});

/** Marks a change saved in the dialog's header. */
export function useSaved(): () => void {
  return useContext(SavedContext);
}

/** What a change does: nothing to wait for, or a promise that settles when it saved or failed. */
export type Change = void | Promise<unknown>;

/**
 * Runs changes for one control: says "Saved" when one lands, keeps the reason
 * one failed until the next. A change that returns nothing saved at once.
 */
export function useChange(): [string | null, (change: () => Change) => void] {
  const saved = useSaved();
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);
  useEffect(
    () => () => {
      live.current = false;
    },
    [],
  );
  const run = useCallback(
    (change: () => Change) => {
      setError(null);
      let result: Change;
      try {
        result = change();
      } catch (e) {
        setError(errorMessage(e));
        return;
      }
      if (!result) {
        saved();
        return;
      }
      result.then(
        () => saved(),
        (e) => live.current && setError(errorMessage(e)),
      );
    },
    [saved],
  );
  return [error, run];
}

/** A heading over a page's rows, with the tag a whole group carries when it breaks its page's scope. */
export function SettingGroup({ title, scope }: { title: string; scope?: string }) {
  return (
    <h3 className="text-muted-foreground flex items-center gap-2 pt-4 text-2xs font-semibold tracking-wide uppercase first:pt-0">
      {title}
      {scope && <ScopeTag scope={scope} />}
    </h3>
  );
}

/** "This Mac only": a row or group that breaks its page's scope. */
export function ScopeTag({ scope }: { scope: string }) {
  return (
    <span className="bg-muted text-muted-foreground rounded-chip px-1.5 py-0.5 text-2xs font-medium tracking-normal normal-case">
      {scope}
    </span>
  );
}

/** Why a change failed, under the control it belongs to. */
export function FieldError({ error, className }: { error?: string | null; className?: string }) {
  if (!error) return null;
  return (
    <p className={cn("text-destructive text-xs break-words", className)} role="alert">
      {error}
    </p>
  );
}

/**
 * A title (and description) on the left, the control on the right, and what
 * it shows the width of the row below. An error sits under the control, or
 * under what is below when the control is there.
 */
export function SettingRow({
  setting,
  children,
  below,
  error,
}: {
  setting: SettingMeta;
  children?: ReactNode;
  below?: ReactNode;
  error?: string | null;
}) {
  return (
    <div className="flex flex-col gap-2 border-b py-3 last:border-b-0" data-setting-id={setting.id} tabIndex={-1}>
      <div className="flex items-center gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-ui flex items-center gap-2">
            {setting.title}
            {setting.scope && <ScopeTag scope={setting.scope} />}
          </span>
          {setting.description && <span className="text-muted-foreground text-xs">{setting.description}</span>}
        </div>
        {children !== undefined && children !== null && (
          <div className="flex max-w-64 shrink-0 flex-col items-end gap-1">
            {children}
            {!below && <FieldError error={error} className="text-right" />}
          </div>
        )}
      </div>
      {below}
      {(below || children === undefined || children === null) && <FieldError error={error} />}
    </div>
  );
}

/** One on/off choice. */
export function SwitchRow({
  setting,
  checked,
  disabled,
  error,
  testId,
  below,
  onChange,
}: {
  setting: SettingMeta;
  checked: boolean;
  disabled?: boolean;
  /** A reason from outside the row; the row also shows why its own change failed. */
  error?: string | null;
  testId?: string;
  below?: ReactNode;
  onChange(checked: boolean): Change;
}) {
  const [failed, run] = useChange();
  return (
    <SettingRow setting={setting} error={error ?? failed} below={below}>
      <Switch
        label={setting.title}
        checked={checked}
        disabled={disabled}
        testId={testId}
        onChange={(on) => run(() => onChange(on))}
      />
    </SettingRow>
  );
}

export interface ChoiceOption<T extends string> {
  value: T;
  label: string;
  title?: string;
  icon?: ReactNode;
  disabled?: boolean;
  reason?: string;
}

/** One choice from a list, in the one select style. */
export function SelectRow<T extends string>({
  setting,
  value,
  options,
  disabled,
  error,
  description,
  onChange,
}: {
  setting: SettingMeta;
  value: T;
  options: ChoiceOption<T>[];
  disabled?: boolean;
  error?: string | null;
  /** Said in place of the setting's description, as the choice changes it. */
  description?: string;
  onChange(value: T): Change;
}) {
  const [failed, run] = useChange();
  return (
    <SettingRow setting={description ? { ...setting, description } : setting} error={error ?? failed}>
      <div className="w-48">
        <Select label={setting.title} value={value} options={options} disabled={disabled} onChange={(v) => run(() => onChange(v))} />
      </div>
    </SettingRow>
  );
}

/** One choice from a few, side by side; the arrows move between them. */
export function SegmentedRow<T extends string>({
  setting,
  value,
  options,
  disabled,
  error,
  description,
  below,
  onChange,
}: {
  setting: SettingMeta;
  value: T;
  options: ChoiceOption<T>[];
  disabled?: boolean;
  error?: string | null;
  description?: string;
  below?: ReactNode;
  onChange(value: T): Change;
}) {
  const [failed, run] = useChange();
  return (
    <SettingRow setting={description ? { ...setting, description } : setting} error={error ?? failed} below={below}>
      <SegmentedControl
        label={setting.title}
        value={value}
        options={options}
        disabled={disabled}
        onChange={(v) => run(() => onChange(v))}
      />
    </SettingRow>
  );
}

/**
 * A value stepped down and up between − and +. The value itself is a spin
 * button: the arrows step it and Home and End go to the ends. Reset is its own
 * button, offered while the value is not the default.
 */
export function Stepper({
  label,
  value,
  text,
  min,
  max,
  canDown,
  canUp,
  isDefault,
  onDown,
  onUp,
  onReset,
  onEnd,
}: {
  label: string;
  value: number;
  /** The value as shown and read: "100%", "12px". */
  text: string;
  min: number;
  max: number;
  canDown: boolean;
  canUp: boolean;
  /** At the default, there is nothing to reset. */
  isDefault: boolean;
  onDown(): void;
  onUp(): void;
  onReset(): void;
  /** Goes to one end; absent where the ends are not one step apart. */
  onEnd?(end: "min" | "max"): void;
}) {
  const step =
    "text-muted-foreground hover:text-foreground disabled:hover:text-muted-foreground grid size-7 place-items-center rounded-control transition-colors duration-120 ease-std disabled:opacity-40";
  const onKeyDown = (e: KeyboardEvent) => {
    const keys: Record<string, (() => void) | undefined> = {
      ArrowUp: canUp ? onUp : undefined,
      ArrowRight: canUp ? onUp : undefined,
      ArrowDown: canDown ? onDown : undefined,
      ArrowLeft: canDown ? onDown : undefined,
      Home: onEnd && (() => onEnd("min")),
      End: onEnd && (() => onEnd("max")),
    };
    if (!(e.key in keys)) return;
    e.preventDefault();
    keys[e.key]?.();
  };
  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        className={cn(step, isDefault && "invisible")}
        aria-label={`Reset ${label.toLowerCase()}`}
        title={`Reset ${label.toLowerCase()}`}
        disabled={isDefault}
        onClick={onReset}
      >
        <RotateCcw className="size-3.5" />
      </button>
      <div className="bg-secondary flex h-8 items-center gap-0.5 rounded-control p-0.5" role="group" aria-label={label}>
        <button
          type="button"
          className={step}
          aria-label={`Smaller ${label.toLowerCase()}`}
          tabIndex={-1}
          disabled={!canDown}
          onClick={onDown}
        >
          <Minus className="size-3.5" />
        </button>
        <div
          role="spinbutton"
          tabIndex={0}
          aria-label={label}
          aria-valuenow={value}
          aria-valuetext={text}
          aria-valuemin={min}
          aria-valuemax={max}
          className="text-ui grid h-7 min-w-14 place-items-center rounded-control px-1.5 font-mono tabular-nums"
          onKeyDown={onKeyDown}
        >
          {text}
        </div>
        <button
          type="button"
          className={step}
          aria-label={`Larger ${label.toLowerCase()}`}
          tabIndex={-1}
          disabled={!canUp}
          onClick={onUp}
        >
          <Plus className="size-3.5" />
        </button>
      </div>
    </div>
  );
}

/** A setting stepped between − and +. */
export function StepperRow({
  setting,
  ...stepper
}: { setting: SettingMeta } & Omit<React.ComponentProps<typeof Stepper>, "label">) {
  const saved = useSaved();
  const after = (f: () => void) => () => {
    f();
    saved();
  };
  return (
    <SettingRow setting={setting}>
      <Stepper
        label={setting.title}
        {...stepper}
        onDown={after(stepper.onDown)}
        onUp={after(stepper.onUp)}
        onReset={after(stepper.onReset)}
        onEnd={stepper.onEnd && ((end) => after(() => stepper.onEnd!(end))())}
      />
    </SettingRow>
  );
}

/**
 * Drafts on the page say whether one is still refused as the page or the
 * dialog is about to close: each saves what it can, and answers true for a
 * draft it kept unsent (it would be refused, or it could not be sent). The
 * dialog then stays open once, so a refused draft is not dropped unseen.
 */
export const DraftGuardContext = createContext<((flush: () => boolean) => () => void) | null>(null);

/**
 * Text that saves itself. `commit` sends a draft and returns a promise, or
 * returns nothing when there is nothing to send (it is unchanged, or it would
 * be refused: the field says why). A draft saves a moment after typing stops
 * (unless `debounce` is false, as for secrets), when the field loses focus,
 * when it unmounts (the page or the dialog closed, Esc included) and when the
 * window goes away. A failed save keeps the draft and says why; the next
 * change or leaving the field tries again. A save that fails while unmounting
 * has nowhere left to say so: the dialog's close guard catches what it can
 * see first (a refused draft), and a network failure in that last moment is
 * lost.
 */
export function useDraft(
  saved: string,
  commit: (draft: string) => Change,
  /** Whether a draft says what is saved, so it stays as typed (its spacing, its # notes). */
  same: (draft: string, saved: string) => boolean = (a, b) => a === b,
  { debounce = true, disabled = false }: { debounce?: boolean; disabled?: boolean } = {},
) {
  const markSaved = useSaved();
  const guard = useContext(DraftGuardContext);
  const [draft, setDraft] = useState(saved);
  const [error, setError] = useState<string | null>(null);
  const state = useRef({ draft: saved, saved, commit, same, dirty: false, focused: false, live: true, timer: 0, pending: 0 });
  state.current.commit = commit;
  state.current.saved = saved;
  state.current.same = same;

  // What the host keeps now shows, unless something typed here is waiting or being typed.
  useEffect(() => {
    const s = state.current;
    if (s.dirty || s.focused || s.same(s.draft, saved)) return;
    s.draft = saved;
    setDraft(saved);
  }, [saved]);

  /** Saves what it can; true when the draft stays unsent because it would be refused. */
  const flush = useCallback((): boolean => {
    const s = state.current;
    window.clearTimeout(s.timer);
    if (!s.dirty) return false;
    s.dirty = false;
    let result: Change;
    try {
      result = s.commit(s.draft);
    } catch (e) {
      s.dirty = true;
      if (s.live) setError(errorMessage(e));
      return true;
    }
    if (!result) {
      // Not sent because it would be refused: still a draft, kept as typed.
      if (s.same(s.draft, s.saved)) return false;
      s.dirty = true;
      return true;
    }
    s.pending++;
    result.then(
      () => {
        s.pending--;
        markSaved();
        if (s.live) setError(null);
      },
      (e) => {
        s.pending--;
        // Kept, so the next change or leaving the field tries again.
        s.dirty = true;
        if (s.live) setError(errorMessage(e));
      },
    );
    return false;
  }, [markSaved]);

  useEffect(() => {
    const s = state.current;
    s.live = true;
    const onHide = () => void flush();
    window.addEventListener("pagehide", onHide);
    const unregister = guard?.(flush);
    return () => {
      window.removeEventListener("pagehide", onHide);
      unregister?.();
      s.live = false;
      flush();
    };
  }, [flush, guard]);

  // A field disabled while it had focus gets no blur: it no longer holds what the host keeps back.
  useEffect(() => {
    const s = state.current;
    if (!disabled || !s.focused) return;
    s.focused = false;
    if (!s.dirty && s.pending === 0 && !s.same(s.draft, s.saved)) {
      s.draft = s.saved;
      setDraft(s.saved);
    }
  }, [disabled]);

  return {
    value: draft,
    error,
    onChange(value: string) {
      const s = state.current;
      s.draft = value;
      s.dirty = true;
      setDraft(value);
      window.clearTimeout(s.timer);
      if (debounce) s.timer = window.setTimeout(flush, DRAFT_SAVE_MS);
    },
    onFocus() {
      state.current.focused = true;
    },
    onBlur() {
      const s = state.current;
      s.focused = false;
      flush();
      // A save that landed while typing went on: show what the host kept.
      if (!s.dirty && s.pending === 0 && !s.same(s.draft, s.saved)) {
        s.draft = s.saved;
        setDraft(s.saved);
      }
    },
    flush,
  };
}
