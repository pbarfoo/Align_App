import { describe, it, expect } from 'vitest';
import { dueSoonQueue, reviewQueue, opportunityScore, radarScore, radarCategoryOptions, filterRadarCategory, radarSwipeDecision, type Opportunity } from './Radar';

const testOpportunities: Opportunity[] = [95, 90, 85, 80].map((portalFit, index) => ({
  id: `opportunity-${index}`,
  title: `Opportunity ${index}`,
  organization: 'Test organization',
  category: 'Career',
  description: '',
  portalFit,
}));

describe('career opportunity review queue', () => {
  const today = '2026-12-04';
  it('shows open deadlines from today through 30 days and puts deferred opportunities at the end', () => {
    const item = (id: string, deadline?: string) => ({ ...testOpportunities[0], id, deadline });
    const items = [
      item('last-day', '2027-01-03'), item('today', today), item('past', '2026-12-03'),
      item('too-late', '2027-01-04'), item('undated'), item('dismissed', today),
      { ...item('applied', today), sourceStage: 'Applied' }, item('deferred', '2026-12-07'),
    ];
    expect(dueSoonQueue(items, { dismissed: { status: 'dismissed' }, deferred: { status: 'later' } }, today).map(o => o.id))
      .toEqual(['today', 'last-day', 'deferred']);
  });
  it('includes upcoming actionable timeline dates and sorts by the date that qualified', () => {
    const first = { ...testOpportunities[0], deadline: '2027-02-01', timeline: [{ label: 'Review begins', date: '2026-12-06' }] };
    const second = { ...testOpportunities[1], deadline: '2026-12-08' };
    const cutoff = { ...testOpportunities[2], timeline: [{ label: 'Submission cutoff', date: '2026-12-09' }] };
    const event = { ...testOpportunities[3], timeline: [{ label: 'Conference', date: today }] };
    expect(dueSoonQueue([event, cutoff, second, first], {}, today, 'date')).toEqual([first, second, cutoff]);
    expect(dueSoonQueue([first], { [first.id]: { status: 'added' } }, today)).toEqual([]);
  });
  it('advances after a decision and excludes dismissed and added items', () => {
    const [one, two, three, four] = testOpportunities;
    expect(reviewQueue(testOpportunities, { [one.id]: { status: 'dismissed' }, [two.id]: { status: 'added' }, [three.id]: { status: 'later' } }, today)[0].id).toBe(four.id);
  });
  it('returns previously deferred cards to the queue and moves a repeat deferral to the end', () => {
    const [one, two, three] = testOpportunities;
    const items = [one, two, three].map(item => ({ ...item, deadline: undefined }));
    const decisions = { [one.id]: { status: 'later' }, [two.id]: { status: 'later', deferredAt: 100 } } as const;
    expect(reviewQueue(items, decisions, today).map(o => o.id)).toEqual([three.id, one.id, two.id]);
    expect(reviewQueue(items, { ...decisions, [one.id]: { status: 'later', deferredAt: 101 } }, today).map(o => o.id))
      .toEqual([three.id, two.id, one.id]);
    expect(reviewQueue(items, { [two.id]: decisions[two.id] }, today)[0].id).toBe(one.id);
  });
  it('excludes expired opportunities from both queues, including deferred', () => {
    const expired = { ...testOpportunities[0], deadline: '2026-12-03' };
    expect(reviewQueue([expired], {}, today)).toEqual([]);
    expect(dueSoonQueue([expired], { [expired.id]: { status: 'later' } }, today)).toEqual([]);
    expect(reviewQueue([{ ...expired, deadline: today }], {}, today)).toHaveLength(1);
  });
  it('weights score factors and treats missing or invalid inputs as unscored', () => {
    expect(opportunityScore({ goalFit: 100, strategicValue: 80, feasibility: 50, timing: 0 })).toBe(70);
    expect(opportunityScore(undefined)).toBeUndefined();
    expect(opportunityScore({ goalFit: 120, strategicValue: 80, feasibility: 50, timing: 0 })).toBeUndefined();
  });
  it('sorts highest scores first independently of input order', () => {
    expect(reviewQueue([...testOpportunities].reverse(), {}, today)[0].id).toBe(testOpportunities[0].id);
  });
  it('sorts both queues by score or deadline, without promoting deferred cards ahead of unreviewed ones', () => {
    const base = testOpportunities[0];
    const unscored = { ...base, id: 'unscored', portalFit: undefined, deadline: today };
    const zero = { ...base, id: 'zero', portalFit: 0, deadline: today };
    const high = { ...base, id: 'high', deadline: '2026-12-09' };
    const tied = { ...high, id: 'tied', deadline: '2026-12-07' };
    const undated = { ...high, id: 'undated', deadline: undefined };
    const items = [unscored, zero, high, tied, undated];
    const decisions = { tied: { status: 'later', deferredAt: 1 } } as const;

    expect(reviewQueue(items, decisions, today, 'score')).toEqual([high, undated, zero, unscored, tied]);
    expect(dueSoonQueue(items, decisions, today, 'score')).toEqual([high, zero, unscored, tied]);
    expect(reviewQueue(items, decisions, today, 'date')).toEqual([zero, unscored, high, undated, tied]);
    expect(dueSoonQueue(items, decisions, today, 'date')).toEqual([zero, unscored, high, tied]);
  });
  it('uses the original added timestamp for cards that have not been deferred', () => {
    const older = { ...testOpportunities[0], addedAt: '2026-12-01T12:00:00Z', deadline: today };
    const newer = { ...testOpportunities[1], addedAt: '2026-12-03T23:00:00-05:00', deadline: '2026-12-07' };
    const undated = { ...testOpportunities[2], deadline: '2026-12-05' };
    const decisions = { [newer.id]: { status: 'later', deferredAt: 1 } } as const;

    expect(reviewQueue([undated, older, newer], decisions, today, 'added')).toEqual([older, undated, newer]);
    expect(dueSoonQueue([older, undated, newer], decisions, today, 'added')).toEqual([older, undated, newer]);
  });
  it('moves a card deferred now behind unreviewed cards for every sort in both queues', () => {
    const base = testOpportunities[0];
    const justDeferred = { ...base, id: 'newest', portalFit: 99, addedAt: '2026-12-04T12:00:00Z', deadline: today };
    const unreviewed = { ...base, id: 'unreviewed', portalFit: 1, addedAt: '2026-12-01T12:00:00Z', deadline: '2026-12-08' };
    const earlierDeferred = { ...base, id: 'earlier', deadline: '2026-12-06' };
    const legacyLater = { ...base, id: 'legacy', deadline: '2026-12-08' };
    const items = [justDeferred, unreviewed, earlierDeferred, legacyLater];
    const decisions = {
      newest: { status: 'later', deferredAt: 20 },
      earlier: { status: 'later', deferredAt: 10 },
      legacy: { status: 'later' },
    } as const;
    for (const sort of ['review', 'added', 'score', 'date'] as const) {
      for (const queue of [reviewQueue, dueSoonQueue]) {
        const sorted = queue(items, decisions, today, sort);
        expect(new Set(sorted.slice(0, 2).map(o => o.id))).toEqual(new Set(['legacy', 'unreviewed']));
        expect(sorted.slice(2).map(o => o.id)).toEqual(['earlier', 'newest']);
      }
    }
  });
  it('preserves imported scores and excludes closed, applied, and expired records from review', () => {
    const open = { ...testOpportunities[0], portalFit: 42, sourceStage: 'Researching' };
    const applied = { ...testOpportunities[1], sourceStage: 'Applied' };
    const closed = { ...testOpportunities[2], sourceStage: 'Closed' };
    const expired = { ...testOpportunities[3], deadline: '2026-12-03' };
    expect(radarScore(open)).toBe(42);
    expect(reviewQueue([open, applied, closed, expired], {}, today)).toEqual([open]);
  });
});

describe('opportunity type filter', () => {
  it('counts types in the current queue and groups case variants', () => {
    const items = [{ ...testOpportunities[0], category: 'Funding' }, { ...testOpportunities[1], category: ' funding ' }, { ...testOpportunities[2], category: 'Academic' }];
    const queue = items.slice(1);
    expect(radarCategoryOptions(items, queue)).toEqual([{ key: 'funding', label: 'Funding', count: 1 }, { key: 'academic', label: 'Conferences & calls', count: 1 }]);
    expect(filterRadarCategory(queue, 'funding')).toEqual([items[1]]);
    expect(filterRadarCategory(queue, null)).toEqual(queue);
  });
});

describe('card swipes and simplified categories', () => {
  it('defers to the right, dismisses to the left, and ignores small or vertical drags', () => {
    expect(radarSwipeDecision(90, 10)).toBe('later');
    expect(radarSwipeDecision(-90, 10)).toBe('dismissed');
    expect(radarSwipeDecision(60, 0)).toBeUndefined();
    expect(radarSwipeDecision(90, 80)).toBeUndefined();
  });
  it('groups detailed live categories without changing opportunities', () => {
    const items = ['Job · Clinical digital learning', 'Job · Documentary post-production', 'Teaching watchlist', 'Grant / funding', 'Award / scholarship', 'Call for proposals', 'Festival / submission', 'Film lab', 'Partnership / client route', 'Community program'].map((category, i) => ({ ...testOpportunities[0], id: String(i), category }));
    expect(radarCategoryOptions(items, items).map(({ key, count }) => [key, count])).toEqual([['jobs', 2], ['teaching', 1], ['funding', 2], ['academic', 1], ['film', 2], ['connections', 1], ['other', 1]]);
    expect(filterRadarCategory(items, 'jobs')).toEqual(items.slice(0, 2));
  });
});
