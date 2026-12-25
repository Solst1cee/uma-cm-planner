import { describe, expect, it } from 'vitest';
import { availabilityTier } from '@/core/availability';
import { releaseFields, skillReleases, skillSources, type GameCard, type GameData, type GameSkill, type GameUma } from './game-data';

const AS_OF = '2026-12-25';
const OUT = '2026-08-05';
const SOON = '2026-12-27';

describe('releaseFields', () => {
  it('is Global from the release day on', () => {
    expect(releaseFields(OUT, AS_OF)).toEqual({ server: 'global' });
    expect(releaseFields(AS_OF, AS_OF)).toEqual({ server: 'global' });
  });

  it('keeps a coming item hidden until its day, then shows it without another refresh', () => {
    const record = releaseFields(SOON, AS_OF);
    expect(record).toEqual({ server: 'jp', releaseDate: SOON });
    expect(availabilityTier(record, '2026-12-26', '2026-12-26')).toBe('future');
    expect(availabilityTier(record, SOON, SOON)).toBe('now');
  });

  it('gives a held-back item no date, so it never appears by itself', () => {
    const record = releaseFields(undefined, AS_OF);
    expect(record).toEqual({ server: 'jp' });
    expect(availabilityTier(record, '2099-01-01', '2099-01-01')).toBe('future');
  });
});

const uma = (over: Partial<GameUma>): GameUma => ({
  umaId: '100101', charaId: '1001', name: '', title: '', aptitude: [], growth: [], uniques: [], innate: {}, evolved: [], ...over,
});
const card = (over: Partial<GameCard>): GameCard => ({
  id: 30001, name: '', charaName: '', rarity: 3, supportCardType: 1, hintSkills: [], effects: [], ...over,
});
const skill = (id: string, over: Partial<GameSkill> = {}): GameSkill => ({
  id, name: id, description: '', rarity: 1, groupId: 1, versions: [], baseCost: 0, iconId: '1', alternatives: [], ...over,
});
const game = (umas: GameUma[], cards: GameCard[], skills: GameSkill[]): GameData => ({
  manifest: { dataVersion: 'global-mdb-20261225', asOf: AS_OF },
  cms: [],
  umas,
  cards,
  skills: Object.fromEntries(skills.map((s) => [s.id, s])),
});
const releases = (data: GameData, events = {}) => Object.fromEntries(skillReleases(data, skillSources(data, events)));

describe('skillReleases', () => {
  it('dates a skill by its earliest source', () => {
    const data = game(
      [uma({ innate: { '1': 1, '2': 3 }, releasedOn: SOON })],
      [card({ hintSkills: [{ id: 1, level: 1 }], releasedOn: OUT })],
      [skill('1'), skill('2')],
    );
    expect(releases(data)).toEqual({ '1': { server: 'global' }, '2': { server: 'jp', releaseDate: SOON } });
  });

  it('counts card event skills as sources', () => {
    const data = game([], [card({ id: 30001, releasedOn: SOON })], [skill('1')]);
    expect(releases(data, { '30001': { chain_event_skills: [1], random_event_skills: [] } })['1']).toEqual({
      server: 'jp',
      releaseDate: SOON,
    });
  });

  it('releases an inherited unique together with the unique it copies', () => {
    const data = game([uma({ uniques: ['100011'], releasedOn: SOON })], [], [
      skill('100011', { rarity: 5 }),
      skill('900011', { unique_version: { id: 100011 } }),
    ]);
    expect(releases(data)['900011']).toEqual({ server: 'jp', releaseDate: SOON });
  });

  it('releases an evolved skill once both its uma and the evolution are out', () => {
    const data = game(
      [uma({ releasedOn: OUT, evolved: [{ skillId: '1', from: SOON }, { skillId: '2', from: '2026-01-01' }, { skillId: '3' }] })],
      [],
      [skill('1'), skill('2'), skill('3')],
    );
    expect(releases(data)).toEqual({
      '1': { server: 'jp', releaseDate: SOON },
      '2': { server: 'global' },
      '3': { server: 'jp' },
    });
  });

  it('counts a skill with no known source as out', () => {
    expect(releases(game([], [], [skill('1')]))['1']).toEqual({ server: 'global' });
  });
});
