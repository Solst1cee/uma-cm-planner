/**
 * public/data/umas.json — UmaRecord[] (plan §6 step 4: the parents-entry
 * picker). One record per playable outfit.
 *
 * Every uma in the Global game comes from the game itself (`pnpm data:game`):
 * official EN name and title, aptitudes, growth and release date. GameTora
 * supplies only the JP-ahead ones the game does not have yet.
 *
 * umaId convention (provenance §5): master.mdb card_data id as string, one
 * per playable outfit, charaId = floor(umaId/100) — exactly what the
 * UmaExtractor importer maps `card_id` onto `Parent.umaId`.
 */
import type { Grade, UmaRecord, UmaSkills } from '@/core/types';
import type { Calibration } from '@/core/foresight';
import { releaseFields, type GameUma } from './lib/game-data';
import type { GtCharacterCard } from './lib/upstream-types';
import { projectReleaseDate } from './lib/foresight-build';

const GRADE_SET = new Set(['G', 'F', 'E', 'D', 'C', 'B', 'A', 'S']);

function gradeAt(aptitude: string[] | undefined, index: number, umaId: string): Grade {
  const value = aptitude?.[index];
  if (!GRADE_SET.has(value ?? '')) {
    throw new Error(`umas: outfit ${umaId} has invalid/missing aptitude at index ${index}`);
  }
  return value as Grade;
}

function baseAptitudes(aptitude: string[] | undefined, umaId: string): NonNullable<UmaRecord['baseAptitudes']> {
  return {
    surface: {
      turf: gradeAt(aptitude, 0, umaId),
      dirt: gradeAt(aptitude, 1, umaId),
    },
    distance: {
      short: gradeAt(aptitude, 2, umaId),
      mile: gradeAt(aptitude, 3, umaId),
      medium: gradeAt(aptitude, 4, umaId),
      long: gradeAt(aptitude, 5, umaId),
    },
    strategy: {
      front: gradeAt(aptitude, 6, umaId),
      pace: gradeAt(aptitude, 7, umaId),
      late: gradeAt(aptitude, 8, umaId),
      end: gradeAt(aptitude, 9, umaId),
    },
  };
}

function statGrowth(growth: number[] | undefined, umaId: string): NonNullable<UmaRecord['statGrowth']> {
  if (!growth || growth.length < 5) {
    throw new Error(`umas: outfit ${umaId} has invalid/missing growth bonuses`);
  }
  const [spd = 0, sta = 0, pow = 0, gut = 0, wit = 0] = growth;
  return { spd, sta, pow, gut, wit };
}

/** "[Special Dreamer]" → "Special Dreamer" (also trims stray whitespace, e.g. "[Saintly Jade Cleric ]"). */
export function stripTitleBrackets(title: string): string {
  const trimmed = title.trim();
  const inner =
    trimmed.startsWith('[') && trimmed.endsWith(']') ? trimmed.slice(1, -1) : trimmed;
  return inner.trim();
}

/** Umas in the Global game: `global` once out by `asOf`, else a dated preview (P4). */
export function buildUmas(inputs: { umas: GameUma[]; asOf: string; dataVersion: string }): UmaRecord[] {
  const records = inputs.umas.map((uma): UmaRecord => {
    const { umaId, charaId } = uma;
    // The picker must agree with the importer's Parent.umaId ↔ charaId rule (provenance §5).
    if (String(Math.floor(Number(umaId) / 100)) !== charaId) {
      throw new Error(`umas: outfit ${umaId} belongs to chara ${charaId}, not floor(umaId/100) (provenance §5)`);
    }
    const { server, ...release } = releaseFields(uma.releasedOn, inputs.asOf);
    return {
      umaId,
      charaId,
      nameEn: uma.name,
      server,
      dataVersion: inputs.dataVersion,
      statGrowth: statGrowth(uma.growth, umaId),
      baseAptitudes: baseAptitudes(uma.aptitude, umaId),
      epithet: stripTitleBrackets(uma.title),
      ...release,
    };
  });
  return records.sort((a, b) => Number(a.umaId) - Number(b.umaId));
}

/** public/data/uma_skills.json: each uma's own skills (`UmaSkills`). */
export function buildUmaSkills(umas: GameUma[]): Record<string, UmaSkills> {
  return Object.fromEntries(
    umas.map((uma) => {
      const unique = uma.uniques.at(-1);
      if (unique === undefined) throw new Error(`umas: outfit ${uma.umaId} has no unique skill`);
      return [uma.umaId, { unique, innate: uma.innate }];
    }),
  );
}

/** JP-ahead umas: GameTora's catalog minus the umas in the Global game (server:'jp'). */
export function buildJpUmas(inputs: {
  gametoraChars: GtCharacterCard[];
  gameUmaIds: ReadonlySet<string>;
  cal: Calibration | null;
  dataVersion: string;
}): UmaRecord[] {
  const { gametoraChars, gameUmaIds, cal, dataVersion } = inputs;
  const records: UmaRecord[] = [];
  for (const gt of gametoraChars) {
    const umaId = String(gt.card_id);
    if (gameUmaIds.has(umaId)) continue; // in the Global game → buildUmas
    const charaId = String(Math.floor(gt.card_id / 100));
    const { releaseDate, predicted } = projectReleaseDate(gt.release, gt.release_en, cal);
    const epithet = stripTitleBrackets(gt.title_en_gl ?? gt.title ?? '');
    const rec: UmaRecord = {
      umaId,
      charaId,
      nameEn: gt.name_en ?? `Uma ${umaId}`,
      server: 'jp',
      dataVersion,
      ...(gt.aptitude && gt.stat_bonus
        ? { statGrowth: statGrowth(gt.stat_bonus, umaId), baseAptitudes: baseAptitudes(gt.aptitude, umaId) }
        : {}),
    };
    if (epithet !== '') rec.epithet = epithet;
    if (releaseDate !== undefined) rec.releaseDate = releaseDate;
    if (predicted) rec.releaseDatePredicted = true;
    records.push(rec);
  }
  records.sort((a, b) => Number(a.umaId) - Number(b.umaId));
  return records;
}
