import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  DndContext, DragOverlay, type DragEndEvent, type DragStartEvent,
  KeyboardSensor, MouseSensor, TouchSensor,
  useSensor, useSensors, closestCenter, useDroppable,
} from '@dnd-kit/core';
import {
  SortableContext, useSortable, arrayMove,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  domains as seedDomains,
  principles as seedPrinciples,
  sortDomains,
  initialGoals,
  initialHabits,
  uid,
  getGoalCountdown,
  getRecurrenceString,
  getTaskCountdown,
  type DomainId,
  type Domain,
  type Goal,
  type Habit,
  type ActionKind,
  type Recurrence,
  type CustomUnit,
  type ReflectionEntry,
  type HealthCredit,
  type Principle,
} from './data';
import { supabase } from './supabase';
import { Radar, reviewQueue, type Decisions, type ReviewDecision, type Opportunity } from './Radar';
import type { Session } from '@supabase/supabase-js';

type Tab = 'foundation' | 'align' | 'today' | 'radar';

interface ActionInput {
  startDate?: string;
  recurrence?: Recurrence;
  customInterval?: number;
  customUnit?: CustomUnit;
  specificDays?: number[];
  dueDate?: string;
  dueTime?: string;
  note?: string;
}

/* ---- Supabase row mappers ---- */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

/** Health badge data for a goal card — same calculation as the dashboard. */
interface GoalHealthInfo {
  health: number;   // 0–100
  nItems: number;   // direct habits/tasks + sub-goals attached to the goal
}

/** Optional action button rendered inside a toast (e.g. Undo a delete). */
interface ToastAction { label: string; run: () => void; }
/** Show a transient toast. Pass an action to render a button (holds the toast longer). */
type Flash = (msg: string, isError?: boolean, action?: ToastAction) => void;

/** Row from the stale_tasks view (RLS-safe, sorted worst-first). */
interface StaleTask {
  id: string;
  title: string;
  dueDate: string;      // YYYY-MM-DD
  goalTitle: string;
  daysOverdue: number;
}

function domainToRow(d: Domain, userId: string): Row {
  return { id: d.id, user_id: userId, name: d.name, blurb: d.blurb, values: d.values, vision: d.vision };
}
function domainFromRow(row: Row): Domain {
  return { id: row.id as DomainId, name: row.name, blurb: row.blurb, values: row.values, vision: row.vision };
}

function goalToRow(g: Goal, userId: string): Row {
  return {
    id: g.id, user_id: userId, domain_id: g.domainId,
    value_indexes: g.valueIndexes, horizon: g.horizon,
    title: g.title, parent_goal_id: g.parentGoalId ?? null,
    created_at: g.createdAt, timeframe: g.timeframe,
    completed_at: g.completedAt ?? null,
    sort_order: g.sortOrder ?? null,
    archived_at: g.archivedAt ?? null,
    sprint_focus_at: g.sprintFocusAt ?? null,
    sprint_focus_days: g.sprintFocusDays ?? null,
    retained_credits: g.retainedCredits ?? null,
  };
}
function goalFromRow(row: Row): Goal {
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

export function habitToRow(h: Habit, userId: string): Row {
  const completions = Array.isArray(h.completions) ? h.completions : [];
  return {
    id: h.id, user_id: userId, goal_id: h.goalId,
    title: h.title, kind: h.kind, done_today: h.doneToday,
    start_date: h.startDate ?? null, recurrence: h.recurrence ?? null,
    custom_interval: h.customInterval ?? null, custom_unit: h.customUnit ?? null,
    specific_days: h.specificDays ?? null,
    due_date: h.dueDate ?? null, due_time: h.dueTime ?? null,
    note: h.note ?? null, source_ref: h.sourceRef ?? null,
    focus_date: h.focusDate ?? null,
    skipped_dates: h.skippedDates ?? null,
    completed: h.completed ?? null, completed_at: h.completedAt ?? null,
    created_at: h.createdAt ?? null,
    completions,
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

function reflToRow(r: ReflectionEntry, userId: string): Row {
  const year = new Date(r.date).getFullYear();
  return {
    id: `${userId.slice(0, 8)}-W${r.weekNumber}-${year}`,
    user_id: userId, week_number: r.weekNumber, year,
    date: r.date, scores: r.scores, note: r.note,
  };
}
function reflFromRow(row: Row): ReflectionEntry {
  return { weekNumber: row.week_number, date: row.date, scores: row.scores, note: row.note };
}

function principleToRow(p: Principle, userId: string): Row {
  return {
    id: p.id, user_id: userId,
    title: p.title, detail: p.detail,
    sort_order: p.sortOrder, created_at: p.createdAt,
  };
}
function principleFromRow(row: Row): Principle {
  return {
    id: row.id,
    title: row.title ?? '',
    detail: row.detail ?? '',
    sortOrder: row.sort_order ?? 0,
    createdAt: row.created_at ?? 0,
  };
}

/* ---- Login screen ---- */
function LoginScreen() {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const submit = async () => {
    if (!email.trim() || !password) return;
    setLoading(true);
    setError(null);
    setNotice(null);

    if (mode === 'signin') {
      const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
      if (error) setError(error.message);
    } else {
      const { data, error } = await supabase.auth.signUp({ email: email.trim(), password });
      if (error) {
        setError(error.message);
      } else if (!data.session) {
        setNotice('Account created — check your email to confirm, then sign in.');
        setMode('signin');
      }
      // If session exists (email confirm disabled), onAuthStateChange handles it.
    }

    setLoading(false);
  };

  const switchMode = () => {
    setMode((m) => (m === 'signin' ? 'signup' : 'signin'));
    setError(null);
    setNotice(null);
  };

  return (
    <div className="login-screen">
      <div className="login-card">
        <div className="login-logo">Align</div>
        <p className="login-msg">{mode === 'signin' ? 'Sign in to continue.' : 'Create your account.'}</p>
        <input
          className="login-input"
          type="email"
          placeholder="you@example.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && submit()}
          autoFocus
        />
        <input
          className="login-input"
          type="password"
          placeholder="Password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && submit()}
        />
        {error && <p className="login-error">{error}</p>}
        {notice && <p className="login-sub">{notice}</p>}
        <button className="login-btn" onClick={submit} disabled={loading}>
          {loading ? '…' : mode === 'signin' ? 'Sign in' : 'Create account'}
        </button>
        <p className="login-switch">
          {mode === 'signin' ? "Don't have an account? " : 'Already have an account? '}
          <button className="login-switch-btn" onClick={switchMode}>
            {mode === 'signin' ? 'Create one' : 'Sign in'}
          </button>
        </p>
      </div>
    </div>
  );
}

// Auth failures that a page refresh would have fixed on its own: an expired or
// mid-rotation access token, or one whose `iat` is ahead of Supabase's clock
// (a device clock a few seconds fast). None of these mean the schema is wrong,
// so they get a token refresh + retry instead of an error toast.
const AUTH_RETRY_LIMIT = 2;
function isTransientAuthError(msg: string): boolean {
  return /jwt|token is expired|issued at future|invalid claim|bad_jwt|refresh token/i.test(msg);
}

export default function App() {
  // Auth
  const [session, setSession] = useState<Session | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [dataLoaded, setDataLoaded] = useState(false);
  const [cloudCheck, setCloudCheck] = useState<{ status: 'checking' | 'connected' | 'error'; goals?: number }>({ status: 'checking' });
  const [cloudCheckKey, setCloudCheckKey] = useState(0);

  useEffect(() => {
    // Hard timeout so a paused/unreachable Supabase project can't hang the app forever.
    const authTimeout = setTimeout(() => setAuthLoading(false), 8000);
    supabase.auth.getSession().then(({ data }) => {
      clearTimeout(authTimeout);
      setSession(data.session);
      setAuthLoading(false);
    }).catch(() => { clearTimeout(authTimeout); setAuthLoading(false); });
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_e, s) => {
      setSession(s);
      // Don't reset dataLoaded here — the data effect re-runs whenever session.user.id
      // changes (including sign-out), so it handles the no-session case itself.
      // Resetting dataLoaded on every null session (including INITIAL_SESSION when
      // Supabase is unavailable) would permanently lock the app on the loading screen.
    });
    return () => subscription.unsubscribe();
  }, []);

  // App state
  const [tab, setTab] = useState<Tab>('align');
  const [radarDecisions, setRadarDecisions] = useState<Decisions>({});
  const [radarItems, setRadarItems] = useState<Opportunity[]>([]);
  const [radarError, setRadarError] = useState('');
  const [radarLoading, setRadarLoading] = useState(false);
  const radarRequest = useRef(0);
  const radarTaskReload = useRef(false);
  useEffect(() => { radarRequest.current++; setRadarDecisions({}); setRadarItems([]); setRadarError(''); }, [session?.user.id]);
  const [domains, setDomains] = useState<Domain[]>(seedDomains);
  const [goals, setGoals] = useState<Goal[]>([]);
  const [habits, setHabits] = useState<Habit[]>([]);
  const [principles, setPrinciples] = useState<Principle[]>(seedPrinciples);
  // False when the `principles` table isn't in the database yet (the migration
  // in supabase/schema.sql hasn't been run). The app still works — principles
  // just stay local to the session instead of syncing — so a deploy that lands
  // before the migration can't brick Foundation.
  const principlesTableOk = useRef(true);
  const [reflectOpen, setReflectOpen] = useState(false);
  const [reflections, setReflections] = useState<ReflectionEntry[]>([]);
  const [toast, setToast] = useState<{ msg: string; action?: ToastAction } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Overdue tasks needing triage (stale_tasks view, worst-first). Snapshot
  // from load; rows drop out client-side once the user acts on them.
  const [staleTasks, setStaleTasks] = useState<StaleTask[]>([]);

  // True while applying data freshly loaded from the DB, so the sync effects
  // don't immediately re-upsert it (which could overwrite newer data written
  // by another session/tab).
  const hydrating = useRef(false);
  // Sign-in can arrive after the no-session render marked the UI ready. Do
  // not sync seed/default state until this exact account has loaded successfully.
  const loadedForUser = useRef<string | null>(null);

  // Bumped to force a re-read of the DB (see the visibility effect below).
  const [reloadKey, setReloadKey] = useState(0);
  // When the last successful load finished, so a refetch only fires if the data
  // on screen has actually had time to go stale.
  const lastLoadedAt = useRef(0);
  // Consecutive transient-auth retries for the current load (reset on success).
  const authRetries = useRef(0);
  // Writes for a table are serialized. Supabase requests can otherwise finish
  // out of order, allowing an older whole-array snapshot to land after a newer
  // edit from this same tab.
  const syncQueues = useRef<Record<string, Promise<void>>>({});

  const enqueueSync = (
    label: string,
    write: () => PromiseLike<{ error: { message: string } | null }>,
  ) => {
    const previous = syncQueues.current[label] ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(async () => {
      let retried = false;
      while (true) {
        const { error } = await write();
        if (!error) return;
        console.error(`sync ${label}:`, error);
        if (!retried && isTransientAuthError(error.message)) {
          retried = true;
          await supabase.auth.refreshSession().catch(() => {});
          continue;
        }
        setToast({ msg: `⚠ Save failed: ${error.message}` });
        return;
      }
    });
    syncQueues.current[label] = run.catch(() => undefined);
    return run;
  };

  // Load data from Supabase on sign-in. Keyed on the user id (not the whole
  // session object) so it doesn't re-run on every token refresh or auth event,
  // which would re-read stale data and clobber in-progress local edits — plus
  // `reloadKey` for the deliberate refetches below.
  useEffect(() => {
    const keepRadarMounted = radarTaskReload.current && loadedForUser.current === session?.user.id;
    radarTaskReload.current = false;
    loadedForUser.current = null;
    if (!session) { setDataLoaded(true); return; }
    if (!keepRadarMounted) setDataLoaded(false);
    let active = true;
    const userId = session.user.id;
    const timeout = setTimeout(() => {
      if (!active) return;
      setToast({ msg: '⚠ Database taking too long — try refreshing' });
      setDataLoaded(true);
    }, 10000);
    Promise.all([
      supabase.from('domains').select('*').eq('user_id', userId),
      supabase.from('goals').select('*').eq('user_id', userId)
        .order('sort_order', { ascending: true, nullsFirst: false })
        .order('created_at', { ascending: true }),
      supabase.from('habits').select('*').eq('user_id', userId).order('id'),
      supabase.from('reflections').select('*').eq('user_id', userId).order('date'),
      // Scoped to the user like every other load — stale_tasks is a plain view,
      // so it does NOT inherit the underlying tables' row-level security.
      supabase.from('stale_tasks').select('*').eq('user_id', userId),
      supabase.from('principles').select('*').eq('user_id', userId)
        .order('sort_order', { ascending: true, nullsFirst: false }),
    ]).then(([d, g, h, r, st, pr]) => {
      if (!active) return;
      const dbError = d.error || g.error || h.error || r.error;
      if (dbError) {
        console.error('Supabase load error:', dbError.message);
        // A token that's expired, mid-rotation, or stamped in the future
        // (phone clock slightly ahead of Supabase) fails the whole load even
        // though nothing is wrong with the schema. That's exactly the case a
        // manual refresh fixes, so do it ourselves: refresh the token and
        // re-run the load rather than showing a scary schema error.
        if (isTransientAuthError(dbError.message) && authRetries.current < AUTH_RETRY_LIMIT) {
          authRetries.current += 1;
          clearTimeout(timeout);
          const backoff = 400 * authRetries.current;
          supabase.auth.refreshSession()
            .catch(() => {})
            .then(() => setTimeout(() => setReloadKey((k) => k + 1), backoff));
          return;
        }
        setToast({ msg: `⚠ DB error: ${dbError.message} — run supabase/schema.sql` });
        setDataLoaded(true);
        return;
      }
      authRetries.current = 0;

      // Seed default content ONLY for brand-new accounts. Once an account has
      // been seeded, never repopulate defaults — an empty table means the user
      // deleted everything, not that they're new. This prevents deploys/reloads
      // from wiping saved data.
      const alreadySeeded = session.user.user_metadata?.seeded === true;

      hydrating.current = true; // skip the sync effects triggered by these setState calls

      if (d.data?.length) {
        setDomains(sortDomains(d.data.map(domainFromRow)));
      } else if (!alreadySeeded) {
        supabase.from('domains').insert(seedDomains.map((x) => domainToRow(x, userId)));
      }
      if (g.data?.length) {
        setGoals(g.data.map(goalFromRow));
      } else if (!alreadySeeded) {
        supabase.from('goals').insert(initialGoals.map((x) => goalToRow(x, userId)));
        setGoals(initialGoals);
      }
      if (h.data?.length) {
        setHabits(h.data.map(habitFromRow));
      } else if (!alreadySeeded) {
        supabase.from('habits').insert(initialHabits.map((x) => habitToRow(x, userId)));
        setHabits(initialHabits);
      }
      if (r.data?.length) {
        const loaded = r.data.map(reflFromRow);
        // Deduplicate: if two rows share the same week+year, keep the one with the latest date
        const byKey = new Map<string, ReflectionEntry>();
        for (const e of loaded) {
          const k = `${e.weekNumber}-${new Date(e.date).getFullYear()}`;
          const cur = byKey.get(k);
          if (!cur || e.date > cur.date) byKey.set(k, e);
        }
        setReflections([...byKey.values()]);
      }

      // Principles are additive, and their table may not exist yet (migration
      // not run). Like stale_tasks, a failure here must never block the app —
      // it just means principles don't sync this session.
      if (pr.error) {
        principlesTableOk.current = false;
        console.warn('principles load:', pr.error.message);
      } else if (pr.data?.length) {
        setPrinciples(pr.data.map(principleFromRow));
      } else if (!alreadySeeded) {
        supabase.from('principles').insert(seedPrinciples.map((x) => principleToRow(x, userId)));
        setPrinciples(seedPrinciples);
      } else {
        // Seeded account with no rows = deliberately emptied. Respect that.
        setPrinciples([]);
      }

      // Triage list is additive — a view error must never block the app.
      if (st.error) {
        console.warn('stale_tasks load:', st.error.message);
      } else if (st.data) {
        setStaleTasks(st.data.map((row: Row) => ({
          id: row.id,
          title: row.title,
          dueDate: row.due_date,
          goalTitle: row.goal_title ?? '',
          daysOverdue: Number(row.days_overdue ?? 0),
        })));
      }

      // Mark this account as seeded so we never reseed/overwrite again.
      if (!alreadySeeded) supabase.auth.updateUser({ data: { seeded: true } });
      clearTimeout(timeout);
      lastLoadedAt.current = Date.now();
      loadedForUser.current = userId;
      setDataLoaded(true);
    }).catch((err) => {
      if (!active) return;
      clearTimeout(timeout);
      console.error('Supabase load failed:', err);
      setToast({ msg: '⚠ Could not reach database — check your connection' });
      setDataLoaded(true);
    });
    return () => {
      active = false;
      clearTimeout(timeout);
    };
  }, [session?.user?.id, reloadKey]);

  // Re-read the DB when the tab comes back to the foreground. Without this the
  // app only ever showed the snapshot it loaded at page open: edit on your
  // phone, and the desktop tab kept serving stale goals indefinitely — and
  // since the sync is a whole-array upsert, that stale tab would then write its
  // old view back over the newer one on the next edit.
  //
  // Throttled so tab-flicking doesn't hammer the DB, and skipped while an edit
  // is mid-flight would be nice — but the sync is fire-and-forget and already
  // last-write-wins, so a refetch is strictly fresher than what's on screen.
  useEffect(() => {
    if (!session) return;
    const REFETCH_AFTER_MS = 60_000;
    const maybeRefetch = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastLoadedAt.current < REFETCH_AFTER_MS) return;
      setReloadKey((k) => k + 1);
    };
    document.addEventListener('visibilitychange', maybeRefetch);
    window.addEventListener('online', maybeRefetch);
    return () => {
      document.removeEventListener('visibilitychange', maybeRefetch);
      window.removeEventListener('online', maybeRefetch);
    };
  }, [session?.user?.id]);

  // Sync domains
  useEffect(() => {
    if (!dataLoaded || hydrating.current || !session || loadedForUser.current !== session.user.id) return;
    const userId = session.user.id;
    const timer = setTimeout(() => enqueueSync(
      'domains',
      () => supabase.from('domains').upsert(domains.map((x) => domainToRow(x, userId)), { onConflict: 'id,user_id' }),
    ), 250);
    return () => clearTimeout(timer);
  }, [domains, dataLoaded, session?.user?.id]);

  // Sync goals
  useEffect(() => {
    if (!dataLoaded || hydrating.current || !session || loadedForUser.current !== session.user.id || !goals.length) return;
    const userId = session.user.id;
    const timer = setTimeout(() => enqueueSync(
      'goals',
      () => supabase.from('goals').upsert(goals.map((x) => goalToRow(x, userId)), { onConflict: 'id' }),
    ), 250);
    return () => clearTimeout(timer);
  }, [goals, dataLoaded, session?.user?.id]);

  // Sync habits
  useEffect(() => {
    if (!dataLoaded || hydrating.current || !session || loadedForUser.current !== session.user.id || !habits.length) return;
    const userId = session.user.id;
    const timer = setTimeout(() => enqueueSync(
      'habits',
      () => supabase.from('habits').upsert(habits.map((x) => habitToRow(x, userId)), { onConflict: 'id' }),
    ), 250);
    return () => clearTimeout(timer);
  }, [habits, dataLoaded, session?.user?.id]);

  // Sync reflections
  useEffect(() => {
    if (!dataLoaded || hydrating.current || !session || loadedForUser.current !== session.user.id || !reflections.length) return;
    const userId = session.user.id;
    const timer = setTimeout(() => enqueueSync(
      'reflections',
      () => supabase.from('reflections').upsert(reflections.map((x) => reflToRow(x, userId)), { onConflict: 'id' }),
    ), 250);
    return () => clearTimeout(timer);
  }, [reflections, dataLoaded, session?.user?.id]);

  // Sync principles. Unlike the others this CAN legitimately go to zero rows
  // (delete the last principle), so removals are handled by deletePrinciple
  // below rather than by a length guard here.
  useEffect(() => {
    if (!dataLoaded || hydrating.current || !session || loadedForUser.current !== session.user.id) return;
    if (!principlesTableOk.current || !principles.length) return;
    const userId = session.user.id;
    const timer = setTimeout(() => enqueueSync(
      'principles',
      () => supabase.from('principles').upsert(principles.map((x) => principleToRow(x, userId)), { onConflict: 'id' }),
    ), 250);
    return () => clearTimeout(timer);
  }, [principles, dataLoaded, session?.user?.id]);

  // Explicit delete — upsert never removes rows.
  const deletePrincipleFromDb = (id: string) => {
    if (!session || !principlesTableOk.current) return;
    supabase.from('principles').delete().eq('id', id).eq('user_id', session.user.id)
      .then(({ error }) => { if (error) console.error('delete principle:', error); });
  };

  // Clear the hydration flag after the sync effects above have evaluated for
  // this render, so subsequent user edits sync normally.
  useEffect(() => {
    hydrating.current = false;
  });

  // Explicit delete helpers (upsert doesn't remove rows)
  const deleteGoalFromDb = async (ids: string[]) => {
    if (!session) return;
    const { error: habitError } = await supabase.from('habits').delete().in('goal_id', ids);
    if (habitError) {
      console.error('delete habits for goal:', habitError);
      flash('Delete failed: ' + habitError.message, true);
      return;
    }
    const { error: goalError } = await supabase.from('goals').delete().in('id', ids);
    if (goalError) {
      console.error('delete goals:', goalError);
      flash('Delete failed: ' + goalError.message, true);
    }
  };
  const deleteHabitFromDb = (id: string) => {
    if (!session) return;
    supabase.from('habits').delete().eq('id', id)
      .then(({ error }) => { if (error) { console.error('delete habit:', error); flash('Delete failed: ' + error.message, true); } });
  };

  const [reviewOpen, setReviewOpen] = useState(false);
  const [dashboardOpen, setDashboardOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);

  // A read-only connection check also confirms that this account's goals are
  // available in the cloud, without reloading or overwriting local edits.
  useEffect(() => {
    if (!profileOpen || !session) return;
    let active = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    setCloudCheck({ status: 'checking' });
    Promise.resolve(supabase.from('goals').select('id', { count: 'exact', head: true })
      .eq('user_id', session.user.id).abortSignal(controller.signal))
      .then(({ count, error }) => {
        if (active) setCloudCheck(error ? { status: 'error' } : { status: 'connected', goals: count ?? 0 });
      }, () => {
        if (active) setCloudCheck({ status: 'error' });
      }).finally(() => clearTimeout(timeout));
    return () => { active = false; clearTimeout(timeout); controller.abort(); };
  }, [profileOpen, session?.user?.id, cloudCheckKey]);

  const flash: Flash = (msg, isError = false, action) => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ msg: isError ? `⚠ ${msg}` : msg, action });
    // Actionable toasts (e.g. Undo) linger longer so there's time to click.
    toastTimer.current = setTimeout(() => setToast(null), action ? 6000 : 2500);
  };

  const refreshRadar = async () => {
    if (!session) return;
    const request = ++radarRequest.current;
    setRadarLoading(true); setRadarError('');
    const { data, error } = await supabase.from('career_opportunities').select('*').eq('user_id', session.user.id).order('created_at', { ascending: false });
    if (request !== radarRequest.current) return;
    if (error) { setRadarError('Live feed is not connected yet.'); setRadarItems([]); }
    else {
      setRadarItems((data ?? []).map(r => ({ id: r.id, title: r.title, organization: r.organization, category: r.category, description: r.description, deadline: r.deadline ?? undefined, source: r.source_url ?? undefined, suggestedGoalId: r.suggested_goal_id ?? undefined, assessment: r.assessment ?? undefined, timeline: Array.isArray(r.timeline) ? r.timeline.filter((t: any) => typeof t?.label === 'string' && typeof t?.date === 'string') : undefined, portalFit: r.portal_fit ?? undefined, sourceStage: r.source_stage ?? undefined, closingNote: r.closing_note ?? undefined, starred: r.starred === true })));
      setRadarDecisions(Object.fromEntries((data ?? []).filter(r => r.decision).map(r =>
        [r.id, { status: r.decision, deferredAt: r.deferred_at ?? undefined }])));
    }
    setRadarLoading(false);
  };
  useEffect(() => { void refreshRadar(); return () => { radarRequest.current++; }; }, [tab, session?.user.id]);
  const decideRadar = async (id: string, decision?: ReviewDecision): Promise<boolean> => {
    if (!session) return false;
    const userId = session.user.id;
    let saved = false;
    try {
      await enqueueSync(`radar decision ${id}`, async () => {
        const result = await supabase.from('career_opportunities')
          .update({ decision: decision?.status ?? null, deferred_at: decision?.deferredAt ?? null })
          .eq('id', id).eq('user_id', userId).select('id').single();
        if (!result.error) {
          saved = true;
          await refreshRadar();
        }
        return result;
      });
    } catch { flash('Could not update Radar. Try again.', true); }
    return saved;
  };

  const starRadar = async (id: string, starred: boolean) => {
    if (!session) return;
    const userId = session.user.id;
    try {
      await enqueueSync(`radar star ${id}`, async () => {
        const result = await supabase.from('career_opportunities')
          .update({ starred }).eq('id', id).eq('user_id', userId).select('id').single();
        if (!result.error && loadedForUser.current === userId) await refreshRadar();
        return result;
      });
    } catch { flash('Could not save the Radar star. Try again.', true); }
  };

  if (authLoading || !dataLoaded) {
    return (
      <div className="app-loading">
        <div className="app-loading-text">Loading…</div>
      </div>
    );
  }
  if (!session) return <LoginScreen />;

  const radarCount = reviewQueue(radarItems, radarDecisions, toDateStr(new Date())).length;
  const unavailableRadarGoals = expandGoalSubtrees(goals, goals.filter(g => g.archivedAt || g.completedAt).map(g => g.id));
  const radarGoals = goals.filter(g => g.domainId === 'career' && !unavailableRadarGoals.has(g.id));

  return (
    <div className="app">
      <main>
        {tab === 'radar' && <Radar key={session.user.id} items={radarItems} decisions={radarDecisions}
          onDecision={decideRadar} onRemove={async id => {
          const { error } = await supabase.from('career_opportunities').delete()
            .eq('user_id', session.user.id).eq('id', id).select('id').single();
          if (error) { flash('Could not remove opportunity: ' + error.message, true); throw error; }
          setRadarItems(items => items.filter(item => item.id !== id));
          await refreshRadar();
        }} onStar={starRadar} goals={radarGoals} loading={radarLoading} error={radarError}
          onAdd={async (o, goalId, title, dueDate) => {
          if (!radarGoals.some(g => g.id === goalId)) throw new Error('Choose an active Career goal');
          const { error } = await supabase.rpc('career_opportunity_add_task', { opportunity_id: o.id, target_goal_id: goalId, task_title: title, task_due_date: dueDate || null });
          if (error) { flash('Could not add task: ' + error.message, true); throw error; }
          flash('Task added to Career');
          void refreshRadar();
          radarTaskReload.current = true;
          setReloadKey(k => k + 1);
        }} />}
        {tab === 'foundation' && (
          <Foundation
            domains={domains}
            setDomains={setDomains}
            setGoals={setGoals}
            setReflections={setReflections}
            principles={principles}
            setPrinciples={setPrinciples}
            onDeletePrincipleFromDb={deletePrincipleFromDb}
          />
        )}
        {tab === 'align' && (
          <Align
            domains={domains}
            goals={goals}
            setGoals={setGoals}
            habits={habits}
            setHabits={setHabits}
            flash={flash}
            onDeleteGoalFromDb={deleteGoalFromDb}
            onDeleteHabitFromDb={deleteHabitFromDb}
          />
        )}
        {tab === 'today' && (
          <Today
            habits={habits}
            setHabits={setHabits}
            goals={goals}
            domains={domains}
            reflections={reflections}
            staleTasks={staleTasks}
            onDeleteHabitFromDb={deleteHabitFromDb}
            setGoals={setGoals}
            onDeleteGoalFromDb={deleteGoalFromDb}
            onReflect={() => setReflectOpen(true)}
            flash={flash}
          />
        )}
      </main>

      {reflectOpen && (
        <Reflect
          domains={domains}
          onClose={() => setReflectOpen(false)}
          onSave={(scores, note, weekNumber, date) => {
            const entry: ReflectionEntry = { weekNumber, date, scores, note };
            const year = new Date(date).getFullYear();
            setReflections((r) => [
              ...r.filter((x) => !(x.weekNumber === weekNumber && new Date(x.date).getFullYear() === year)),
              entry,
            ]);
            flash('Reflection saved');
          }}
        />
      )}

      {reviewOpen && (
        <ReviewPanel
          domains={domains}
          goals={goals}
          habits={habits}
          reflections={reflections}
          onReset={() => {
            setReflections([]);
            if (session) supabase.from('reflections').delete().eq('user_id', session.user.id);
          }}
          onClose={() => setReviewOpen(false)}
        />
      )}

      {dashboardOpen && (
        <GoalsDashboard
          domains={domains}
          goals={goals}
          habits={habits}
          onClose={() => setDashboardOpen(false)}
        />
      )}

      <button className="dashboard-btn" onClick={() => setDashboardOpen(true)} aria-label="Goals dashboard">
        <IconDashboard />
      </button>
      <a
        className="portal-btn"
        href="https://portal-agent-pipeline.vercel.app/"
        target="_blank"
        rel="noreferrer"
        aria-label="Open The Portal"
      >
        <IconPortal />
      </a>
      <button className="profile-btn" onClick={() => setReviewOpen(true)} aria-label="Review">
        <IconCompass />
      </button>
      {session && (
        <div className="user-menu">
          <button
            className="user-btn"
            onClick={() => setProfileOpen((o) => !o)}
            aria-label="Account"
          >
            <IconUser />
          </button>
          {profileOpen && (
            <>
              <div className="user-dropdown-backdrop" onClick={() => setProfileOpen(false)} />
              <div className="user-dropdown">
                <div className="user-dropdown-email">{session.user.email}</div>
                <div className="user-dropdown-email" role="status" aria-live="polite">
                  {cloudCheck.status === 'checking' ? 'Checking cloud connection…'
                    : cloudCheck.status === 'connected' ? `Cloud connected · ${cloudCheck.goals} saved goals`
                    : 'Cloud unavailable — check your connection and retry'}
                </div>
                <button
                  className="user-dropdown-signout"
                  disabled={cloudCheck.status === 'checking'}
                  onClick={() => { setCloudCheck({ status: 'checking' }); setCloudCheckKey((k) => k + 1); }}
                >
                  Check cloud connection
                </button>
                <button
                  className="user-dropdown-signout"
                  onClick={() => { supabase.auth.signOut(); setProfileOpen(false); }}
                >
                  Sign out
                </button>
              </div>
            </>
          )}
        </div>
      )}

      {toast && (
        <div className="toast">
          <span>{toast.msg}</span>
          {toast.action && (
            <button
              type="button"
              className="toast-action"
              onClick={() => {
                if (toastTimer.current) clearTimeout(toastTimer.current);
                toast.action!.run();
                setToast(null);
              }}
            >
              {toast.action.label}
            </button>
          )}
        </div>
      )}

      <nav className="nav">
        <NavBtn label="Foundation" active={tab === 'foundation'} onClick={() => setTab('foundation')} icon={<IconBase />} />
        <NavBtn label="Align" active={tab === 'align'} onClick={() => setTab('align')} icon={<IconAlign />} />
        <NavBtn label="Today" active={tab === 'today'} onClick={() => setTab('today')} icon={<IconCheck />} />
        <button className={`radar-nav${tab === 'radar' ? ' active' : ''}`} onClick={() => setTab('radar')} aria-current={tab === 'radar' ? 'page' : undefined} aria-label={`Radar, ${radarCount} opportunities`}><svg className="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><path d="M12 12l7-7"/><circle cx="12" cy="12" r="1.5" fill="currentColor"/></svg>Radar{radarCount > 0 && <span className="radar-badge">{radarCount}</span>}</button>
      </nav>
    </div>
  );
}

/* ---------------- Date / Time Button ---------------- */
// Cross-browser picker field. Native date/time inputs render inconsistently
// when empty (iOS shows a blank box; desktop shows raw mm/dd/yyyy segments),
// and overlaying text on a live input collides with that native text. So we
// render our OWN facade (icon + formatted value or "Choose date/time") and lay
// a fully transparent native input over the whole field: the input still
// catches taps and opens the picker (showPicker on desktop, tap-to-focus on
// iOS), but the user only ever sees the facade we control.
function formatDateDisplay(v: string): string {
  const [y, m, d] = v.split('-').map(Number);
  if (!y || !m || !d) return v;
  const MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const base = `${MON[m - 1]} ${d}`;
  return y === new Date().getFullYear() ? base : `${base}, ${y}`;
}
function formatTimeDisplay(v: string): string {
  const [h, min] = v.split(':').map(Number);
  if (Number.isNaN(h)) return v;
  const ampm = h < 12 ? 'AM' : 'PM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(min ?? 0).padStart(2, '0')} ${ampm}`;
}
function DateTimeField({ type, value, onChange, label, compact, clearable }: {
  type: 'date' | 'time'; value: string; onChange: (v: string) => void; label: string; compact?: boolean; clearable?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const icon = type === 'date' ? '📅' : '🕐';
  const display = value
    ? (type === 'date' ? formatDateDisplay(value) : formatTimeDisplay(value))
    : (type === 'date' ? 'Choose date' : 'Choose time');
  // Desktop needs an explicit open (clicking a transparent input's body doesn't
  // drop the calendar); showPicker() does. iOS opens on the tap-to-focus itself.
  const openPicker = () => {
    const el = inputRef.current as (HTMLInputElement & { showPicker?: () => void }) | null;
    if (el && typeof el.showPicker === 'function') {
      try { el.showPicker(); } catch { /* iOS/older: focus fallback below */ }
    }
  };
  return (
    // Deliberately NOT a <label>: a label forwards any tap inside it — clear
    // button included — to its input as a browser default action, and on iOS
    // focusing a date input opens the picker and re-fills the value the ✕ had
    // just cleared. Tap-to-open still works because the transparent input
    // itself covers the whole field; the input carries an aria-label.
    <span className={`date-field${compact ? ' date-field--compact' : ''}`}>
      {/* Caption above the field (skipped in compact mode, where the value is
          always present, e.g. rescheduling an existing due date). */}
      {!compact && <span className="date-field-label">{label}</span>}
      <span className="date-input-wrap" onClick={openPicker}>
        <span className={`date-facade${value ? '' : ' date-facade--empty'}`} aria-hidden="true">
          <span className="date-facade-icon">{icon}</span>
          <span className="date-facade-text">{display}</span>
        </span>
        <input
          ref={inputRef}
          type={type}
          value={value}
          aria-label={label}
          onChange={(e) => onChange(e.target.value)}
          className="date-input-overlay"
        />
        {clearable && value && (
          <button
            type="button"
            className="date-clear"
            aria-label={`Clear ${label.toLowerCase()}`}
            title={`Clear ${label.toLowerCase()}`}
            // Sits above the overlay. Stop the bubble (which would hit
            // openPicker) and the default on the press itself, so the tap
            // can't focus the underlying date input — iOS opens the picker on
            // focus and re-fills the value the ✕ just cleared.
            onPointerDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
            onTouchEnd={(e) => { e.preventDefault(); e.stopPropagation(); inputRef.current?.blur(); onChange(''); }}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              inputRef.current?.blur();
              onChange('');
            }}
          >
            ✕
          </button>
        )}
      </span>
    </span>
  );
}

function DateBtn({ value, onChange, placeholder, compact, clearable }: { value: string; onChange: (v: string) => void; placeholder: string; compact?: boolean; clearable?: boolean }) {
  return <DateTimeField type="date" value={value} onChange={onChange} label={placeholder} compact={compact} clearable={clearable} />;
}

function TimeBtn({ value, onChange, placeholder, clearable }: { value: string; onChange: (v: string) => void; placeholder: string; clearable?: boolean }) {
  return <DateTimeField type="time" value={value} onChange={onChange} label={placeholder} clearable={clearable} />;
}

/* ---------------- Foundation ---------------- */
/** Return the one removed position for a simple value deletion, or null for an
 * edit/addition. Value labels can be renamed without changing goal tags; only
 * deletion changes the positional value_indexes contract. */
export function removedValueIndex(previous: string[], next: string[]): number | null {
  if (next.length !== previous.length - 1) return null;
  for (let removed = 0; removed < previous.length; removed += 1) {
    const without = previous.filter((_, index) => index !== removed);
    if (without.every((value, index) => value === next[index])) return removed;
  }
  return null;
}

/** Keep goal tags attached to their original value when that value is removed
 * from a domain's positional values array. */
export function reindexGoalValuesAfterRemoval(goals: Goal[], domainId: DomainId, removedIndex: number): Goal[] {
  return goals.map((goal) => {
    if (goal.domainId !== domainId) return goal;
    const valueIndexes = goal.valueIndexes
      .filter((index) => index !== removedIndex)
      .map((index) => (index > removedIndex ? index - 1 : index));
    return valueIndexes.length === goal.valueIndexes.length &&
      valueIndexes.every((index, i) => index === goal.valueIndexes[i])
      ? goal
      : { ...goal, valueIndexes };
  });
}

/** Reflection scores use the same stable slot identity as goal value tags.
 * Labels are editable presentation; the slot is the persisted identity. */
export function reflectionValueKey(domainId: DomainId | string, valueIndex: number): string {
  return `${domainId}:${valueIndex}`;
}

const REFLECTION_INDEX_SUFFIX = /^\d+$/;

/** Keep canonical reflection keys aligned with goal value indexes after a value
 * is removed. Legacy label keys are left intact for backward-compatible reads;
 * the production data migration canonicalises all currently recognised keys. */
export function reindexReflectionScoresAfterRemoval(
  reflections: ReflectionEntry[],
  domainId: DomainId,
  removedIndex: number,
): ReflectionEntry[] {
  const prefix = `${domainId}:`;
  return reflections.map((reflection) => {
    let changed = false;
    const scores: Record<string, number> = {};
    for (const [key, score] of Object.entries(reflection.scores)) {
      if (!key.startsWith(prefix)) {
        scores[key] = score;
        continue;
      }
      const suffix = key.slice(prefix.length);
      if (!REFLECTION_INDEX_SUFFIX.test(suffix)) {
        scores[key] = score;
        continue;
      }
      const index = Number(suffix);
      changed = changed || index >= removedIndex;
      if (index === removedIndex) continue;
      scores[reflectionValueKey(domainId, index > removedIndex ? index - 1 : index)] = score;
    }
    return changed ? { ...reflection, scores } : reflection;
  });
}

function Foundation({
  domains,
  setDomains,
  setGoals,
  setReflections,
  principles,
  setPrinciples,
  onDeletePrincipleFromDb,
}: {
  domains: Domain[];
  setDomains: (d: Domain[]) => void;
  setGoals: React.Dispatch<React.SetStateAction<Goal[]>>;
  setReflections: React.Dispatch<React.SetStateAction<ReflectionEntry[]>>;
  principles: Principle[];
  setPrinciples: (p: Principle[]) => void;
  onDeletePrincipleFromDb: (id: string) => void;
}) {
  const [open, setOpen] = useState<DomainId | null>(null);

  const updateVision = (id: DomainId, vision: string) =>
    setDomains(domains.map((d) => (d.id === id ? { ...d, vision } : d)));

  const updateValues = (id: DomainId, values: string[]) => {
    const previous = domains.find((d) => d.id === id)?.values ?? [];
    setDomains(domains.map((d) => (d.id === id ? { ...d, values } : d)));
    const removedIndex = removedValueIndex(previous, values);
    if (removedIndex != null) {
      setGoals((current) => reindexGoalValuesAfterRemoval(current, id, removedIndex));
      setReflections((current) => reindexReflectionScoresAfterRemoval(current, id, removedIndex));
    }
  };

  return (
    <div className="screen">
      <div className="eyebrow">Foundation</div>
      <h1>What matters</h1>
      <p className="lede">
        How you decide, then what you're aiming at in each domain.
      </p>

      <Principles
        principles={principles}
        setPrinciples={setPrinciples}
        onDeleteFromDb={onDeletePrincipleFromDb}
      />

      <div className="section-head">Domains</div>

      {domains.map((d) => {
        const isOpen = open === d.id;
        return (
          <div key={d.id} className={`domain-card${isOpen ? ' open' : ''}`}>
            <button
              className="domain-head"
              onClick={() => setOpen(isOpen ? null : d.id)}
            >
              <span>
                <span className="domain-name">{d.name}</span>
                <span className="domain-blurb">{d.blurb}</span>
              </span>
              <Chevron up={isOpen} />
            </button>

            {isOpen && (
              <div className="domain-body">
                <div className="label">Values</div>
                <EditableValues
                  values={d.values}
                  onChange={(next) => updateValues(d.id, next)}
                />
                <div className="label">Vision</div>
                <textarea
                  className="vision"
                  rows={3}
                  value={d.vision}
                  onChange={(e) => updateVision(d.id, e.target.value)}
                />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** A textarea that grows to fit its content. Principle titles and details are
 *  free text of unpredictable length; a fixed-height field clipped them on
 *  narrow screens (a plain <input> can't wrap at all). */
function AutoTextarea({
  className,
  value,
  placeholder,
  onChange,
}: {
  className: string;
  value: string;
  placeholder: string;
  onChange: (v: string) => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);
  return (
    <textarea
      ref={ref}
      className={className}
      rows={1}
      value={value}
      placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

/* ---------------- Operating principles ----------------
 * Cross-domain, above the domains, and collapsible like a domain card so
 * Foundation reads as one stack. Values are the per-domain tags the alignment
 * engine scores goals against; principles are the tiebreakers you read when two
 * of them pull against each other — deliberately NOT scored, and deliberately
 * unordered (no ranking implied). */
function Principles({
  principles,
  setPrinciples,
  onDeleteFromDb,
}: {
  principles: Principle[];
  setPrinciples: (p: Principle[]) => void;
  onDeleteFromDb: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);

  // sortOrder just preserves the order rows were added in, so the list reads
  // back stably across devices. It is not a priority ranking.
  const commit = (next: Principle[]) =>
    setPrinciples(next.map((x, i) => ({ ...x, sortOrder: i })));

  const update = (id: string, patch: Partial<Principle>) =>
    commit(principles.map((x) => (x.id === id ? { ...x, ...patch } : x)));

  const remove = (id: string) => {
    commit(principles.filter((x) => x.id !== id));
    onDeleteFromDb(id); // upsert never removes rows
  };

  const add = () =>
    commit([
      ...principles,
      { id: uid('p'), title: '', detail: '', sortOrder: principles.length, createdAt: Date.now() },
    ]);

  return (
    <div className={`domain-card principles-card${open ? ' open' : ''}`}>
      <button className="domain-head" onClick={() => setOpen(!open)}>
        <span>
          <span className="domain-name">Operating Principles</span>
          <span className="domain-blurb">
            Frameworks I live by.
          </span>
        </span>
        <Chevron up={open} />
      </button>

      {open && (
        <div className="domain-body">
          {principles.length === 0 && (
            <div className="values-empty">No principles yet.</div>
          )}

          <ul className="principle-list">
            {principles.map((x) => (
              <li key={x.id} className="principle-row">
                <div className="principle-main">
                  <AutoTextarea
                    className="principle-title"
                    value={x.title}
                    placeholder="Name it — e.g. Family is priority"
                    onChange={(v) => update(x.id, { title: v })}
                  />
                  <AutoTextarea
                    className="principle-detail"
                    value={x.detail}
                    placeholder="The sentence that makes it usable at a decision point"
                    onChange={(v) => update(x.id, { detail: v })}
                  />
                </div>
                <button
                  className="principle-remove"
                  aria-label={`Remove ${x.title || 'principle'}`}
                  onClick={() => remove(x.id)}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>

          <button className="principle-add" onClick={add}>
            + Add principle
          </button>
        </div>
      )}
    </div>
  );
}

function EditableValues({
  values,
  onChange,
}: {
  values: string[];
  onChange: (next: string[]) => void;
}) {
  const [editingIdx, setEditingIdx] = useState<number | null>(null);

  const updateAt = (i: number, text: string) =>
    onChange(values.map((v, j) => (j === i ? text : v)));

  const removeAt = (i: number) => {
    onChange(values.filter((_, j) => j !== i));
    setEditingIdx(null);
  };

  const addNew = () => {
    onChange([...values, '']);
    setEditingIdx(values.length);
  };

  const commit = (i: number, text: string) => {
    const trimmed = text.trim();
    if (!trimmed) removeAt(i);
    else {
      updateAt(i, trimmed);
      setEditingIdx(null);
    }
  };

  return (
    <>
      {values.length === 0 && editingIdx === null && (
        <div className="values-empty">No values yet — add one</div>
      )}
      <div className="values">
        {values.map((v, i) =>
          editingIdx === i ? (
            <span key={i} className="value-chip edit">
              <input
                autoFocus
                defaultValue={v}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                  if (e.key === 'Escape') {
                    if (!v) removeAt(i);
                    else setEditingIdx(null);
                  }
                }}
                onBlur={(e) => commit(i, e.target.value)}
              />
              <button
                className="chip-x"
                title="Remove value"
                onMouseDown={(e) => {
                  e.preventDefault();
                  removeAt(i);
                }}
              >
                ×
              </button>
            </span>
          ) : (
            <button
              key={i}
              className="value-chip editable"
              onClick={() => setEditingIdx(i)}
            >
              {v}
            </button>
          ),
        )}
        {editingIdx === null && (
          <button className="value-chip add" onClick={addNew}>
            + Add value
          </button>
        )}
      </div>
    </>
  );
}

/* Context so GoalNode can render a grip handle that holds the drag listeners */
type DragListeners = Record<string, (...args: unknown[]) => unknown>;
const DragHandleCtx = React.createContext<DragListeners | null>(null);

/* Grip icon button — only renders when inside a SortableGoal */
function DragHandle() {
  const listeners = React.useContext(DragHandleCtx);
  if (!listeners) return null;
  return (
    <button
      className="node-drag"
      aria-label="Drag to reorder"
      title="Hold to drag"
      {...(listeners as React.HTMLAttributes<HTMLButtonElement>)}
      onClick={(e) => e.stopPropagation()}
    >
      <svg width="8" height="12" viewBox="0 0 8 12" fill="currentColor" aria-hidden="true">
        <circle cx="2" cy="1.5" r="1.5"/><circle cx="6" cy="1.5" r="1.5"/>
        <circle cx="2" cy="6" r="1.5"/><circle cx="6" cy="6" r="1.5"/>
        <circle cx="2" cy="10.5" r="1.5"/><circle cx="6" cy="10.5" r="1.5"/>
      </svg>
    </button>
  );
}

/* ---------------- SortableGoal (drag-to-reorder wrapper) ---------------- */
// Drop-zone id for the "Inactive" section: dragging a goal onto it pauses the
// goal; dragging one back up into the active list reactivates it.
const INACTIVE_ZONE_ID = 'inactive-zone';

/** The always-present drop target at the bottom of a domain — a labelled
 * section you drag goals into to set them inactive (empty until you do). */
function InactiveDropZone({ count, open, onToggle, children }: {
  /** Explicitly paused branch roots — top-level goals or sub-goals. Descendants
   *  made inactive only because an ancestor is paused are not separate cards. */
  count: number;
  open: boolean; onToggle: () => void; children: React.ReactNode;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: INACTIVE_ZONE_ID });
  return (
    <div ref={setNodeRef} className={`inactive-section${isOver ? ' drop-over' : ''}`}>
      <button
        className="inactive-toggle"
        onClick={onToggle}
        title="Paused goals and sub-goals — excluded from health, the dashboard, and Today."
      >
        <PauseLinesIcon />
        <span>Inactive{count > 0 ? ` (${count})` : ''}</span>
        {count > 0 && <span className="inactive-caret">{open ? '▾' : '▸'}</span>}
      </button>
      {count === 0
        ? <div className="inactive-hint">Pause a goal or sub-goal to set it aside</div>
        : open && <div className="inactive-list">{children}</div>}
    </div>
  );
}

function SortableGoal({ id, children }: { id: string; children: React.ReactNode }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
  return (
    <DragHandleCtx.Provider value={(listeners ?? null) as DragListeners | null}>
      <div
        ref={setNodeRef}
        style={{
          // While dragging, the floating DragOverlay follows the pointer — the
          // original stays put as a dimmed placeholder (a gap where it was), so
          // there's only one moving card. Non-dragged siblings still animate to
          // make room.
          transform: isDragging ? undefined : CSS.Transform.toString(transform),
          transition,
          opacity: isDragging ? 0.35 : 1,
        }}
        {...attributes}
      >
        {children}
      </div>
    </DragHandleCtx.Provider>
  );
}

/* ---------------- Align ---------------- */
function Align({
  domains,
  goals,
  setGoals,
  habits,
  setHabits,
  flash,
  onDeleteGoalFromDb,
  onDeleteHabitFromDb,
}: {
  domains: Domain[];
  goals: Goal[];
  setGoals: React.Dispatch<React.SetStateAction<Goal[]>>;
  habits: Habit[];
  setHabits: React.Dispatch<React.SetStateAction<Habit[]>>;
  flash: Flash;
  onDeleteGoalFromDb: (ids: string[]) => void;
  onDeleteHabitFromDb: (id: string) => void;
}) {
  const [domainId, setDomainId] = useState<DomainId>('career');
  const [addingFor, setAddingFor] = useState<string | null>(null);
  const [addingForKind, setAddingForKind] = useState<'short' | 'action' | null>(null);
  const [editValuesFor, setEditValuesFor] = useState<string | null>(null);
  // Goal pending a delete-confirmation (null = no dialog open).
  const [pendingDeleteGoalId, setPendingDeleteGoalId] = useState<string | null>(null);
  const [hideCompleted, setHideCompleted] = useState<boolean>(() => {
    // Default to hiding completed items. Key bumped to v2 so returning users who
    // had the old default (show) persisted also pick up the new hidden default.
    try { return JSON.parse(localStorage.getItem('align-hide-completed-v2') ?? 'true'); } catch { return true; }
  });
  // Open the Align tab fully collapsed — every goal AND sub-goal starts closed,
  // a clean overview you expand into rather than a fully unrolled tree.
  const [collapsedGoals, setCollapsedGoals] = useState<Set<string>>(
    () => new Set(goals.map((g) => g.id)),
  );
  // Backstop: if goals hadn't loaded when this mounted (empty initial set),
  // collapse everything the first time they arrive — otherwise the tree would
  // open fully expanded.
  const collapseInit = useRef(false);
  useEffect(() => {
    if (!collapseInit.current && goals.length) {
      collapseInit.current = true;
      setCollapsedGoals(new Set(goals.map((g) => g.id)));
    }
  }, [goals]);
  const [editingHabitId, setEditingHabitId] = useState<string | null>(null);
  const [inactiveOpen, setInactiveOpen] = useState(false);
  // Id of the goal currently being dragged — drives the floating DragOverlay.
  const [activeDragId, setActiveDragId] = useState<string | null>(null);

  const toggleCollapse = (id: string) =>
    setCollapsedGoals(prev => { const s = new Set(prev); s.has(id) ? s.delete(id) : s.add(id); return s; });

  const sensors = useSensors(
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 8 } }),
    useSensor(MouseSensor, { activationConstraint: { distance: 3 } }),
    useSensor(KeyboardSensor),
  );

  const handleDragStart = ({ active }: DragStartEvent) => setActiveDragId(String(active.id));

  const handleDragEnd = ({ active, over }: DragEndEvent) => {
    setActiveDragId(null);
    if (!over) return;
    const dragged = goals.find((g) => g.id === active.id);
    if (!dragged) return;

    // Which section did it land in? The inactive drop-zone, an archived goal,
    // or an active goal — that decides whether it becomes inactive or active.
    const overGoal = goals.find((g) => g.id === over.id);
    const targetArchived = over.id === INACTIVE_ZONE_ID
      ? true
      : overGoal ? !!overGoal.archivedAt : !!dragged.archivedAt;
    const wasArchived = !!dragged.archivedAt;

    // Crossed the active/inactive boundary: pause it or reactivate it.
    if (targetArchived !== wasArchived) {
      setGoals((prev) => setGoalInactive(prev, String(active.id), targetArchived));
      if (targetArchived) setInactiveOpen(true);
      return;
    }

    // Same section: reorder by priority. Renumber so the order persists to the
    // DB via the normal sync upsert (first per domain = focus).
    if (active.id === over.id) return;
    setGoals((prev) => {
      const oi = prev.findIndex((g) => g.id === active.id);
      const ni = prev.findIndex((g) => g.id === over.id);
      if (oi < 0 || ni < 0) return prev;
      return arrayMove(prev, oi, ni).map((g, i) => ({ ...g, sortOrder: i }));
    });
  };

  useEffect(() => {
    localStorage.setItem('align-hide-completed-v2', JSON.stringify(hideCompleted));
  }, [hideCompleted]);

  const domain = domains.find((d) => d.id === domainId)!;
  const domainGoals = goals.filter((g) => g.domainId === domainId);
  const parkedGoalIds = archivedGoalIdSet(domainGoals);
  const topGoals = domainGoals.filter((g) => !g.parentGoalId);
  // Inactive (paused) goals drop out of the active spine into their own
  // collapsed section at the bottom; the rest render as normal.
  const activeTopGoals   = topGoals.filter((g) => !g.archivedAt);
  const inactiveRoots = inactiveGoalRoots(domainGoals);

  // The goal under the pointer during a drag, plus its thread colour, so the
  // floating DragOverlay clone matches the card it lifted from.
  const activeDragGoal = activeDragId ? goals.find((g) => g.id === activeDragId) ?? null : null;
  const activeDragColor = (() => {
    if (!activeDragGoal) return THREAD_PALETTE[0];
    const idx = activeTopGoals
      .filter((g) => !(hideCompleted && !!g.completedAt))
      .findIndex((g) => g.id === activeDragGoal.id);
    return idx >= 0 ? THREAD_PALETTE[idx % THREAD_PALETTE.length] : 'var(--line)';
  })();


  // Health badges — single shared calculation (computeGoalHealthMap) so the
  // badge, the dashboard, and the coach all report the same number. Live:
  // recomputes as habits/tasks/goals change.
  const goalHealthMap = useMemo(() => computeGoalHealthMap(goals, habits), [goals, habits]);

  const addGoal = (
    valueIndexes: number[],
    title: string,
    horizon: 'long' | 'short' | 'ongoing',
    timeframe: number,
    parentGoalId?: string,
  ) => {
    setGoals((prev) => [...prev, {
      id: uid('g'),
      domainId,
      valueIndexes,
      horizon,
      title,
      ...(parentGoalId ? { parentGoalId } : {}),
      createdAt: Date.now(),
      timeframe,
      sortOrder: prev.length, // new goals join at the bottom of the priority order
    }]);
    setAddingFor(null);
    setAddingForKind(null);
    flash('Goal added');
  };

  const addAction = (
    goalId: string,
    title: string,
    kind: ActionKind,
    input: ActionInput,
  ) => {
    setHabits((prev) => [...prev, {
      id: uid('h'),
      goalId,
      title,
      kind,
      doneToday: false,
      completions: [],
      createdAt: Date.now(),
      ...(kind === 'habit'
        ? {
            // Anchor every habit to a start date so missed-day detection knows
            // when it began (and brand-new habits don't show a spurious "missed
            // yesterday" chip). Honour an explicit start date when supplied.
            startDate: input.startDate || toDateStr(new Date()),
            recurrence: input.recurrence ?? 'daily',
            customInterval: input.customInterval ?? 1,
            customUnit: input.customUnit ?? 'weeks',
            specificDays: input.specificDays ?? undefined,
          }
        : {
            dueDate: input.dueDate || undefined,
            dueTime: input.dueTime || undefined,
            note: input.note || undefined,
          }),
    }]);
    setAddingFor(null);
    setAddingForKind(null);
    flash(kind === 'habit' ? 'Habit added' : 'Task added');
  };

  const updateGoalValues = (id: string, valueIndexes: number[]) =>
    setGoals((prev) => prev.map((g) => (g.id === id ? { ...g, valueIndexes } : g)));

  const updateGoalTitle = (id: string, title: string) =>
    setGoals((prev) => prev.map((g) => (g.id === id ? { ...g, title } : g)));

  const updateGoalTimeframe = (id: string, horizon: 'long' | 'short' | 'ongoing', timeframe: number) =>
    setGoals((prev) => prev.map((g) => (g.id === id ? { ...g, horizon, timeframe } : g)));

  const toggleGoalInactive = (id: string) => {
    const goingInactive = !goals.find((g) => g.id === id)?.archivedAt;
    if (goingInactive && addingFor && goalSubtreeIds(goals, id).has(addingFor)) {
      setAddingFor(null);
      setAddingForKind(null);
    }
    setGoals((prev) => setGoalInactive(prev, id, goingInactive));
    if (goingInactive) setInactiveOpen(true);
    flash(goingInactive ? 'Moved to Inactive' : 'Reactivated');
  };


  const updateHabit = (id: string, updates: Partial<Habit>) =>
    setHabits((prev) => prev.map((h) => (h.id === id ? { ...h, ...updates } : h)));

  const deleteGoal = (id: string) => {
    // Full subtree, not just direct children — a grandchild left behind would
    // keep a parentGoalId pointing at a goal that no longer exists, and an
    // orphan renders nowhere in Align (sub-goals only ever render nested under
    // their parent) while still counting toward health and Today.
    const remove = goalSubtreeIds(goals, id);
    if (addingFor && remove.has(addingFor)) setAddingFor(null);
    // Snapshot removed rows (goals with their original index, plus their
    // habits/tasks) so Undo can splice them back into place. Restoring to
    // state re-triggers the upsert sync, which re-creates the DB rows.
    const removedGoals = goals
      .map((g, i) => ({ g, i }))
      .filter(({ g }) => remove.has(g.id));
    const removedHabits = habits.filter((h) => remove.has(h.goalId));
    // A deleted branch's parent keeps the health its sub-goals had earned —
    // banked as a decaying credit so the delete itself never drops the score.
    const ref = deleteBatchRef();
    const nextGoals  = goals.filter((g) => !remove.has(g.id));
    const nextHabits = habits.filter((h) => !remove.has(h.goalId));
    setGoals(retainHealthOnDelete(goals, habits, nextGoals, nextHabits, ref));
    setHabits(nextHabits);
    onDeleteGoalFromDb([...remove]);
    flash('Deleted', false, {
      label: 'Undo',
      run: () => {
        setGoals((prev) => {
          const next = dropRetainedCredits(prev, ref);
          removedGoals.forEach(({ g, i }) => next.splice(Math.min(i, next.length), 0, g));
          return next;
        });
        setHabits((prev) => [...prev, ...removedHabits]);
      },
    });
  };

  const deleteHabit = (id: string) => {
    // Snapshot the removed row with its index so Undo can splice it back into
    // place. Restoring to state re-triggers the upsert sync, which re-creates
    // the DB row.
    const removed = habits
      .map((h, i) => ({ h, i }))
      .filter(({ h }) => h.id === id);
    // Bank the health this habit/task had earned, so deleting it isn't a demotion.
    const ref = deleteBatchRef();
    const nextHabits = habits.filter((h) => h.id !== id);
    setGoals((prev) => retainHealthOnDelete(prev, habits, prev, nextHabits, ref));
    setHabits(nextHabits);
    onDeleteHabitFromDb(id);
    flash('Deleted', false, {
      label: 'Undo',
      run: () => {
        setGoals((prev) => dropRetainedCredits(prev, ref));
        setHabits((prev) => {
          const next = [...prev];
          removed.forEach(({ h, i }) => next.splice(Math.min(i, next.length), 0, h));
          return next;
        });
      },
    });
  };

  // ☀ Flag / unflag a task as a priority for TODAY — surfaces it in the Today
  // tab's chosen-focus section. Day-scoped: focusDate holds the date it was
  // flagged for, so flags naturally lapse at midnight — except evening clicks
  // (5 PM+) stamp tomorrow, so the flag holds through the whole next day.
  const todayStr = toDateStr(new Date());
  const toggleTaskFocus = (id: string) =>
    setHabits((prev) => prev.map((h) =>
      h.id === id
        ? { ...h, focusDate: isFocusFlagActive(h.focusDate, todayStr) ? undefined : focusFlagDate() }
        : h
    ));

  const toggleGoalComplete = (id: string) =>
    setGoals((prev) => prev.map((g) =>
      g.id === id ? { ...g, completedAt: g.completedAt ? undefined : Date.now() } : g
    ));

  // Choose (or clear) THE single sprint focus. There's only ever one: setting a
  // goal as the focus stamps it now and clears sprintFocusAt on every other
  // goal; clicking the already-focused goal clears it. Enforced here (not the
  // DB) so the upsert sync carries the whole cleared set back to Supabase.
  const setSprintFocus = (id: string) =>
    setGoals((prev) => applySprintFocus(prev, id));

  const toggleHabit = (id: string) =>
    setHabits((prev) => prev.map((h) => {
      if (h.id !== id) return h;
      if (h.kind === 'task') {
        const turningOn = !h.completed;
        return { ...h, completed: turningOn, completedAt: turningOn ? Date.now() : undefined };
      }
      return toggleHabitCompletion(h);
    }));

  /**
   * Render a goal's sub-goals, recursively, to ANY depth.
   *
   * This tab used to render exactly two levels — a top-level goal and its
   * direct sub-goals — because ShortWithActions draws a goal node plus its
   * habits and then stops; it never recursed into its own children. Every
   * other surface (the Goals dashboard, Today, the health map, the delete
   * cascade) walks the tree with no depth limit, so a sub-sub-goal was live
   * everywhere in the app while being visible nowhere in the tab that is
   * supposed to be the source of truth for it — it read as a goal that had
   * been deleted but kept haunting the dashboard.
   *
   * Rendered as a flat depth-ordered sequence rather than nested markup,
   * because ShortWithActions returns a fragment (node + habit rows) into the
   * goal-thread's own flow; `depth` carries the indent.
   */
  const renderSubTree = (parentId: string, depth: number): React.ReactNode[] =>
    domainGoals
      .filter((s) => s.parentGoalId === parentId && !parkedGoalIds.has(s.id))
      .flatMap((sg) => {
        // Hidden by the "Hide completed" toggle — but keep walking, so an
        // ACTIVE child never vanishes just because its parent is done. It
        // takes the hidden parent's slot rather than indenting under nothing.
        if (hideCompleted && sg.completedAt) return renderSubTree(sg.id, depth);
        const hasHabits   = habits.some((h) => h.goalId === sg.id);
        const hasSubGoals = domainGoals.some((s) => s.parentGoalId === sg.id && !parkedGoalIds.has(s.id));
        const collapsed   = collapsedGoals.has(sg.id);
        return [
          <ShortWithActions
            key={sg.id}
            goal={sg}
            depth={depth}
            displayValues={[]}
            habits={habits}
            health={goalHealthMap[sg.id]}
            addingFor={addingFor}
            setAddingFor={setAddingFor}
            onAddAction={addAction}
            onDeleteGoal={setPendingDeleteGoalId}
            onRenameGoal={updateGoalTitle}
            onChangeGoalTimeframe={updateGoalTimeframe}
            onDeleteHabit={deleteHabit}
            onEditHabit={updateHabit}
            onToggleGoalComplete={toggleGoalComplete}
            onToggleHabit={toggleHabit}
            onToggleTaskFocus={toggleTaskFocus}
            isSprintFocus={!!sg.sprintFocusAt}
            onToggleSprintFocus={() => setSprintFocus(sg.id)}
            onToggleInactive={() => toggleGoalInactive(sg.id)}
            todayStr={todayStr}
            hideCompleted={hideCompleted}
            domainValues={domain.values}
            domainVision={domain.vision}
            isCollapsed={collapsed}
            // Collapsible if it has anything to hide — sub-goals now count,
            // not just habits, or a goal whose only children are sub-goals
            // could never be folded away.
            onToggleCollapse={hasHabits || hasSubGoals ? () => toggleCollapse(sg.id) : undefined}
          />,
          ...(collapsed ? [] : renderSubTree(sg.id, depth + 1)),
        ];
      });

  return (
    <div className="screen">
      {pendingDeleteGoalId && (() => {
        const warn = goalDeleteWarning(pendingDeleteGoalId, goals, habits);
        return (
          <ConfirmDialog
            title={warn.title}
            body={warn.body}
            confirmLabel="Delete"
            onConfirm={() => { deleteGoal(pendingDeleteGoalId); setPendingDeleteGoalId(null); }}
            onCancel={() => setPendingDeleteGoalId(null)}
          />
        );
      })()}
      <div className="eyebrow">Align</div>
      <h1>The thread</h1>
      <p className="lede">
        Goals, sub-goals, and the habits and tasks that serve them.
      </p>

      <div className="pills">
        {domains.map((d) => (
          <button
            key={d.id}
            className={`pill${d.id === domainId ? ' active' : ''}`}
            onClick={() => {
              setDomainId(d.id);
              setAddingFor(null);
              setAddingForKind(null);
              setEditValuesFor(null);
            }}
          >
            {d.name}
          </button>
        ))}
      </div>

      <div className="thread-vision">{domain.vision}</div>

      {domain.values.length > 0 && (
        <div className="value-row">
          {domain.values.map((v) => (
            <span key={v} className="value-chip">
              {v}
            </span>
          ))}
        </div>
      )}

      <button
        className={`hide-tasks-toggle${hideCompleted ? ' on' : ''}`}
        onClick={() => setHideCompleted((v) => !v)}
        title={hideCompleted ? 'Show completed' : 'Hide completed'}
      >
        {hideCompleted ? 'Show completed' : 'Hide completed'}
      </button>

      <div className="spine">
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
          onDragCancel={() => setActiveDragId(null)}
        >
        <SortableContext items={activeTopGoals.filter(g => !(hideCompleted && !!g.completedAt)).map(g => g.id)} strategy={verticalListSortingStrategy}>
        {activeTopGoals
          .filter((g) => !(hideCompleted && !!g.completedAt))
          .map((goal, goalIdx) => {
          const goalValues = goal.valueIndexes.map((i) => domain.values[i]).filter(Boolean);
          const hasChildren = habits.some((h) => h.goalId === goal.id) || domainGoals.some((s) => s.parentGoalId === goal.id);
          // Priority order is now meaningful and persists (drag-to-reorder),
          // so the "in focus" highlight tapers by position instead of being
          // an all-or-nothing badge on the top card alone: #1 strongest,
          // fading out by the 3rd/4th position rather than vanishing after #1.
          const focusStrength = Math.max(0, 1 - goalIdx * 0.4);
          return (
          <SortableGoal key={goal.id} id={goal.id}>
          <div className="goal-thread" style={{ '--thread-color': THREAD_PALETTE[goalIdx % THREAD_PALETTE.length] } as React.CSSProperties}>
            <GoalNode
              goal={goal}
              values={goalValues}
              domainValues={domain.values}
              valueIndexes={goal.valueIndexes}
              editValuesActive={editValuesFor === goal.id}
              onEditValues={() => setEditValuesFor(editValuesFor === goal.id ? null : goal.id)}
              onChangeValues={(idxs) => updateGoalValues(goal.id, idxs)}
              canAddChild
              addActive={addingFor === goal.id}
              onAddChild={() => {
                if (addingFor === goal.id) { setAddingFor(null); setAddingForKind(null); }
                else { setAddingFor(goal.id); setAddingForKind(null); }
              }}
              onDelete={() => setPendingDeleteGoalId(goal.id)}
              onRename={(title) => updateGoalTitle(goal.id, title)}
              onChangeTimeframe={(horizon, t) => updateGoalTimeframe(goal.id, horizon, t)}
              isComplete={!!goal.completedAt}
              onToggleComplete={() => toggleGoalComplete(goal.id)}
              isCollapsed={collapsedGoals.has(goal.id)}
              onToggleCollapse={hasChildren ? () => toggleCollapse(goal.id) : undefined}
              focusStrength={focusStrength}
              isSprintFocus={!!goal.sprintFocusAt}
              onToggleSprintFocus={() => setSprintFocus(goal.id)}
              onToggleInactive={() => toggleGoalInactive(goal.id)}
              showDragHandle
              health={goalHealthMap[goal.id]}
            />
            {/* Add form always renders — even while the goal is collapsed —
                otherwise tapping + on a collapsed goal appears to do nothing. */}
            {addingFor === goal.id && (
              addingForKind === null ? (
                <div className="inline-add short add-form">
                  <div className="seg">
                    <button type="button" onClick={() => setAddingForKind('short')}>Sub-goal</button>
                    <button type="button" onClick={() => setAddingForKind('action')}>Habit / Task</button>
                  </div>
                  <button className="mini-ghost" onClick={() => { setAddingFor(null); setAddingForKind(null); }}>Cancel</button>
                </div>
              ) : addingForKind === 'short' ? (
                <AddGoalForm
                  domainValues={domain.values}
                  forceOpen
                  onClose={() => { setAddingFor(null); setAddingForKind(null); }}
                  indent="short"
                  onAdd={(idxs, title, horizon, timeframe) => addGoal(idxs, title, horizon, timeframe, goal.id)}
                />
              ) : (
                <AddActionForm
                  goalId={goal.id}
                  onAdd={addAction}
                  onClose={() => { setAddingFor(null); setAddingForKind(null); }}
                />
              )
            )}
            {!collapsedGoals.has(goal.id) && habits
              .filter((h) => {
                if (h.goalId !== goal.id) return false;
                if (!hideCompleted) return true;
                if (h.kind === 'task') return !h.completed;
                return !isHabitDoneThisPeriod(h);
              })
              .map((h) => {
                const done = h.kind === 'task' ? !!h.completed : isHabitDoneThisPeriod(h);
                return (
                  <React.Fragment key={h.id}>
                  <div
                    className={`node short action-row${done ? ' completed' : ''}`}
                  >
                    <button
                      className={`node-check${done ? ' on' : ''}`}
                      title={done ? 'Mark incomplete' : 'Mark complete'}
                      onClick={(e) => { e.stopPropagation(); toggleHabit(h.id); }}
                    />
                    <div className="node-main">
                      <div className="action-title-row">
                        <span className="node-tag">{h.kind === 'task' ? 'Task' : 'Habit'}</span>
                        <span
                          className="node-title"
                          onClick={(e) => { e.stopPropagation(); setEditingHabitId(editingHabitId === h.id ? null : h.id); }}
                          title="Click to edit"
                          style={{ cursor: 'text' }}
                        >{h.title}</span>
                      </div>
                      <TaskNotes note={h.note} />
                      <div className="node-foot">
                        <span className="goal-date">
                          {h.kind === 'task' ? getTaskCountdown(h) : getRecurrenceString(h)}
                        </span>
                        {(() => {
                          const graceDays = !done ? getGraceDays(h) : [];
                          const frozenDate = graceDays[0] ?? null;
                          if (!frozenDate) return null;
                          const fd = new Date(frozenDate + 'T12:00');
                          const DAY = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
                          const MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
                          const graceLabel = `${DAY[fd.getDay()]}, ${MON[fd.getMonth()]} ${fd.getDate()}`;
                          return (
                            <button
                              className="streak-frozen streak-frozen-reset"
                              title="Skip this day — clears it without marking complete"
                              onClick={(e) => {
                                e.stopPropagation();
                                setHabits((prev) => prev.map((x) =>
                                  x.id !== h.id ? x : { ...x, ...skipDayPatch(x, frozenDate) }
                                ));
                              }}
                            >
                              <CalIcon /> {graceLabel} ↺
                            </button>
                          );
                        })()}
                      </div>
                    </div>
                    <div className="node-ctrls">
                      {h.kind === 'task' && !h.completed && (
                        <button
                          className={`node-sun${isFocusFlagActive(h.focusDate, todayStr) ? ' on' : ''}`}
                          title={isFocusFlagActive(h.focusDate, todayStr) ? "Remove from today's focus" : "Focus on this today"}
                          onClick={(e) => { e.stopPropagation(); toggleTaskFocus(h.id); }}
                        ><SunIcon /></button>
                      )}
                      <button className="node-del" title="Delete"
                        onClick={(e) => { e.stopPropagation(); deleteHabit(h.id); }}
                      ><TrashIcon /></button>
                    </div>
                  </div>
                  {editingHabitId === h.id && (
                    <AddActionForm
                      goalId={h.goalId}
                      initial={h}
                      onSave={(updates) => { updateHabit(h.id, updates); setEditingHabitId(null); }}
                      onClose={() => setEditingHabitId(null)}
                    />
                  )}
                  </React.Fragment>
                );
              })}
            {!collapsedGoals.has(goal.id) && renderSubTree(goal.id, 0)}

          </div>
          </SortableGoal>
          );
        })}
        </SortableContext>

        <AddGoalForm
          domainValues={domain.values}
          onAdd={(idxs, title, horizon, timeframe) => addGoal(idxs, title, horizon, timeframe)}
        />

        {/* Drag a goal past the new-goal form into here to pause it; drag one
            back up into the list above to reactivate it. */}
        <InactiveDropZone
          count={inactiveRoots.length}
          open={inactiveOpen}
          onToggle={() => setInactiveOpen((o) => !o)}
        >
          <SortableContext items={inactiveRoots.map((g) => g.id)} strategy={verticalListSortingStrategy}>
            {/* One card per explicitly paused branch root. A sub-goal paused on
                its own is shown here; descendants inherited from a paused
                ancestor remain represented by that ancestor's card. */}
            {inactiveRoots.map((goal) => (
              <SortableGoal key={goal.id} id={goal.id}>
                <div className="inactive-node">
                  {goal.parentGoalId && (
                    <div className="inactive-parent">
                      ↳ {domainGoals.find((g) => g.id === goal.parentGoalId)?.title ?? 'Parent goal'}
                    </div>
                  )}
                  <GoalNode
                    goal={goal}
                    values={goal.valueIndexes.map((i) => domain.values[i]).filter(Boolean)}
                    onDelete={() => setPendingDeleteGoalId(goal.id)}
                    isInactive
                    onToggleInactive={() => toggleGoalInactive(goal.id)}
                    showDragHandle
                  />
                </div>
              </SortableGoal>
            ))}
          </SortableContext>
        </InactiveDropZone>

        {/* Floating clone that follows the pointer during a drag and animates
            into place on drop — the "lift" motion for both pausing and
            reactivating a goal. */}
        <DragOverlay dropAnimation={{ duration: 220, easing: 'cubic-bezier(0.2, 0, 0, 1)' }}>
          {activeDragGoal ? (
            <div className="goal-thread drag-overlay-card" style={{ '--thread-color': activeDragColor } as React.CSSProperties}>
              <GoalNode
                goal={activeDragGoal}
                values={activeDragGoal.valueIndexes.map((i) => domain.values[i]).filter(Boolean)}
                health={goalHealthMap[activeDragGoal.id]}
                isComplete={!!activeDragGoal.completedAt}
              />
            </div>
          ) : null}
        </DragOverlay>
        </DndContext>
      </div>
    </div>
  );
}

function ShortWithActions({
  goal,
  displayValues,
  habits,
  health,
  addingFor,
  setAddingFor,
  onAddAction,
  onDeleteGoal,
  onRenameGoal,
  onChangeGoalTimeframe,
  onDeleteHabit,
  onEditHabit,
  onToggleGoalComplete,
  onToggleHabit,
  onToggleTaskFocus,
  todayStr,
  hideCompleted,
  depth = 0,
  editValuesActive,
  onEditValues,
  onChangeValues,
  valueIndexes,
  domainValues,
  isCollapsed,
  onToggleCollapse,
  focusStrength,
  isSprintFocus,
  onToggleSprintFocus,
  onToggleInactive,
  showDragHandle,
  domainVision: _domainVision,
}: {
  goal: Goal;
  displayValues: string[];
  habits: Habit[];
  health?: GoalHealthInfo;
  domainValues?: string[];
  domainVision?: string;
  addingFor: string | null;
  setAddingFor: (s: string | null) => void;
  onAddAction: (
    goalId: string,
    title: string,
    kind: ActionKind,
    input: ActionInput,
  ) => void;
  onDeleteGoal: (id: string) => void;
  onRenameGoal: (id: string, title: string) => void;
  onChangeGoalTimeframe: (id: string, horizon: 'long' | 'short' | 'ongoing', t: number) => void;
  onDeleteHabit: (id: string) => void;
  onEditHabit: (id: string, updates: Partial<Habit>) => void;
  onToggleGoalComplete: (id: string) => void;
  onToggleHabit: (id: string) => void;
  onToggleTaskFocus: (id: string) => void;
  todayStr: string;
  hideCompleted: boolean;
  /** Nesting level below the top-level goal; 0 = a direct sub-goal. */
  depth?: number;
  editValuesActive?: boolean;
  onEditValues?: () => void;
  onChangeValues?: (idxs: number[]) => void;
  valueIndexes?: number[];
  isCollapsed?: boolean;
  onToggleCollapse?: () => void;
  focusStrength?: number;
  isSprintFocus?: boolean;
  onToggleSprintFocus?: () => void;
  onToggleInactive?: () => void;
  showDragHandle?: boolean;
}) {
  const [editingHabitId, setEditingHabitId] = useState<string | null>(null);
  if (hideCompleted && !!goal.completedAt) return null;

  // Nesting level below the top-level goal (0 = a direct sub-goal). Capped in
  // CSS so a deep chain can't indent itself off a phone screen.
  const depthClass = depth > 0 ? ` sub-depth-${Math.min(depth, 3)}` : '';

  return (
    <>
      <GoalNode
        goal={goal}
        values={displayValues}
        short
        className={`node${depthClass}`}
        canAddChild
        addActive={addingFor === goal.id}
        onAddChild={() =>
          setAddingFor(addingFor === goal.id ? null : goal.id)
        }
        onDelete={() => onDeleteGoal(goal.id)}
        onRename={(title) => onRenameGoal(goal.id, title)}
        onChangeTimeframe={(horizon, t) => onChangeGoalTimeframe(goal.id, horizon, t)}
        isComplete={!!goal.completedAt}
        onToggleComplete={() => onToggleGoalComplete(goal.id)}
        editValuesActive={editValuesActive}
        onEditValues={onEditValues}
        onChangeValues={onChangeValues}
        valueIndexes={valueIndexes}
        domainValues={domainValues}
        isCollapsed={isCollapsed}
        onToggleCollapse={onToggleCollapse}
        focusStrength={focusStrength}
        isSprintFocus={isSprintFocus}
        onToggleSprintFocus={onToggleSprintFocus}
        onToggleInactive={onToggleInactive}
        showDragHandle={showDragHandle}
        health={health}
      />
      {!isCollapsed && habits
        .filter((h) => {
          if (h.goalId !== goal.id) return false;
          if (!hideCompleted) return true;
          if (h.kind === 'task') return !h.completed;
          return !isHabitDoneThisPeriod(h); // hide habits done this period
        })
        .map((h) => {
          const done = h.kind === 'task' ? !!h.completed : isHabitDoneThisPeriod(h);
          return (
          <React.Fragment key={h.id}>
          <div
            className={`node habit action-row${done ? ' completed' : ''}`}
          >
            <button
              className={`node-check${done ? ' on' : ''}`}
              title={done ? 'Mark incomplete' : 'Mark complete'}
              onClick={(e) => { e.stopPropagation(); onToggleHabit(h.id); }}
            />
            <div className="node-main">
              <div className="action-title-row">
                <span className="node-tag">{h.kind === 'task' ? 'Task' : 'Habit'}</span>
                <span
                  className="node-title"
                  onClick={(e) => { e.stopPropagation(); setEditingHabitId(editingHabitId === h.id ? null : h.id); }}
                  title="Click to edit"
                  style={{ cursor: 'text' }}
                >
                  {h.title}
                </span>
              </div>
              <TaskNotes note={h.note} />
              <div className="node-foot">
                <span className="goal-date">
                  {h.kind === 'task'
                    ? getTaskCountdown(h)
                    : getRecurrenceString(h)}
                </span>
                {(() => {
                  const graceDays = !done ? getGraceDays(h) : [];
                  const frozenDate = graceDays[0] ?? null;
                  if (!frozenDate) return null;
                  const fd = new Date(frozenDate + 'T12:00');
                  const DAY = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
                  const MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
                  const graceLabel = `${DAY[fd.getDay()]}, ${MON[fd.getMonth()]} ${fd.getDate()}`;
                  return (
                    <button
                      className="streak-frozen streak-frozen-reset"
                      title="Skip this day — clears it without marking complete"
                      onClick={(e) => {
                        e.stopPropagation();
                        onEditHabit(h.id, skipDayPatch(h, frozenDate));
                      }}
                    >
                      <CalIcon /> {graceLabel} ↺
                    </button>
                  );
                })()}
              </div>
            </div>
            <div className="node-ctrls">
              {h.kind === 'task' && !h.completed && (
                <button
                  className={`node-sun${isFocusFlagActive(h.focusDate, todayStr) ? ' on' : ''}`}
                  title={isFocusFlagActive(h.focusDate, todayStr) ? "Remove from today's focus" : "Focus on this today"}
                  onClick={(e) => { e.stopPropagation(); onToggleTaskFocus(h.id); }}
                >
                  <SunIcon />
                </button>
              )}
              <button
                className="node-del"
                title="Delete"
                onClick={(e) => {
                  e.stopPropagation();
                  onDeleteHabit(h.id);
                }}
              >
                <TrashIcon />
              </button>
            </div>
          </div>
          {editingHabitId === h.id && (
            <AddActionForm
              goalId={h.goalId}
              initial={h}
              onSave={(updates) => { onEditHabit(h.id, updates); setEditingHabitId(null); }}
              onClose={() => setEditingHabitId(null)}
            />
          )}
          </React.Fragment>
          );
        })}
      {/* Always render the add form — a collapsed (or chevron-less) sub-goal
          must still show it when + is tapped. */}
      {addingFor === goal.id && (
        <AddActionForm
          goalId={goal.id}
          onAdd={onAddAction}
          onClose={() => setAddingFor(null)}
        />
      )}
    </>
  );
}

function TaskNotes({ note }: { note?: string }) {
  if (!note) return null;
  return <details className="task-notes" onClick={e => e.stopPropagation()}>
    <summary>Notes</summary>
    <div className="task-notes-content">{note.split(/(https?:\/\/[^\s<>]+)/g).map((part, i) =>
      /^https?:\/\//.test(part) ? <a key={i} href={part} target="_blank" rel="noopener noreferrer">{part}</a> : <React.Fragment key={i}>{part}</React.Fragment>
    )}</div>
  </details>;
}

function AddActionForm({
  goalId,
  onAdd,
  onSave,
  onClose,
  initial,
  defaultKind,
}: {
  goalId: string;
  onAdd?: (goalId: string, title: string, kind: ActionKind, input: ActionInput) => void;
  onSave?: (updates: Partial<Habit>) => void;
  onClose: () => void;
  initial?: Habit;
  defaultKind?: ActionKind;
}) {
  const [kind, setKind] = useState<ActionKind>(initial?.kind ?? defaultKind ?? 'task');
  const [title, setTitle] = useState(initial?.title ?? '');
  const [recurrence, setRecurrence] = useState<Recurrence>(initial?.recurrence ?? 'daily');
  const [customInterval, setCustomInterval] = useState(String(initial?.customInterval ?? 1));
  const [customUnit, setCustomUnit] = useState<CustomUnit>(initial?.customUnit ?? 'weeks');
  const [specificDays, setSpecificDays] = useState<number[]>(initial?.specificDays ?? []);
  const [startDate, setStartDate] = useState(initial?.startDate ?? '');
  const [dueDate, setDueDate] = useState(initial?.dueDate ?? '');
  const [dueTime, setDueTime] = useState(initial?.dueTime ?? '');
  const [note, setNote] = useState(initial?.note ?? '');
  // Weekly habits are keyed to a day of the week, not an arbitrary calendar
  // date — seed it from an existing weekly habit's start date, else today.
  const [weekday, setWeekday] = useState<number>(
    initial?.recurrence === 'weekly' && initial?.startDate
      ? new Date(initial.startDate + 'T12:00').getDay()
      : new Date().getDay(),
  );

  // Daily / every-weekday repeat regardless of a start day, and weekly picks a
  // weekday below — so the free-form start-date field is only for the cadences
  // whose DAY it decides that way (monthly → which date, yearly → which day).
  const showStartDate = recurrence !== 'daily' && recurrence !== 'weekdays' && recurrence !== 'weekly';

  // The next occurrence of the chosen weekday (today if it matches), as the
  // start date that anchors a weekly habit to its day.
  const weekdayStartDate = () => {
    const d = new Date();
    d.setHours(12, 0, 0, 0);
    d.setDate(d.getDate() + ((weekday - d.getDay() + 7) % 7));
    return toDateStr(d);
  };

  const toggleDay = (d: number) =>
    setSpecificDays((prev) => prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d].sort((a, b) => a - b));

  const submit = () => {
    if (!title.trim()) return;
    // Weekly is anchored to its chosen weekday; other cadences use the picked
    // start date (or none).
    const resolvedStartDate = recurrence === 'weekly' ? weekdayStartDate() : (startDate || undefined);
    if (onSave) {
      if (kind === 'habit') {
        onSave({ title: title.trim(), kind, recurrence,
          customInterval: Number(customInterval) || 1, customUnit,
          specificDays: recurrence === 'specific-days' ? specificDays : undefined,
          dueDate: undefined, dueTime: undefined, startDate: resolvedStartDate });
      } else {
        onSave({ title: title.trim(), kind, dueDate: dueDate || undefined,
          dueTime: dueTime || undefined, note: note.trim() || undefined, recurrence: undefined, startDate: undefined });
      }
    } else if (onAdd) {
      if (kind === 'habit') {
        onAdd(goalId, title, 'habit', { recurrence,
          customInterval: Number(customInterval) || 1, customUnit,
          specificDays: recurrence === 'specific-days' ? specificDays : undefined,
          startDate: resolvedStartDate });
      } else {
        onAdd(goalId, title, 'task', { dueDate, dueTime, note: note.trim() || undefined });
      }
    }
  };

  return (
    <div className="inline-add habit add-form">
      <div className="seg">
        <button type="button" className={kind === 'habit' ? 'on' : ''} onClick={() => setKind('habit')}>
          Habit
        </button>
        <button type="button" className={kind === 'task' ? 'on' : ''} onClick={() => setKind('task')}>
          Task
        </button>
      </div>

      <div className="ai-field">
        <input
          autoFocus
          placeholder={kind === 'habit' ? 'e.g. Run' : 'e.g. Write the launch post'}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && submit()}
        />

      </div>

      {kind === 'habit' ? (
        <>
          <div className="field-row">
            <select
              value={recurrence === 'specific-days' ? 'custom' : recurrence}
              onChange={(e) => {
                const v = e.target.value as Recurrence;
                setRecurrence(v);
              }}
            >
              <option value="daily">Daily</option>
              <option value="weekdays">Every weekday</option>
              <option value="weekly">Weekly</option>
              <option value="monthly">Monthly</option>
              <option value="yearly">Yearly</option>
              <option value="custom">Custom…</option>
            </select>
          </div>
          {(recurrence === 'custom' || recurrence === 'specific-days') && (
            <>
              <div className="seg">
                <button
                  type="button"
                  className={recurrence === 'custom' ? 'on' : ''}
                  onClick={() => setRecurrence('custom')}
                >
                  Interval
                </button>
                <button
                  type="button"
                  className={recurrence === 'specific-days' ? 'on' : ''}
                  onClick={() => setRecurrence('specific-days')}
                >
                  Specific days
                </button>
              </div>
              {recurrence === 'custom' ? (
                <div className="field-row">
                  <span className="field-label">Every</span>
                  <input type="number" min="1" max="99" value={customInterval}
                    onChange={(e) => setCustomInterval(e.target.value)} style={{ width: '64px' }} />
                  <select value={customUnit} onChange={(e) => setCustomUnit(e.target.value as CustomUnit)}>
                    <option value="days">days</option>
                    <option value="weeks">weeks</option>
                    <option value="months">months</option>
                    <option value="years">years</option>
                  </select>
                </div>
              ) : (
                <div className="day-picker">
                  {['Su','Mo','Tu','We','Th','Fr','Sa'].map((label, i) => (
                    <button
                      key={i}
                      type="button"
                      className={`day-btn${specificDays.includes(i) ? ' on' : ''}`}
                      onClick={() => toggleDay(i)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
          {recurrence === 'weekly' && (
            <div className="field-row">
              <span className="field-label">On</span>
              <select value={weekday} onChange={(e) => setWeekday(Number(e.target.value))}>
                {['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((d, i) => (
                  <option key={i} value={i}>{d}</option>
                ))}
              </select>
            </div>
          )}
          {showStartDate && (
            <div className="field-row">
              <DateBtn value={startDate} onChange={setStartDate} placeholder="Start date" />
            </div>
          )}
        </>
      ) : (
        <div className="field-row">
          <DateBtn value={dueDate} onChange={setDueDate} placeholder="Due date" clearable />
          <TimeBtn value={dueTime} onChange={setDueTime} placeholder="Due time" clearable />
        </div>
      )}

      {kind === 'task' && <label className="task-note-field">
        Notes
        <textarea rows={note ? 6 : 3} value={note} onChange={e => setNote(e.target.value)} placeholder="Context, links, or application requirements (optional)" />
      </label>}
      <div className="add-actions">
        <button className="mini-primary" onClick={submit}>
          {onSave ? 'Save' : 'Add'}
        </button>
        <button className="mini-ghost" onClick={onClose}>
          Cancel
        </button>
      </div>
      {onSave && initial?.kind === 'habit' && (initial.streak ?? 0) > 0 && (
        <div className="streak-reset-row">
          <button
            className="streak-reset-btn"
            onClick={() => { onSave({ streak: 0, completions: [] }); onClose(); }}
          >
            Reset streak ({initial.streak})
          </button>
        </div>
      )}
    </div>
  );
}

function AddGoalForm({
  domainValues,
  onAdd,
  forceOpen,
  onClose,
  indent,
}: {
  domainValues: string[];
  onAdd: (valueIndexes: number[], title: string, horizon: 'long' | 'short' | 'ongoing', timeframe: number) => void;
  forceOpen?: boolean;
  onClose?: () => void;
  indent?: string;
}) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [picked, setPicked] = useState<number[]>([]);
  const [timeKey, setTimeKey] = useState('short:1');

  const isOpen = forceOpen || open;
  const cls = `inline-add${indent ? ` ${indent}` : ''}`;

  const reset = () => { setTitle(''); setPicked([]); setTimeKey('short:1'); };
  const close = () => { reset(); forceOpen ? onClose?.() : setOpen(false); };

  const submit = () => {
    if (!title.trim()) return;
    const [h, t] = timeKey.split(':');
    onAdd([...picked].sort((a, b) => a - b), title.trim(), h as 'long' | 'short' | 'ongoing', Number(t));
    close();
  };

  const togglePick = (i: number) =>
    setPicked((p) => p.includes(i) ? p.filter((x) => x !== i) : [...p, i]);

  if (!isOpen) return (
    <button className={`${cls} add-btn`} onClick={() => setOpen(true)}>
      + Add goal
    </button>
  );

  return (
    <div className={`${cls} add-form`}>
      <div className="ai-field">
        <input
          autoFocus
          placeholder="e.g. Run a 5K"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && submit()}
        />
      </div>
      {domainValues.length > 0 && (
        <>
          <div className="field-label">Values (optional)</div>
          <div className="value-check">
            {domainValues.map((v, i) => (
              <button key={v} type="button"
                className={`value-chip small${picked.includes(i) ? ' on' : ''}`}
                onClick={() => togglePick(i)}
              >{v}</button>
            ))}
          </div>
        </>
      )}
      <select value={timeKey} onChange={(e) => setTimeKey(e.target.value)}>
        <option value="ongoing:0">Ongoing (no deadline)</option>
        <option value="short:1">1 month</option>
        <option value="short:3">3 months</option>
        <option value="short:6">6 months</option>
        <option value="short:12">1 year</option>
        <option value="long:2">2 years</option>
        <option value="long:3">3 years</option>
        <option value="long:4">4 years</option>
        <option value="long:5">5 years</option>
      </select>
      <div className="add-actions">
        <button className="mini-primary" onClick={submit}>Add</button>
        <button className="mini-ghost" onClick={close}>Cancel</button>
      </div>
    </div>
  );
}

function GoalNode({
  goal,
  values = [],
  domainValues,
  valueIndexes,
  short,
  className = 'node',
  canAddChild,
  addActive,
  onAddChild,
  onDelete,
  onRename,
  onChangeTimeframe,
  editValuesActive,
  onEditValues,
  onChangeValues,
  isComplete,
  onToggleComplete,
  isCollapsed,
  onToggleCollapse,
  focusStrength,
  isSprintFocus,
  onToggleSprintFocus,
  isInactive,
  onToggleInactive,
  showDragHandle,
  health,
}: {
  goal: Goal;
  values?: string[];
  domainValues?: string[];
  valueIndexes?: number[];
  short?: boolean;
  className?: string;
  canAddChild?: boolean;
  addActive?: boolean;
  onAddChild?: () => void;
  onDelete?: () => void;
  onRename?: (title: string) => void;
  onChangeTimeframe?: (horizon: 'long' | 'short' | 'ongoing', t: number) => void;
  editValuesActive?: boolean;
  onEditValues?: () => void;
  onChangeValues?: (idxs: number[]) => void;
  isComplete?: boolean;
  onToggleComplete?: () => void;
  isCollapsed?: boolean;
  onToggleCollapse?: () => void;
  /** 0–1: how strongly to show this goal as "in focus". Priority order now
   * persists (drag-to-reorder), so this tapers by position rather than being
   * an all-or-nothing badge on the top card alone. */
  focusStrength?: number;
  /** true when this goal is THE current sprint focus (the one starred goal). */
  isSprintFocus?: boolean;
  /** toggles this goal as the single sprint focus (selecting clears any other). */
  onToggleSprintFocus?: () => void;
  /** Whether this card is currently in the Inactive section. */
  isInactive?: boolean;
  /** Pause this goal/sub-goal, or return it to its original place. */
  onToggleInactive?: () => void;
  showDragHandle?: boolean;
  health?: GoalHealthInfo;
}) {
  const canEditValues = !!onEditValues;
  const idxs = valueIndexes ?? [];
  const [editingTitle, setEditingTitle] = useState(false);
  const [editingTimeframe, setEditingTimeframe] = useState(false);
  const [draft, setDraft] = useState(goal.title);
  const hasFocus = (focusStrength ?? 0) > 0.02;

  const commitRename = () => {
    if (draft.trim() && draft.trim() !== goal.title) onRename?.(draft.trim());
    else setDraft(goal.title);
    setEditingTitle(false);
  };

  const startEdit = (e: React.MouseEvent) => {
    if (!onRename) return;
    e.stopPropagation();
    setDraft(goal.title);
    setEditingTitle(true);
  };

  return (
    <div
      className={`${className}${short ? ' short' : ''}${isComplete ? ' completed' : ''}${hasFocus ? ' focus-goal' : ''}${isSprintFocus ? ' sprint-focus' : ''}`}
      style={hasFocus ? ({ '--focus-strength': focusStrength } as React.CSSProperties) : undefined}
    >
      <div className="node-left-col">
        {onToggleCollapse && (
          <button
            className={`node-collapse${isCollapsed ? ' collapsed' : ''}`}
            title={isCollapsed ? 'Expand' : 'Collapse'}
            onClick={(e) => { e.stopPropagation(); onToggleCollapse(); }}
          >
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
              <path d="M2 3.5L5 6.5L8 3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
          </button>
        )}
        {showDragHandle && <DragHandle />}
        {onToggleComplete && (
          <button
            className={`node-check${isComplete ? ' on' : ''}`}
            title={isComplete ? 'Mark incomplete' : 'Mark complete'}
            onClick={(e) => { e.stopPropagation(); onToggleComplete(); }}
          />
        )}
      </div>
      <div className="node-main">
        <div className="node-tag">
          {'Goal · '}
          {editingTimeframe && onChangeTimeframe ? (
            <select
              className="timeframe-select"
              value={`${goal.horizon}:${goal.timeframe}`}
              autoFocus
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => {
                const [h, t] = e.target.value.split(':');
                onChangeTimeframe(h as 'long' | 'short' | 'ongoing', Number(t));
                setEditingTimeframe(false);
              }}
              onBlur={() => setEditingTimeframe(false)}
            >
              <option value="ongoing:0">Ongoing</option>
              <option value="short:1">1 mo</option>
              <option value="short:3">3 mo</option>
              <option value="short:6">6 mo</option>
              <option value="short:12">1 yr</option>
              <option value="long:2">2 yr</option>
              <option value="long:3">3 yr</option>
              <option value="long:4">4 yr</option>
              <option value="long:5">5 yr</option>
            </select>
          ) : (
            <span
              onClick={onChangeTimeframe ? (e) => { e.stopPropagation(); setEditingTimeframe(true); } : undefined}
              title={onChangeTimeframe ? 'Click to edit' : undefined}
              style={onChangeTimeframe ? { cursor: 'pointer', textDecoration: 'underline dotted' } : undefined}
            >
              {goal.horizon === 'ongoing' ? '∞' : goal.horizon === 'long' ? `${goal.timeframe} yr` : goal.timeframe === 12 ? '1 yr' : `${goal.timeframe} mo`}
            </span>
          )}
        </div>
        {editingTitle ? (
          <div className="ai-field" onClick={(e) => e.stopPropagation()}>
            <input
              className="node-title-input"
              value={draft}
              autoFocus
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitRename();
                if (e.key === 'Escape') { setDraft(goal.title); setEditingTitle(false); }
                e.stopPropagation();
              }}
              onClick={(e) => e.stopPropagation()}
            />
          </div>
        ) : (
          <div
            className="node-title"
            onClick={onRename ? startEdit : undefined}
            title={onRename ? 'Click to edit' : undefined}
            style={onRename ? { cursor: 'text' } : undefined}
          >
            {goal.title}
          </div>
        )}
        <div className="node-foot">
          {values.map((v) => (
            <span key={v} className="goal-value">
              {v}
            </span>
          ))}
          {canEditValues && (
            <button
              className="goal-value-tag"
              title={values.length === 0 ? 'Add values' : 'Edit values'}
              onClick={(e) => {
                e.stopPropagation();
                onEditValues!();
              }}
            >
              {values.length === 0 ? '+ Values' : '✎'}
            </button>
          )}
          <span className="goal-date">{getGoalCountdown(goal)}</span>
          {isSprintFocus && (
            <span className="sprint-focus-badge" title="Your current sprint focus">
              <TargetIcon /> Sprint focus
            </span>
          )}
          {health && !isComplete && (
            <span
              className={`goal-health ${
                health.health <= 33 ? 'goal-health--red'
                : health.health <= 66 ? 'goal-health--yellow'
                : 'goal-health--green'
              }`}
              title={health.nItems === 0 ? 'No tasks or habits yet — add one to build health' : 'Goal health (0–100)'}
            >
              ♥ {health.health}
            </span>
          )}
        </div>
        {editValuesActive && domainValues && (
          <div
            className="value-editor"
            onClick={(e) => e.stopPropagation()}
          >
            {domainValues.map((v, i) => (
              <button
                key={i}
                className={`value-chip small${idxs.includes(i) ? ' on' : ''}`}
                onClick={() =>
                  onChangeValues?.(
                    idxs.includes(i)
                      ? idxs.filter((x) => x !== i)
                      : [...idxs, i].sort((a, b) => a - b),
                  )
                }
              >
                {v}
              </button>
            ))}
            <button
              className="done-btn"
              onClick={(e) => {
                e.stopPropagation();
                onEditValues!();
              }}
            >
              Done
            </button>
          </div>
        )}
      </div>
      <div className="node-ctrls">
        {onToggleInactive && (
          <button
            className={`node-pause${isInactive ? ' on' : ''}`}
            title={isInactive ? 'Reactivate' : 'Move to Inactive'}
            onClick={(e) => {
              e.stopPropagation();
              onToggleInactive();
            }}
          >
            {isInactive ? <PlayIcon /> : <PauseLinesIcon />}
          </button>
        )}
        {onToggleSprintFocus && (
          <button
            className={`node-focus${isSprintFocus ? ' on' : ''}`}
            title={isSprintFocus ? 'Clear sprint focus' : 'Make this the sprint focus'}
            onClick={(e) => {
              e.stopPropagation();
              onToggleSprintFocus();
            }}
          >
            <TargetIcon />
          </button>
        )}
        {canAddChild && (
          <button
            className={`node-add${addActive ? ' on' : ''}`}
            title={short ? 'Add habit or task' : 'Add short-term goal'}
            onClick={(e) => {
              e.stopPropagation();
              onAddChild?.();
            }}
          >
            {addActive ? '×' : '+'}
          </button>
        )}
        {onDelete && (
          <button
            className="node-del"
            title="Delete"
            onClick={(e) => {
              e.stopPropagation();
              onDelete();
            }}
          >
            <TrashIcon />
          </button>
        )}
      </div>
    </div>
  );
}

/* ---------------- Today ---------------- */
function Today({
  habits: allHabits,
  setHabits,
  goals: allGoals,
  domains,
  reflections,
  staleTasks,
  onDeleteHabitFromDb,
  setGoals,
  onDeleteGoalFromDb,
  onReflect,
  flash,
}: {
  habits: Habit[];
  setHabits: React.Dispatch<React.SetStateAction<Habit[]>>;
  goals: Goal[];
  domains: Domain[];
  reflections: ReflectionEntry[];
  staleTasks: StaleTask[];
  onDeleteHabitFromDb: (id: string) => void;
  setGoals: React.Dispatch<React.SetStateAction<Goal[]>>;
  onDeleteGoalFromDb: (ids: string[]) => void;
  onReflect: () => void;
  flash: Flash;
}) {
  // Inactive (paused) goals and their sub-goals are hidden from Today — their
  // tasks/habits don't appear in focus, needs-action, or the day's list, and
  // don't count toward the coach's progress.
  const parkedGoalIds = archivedGoalIdSet(allGoals);
  const goals  = allGoals.filter((g) => !parkedGoalIds.has(g.id));
  const habits = allHabits.filter((h) => !parkedGoalIds.has(h.goalId));

  const [showDone, setShowDone] = useState(false);
  // Goal pending a delete-confirmation from the triage row (null = closed).
  const [pendingDeleteGoalId, setPendingDeleteGoalId] = useState<string | null>(null);
  // Row whose inline edit form is open (null = none). Same form Align uses.
  const [editingHabitId, setEditingHabitId] = useState<string | null>(null);
  // "More" (everything beyond Up next) — collapse state persists across visits.
  const [moreOpen, setMoreOpen] = useState<boolean>(() => {
    try { return JSON.parse(localStorage.getItem('today-more-open-v1') ?? 'false'); } catch { return false; }
  });
  useEffect(() => {
    localStorage.setItem('today-more-open-v1', JSON.stringify(moreOpen));
  }, [moreOpen]);

  // Shared health map: row chips + coach grounding all read the same numbers.
  const goalHealthMap = useMemo(() => computeGoalHealthMap(goals, habits), [goals, habits]);

  // The single sprint focus (chosen in Align). Parked goals are already filtered
  // out above, so a paused focus goal simply doesn't surface here.
  const sprintFocusGoal = goals.find((g) => g.sprintFocusAt && !g.completedAt);
  const sprintFocusDomain = sprintFocusGoal
    ? domains.find((d) => d.id === sprintFocusGoal.domainId)
    : undefined;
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

  const now = new Date();
  const today = toDateStr(now);
  const sunday = new Date(now);
  sunday.setDate(sunday.getDate() + (7 - sunday.getDay()) % 7);
  const weekEnd = toDateStr(sunday);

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

  // Flag/unflag a task as today's focus (mirrors Align's ☀ toggle) so the
  // Today section can remove a task from itself.
  const toggleTaskFocus = (id: string) =>
    setHabits((prev) => prev.map((h) =>
      h.id === id
        ? { ...h, focusDate: isFocusFlagActive(h.focusDate, today) ? undefined : focusFlagDate() }
        : h
    ));

  // Once a day, drop stale per-day keys left by earlier picker experiments so
  // localStorage doesn't accumulate one entry per day.
  useEffect(() => {
    const prefixes = ['align-today-plan-', 'align-focus-scope-', 'align-focus-manual-'];
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (!key) continue;
      const p = prefixes.find((pre) => key.startsWith(pre));
      if (p && key.slice(p.length) !== today) localStorage.removeItem(key);
    }
  }, [today]);


  // Group today's open items (habits + upcoming tasks) by domain for the
  // main list, so balance across life areas is visible.
  const domainOf = (goalId: string) =>
    goals.find((g) => g.id === goalId)?.domainId;
  const horizonOf = (goalId: string) => {
    const h = goals.find((g) => g.id === goalId)?.horizon;
    return h === 'ongoing' ? 'short' : h;
  };

  // Priority tier (lower = higher up). Short-term goals are the active push,
  // so they rank above long-term — but a long-term item that's been neglected
  // escalates to the top so it doesn't quietly rot at the bottom.
  const tierOf = (item: Habit): number => {
    if (horizonOf(item.goalId) === 'long') {
      return isNeglected(item) ? 0 : 2;
    }
    return 1; // short-term (and items on goals with no horizon)
  };
  // Within a tier: habits that have been waiting longest first, then tasks by
  // due date. Habits sort ahead of upcoming tasks within the same tier.
  const subKey = (item: Habit): number => {
    if (item.kind === 'habit') {
      const since = daysSinceLastDone(item);
      return -(since === Infinity ? 1e9 : since);
    }
    return item.dueDate ? new Date(item.dueDate + 'T12:00').getTime() : Number.MAX_SAFE_INTEGER;
  };
  const byPriority = (a: Habit, b: Habit) =>
    tierOf(a) - tierOf(b) || subKey(a) - subKey(b);

  const todayItemsByDomain = (domainId: DomainId) =>
    [
      ...openHabits.filter((h) => domainOf(h.goalId) === domainId),
      ...openTasks.filter((t) => domainOf(t.goalId) === domainId),
    ].sort(byPriority);

  const toggle = (id: string) => {
    setHabits((prev) => prev.map((h) => {
      if (h.id !== id) return h;
      if (h.kind === 'task') {
        const turningOn = !h.completed;
        return { ...h, completed: turningOn, completedAt: turningOn ? Date.now() : undefined };
      }
      return toggleHabitCompletion(h);
    }));
  };

  const lineage = (goalId: string) => {
    const g = goals.find((x) => x.id === goalId);
    if (!g) return '';
    if (g.parentGoalId) {
      const parent = goals.find((x) => x.id === g.parentGoalId);
      return parent ? `${parent.title} → ${g.title}` : g.title;
    }
    return g.title;
  };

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

  const rescheduleTask = (id: string, newDate: string) => {
    // An empty value clears the due date (task becomes undated) rather than
    // being ignored.
    setHabits((prev) => prev.map((h) => (h.id === id ? { ...h, dueDate: newDate || undefined } : h)));
  };

  // Edit a task/habit in place (mirrors Align's updateHabit) so the inline form
  // can retitle, re-date, or re-cadence a row without leaving Today.
  const editHabit = (id: string, updates: Partial<Habit>) =>
    setHabits((prev) => prev.map((h) => (h.id === id ? { ...h, ...updates } : h)));

  const deleteItem = (id: string) => {
    // Snapshot the removed row with its index so Undo can splice it back into
    // place. Restoring to state re-triggers the upsert sync, which re-creates
    // the DB row.
    const removed = allHabits
      .map((h, i) => ({ h, i }))
      .filter(({ h }) => h.id === id);
    // Bank the health this habit/task had earned, so deleting it isn't a demotion.
    const ref = deleteBatchRef();
    const nextHabits = allHabits.filter((h) => h.id !== id);
    setGoals((prev) => retainHealthOnDelete(prev, allHabits, prev, nextHabits, ref));
    setHabits(nextHabits);
    onDeleteHabitFromDb(id);
    flash('Deleted', false, {
      label: 'Undo',
      run: () => {
        setGoals((prev) => dropRetainedCredits(prev, ref));
        setHabits((prev) => {
          const next = [...prev];
          removed.forEach(({ h, i }) => next.splice(Math.min(i, next.length), 0, h));
          return next;
        });
      },
    });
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

  const completeGoal = (id: string) =>
    setGoals((prev) => prev.map((g) => (g.id === id ? { ...g, completedAt: Date.now() } : g)));

  // Extend by one unit of the goal's horizon (1 mo for short, 1 yr for long).
  const extendGoal = (id: string) =>
    setGoals((prev) => prev.map((g) =>
      g.id === id ? { ...g, timeframe: (g.timeframe || 1) + 1 } : g
    ));

  // Same cascade as Align's deleteGoal: goal + its whole sub-goal subtree +
  // their habits. Note this walks `allGoals`, not the parked-filtered `goals`,
  // so deleting from Today can't strand a paused branch in the DB.
  const deleteGoalCascade = (id: string) => {
    const remove = goalSubtreeIds(allGoals, id);
    // Snapshot from the UNfiltered lists so Undo restores the whole branch,
    // including any paused sub-goals that Today itself never displayed.
    const removedGoals = allGoals
      .map((g, i) => ({ g, i }))
      .filter(({ g }) => remove.has(g.id));
    const removedHabits = allHabits.filter((h) => remove.has(h.goalId));
    // A deleted branch's parent keeps the health its sub-goals had earned —
    // banked as a decaying credit so the delete itself never drops the score.
    const ref = deleteBatchRef();
    const nextGoals  = allGoals.filter((g) => !remove.has(g.id));
    const nextHabits = allHabits.filter((h) => !remove.has(h.goalId));
    setGoals(retainHealthOnDelete(allGoals, allHabits, nextGoals, nextHabits, ref));
    setHabits(nextHabits);
    onDeleteGoalFromDb([...remove]);
    flash('Deleted', false, {
      label: 'Undo',
      run: () => {
        setGoals((prev) => {
          const next = dropRetainedCredits(prev, ref);
          removedGoals.forEach(({ g, i }) => next.splice(Math.min(i, next.length), 0, g));
          return next;
        });
        setHabits((prev) => [...prev, ...removedHabits]);
      },
    });
  };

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
  // deadlines out of sight. Overdue overflow stays reachable under More.
  const TASK_CAP = 3;
  const pinnedOverdue = overdueSorted.slice(0, TASK_CAP);
  const pinnedDueToday = dueTodayNotFocused;
  const pinnedTasks = [...pinnedOverdue, ...pinnedDueToday];
  const dueThisWeek = openTasks
    .filter((task) => task.dueDate && task.dueDate > today && task.dueDate <= weekEnd && !focusTaskIds.has(task.id))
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

  // Everything not shown in Today (future tasks + capped overflow), by domain.
  const shownToday = new Set<string>([
    ...focusTasks, ...pinnedTasks, ...dueThisWeek, ...openHabits,
  ].map((h) => h.id));
  const moreByDomain = domains
    .map((d) => ({
      domain: d,
      items: todayItemsByDomain(d.id).filter((h) => !shownToday.has(h.id)),
    }))
    .filter((x) => x.items.length > 0);
  const moreCount = moreByDomain.reduce((s, x) => s + x.items.length, 0);

  const renderRow = (h: Habit) => {
    const isDone = h.kind === 'task' ? !!h.completed : isHabitDoneThisPeriod(h);
    const dColor = DOMAIN_COLORS[domainOf(h.goalId) ?? ''] ?? 'var(--line)';
    const gh = goalHealthMap[h.goalId];
    return (
      <React.Fragment key={h.id}>
      <div
        className="habit-row domain-edged"
        style={{ '--row-domain': dColor } as React.CSSProperties}
      >
        <button
          className={`check${isDone ? ' on' : ''}`}
          onClick={() => toggle(h.id)}
          aria-label="toggle"
        >
          <Tick />
        </button>
        <div style={{ flex: 1 }}>
          <div className={`habit-title${isDone ? ' done' : ''}`}>
            <span
              className={`kind-icon ${h.kind}`}
              title={h.kind === 'task' ? 'One-off task' : 'Repeatable habit'}
            >
              {h.kind === 'task' ? <TaskArrow /> : <RepeatIcon />}
            </span>
            <span
              className="row-title-edit"
              title="Click to edit"
              onClick={(e) => { e.stopPropagation(); setEditingHabitId(editingHabitId === h.id ? null : h.id); }}
            >
              {h.title}
            </span>
          </div>
          <TaskNotes note={h.note} />
          <div className="habit-meta">
            <b>{lineage(h.goalId)}</b>
            {gh && (
              <span className={`row-goal-health ${gh.health <= 33 ? 'r' : gh.health <= 66 ? 'y' : 'g'}`}>
                ♥ {gh.health}
              </span>
            )}
            &nbsp;·&nbsp;
            {h.kind === 'task' ? getTaskCountdown(h) : getRecurrenceString(h)}
          </div>
          {(() => {
            if (h.kind === 'task') {
              if (!isDone && h.dueDate && h.dueDate < today) {
                const fd = new Date(h.dueDate + 'T12:00');
                const DAY = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
                const MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
                const label = `${DAY[fd.getDay()]}, ${MON[fd.getMonth()]} ${fd.getDate()}`;
                return <span className="streak-frozen"><CalIcon /> {label}</span>;
              }
              return null;
            }
            const graceDays = !isDone ? getGraceDays(h) : [];
            const frozenDate = graceDays[0] ?? null;
            if (!frozenDate) return null;
            const fd = new Date(frozenDate + 'T12:00');
            const DAY = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
            const MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
            const graceLabel = `${DAY[fd.getDay()]}, ${MON[fd.getMonth()]} ${fd.getDate()}`;
            return (
              <button
                className="streak-frozen streak-frozen-reset"
                title="Skip this day — clears it without marking complete"
                onClick={(e) => {
                  e.stopPropagation();
                  setHabits((prev) => prev.map((x) =>
                    x.id !== h.id ? x : { ...x, ...skipDayPatch(x, frozenDate) }
                  ));
                }}
              >
                <CalIcon /> {graceLabel} ↺
              </button>
            );
          })()}
        </div>
        {h.kind === 'task' && !isDone && (
          <button
            className={`row-sun${isFocusFlagActive(h.focusDate, today) ? ' on' : ''}`}
            title={isFocusFlagActive(h.focusDate, today) ? "Remove from today's focus" : "Focus on this today"}
            onClick={(e) => { e.stopPropagation(); toggleTaskFocus(h.id); }}
            aria-label="Toggle today focus"
          >
            <SunIcon />
          </button>
        )}
        <button
          className="row-del"
          title="Delete"
          aria-label="Delete"
          onClick={(e) => { e.stopPropagation(); deleteItem(h.id); }}
        >
          <TrashIcon />
        </button>
      </div>
      {editingHabitId === h.id && (
        <div className="today-row-edit">
          <AddActionForm
            goalId={h.goalId}
            initial={h}
            onSave={(updates) => { editHabit(h.id, updates); setEditingHabitId(null); }}
            onClose={() => setEditingHabitId(null)}
          />
        </div>
      )}
      </React.Fragment>
    );
  };

  const hasAnythingToday = openHabits.length > 0 || openTasks.length > 0;

  return (
    <div className="screen">
      {pendingDeleteGoalId && (() => {
        const warn = goalDeleteWarning(pendingDeleteGoalId, goals, habits);
        return (
          <ConfirmDialog
            title={warn.title}
            body={warn.body}
            confirmLabel="Delete"
            onConfirm={() => { deleteGoalCascade(pendingDeleteGoalId); setPendingDeleteGoalId(null); }}
            onCancel={() => setPendingDeleteGoalId(null)}
          />
        );
      })()}
      <div className="eyebrow">Today</div>
      <h1>Small, aligned acts</h1>
      <p className="lede">
        Not a to-do list. Today's habits and tasks, sprint focus first.
      </p>

      <div className="today-reflect-row">
        <button className="reflect-mini-btn" onClick={onReflect} title="Weekly reflection">✦ Reflect</button>
      </div>

      {sprintFocusGoal && (
        <div className="today-section sprint-focus-banner">
          <span className="sprint-focus-banner-eyebrow">
            <TargetIcon /> Sprint focus
          </span>
          <div className="sprint-focus-banner-title">{sprintFocusGoal.title}</div>
          <div className="sprint-focus-banner-meta">
            {sprintFocusDomain && (
              <span className="sprint-focus-banner-domain">{sprintFocusDomain.name}</span>
            )}
            {(() => {
              const gh = goalHealthMap[sprintFocusGoal.id];
              if (!gh) return null;
              return (
                <span
                  className={`goal-health ${
                    gh.health <= 33 ? 'goal-health--red'
                    : gh.health <= 66 ? 'goal-health--yellow'
                    : 'goal-health--green'
                  }`}
                  title="Goal health (0–100)"
                >
                  ♥ {gh.health}
                </span>
              );
            })()}
          </div>
          <div className="sprint-focus-items">
            {sprintFocusItems.length > 0 ? (
              sprintFocusItems.map((h) => renderRow(h))
            ) : (
              <p className="sprint-focus-empty">
                No tasks or habits under this goal yet — add some in Align.
              </p>
            )}
          </div>
        </div>
      )}

      {/* ☀ Today's tasks — the tasks you flagged in the Align tab. */}
      {focusTasks.length > 0 && (
        <div className="today-section focus focus-card">
          <div className="today-section-head focus-head-row">
            <span>☀ Today's tasks</span>
          </div>
          {focusTasks.map((t) => renderRow(t))}
        </div>
      )}

      {/* Needs action — expired goals & overdue (actions inline), due today */}
      {(expiredGoals.length > 0 || pinnedTasks.length > 0) && (
        <div className="today-section focus">
          <div className="today-section-head triage-head">⚑ Needs action</div>
          {(expiredGoals.length > 0 || pinnedOverdue.length > 0) && (
            <div className="today-subhead red">Overdue</div>
          )}
          {expiredGoals.map((g) => {
            const deadline = goalDeadline(g)!;
            const daysOver = Math.max(1, Math.floor((Date.now() - deadline) / 86_400_000));
            return (
              <div className="habit-row triage-row" key={g.id}>
                <button
                  className="check"
                  onClick={() => completeGoal(g.id)}
                  aria-label="Mark goal complete"
                  title="Done — mark the goal complete"
                >
                  <Tick />
                </button>
                <div style={{ flex: 1 }}>
                  <div className="habit-title">{g.title}</div>
                  <div className="habit-meta">
                    <b>Goal · {g.horizon === 'long' ? `${g.timeframe} yr` : g.timeframe === 12 ? '1 yr' : `${g.timeframe} mo`}</b>
                    &nbsp;·&nbsp;
                    <span className="triage-overdue">
                      window ended {daysOver} day{daysOver === 1 ? '' : 's'} ago
                    </span>
                  </div>
                  <div className="triage-actions">
                    <button className="mini-ghost" onClick={() => extendGoal(g.id)}>
                      Extend +{g.horizon === 'long' ? '1 yr' : '1 mo'}
                    </button>
                    <button className="mini-ghost triage-delete" onClick={() => setPendingDeleteGoalId(g.id)}>
                      Delete
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
          {pinnedOverdue.map((task) => {
            const days = daysOverdueOf(task);
            return (
              <React.Fragment key={task.id}>
                <div className="habit-row triage-row">
                  <button
                    className="check"
                    onClick={() => toggle(task.id)}
                    aria-label="Mark complete"
                    title="Done — mark complete"
                  >
                    <Tick />
                  </button>
                  <div style={{ flex: 1 }}>
                    <div className="habit-title">
                      <span className="kind-icon task" title="One-off task"><TaskArrow /></span>
                      <span
                        className="row-title-edit"
                        title="Click to edit"
                        onClick={(e) => { e.stopPropagation(); setEditingHabitId(editingHabitId === task.id ? null : task.id); }}
                      >
                        {task.title}
                      </span>
                    </div>
                    <TaskNotes note={task.note} />
                    <div className="habit-meta">
                      <b>{lineage(task.goalId)}</b>
                      &nbsp;·&nbsp;
                      <span className="triage-overdue">
                        {days} day{days === 1 ? '' : 's'} overdue
                      </span>
                    </div>
                    <div className="triage-actions">
                      <DateBtn
                        compact
                        clearable
                        value={task.dueDate ?? ''}
                        onChange={(v) => rescheduleTask(task.id, v)}
                        placeholder="Reschedule"
                      />
                      <button className="mini-ghost triage-delete" onClick={() => deleteItem(task.id)}>
                        Delete
                      </button>
                    </div>
                  </div>
                </div>
                {editingHabitId === task.id && (
                  <div className="today-row-edit">
                    <AddActionForm
                      goalId={task.goalId}
                      initial={task}
                      onSave={(updates) => { editHabit(task.id, updates); setEditingHabitId(null); }}
                      onClose={() => setEditingHabitId(null)}
                    />
                  </div>
                )}
              </React.Fragment>
            );
          })}
          {pinnedDueToday.length > 0 && (
            <div className="today-subhead red">Due today</div>
          )}
          {pinnedDueToday.map((t) => renderRow(t))}
        </div>
      )}

      {/* Habits today — the complete daily rhythm, its own card */}
      {habitsToday.length > 0 && (
        <div className="today-section focus">
          <div className="today-section-head">Habits today</div>
          {habitsToday.map((h) => renderRow(h))}
        </div>
      )}

      {dueThisWeek.length > 0 && (
        <section className="today-section" aria-label="Due this week">
          <div className="today-section-head">Due this week</div>
          {dueThisWeek.map((task) => renderRow(task))}
        </section>
      )}

      {/* Everything else — one collapsed section, state persists */}
      {moreCount > 0 && (
        <div className="today-section">
          <button className="today-done-toggle" onClick={() => setMoreOpen((v) => !v)}>
            <Chevron up={moreOpen} />
            More
            <span className="today-count">{moreCount}</span>
          </button>
          {moreOpen && moreByDomain.map(({ domain: d, items }) => (
            <div key={d.id} className="more-domain-group">
              <div className="focus-domain-head" style={{ color: DOMAIN_COLORS[d.id] ?? 'var(--accent)' }}>
                <span>{d.name}</span>
              </div>
              {items.map((h) => renderRow(h))}
            </div>
          ))}
        </div>
      )}

      {!hasAnythingToday && doneItems.length === 0 && (
        <div className="today-allclear">Nothing on the list today.</div>
      )}
      {!hasAnythingToday && doneItems.length > 0 && (
        <div className="today-allclear">✦ All done for today. Nice.</div>
      )}

      {/* Done — collapsed by default */}
      {doneItems.length > 0 && (
        <div className="today-section done">
          <button
            className="today-done-toggle"
            onClick={() => setShowDone((v) => !v)}
          >
            <Chevron up={showDone} />
            Done today
            <span className="today-count">{doneItems.length}</span>
          </button>
          {showDone && doneItems.map((h) => renderRow(h))}
        </div>
      )}

      {(() => {
        const now = new Date();
        const day = now.getDay(); // 0=Sun, 1=Mon … 6=Sat
        const week = getISOWeek(now);
        const year = now.getFullYear();
        // Mon–Wed: the "pending" reflection is from the ISO week that just ended Sunday
        const inGrace = day >= 1 && day <= 3;
        const checkWeek = inGrace ? (week > 1 ? week - 1 : 52) : week;
        const checkYear = (inGrace && week === 1) ? year - 1 : year;
        const thisWeekDone = reflections.some(
          (r) => r.weekNumber === checkWeek && new Date(r.date).getFullYear() === checkYear
        );
        const inWindow = day === 0 || inGrace;
        if (thisWeekDone || !inWindow) return null;
        const label = day === 0
          ? "It's Sunday — take two minutes to reflect on the week →"
          : "Weekly reflection pending — fill it in before it slips away →";
        return (
          <button className="reflect-prompt" onClick={onReflect}>{label}</button>
        );
      })()}
    </div>
  );
}

/* ---------------- Reflect ---------------- */
/** Historical labels that were renamed in Foundation before reflection scores
 * had a label-independent identity. Kept as a read fallback so old exports and
 * an app opened during deployment still score correctly. */
const LEGACY_REFLECTION_KEYS: Record<string, string[]> = {
  'family:0': ['family:Family Leadership'],
  'family:3': ['family:Stability'],
  'family:4': ['family:Love'],
  'community:0': ['community:Community Leadership'],
  'community:1': ['community:Friendship'],
  'community:3': ['community:Positivity'],
};

export function reflectionScoreForValue(
  reflection: ReflectionEntry,
  domainId: DomainId | string,
  valueIndex: number,
  valueName: string,
): number | undefined {
  const canonical = reflectionValueKey(domainId, valueIndex);
  const keys = [canonical, `${domainId}:${valueName}`, ...(LEGACY_REFLECTION_KEYS[canonical] ?? [])];
  for (const key of keys) {
    const score = reflection.scores[key];
    if (score !== undefined) return score;
  }
  return undefined;
}

function Reflect({
  domains,
  onClose,
  onSave,
}: {
  domains: Domain[];
  onClose: () => void;
  onSave: (scores: Record<string, number>, note: string, weekNumber: number, date: number) => void;
}) {
  const [scores, setScores] = useState<Record<string, number>>({});
  const [note, setNote] = useState('');
  const [step, setStep] = useState<'score' | 'insight'>('score');

  const rows = domains.flatMap((d) =>
    d.values.map((v, valueIndex) => ({ d, v, key: reflectionValueKey(d.id, valueIndex) })),
  );

  const labelFor = (key: string) => {
    const separator = key.indexOf(':');
    const did = key.slice(0, separator);
    const suffix = key.slice(separator + 1);
    if (REFLECTION_INDEX_SUFFIX.test(suffix)) {
      return domains.find((d) => d.id === did)?.values[Number(suffix)] ?? key;
    }
    return suffix || key;
  };

  const handleSave = () => {
    const now = new Date();
    const day = now.getDay();          // 0=Sun, 1=Mon … 6=Sat
    const week = getISOWeek(now);
    // Tag the same week the Today-tab prompt looks for, so the entry is
    // recognised as "this week's" (and the nag disappears): on Sunday this is
    // the week ending today; during the Mon–Wed grace window it's the week
    // that ended last Sunday. Date is "now" so the log shows when you actually
    // reflected and the recency decay treats it as fresh.
    const inGrace = day >= 1 && day <= 3;
    const weekNumber = inGrace ? (week > 1 ? week - 1 : 52) : week;
    onSave(scores, note, weekNumber, now.getTime());
    setStep('insight');
  };

  // Insight computations
  const scoreEntries = Object.entries(scores);
  const bestEntry = scoreEntries.length
    ? [...scoreEntries].sort((a, b) => b[1] - a[1])[0]
    : null;
  const worstEntry = scoreEntries.length
    ? [...scoreEntries].sort((a, b) => a[1] - b[1])[0]
    : null;

  if (step === 'insight') {
    return (
      <div className="scrim" role="dialog" aria-modal="true" onClick={onClose}>
        <div className="sheet" onClick={(e) => e.stopPropagation()}>
          <h2>This week</h2>
          {bestEntry && (
            <div className="insight-card best">
              <span className="insight-label">Most aligned with</span>
              <span className="insight-value">{labelFor(bestEntry[0])}</span>
            </div>
          )}
          {worstEntry && worstEntry[1] < 2 && (
            <div className="insight-card drift">
              <span className="insight-label">Drifted from</span>
              <span className="insight-value">{labelFor(worstEntry[0])}</span>
            </div>
          )}
          {scoreEntries.length === 0 && (
            <p style={{ color: 'var(--muted)', fontSize: 14 }}>
              No values were scored — nothing to summarise.
            </p>
          )}
          <button className="primary" style={{ marginTop: 20 }} onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="scrim" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <h2>Last week</h2>
        <p>How well did your week reflect each value?</p>
        <div className="reflect-list">
          {rows.map(({ d, v, key }) => (
            <div key={key} className="reflect-value-row">
              <div className="reflect-value-label">
                <span className="domain">{d.name}</span>
                <span className="value">{v}</span>
              </div>
              <div className="scale">
                {['Drifted', 'Some', 'Mostly', 'Aligned'].map((label, idx) => (
                  <button
                    key={label}
                    className={scores[key] === idx ? 'sel' : ''}
                    onClick={() =>
                      setScores((s) => ({ ...s, [key]: idx }))
                    }
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
        <textarea
          rows={3}
          placeholder="One thing to carry into next week…"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <button className="primary" onClick={handleSave}>
          Save reflection
        </button>
        <button className="ghost" onClick={onClose}>
          Not now
        </button>
      </div>
    </div>
  );
}

/* ---------------- ReviewPanel ---------------- */

/* ---------------- Value Alignment ----------------
 * Value alignment is intentionally SEPARATE from goal health. It answers
 * "am I living this value?" and is REFLECTION-FIRST: your weekly self-rating is
 * the anchor (majority weight), with behaviour as minority corroboration.
 *
 * Up to four elements, each 0–1, are blended by nominal weight — but only the
 * elements that actually have data participate, and their weights are
 * renormalised over what's present (see the blend below). So a value you live
 * but haven't built goals around scores on reflection ALONE (never dragged to
 * zero for lacking structure), while a value with full structure uses the whole
 * blend. Goal health is deliberately a SMALL voice here, so re-tuning the
 * goal-health model barely moves alignment — the decoupling we want.
 */
const VA_WEIGHTS = {
  reflection:  0.55, // decayed weekly self-rating — the anchor (majority)
  actions:     0.25, // recent value-tagged completions, own ~4-week decay
  health:      0.12, // avg goal health across tagged goals (structural momentum)
  consistency: 0.08, // habit-days kept vs skipped on tagged habits
} as const;
/** Behaviour with no reflection yet can't read as fully aligned — cap it, so a
 *  value never looks "great" purely from checking tasks before you've reflected. */
const VA_NO_REFLECTION_CAP = 0.7;
/** Lived-actions half-saturation: ~this many decayed points ≈ 0.5 (rewards
 *  living the value, not grinding throughput). */
const VA_ACTION_K = 4;
/** Behaviour-confidence half-saturation. The behavioural elements' weights ramp
 *  in with a confidence factor ρ = evidence / (evidence + this), so the first
 *  bit of judgeable behaviour (e.g. one overdue task) barely counts and grows
 *  smoothly toward full weight — no N/A→full cliff. Higher = gentler ramp. */
const VA_CONFIDENCE_K = 4;
/** Lived-action point values — milestone > task ≈ habit-day (mirrors health's
 *  ordering, but its OWN tally, not computeHealth). */
const VA_ACT = { sub: 3, task: 1, habitDay: 1 } as const;
/** Lived-actions & consistency run on reflection's ~4-week clock (unified
 *  timescale — NOT goal health's horizon-based half-lives). */
const VA_HALF_LIFE_DAYS = 28;
const VA_WINDOW_DAYS = 28;

/** Treat stored YYYY-MM-DD values as calendar dates, not local timestamps.
 * Keeping the decay anchor at UTC noon makes it stable across time zones. */
const dateOnlyAtNoonUtc = (date: string): number =>
  new Date(`${date}T12:00:00Z`).getTime();

function valueAlignmentScore(
  key: string,
  goals: Goal[],
  habits: Habit[],
  reflections: ReflectionEntry[],
  domains: Domain[],
): number {
  const now = Date.now();
  const DAY = 86_400_000;
  const decay = (ms: number) => Math.pow(0.5, Math.max(0, (now - ms) / DAY) / VA_HALF_LIFE_DAYS);
  const dayMs = dateOnlyAtNoonUtc;

  const colonIdx = key.indexOf(':');
  const domainId = key.slice(0, colonIdx);
  const valueRef = key.slice(colonIdx + 1);
  const dom = domains.find((d) => d.id === domainId);
  const candidateIndex = dom
    ? REFLECTION_INDEX_SUFFIX.test(valueRef) ? Number(valueRef) : dom.values.indexOf(valueRef)
    : -1;
  const vi = dom && candidateIndex >= 0 && candidateIndex < dom.values.length
    ? candidateIndex
    : -1;
  const valueName = dom?.values[vi] ?? valueRef;

  // Goals directly tagged with this value, plus every descendant that inherits
  // it from a tagged parent (long, short, ongoing).
  const tagged = goals.filter(
    (g) => g.domainId === domainId && vi >= 0 && g.valueIndexes.includes(vi),
  );
  const taggedGoalIds = expandGoalSubtrees(goals, tagged.map((g) => g.id));
  const allTagged = goals.filter((g) => taggedGoalIds.has(g.id));
  const taggedHabits = habits.filter((h) => taggedGoalIds.has(h.goalId));
  const hasStructure = allTagged.length > 0;

  // Behaviour confidence (ρ, 0–1): how much judgeable behaviour this value has.
  // It scales the behavioural elements' WEIGHTS in the blend, so they ramp in
  // smoothly rather than snapping on. A brand-new, un-acted-on goal has ρ≈0 —
  // behaviour can't drag alignment down (same "adding structure never lowers
  // your score" rule the goal-health model follows, via the shared maturity
  // gates). One overdue task or a single matured-undone habit is a little
  // evidence (small ρ, gentle dip); an established value saturates ρ→1 and uses
  // the full behavioural weight. Neglect still shows — it just eases in.
  let evidence = 0;
  for (const g of allTagged) if (g.completedAt) evidence += 1;
  // Signals from items since DELETED still count — the behaviour happened, and
  // tidying up shouldn't quietly de-rate the confidence in what we know.
  for (const g of allTagged) for (const c of (g.retainedCredits ?? [])) evidence += c.evidence ?? 0;
  for (const h of taggedHabits) {
    if (h.kind === 'task') {
      if (h.completed || taskCountsInPace(h, now)) evidence += 1; // done or overdue
    } else if (habitCountsYet(h, now) || (h.skippedDates?.length ?? 0) > 0) {
      evidence += 1; // a habit that's had a real chance to be kept
    }
  }
  const confidence = evidence / (evidence + VA_CONFIDENCE_K); // 0 when no evidence

  // --- Element 1: Reflection (the anchor) --------------------------------
  const hasRefl = vi >= 0 && reflections.some(
    (r) => reflectionScoreForValue(r, domainId, vi, valueName) !== undefined,
  );
  const reflection = hasRefl ? decayedAvg(domainId, vi, valueName, reflections) / 3 : null;

  // --- Element 2: Lived actions (recent value-expressing behaviour) -------
  // A saturating, time-decayed tally of completions on tagged goals — its OWN
  // formula, not goal health. Milestone (sub-goal) > task ≈ habit-day; explicit
  // skips lightly subtract.
  let actions: number | null = null;
  if (hasStructure) {
    let raw = 0;
    for (const g of allTagged) if (g.completedAt) raw += VA_ACT.sub * decay(g.completedAt);
    for (const h of taggedHabits) {
      if (h.kind === 'task') {
        if (h.completed && h.completedAt) raw += VA_ACT.task * decay(h.completedAt);
      } else {
        for (const d of (h.completions ?? [])) raw += VA_ACT.habitDay * decay(dayMs(d));
        for (const d of (h.skippedDates ?? [])) raw -= VA_ACT.habitDay * decay(dayMs(d));
      }
    }
    // Actions banked when items were DELETED — same treatment as goal health:
    // the work happened, so removing the row doesn't un-live the value. Decays
    // from the deletion date on this element's own 28-day clock.
    for (const g of allTagged) {
      for (const c of (g.retainedCredits ?? [])) raw += (c.actionPoints ?? 0) * decay(c.at);
    }
    raw = Math.max(0, raw);
    actions = raw / (raw + VA_ACTION_K);
  }

  // --- Element 3: Goal health (SMALL structural-momentum voice) -----------
  // The ONLY place the goal-health model feeds alignment, and deliberately
  // minor. graced=false so a brand-new empty goal contributes its true 0 here,
  // not the 50 birth-credit floor.
  let health: number | null = null;
  if (hasStructure) {
    let sum = 0;
    for (const g of allTagged) {
      sum += g.horizon === 'long'
        ? vitalityFor(g, goals, habits, 0, false).health
        : g.horizon === 'ongoing'
          ? ongoingGoalMetrics(g, goals, habits, 0, false).health
          : stGoalMetrics(g, goals, habits, 0, false).health;
    }
    health = sum / allTagged.length;
  }

  // --- Element 4: Consistency (habit upkeep — kept vs skipped) ------------
  // Per tagged habit over the recent window: kept / (kept + skipped). Only
  // habits with activity in the window count; N/A when none do.
  let consistency: number | null = null;
  {
    const windowStart = toDateStr(new Date(now - VA_WINDOW_DAYS * DAY));
    let kept = 0, skipped = 0;
    for (const h of taggedHabits) {
      if (h.kind !== 'habit') continue;
      kept    += (h.completions ?? []).filter((d) => d >= windowStart).length;
      skipped += (h.skippedDates ?? []).filter((d) => d >= windowStart).length;
    }
    // Days banked from deleted habits, still inside the window — so deleting a
    // habit doesn't drop this element (or, if it was the only one, silently drop
    // the element itself and reweight the blend).
    for (const g of allTagged) {
      for (const c of (g.retainedCredits ?? [])) {
        kept    += (c.keptDays    ?? []).filter((d) => d >= windowStart).length;
        skipped += (c.skippedDays ?? []).filter((d) => d >= windowStart).length;
      }
    }
    if (kept + skipped > 0) consistency = kept / (kept + skipped);
  }

  // --- Blend: weighted average over the PRESENT elements (renormalised) ---
  // Missing elements drop out and the rest re-share the weight, so reflection's
  // relative dominance holds no matter which elements exist. The three
  // behavioural elements have their weight scaled by `confidence`, so they ramp
  // in with evidence instead of snapping on (softens the N/A→present step). At
  // ρ≈0 only reflection is left; at ρ→1 the nominal weights apply.
  const parts: Array<[value: number, weight: number]> = [];
  if (reflection  !== null) parts.push([reflection,  VA_WEIGHTS.reflection]);
  if (actions     !== null) parts.push([actions,     VA_WEIGHTS.actions * confidence]);
  if (health      !== null) parts.push([health,      VA_WEIGHTS.health * confidence]);
  if (consistency !== null) parts.push([consistency, VA_WEIGHTS.consistency * confidence]);

  const wTotal = parts.reduce((s, [, w]) => s + w, 0);
  if (wTotal === 0) return 0; // no reflection and no behavioural confidence yet
  let score = parts.reduce((s, [v, w]) => s + v * w, 0) / wTotal;

  // Behaviour without any reflection can't read as fully aligned.
  if (reflection === null) score = Math.min(score, VA_NO_REFLECTION_CAP);

  return score * 10; // 0–10
}

/* ---------------- GoalsDashboard ---------------- */

/** Streak-weighted importance of a habit in health/consistency math (1–4×). */
function habitStreakWeight(h: Habit): number {
  return Math.min(1 + (h.streak || 0) * 0.2, 4.0);
}

/* ---- Item maturity: adding structure must never LOWER health -------------
 * A brand-new task/habit/sub-goal is neutral — excluded from the pace and
 * consistency math — until it's had a genuine chance to be acted on. Only then
 * does leaving it undone count against you. Completed items always count. This
 * is what makes "adding a goal/task/habit" safe: it can raise health (via
 * engagement) but never drop it just for existing. */

const SUBGOAL_GRACE_DAYS = 7;

/** A habit counts once it has any completion, or once one full recurrence
 * interval has elapsed since it started (its first real chance to be done). */
function habitCountsYet(h: Habit, now: number): boolean {
  if ((h.completions ?? []).length > 0) return true;
  const startMs = h.startDate ? new Date(h.startDate + 'T12:00').getTime() : now;
  return (now - startMs) / 86_400_000 >= naturalIntervalDays(h);
}

/** A sub-goal is neutral to its parent for a short grace after creation, so
 * adding a milestone never dings the parent; after that an ignored one counts. */
function subGoalCountsYet(g: Goal, now: number): boolean {
  if (g.completedAt) return true;
  return (now - (g.createdAt || 0)) / 86_400_000 >= SUBGOAL_GRACE_DAYS;
}

/** An incomplete task weighs on pace only once it's actually overdue —
 * upcoming or undated work is "not due yet", so adding it can't lower health. */
function taskCountsInPace(t: Habit, now: number): boolean {
  if (t.completed) return true;
  if (!t.dueDate) return false;
  return new Date(t.dueDate + 'T23:59:59').getTime() < now;
}

const DAY_MS = 86_400_000;

// Health point values (0–100 scale). Completion > build-out; sub-goal > habit >
// task. Tasks & habits are deliberately light so a goal's health is driven
// mostly by sub-goals (real milestones); a pile of tasks/habits alone stays
// modest. Meant to be tuned.
const BUILD = { sub: 10, habit: 4, task: 2 };
const DONE  = { sub: 40, habitDay: 4, task: 6, taskLate: 3 };
const MISS_HABIT = 1;  // per skipped / missed scheduled habit day — a gentle
                       // ~1-point nudge; missing also forfeits the +4 the day
                       // would have earned, so the real cost is already ~5.
const OVERDUE    = 10; // per open overdue task, scaled by how late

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
function earnedLedger(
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
function computeHealth(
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

export const __test_computeHealth = computeHealth;
export const __test_retainHealthOnDelete = retainHealthOnDelete;
export const __test_dropRetainedCredits = dropRetainedCredits;
export const __test_goalEarnedNet = goalEarnedNet;
export const __test_subGoalScale = subGoalScale;
export const __test_birthCredit = birthCredit;
export const __test_subGoalHalfLife = subGoalHalfLife;
export const __test_toggleHabitCompletion = toggleHabitCompletion;
export const __test_valueAlignmentScore = valueAlignmentScore;
export const __test_isHabitScheduledToday = isHabitScheduledToday;
export const __test_isHabitRelevantToday = isHabitRelevantToday;
export const __test_focusFlagDate = focusFlagDate;
export const __test_isFocusFlagActive = isFocusFlagActive;
export const __test_applySprintFocus = applySprintFocus;
export const __test_computeStreakFromCompletions = computeStreakFromCompletions;
export const __test_skipDayPatch = skipDayPatch;
export const __test_getGraceDays = getGraceDays;
export const __test_isHabitDoneThisPeriod = isHabitDoneThisPeriod;

/**
 * Done = weighted count ratio across sub-goals, habits, and tasks.
 * Sub-goals: weight 5 each — a completed one (completedAt set) counts in
 *   full, an in-progress one credits its own done-ratio.
 * Habits: done at least once in the last 28 days — weighted by streak (1–4×).
 * Tasks: completed (h.completed true) — weight 1 each.
 */
function computeDone(subGoals: Goal[], treeHabits: Habit[], allHabits: Habit[], now: number): number {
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

const HALF_LIFE_BY_HORIZON = { long: 60, short: 14, ongoing: 30 } as const;

/** Earned-point multiplier for a goal with a parent (see above). 1 = no lift. */
const SUBGOAL_SCALE = 1.6;

function subGoalScale(g: Goal): number {
  return g.parentGoalId ? SUBGOAL_SCALE : 1;
}

/** Birth credit a goal is worth the moment it's created (see `computeHealth`). */
const BIRTH_CREDIT = 50;
const SUBGOAL_BIRTH_CREDIT = 75;

function birthCredit(g: Goal): number {
  return g.parentGoalId ? SUBGOAL_BIRTH_CREDIT : BIRTH_CREDIT;
}

/** Decay half-life in days: own horizon for a top-level goal, else the midpoint
 * between its own and its parent's (never faster than its own). */
function subGoalHalfLife(g: Goal, goals: Goal[]): number {
  const own = HALF_LIFE_BY_HORIZON[g.horizon];
  if (!g.parentGoalId) return own;
  const parent = goals.find((p) => p.id === g.parentGoalId);
  if (!parent) return own;
  return Math.max(own, (own + HALF_LIFE_BY_HORIZON[parent.horizon]) / 2);
}

/* ---- Deleting never lowers health ----------------------------------------
 * Health is a tally over the items a goal currently holds, so removing one used
 * to erase its credit retroactively: deleting a finished task or a completed
 * sub-goal made it look like the work had never happened, and the score fell.
 * That punishes tidying up, which is the opposite of what the model is for.
 *
 * Fix: at delete time, measure what the goal's EARNED ledger just lost and bank
 * that number as a dated credit on the goal (`Goal.retainedCredits`). Because
 * the credit decays from the deletion date at the same half-life the deleted
 * items were on, health is not merely held steady at the click — it follows the
 * exact curve it would have followed had the items stayed. The deleted work
 * fades out of the score naturally, as all activity does; it is never revoked.
 *
 * Only DROPS are banked, so this is one-directional: deleting an open overdue
 * task still relieves its penalty and health goes UP, as before. And credit is
 * measured, not itemised, so a cascading goal delete (sub-goals + all their
 * habits and tasks at once) is covered by the same code path. */

/** How long a retained credit is carried before it's dropped as spent. At every
 * half-life in the model (60d max) a year is >6 halvings — under 1.6% of the
 * original — so pruning here is housekeeping, not a visible cliff. */
const RETAINED_CREDIT_TTL_DAYS = 365;

/** Unique tag for one delete action, carried by every credit that delete banks
 * so Undo can remove exactly those and nothing else. */
function deleteBatchRef(): string {
  return uid('del');
}

/** The earned (non-fixed) health points a goal's subtree is currently carrying,
 * kept in the same two buckets `computeHealth` spends them in: `scaled` (the
 * sub-goal/habit ledger, which `subGoalScale` re-bases) and `flat` (the task
 * ledger, which it doesn't). Banking them separately is what keeps a delete
 * neutral — the credit re-enters the score on the same side of the scale the
 * deleted items were earning on.
 * Mirrors the subtree rule used by `vitalityFor` / `stGoalMetrics` /
 * `ongoingGoalMetrics`: the goal itself plus its direct sub-goals. */
function goalEarnedNet(g: Goal, goals: Goal[], habits: Habit[], now: number): { scaled: number; flat: number } {
  const subGoals   = goals.filter((x) => x.parentGoalId === g.id);
  const subtree    = new Set<string>([g.id, ...subGoals.map((x) => x.id)]);
  const treeHabits = habits.filter((h) => subtree.has(h.goalId));
  const { pos, pen, flat } = earnedLedger(subGoals, treeHabits, now, subGoalHalfLife(g, goals));
  return { scaled: pos - pen, flat };
}

/** What ONE goal contributes to value alignment's behavioural elements: its
 * "lived actions" points (VA's own weights and 28-day clock) and its count of
 * judgeable signals for the confidence ramp. Strictly per-goal — its own
 * completion plus the habits/tasks it owns — because that's how
 * `valueAlignmentScore` accumulates them (over tagged goals), unlike health's
 * subtree roll-up. */
function goalActionLedger(
  g: Goal,
  habits: Habit[],
  now: number,
): { actionPoints: number; evidence: number; keptDays: string[]; skippedDays: string[] } {
  const decay = (ms: number) => Math.pow(0.5, Math.max(0, (now - ms) / DAY_MS) / VA_HALF_LIFE_DAYS);
  const dayMs = dateOnlyAtNoonUtc;
  // Consistency runs on a rolling window, so only days still inside it matter.
  const windowStart = toDateStr(new Date(now - VA_WINDOW_DAYS * DAY_MS));
  let actionPoints = 0, evidence = 0;
  const keptDays: string[] = [], skippedDays: string[] = [];
  if (g.completedAt) { actionPoints += VA_ACT.sub * decay(g.completedAt); evidence += 1; }
  for (const h of habits) {
    if (h.goalId !== g.id) continue;
    if (h.kind === 'task') {
      if (h.completed && h.completedAt) actionPoints += VA_ACT.task * decay(h.completedAt);
      if (h.completed || taskCountsInPace(h, now)) evidence += 1;
    } else {
      for (const d of (h.completions  ?? [])) actionPoints += VA_ACT.habitDay * decay(dayMs(d));
      for (const d of (h.skippedDates ?? [])) actionPoints -= VA_ACT.habitDay * decay(dayMs(d));
      for (const d of (h.completions  ?? [])) if (d >= windowStart) keptDays.push(d);
      for (const d of (h.skippedDates ?? [])) if (d >= windowStart) skippedDays.push(d);
      if (habitCountsYet(h, now) || (h.skippedDates?.length ?? 0) > 0) evidence += 1;
    }
  }
  return { actionPoints, evidence, keptDays, skippedDays };
}

/** Multiset difference over habit-day dates: which of `before` a delete removed.
 * A multiset, not a set — two habits can have kept the same calendar day, and
 * consistency counts both. */
function daysLost(before: string[], after: string[]): string[] {
  const remaining = new Map<string, number>();
  for (const d of after) remaining.set(d, (remaining.get(d) ?? 0) + 1);
  const lost: string[] = [];
  for (const d of before) {
    const n = remaining.get(d) ?? 0;
    if (n > 0) remaining.set(d, n - 1);
    else lost.push(d);
  }
  return lost;
}

/**
 * Given the goal/habit lists either side of a delete, return the surviving goals
 * with a retained credit added wherever the delete cost earned points. `ref`
 * tags the batch so `dropRetainedCredits` can reverse it on Undo.
 *
 * Three ledgers are measured, because deleting used to quietly dent all three:
 * goal health's earned points, value alignment's lived-actions points, and the
 * evidence count behind alignment's confidence ramp. Each is banked on its own
 * scale so it decays on the clock that ledger actually uses.
 *
 * Losses are computed from the NET, so a delete that removes both credit and
 * penalty banks only the shortfall — and a delete that is a net relief banks
 * nothing. A DELETED goal's own alignment ledger is attributed to its nearest
 * surviving ancestor (health needs no such step: a parent's subtree tally
 * already covered its sub-goals, so the diff catches it).
 */
function retainHealthOnDelete(
  prevGoals: Goal[],
  prevHabits: Habit[],
  nextGoals: Goal[],
  nextHabits: Habit[],
  ref: string,
  now = Date.now(),
): Goal[] {
  const survives = new Set(nextGoals.map((g) => g.id));
  const prevById = new Map(prevGoals.map((g) => [g.id, g]));

  // Alignment credit for goals that are going away, pushed up to the nearest
  // ancestor that survives (nothing to push to if the whole branch is gone —
  // the value simply loses that structure, and the blend renormalises).
  const inherited = new Map<string, ReturnType<typeof goalActionLedger>>();
  for (const g of prevGoals) {
    if (survives.has(g.id)) continue;
    let anc = g.parentGoalId ? prevById.get(g.parentGoalId) : undefined;
    const seen = new Set<string>([g.id]);
    while (anc && !survives.has(anc.id) && !seen.has(anc.id)) {
      seen.add(anc.id);
      anc = anc.parentGoalId ? prevById.get(anc.parentGoalId) : undefined;
    }
    if (!anc || !survives.has(anc.id)) continue;
    const led = goalActionLedger(g, prevHabits, now);
    const acc = inherited.get(anc.id)
      ?? { actionPoints: 0, evidence: 0, keptDays: [], skippedDays: [] };
    acc.actionPoints += led.actionPoints;
    acc.evidence     += led.evidence;
    acc.keptDays.push(...led.keptDays);
    acc.skippedDays.push(...led.skippedDays);
    inherited.set(anc.id, acc);
  }

  const healthBefore = new Map(prevGoals.map((g) => [g.id, goalEarnedNet(g, prevGoals, prevHabits, now)]));
  const actionBefore = new Map(prevGoals.map((g) => [g.id, goalActionLedger(g, prevHabits, now)]));

  return nextGoals.map((g) => {
    const wasHealth = healthBefore.get(g.id);
    const wasAction = actionBefore.get(g.id);
    if (wasHealth == null || wasAction == null) return g; // new since this delete
    const extra = inherited.get(g.id)
      ?? { actionPoints: 0, evidence: 0, keptDays: [], skippedDays: [] };
    const nowAction = goalActionLedger(g, nextHabits, now);

    const nowHealth   = goalEarnedNet(g, nextGoals, nextHabits, now);
    const points      = wasHealth.scaled - nowHealth.scaled;
    const flatPoints  = wasHealth.flat   - nowHealth.flat;
    const action      = wasAction.actionPoints - nowAction.actionPoints + extra.actionPoints;
    const evidence    = wasAction.evidence     - nowAction.evidence     + extra.evidence;
    const keptDays    = [...daysLost(wasAction.keptDays,    nowAction.keptDays),    ...extra.keptDays];
    const skippedDays = [...daysLost(wasAction.skippedDays, nowAction.skippedDays), ...extra.skippedDays];
    if (points <= 0.005 && flatPoints <= 0.005 && action <= 0.005 && evidence <= 0
        && !keptDays.length && !skippedDays.length) return g; // nothing lost

    const carried = (g.retainedCredits ?? [])
      .filter((c) => (now - c.at) / DAY_MS < RETAINED_CREDIT_TTL_DAYS);
    return {
      ...g,
      retainedCredits: [...carried, {
        at: now,
        points: Math.max(0, points),
        ...(flatPoints > 0.005 ? { flatPoints } : {}),
        ...(action   > 0.005 ? { actionPoints: action } : {}),
        ...(evidence > 0     ? { evidence } : {}),
        ...(keptDays.length    ? { keptDays } : {}),
        ...(skippedDays.length ? { skippedDays } : {}),
        ref,
      }],
    };
  });
}

/** Undo counterpart: strip the credits a single delete batch banked, so
 * restoring the items doesn't leave their points counted twice. */
function dropRetainedCredits(goals: Goal[], ref: string): Goal[] {
  return goals.map((g) => {
    if (!g.retainedCredits?.some((c) => c.ref === ref)) return g;
    const kept = g.retainedCredits.filter((c) => c.ref !== ref);
    return { ...g, retainedCredits: kept.length ? kept : undefined };
  });
}

function vitalityFor(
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

const DOMAIN_COLORS: Record<string, string> = {
  career: '#e8883c',      // orange
  self: '#4eb8e8',        // sky blue
  family: '#72ce6a',      // green
  community: '#a78be8',   // violet
};

const THREAD_PALETTE = [
  '#e8883c', '#4eb8e8', '#72ce6a', '#c8a96a',
  '#a78be8', '#e87a8b', '#4ed8c8', '#e8d44e',
];

function stGoalMetrics(sg: Goal, goals: Goal[], habits: Habit[], focusStrength = 0, graced = true): { time: number; completion: number; health: number } {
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
function ongoingGoalMetrics(og: Goal, goals: Goal[], habits: Habit[], focusStrength = 0, graced = true): { time: number; completion: number; health: number } {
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
function focusStrengthByDomain(topLevelGoals: Goal[]): Map<string, number> {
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
function computeGoalHealthMap(goals: Goal[], habits: Habit[]): Record<string, GoalHealthInfo> {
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


function DashSpider({
  goals: topGoals,
  values,
}: {
  goals: Goal[];
  values: number[];
}) {
  const wrapLabel = (text: string): string[] => {
    if (text.length <= 14) return [text];
    const mid = Math.ceil(text.length / 2);
    const before = text.lastIndexOf(' ', mid);
    const after = text.indexOf(' ', mid);
    const split = before > 0 ? before : after > 0 ? after : -1;
    if (split < 0) return [text];
    return [text.slice(0, split), text.slice(split + 1)];
  };
  const N = topGoals.length;
  if (N < 1) return null;
  const cx = 160, cy = 165, r = 115;

  const pt = (i: number, t: number) => {
    const a = (2 * Math.PI * i) / N - Math.PI / 2;
    return { x: cx + r * t * Math.cos(a), y: cy + r * t * Math.sin(a) };
  };

  const rings = [0.25, 0.5, 0.75, 1];
  const dataPoints = values.map((v, i) => pt(i, Math.max(v, 0.04)));
  const poly = dataPoints.map((p) => `${p.x},${p.y}`).join(' ');

  const labelAnchor = (i: number): 'start' | 'end' | 'middle' => {
    const a = (2 * Math.PI * i) / N - Math.PI / 2;
    const x = Math.cos(a);
    if (x > 0.25) return 'start';
    if (x < -0.25) return 'end';
    return 'middle';
  };

  return (
    <svg viewBox="-80 0 480 350" className="radar-chart">
      {/* Grid rings — always circles so they work for any N */}
      {rings.map((t) => (
        <circle key={t} cx={cx} cy={cy} r={r * t} fill="none" stroke="var(--line)" strokeWidth="1" />
      ))}
      {/* Domain-coloured spokes */}
      {topGoals.map((g, i) => {
        const end   = pt(i, 1);
        const color = DOMAIN_COLORS[g.domainId] ?? 'var(--line)';
        return <line key={i} x1={cx} y1={cy} x2={end.x} y2={end.y}
          stroke={color} strokeWidth="1.5" opacity="0.5" />;
      })}
      {/* Data shape: polygon for N≥3, line for N=2, just dots for N=1 */}
      {N >= 3 && <polygon points={poly} fill="var(--accent)" fillOpacity="0.2" stroke="var(--accent)" strokeWidth="2" />}
      {N === 2 && <line x1={dataPoints[0].x} y1={dataPoints[0].y} x2={dataPoints[1].x} y2={dataPoints[1].y} stroke="var(--accent)" strokeWidth="2" strokeOpacity="0.5" />}
      {dataPoints.map((p, i) => {
        const color = DOMAIN_COLORS[topGoals[i].domainId] ?? 'var(--accent)';
        return <circle key={i} cx={p.x} cy={p.y} r="5" fill={color} />;
      })}
      {/* Labels: goal title only, coloured by domain */}
      {topGoals.map((g, i) => {
        const color = DOMAIN_COLORS[g.domainId] ?? 'var(--muted)';
        const lp    = pt(i, 1.34);
        const anchor = labelAnchor(i);
        const lines = wrapLabel(g.title);
        return (
          <text key={i} x={lp.x} textAnchor={anchor} fontSize="11" fill={color}>
            {lines.map((line, j) => (
              <tspan key={j} x={lp.x} y={lp.y + (j - (lines.length - 1) / 2) * 13}>{line}</tspan>
            ))}
          </text>
        );
      })}
    </svg>
  );
}

function GoalStrip({
  goal,
  metrics,
  domainColor = 'var(--accent)',
  isShort = false,
}: {
  goal: Goal;
  metrics: { time: number; completion: number; health: number };
  domainColor?: string;
  isShort?: boolean;
}) {
  const [showInfo, setShowInfo] = useState(false);
  const countdown  = getGoalCountdown(goal);
  const healthPct  = Math.round(metrics.health * 100);
  return (
    <div className={`goal-strip${isShort ? ' goal-strip--short' : ''}`}>
      <div className="strip-title">{goal.title}</div>
      <div className="strip-row">
        <span className="strip-label">Time</span>
        <div className="strip-track">
          <div className="strip-fill tone-time" style={{ width: `${Math.round(metrics.time * 100)}%` }} />
        </div>
        <span className="strip-pct strip-countdown">{countdown}</span>
      </div>
      <div className="strip-row">
        <span className="strip-label">
          Health
          <button
            className={`health-info${showInfo ? ' active' : ''}`}
            onClick={(e) => { e.stopPropagation(); setShowInfo((v) => !v); }}
            aria-label="Health calculation details"
            style={showInfo ? { borderColor: domainColor, color: domainColor } : {}}
          >i</button>
        </span>
        <div className="strip-track">
          <div className="strip-fill" style={{ width: `${healthPct}%`, background: domainColor }} />
        </div>
        <span className="strip-pct">{healthPct}%</span>
      </div>
      {showInfo && (
        <div className="health-popup">
          <div className="health-popup-row">
            <span className="health-popup-formula">structure · habit consistency · recent throughput · recency</span>
            <span className="health-popup-result" style={{ color: domainColor }}>{healthPct}%</span>
          </div>
          <div className="health-popup-divider" />
          <div className="health-popup-weights">
            <span>Have you built this out? (sub-goals count more than habits, habits more than tasks)</span>
            <span>Are your habits being kept — not missed or skipped?</span>
            <span>Are you completing things lately (not just adding them)?</span>
            <span>Have you touched this recently?</span>
          </div>
          <div className="health-popup-note">
            Blended, then pulled a little toward the weakest of these — one soft spot can't fully hide behind a good average. Overdue dated tasks then scale the whole score down.
            {goal.horizon === 'ongoing' && ' No deadline on this goal, so nothing here is time-pressured — only overdue TASKS (if any) count.'}
          </div>
        </div>
      )}
    </div>
  );
}


function GoalsDashboard({
  domains,
  goals: allGoals,
  habits,
  onClose,
}: {
  domains: Domain[];
  goals: Goal[];
  habits: Habit[];
  onClose: () => void;
}) {
  // Inactive goals (and their sub-goals) drop out of the dashboard entirely.
  const parked = archivedGoalIdSet(allGoals);
  // Achieved goals drop out too. This board is "how are my live goals doing" —
  // a finished goal was still being drawn here with a ticking "N days left"
  // countdown and a decaying health bar, reading exactly like an active goal,
  // while the Align tab hides it by default. Same rule on both surfaces now.
  const goals  = allGoals.filter((g) => !parked.has(g.id) && !g.completedAt);
  const longGoals    = goals.filter((g) => g.horizon === 'long'    && !g.parentGoalId);
  // Short-term includes sub-goals — they get their own strip with a "↳ parent"
  // label, so goals added under a long-term goal still register here.
  const allShort     = goals.filter((g) => g.horizon === 'short');
  const ongoingGoals = goals.filter((g) => g.horizon === 'ongoing');

  // Priority position per domain tapers the focus adjustment (same rule and
  // curve as the Align tab's card highlight — see focusStrengthByDomain).
  const focusLtStrength = focusStrengthByDomain(longGoals);
  const focusStStrength = focusStrengthByDomain(allShort.filter((g) => !g.parentGoalId));
  const focusOgStrength = focusStrengthByDomain(ongoingGoals.filter((g) => !g.parentGoalId));

  const ltMetrics  = new Map(longGoals.map((g) => [g.id, vitalityFor(g, goals, habits, focusLtStrength.get(g.id) ?? 0)] as const));
  const stMetrics  = new Map(allShort.map((g) => [g.id, stGoalMetrics(g, goals, habits, focusStStrength.get(g.id) ?? 0)] as const));
  const ogMetrics  = new Map(ongoingGoals.map((g) => [g.id, ongoingGoalMetrics(g, goals, habits, focusOgStrength.get(g.id) ?? 0)] as const));

  const ltSpiderValues = longGoals.map((g) => ltMetrics.get(g.id)!.health);
  const stSpiderValues = allShort.map((g) => stMetrics.get(g.id)!.health);
  const ogSpiderValues = ongoingGoals.map((g) => ogMetrics.get(g.id)!.health);

  const [activeSlide, setActiveSlide] = useState<0 | 1 | 2>(0);
  const trackRef = useRef<HTMLDivElement>(null);

  const scrollToSlide = (index: 0 | 1 | 2) => {
    trackRef.current?.scrollTo({ left: index * (trackRef.current.clientWidth || 0), behavior: 'smooth' });
    setActiveSlide(index);
  };

  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    const slides = track.querySelectorAll<HTMLElement>('.spider-slide');
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting && entry.intersectionRatio >= 0.5) {
            const idx = Array.from(slides).indexOf(entry.target as HTMLElement);
            if (idx !== -1) setActiveSlide(idx as 0 | 1 | 2);
          }
        });
      },
      { root: track, threshold: 0.5 }
    );
    slides.forEach((s) => observer.observe(s));
    return () => observer.disconnect();
  }, []);

  // Same formula for every horizon now — deadline goals never had a pace/time
  // factor here, so "ongoing" only differs by having no countdown/expiry UI.
  const healthNote = (
    <div className="dash-health-note">
      <div className="dash-health-note-title">How Health is calculated</div>
      <p>Structure · Habit consistency · Recent throughput · Recency — blended with a light weakest-link pull, then scaled down by overdue tasks</p>
      <p>New goals start at 50% and settle to their earned score over the first 14 days.</p>
      <p>Sub-goals are scored on their own smaller scale — their work counts for less on paper than a parent's, so it's weighted up and faded at a rate closer to the parent's horizon.</p>
    </div>
  );

  return (
    <div className="review-panel">
      <div className="review-header">
        <h2>Goals</h2>
        <button className="icon-btn" onClick={onClose}>✕</button>
      </div>

      <div className="spider-pills">
        <button className={`spider-pill${activeSlide === 0 ? ' active' : ''}`} onClick={() => scrollToSlide(0)}>1–12 mo</button>
        <button className={`spider-pill${activeSlide === 1 ? ' active' : ''}`} onClick={() => scrollToSlide(1)}>1–5 yr</button>
        <button className={`spider-pill${activeSlide === 2 ? ' active' : ''}`} onClick={() => scrollToSlide(2)}>Ongoing</button>
      </div>

      <div className="spider-track" ref={trackRef} role="region" aria-label="Goal charts">
        {/* Slide 0: Short-term */}
        <div className="spider-slide">
          {allShort.length > 0
            ? <DashSpider goals={allShort} values={stSpiderValues} />
            : <p className="spider-empty">No short-term goals yet.</p>}
          {domains.map((d) => {
            const dShort = allShort.filter((g) => g.domainId === d.id);
            if (!dShort.length) return null;
            const domainColor = DOMAIN_COLORS[d.id] ?? 'var(--accent)';
            return (
              <div key={d.id} className="dash-domain-section">
                <div className="dash-domain-label" style={{ color: domainColor }}>{d.name}</div>
                {dShort.map((sg) => {
                  const parent = sg.parentGoalId ? goals.find((g) => g.id === sg.parentGoalId) : null;
                  return (
                    <div key={sg.id}>
                      {parent && (
                        <div className="dash-st-parent-label">↳ {parent.title}</div>
                      )}
                      <GoalStrip goal={sg} metrics={stMetrics.get(sg.id)!} domainColor={domainColor} isShort />
                    </div>
                  );
                })}
              </div>
            );
          })}
          {healthNote}
        </div>

        {/* Slide 1: Long-term */}
        <div className="spider-slide">
          {longGoals.length > 0
            ? <DashSpider goals={longGoals} values={ltSpiderValues} />
            : <p className="spider-empty">No long-term goals yet.</p>}
          {domains.map((d) => {
            const dLong = longGoals.filter((g) => g.domainId === d.id);
            if (!dLong.length) return null;
            const domainColor = DOMAIN_COLORS[d.id] ?? 'var(--accent)';
            return (
              <div key={d.id} className="dash-domain-section">
                <div className="dash-domain-label" style={{ color: domainColor }}>{d.name}</div>
                {dLong.map((lg) => (
                  <GoalStrip key={lg.id} goal={lg} metrics={ltMetrics.get(lg.id)!} domainColor={domainColor} />
                ))}
              </div>
            );
          })}
          {healthNote}
        </div>

        {/* Slide 2: Ongoing */}
        <div className="spider-slide">
          {ongoingGoals.length > 0
            ? <DashSpider goals={ongoingGoals} values={ogSpiderValues} />
            : <p className="spider-empty">No ongoing goals yet.</p>}
          {domains.map((d) => {
            const dOng = ongoingGoals.filter((g) => g.domainId === d.id);
            if (!dOng.length) return null;
            const domainColor = DOMAIN_COLORS[d.id] ?? 'var(--accent)';
            return (
              <div key={d.id} className="dash-domain-section">
                <div className="dash-domain-label" style={{ color: domainColor }}>{d.name}</div>
                {dOng.map((og) => {
                  const parent = og.parentGoalId ? goals.find((g) => g.id === og.parentGoalId) : null;
                  return (
                    <div key={og.id}>
                      {parent && (
                        <div className="dash-st-parent-label">↳ {parent.title}</div>
                      )}
                      <GoalStrip goal={og} metrics={ogMetrics.get(og.id)!} domainColor={domainColor} isShort />
                    </div>
                  );
                })}
              </div>
            );
          })}
          {healthNote}
        </div>
      </div>

      <div className="spider-dots">
        <button className={`spider-dot${activeSlide === 0 ? ' active' : ''}`} onClick={() => scrollToSlide(0)} aria-label="Short-term goals chart" />
        <button className={`spider-dot${activeSlide === 1 ? ' active' : ''}`} onClick={() => scrollToSlide(1)} aria-label="Long-term goals chart" />
        <button className={`spider-dot${activeSlide === 2 ? ' active' : ''}`} onClick={() => scrollToSlide(2)} aria-label="Ongoing goals chart" />
      </div>
    </div>
  );
}

/* ---------------- decay helper ---------------- */
/** Exponential-decay weighted average — recent weeks count more (~4-week half-life). */
function decayedAvg(
  domainId: string,
  valueIndex: number,
  valueName: string,
  reflections: ReflectionEntry[],
): number {
  const scored = reflections
    .map((reflection) => ({
      reflection,
      score: reflectionScoreForValue(reflection, domainId, valueIndex, valueName),
    }))
    .filter((x): x is { reflection: ReflectionEntry; score: number } => x.score !== undefined);
  if (!scored.length) return 0;
  const now = Date.now();
  const WEEK_MS = 7 * 86_400_000;
  let wSum = 0, wTotal = 0;
  for (const { reflection: r, score } of scored) {
    const w = Math.exp(-0.17 * Math.max(0, (now - r.date) / WEEK_MS));
    wSum  += score * w;
    wTotal += w;
  }
  return wTotal > 0 ? wSum / wTotal : 0;
}


/* ---------------- RadarChart ---------------- */
function RadarChart({
  domains,
  goals,
  habits,
  reflections,
}: {
  domains: Domain[];
  goals: Goal[];
  habits: Habit[];
  reflections: ReflectionEntry[];
}) {
  const axes = domains.flatMap((d) =>
    d.values.map((v, valueIndex) => ({
      label: v,
      key: reflectionValueKey(d.id, valueIndex),
      color: DOMAIN_COLORS[d.id] ?? 'var(--muted)',
    })),
  );
  const N = axes.length;
  const cx = 160, cy = 155, r = 85;

  const pt = (i: number, t: number) => {
    const angle = (2 * Math.PI * i) / N - Math.PI / 2;
    return { x: cx + r * t * Math.cos(angle), y: cy + r * t * Math.sin(angle) };
  };

  const rings = [0.25, 0.5, 0.75, 1];
  const dataPoints = axes.map((ax) => pt(axes.indexOf(ax), valueAlignmentScore(ax.key, goals, habits, reflections, domains) / 10));
  const poly = dataPoints.map((p) => `${p.x},${p.y}`).join(' ');

  const labelAnchor = (i: number): 'start' | 'end' | 'middle' => {
    const angle = (2 * Math.PI * i) / N - Math.PI / 2;
    const x = Math.cos(angle);
    if (x > 0.3) return 'start';
    if (x < -0.3) return 'end';
    return 'middle';
  };

  return (
    <svg viewBox="-80 0 480 310" className="radar-chart">
      {rings.map((t) => {
        const pts = axes.map((_, i) => pt(i, t));
        const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x},${p.y}`).join(' ') + 'Z';
        return <path key={t} d={d} fill="none" stroke="var(--line)" strokeWidth="1" />;
      })}
      {/* domain-coloured spokes */}
      {axes.map((ax, i) => {
        const end = pt(i, 1);
        return <line key={i} x1={cx} y1={cy} x2={end.x} y2={end.y}
          stroke={ax.color} strokeWidth="1.5" opacity="0.4" />;
      })}
      <polygon points={poly} fill="var(--accent)" fillOpacity="0.15" stroke="var(--accent)" strokeWidth="1.5" />
      {dataPoints.map((p, i) => (
        <circle key={i} cx={p.x} cy={p.y} r="3" fill={axes[i].color} />
      ))}
      {/* labels coloured by domain */}
      {axes.map((ax, i) => {
        const lp = pt(i, 1.50);
        const lines = ax.label.length <= 14 ? [ax.label]
          : (() => {
              const mid = Math.ceil(ax.label.length / 2);
              const before = ax.label.lastIndexOf(' ', mid);
              const after = ax.label.indexOf(' ', mid);
              const split = before > 0 ? before : after > 0 ? after : -1;
              return split < 0 ? [ax.label] : [ax.label.slice(0, split), ax.label.slice(split + 1)];
            })();
        return (
          <text key={i} x={lp.x} textAnchor={labelAnchor(i)} fontSize="10" fill={ax.color} opacity="0.9">
            {lines.map((line, j) => (
              <tspan key={j} x={lp.x} y={lp.y + (j - (lines.length - 1) / 2) * 12}>{line}</tspan>
            ))}
          </text>
        );
      })}
    </svg>
  );
}

const REVIEW_MONTH_NAMES = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

function formatReviewDateFull(ts: number): string {
  const d = new Date(ts);
  return `${REVIEW_MONTH_NAMES[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

function ReviewPanel({
  domains,
  goals,
  habits,
  reflections,
  onReset,
  onClose,
}: {
  domains: Domain[];
  goals: Goal[];
  habits: Habit[];
  reflections: ReflectionEntry[];
  onReset: () => void;
  onClose: () => void;
}) {
  const [confirmReset, setConfirmReset] = useState(false);
  const [logOpen, setLogOpen] = useState(false);
  const [collapsedDomains, setCollapsedDomains] = useState<Set<string>>(new Set());
  /* Values stay grouped by domain; this only reorders the rows INSIDE each
   * group. 'custom' keeps the domain's own value order. */
  const [valueSort, setValueSort] = useState<'custom' | 'desc' | 'asc'>('custom');
  const cycleValueSort = () =>
    setValueSort((v) => (v === 'custom' ? 'desc' : v === 'desc' ? 'asc' : 'custom'));
  const valueSortLabel =
    valueSort === 'desc' ? 'Highest first' : valueSort === 'asc' ? 'Lowest first' : 'Custom order';

  const toggleDomain = (id: string) =>
    setCollapsedDomains((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });

  return (
    <div className="review-panel">
      <div className="review-header">
        <h2>Value Alignment</h2>
        <div className="review-header-actions">
          <button className="icon-btn" onClick={onClose}>✕</button>
        </div>
      </div>

      {reflections.length === 0 ? (
        <p className="review-empty">No reflections yet. Check in on Sunday.</p>
      ) : (
        <>
          {/* Radar chart */}
          <div className="radar-wrap">
            <RadarChart domains={domains} goals={goals} habits={habits} reflections={reflections} />
          </div>

          {/* Domain-grouped value breakdown */}
          <div className="review-values-section">
            <div className="review-sort-bar">
              <button
                className={`review-sort-btn${valueSort === 'custom' ? '' : ' active'}`}
                onClick={cycleValueSort}
                title="Reorder values within each domain"
              >
                <span>{valueSortLabel}</span>
                <span className="review-sort-arrow">
                  {valueSort === 'desc' ? '↓' : valueSort === 'asc' ? '↑' : '↕'}
                </span>
              </button>
            </div>
            {domains.map((d) => {
              const domainColor = DOMAIN_COLORS[d.id] ?? 'var(--accent)';
              const allValueRows = d.values.map((v, valueIndex) => ({
                label: v,
                key: reflectionValueKey(d.id, valueIndex),
                score: valueAlignmentScore(reflectionValueKey(d.id, valueIndex), goals, habits, reflections, domains),
              }));
              if (!allValueRows.length) return null;
              const sortedValueRows =
                valueSort === 'custom'
                  ? allValueRows
                  : [...allValueRows].sort((a, b) =>
                      valueSort === 'desc' ? b.score - a.score : a.score - b.score,
                    );
              const isCollapsed = collapsedDomains.has(d.id);
              const avgScore =
                allValueRows.reduce((sum, { score }) => sum + score, 0) / allValueRows.length;
              const domainPct = Math.round(avgScore * 10);
              return (
                <div key={d.id} className="review-value-domain-group">
                  <button
                    className="review-value-domain-header"
                    style={{ color: domainColor }}
                    onClick={() => toggleDomain(d.id)}
                  >
                    <span>{d.name}</span>
                    <span className="review-domain-right">
                      <span className="review-domain-score">{domainPct}%</span>
                      <span className="review-domain-chevron">{isCollapsed ? '▾' : '▴'}</span>
                    </span>
                  </button>
                  {!isCollapsed && sortedValueRows.map(({ label, key, score }) => {
                    const pct = score / 10;
                    return (
                      <div key={key} className="review-value-row">
                        <div className="review-value-btn">
                          <span className="review-value-name">{label}</span>
                          <div className="review-value-bar-wrap">
                            <div
                              className="review-value-bar"
                              style={{ width: `${Math.round(pct * 100)}%`, background: domainColor }}
                            />
                          </div>
                          <span className="review-value-score">{Math.round(pct * 100)}%</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })}
            <div className="review-decay-note">
              Score 0–100%: reflection 55%, lived actions 25%, goal health 12%, consistency 8%
            </div>
          </div>

          {/* Reflection log */}
          <div className="review-log-section">
            <button
              className="review-log-toggle"
              onClick={() => setLogOpen((v) => !v)}
            >
              <span>Log ({reflections.length})</span>
              <span className="review-log-chevron">{logOpen ? '▴' : '▾'}</span>
            </button>
            {logOpen && (
              <div className="review-log-entries">
                {[...reflections].reverse().map((r, i) => (
                  <div key={i} className="review-log-entry">
                    <div className="review-log-header">
                      <span className="review-log-date">{formatReviewDateFull(r.date)}</span>
                      <span className="review-log-week">Week {r.weekNumber}</span>
                    </div>
                    {domains.map((d) => {
                      const color = DOMAIN_COLORS[d.id] ?? 'var(--accent)';
                      const hasScores = d.values.some((v, valueIndex) =>
                        reflectionScoreForValue(r, d.id, valueIndex, v) != null
                      );
                      if (!hasScores) return null;
                      return (
                        <div key={d.id} className="review-log-domain">
                          <div className="review-log-domain-label" style={{ color }}>{d.name}</div>
                          {d.values.map((v, valueIndex) => {
                            const score = reflectionScoreForValue(r, d.id, valueIndex, v);
                            if (score == null) return null;
                            return (
                              <div key={v} className="review-log-value-row">
                                <span className="review-log-value-name">{v}</span>
                                <div className="review-log-dots">
                                  {[1, 2, 3].map((n) => (
                                    <span
                                      key={n}
                                      className="review-log-dot"
                                      style={{ background: n <= score ? color : 'var(--line)' }}
                                    />
                                  ))}
                                </div>
                                <span className="review-log-score" style={{ color }}>{score}/3</span>
                              </div>
                            );
                          })}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Reset — at very bottom */}
          {reflections.length > 0 && (
            <div className="review-reset-section">
              <button className="review-reset-btn" onClick={() => setConfirmReset(true)}>
                Reset all reflections
              </button>
            </div>
          )}

          {/* Reset warning modal */}
          {confirmReset && (
            <div className="scrim" role="dialog" aria-modal="true" onClick={() => setConfirmReset(false)}>
              <div className="sheet" onClick={(e) => e.stopPropagation()}>
                <div className="reset-warn-icon">⚠</div>
                <h2 style={{ marginBottom: 8 }}>Delete all reflections?</h2>
                <p className="reset-warn-body">
                  This will permanently delete all {reflections.length} weekly reflection{reflections.length !== 1 ? 's' : ''}.
                  Your scores, notes, and history cannot be recovered.
                </p>
                <button
                  className="reset-warn-confirm"
                  onClick={() => { onReset(); setConfirmReset(false); }}
                >
                  Yes, delete everything
                </button>
                <button className="ghost" onClick={() => setConfirmReset(false)}>
                  Cancel
                </button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/* ---------------- helpers ---------------- */
function getISOWeek(d: Date): number {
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
function toDateStr(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * The day after a YYYY-MM-DD string, as YYYY-MM-DD. Used by the reset (↺) pill
 * to dismiss a single missed day WITHOUT logging a completion: advancing the
 * habit's startDate past the oldest frozen day drops that day from the missed
 * set and surfaces the next one (or clears the chip if it was the last).
 */
function dayAfter(dateStr: string): string {
  const d = new Date(dateStr + 'T12:00');
  d.setDate(d.getDate() + 1);
  return toDateStr(d);
}

/** `dateStr` shifted by `n` whole days (noon-anchored to dodge DST edges). */
function addDays(dateStr: string, n: number): string {
  const d = new Date(dateStr + 'T12:00');
  d.setDate(d.getDate() + Math.round(n));
  return toDateStr(d);
}

/** Whole days from `a` to `b` (negative if `b` is earlier). Noon-anchored. */
function daysBetween(a: string, b: string): number {
  return Math.round(
    (new Date(b + 'T12:00').getTime() - new Date(a + 'T12:00').getTime()) / 86_400_000,
  );
}

// ☀ Evening rollover for the today-focus flag. A sun click at/after this hour
// stamps TOMORROW's date, so a task flagged the night before carries through
// the whole next day instead of lapsing at the coming midnight.
const FOCUS_ROLLOVER_HOUR = 17; // 5 PM

/** The date a ☀ click should stamp: today, or tomorrow for evening clicks. */
function focusFlagDate(now: Date = new Date()): string {
  const todayStr = toDateStr(now);
  return now.getHours() >= FOCUS_ROLLOVER_HOUR ? dayAfter(todayStr) : todayStr;
}

/**
 * Whether a task's ☀ flag is live on `todayStr`. A flag is live on its own
 * date, and also the evening before: a tomorrow-dated flag can only come from
 * an evening click, which should light up immediately, not wait for midnight.
 */
function isFocusFlagActive(focusDate: string | undefined, todayStr: string): boolean {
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
function focusDatesEarned(sprintFocusAt: number, now: number): string[] {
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
function bankFocusDays(g: Goal, now: number): Goal {
  if (!g.sprintFocusAt) return g;
  const earned = focusDatesEarned(g.sprintFocusAt, now);
  if (!earned.length) return g;
  const merged = new Set(g.sprintFocusDays ?? []);
  const before = merged.size;
  for (const d of earned) merged.add(d);
  if (merged.size === before) return g;
  return { ...g, sprintFocusDays: [...merged].sort() };
}

function applySprintFocus(goals: Goal[], id: string, now: number = Date.now()): Goal[] {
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
function skipDayPatch(h: Habit, frozenDate: string): Partial<Habit> {
  const rec = h.recurrence ?? 'daily';
  const calendarCadence =
    rec === 'daily' || rec === 'weekdays' || rec === 'specific-days' || rec === 'weekly';
  return {
    ...(calendarCadence ? {} : { startDate: addDays(frozenDate, naturalIntervalDays(h)) }),
    skippedDates: [...(h.skippedDates ?? []), frozenDate],
  };
}

function dateInCurrentPeriod(dateStr: string, h: Habit): boolean {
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

function isHabitDoneThisPeriod(h: Habit): boolean {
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
function nextExpectedDate(h: Habit): string {
  const comps = h.completions ?? [];
  const last = comps.length ? comps.reduce((m, d) => (d > m ? d : m)) : null;
  const fromLast = last ? addDays(last, Math.round(naturalIntervalDays(h))) : null;
  const start = h.startDate ?? null;
  if (fromLast && start) return fromLast > start ? fromLast : start;
  return fromLast ?? start ?? toDateStr(new Date());
}

/** Is this habit actually scheduled to appear today? Cadence-aware. */
function isHabitScheduledToday(h: Habit): boolean {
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
function isHabitRelevantToday(h: Habit): boolean {
  return isHabitScheduledToday(h) || getGraceDays(h).length > 0;
}

/** Roughly how many days between expected completions, by cadence. */
function naturalIntervalDays(h: Habit): number {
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
function daysSinceLastDone(h: Habit): number {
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
function computeStreakFromCompletions(completions: string[], h: Habit): number {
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
function isNeglected(h: Habit): boolean {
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
function getGraceDays(h: Habit): string[] {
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
function toggleHabitCompletion(h: Habit): Habit {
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

/* ---------------- bits ---------------- */
function NavBtn({
  label,
  active,
  onClick,
  icon,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
}) {
  return (
    <button className={active ? 'active' : ''} onClick={onClick}>
      {icon}
      {label}
    </button>
  );
}

function Chevron({ up }: { up: boolean }) {
  return (
    <svg className={`chev${up ? ' up' : ''}`} width="18" height="18" viewBox="0 0 24 24" fill="none">
      <path d="M6 9l6 6 6-6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function Tick() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
      <path d="M5 13l4 4L19 7" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** One-way arrow — marks a one-off task. */
function TaskArrow() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M5 12h13M13 7l5 5-5 5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Two cyclic arrows — marks a repeatable habit. */
function RepeatIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M4 9a8 8 0 0 1 13.7-3.3L20 8" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M20 4v4h-4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M20 15a8 8 0 0 1-13.7 3.3L4 16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M4 20v-4h4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function CalIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 12 12" fill="none" style={{ display: 'inline', verticalAlign: 'middle', marginBottom: '1px' }}>
      <rect x="0.5" y="1.5" width="11" height="10" rx="1.5" stroke="currentColor" strokeWidth="1.2"/>
      <line x1="0.5" y1="4.5" x2="11.5" y2="4.5" stroke="currentColor" strokeWidth="1.2"/>
      <line x1="3.5" y1="0" x2="3.5" y2="3" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round"/>
      <line x1="8.5" y1="0" x2="8.5" y2="3" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round"/>
    </svg>
  );
}

function SunIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="4" stroke="currentColor" strokeWidth="2" />
      <path
        d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"
        stroke="currentColor" strokeWidth="2" strokeLinecap="round"
      />
    </svg>
  );
}

function TargetIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"
         style={{ display: 'inline', verticalAlign: 'middle' }}>
      <circle cx="12" cy="12" r="8" stroke="currentColor" strokeWidth="2" />
      <circle cx="12" cy="12" r="3.2" stroke="currentColor" strokeWidth="2" />
      <circle cx="12" cy="12" r="1" fill="currentColor" />
    </svg>
  );
}

/**
 * Reusable confirmation modal, matching the reset-warning sheet. Click the
 * scrim or Cancel to dismiss; the confirm button runs onConfirm.
 */
function ConfirmDialog({
  title,
  body,
  confirmLabel = 'Delete',
  onConfirm,
  onCancel,
}: {
  title: string;
  body: React.ReactNode;
  confirmLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="scrim" role="dialog" aria-modal="true" onClick={onCancel}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="reset-warn-icon">⚠</div>
        <h2 style={{ marginBottom: 8 }}>{title}</h2>
        <p className="reset-warn-body">{body}</p>
        <button className="reset-warn-confirm" onClick={onConfirm}>{confirmLabel}</button>
        <button className="ghost" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

/** Warning body listing what a goal delete will cascade into. */
function goalDeleteWarning(goalId: string, goals: Goal[], habits: Habit[]): { title: string; body: string } {
  const g = goals.find((x) => x.id === goalId);
  // Whole subtree, matching what the delete actually removes — counting only
  // direct children undercounted a nested branch in the confirm dialog.
  const remove = goalSubtreeIds(goals, goalId);
  const subCount  = remove.size - 1;
  const itemCount = habits.filter((h) => remove.has(h.goalId)).length;
  const extras = [
    subCount  ? `${subCount} sub-goal${subCount !== 1 ? 's' : ''}` : '',
    itemCount ? `${itemCount} task${itemCount !== 1 ? 's' : ''}/habit${itemCount !== 1 ? 's' : ''}` : '',
  ].filter(Boolean).join(' and ');
  return {
    title: 'Delete this goal?',
    body: `“${g?.title ?? 'This goal'}”${extras ? `, along with its ${extras},` : ''} will be permanently deleted. You can undo it right afterward from the toast.`,
  };
}

function PauseLinesIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden="true"
         style={{ display: 'inline', verticalAlign: 'middle' }}>
      <line x1="9" y1="5" x2="9" y2="19" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <line x1="15" y1="5" x2="15" y2="19" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

function PlayIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M8 5.5L18 12L8 18.5V5.5Z" fill="currentColor" />
    </svg>
  );
}

function TrashIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
      <path
        d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}


function IconBase() {
  return (
    <svg className="ico" viewBox="0 0 24 24" fill="none">
      <path d="M12 3l8 5v8l-8 5-8-5V8l8-5z" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
    </svg>
  );
}

function IconAlign() {
  return (
    <svg className="ico" viewBox="0 0 24 24" fill="none">
      <circle cx="12" cy="12" r="8" stroke="currentColor" strokeWidth="2" />
      <circle cx="12" cy="12" r="2.5" fill="currentColor" />
    </svg>
  );
}

function IconCheck() {
  return (
    <svg className="ico" viewBox="0 0 24 24" fill="none">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2" />
      <path d="M8 12l3 3 5-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function IconUser() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5}>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 20c0-4 3.6-7 8-7s8 3 8 7" strokeLinecap="round" />
    </svg>
  );
}

function IconCompass() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5}>
      <circle cx="12" cy="12" r="9" />
      {/* North needle — solid */}
      <path d="M12 6l2.5 6H9.5z" fill="currentColor" stroke="none" />
      {/* South needle — dimmed */}
      <path d="M12 18l-2.5-6h5z" fill="currentColor" stroke="none" opacity="0.3" />
    </svg>
  );
}

function IconDashboard() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5}>
      <rect x="3" y="3" width="8" height="8" rx="1.5" />
      <rect x="13" y="3" width="8" height="8" rx="1.5" />
      <rect x="3" y="13" width="8" height="8" rx="1.5" />
      <rect x="13" y="13" width="8" height="8" rx="1.5" />
    </svg>
  );
}

function IconPortal() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5}>
      <circle cx="12" cy="12" r="9" />
      <path d="M9 15l6-6M10 9h5v5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
