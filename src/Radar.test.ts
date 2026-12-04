import { describe, it, expect } from 'vitest';
import { reviewQueue, sampleOpportunities } from './Radar';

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
});
