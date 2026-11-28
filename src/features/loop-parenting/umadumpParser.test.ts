import { describe, expect, it } from 'vitest';
import { parseVeteranExport } from './umadumpParser';

const rec = (over: Record<string, unknown> = {}) => ({
  viewer_id: 111, owner_viewer_id: 111, trained_chara_id: 7, card_id: 100101, use_type: 0,
  speed: 1200, stamina: 800, power: 900, guts: 400, wiz: 600, rank_score: 15000, rank: 12,
  create_time: '2026-05-01 10:00:00',
  factor_info_array: [{ factor_id: 103, level: 3 }, { factor_id: 3302, level: 2 }],
  win_saddle_id_array: [1, 2],
  succession_chara_array: [
    { position_id: 10, card_id: 100201, rank: 4, factor_info_array: [{ factor_id: 202, level: 2 }], win_saddle_id_array: [], owner_viewer_id: 111 },
    { position_id: 20, card_id: 100301, factor_info_array: [{ factor_id: 303, level: 3 }], win_saddle_id_array: [5], owner_viewer_id: 999 },
    { position_id: 11, card_id: 100401, factor_info_array: [], win_saddle_id_array: [], owner_viewer_id: 111 },
  ],
  ...over,
});

describe('parseVeteranExport', () => {
  it('parses umadump records incl. parents, GPs and foreign owners (no viewer ids stored)', () => {
    const { veterans, skipped } = parseVeteranExport([rec()], 'T');
    expect(skipped).toBe(0);
    const v = veterans[0]!;
    expect(v).toMatchObject({ id: '7', cardId: '100101', factorIds: [103, 3302], winSaddles: [1, 2], rankScore: 15000, lastSeenAt: 'T' });
    expect(v.stats).toEqual({ spd: 1200, sta: 800, pow: 900, gut: 400, wit: 600 });
    expect(v.parents[0]).toEqual({ cardId: '100201', factorIds: [202], winSaddles: [], owner: 'own' });
    expect(v.firstSeenAt).toBe('T');
    expect(v.parents[1]?.owner).toBe('foreign');
    expect(v.grandparents[0]?.cardId).toBe('100401');
    expect(v.grandparents[3]).toBeNull();
    expect(JSON.stringify(v)).not.toContain('111');
  });
  it('accepts the UmaExtractor shape and skips rentals/ghosts', () => {
    const ux = { ...rec({ trained_chara_id: 8 }), factor_info_array: undefined, factor_id_array: [101, 1101] };
    const { veterans, skipped } = parseVeteranExport({ trained_chara_array: [ux, rec({ use_type: 1 }), 'junk'] }, 'T');
    expect(veterans.map((v) => v.factorIds)).toEqual([[101, 1101]]);
    expect(skipped).toBe(2);
  });
});

describe('parseVeteranExport — extra signals', () => {
  it('reads a single-record dump, exported parent ids and own use history', () => {
    const one = rec({
      succession_trained_chara_id_1: 6, succession_trained_chara_id_2: 0,
      succession_history_array: [
        { succession_card_id: 101401, rental_viewer_id: 0 },
        { succession_card_id: 104101, rental_viewer_id: 5555 },
      ],
    });
    const v = parseVeteranExport(one, 'T').veterans[0]!;
    expect(v.parentIds).toEqual(['6', null]);
    expect(v.usedForCardIds).toEqual(['101401']);
    expect(JSON.stringify(v)).not.toContain('5555');
  });
});

describe('parseVeteranExport — owner flag without a viewer id', () => {
  it('treats owner 0 as own and any id as foreign when the export strips viewer ids', () => {
    const r = rec({ viewer_id: undefined, owner_viewer_id: undefined });
    r.succession_chara_array[0]!.owner_viewer_id = 0;
    const v = parseVeteranExport([r], 'T').veterans[0]!;
    expect(v.parents.map((p) => p?.owner)).toEqual(['own', 'foreign']);
  });
});
