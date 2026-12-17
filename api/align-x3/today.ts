import { createHash, timingSafeEqual } from 'node:crypto';
import { buildX3Today, floweBatches } from '../../src/x3Today';
import { goalFromRow, habitFromRow, type StaleTask } from '../../src/todayModel';

// The existing model uses local calendar days. This prototype is deliberately
// single-user, configured for one calendar timezone; never mutate this per request.
process.env.TZ = 'America/Toronto';

const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const json = (value: unknown, status = 200, extra: Record<string, string> = {}) =>
  Response.json(value, { status, headers: { ...headers, ...extra } });
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

function authorized(request: Request, expected: string): boolean {
  const auth = request.headers.get('authorization') ?? '';
  const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(auth);
  return !!match && /^[a-f0-9]{64}$/.test(expected) &&
    timingSafeEqual(Buffer.from(digest(match[1]), 'hex'), Buffer.from(expected, 'hex'));
}
function jwtClaims(token: string): Record<string, unknown> | null {
  try { return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')); }
  catch { return null; }
}

/** Bench/preview only. No mutation requests, no service-role API key, no browser session on X3. */
export async function GET(request: Request) {
  if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405, { Allow: 'GET' });
  const env = process.env;
  if (env.VERCEL_ENV === 'production' || env.ALIGN_X3_ENABLED !== '1') {
    return json({ error: 'not_enabled' }, 503);
  }
  if (!authorized(request, env.ALIGN_X3_TOKEN_SHA256 ?? '')) {
    return json({ error: 'unauthorized' }, 401, { 'WWW-Authenticate': 'Bearer' });
  }

  const query = new URL(request.url).searchParams;
  const format = query.get('format') ?? 'json';
  const batchStr = query.get('batch') ?? '1';
  if (!['json', 'flowe'].includes(format) || !/^[1-9][0-9]{0,4}$/.test(batchStr)
      || (format === 'json' && query.has('batch'))) return json({ error: 'bad_query' }, 400);
  const owner = env.ALIGN_X3_OWNER_ID ?? '';
  const key = env.ALIGN_X3_SUPABASE_PUBLIC_KEY ?? '';
  const token = env.ALIGN_X3_OWNER_ACCESS_JWT ?? '';
  const project = env.ALIGN_X3_SUPABASE_URL ?? '';
  const tokenClaims = jwtClaims(token);
  if (!/^[0-9a-f-]{36}$/i.test(owner) ||
      !/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(project) ||
      !(key.startsWith('sb_publishable_') || jwtClaims(key)?.role === 'anon') ||
      tokenClaims?.role !== 'authenticated' || tokenClaims.sub !== owner ||
      Intl.DateTimeFormat().resolvedOptions().timeZone !== 'America/Toronto') {
    return json({ error: 'reader_not_configured' }, 503);
  }

  // Never forward the X3 bearer to Supabase, and never accept a user ID or
  // database destination from the client. The owner JWT is short-lived and
  // stays in the server preview environment. Supabase verifies it and RLS.
  const base = project.replace(/\/$/, '');
  const upstreamHeaders = { apikey: key, Authorization: 'Bearer ' + token };
  const signal = AbortSignal.timeout(12_000);
  const read = (url: string) => fetch(url, { method: 'GET', headers: upstreamHeaders,
    signal, redirect: 'error', cache: 'no-store' });
  async function rows(table: 'goals' | 'habits' | 'stale_tasks', order: string, select: string) {
    const data: Array<Record<string, any>> = [];
    for (let offset = 0; offset <= 5000; offset += 200) {
      const params = new URLSearchParams({ select, user_id: 'eq.' + owner, order,
        limit: '200', offset: String(offset) });
      const response = await read(base + '/rest/v1/' + table + '?' + params);
      if (!response.ok) throw new Error('reader error');
      const part = await response.json();
      if (!Array.isArray(part) || part.length > 200) throw new Error('reader response');
      data.push(...part);
      if (part.length < 200) return data;
    }
    throw new Error('reader exceeds bench capacity');
  }
  try {
    const session = await read(base + '/auth/v1/user');
    if (!session.ok || (await session.json()).id !== owner) return json({ error: 'reader_session_invalid' }, 503);
    const [goals, habits, stale] = await Promise.all([
      rows('goals', 'sort_order.asc.nullslast,created_at.asc,id.asc',
        'id,domain_id,value_indexes,horizon,title,parent_goal_id,created_at,timeframe,completed_at,sort_order,archived_at,sprint_focus_at,sprint_focus_days,retained_credits'),
      rows('habits', 'id.asc',
        'id,goal_id,title,kind,done_today,start_date,recurrence,custom_interval,custom_unit,specific_days,due_date,due_time,focus_date,skipped_dates,completed,completed_at,created_at,completions'),
      rows('stale_tasks', 'id.asc', 'id,title,due_date,goal_title,days_overdue').catch(() => []),
    ]);
    const staleTasks: StaleTask[] = stale.map(row => ({
      id: row.id, title: row.title, dueDate: row.due_date, goalTitle: row.goal_title ?? '',
      daysOverdue: Number(row.days_overdue ?? 0),
    }));
    const snapshot = buildX3Today(goals.map(goalFromRow), habits.map(habitFromRow), staleTasks);
    const revision = digest(JSON.stringify({ date: snapshot.date, sections: snapshot.sections }));
    const tag = '"' + revision + '"';
    if (format === 'json') return json({ ...snapshot, revision }, 200, { ETag: tag });
    const batches = floweBatches(snapshot);
    const batch = Number(batchStr);
    if (batch > 1 && query.get('revision') !== revision) {
      return json({ error: 'snapshot_changed_restart_at_batch_1' }, 409);
    }
    if (batch > batches.length) return json({ error: 'batch_not_found' }, 404);
    return json(batches[batch - 1], 200, { ETag: tag, 'X-Align-Revision': revision,
      'X-Align-Batches': String(batches.length) });
  } catch {
    // No raw errors, personal content, tokens or upstream bodies reach logs/client.
    return json({ error: 'reader_unavailable' }, 502);
  }
}
