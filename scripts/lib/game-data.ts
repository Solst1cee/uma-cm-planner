/**
 * The Global game's own data, as `pnpm data:game` extracts it from the installed
 * client's master.mdb into scripts/borrowed/game/ (gitignored). It is the source
 * for every record that is in the Global game; GameTora's snapshot still supplies
 * the JP-ahead records, card event skills and Japanese names.
 *
 * A record being in the file does not mean it is out: the game ships some items
 * days early and gives held-back ones a date in 2099. `releaseFields` turns the
 * dates into the app's `server` + `releaseDate`.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { RaceConditions } from '@/core/raceConditions';
import type { UniqueEffectRow } from '../build-card-unique-effects';
import { BORROWED_DIR, readJson } from './io';
import type { EventSkillSourcesJson, MasterSkill } from './upstream-types';

export const GAME_DIR = join(BORROWED_DIR, 'game');

export interface GameManifest {
  /** Stamped on every record built from this extract. */
  dataVersion: string;
  /** UTC date of the extraction. Items dated later are not out yet. */
  asOf: string;
}

export interface GameUma {
  umaId: string;
  charaId: string;
  name: string;
  /** Outfit title incl. brackets, e.g. "[Special Dreamer]". */
  title: string;
  /** [turf, dirt, sprint, mile, medium, long, front, pace, late, end]. */
  aptitude: string[];
  /** [speed, stamina, power, guts, wit] growth bonuses in percent. */
  growth: number[];
  /** Unique skill ids from the lowest rarity to the highest; the last is the full version. */
  uniques: string[];
  /** Starting and potential skills: skillId → potential level that unlocks it (1 = from the start). */
  innate: Record<string, number>;
  /** Evolved skills and the UTC date each became available (absent = held back). */
  evolved: Array<{ skillId: string; from?: string }>;
  /** UTC release date; absent when the game has none or holds the item back. */
  releasedOn?: string;
}

export interface GameCard {
  id: number;
  /** Card title incl. brackets, e.g. "[Fire at My Heels]". */
  name: string;
  charaName: string;
  /** 1=R, 2=SR, 3=SSR. */
  rarity: number;
  /** 1..7 = speed/stamina/power/guts/wit/friend/group. */
  supportCardType: number;
  hintSkills: Array<{ id: number; level: number }>;
  /** Passive matrix rows: [effect_type, init, lv5, lv10, …, lv50] (-1 = unspecified). */
  effects: number[][];
  uniqueEffect?: UniqueEffectRow;
  releasedOn?: string;
}

export interface GameSkill extends MasterSkill {
  /** Official EN description. */
  description: string;
  /** Scenario the game tags the skill with (single_mode_scenario.id). */
  scenarioId?: number;
}

/** A Champions Meeting. All dates are UTC. */
export interface GameCm {
  cmNumber: number;
  name: string;
  /** Sign-ups open. */
  start: string;
  round1: string;
  /** The final round opens. */
  finals: string;
  /** The event closes. */
  end: string;
  courseId: string;
  racetrack: string;
  surface: 'turf' | 'dirt';
  distance: number;
  /** Which part of the course and which way it turns, e.g. ["outer", "right"]. */
  layout: string[];
  conditions: RaceConditions;
}

export interface GameData {
  manifest: GameManifest;
  cms: GameCm[];
  umas: GameUma[];
  cards: GameCard[];
  skills: Record<string, GameSkill>;
}

/** Scenario skills, which umalator's skills.json stores at 1.2 times the game's value. */
const SCENARIO_STRENGTH = new Set([
  210011, 210012, 210021, 210022, 210031, 210032, 210041, 210042, 210051, 210052, 210061, 210062,
  210071, 210072, 210081, 210082, 210261, 210262, 210271, 210272, 210281, 210282, 210291,
]);

export function scenarioStrength(skillId: number, modifier: number): number {
  return SCENARIO_STRENGTH.has(skillId) ? Math.round(modifier * 1.2) : modifier;
}

export function readGameData(): GameData {
  const read = <T>(name: string): T => {
    const path = join(GAME_DIR, `${name}.json`);
    if (!existsSync(path)) {
      throw new Error(`${path} is missing. Run \`pnpm data:game\` on a computer with the Global game installed.`);
    }
    return readJson<T>(path);
  };
  return {
    manifest: read('manifest'),
    cms: read('cms'),
    umas: read('umas'),
    cards: read('cards'),
    skills: read('skills'),
  };
}

export type ReleaseFields = { server: 'global' } | { server: 'jp'; releaseDate?: string };

/** Out by `asOf` → Global. Otherwise a preview, carrying its announced date if it has one (P4). */
export function releaseFields(releasedOn: string | undefined, asOf: string): ReleaseFields {
  if (releasedOn === undefined) return { server: 'jp' };
  return releasedOn <= asOf ? { server: 'global' } : { server: 'jp', releaseDate: releasedOn };
}

/** Where each skill comes from: skillId → release date per source (undefined = source held back). */
export function skillSources(
  game: Pick<GameData, 'umas' | 'cards' | 'skills'>,
  eventSources: EventSkillSourcesJson,
): Map<string, Array<string | undefined>> {
  const out = new Map<string, Array<string | undefined>>();
  const add = (skillId: string | number, date: string | undefined): void => {
    const key = String(skillId);
    const dates = out.get(key);
    if (dates) dates.push(date);
    else out.set(key, [date]);
  };
  for (const uma of game.umas) {
    for (const id of [...uma.uniques, ...Object.keys(uma.innate)]) add(id, uma.releasedOn);
    for (const { skillId, from } of uma.evolved) {
      const needsBoth = uma.releasedOn === undefined || from === undefined;
      add(skillId, needsBoth ? undefined : uma.releasedOn! > from! ? uma.releasedOn : from);
    }
  }
  for (const card of game.cards) {
    const events = eventSources[String(card.id)];
    const ids = [
      ...card.hintSkills.map((h) => h.id),
      ...(events?.chain_event_skills ?? []),
      ...(events?.random_event_skills ?? []),
    ];
    for (const id of ids) add(id, card.releasedOn);
  }
  // An inherited unique comes with the unique it copies.
  for (const skill of Object.values(game.skills)) {
    if (skill.unique_version) {
      for (const date of out.get(String(skill.unique_version.id)) ?? []) add(skill.id, date);
    }
  }
  return out;
}

/**
 * Release of every skill in the game: its earliest source. A skill with no known
 * source counts as out, because about 150 long-released skills have none either.
 */
export function skillReleases(
  game: GameData,
  sources: ReadonlyMap<string, ReadonlyArray<string | undefined>>,
): Map<string, ReleaseFields> {
  const out = new Map<string, ReleaseFields>();
  for (const id of Object.keys(game.skills)) {
    const dates = sources.get(id);
    const earliest = dates?.filter((d) => d !== undefined).sort()[0];
    out.set(id, dates === undefined ? { server: 'global' } : releaseFields(earliest, game.manifest.asOf));
  }
  return out;
}
