import { describe, expect, it } from 'vitest';
import { cmTimelineEntry, compareCms } from './game-cms';
import type { GameCm } from './game-data';

const VERSION = 'global-mdb-20261225';
const scorpio: GameCm = {
  cmNumber: 19, name: 'Scorpio Cup',
  start: '2026-09-15', round1: '2026-09-19', finals: '2026-09-23', end: '2026-09-25',
  courseId: '10808', racetrack: 'Kyoto', surface: 'turf', distance: 2200, layout: ['outer', 'right'],
  conditions: { ground: 'firm', weather: 'sunny', season: 'fall' },
};
const capricorn: GameCm = { ...scorpio, cmNumber: 21, name: 'Capricorn Cup', distance: 1200, layout: ['left'] };

describe('cmTimelineEntry', () => {
  it('is a confirmed entry with the game\'s dates, course and conditions', () => {
    expect(cmTimelineEntry(scorpio, VERSION)).toEqual({
      id: 'cm19-scorpio-cup',
      type: 'cm',
      title: 'Scorpio Cup',
      dates: { start: '2026-09-15', round1: '2026-09-19', finals: '2026-09-23', end: '2026-09-25' },
      cm: {
        cmNumber: 19,
        courseId: '10808',
        trackSummary: 'Kyoto turf 2200m (medium, outer, right · firm/fall/sunny)',
        conditions: { ground: 'firm', weather: 'sunny', season: 'fall' },
      },
      tier: 'official',
      status: 'confirmed',
      source: { kind: 'game', url: '' },
      server: 'global',
      dataVersion: VERSION,
    });
  });

  it('calls a short race a sprint, as the rest of the timeline does', () => {
    expect(cmTimelineEntry(capricorn, VERSION).cm!.trackSummary).toContain('1200m (sprint, left ·');
  });
});

describe('compareCms', () => {
  const recorded = cmTimelineEntry(scorpio, VERSION);

  it('offers the CMs after the latest confirmed one', () => {
    const { missing, different } = compareCms([{ ...scorpio, cmNumber: 1 }, scorpio, capricorn], [recorded], VERSION);
    expect(missing.map((e) => e.cm!.cmNumber)).toEqual([21]);
    expect(different).toEqual([]);
  });

  it('offers a CM that is only predicted so far', () => {
    const predicted = { ...recorded, status: 'unconfirmed' as const };
    expect(compareCms([scorpio], [predicted], VERSION).missing).toHaveLength(1);
  });

  it('names what a recorded CM has differently', () => {
    const mine = { ...recorded, dates: { ...recorded.dates, end: '2026-09-29' } };
    expect(compareCms([scorpio], [mine], VERSION).different).toEqual(['CM19 Scorpio Cup: end 2026-09-29 → 2026-09-25']);
  });
});
