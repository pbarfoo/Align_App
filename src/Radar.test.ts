import { describe, it, expect } from 'vitest';
import { reviewQueue, sampleOpportunities, opportunityScore } from './Radar';

describe('career opportunity review queue', () => {
  const today = '2026-12-04';
  it('advances after a decision and excludes dismissed and added items', () => {
    const [one, two, three, four] = sampleOpportunities;
    expect(reviewQueue(sampleOpportunities, { [one.id]: 'dismissed', [two.id]: 'added', [three.id]: 'later' }, false, today)[0].id).toBe(four.id);
  });
  it('keeps deferred items separate and allows undo', () => {
    const [one] = sampleOpportunities;
    expect(reviewQueue(sampleOpportunities, { [one.id]: 'later' }, true, today)).toEqual([one]);
    expect(reviewQueue(sampleOpportunities, {}, false, today)[0]).toEqual(one);
  });
  it('excludes expired opportunities from both queues, including deferred', () => {
    const expired = { ...sampleOpportunities[0], deadline: '2026-12-03' };
    expect(reviewQueue([expired], {}, false, today)).toEqual([]);
    expect(reviewQueue([expired], { [expired.id]: 'later' }, true, today)).toEqual([]);
    expect(reviewQueue([{ ...expired, deadline: today }], {}, false, today)).toHaveLength(1);
  });
  it('weights score factors and treats missing or invalid inputs as unscored', () => {
    expect(opportunityScore({ goalFit: 100, strategicValue: 80, feasibility: 50, timing: 0 })).toBe(70);
    expect(opportunityScore(undefined)).toBeUndefined();
    expect(opportunityScore({ goalFit: 120, strategicValue: 80, feasibility: 50, timing: 0 })).toBeUndefined();
  });
  it('sorts highest scores first independently of input order', () => {
    expect(reviewQueue([...sampleOpportunities].reverse(), {}, false, today)[0].id).toBe(sampleOpportunities[0].id);
  });
});
