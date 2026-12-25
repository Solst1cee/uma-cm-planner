/**
 * Validates the EMITTED public/data/*.json (run `pnpm data:build` first —
 * the files are git-tracked generated output, so they exist in a checkout).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CmPreset, SkillRecord, SparkRates, SupportCardRecord, TimelineEntry, UmaRecord, UmaSkills } from '@/core/types';
import { PUBLIC_DATA_DIR } from './lib/io';

function readData<T>(name: string): T {
  return JSON.parse(readFileSync(join(PUBLIC_DATA_DIR, name), 'utf8')) as T;
}

/**
 * Records in the Global game are built from the game itself and stamped with the
 * day it was read. All others are JP-ahead previews on the pinned upstream data.
 */
const FROM_GAME = /^global-mdb-\d{8}$/;
const PINNED = 'global-271be4dc';
type Released = { server: string; dataVersion: string; releaseDate?: string; releaseDatePredicted?: boolean };

/** P4 + P3: Global records are out; the rest are dated, and only the game's own dates are certain. */
function expectHonestRelease(records: Released[], idOf: (r: never) => string): void {
  for (const r of records) {
    const id = idOf(r as never);
    if (r.server === 'global') {
      expect(r.dataVersion, id).toMatch(FROM_GAME);
      expect(r.releaseDate, id).toBeUndefined();
    } else if (FROM_GAME.test(r.dataVersion)) {
      // In the game but not out: an announced date after the extraction, or none if held back.
      const asOf = r.dataVersion.slice(-8).replace(/(\d{4})(\d\d)/, '$1-$2-');
      if (r.releaseDate !== undefined) expect(r.releaseDate > asOf, id).toBe(true);
      expect(r.releaseDatePredicted, id).toBeUndefined();
    } else {
      expect(r.dataVersion, id).toBe(PINNED);
      expect(r.releaseDate, id).toMatch(/^\d{4}-\d\d-\d\d$/);
    }
  }
}

const skills = readData<SkillRecord[]>('skills.json');
const cards = readData<SupportCardRecord[]>('support_cards.json');
const sparkRates = readData<SparkRates>('spark_rates.json');
const presets = readData<CmPreset[]>('cm_presets.json');
const umas = readData<UmaRecord[]>('umas.json');
const timeline = readData<{ dataVersion: string; entries: TimelineEntry[] }>('timeline.json');

describe('public/data/skills.json', () => {
  it('covers the Global game plus JP-ahead previews, with honest release dates', () => {
    // As of 2026-12-25; a refresh only adds to these.
    expect(skills.filter((s) => s.server === 'global').length).toBeGreaterThanOrEqual(1010);
    expect(skills.filter((s) => s.server === 'jp').length).toBeGreaterThan(0);
    expectHonestRelease(skills, (s: SkillRecord) => s.skillId);
    // Kits that came out after the upstream feed died (Yukino Bijin, Aston Machan).
    for (const id of ['100291', '900291', '102901111', '100871', '900871']) {
      expect(skills.find((s) => s.skillId === id)?.server, id).toBe('global');
    }
  });

  it('emits JP inherited-unique twins nested under gametora gene_version', () => {
    // gametora nests each inherited unique under its parent unique's
    // gene_version; buildJpSkills emits those as inherited_unique records
    // (id starts with '9', mirroring the Global 9xxxxx convention, though
    // some gametora gene ids run longer than 6 digits) dated like their parent.
    const inherited = skills.filter((s) => s.dataVersion === PINNED && s.rarity === 'inherited_unique');
    expect(inherited.length).toBeGreaterThan(0);
    expect(inherited.every((s) => /^9\d+$/.test(s.skillId))).toBe(true);
    expect(inherited.every((s) => s.baseSpCost === 0)).toBe(true);
  });

  it('links gold skills to their white prereq (Professor of Curvature → Corner Adept ○)', () => {
    const gold = skills.find((s) => s.skillId === '200331');
    expect(gold?.rarity).toBe('gold');
    expect(gold?.prereqSkillId).toBe('200332');
    // every gold with a prereq points at an existing white skill
    const byId = new Map(skills.map((s) => [s.skillId, s]));
    for (const s of skills) {
      if (s.prereqSkillId !== undefined) {
        expect(s.rarity).toBe('gold');
        expect(byId.get(s.prereqSkillId)?.rarity).toBe('white');
      }
    }
  });

  it('carries mutually exclusive skill variant families from upstream versions', () => {
    const rightHandedDemon = skills.find((s) => s.skillId === '200014');
    expect(rightHandedDemon?.variantSkillIds).toEqual(['200011', '200012', '200013']);
    const cornerAdept = skills.find((s) => s.skillId === '200332');
    expect(cornerAdept?.variantSkillIds).toEqual(['200331', '200333']);
  });

  it('classifies rarities incl. inherited uniques (9xxxxx) and uniques (cost 0)', () => {
    // Global only: the JP-ahead ones are not all in the 6-digit 9xxxxx block.
    const inherited = skills.filter((s) => s.server === 'global' && s.rarity === 'inherited_unique');
    expect(inherited.length).toBeGreaterThanOrEqual(118);
    expect(inherited.every((s) => /^9\d{5}$/.test(s.skillId))).toBe(true);
    const uniques = skills.filter((s) => s.rarity === 'unique');
    expect(uniques.length).toBeGreaterThan(0);
    expect(uniques.every((s) => s.baseSpCost === 0)).toBe(true);
  });

  it("tags scenario-exclusive skills with the game's own scenario ids (provenance §3.1)", () => {
    const scenarioOf = (id: string) => skills.find((s) => s.skillId === id)?.scenarioId;
    expect(scenarioOf('210081')).toBe(1); // URA Finale
    expect(scenarioOf('210011')).toBe(2); // Unity Cup
    expect(scenarioOf('210071')).toBe(3); // Grand Live
    expect(scenarioOf('210061')).toBe(4); // Trackblazer
    expect(scenarioOf('210261')).toBe(5); // Grand Masters
  });

  it('has no duplicate skill ids', () => {
    const ids = skills.map((s) => s.skillId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('bakes rebalance annotations: 95 curated (2026-07-01 patch) + uncurated auto-candidates', () => {
    // data-overrides/rebalances.json carries the 2026-07-01 Global patch as
    // hand-curated ver-2 history. The rest come from the AUTO JP-vs-Global
    // condition diff (detectCandidates).
    const annotated = skills.filter((s) => s.rebalance !== undefined);
    const uncurated = annotated.filter((s) => s.rebalance?.uncuratedCandidate === true);
    const curated = annotated.filter((s) => s.rebalance && s.rebalance.versions.length > 1);
    expect(curated).toHaveLength(95);
    expect(uncurated.length).toBeGreaterThan(0);
    expect(annotated).toHaveLength(uncurated.length + curated.length);
    for (const s of uncurated) {
      expect(s.rebalance?.candidateConditions?.jp).not.toBe(s.rebalance?.candidateConditions?.global);
    }
  });
});

describe('public/data/support_cards.json', () => {
  it('covers the Global game plus JP-ahead previews, with honest release dates', () => {
    // As of 2026-12-25; a refresh only adds to these.
    expect(cards.filter((c) => c.server === 'global').length).toBeGreaterThanOrEqual(279);
    expect(cards.filter((c) => c.server === 'jp').length).toBeGreaterThan(0);
    expectHonestRelease(cards, (c: SupportCardRecord) => c.cardId);
    // Out since the upstream feed died (Daiichi Ruby, K.S. Miracle, Tanino Gimlet).
    for (const id of ['30114', '20051', '30145', '10079']) {
      expect(cards.find((c) => c.cardId === id)?.server, id).toBe('global');
    }
  });

  it('keeps cards the game holds back out of Global', () => {
    // 30058-30061 are in the game file with a 2099 date.
    for (const id of ['30058', '30059', '30060', '30061']) {
      const card = cards.find((c) => c.cardId === id);
      expect(card?.server, id).toBe('jp');
      expect(card?.releaseDate, id).toBeUndefined();
    }
  });

  it('carries the 2026-06-11 banner SSRs', () => {
    const elCondor = cards.find((c) => c.cardId === '30102');
    expect(elCondor?.charName).toBe('El Condor Pasa');
    expect(elCondor?.rarity).toBe('SSR');
    expect(elCondor?.type).toBe('guts');
    expect(elCondor?.hintPoolSize).toBe(7);
    expect(elCondor?.skills).toContainEqual({ skillId: '200581', sourceType: 'chain' });
    // perLevel from master.mdb v10006400 under the §9 level-cap rule
    expect(elCondor?.perLevel.map((p) => p.hintLevels)).toEqual([1, 1, 1, 2, 2]);
    expect(cards.find((c) => c.cardId === '30103')?.type).toBe('wit');
    expect(cards.find((c) => c.cardId === '30104')?.type).toBe('stamina');
  });

  it('Kitasan Black 30028 is an SSR speed card with chain skill 200331', () => {
    const kitasan = cards.find((c) => c.cardId === '30028');
    expect(kitasan?.rarity).toBe('SSR');
    expect(kitasan?.type).toBe('speed');
    expect(kitasan?.skills).toContainEqual({ skillId: '200331', sourceType: 'chain' });
    expect(kitasan?.hintPoolSize).toBe(8);
  });

  it('per-LB passives follow the §9 level-cap rule (card 30001 hint frequency 30/33/36/40/40)', () => {
    const card = cards.find((c) => c.cardId === '30001');
    expect(card?.perLevel.map((p) => p.hintFrequency)).toEqual([30, 33, 36, 40, 40]);
    expect(card?.perLevel.map((p) => p.limitBreak)).toEqual([0, 1, 2, 3, 4]);
  });

  it('friend/group date events got re-typed by card_source_overrides.json', () => {
    const tazunaSsr = cards.find((c) => c.cardId === '30021');
    expect(tazunaSsr?.type).toBe('friend');
    expect(tazunaSsr?.skills).toContainEqual({ skillId: '201611', sourceType: 'date_event' });
    const sirius = cards.find((c) => c.cardId === '30081');
    expect(sirius?.type).toBe('group');
    expect(sirius?.skills).toContainEqual({ skillId: '200352', sourceType: 'date_event' });
  });

  it('hintPoolSize equals the count of hint_pool skills on every card', () => {
    for (const card of cards) {
      expect(card.hintPoolSize).toBe(card.skills.filter((s) => s.sourceType === 'hint_pool').length);
    }
  });

  it('event-skill derivation v2 carries chain choices, date events and direct grants (review critical finding)', () => {
    // The 16 entries named by the Phase 1 review + the sg grants decision +
    // one extra chain choice surfaced by the recompute (30011). Sources:
    // Tachyons-lab pin 2ce0c8fe (provenance §4.1), cross-checked against
    // GameTora live by the review (2026-06-12).
    const expected: Array<[cardId: string, skillId: string, sourceType: string]> = [
      ['30010', '200581', 'chain'], // Speed Star (chain finale choice)
      ['30010', '200582', 'chain'],
      ['30018', '200361', 'chain'], // Beeline Burst
      ['30018', '200362', 'chain'],
      ['30040', '201261', 'chain'], // Sixth Sense
      ['30040', '201262', 'chain'],
      ['30011', '201282', 'chain'], // Ines Fujin finale choice (recompute bonus)
      ['30021', '200431', 'date_event'], // Concentration
      ['30021', '200432', 'date_event'],
      ['30036', '200371', 'date_event'], // Rushing Gale!
      ['30080', '202031', 'date_event'], // Nothing Ventured
      ['30081', '202032', 'date_event'], // Risky Business
      ['30081', '200292', 'date_event'],
      ['30081', '202061', 'date_event'], // Best in Japan
      ['10021', '200432', 'date_event'],
      ['10022', '200831', 'date_event'],
      ['10060', '200372', 'date_event'],
      ['20021', '200831', 'date_event'],
      // sg direct grants — included by decision (provenance §4.1): real
      // obtainable skills, classified by their containing event category.
      ['10074', '200283', 'random_event'], // Wallflower
      ['10074', '200353', 'random_event'], // Corner Recovery ×
      ['10074', '200521', 'random_event'], // Running Idle
      ['30080', '200283', 'random_event'],
      ['30080', '200353', 'random_event'],
      ['30080', '200521', 'random_event'],
      ['30042', '200521', 'chain'], // Bamboo Memory chain grant
    ];
    for (const [cardId, skillId, sourceType] of expected) {
      const card = cards.find((c) => c.cardId === cardId);
      expect(
        card?.skills.some((s) => s.skillId === skillId && s.sourceType === sourceType),
        `card ${cardId} should source skill ${skillId} as ${sourceType}`,
      ).toBe(true);
    }
  });

  it('hint_pool entries carry hintLevels (hint_value_2); event entries never do', () => {
    for (const card of cards) {
      for (const skill of card.skills) {
        if (skill.sourceType === 'hint_pool') {
          expect(skill.hintLevels, `card ${card.cardId} hint ${skill.skillId}`).toBeGreaterThanOrEqual(1);
        } else {
          expect(skill.hintLevels, `card ${card.cardId} event ${skill.skillId}`).toBeUndefined();
        }
      }
    }
    // Current pin: every Global pool hint grants exactly 1 level (verified
    // against both Tachyons-lab hints_table and master.mdb hint_value_2,
    // 1282 rows, 2026-06-12).
    const kitasan = cards.find((c) => c.cardId === '30028');
    const pool = kitasan?.skills.filter((s) => s.sourceType === 'hint_pool') ?? [];
    expect(pool).toHaveLength(8);
    expect(pool.every((s) => s.hintLevels === 1)).toBe(true);
  });

  it('every card skill id refers to a released Global skill', () => {
    const skillIds = new Set(skills.map((s) => s.skillId));
    for (const card of cards) {
      for (const skill of card.skills) {
        expect(skillIds.has(skill.skillId), `card ${card.cardId} skill ${skill.skillId}`).toBe(true);
      }
    }
  });
});

describe('public/data/spark_rates.json', () => {
  it('deep-equals the docs/mechanics-notes.md verified values', () => {
    expect(sparkRates).toEqual({
      baseProcPctByStars: {
        blue: [70, 80, 90], // §2
        pink: [1, 3, 5],
        green: [5, 10, 15],
        whiteSkill: [3, 6, 9],
        whiteRace: [1, 2, 3],
        whiteScenario: [3, 6, 9],
      },
      inspirationEvents: 2, // §1
      affinityScaling: 'per_member_multiplicative_pct', // §3 (§4: no flat gp multiplier)
      pink: {
        careerStartStepThresholds: [1, 4, 7, 10], // §5
        careerStartMaxSteps: 4,
        careerStartCap: 'A',
        sToSRequiresInRunProcAtA: true,
      },
      blueCareerStartByStars: [5, 12, 21], // §6
      blueInRunRollRange: { 1: [1, 10], 2: [1, 16], 3: [1, 28] }, // §6 provisional
      blueInRunRollRangeProvisional: true,
      hintDiscountCumulativePct: [10, 20, 30, 35, 40], // §7
      fastLearnerMultiplier: 0.9, // §7
      dataVersion: 'global-2026-06',
    } satisfies SparkRates);
  });
});

describe('public/data/umas.json', () => {
  it('covers the Global game plus JP-ahead previews, with honest release dates', () => {
    // As of 2026-12-25; a refresh only adds to these.
    const globalUmas = umas.filter((u) => u.server === 'global');
    expect(globalUmas.length).toBeGreaterThanOrEqual(120);
    expect(umas.length).toBeGreaterThan(globalUmas.length);
    expectHonestRelease(umas, (u: UmaRecord) => u.umaId);
    // Out since the upstream feed died (Yukino Bijin, Agnes Digital's Halloween outfit).
    for (const id of ['102901', '101902']) expect(umas.find((u) => u.umaId === id)?.server, id).toBe('global');
    // Silence Suzuka's second outfit is still JP-only.
    expect(umas.find((u) => u.umaId === '100202')).toMatchObject({ server: 'jp', releaseDatePredicted: true });
  });

  it('Special Week 100101 carries the official EN name + epithet', () => {
    const spe = umas.find((u) => u.umaId === '100101');
    expect(spe).toBeDefined();
    expect(spe?.charaId).toBe('1001');
    expect(spe?.nameEn).toBe('Special Week');
    expect(spe?.epithet).toBe('Special Dreamer');
    expect(spe?.statGrowth).toEqual({ spd: 0, sta: 20, pow: 0, gut: 0, wit: 10 });
    expect(spe?.baseAptitudes).toEqual({
      surface: { turf: 'A', dirt: 'G' },
      distance: { short: 'F', mile: 'C', medium: 'A', long: 'A' },
      strategy: { front: 'G', pace: 'A', late: 'A', end: 'C' },
    });
  });

  it('uses official EN names where GameTora house style differs (T.M. Opera O, provenance §3 EN-names row)', () => {
    expect(umas.find((u) => u.umaId === '101501')?.nameEn).toBe('T.M. Opera O');
  });

  it('follows the Parent.umaId convention: 6-digit card_data id, charaId = floor(umaId/100) (provenance §5)', () => {
    for (const u of umas) {
      expect(u.umaId, `umaId ${u.umaId}`).toMatch(/^\d{6}$/);
      expect(u.charaId, `umaId ${u.umaId}`).toBe(String(Math.floor(Number(u.umaId) / 100)));
      expect(u.nameEn.length, `umaId ${u.umaId}`).toBeGreaterThan(0);
      // Epithets are picker display strings: bracket-free, trimmed (when present).
      if (u.epithet !== undefined) {
        expect(u.epithet, `umaId ${u.umaId}`).toMatch(/^\S(.*\S)?$/);
        expect(u.epithet, `umaId ${u.umaId}`).not.toMatch(/[[\]]/);
      }
    }
  });

  it('is deterministically sorted by numeric umaId with no duplicates', () => {
    const ids = umas.map((u) => Number(u.umaId));
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
    expect(new Set(ids).size).toBe(ids.length);
  });

});

describe('public/data/uma_skills.json', () => {
  const umaSkills = readData<Record<string, UmaSkills>>('uma_skills.json');
  const rarityById = new Map(skills.map((s) => [s.skillId, s.rarity]));

  it('gives every Global uma its unique skill and a starting kit', () => {
    for (const { umaId } of umas.filter((u) => u.server === 'global')) {
      expect(rarityById.get(umaSkills[umaId]?.unique ?? ''), umaId).toBe('unique');
      expect(Object.keys(umaSkills[umaId]?.innate ?? {}).length, umaId).toBeGreaterThan(0);
    }
  });

  it('lists only known white and gold skills at potential levels 1-5', () => {
    for (const [umaId, { innate }] of Object.entries(umaSkills)) {
      for (const [skillId, level] of Object.entries(innate)) {
        expect(['white', 'gold'], `${umaId} ${skillId}`).toContain(rarityById.get(skillId));
        expect(level >= 1 && level <= 5, `${umaId} ${skillId}`).toBe(true);
      }
    }
  });

  it('knows umas newer than the sim engine (Seeking the Pearl)', () => {
    expect(umaSkills['104201']?.unique).toBe('100421');
  });
});

describe('public/data/cm_presets.json', () => {
  it('contains all 31 upstream presets joined with course surface/distance', () => {
    expect(presets).toHaveLength(31);
    for (const preset of presets) {
      expect(['turf', 'dirt']).toContain(preset.surface);
      expect(preset.distance).toBeGreaterThan(0);
      expect(preset.courseId).toMatch(/^\d+$/);
    }
  });

  it('tags each preset with server (P4): JP CM history vs Global rounds since launch', () => {
    // Derivation rule (build-cm-presets.ts): date >= 2025-06-26 (Global
    // launch, provenance §3.1) → 'global'; earlier → 'jp'. Review fix for
    // "cm_presets.json mixes JP CM definitions".
    expect(presets.every((p) => p.dataVersion === 'global-271be4dc')).toBe(true);
    const global = presets.filter((p) => p.server === 'global');
    const jp = presets.filter((p) => p.server === 'jp');
    expect(global).toHaveLength(5);
    expect(jp).toHaveLength(26);
    expect(global.every((p) => p.date >= '2025-06-26')).toBe(true);
    expect(jp.every((p) => p.date < '2025-06-26')).toBe(true);
    // Boundary: the 2025-06-21 CLASSIC predates Global launch by 5 days — JP.
    expect(presets.find((p) => p.date === '2025-06-21')?.server).toBe('jp');
    expect(presets.find((p) => p.date === '2026-01-22')?.server).toBe('global');
  });

  it('is sorted by code-point date order (deterministic, locale-independent)', () => {
    const dates = presets.map((p) => p.date);
    expect(dates).toEqual([...dates].sort());
  });
});

describe('public/data/timeline.json', () => {
  const cms = timeline.entries.filter((e) => e.type === 'cm' && e.cm?.cmNumber !== undefined);
  const confirmed = cms.filter((e) => e.status === 'confirmed');

  it('has every confirmed CM from CM10 to CM23 with its course, conditions and round dates in order', () => {
    expect(confirmed.map((e) => e.cm!.cmNumber)).toEqual(expect.arrayContaining(Array.from({ length: 14 }, (_, i) => i + 10)));
    for (const e of confirmed) {
      expect(e.cm!.courseId, e.id).toMatch(/^\d{5}$/);
      expect(e.cm!.conditions, e.id).toBeDefined();
      const { start, round1, finals, end } = e.dates;
      const days = [start, round1, finals, end];
      expect(days.every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d ?? '')), e.id).toBe(true);
      expect(days, e.id).toEqual([...days].sort());
    }
  });

  it('predicts the next three CMs from JP dates, in order', () => {
    const predicted = cms.filter((e) => e.tier === 'prediction');
    const latest = confirmed.map((e) => e.dates.finals!).sort().at(-1)!;
    expect(predicted).toHaveLength(3);
    // No round1 would mean the JP date is missing from jp-schedule.json.
    const days = predicted.map((e) => e.dates.round1 ?? '');
    expect([latest, ...days]).toEqual([latest, ...days].sort());
    expect(days).not.toContain('');
  });

  it('emits one skill-rebalance patch entry per curated ver-2 (the 2026-07-01 patch, 95 skills)', () => {
    // Uncurated auto-candidates never emit a timeline entry — only curated,
    // dated versions do. data-overrides/rebalances.json carries the 95-skill
    // 2026-07-01 Global patch, so the patch lane has one confirmed 2026-07-01
    // entry per curated skill.
    const patches = timeline.entries.filter((e) => e.type === 'patch');
    expect(patches).toHaveLength(95);
    for (const p of patches) {
      expect(p.dates.start).toBe('2026-07-01');
      expect(p.status).toBe('confirmed');
    }
  });
});

describe('public/data/foresight.json', () => {
  const foresight = readData<{ pace?: number; gapDays?: number; windowSteps?: number; cal?: null }>('foresight.json');
  it('carries the rolling calibration', () => {
    expect(foresight.pace).toBeGreaterThan(1);
    expect(foresight.gapDays).toBeGreaterThan(1000);
    expect(foresight.windowSteps).toBeGreaterThanOrEqual(2);
  });
});
