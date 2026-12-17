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
  type Principle,
} from './data';
import { supabase } from './supabase';
import { buildTodayView, type GoalHealthInfo, type StaleTask, goalFromRow, habitFromRow, dateOnlyAtNoonUtc, habitCountsYet, taskCountsInPace, DAY_MS, earnedLedger, computeHealth, subGoalScale, birthCredit, subGoalHalfLife, vitalityFor, stGoalMetrics, ongoingGoalMetrics, focusStrengthByDomain, expandGoalSubtrees, goalSubtreeIds, setGoalInactive, inactiveGoalRoots, archivedGoalIdSet, computeGoalHealthMap, getISOWeek, toDateStr, focusFlagDate, isFocusFlagActive, applySprintFocus, skipDayPatch, isHabitDoneThisPeriod, isHabitScheduledToday, isHabitRelevantToday, computeStreakFromCompletions, getGraceDays, toggleHabitCompletion } from './todayModel';
export { habitFromRow, expandGoalSubtrees, goalSubtreeIds, setGoalInactive, inactiveGoalRoots, archivedGoalIdSet } from './todayModel';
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


/** Optional action button rendered inside a toast (e.g. Undo a delete). */
interface ToastAction { label: string; run: () => void; }
/** Show a transient toast. Pass an action to render a button (holds the toast longer). */
type Flash = (msg: string, isError?: boolean, action?: ToastAction) => void;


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
      setRadarItems((data ?? []).map(r => ({ id: r.id, addedAt: r.created_at ?? undefined, title: r.title, organization: r.organization, category: r.category, description: r.description, deadline: r.deadline ?? undefined, source: r.source_url ?? undefined, suggestedGoalId: r.suggested_goal_id ?? undefined, assessment: r.assessment ?? undefined, timeline: Array.isArray(r.timeline) ? r.timeline.filter((t: any) => typeof t?.label === 'string' && typeof t?.date === 'string') : undefined, portalFit: r.portal_fit ?? undefined, sourceStage: r.source_stage ?? undefined, closingNote: r.closing_note ?? undefined, starred: r.starred === true })));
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
  const { goals, habits, goalHealthMap, sprintFocusGoal, sprintFocusItems, today,
    openHabits, openTasks, focusTasks, doneItems, expiredGoals, goalDeadline, daysOverdueOf,
    pinnedOverdue, pinnedDueToday, pinnedTasks, upcomingTasks, habitsToday } =
    buildTodayView(allGoals, allHabits, staleTasks);
  const sprintFocusDomain = sprintFocusGoal
    ? domains.find((d) => d.id === sprintFocusGoal.domainId)
    : undefined;

  const [showDone, setShowDone] = useState(false);
  // Goal pending a delete-confirmation from the triage row (null = closed).
  const [pendingDeleteGoalId, setPendingDeleteGoalId] = useState<string | null>(null);
  // Row whose inline edit form is open (null = none). Same form Align uses.
  const [editingHabitId, setEditingHabitId] = useState<string | null>(null);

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


  const domainOf = (goalId: string) =>
    goals.find((g) => g.id === goalId)?.domainId;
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

      {!hasAnythingToday && doneItems.length === 0 && (
        <div className="today-allclear">Nothing on the list today.</div>
      )}
      {!hasAnythingToday && doneItems.length > 0 && (
        <div className="today-allclear">✦ All done for today. Nice.</div>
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

      <section className="today-section" aria-labelledby="today-upcoming-heading">
        <div className="today-section-head" id="today-upcoming-heading">Next 7 days</div>
        {upcomingTasks.length > 0
          ? upcomingTasks.map((task) => renderRow(task))
          : <div className="today-allclear">No tasks due in the next 7 days.</div>}
      </section>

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
