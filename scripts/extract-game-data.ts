/**
 * Refresh the Global umas, support cards and skills from the installed game
 * (docs/data-refresh-runbook.md §0).
 *
 *   pnpm data:game              — the Steam install's master.mdb
 *   pnpm data:game <file.mdb>   — another Global master.mdb
 *
 * The file is plain SQLite. It is only read, from a temporary copy, so the game
 * may be running. Writes scripts/borrowed/game/ and prints what changed;
 * `pnpm data:build` then rebuilds public/data/ from it.
 *
 * The skill queries port jalbarrang/umalator-global scripts/data-extract/
 * extract-skills.ts (GPL-3.0, commit 271be4dc, retrieved 2026-12-25). Run on the
 * June 2026 master.mdb, the port reproduces that project's skills.json exactly.
 */
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { loadSqlite } from './lib/sqlite';
import { writeJsonDeterministic } from './lib/io';
import { GAME_DIR, scenarioStrength, type GameCard, type GameCm, type GameData, type GameSkill, type GameUma } from './lib/game-data';
import { borrowedFilesPresent } from './fetch-borrowed';
import { reportGameData } from './report-game-data';
import type { UniqueEffectRow } from './build-card-unique-effects';

const INSTALLED = join(homedir(), 'AppData/LocalLow/Cygames/Umamusume/master/master.mdb');

/** Story-only umas (91xxxxx) sit above the playable 6-digit ids. */
const PLAYABLE = 'id < 1000000';
/** Skills used only in story races; never obtainable. */
const STORY_SKILLS = new Set([300011, 300021, 300031, 300041, 300051, 300061, 300071, 300081, 300091, 300101]);
/** Items the game holds back carry a date in 2099. */
const HELD_BACK_FROM = '2090';

type Row = Record<string, number>;
const TEXT = { outfitTitle: 5, umaName: 6, skillName: 47, skillDescription: 48, cardTitle: 76, cardName: 77, racetrack: 35, uniqueEffect: 155, cmName: 206 };

export function extractGameData(db: DatabaseSync, asOf: string): GameData {
  const all = <T = Row>(sql: string, ...params: number[]): T[] => db.prepare(sql).all(...params) as T[];
  const text = (category: number): ((id: number) => string) => {
    const rows = all<{ i: number; t: string }>('SELECT "index" AS i, text AS t FROM text_data WHERE category = ?', category);
    const byId = new Map(rows.map((r) => [r.i, r.t]));
    return (id) => {
      const value = byId.get(id);
      if (value === undefined) throw new Error(`master.mdb: no text for id ${id} in category ${category}`);
      return value;
    };
  };
  return {
    manifest: { dataVersion: `global-mdb-${asOf.replaceAll('-', '')}`, asOf },
    cms: extractCms(all, text),
    umas: extractUmas(all, text),
    cards: extractCards(all, text),
    skills: extractSkills(all, text),
  };
}

type Query = <T = Row>(sql: string, ...params: number[]) => T[];
type Text = (category: number) => (id: number) => string;

function utcDate(epochSeconds: number | undefined): string | undefined {
  if (!epochSeconds) return undefined;
  const date = new Date(epochSeconds * 1000).toISOString().slice(0, 10);
  return date >= HELD_BACK_FROM ? undefined : date;
}

function groupBy<K, T>(rows: T[], key: (row: T) => K): Map<K, T[]> {
  const out = new Map<K, T[]>();
  for (const row of rows) out.set(key(row), [...(out.get(key(row)) ?? []), row]);
  return out;
}

const GROUND = ['firm', 'good', 'soft', 'heavy'] as const;
const WEATHER = ['sunny', 'cloudy', 'rainy', 'snowy'] as const;
const SEASON = ['spring', 'summer', 'fall', 'winter'] as const;
const PART_OF_COURSE: Record<number, string[]> = { 1: [], 2: ['inner'], 3: ['outer'], 4: ['outer to inner'] };
const TURN: Record<number, string> = { 1: 'right', 2: 'left', 4: 'straight' };

function extractCms(all: Query, text: Text): GameCm[] {
  const [name, racetrack] = [text(TEXT.cmName), text(TEXT.racetrack)];
  // Round 0 is sign-ups, 3 the final (in three parts: entry, matching, race).
  const rounds = groupBy(all('SELECT * FROM champions_round_schedule ORDER BY start_date'), (r) => r.champions_id!);
  const races = groupBy(
    all(`SELECT DISTINCT c.champions_id, r.course_set, s.race_track_id, s.distance, s.ground AS surface, s.inout, s.turn,
                rc.season, rc.weather, rc.ground
         FROM champions_race_condition c
         JOIN race_instance i ON i.id = c.race_instance_id JOIN race r ON r.id = i.race_id
         JOIN race_course_set s ON s.id = r.course_set JOIN race_condition rc ON rc.id = c.race_condition_id`),
    (r) => r.champions_id!,
  );
  return all('SELECT * FROM champions_schedule ORDER BY id').map((cm) => {
    const id = cm.id!;
    const [race, ...others] = races.get(id) ?? [];
    const opens = (round: number): string | undefined => utcDate(rounds.get(id)?.find((r) => r.round === round)?.start_date);
    const [start, round1, finals, end] = [utcDate(cm.start_date), opens(1), opens(3), utcDate(cm.end_date)];
    if (race === undefined || others.length > 0 || !start || !round1 || !finals || !end) {
      throw new Error(`master.mdb: CM ${id} should have one race and a date for each round`);
    }
    return {
      cmNumber: id,
      name: name(id),
      start,
      round1,
      finals,
      end,
      courseId: String(race.course_set),
      racetrack: racetrack(race.race_track_id!),
      surface: race.surface === 2 ? 'dirt' : 'turf',
      distance: race.distance!,
      layout: [...(PART_OF_COURSE[race.inout!] ?? []), TURN[race.turn!] ?? ''].filter(Boolean),
      conditions: { ground: GROUND[race.ground! - 1]!, weather: WEATHER[race.weather! - 1]!, season: SEASON[race.season! - 1]! },
    };
  });
}

function extractUmas(all: Query, text: Text): GameUma[] {
  const [name, title] = [text(TEXT.umaName), text(TEXT.outfitTitle)];
  const rarities = groupBy(
    all(`SELECT c.*, s.skill_id1 FROM card_rarity_data c JOIN skill_set s ON s.id = c.skill_set ORDER BY c.rarity`),
    (r) => r.card_id!,
  );
  const kits = groupBy(all('SELECT * FROM available_skill_set ORDER BY need_rank, skill_id'), (r) => r.available_skill_set_id!);
  const evolutions = groupBy(all('SELECT card_id, skill_id, start_date FROM skill_upgrade_description ORDER BY skill_id'), (r) => r.card_id!);
  // A uma's release is the start of the first banner it was on.
  const banners = new Map(
    all(`SELECT a.card_id, MIN(g.start_date) AS start FROM gacha_available a
         JOIN gacha_data g ON g.id = a.gacha_id WHERE a.card_type = 1 GROUP BY a.card_id`).map((r) => [r.card_id!, r.start!]),
  );
  return all(`SELECT * FROM card_data WHERE ${PLAYABLE} ORDER BY id`).map((c) => {
    const id = c.id!;
    const forms = rarities.get(id) ?? [];
    const apt = forms.at(-1);
    if (apt === undefined) throw new Error(`master.mdb: uma ${id} has no card_rarity_data`);
    const evolved = evolutions.get(id) ?? [];
    const grade = (column: string): string => {
      const value = 'GFEDCBAS'[apt[column]! - 1];
      if (value === undefined) throw new Error(`master.mdb: uma ${id} has ${column} = ${apt[column]}`);
      return value;
    };
    // Free umas never had a banner; their evolved skills are the only dated rows.
    const releasedOn = utcDate(banners.get(id) ?? evolved[0]?.start_date);
    return {
      umaId: String(id),
      charaId: String(c.chara_id),
      name: name(c.chara_id!),
      title: title(id),
      aptitude: [
        'proper_ground_turf', 'proper_ground_dirt',
        'proper_distance_short', 'proper_distance_mile', 'proper_distance_middle', 'proper_distance_long',
        'proper_running_style_nige', 'proper_running_style_senko', 'proper_running_style_sashi', 'proper_running_style_oikomi',
      ].map(grade),
      growth: [c.talent_speed!, c.talent_stamina!, c.talent_pow!, c.talent_guts!, c.talent_wiz!],
      uniques: [...new Set(forms.map((f) => String(f.skill_id1)))],
      innate: Object.fromEntries(
        (kits.get(c.available_skill_set_id!) ?? []).map((k) => [String(k.skill_id), Math.max(k.need_rank!, 1)]),
      ),
      evolved: evolved.map((e) => {
        const from = utcDate(e.start_date);
        return { skillId: String(e.skill_id), ...(from === undefined ? {} : { from }) };
      }),
      ...(releasedOn === undefined ? {} : { releasedOn }),
    };
  });
}

function cardType(row: Row): number {
  if (row.support_card_type === 2) return 6; // friend
  if (row.support_card_type === 3) return 7; // group
  const type = { 101: 1, 105: 2, 102: 3, 103: 4, 106: 5 }[row.command_id!];
  if (type === undefined) throw new Error(`master.mdb: card ${row.id} has unknown training command ${row.command_id}`);
  return type;
}

function extractCards(all: Query, text: Text): GameCard[] {
  const [title, name, uniqueText] = [text(TEXT.cardTitle), text(TEXT.cardName), text(TEXT.uniqueEffect)];
  const levels = ['init', ...[5, 10, 15, 20, 25, 30, 35, 40, 45, 50].map((lv) => `limit_lv${lv}`)];
  const effects = groupBy(all('SELECT * FROM support_card_effect_table ORDER BY id, type'), (r) => r.id!);
  const hints = groupBy(
    all(`SELECT DISTINCT support_card_id, hint_id, hint_value_1, hint_value_2 FROM single_mode_hint_gain
         WHERE hint_gain_type = 0 ORDER BY hint_value_1`),
    (r) => `${r.support_card_id}/${r.hint_id}`,
  );
  const uniques = new Map<number, UniqueEffectRow>(
    all<Row & UniqueEffectRow>('SELECT * FROM support_card_unique_effect').map((r) => {
      const { idle_mode_sub_rate: _unused, ...row } = r;
      return [r.id, { ...row, text: uniqueText(r.id).trim() }];
    }),
  );
  return all('SELECT * FROM support_card_data ORDER BY id').map((c) => {
    const id = c.id!;
    const releasedOn = utcDate(c.start_date);
    const uniqueEffect = uniques.get(id);
    return {
      id,
      name: title(id),
      charaName: name(id),
      rarity: c.rarity!,
      supportCardType: cardType(c),
      hintSkills: (hints.get(`${id}/${c.skill_set_id}`) ?? []).map((h) => ({ id: h.hint_value_1!, level: h.hint_value_2! })),
      effects: (effects.get(c.effect_table_id!) ?? []).map((e) => [e.type!, ...levels.map((l) => e[l]!)]),
      ...(uniqueEffect === undefined ? {} : { uniqueEffect }),
      ...(releasedOn === undefined ? {} : { releasedOn }),
    };
  });
}

function extractSkills(all: Query, text: Text): Record<string, GameSkill> {
  const [name, description] = [text(TEXT.skillName), text(TEXT.skillDescription)];
  const cost = new Map(all('SELECT id, need_skill_point FROM single_mode_skill_need_point').map((r) => [r.id!, r.need_skill_point!]));
  const rows = all<Row & Record<string, string>>('SELECT * FROM skill_data ORDER BY id').filter((r) => !STORY_SKILLS.has(Number(r.id)));
  const family = groupBy(rows, (r) => Number(r.group_id));
  const rarityById = new Map(rows.map((r) => [Number(r.id), Number(r.rarity)]));

  const skills: Record<string, GameSkill> = {};
  for (const r of rows) {
    const id = Number(r.id);
    const num = (column: string): number => Number(r[column]);
    const effects = (alt: number) =>
      [1, 2, 3]
        .filter((k) => k === 1 || num(`ability_type_${alt}_${k}`) !== 0)
        .map((k) => ({
          type: num(`ability_type_${alt}_${k}`),
          modifier: scenarioStrength(id, num(`float_ability_value_${alt}_${k}`)),
          target: num(`target_type_${alt}_${k}`),
          valueUsage: num(`ability_value_usage_${alt}_${k}`),
          valueLevelUsage: num(`ability_value_level_usage_${alt}_${k}`),
        }));
    const scenarioId = /(?:^|\/)80(\d)(?:\/|$)/.exec(String(r.tag_id))?.[1];
    // An inherited unique copies the unique whose id is 800000 lower.
    const uniqueId = id - 800000;
    skills[id] = {
      id: String(id),
      name: name(id),
      description: description(id).replaceAll('\\n', ' ').replace(/\s+/g, ' ').trim(),
      rarity: num('rarity'),
      groupId: num('group_id'),
      versions: family.get(num('group_id'))!.map((v) => Number(v.id)).filter((v) => v !== id),
      baseCost: cost.get(id) ?? 0,
      iconId: String(r.icon_id),
      alternatives: [1, 2]
        .filter((alt) => alt === 1 || !['', '0'].includes(String(r[`condition_${alt}`] ?? '')))
        .map((alt) => ({
          precondition: r[`precondition_${alt}`] === '0' ? '' : r[`precondition_${alt}`]!,
          condition: r[`condition_${alt}`]!,
          baseDuration: num(`float_ability_time_${alt}`),
          cooldownTime: num(`float_cooldown_time_${alt}`),
          effects: effects(alt),
        })),
      ...(scenarioId === undefined ? {} : { scenarioId: Number(scenarioId) }),
      ...(num('rarity') === 1 && [4, 5].includes(rarityById.get(uniqueId) ?? 0) ? { unique_version: { id: uniqueId } } : {}),
    };
  }
  return skills;
}

function readMaster(source: string): GameData {
  const dir = mkdtempSync(join(tmpdir(), 'uma-mdb-'));
  try {
    const copy = join(dir, 'master.mdb');
    copyFileSync(source, copy);
    const db = new (loadSqlite().DatabaseSync)(copy, { readOnly: true });
    try {
      const check = db.prepare('PRAGMA quick_check').get()?.quick_check;
      if (check !== 'ok') throw new Error(`${source} is damaged or was being updated (${String(check)}). Try again.`);
      return extractGameData(db, new Date().toISOString().slice(0, 10));
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  if (!borrowedFilesPresent()) throw new Error('scripts/borrowed/ is missing inputs. Run `pnpm data:fetch` first.');
  const game = readMaster(process.argv[2] ?? INSTALLED);
  // Before writing: an older or another region's file is refused, and the last good extract stays.
  const report = await reportGameData(game);
  for (const name of ['manifest', 'cms', 'umas', 'cards', 'skills'] as const) {
    writeJsonDeterministic(join(GAME_DIR, `${name}.json`), game[name]);
  }
  console.log(report);
}

if ((process.argv[1] ?? '').replace(/\\/g, '/').endsWith('scripts/extract-game-data.ts')) {
  main().catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  });
}
