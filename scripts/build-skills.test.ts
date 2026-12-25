import { describe, expect, it } from 'vitest';
import { buildSkills } from './build-skills';
import type { GameSkill, ReleaseFields } from './lib/game-data';

const skill = (id: string, over: Partial<GameSkill> = {}): GameSkill => ({
  id,
  name: `Skill ${id}`,
  description: '',
  rarity: 1,
  groupId: 1,
  versions: [],
  baseCost: 100,
  iconId: '10011',
  alternatives: [{ precondition: '', condition: 'phase==1', baseDuration: 30000, effects: [] }],
  ...over,
});

function build(skills: GameSkill[], over: { releases?: Record<string, ReleaseFields>; sourced?: string[] } = {}) {
  return buildSkills({
    game: Object.fromEntries(skills.map((s) => [s.id, s])),
    releases: new Map(skills.map((s) => [s.id, over.releases?.[s.id] ?? { server: 'global' }])),
    sourcedSkillIds: new Set(over.sourced ?? []),
    gametora: [{ id: 200012, jpname: '右回り○' }, { id: 100011, jpname: '固有', gene_version: { id: 900011 } }],
    dataVersion: 'global-mdb-test',
  });
}

describe('buildSkills', () => {
  it('maps a skill in the game to a Global record, with the JP name from GameTora', () => {
    expect(build([skill('200012')])).toEqual([
      {
        skillId: '200012',
        nameEn: 'Skill 200012',
        nameJp: '右回り○',
        baseSpCost: 100,
        rarity: 'white',
        iconId: '10011',
        conditions: 'phase==1',
        server: 'global',
        dataVersion: 'global-mdb-test',
      },
    ]);
  });

  it("gives an inherited unique its parent's JP name", () => {
    const [record] = build([skill('900011', { unique_version: { id: 100011 } })]);
    expect(record).toMatchObject({ rarity: 'inherited_unique', nameJp: '固有' });
  });

  it('keeps a skill that is not out yet as a dated preview', () => {
    const [record] = build([skill('1')], { releases: { '1': { server: 'jp', releaseDate: '2026-12-27' } } });
    expect(record).toMatchObject({ server: 'jp', releaseDate: '2026-12-27' });
  });

  it('tags a scenario skill only when nothing else supplies it', () => {
    const skills = [skill('210071', { scenarioId: 3 }), skill('210072', { scenarioId: 3 })];
    const [exclusive, sourced] = build(skills, { sourced: ['210072'] });
    expect(exclusive!.scenarioId).toBe(3);
    expect(sourced).not.toHaveProperty('scenarioId');
  });
});
