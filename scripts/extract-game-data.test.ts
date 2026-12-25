// @vitest-environment node
/** Runs the extraction on a small in-memory database shaped like the game's master.mdb. */
import type { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { extractGameData } from './extract-game-data';
import { loadSqlite } from './lib/sqlite';

type Value = string | number;
type Row = Record<string, Value>;

/** Creates `table` with the first row's columns. */
function fill(db: DatabaseSync, table: string, rows: Row[]): void {
  const columns = Object.keys(rows[0]!);
  db.exec(`CREATE TABLE ${table} (${columns.map((c) => `"${c}"`).join(', ')})`);
  const insert = db.prepare(`INSERT INTO ${table} VALUES (${columns.map(() => '?').join(', ')})`);
  for (const row of rows) insert.run(...columns.map((c) => row[c]!));
}

const epoch = (iso: string): number => Date.parse(`${iso}T22:00:00Z`) / 1000;
const HELD_BACK = epoch('2099-12-31');

function skillRow(id: number, over: Row = {}): Row {
  const row: Row = { id, rarity: 1, group_id: id, icon_id: 10011, tag_id: '401' };
  for (const alt of [1, 2]) {
    row[`precondition_${alt}`] = '0';
    row[`condition_${alt}`] = alt === 1 ? 'phase==1' : '0';
    row[`float_ability_time_${alt}`] = 30000;
    row[`float_cooldown_time_${alt}`] = 5000000;
    for (const k of [1, 2, 3]) {
      row[`ability_type_${alt}_${k}`] = k === 1 ? 27 : 0;
      row[`float_ability_value_${alt}_${k}`] = 1500;
      row[`target_type_${alt}_${k}`] = 1;
      row[`ability_value_usage_${alt}_${k}`] = 1;
      row[`ability_value_level_usage_${alt}_${k}`] = 1;
    }
  }
  return { ...row, ...over };
}

function cardRow(id: number, over: Row = {}): Row {
  return { id, rarity: 3, support_card_type: 1, command_id: 106, effect_table_id: 1, skill_set_id: 7, start_date: epoch('2026-08-12'), ...over };
}

function masterMdb(): DatabaseSync {
  const db = new (loadSqlite().DatabaseSync)(':memory:');
  const apt = {
    proper_ground_turf: 7, proper_ground_dirt: 1,
    proper_distance_short: 2, proper_distance_mile: 5, proper_distance_middle: 8, proper_distance_long: 7,
    proper_running_style_nige: 1, proper_running_style_senko: 7, proper_running_style_sashi: 6, proper_running_style_oikomi: 5,
  };
  const uma = { chara_id: 1001, available_skill_set_id: 1, talent_speed: 0, talent_stamina: 20, talent_pow: 0, talent_guts: 0, talent_wiz: 10 };
  fill(db, 'card_data', [{ id: 100101, ...uma }, { id: 100102, ...uma }, { id: 9100101, ...uma }]);
  fill(db, 'card_rarity_data', [
    { card_id: 100101, rarity: 2, skill_set: 1, ...apt },
    { card_id: 100101, rarity: 3, skill_set: 2, ...apt },
    { card_id: 100102, rarity: 3, skill_set: 2, ...apt },
  ]);
  fill(db, 'skill_set', [{ id: 1, skill_id1: 10011 }, { id: 2, skill_id1: 100011 }]);
  fill(db, 'available_skill_set', [
    { available_skill_set_id: 1, skill_id: 200012, need_rank: 0 },
    { available_skill_set_id: 1, skill_id: 200011, need_rank: 5 },
  ]);
  fill(db, 'skill_upgrade_description', [
    { card_id: 100101, skill_id: 100101111, start_date: epoch('2026-06-01') },
    { card_id: 100101, skill_id: 100101211, start_date: HELD_BACK },
    { card_id: 100102, skill_id: 100102111, start_date: epoch('2026-12-27') },
  ]);
  fill(db, 'gacha_data', [{ id: 1, start_date: epoch('2025-08-01') }, { id: 2, start_date: epoch('2025-06-26') }]);
  fill(db, 'gacha_available', [{ gacha_id: 1, card_id: 100101, card_type: 1 }, { gacha_id: 2, card_id: 100101, card_type: 1 }]);

  fill(db, 'support_card_data', [
    cardRow(30001),
    cardRow(30002, { support_card_type: 3, command_id: 0, start_date: HELD_BACK }),
  ]);
  const levels = Object.fromEntries([5, 10, 15, 20, 25, 30, 35, 40, 45, 50].map((lv) => [`limit_lv${lv}`, -1]));
  fill(db, 'support_card_effect_table', [{ id: 1, type: 18, init: 30, ...levels, limit_lv50: 40 }]);
  fill(db, 'single_mode_hint_gain', [
    { support_card_id: 30001, hint_id: 7, hint_gain_type: 0, hint_value_1: 200012, hint_value_2: 2 },
    { support_card_id: 30001, hint_id: 7, hint_gain_type: 1, hint_value_1: 1, hint_value_2: 6 },
    { support_card_id: 30001, hint_id: 8, hint_gain_type: 0, hint_value_1: 200011, hint_value_2: 1 },
  ]);
  fill(db, 'support_card_unique_effect', [{ id: 30001, lv: 30, type_0: 8, value_0: 5, idle_mode_sub_rate: 1 }]);

  const skills = [
    skillRow(100011, { rarity: 5 }),
    skillRow(900011),
    skillRow(200011, { rarity: 2, group_id: 20001 }),
    skillRow(200012, { group_id: 20001, condition_2: 'phase==2', precondition_2: 'order==1' }),
    skillRow(210071, { tag_id: '401/803' }),
    skillRow(300011),
  ];
  fill(db, 'skill_data', skills);
  fill(db, 'single_mode_skill_need_point', [{ id: 200011, need_skill_point: 160 }]);

  // The final is one round in three parts; every round runs on the same course.
  const round = (n: number, part: number, day: string): Row => ({ champions_id: 23, round: n, round_detail: part, start_date: epoch(day) });
  fill(db, 'champions_schedule', [{ id: 23, start_date: epoch('2026-12-14'), end_date: epoch('2026-12-24') }]);
  fill(db, 'champions_round_schedule', [
    round(0, 0, '2026-12-14'), round(1, 0, '2026-12-18'), round(2, 0, '2026-12-20'), round(3, 1, '2026-12-22'), round(3, 2, '2026-12-23'),
  ]);
  fill(db, 'champions_race_condition', [0, 1].map((round_id) => ({ champions_id: 23, round_id, race_instance_id: 600027 + round_id, race_condition_id: 1 })));
  fill(db, 'race_instance', [{ id: 600027, race_id: 9 }, { id: 600028, race_id: 9 }]);
  fill(db, 'race', [{ id: 9, course_set: 10504 }]);
  fill(db, 'race_course_set', [{ id: 10504, race_track_id: 10005, distance: 2000, ground: 1, inout: 2, turn: 1 }]);
  fill(db, 'race_condition', [{ id: 1, season: 1, weather: 2, ground: 4 }]);

  const text: Array<[number, number, string]> = [
    [35, 10005, 'Nakayama'], [206, 23, 'Pisces Cup'],
    [5, 100101, '[Special Dreamer]'], [5, 100102, '[Holiday]'], [6, 1001, 'Special Week'],
    [76, 30001, '[Title]'], [77, 30001, 'Daiichi Ruby'], [76, 30002, '[Team]'], [77, 30002, 'Team Sirius'],
    [155, 30001, 'Training Effectiveness '],
    ...skills.flatMap((s): Array<[number, number, string]> => [
      [47, Number(s.id), `Skill ${s.id}`],
      [48, Number(s.id), 'Increase velocity\\nlate-race.'],
    ]),
  ];
  fill(db, 'text_data', text.map(([category, index, value]) => ({ category, index, text: value })));
  return db;
}

describe('extractGameData', () => {
  const db = masterMdb();
  const game = extractGameData(db, '2026-12-25');
  db.close();

  it('stamps the day the file was read', () => {
    expect(game.manifest).toEqual({ dataVersion: 'global-mdb-20261225', asOf: '2026-12-25' });
  });

  it('reads each Champions Meeting with its round dates, course and conditions', () => {
    expect(game.cms).toEqual([
      {
        cmNumber: 23,
        name: 'Pisces Cup',
        start: '2026-12-14',
        round1: '2026-12-18',
        finals: '2026-12-22', // the first of the final's three parts
        end: '2026-12-24',
        courseId: '10504',
        racetrack: 'Nakayama',
        surface: 'turf',
        distance: 2000,
        layout: ['inner', 'right'],
        conditions: { ground: 'heavy', weather: 'cloudy', season: 'spring' },
      },
    ]);
  });

  it('reads playable umas with their aptitudes, growth and skills', () => {
    expect(game.umas.map((u) => u.umaId)).toEqual(['100101', '100102']); // story umas are left out
    expect(game.umas[0]).toEqual({
      umaId: '100101',
      charaId: '1001',
      name: 'Special Week',
      title: '[Special Dreamer]',
      aptitude: ['A', 'G', 'F', 'C', 'S', 'A', 'G', 'A', 'B', 'C'],
      growth: [0, 20, 0, 0, 10],
      uniques: ['10011', '100011'],
      innate: { '200011': 5, '200012': 1 },
      evolved: [{ skillId: '100101111', from: '2026-06-01' }, { skillId: '100101211' }], // the second is held back
      releasedOn: '2025-06-26', // the first of its two banners
    });
  });

  it('dates an uma that never had a banner by its evolved skills', () => {
    expect(game.umas[1]!.releasedOn).toBe('2026-12-27');
  });

  it('reads cards with their type, passives and hint pool', () => {
    expect(game.cards[0]).toEqual({
      id: 30001,
      name: '[Title]',
      charaName: 'Daiichi Ruby',
      rarity: 3,
      supportCardType: 5,
      hintSkills: [{ id: 200012, level: 2 }], // not the stat gain, nor another hint set
      effects: [[18, 30, -1, -1, -1, -1, -1, -1, -1, -1, -1, 40]],
      uniqueEffect: { id: 30001, lv: 30, type_0: 8, value_0: 5, text: 'Training Effectiveness' },
      releasedOn: '2026-08-12',
    });
  });

  it('leaves out the 2099 date of a held-back card', () => {
    expect(game.cards[1]).toMatchObject({ id: 30002, supportCardType: 7 });
    expect(game.cards[1]).not.toHaveProperty('releasedOn');
  });

  it('reads skills with cost, family, conditions and one-line descriptions', () => {
    expect(game.skills['200011']).toMatchObject({ rarity: 2, baseCost: 160, versions: [200012] });
    expect(game.skills['200012']!.description).toBe('Increase velocity late-race.');
    expect(game.skills['200012']!.alternatives.map((a) => [a.precondition, a.condition])).toEqual([
      ['', 'phase==1'],
      ['order==1', 'phase==2'],
    ]);
    expect(game.skills['200012']!.alternatives[0]!.effects).toHaveLength(1);
    expect(game.skills['300011']).toBeUndefined(); // story races only
  });

  it('links an inherited unique to the unique it copies', () => {
    expect(game.skills['900011']!.unique_version).toEqual({ id: 100011 });
    expect(game.skills['200012']).not.toHaveProperty('unique_version');
  });

  it('tags scenario skills, at the strength the engine uses', () => {
    expect(game.skills['210071']).toMatchObject({ scenarioId: 3 });
    expect(game.skills['210071']!.alternatives[0]!.effects[0]!.modifier).toBe(1800);
  });
});
