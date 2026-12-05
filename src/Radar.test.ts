import { describe, it, expect } from 'vitest';
import { dueSoonQueue, reviewQueue, sampleOpportunities, opportunityScore, radarScore } from './Radar';

describe('career opportunity review queue', () => {
  const today = '2026-12-04';
  it('shows open deadlines from today through ten days and puts deferred opportunities at the end', () => {
    const item = (id: string, deadline?: string) => ({ ...sampleOpportunities[0], id, deadline });
    const items = [
      item('last-day', '2026-12-14'), item('today', today), item('past', '2026-12-03'),
      item('too-late', '2026-12-15'), item('undated'), item('dismissed', today),
      { ...item('applied', today), sourceStage: 'Applied' }, item('deferred', '2026-12-07'),
    ];
    expect(dueSoonQueue(items, { dismissed: { status: 'dismissed' }, deferred: { status: 'later' } }, today).map(o => o.id))
      .toEqual(['today', 'last-day', 'deferred']);
  });
  it('advances after a decision and excludes dismissed and added items', () => {
    const [one, two, three, four] = sampleOpportunities;
    expect(reviewQueue(sampleOpportunities, { [one.id]: { status: 'dismissed' }, [two.id]: { status: 'added' }, [three.id]: { status: 'later' } }, today)[0].id).toBe(four.id);
  });
  it('returns previously deferred cards to the queue and moves a repeat deferral to the end', () => {
    const [one, two, three] = sampleOpportunities;
    const items = [one, two, three].map(item => ({ ...item, deadline: undefined }));
    const decisions = { [one.id]: { status: 'later' }, [two.id]: { status: 'later', deferredAt: 100 } } as const;
    expect(reviewQueue(items, decisions, today).map(o => o.id)).toEqual([three.id, one.id, two.id]);
    expect(reviewQueue(items, { ...decisions, [one.id]: { status: 'later', deferredAt: 101 } }, today).map(o => o.id))
      .toEqual([three.id, two.id, one.id]);
    expect(reviewQueue(items, { [two.id]: decisions[two.id] }, today)[0].id).toBe(one.id);
  });
  it('excludes expired opportunities from both queues, including deferred', () => {
    const expired = { ...sampleOpportunities[0], deadline: '2026-12-03' };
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
    expect(reviewQueue([...sampleOpportunities].reverse(), {}, today)[0].id).toBe(sampleOpportunities[0].id);
  });
  it('preserves imported scores and moves closed, applied, and expired records into the archive', () => {
    const open = { ...sampleOpportunities[0], portalFit: 42, sourceStage: 'Researching' };
    const applied = { ...sampleOpportunities[1], sourceStage: 'Applied' };
    const closed = { ...sampleOpportunities[2], sourceStage: 'Closed' };
    const expired = { ...sampleOpportunities[3], deadline: '2026-12-03' };
    expect(radarScore(open)).toBe(42);
    expect(reviewQueue([open, applied, closed, expired], {}, today)).toEqual([open]);
    expect(reviewQueue([open, applied, closed, expired], {}, today, true)).toHaveLength(3);
  });
});
