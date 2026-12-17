// Shared, browser-independent Align scheduling, health and Today projection.
// Extracted from App.tsx; the web Today view and X3 endpoint use the same code.
import type { Goal, Habit, DomainId, Recurrence, CustomUnit, HealthCredit } from './data';
type Row = Record<string, any>;

/** Health badge data for a goal card — same calculation as the dashboard. */
export interface GoalHealthInfo {
  health: number;   // 0–100
  nItems: number;   // direct habits/tasks + sub-goals attached to the goal
}

/** Row from the stale_tasks view (RLS-safe, sorted worst-first). */
export interface StaleTask {
  id: string;
  title: string;
  dueDate: string;      // YYYY-MM-DD
  goalTitle: string;
  daysOverdue: number;
}

export function goalFromRow(row: Row): Goal {
  return {
    id: row.id, domainId: row.domain_id as DomainId,
    valueIndexes: row.value_indexes ?? [],
    horizon: row.horizon as 'long' | 'short' | 'ongoing',
    title: row.title,
    parentGoalId: row.parent_goal_id ?? undefined,
    createdAt: row.created_at,
    // Older rows may not have a timeframe. Keep them usable and let the next
    // ordinary save persist the safe default instead of rendering `undefined`.
    timeframe: Number.isFinite(Number(row.timeframe)) ? Number(row.timeframe) : 1,
    completedAt: row.completed_at ?? undefined,
    sortOrder: row.sort_order ?? undefined,
    archivedAt: row.archived_at ?? undefined,
    sprintFocusAt: row.sprint_focus_at ?? undefined,
    sprintFocusDays: Array.isArray(row.sprint_focus_days) ? row.sprint_focus_days : undefined,
    retainedCredits: Array.isArray(row.retained_credits) ? row.retained_credits : undefined,
  };
}

export function habitFromRow(row: Row): Habit {
  const completions = Array.isArray(row.completions) ? row.completions : [];
  const h: Habit = {
    id: row.id, goalId: row.goal_id,
    title: row.title, kind: row.kind as 'habit' | 'task',
    doneToday: row.done_today ?? false,
    startDate: row.start_date ?? undefined,
    recurrence: (row.recurrence as Recurrence) ?? undefined,
    customInterval: row.custom_interval ?? undefined,
    customUnit: (row.custom_unit as CustomUnit) ?? undefined,
    specificDays: row.specific_days ?? undefined,
    dueDate: row.due_date ?? undefined,
    dueTime: row.due_time ?? undefined,
    note: row.note ?? undefined,
    sourceRef: row.source_ref ?? undefined,
    focusDate: row.focus_date ?? undefined,
    skippedDates: row.skipped_dates ?? undefined,
    completed: row.kind === 'task' ? !!row.completed : row.completed ?? undefined,
    completedAt: row.completed_at ?? undefined,
    createdAt: row.created_at ?? undefined,
    streak: 0,
    completions,
  };
  // Streak is derived state, not persisted: recompute it live from completions
  // on load so it always reflects today. (Persisting it went stale — a lapsed
  // streak kept its old value, so the coach reported "15 days in a row" long
  // after it ended. The DB `streak` column has been dropped accordingly.)
  if (h.kind === 'habit') h.streak = computeStreakFromCompletions(completions, h);
  return h;
}

/** Treat stored YYYY-MM-DD values as calendar dates, not local timestamps.
 * Keeping the decay anchor at UTC noon makes it stable across time zones. */
export const dateOnlyAtNoonUtc = (date: string): number =>
  new Date(`${date}T12:00:00Z`).getTime();

/** Streak-weighted importance of a habit in health/consistency math (1–4×). */
export function habitStreakWeight(h: Habit): number {
  return Math.min(1 + (h.streak || 0) * 0.2, 4.0);
}

/* ---- Item maturity: adding structure must never LOWER health -------------
 * A brand-new task/habit/sub-goal is neutral — excluded from the pace and
 * consistency math — until it's had a genuine chance to be acted on. Only then
 * does leaving it undone count against you. Completed items always count. This
 * is what makes "adding a goal/task/habit" safe: it can raise health (via
 * engagement) but never drop it just for existing. */

export const SUBGOAL_GRACE_DAYS = 7;

/** A habit counts once it has any completion, or once one full recurrence
 * interval has elapsed since it started (its first real chance to be done). */
export function habitCountsYet(h: Habit, now: number): boolean {
  if ((h.completions ?? []).length > 0) return true;
  const startMs = h.startDate ? new Date(h.startDate + 'T12:00').getTime() : now;
  return (now - startMs) / 86_400_000 >= naturalIntervalDays(h);
}

/** A sub-goal is neutral to its parent for a short grace after creation, so
 * adding a milestone never dings the parent; after that an ignored one counts. */
export function subGoalCountsYet(g: Goal, now: number): boolean {
  if (g.completedAt) return true;
  return (now - (g.createdAt || 0)) / 86_400_000 >= SUBGOAL_GRACE_DAYS;
}

/** An incomplete task weighs on pace only once it's actually overdue —
 * upcoming or undated work is "not due yet", so adding it can't lower health. */
export function taskCountsInPace(t: Habit, now: number): boolean {
  if (t.completed) return true;
  if (!t.dueDate) return false;
  return new Date(t.dueDate + 'T23:59:59').getTime() < now;
}

export const DAY_MS = 86_400_000;

// Health point values (0–100 scale). Completion > build-out; sub-goal > habit >
// task. Tasks & habits are deliberately light so a goal's health is driven
// mostly by sub-goals (real milestones); a pile of tasks/habits alone stays
// modest. Meant to be tuned.
export const BUILD = { sub: 10, habit: 4, task: 2 };
export const DONE  = { sub: 40, habitDay: 4, task: 6, taskLate: 3 };
export const MISS_HABIT = 1;  // per skipped / missed scheduled habit day — a gentle
                       // ~1-point nudge; missing also forfeits the +4 the day
                       // would have earned, so the real cost is already ~5.
export const OVERDUE    = 10; // per open overdue task, scaled by how late

/**
 * The EARNED half of the health tally for one goal's subtree: build-out and
 * completion credit against habit-miss and overdue-task penalties, each event
 * decaying from its own date. Split out of `computeHealth` because deletion
 * retention needs exactly this number — the part of the score that the items
 * themselves carry, with none of the fixed per-goal credits (birth, sprint
 * focus) that survive a delete anyway.
 *
 * Returned in two buckets: `pos`/`pen` are the SCALED ledger (sub-goals and
 * habits — the structure whose earning capacity `subGoalScale` re-bases), and
 * `flat` is the net TASK ledger, which is deliberately NOT scaled. A task is
 * the same unit of work wherever it hangs, so ticking one off a sub-goal moves
 * the score exactly as much as ticking one off a top-level goal.
 */
export function earnedLedger(
  subGoals: Goal[],
  treeHabits: Habit[],
  now: number,
  halfLifeDays: number,
): { pos: number; pen: number; flat: number } {
  const decay = (ms: number) => Math.pow(0.5, Math.max(0, (now - ms) / DAY_MS) / halfLifeDays);
  const dayMs = dateOnlyAtNoonUtc;

  const tasks  = treeHabits.filter((h) => h.kind === 'task');
  const habits = treeHabits.filter((h) => h.kind === 'habit');
  let pos = 0, pen = 0, flat = 0;

  // Build-out — structural credit, fading from when each item was added.
  for (const g of subGoals) pos += BUILD.sub   * decay(g.createdAt || now);
  for (const h of habits)   pos += BUILD.habit * decay(h.createdAt ?? now);
  for (const t of tasks)    flat += BUILD.task * decay(t.createdAt ?? now);

  // Completion — worth more than build-out.
  for (const g of subGoals) if (g.completedAt) pos += DONE.sub * decay(g.completedAt);
  for (const t of tasks) {
    if (t.completed && t.completedAt) {
      const late = t.dueDate && toDateStr(new Date(t.completedAt)) > t.dueDate;
      flat += (late ? DONE.taskLate : DONE.task) * decay(t.completedAt);
    }
  }
  for (const h of habits) for (const d of (h.completions ?? [])) pos += DONE.habitDay * decay(dayMs(d));

  // Skipped habit days — the explicit "I'm not doing this" miss (the red pill).
  // Each dings, fading from the day it happened. Only EXPLICIT skips are
  // penalised here: clicking skip is what applies the ding. A day you simply
  // haven't logged isn't double-counted — a habit that isn't being kept already
  // fades on its own for lack of incoming completion points.
  for (const h of habits) {
    for (const d of (h.skippedDates ?? [])) pen += MISS_HABIT * decay(dayMs(d));
  }

  // Open overdue tasks — a present drag (not a faded past event), scaled by how
  // late, until the task is completed or removed.
  for (const t of tasks) {
    if (!t.completed && t.dueDate) {
      const dueMs = new Date(t.dueDate + 'T23:59:59').getTime();
      if (dueMs < now) flat -= OVERDUE * Math.min(1, 0.3 + (now - dueMs) / DAY_MS / 14);
    }
  }

  return { pos, pen, flat };
}

/**
 * Goal health (0–1) — a decaying tally of "how active am I with this goal".
 * Every EVENT contributes points that fade from their own date (half-life set
 * by the goal's horizon, so shorter-term goals decay faster), which means
 * neglect visibly bleeds the score down and any single edit only nudges it:
 *   + Build-out (rule 1): each sub-goal / habit / task you add — worth more the
 *     bigger the commitment (sub-goal > habit > task), fading from when it was
 *     added. No cap: more structure is always more health.
 *   + Completion (rule 2): finishing a sub-goal / habit-day / task — worth MORE
 *     than merely building out, same ordering.
 *   − Missed or skipped habit days (rule 4).
 *   − Missed deadlines (rule 5): a task finished late earns reduced credit, and
 *     an open overdue task keeps dragging while it sits there.
 *   + Retained credit: points banked when items under the goal were DELETED, so
 *     tidying up never revokes work you actually did (see
 *     `retainHealthOnDelete`). They decay from the deletion date on the same
 *     clock, so the score follows the curve it would have followed anyway.
 * The raw point total is clamped to 0–100 and returned as a 0–1 fraction. Used
 * for EVERY horizon; "ongoing" just picks the middle decay rate.
 */
export function computeHealth(
  subGoals: Goal[],
  treeHabits: Habit[],
  now: number,
  /** 0–1: gentle priority-position nudge (#1 in its domain = 1). */
  focusStrength = 0,
  /** decay half-life in days — shorter horizons fade faster (rule 3). */
  halfLifeDays = 30,
  /** goal's creation time. When given, a "birth credit" (`birthCredit`) is added
   * and decayed like everything else, so a goal starts at that value and — left
   * alone — fades from there via the normal decay (no special glide). Omit to
   * disable (e.g. value-alignment, where a brand-new empty goal must score its
   * true 0). */
  goalCreatedAt?: number,
  /** unix ms when this goal is CURRENTLY the sprint focus (undefined = not the
   * focus right now). Used to derive the in-progress focus-days live, on top of
   * any already banked in `sprintFocusDays`. */
  sprintFocusAt?: number,
  /** YYYY-MM-DD dates this goal has banked a sprint-focus bonus for (full days
   * held, persisted so the bonus survives after the sprint moves on). Each date
   * contributes a small, decaying credit — a reward for having focused on the
   * goal. Together with the live days from `sprintFocusAt` these are summed and
   * capped. Both are passed only when graced, so the bonus lifts the health the
   * user sees without leaking into the decoupled value-alignment math. */
  sprintFocusDays?: string[],
  /** multiplier on EARNED points (build-out, completions, and the behavioural
   * penalties) — see `subGoalScale`. 1 = a top-level goal, measured on the full
   * 0–100 scale. >1 lifts a sub-goal, whose earning capacity is structurally
   * smaller, onto a comparable scale. Deliberately NOT applied to the fixed
   * credits (birth, sprint focus), which are the same size for every goal. */
  earnedScale = 1,
  /** points banked when items under this goal were DELETED, so removing a task /
   * habit / sub-goal never drops the score (see `retainHealthOnDelete`). Part of
   * the EARNED ledger — they stand in for the deleted items' own credit, so they
   * scale and decay exactly as those items would have. */
  retainedCredits?: HealthCredit[],
  /** size of the birth credit — see `birthCredit`. Sub-goals are born higher
   * than top-level goals: they're a commitment made inside an existing goal, so
   * they start with more of the parent's momentum behind them. */
  birthPoints = BIRTH_CREDIT,
): number {
  const decay = (ms: number) => Math.pow(0.5, Math.max(0, (now - ms) / DAY_MS) / halfLifeDays);
  const dayMs = dateOnlyAtNoonUtc;

  const SPRINT_DAY = 2;  // per FULL day a goal is held as the sprint focus
  const SPRINT_CAP = 10; // cap on the sprint credit (~5 days) — stays a nudge

  // `fixed` = credits every goal gets at full size regardless of its scale
  // (birth, sprint focus); `pos`/`pen` = the earned ledger, which is what
  // `earnedScale` re-bases for sub-goals.
  const { pos: earnedPos, pen, flat: earnedFlat } = earnedLedger(subGoals, treeHabits, now, halfLifeDays);
  let fixed = 0;
  let pos = earnedPos;
  let flat = earnedFlat;

  // Deletion-retained credit — the earned points the deleted items were carrying
  // at the moment they were removed, decaying from that date at this goal's
  // half-life (the same clock those items were on). Deleting is therefore health-
  // neutral: the credit picks up exactly where the items left off.
  for (const c of (retainedCredits ?? [])) {
    pos  += c.points * decay(c.at);
    flat += (c.flatPoints ?? 0) * decay(c.at);
  }

  // Birth credit — a goal is worth `birthPoints` the moment it's created (50
  // top-level, 75 for a sub-goal), then this fades at the same half-life as
  // everything else. Build-out/completions add on top; left alone, the goal
  // decays down from there on its own.
  if (goalCreatedAt != null) fixed += birthPoints * decay(goalCreatedAt);

  // Sprint-focus bonus — a small reward for each FULL day the goal was held as
  // the single sprint focus. Every earned day is a dated event that DECAYS from
  // its own date like everything else, so the bonus persists after the sprint
  // moves on and then fades. Banked days (`sprintFocusDays`) plus the days still
  // accruing live from the active `sprintFocusAt` are unioned, summed, and capped
  // so the bonus stays a gentle nudge (≈ +0.10 max) rather than a driver.
  {
    const focusDays = new Set(sprintFocusDays ?? []);
    if (sprintFocusAt != null) for (const d of focusDatesEarned(sprintFocusAt, now)) focusDays.add(d);
    let sprintBonus = 0;
    for (const d of focusDays) sprintBonus += SPRINT_DAY * decay(dayMs(d));
    fixed += Math.min(sprintBonus, SPRINT_CAP);
  }

  // Earned points are re-based by `earnedScale` (1 for top-level goals), the
  // fixed credits are not — so a sub-goal's thinner ledger reads on a
  // comparable 0–100 scale without a brand-new sub-goal outranking its parent.
  // The task ledger (`flat`) sits outside the scale too — see `earnedLedger`.
  const base = Math.max(0, Math.min((fixed + flat + (pos - pen) * earnedScale) / 100, 1));
  // Priority-position nudge: a gentle ± for where the goal ranks in its domain.
  const focusAdj = (base - 0.5) * 0.15 * focusStrength;
  return Math.max(0, Math.min(base + focusAdj, 1));
}

/**
 * Done = weighted count ratio across sub-goals, habits, and tasks.
 * Sub-goals: weight 5 each — a completed one (completedAt set) counts in
 *   full, an in-progress one credits its own done-ratio.
 * Habits: done at least once in the last 28 days — weighted by streak (1–4×).
 * Tasks: completed (h.completed true) — weight 1 each.
 */
export function computeDone(subGoals: Goal[], treeHabits: Habit[], allHabits: Habit[], now: number): number {
  const SUB_W = 5;
  const lookbackDate = toDateStr(new Date(now - 28 * 86_400_000));
  // Same maturity gate as pace: brand-new items are neutral, so adding one
  // never drops the completion ratio (which also feeds a parent goal's pace).
  const tasks  = treeHabits.filter((h) => h.kind === 'task' && taskCountsInPace(h, now));
  const habits = treeHabits.filter((h) => h.kind === 'habit' && habitCountsYet(h, now));
  const subs   = subGoals.filter((g) => subGoalCountsYet(g, now));
  const total  = subs.length * SUB_W + tasks.length + habits.reduce((s, h) => s + habitStreakWeight(h), 0);
  if (total === 0) return 0;
  const done =
    subs.reduce((s, g) =>
      s + (g.completedAt ? 1 : computeDone([], allHabits.filter((h) => h.goalId === g.id), allHabits, now)), 0) * SUB_W +
    tasks.filter((h) => !!h.completed).length +
    habits.filter((h) => (h.completions ?? []).some((d) => d >= lookbackDate)).reduce((s, h) => s + habitStreakWeight(h), 0);
  return done / total;
}

/* ---- Sub-goal scale correction -------------------------------------------
 * Sub-goals funnel INTO their parent: every habit-day and task they carry also
 * counts toward the parent's tally, and on top of that the parent earns the
 * biggest point values in the model — +10 per sub-goal built and +40 per
 * sub-goal completed — which a leaf milestone can never earn at all. Its
 * horizon is also shorter, so the SAME event decays out of a 14-day sub-goal
 * roughly four times faster than out of its 60-day parent. Net effect before
 * this correction: identical real work reads ~100 on the parent and ~24 on the
 * sub-goal doing it. Two adjustments, both applied ONLY to goals that have a
 * parent, so top-level scores are untouched:
 *   1. `subGoalHalfLife` — decay halfway between the goal's own horizon and its
 *      parent's. A 3-month milestone inside a 5-year arc is expected to move at
 *      a slower cadence than a standalone 3-month goal, so it shouldn't be
 *      graded on the standalone clock.
 *   2. `subGoalScale` — a multiplier on the EARNED ledger (build-out,
 *      completions, and the behavioural penalties together, so a skip stays
 *      exactly as costly relative to a completion). This is the "smaller
 *      denominator" idea: health asks how alive a goal is on its OWN scale, and
 *      a sub-goal's scale is smaller.
 * Both key off having a parent — not off being childless — so they never flip
 * when a sub-goal gains a child of its own, and adding structure still can't
 * lower a score. */

export const HALF_LIFE_BY_HORIZON = { long: 60, short: 14, ongoing: 30 } as const;

/** Earned-point multiplier for a goal with a parent (see above). 1 = no lift. */
export const SUBGOAL_SCALE = 1.6;

export function subGoalScale(g: Goal): number {
  return g.parentGoalId ? SUBGOAL_SCALE : 1;
}

/** Birth credit a goal is worth the moment it's created (see `computeHealth`). */
export const BIRTH_CREDIT = 50;
export const SUBGOAL_BIRTH_CREDIT = 75;

export function birthCredit(g: Goal): number {
  return g.parentGoalId ? SUBGOAL_BIRTH_CREDIT : BIRTH_CREDIT;
}

/** Decay half-life in days: own horizon for a top-level goal, else the midpoint
 * between its own and its parent's (never faster than its own). */
export function subGoalHalfLife(g: Goal, goals: Goal[]): number {
  const own = HALF_LIFE_BY_HORIZON[g.horizon];
  if (!g.parentGoalId) return own;
  const parent = goals.find((p) => p.id === g.parentGoalId);
  if (!parent) return own;
  return Math.max(own, (own + HALF_LIFE_BY_HORIZON[parent.horizon]) / 2);
}

export function vitalityFor(
  lg: Goal,
  goals: Goal[],
  habits: Habit[],
  focusStrength = 0,
  graced = true, // false suppresses the 50 birth credit (e.g. value alignment)
): { time: number; completion: number; health: number } {
  const now     = Date.now();
  const totalMs = (lg.timeframe || 1) * 365.25 * 86_400_000;
  const elapsed = Math.min(1, Math.max(0, (now - lg.createdAt) / totalMs));

  const subGoals      = goals.filter((g) => g.parentGoalId === lg.id);
  const subtree       = new Set<string>([lg.id, ...subGoals.map((g) => g.id)]);
  const subtreeHabits = habits.filter((h) => subtree.has(h.goalId));

  const completion = computeDone(subGoals, subtreeHabits, habits, now);
  // Long-horizon goals decay slowest (60-day half-life).
  const health     = computeHealth(subGoals, subtreeHabits, now, focusStrength, subGoalHalfLife(lg, goals), graced ? lg.createdAt : undefined, graced ? lg.sprintFocusAt : undefined, graced ? lg.sprintFocusDays : undefined, subGoalScale(lg), lg.retainedCredits, birthCredit(lg));
  return { time: elapsed, completion, health };
}

export function stGoalMetrics(sg: Goal, goals: Goal[], habits: Habit[], focusStrength = 0, graced = true): { time: number; completion: number; health: number } {
  const now     = Date.now();
  const totalMs = (sg.timeframe || 1) * 30.44 * 86_400_000;
  const elapsed = Math.min(1, Math.max(0, (now - sg.createdAt) / totalMs));

  const subGoals  = goals.filter((g) => g.parentGoalId === sg.id);
  const subtree   = new Set<string>([sg.id, ...subGoals.map((g) => g.id)]);
  const sgHabits  = habits.filter((h) => subtree.has(h.goalId));

  const completion = computeDone(subGoals, sgHabits, habits, now);
  // Short-horizon goals decay fastest (14-day half-life) — unless they hang off
  // a longer-horizon parent, which slows them toward the parent's clock.
  const health     = computeHealth(subGoals, sgHabits, now, focusStrength, subGoalHalfLife(sg, goals), graced ? sg.createdAt : undefined, graced ? sg.sprintFocusAt : undefined, graced ? sg.sprintFocusDays : undefined, subGoalScale(sg), sg.retainedCredits, birthCredit(sg));
  return { time: elapsed, completion, health };
}


/**
 * Ongoing (no-deadline) goals use the SAME activity-based formula as deadline
 * goals (see computeHealth); "ongoing" means exactly one thing here — no
 * countdown/expiry UI, and the middle (30-day) decay half-life — not a
 * different scoring method.
 */
export function ongoingGoalMetrics(og: Goal, goals: Goal[], habits: Habit[], focusStrength = 0, graced = true): { time: number; completion: number; health: number } {
  const now    = Date.now();
  const subGoals = goals.filter((g) => g.parentGoalId === og.id);
  const subtree  = new Set<string>([og.id, ...subGoals.map((g) => g.id)]);
  const ogHabits = habits.filter((h) => subtree.has(h.goalId));

  const completion = computeDone(subGoals, ogHabits, habits, now);
  const health     = computeHealth(subGoals, ogHabits, now, focusStrength, subGoalHalfLife(og, goals), graced ? og.createdAt : undefined, graced ? og.sprintFocusAt : undefined, graced ? og.sprintFocusDays : undefined, subGoalScale(og), og.retainedCredits, birthCredit(og));
  return { time: 0, completion, health };
}

/**
 * Ranks top-level goals by their position within each domain (drag-to-reorder
 * order, persisted via sort_order — the array's existing order IS the
 * priority order) and returns a 0–1 "focus strength" per goal id: #1 in its
 * domain gets full strength, tapering to 0 by ~position 4. Same curve as the
 * Align tab's visual highlight (GoalNode's focusStrength), so the health
 * score's ±10% focus adjustment always matches what the card shows.
 * `topLevelGoals` must already exclude sub-goals — pass a pre-filtered list.
 */
export function focusStrengthByDomain(topLevelGoals: Goal[]): Map<string, number> {
  const strength = new Map<string, number>();
  const rankByDomain = new Map<string, number>();
  topLevelGoals.forEach((g) => {
    const idx = rankByDomain.get(g.domainId) ?? 0;
    rankByDomain.set(g.domainId, idx + 1);
    strength.set(g.id, Math.max(0, 1 - idx * 0.4));
  });
  return strength;
}

/** Grow a set of root goal ids into every id in their subtrees — the roots plus
 * all descendant sub-goals, at any depth. Runs to a fixpoint, so it does NOT
 * care what order `goals` happens to be in (a single pass would only catch a
 * grandchild that sits after its parent in the array, and drag-to-reorder
 * renumbers sortOrder globally with no parents-first guarantee).
 *
 * This is the ONE tree walk — archiving, the sprint-focus subtree, and the
 * delete cascade all share it so they can never disagree about what "this goal
 * and everything under it" means. */
export function expandGoalSubtrees(goals: Goal[], rootIds: Iterable<string>): Set<string> {
  const ids = new Set<string>(rootIds);
  let grew = true;
  while (grew) {
    grew = false;
    for (const g of goals) {
      if (!ids.has(g.id) && g.parentGoalId && ids.has(g.parentGoalId)) {
        ids.add(g.id);
        grew = true;
      }
    }
  }
  return ids;
}

/** Every id in one goal's subtree — itself plus all descendant sub-goals. */
export function goalSubtreeIds(goals: Goal[], rootId: string): Set<string> {
  return expandGoalSubtrees(goals, [rootId]);
}

/** Stamp or clear the explicit inactive state on one goal. Descendants inherit
 * inactivity through archivedGoalIdSet without having their own state changed. */
export function setGoalInactive(goals: Goal[], id: string, inactive: boolean, now = Date.now()): Goal[] {
  return goals.map((g) =>
    g.id === id ? { ...g, archivedAt: inactive ? now : undefined } : g
  );
}

/** Explicitly paused goals whose ancestors are not also paused. These are the
 * cards shown in Inactive; each card represents its whole parked branch. */
export function inactiveGoalRoots(goals: Goal[]): Goal[] {
  const byId = new Map(goals.map((g) => [g.id, g]));
  return goals.filter((g) => {
    if (!g.archivedAt) return false;
    const seen = new Set<string>([g.id]);
    let parent = g.parentGoalId ? byId.get(g.parentGoalId) : undefined;
    while (parent && !seen.has(parent.id)) {
      if (parent.archivedAt) return false;
      seen.add(parent.id);
      parent = parent.parentGoalId ? byId.get(parent.parentGoalId) : undefined;
    }
    return true;
  });
}

/** Ids of every inactive (paused) goal plus all their descendant sub-goals —
 * the set excluded from health, the dashboard, and the Today lists so a parked
 * goal or sub-goal branch can neither help nor hurt. */
export function archivedGoalIdSet(goals: Goal[]): Set<string> {
  return expandGoalSubtrees(goals, goals.filter((g) => g.archivedAt).map((g) => g.id));
}

/**
 * Health for every goal, keyed by id — the single source behind the Align
 * badges AND the numbers fed to the coach, so every surface agrees. Applies
 * the priority-position focus taper (see focusStrengthByDomain) and the
 * new-goal grace.
 */
export function computeGoalHealthMap(goals: Goal[], habits: Habit[]): Record<string, GoalHealthInfo> {
  const map: Record<string, GoalHealthInfo> = {};
  // Inactive (paused) goals and their descendants get no health — they're
  // parked, so they never appear in badges, the dashboard, or the coach.
  const parked = archivedGoalIdSet(goals);
  const live = goals.filter((g) => !parked.has(g.id));
  const liveIds = new Set(live.map((g) => g.id));
  const liveHabits = habits.filter((h) => liveIds.has(h.goalId));
  (['long', 'short', 'ongoing'] as const).forEach((horizon) => {
    const topLevel = live.filter((g) => g.horizon === horizon && !g.parentGoalId);
    const strengthById = focusStrengthByDomain(topLevel);
    live.filter((g) => g.horizon === horizon).forEach((g) => {
      const focusStrength = strengthById.get(g.id) ?? 0;
      const m = horizon === 'long'
        ? vitalityFor(g, live, liveHabits, focusStrength)
        : horizon === 'ongoing'
          ? ongoingGoalMetrics(g, live, liveHabits, focusStrength)
          : stGoalMetrics(g, live, liveHabits, focusStrength);
      const nItems =
        liveHabits.filter((h) => h.goalId === g.id).length +
        live.filter((x) => x.parentGoalId === g.id).length;
      map[g.id] = { health: Math.round(m.health * 100), nItems };
    });
  });
  return map;
}

export function getISOWeek(d: Date): number {
  const target = new Date(d.valueOf());
  const dayNr = (d.getDay() + 6) % 7;
  target.setDate(target.getDate() - dayNr + 3);
  const firstThursday = new Date(target.getFullYear(), 0, 4);
  const diff = target.getTime() - firstThursday.getTime();
  return (
    1 +
    Math.round(
      (diff / 86_400_000 - 3 + ((firstThursday.getDay() + 6) % 7)) / 7,
    )
  );
}

/** Returns true if the habit was completed within its current recurrence window. */
export function toDateStr(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * The day after a YYYY-MM-DD string, as YYYY-MM-DD. Used by the reset (↺) pill
 * to dismiss a single missed day WITHOUT logging a completion: advancing the
 * habit's startDate past the oldest frozen day drops that day from the missed
 * set and surfaces the next one (or clears the chip if it was the last).
 */
export function dayAfter(dateStr: string): string {
  const d = new Date(dateStr + 'T12:00');
  d.setDate(d.getDate() + 1);
  return toDateStr(d);
}

/** `dateStr` shifted by `n` whole days (noon-anchored to dodge DST edges). */
export function addDays(dateStr: string, n: number): string {
  const d = new Date(dateStr + 'T12:00');
  d.setDate(d.getDate() + Math.round(n));
  return toDateStr(d);
}

/** Whole days from `a` to `b` (negative if `b` is earlier). Noon-anchored. */
export function daysBetween(a: string, b: string): number {
  return Math.round(
    (new Date(b + 'T12:00').getTime() - new Date(a + 'T12:00').getTime()) / 86_400_000,
  );
}

// ☀ Evening rollover for the today-focus flag. A sun click at/after this hour
// stamps TOMORROW's date, so a task flagged the night before carries through
// the whole next day instead of lapsing at the coming midnight.
export const FOCUS_ROLLOVER_HOUR = 17; // 5 PM

/** The date a ☀ click should stamp: today, or tomorrow for evening clicks. */
export function focusFlagDate(now: Date = new Date()): string {
  const todayStr = toDateStr(now);
  return now.getHours() >= FOCUS_ROLLOVER_HOUR ? dayAfter(todayStr) : todayStr;
}

/**
 * Whether a task's ☀ flag is live on `todayStr`. A flag is live on its own
 * date, and also the evening before: a tomorrow-dated flag can only come from
 * an evening click, which should light up immediately, not wait for midnight.
 */
export function isFocusFlagActive(focusDate: string | undefined, todayStr: string): boolean {
  return !!focusDate && (focusDate === todayStr || focusDate === dayAfter(todayStr));
}

/**
 * Single-select the sprint focus: return `goals` with `id` stamped as THE sprint
 * focus and every other goal's `sprintFocusAt` cleared. Toggling the goal that's
 * already the focus clears it (no focus at all). Object identity is preserved for
 * any row that doesn't change, so React/state churn stays minimal.
 */
/**
 * The YYYY-MM-DD dates a goal has EARNED a sprint-focus bonus for: one per full
 * day held since it was set as the focus — i.e. every calendar date strictly
 * after the set-date, up through today. Nothing on the set-date itself (the goal
 * must be the sprint for "an entire day" before it earns). Deterministic from
 * sprintFocusAt + now, so re-deriving it is idempotent.
 */
export function focusDatesEarned(sprintFocusAt: number, now: number): string[] {
  const fullDays = Math.floor((now - sprintFocusAt) / 86_400_000);
  if (fullDays < 1) return [];

  const out: string[] = [];
  const d = new Date(sprintFocusAt);
  d.setHours(12, 0, 0, 0); // noon-anchored to dodge DST edge cases
  for (let i = 0; i < fullDays; i += 1) {
    d.setDate(d.getDate() + 1);
    out.push(toDateStr(d));
  }
  return out;
}

/** Union a goal's earned focus-days into its banked `sprintFocusDays`, so the
 * bonus survives after the sprint moves elsewhere. Returns the same goal ref
 * when nothing new is earned (nothing to bank). */
export function bankFocusDays(g: Goal, now: number): Goal {
  if (!g.sprintFocusAt) return g;
  const earned = focusDatesEarned(g.sprintFocusAt, now);
  if (!earned.length) return g;
  const merged = new Set(g.sprintFocusDays ?? []);
  const before = merged.size;
  for (const d of earned) merged.add(d);
  if (merged.size === before) return g;
  return { ...g, sprintFocusDays: [...merged].sort() };
}

export function applySprintFocus(goals: Goal[], id: string, now: number = Date.now()): Goal[] {
  const turningOff = goals.some((g) => g.id === id && g.sprintFocusAt);
  return goals.map((g) => {
    // Bank any full days the goal has already earned BEFORE (possibly) clearing
    // its focus, so switching the sprint away doesn't forget the days it held.
    const banked = bankFocusDays(g, now);
    const next = turningOff || g.id !== id ? undefined : now;
    return banked.sprintFocusAt === next ? banked : { ...banked, sprintFocusAt: next };
  });
}

/**
 * The patch the skip (↺) pill applies to a habit to dismiss one missed day.
 * Always records the day in skippedDates. For calendar-anchored cadences
 * (daily / weekdays / specific-days / weekly) that is ALL it does — the
 * missed-day walk-back stops at a skipped date, and startDate must NOT move:
 * for weekly it is the schedule's weekday anchor, so advancing it by one day
 * per skip rotated the habit onto weekdays it was never scheduled for (label
 * and pills drifting Wed → Thu → Fri with each click). Period cadences
 * (monthly / yearly / custom) advance startDate past the WHOLE dismissed
 * period — one natural interval, not one day — which their rolling-window
 * detection relies on. Advancing by a single day (dayAfter) re-nagged every
 * day: `getGraceDays` re-flags `today − interval` daily, and a one-day bump
 * never got ahead of that sliding date, so `prevStr < startDate` stayed false
 * and the missed chip reappeared the very next day (see the daily skip run a
 * weekly custom habit accrued). One interval keeps it quiet until the next
 * period actually elapses.
 */
export function skipDayPatch(h: Habit, frozenDate: string): Partial<Habit> {
  const rec = h.recurrence ?? 'daily';
  const calendarCadence =
    rec === 'daily' || rec === 'weekdays' || rec === 'specific-days' || rec === 'weekly';
  return {
    ...(calendarCadence ? {} : { startDate: addDays(frozenDate, naturalIntervalDays(h)) }),
    skippedDates: [...(h.skippedDates ?? []), frozenDate],
  };
}

export function dateInCurrentPeriod(dateStr: string, h: Habit): boolean {
  const d = new Date(dateStr + 'T12:00');
  const now = new Date();
  switch (h.recurrence ?? 'daily') {
    case 'daily':
      return dateStr === toDateStr(now);
    case 'weekdays':
      return dateStr === toDateStr(now) && now.getDay() !== 0 && now.getDay() !== 6;
    case 'weekly':
      return getISOWeek(d) === getISOWeek(now) && d.getFullYear() === now.getFullYear();
    case 'monthly':
      return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth();
    case 'yearly':
      return d.getFullYear() === now.getFullYear();
    case 'custom':
      // Whole DAYS, not milliseconds since `now`. A millisecond window made the
      // period expire at whatever time of day the last completion happened to
      // sit at, so an "every 1 week" habit flipped out of Done mid-morning on
      // day 7 and back on day 8 — and it never lined up with the day-granular
      // schedule check below. Quantising both to days keeps them exact
      // complements: the period ends on precisely the day the habit falls due.
      return daysBetween(dateStr, toDateStr(now)) < Math.round(naturalIntervalDays(h));
    case 'specific-days': {
      const scheduled = h.specificDays ?? [];
      if (!scheduled.includes(now.getDay())) return false;
      return dateStr === toDateStr(now);
    }
    default:
      return dateStr === toDateStr(now);
  }
}

export function isHabitDoneThisPeriod(h: Habit): boolean {
  return (h.completions ?? []).some((d) => dateInCurrentPeriod(d, h));
}

/**
 * The next date a period cadence (monthly / yearly / custom) is expected on:
 * one natural interval after its last completion, or its start date if it has
 * never been logged. The later of the two wins, so the startDate a skip pushes
 * forward still governs.
 *
 * This is the anchor that puts period habits on a GRID tied to real events.
 * Without it the only notion of a period was a window sliding with `now`, and
 * an "every 1 week" habit behaved like a daily one: it sat on Today all seven
 * days, and once a period lapsed the missed-day chip pointed at `today − 7`,
 * a different, never-scheduled date every morning.
 */
export function nextExpectedDate(h: Habit): string {
  const comps = h.completions ?? [];
  const last = comps.length ? comps.reduce((m, d) => (d > m ? d : m)) : null;
  const fromLast = last ? addDays(last, Math.round(naturalIntervalDays(h))) : null;
  const start = h.startDate ?? null;
  if (fromLast && start) return fromLast > start ? fromLast : start;
  return fromLast ?? start ?? toDateStr(new Date());
}

/** Is this habit actually scheduled to appear today? Cadence-aware. */
export function isHabitScheduledToday(h: Habit): boolean {
  const today = toDateStr(new Date());
  const day = new Date().getDay(); // 0=Sun … 6=Sat
  switch (h.recurrence ?? 'daily') {
    case 'weekdays':
      return day !== 0 && day !== 6;
    case 'specific-days':
      return (h.specificDays ?? []).includes(day);
    case 'weekly':
      // Anchored to the weekday of its startDate (matching the streak/missed
      // logic). Shown only on that weekday; if no startDate is set, it has no
      // anchor, so fall back to showing it every day.
      return h.startDate ? new Date(h.startDate + 'T12:00').getDay() === day : true;
    case 'custom':
      // Due on its expected date and every day after until it is logged — an
      // open commitment, but one that only OPENS when the interval has actually
      // elapsed. Returning true unconditionally (as monthly/yearly still do,
      // where the calendar period is its own gate) turned every custom cadence
      // into a daily nag: "every 1 week" and "every 3 months" alike showed up
      // every single day from the moment they were created.
      return today >= nextExpectedDate(h);
    // monthly / yearly are open commitments: shown until completed for the
    // current calendar period, then they fall into Done. Their start date is
    // the one thing that can hold them back — a habit that begins next month
    // has no business on today's list.
    default:
      return !h.startDate || today >= h.startDate;
  }
}

/**
 * Should this habit appear on the Today tab at all?
 *
 * `isHabitScheduledToday` alone answers "is it due today", which is the wrong
 * question for a lapsed habit: a weekly Friday habit that goes un-logged is
 * only *due* on Fridays, so between one missed Friday and the next it dropped
 * off Today entirely — carrying a red missed-day chip nobody could see, let
 * alone clear. A habit is relevant when it's due today OR it still has an
 * outstanding missed day to log or skip.
 */
export function isHabitRelevantToday(h: Habit): boolean {
  return isHabitScheduledToday(h) || getGraceDays(h).length > 0;
}

/** Roughly how many days between expected completions, by cadence. */
export function naturalIntervalDays(h: Habit): number {
  switch (h.recurrence ?? 'daily') {
    case 'weekly':
      return 7;
    case 'monthly':
      return 30;
    case 'yearly':
      return 365;
    case 'specific-days': {
      const n = (h.specificDays ?? []).length;
      return n ? 7 / n : 7;
    }
    case 'custom': {
      const iv = Math.max(1, h.customInterval ?? 1);
      const u = h.customUnit ?? 'weeks';
      return iv * (u === 'days' ? 1 : u === 'weeks' ? 7 : u === 'months' ? 30 : 365);
    }
    default: // daily, weekdays
      return 1;
  }
}

/** Days since this habit was last completed; Infinity if never. */
export function daysSinceLastDone(h: Habit): number {
  const comps = h.completions ?? [];
  if (!comps.length) return Infinity;
  const last = comps.reduce(
    (max, d) => Math.max(max, new Date(d + 'T12:00').getTime()),
    0,
  );
  return (Date.now() - last) / 86_400_000;
}

/**
 * Compute streak from the completions array, using a 2-day grace window for
 * daily-ish habits so forgetting to log doesn't silently break a streak.
 * For weekly/monthly/etc habits, one completion per period is enough.
 */
export function computeStreakFromCompletions(completions: string[], h: Habit): number {
  if (!completions.length) return 0;
  const sorted = [...completions].sort().reverse(); // newest first
  const interval = naturalIntervalDays(h);
  const graceDays = interval <= 2 ? 2 : 0; // grace only for daily-ish habits
  // The FIRST gap is measured from today, which is not a completion — it is the
  // still-open current period. A habit isn't behind until `getGraceDays` says
  // so, and for a period cadence that takes a whole extra interval; holding the
  // walk to a bare `interval` there meant a weekly habit lost its streak for
  // being one day late, and catching up a missed week through the chip logged
  // the right date but still reported a streak of 0. Between completions the
  // cap stays tight, so a genuinely irregular run still breaks.
  const openPeriodSlack = Math.max(graceDays, interval);
  let streak = 0;
  let cursor = new Date();
  cursor.setHours(0, 0, 0, 0);
  let first = true;
  for (const d of sorted) {
    const day = new Date(d + 'T12:00');
    day.setHours(0, 0, 0, 0);
    const gapDays = Math.round((cursor.getTime() - day.getTime()) / 86_400_000);
    if (gapDays < 0) continue; // future date, skip
    const allowed = interval + (first ? openPeriodSlack : graceDays);
    first = false;
    if (gapDays <= allowed) {
      streak++;
      // Advance to the matched completion itself, NOT day - interval. Using
      // day - interval let the grace window compound: every step re-granted a
      // fresh interval+grace of slack, so completions up to 2*interval+grace
      // apart (4 days for a daily habit) counted as "in a row". Anchoring the
      // cursor to the actual day caps each gap at interval+grace as intended.
      cursor = new Date(day.getTime());
    } else {
      break;
    }
  }
  return streak;
}

/** A habit has been neglected when it's overdue by ≥ 2× its natural interval. */
export function isNeglected(h: Habit): boolean {
  if (h.kind !== 'habit') return false;
  return daysSinceLastDone(h) >= naturalIntervalDays(h) * 2;
}

/**
 * Returns missed scheduled dates (YYYY-MM-DD), oldest first, that the habit was
 * due on but never logged. Works for EVERY cadence:
 *   - calendar-day schedules (daily / weekdays / specific-days / weekly): the
 *     recent scheduled weekdays that elapsed un-logged, up to 2. A weekly habit
 *     is anchored to the weekday of its startDate, so "Weekly on Friday" flags
 *     the moment its Friday passes un-logged — it does NOT wait for the whole
 *     ISO week to elapse (which left a missed Friday invisible until Monday);
 *   - period schedules (monthly / yearly / custom): the most recent period that
 *     fully elapsed with no completion in it.
 * A habit never flags days before its startDate, so a habit created today never
 * shows a spurious "missed yesterday" chip.
 */
export function getGraceDays(h: Habit): string[] {
  if (h.kind !== 'habit') return [];

  const done = new Set(h.completions ?? []);
  const skipped = new Set(h.skippedDates ?? []);
  const startDateStr = h.startDate ?? null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const rec = h.recurrence ?? 'daily';

  // ---- Calendar-day cadences: enumerate the actual missed weekday occurrences.
  // `weekly` is treated as a specific-weekday schedule anchored to its startDate,
  // so a "Weekly on Friday" habit flags its missed Friday the next day rather
  // than waiting for the whole ISO week to elapse.
  if (rec === 'daily' || rec === 'weekdays' || rec === 'specific-days' || rec === 'weekly') {
    const weeklyDow = startDateStr ? new Date(startDateStr + 'T12:00').getDay() : today.getDay();
    const isScheduled = (d: Date): boolean => {
      const dow = d.getDay(); // 0=Sun … 6=Sat
      if (rec === 'weekdays') return dow !== 0 && dow !== 6;
      if (rec === 'specific-days') return (h.specificDays ?? []).includes(dow);
      if (rec === 'weekly') return dow === weeklyDow;
      return true; // daily
    };
    const missed: string[] = [];
    // Walk back day-by-day collecting the contiguous recent lapse (max 2). Stop
    // at the habit's start date or the first scheduled day that WAS logged.
    for (let i = 1; i <= 14 && missed.length < 2; i++) {
      const d = new Date(today);
      d.setDate(d.getDate() - i);
      const str = toDateStr(d);
      if (startDateStr && str < startDateStr) break; // before habit started
      if (skipped.has(str)) break;                    // explicitly skipped — stop
      if (!isScheduled(d)) continue;                 // not a due day
      if (done.has(str)) break;                       // last due day was logged
      missed.push(str);
    }
    return missed.reverse(); // oldest first so user processes in order
  }

  // ---- Period cadences (monthly / yearly / custom): flag the most recent
  // EXPECTED date that is a full interval in the past — i.e. the last occurrence
  // whose own period has since elapsed un-logged. The occurrences run on the
  // grid `nextExpectedDate(h) + k × interval`, so the flagged date is a day the
  // habit was genuinely due and it STAYS that day until it is logged or
  // skipped. The old rule flagged `today − interval` outright: a date that
  // advanced with the calendar, so a lapsed weekly habit showed a fresh missed
  // chip for a different arbitrary day every morning, and logging it recorded a
  // completion on a day the habit was never scheduled for.
  const interval = Math.round(naturalIntervalDays(h));
  const cutoff = addDays(toDateStr(today), -interval); // last fully elapsed day
  const firstExpected = nextExpectedDate(h);
  const elapsed = Math.floor(daysBetween(firstExpected, cutoff) / interval);
  if (elapsed < 0) return [];        // nothing due yet, or its period is still open
  const dueStr = addDays(firstExpected, elapsed * interval);
  if (startDateStr && dueStr < startDateStr) return []; // before the habit began
  if (skipped.has(dueStr)) return [];                   // explicitly skipped
  if (done.has(dueStr)) return [];                      // that occurrence was logged
  return [dueStr];
}

/**
 * Toggle a habit's completion for the RELEVANT occurrence, shared by the Align
 * and Today tabs:
 *   1. if the CURRENT PERIOD already has a satisfying completion → un-log it
 *      (undo). For weekly/monthly/etc. cadences the satisfying date is often
 *      not literally "today" (e.g. logged Monday, viewed Thursday) — checking
 *      only `completions.includes(today)` missed this and caused a second,
 *      duplicate completion to be logged instead of undoing;
 *   2. else work through the missed backlog oldest-first (frozen days);
 *   3. else log today ONLY if the habit is actually scheduled today;
 *   4. else no-op — never phantom-log a day the habit isn't due (which would
 *      move health without ever filling the card's circle).
 */
export function toggleHabitCompletion(h: Habit): Habit {
  const today = toDateStr(new Date());
  const completions = h.completions ?? [];
  const satisfying = completions.filter((d) => dateInCurrentPeriod(d, h));
  if (satisfying.length > 0) {
    const newCompletions = completions.filter((d) => !satisfying.includes(d));
    return {
      ...h,
      doneToday: newCompletions.includes(today) ? h.doneToday : false,
      completions: newCompletions,
      streak: computeStreakFromCompletions(newCompletions, h),
      completedAt: undefined,
    };
  }
  const frozen = getGraceDays(h);
  const target = frozen.length > 0 ? frozen[0] : isHabitScheduledToday(h) ? today : null;
  if (target === null) return h;
  const newCompletions = [...completions, target];
  return {
    ...h,
    doneToday: target === today ? true : h.doneToday,
    completions: newCompletions,
    streak: computeStreakFromCompletions(newCompletions, h),
    completedAt: Date.now(),
  };
}

export function buildTodayView(allGoals: Goal[], allHabits: Habit[], staleTasks: StaleTask[] = []) {
  // Inactive (paused) goals and their sub-goals are hidden from Today — their
  // tasks/habits don't appear in focus, needs-action, or the day's list, and
  // don't count toward the coach's progress.
  const parkedGoalIds = archivedGoalIdSet(allGoals);
  const goals  = allGoals.filter((g) => !parkedGoalIds.has(g.id));
  const habits = allHabits.filter((h) => !parkedGoalIds.has(h.goalId));

  // Shared health map: row chips + coach grounding all read the same numbers.
  const goalHealthMap = computeGoalHealthMap(goals, habits);

  // The single sprint focus (chosen in Align). Parked goals are already filtered
  // out above, so a paused focus goal simply doesn't surface here.
  const sprintFocusGoal = goals.find((g) => g.sprintFocusAt && !g.completedAt);

  // Every goal id in the focus goal's subtree — itself plus all descendant
  // sub-goals — so a top-level focus pulls in the tasks/habits hanging off its
  // sub-goals too, not just the ones tagged directly on it.
  const sprintFocusGoalIds = sprintFocusGoal
    ? goalSubtreeIds(goals, sprintFocusGoal.id)
    : new Set<string>();
  // The focus goal's whole to-do: every habit under it, plus its still-open
  // tasks (completed tasks drop off). Tasks first (soonest due first, undated
  // last), then habits — a stable, actionable order.
  const sprintFocusItems = sprintFocusGoal
    ? habits
        .filter((h) => sprintFocusGoalIds.has(h.goalId) && (h.kind === 'task' ? !h.completed : true))
        .sort((a, b) => {
          if (a.kind !== b.kind) return a.kind === 'task' ? -1 : 1;
          if (a.kind === 'task') return (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999');
          return 0;
        })
    : [];

  const today = toDateStr(new Date());
  const sevenDaysFromToday = addDays(today, 7);

  // --- Classify what's relevant *today* ---
  // A habit belongs on Today when it's due today OR it still owes a missed day
  // (see isHabitRelevantToday). Gating purely on the cadence made a weekly
  // habit vanish for six days after it lapsed — a "Weekly on Friday" habit
  // missed on the 24th was invisible Sat–Thu and only reappeared the following
  // Friday, so the backlog it carried could never be logged or skipped.
  const scheduledHabits = habits.filter(
    (h) => h.kind === 'habit' && isHabitRelevantToday(h),
  );
  const openHabits = scheduledHabits.filter((h) => !isHabitDoneThisPeriod(h));
  // Done stays anchored to the real cadence — a habit only pulled in by its
  // backlog shouldn't sit in "Done today" once that backlog is cleared.
  const doneHabits = scheduledHabits.filter(
    (h) => isHabitScheduledToday(h) && isHabitDoneThisPeriod(h),
  );

  const tasks = habits.filter((h) => h.kind === 'task');
  const openTasks = tasks.filter((h) => !h.completed);
  const overdueTasks = openTasks.filter((t) => t.dueDate && t.dueDate < today);
  const dueTodayTasks = openTasks.filter((t) => t.dueDate === today);
  const completedToday = tasks.filter(
    (t) => t.completed && t.completedAt && toDateStr(new Date(t.completedAt)) === today,
  );
  // Tasks the user hand-flagged (☀) as today's priority, in the Align tab.
  // Tomorrow-dated flags (evening clicks) count too, so they show immediately.
  const focusTasks = openTasks.filter((t) => isFocusFlagActive(t.focusDate, today));
  const focusTaskIds = new Set(focusTasks.map((t) => t.id));

  const doneItems = [...doneHabits, ...completedToday];

  // --- Overdue tasks: rendered inline in the Today list with their decision
  // actions (check off / reschedule / delete). Days-overdue comes
  // from the stale_tasks view when available, else computed locally so nothing
  // slips through between loads.
  const staleById = new Map(staleTasks.map((st) => [st.id, st]));
  const daysOverdueOf = (task: Habit): number => {
    const st = staleById.get(task.id);
    if (st && st.dueDate === task.dueDate) return st.daysOverdue;
    return Math.max(1, Math.floor(
      (Date.now() - new Date((task.dueDate ?? today) + 'T12:00').getTime()) / 86_400_000,
    ));
  };

  // Expired goals: deadline passed, still open — they need a decision too.
  const goalDeadline = (g: Goal): number | null => {
    if (g.horizon === 'ongoing') return null;
    const t = new Date(g.createdAt || Date.now());
    if (g.horizon === 'long') t.setFullYear(t.getFullYear() + (g.timeframe || 1));
    else t.setMonth(t.getMonth() + (g.timeframe || 1));
    return t.getTime();
  };
  const expiredGoals = goals.filter((g) => {
    if (g.completedAt) return false;
    const d = goalDeadline(g);
    return d !== null && d < Date.now();
  });

  // --- The Today list: your chosen focus tasks (☀) up top, then overdue /
  // due-today needing action, then the day's habits.
  // Overdue tasks you've already flagged for focus live in the focus section,
  // not here (no double-listing).
  const overdueSorted = [...overdueTasks]
    .filter((t) => !focusTaskIds.has(t.id))
    .sort((a, b) => daysOverdueOf(b) - daysOverdueOf(a));
  const dueTodayNotFocused = dueTodayTasks.filter((t) => !focusTaskIds.has(t.id));

  // "Needs action" holds both overdue and due-today. Cap overdue (worst first)
  // at 3 so a big backlog doesn't overwhelm the card, but always surface every
  // due-today task — otherwise a full overdue list would push today's own
  // deadlines out of sight. The next overdue task appears as each one is resolved.
  const TASK_CAP = 3;
  const pinnedOverdue = overdueSorted.slice(0, TASK_CAP);
  const pinnedDueToday = dueTodayNotFocused;
  const pinnedTasks = [...pinnedOverdue, ...pinnedDueToday];
  const upcomingTasks = openTasks
    .filter((task) => task.dueDate && task.dueDate > today && task.dueDate <= sevenDaysFromToday)
    .sort((a, b) => (a.dueDate ?? '').localeCompare(b.dueDate ?? ''));

  // Heuristic urgency for habits.
  const focusGoalIds = (() => {
    const ids = new Set<string>();
    (['long', 'short', 'ongoing'] as const).forEach((horizon) => {
      const seen = new Set<string>();
      goals.forEach((g) => {
        if (g.horizon === horizon && !g.parentGoalId && !seen.has(g.domainId)) {
          seen.add(g.domainId);
          ids.add(g.id);
        }
      });
    });
    return ids;
  })();
  const topAncestorId = (goalId: string): string | undefined => {
    let g = goals.find((x) => x.id === goalId);
    while (g?.parentGoalId) g = goals.find((x) => x.id === g!.parentGoalId);
    return g?.id;
  };
  const habitUrgency = (h: Habit): number => {
    let s = 0;
    s += getGraceDays(h).length * 30;            // missed backlog
    if (isNeglected(h)) s += 25;                  // neglected
    const since = daysSinceLastDone(h);
    const interval = naturalIntervalDays(h);
    s += since === Infinity ? 10 : Math.min(15, (since / interval) * 5);
    const top = topAncestorId(h.goalId);
    if (top && focusGoalIds.has(top)) s += 20;    // high-focus goal thread
    const gh = goalHealthMap[h.goalId];
    if (gh && gh.health <= 33) s += 15;           // rescue weak goals
    return s;
  };
  // ALL of today's open habits — the complete daily rhythm, urgency-sorted.
  const habitsToday = [...openHabits].sort((a, b) => habitUrgency(b) - habitUrgency(a));
  return { goals, habits, goalHealthMap, sprintFocusGoal, sprintFocusItems, today,
    openHabits, openTasks, focusTasks, doneItems, expiredGoals, goalDeadline,
    daysOverdueOf, pinnedOverdue, pinnedDueToday, pinnedTasks, upcomingTasks, habitsToday };
}
