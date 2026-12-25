/** Champions Meetings from the installed game, as entries for data-overrides/timeline_overrides.json. */
import { distanceClass } from '@/core/simBuild';
import { slug } from '@/core/slug';
import type { TimelineEntry } from '@/core/types';
import type { GameCm } from './game-data';

export function cmTimelineEntry(cm: GameCm, dataVersion: string): TimelineEntry {
  const { ground, weather, season } = cm.conditions;
  const length = distanceClass(cm.distance);
  const course = [length === 'short' ? 'sprint' : length, ...cm.layout].join(', ');
  return {
    id: `cm${cm.cmNumber}-${slug(cm.name)}`,
    type: 'cm',
    title: cm.name,
    dates: { start: cm.start, round1: cm.round1, finals: cm.finals, end: cm.end },
    cm: {
      cmNumber: cm.cmNumber,
      courseId: cm.courseId,
      trackSummary: `${cm.racetrack} ${cm.surface} ${cm.distance}m (${course} · ${ground}/${season}/${weather})`,
      conditions: { ground, weather, season },
    },
    tier: 'official',
    status: 'confirmed',
    source: { kind: 'game', url: '' },
    server: 'global',
    dataVersion,
  };
}

/**
 * What the hand-kept timeline should take over from the game: CMs newer than the
 * latest one it confirms, and recorded CMs whose dates, course or conditions differ.
 */
export function compareCms(
  cms: GameCm[],
  recorded: readonly Partial<TimelineEntry>[],
  dataVersion: string,
): { missing: TimelineEntry[]; different: string[] } {
  const byNumber = new Map(recorded.filter((e) => e.status === 'confirmed').map((e) => [e.cm?.cmNumber, e]));
  const latest = Math.max(0, ...[...byNumber.keys()].map((n) => n ?? 0));
  const entries = cms.map((cm) => cmTimelineEntry(cm, dataVersion));
  const facts = (e: Partial<TimelineEntry>): Array<[string, string | undefined]> => [
    ['start', e.dates?.start],
    ['round1', e.dates?.round1],
    ['finals', e.dates?.finals],
    ['end', e.dates?.end],
    ['courseId', e.cm?.courseId],
    ['ground', e.cm?.conditions?.ground],
    ['weather', e.cm?.conditions?.weather],
    ['season', e.cm?.conditions?.season],
  ];
  return {
    missing: entries.filter((e) => e.cm!.cmNumber! > latest),
    different: entries.flatMap((e) => {
      const mine = byNumber.get(e.cm!.cmNumber);
      if (mine === undefined) return [];
      const own = new Map(facts(mine));
      const changes = facts(e).filter(([key, value]) => own.get(key) !== value);
      return changes.length === 0 ? [] : [`CM${e.cm!.cmNumber} ${e.title}: ${changes.map(([key, value]) => `${key} ${own.get(key) ?? 'none'} → ${value}`).join(', ')}`];
    }),
  };
}
