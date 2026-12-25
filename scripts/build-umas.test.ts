import { describe, expect, it } from 'vitest';
import { buildUmaSkills, buildUmas, stripTitleBrackets } from './build-umas';
import type { GameUma } from './lib/game-data';

const DV = 'global-test';
const AS_OF = '2026-12-25';

const uma = (over: Partial<GameUma>): GameUma => ({
  umaId: '100101',
  charaId: '1001',
  name: 'Special Week',
  title: '[Special Dreamer]',
  aptitude: ['A', 'G', 'F', 'C', 'A', 'A', 'G', 'A', 'A', 'C'],
  growth: [0, 20, 0, 0, 10],
  uniques: ['10011', '100011'],
  innate: { '200332': 1, '200331': 5 },
  evolved: [],
  releasedOn: '2025-06-26',
  ...over,
});
const build = (umas: GameUma[]) => buildUmas({ umas, asOf: AS_OF, dataVersion: DV });

describe('stripTitleBrackets', () => {
  it('strips surrounding brackets and trims inner/outer whitespace', () => {
    expect(stripTitleBrackets('[Special Dreamer]')).toBe('Special Dreamer');
    expect(stripTitleBrackets('[Saintly Jade Cleric ]')).toBe('Saintly Jade Cleric');
    expect(stripTitleBrackets(' [El☆Número 1] ')).toBe('El☆Número 1');
    expect(stripTitleBrackets('No Brackets')).toBe('No Brackets');
  });
});

describe('buildUmas', () => {
  it('maps a released uma to a Global record', () => {
    expect(build([uma({})])).toEqual([
      {
        umaId: '100101',
        charaId: '1001',
        nameEn: 'Special Week',
        server: 'global',
        dataVersion: DV,
        epithet: 'Special Dreamer',
        statGrowth: { spd: 0, sta: 20, pow: 0, gut: 0, wit: 10 },
        baseAptitudes: {
          surface: { turf: 'A', dirt: 'G' },
          distance: { short: 'F', mile: 'C', medium: 'A', long: 'A' },
          strategy: { front: 'G', pace: 'A', late: 'A', end: 'C' },
        },
      },
    ]);
  });

  it('sorts by numeric umaId', () => {
    const ids = build([uma({ umaId: '100102' }), uma({})]).map((u) => u.umaId);
    expect(ids).toEqual(['100101', '100102']);
  });

  it('keeps an uma that is not out yet as a dated preview (P4)', () => {
    expect(build([uma({ releasedOn: '2026-12-27' })])[0]).toMatchObject({ server: 'jp', releaseDate: '2026-12-27' });
  });

  it('enforces charaId = floor(umaId/100) (provenance §5 Parent.umaId convention)', () => {
    expect(() => build([uma({ umaId: '100201' })])).toThrow(/floor\(umaId\/100\)/);
  });

  it('rejects an unknown aptitude grade', () => {
    expect(() => build([uma({ aptitude: ['X'] })])).toThrow(/aptitude/);
  });
});

describe('buildUmaSkills', () => {
  it('takes the full version of the unique and the kit with its levels', () => {
    expect(buildUmaSkills([uma({})])).toEqual({
      '100101': { unique: '100011', innate: { '200332': 1, '200331': 5 } },
    });
  });

  it('rejects an uma with no unique skill', () => {
    expect(() => buildUmaSkills([uma({ uniques: [] })])).toThrow(/no unique skill/);
  });
});
