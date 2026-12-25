/**
 * public/data/skills.json — SkillRecord[].
 *
 * Every skill in the Global game comes from the game itself (`pnpm data:game`):
 * official EN name, cost, icon, family, activation conditions and scenario.
 * GameTora's catalog supplies the Japanese names, and the JP-ahead skills the
 * game does not have yet.
 */
import type { SkillRarity, SkillRecord } from '@/core/types';
import type { GameSkill, ReleaseFields } from './lib/game-data';
import type { GtSkill, MasterSkill } from './lib/upstream-types';
import { resolveJpSkillDate, type DateEntry } from './lib/jpSkillDate';

const INHERITED_UNIQUE_ID = /^9\d{5}$/;

/** GameTora sup/char list fields are flat or rarity-bucketed; flatten either. */
function flattenIds(value: number[][] | number[] | undefined): number[] {
  if (!value) return [];
  const out: number[] = [];
  for (const entry of value) {
    if (Array.isArray(entry)) out.push(...entry);
    else out.push(entry);
  }
  return out;
}

/** Global variant of a per-server field: loc.en presence replaces the JP default. */
function globalField<K extends 'sup_hint' | 'sup_e' | 'char' | 'char_e'>(
  skill: GtSkill,
  key: K,
): GtSkill[K] {
  const loc = skill.loc?.en;
  if (loc && loc[key] !== undefined) return loc[key] as GtSkill[K];
  return skill[key];
}

function mapRarity(master: MasterSkill): SkillRarity {
  // The source encodes inherited uniques as rarity-1 entries carrying a
  // unique_version backlink; their ids are the 6-digit 9xxxxx block. Both
  // signals coincide for all 84 (verified 2026-06-12).
  if (INHERITED_UNIQUE_ID.test(master.id) || master.unique_version !== undefined) {
    return 'inherited_unique';
  }
  if (master.rarity === 1) return 'white';
  if (master.rarity === 2) return 'gold';
  return 'unique'; // 3–5, and 6 = evolved
}

function isSelfDebuff(skill: MasterSkill): boolean {
  // target 1 = self (upstream SkillTarget.Self); mirrors umalator
  // skill-relationships.ts isSelfDebuffSkill.
  return skill.alternatives.some((alt) => alt.effects.some((e) => e.target === 1 && e.modifier < 0));
}

/**
 * Gold → white prereq, mirroring umalator getWhiteVersion (family = versions
 * field; lowest-cost white wins) with one deliberate widening: upstream
 * filters family whites by "has positive effects", which drops the white
 * prereqs of target-debuff golds (e.g. Mystifying Murmur → Murmur). We instead
 * exclude only self-debuff variants (the '×' tier), using upstream's own
 * isSelfDebuffSkill semantics, so all 10 released debuff golds resolve.
 */
function resolvePrereq(gold: MasterSkill, master: Record<string, MasterSkill>): string | undefined {
  const whites = gold.versions
    .map((v) => master[String(v)])
    .filter((s): s is MasterSkill => s !== undefined && s.rarity === 1 && !isSelfDebuff(s));
  if (whites.length === 0) return undefined;
  whites.sort((a, b) => a.baseCost - b.baseCost || Number(a.id) - Number(b.id));
  return (whites[0] as MasterSkill).id;
}

/**
 * Serialize resolved condition groups to one DSL string. Alternative trigger
 * sets are OR'd, and '@' is the DSL's alternation operator, so they join with
 * '@'. Known loss: per-alternative preconditions (27 alternatives, all on
 * unique/inherited-unique skills) are dropped — acceptable for Phase 1 where
 * conditions are informational; the Phase 4 sim vendors its own data.
 */
function serializeConditions(groups: ReadonlyArray<{ condition?: string }>): string {
  return groups
    .map((g) => g.condition ?? '')
    .filter((c) => c !== '')
    .join('@');
}

export function buildSkills(inputs: {
  game: Record<string, GameSkill>;
  releases: ReadonlyMap<string, ReleaseFields>;
  /** Skills an uma or card can supply; a scenario skill among them is not exclusive. */
  sourcedSkillIds: ReadonlySet<string>;
  gametora: GtSkill[];
  dataVersion: string;
}): SkillRecord[] {
  const { game, releases, sourcedSkillIds, gametora, dataVersion } = inputs;

  const nameJpById = new Map<string, string>();
  for (const s of gametora) {
    if (!s.jpname) continue;
    nameJpById.set(String(s.id), s.jpname);
    // Inherited uniques nest under the unique they copy and share its JP name.
    if (s.gene_version) nameJpById.set(String(s.gene_version.id), s.jpname);
  }

  const records = Object.values(game).map((skill): SkillRecord => {
    const release = releases.get(skill.id);
    if (release === undefined) throw new Error(`skills: no release state for ${skill.id}`);
    const { server, ...date } = release;
    const record: SkillRecord = {
      skillId: skill.id,
      nameEn: skill.name,
      nameJp: nameJpById.get(skill.id) ?? '',
      baseSpCost: skill.baseCost,
      rarity: mapRarity(skill),
      iconId: skill.iconId,
      conditions: serializeConditions(skill.alternatives),
      server,
      dataVersion,
      ...date,
    };
    const variantSkillIds = skill.versions.map(String).filter((id) => game[id] !== undefined);
    if (variantSkillIds.length > 0) record.variantSkillIds = variantSkillIds;
    if (skill.rarity === 2) {
      const prereq = resolvePrereq(skill, game);
      if (prereq !== undefined) record.prereqSkillId = prereq;
    }
    if (skill.scenarioId !== undefined && !sourcedSkillIds.has(skill.id)) record.scenarioId = skill.scenarioId;
    return record;
  });
  return records.sort((a, b) => Number(a.skillId) - Number(b.skillId));
}

/** gametora rarity → our SkillRarity (empirically derived; 6 = evolution → unique). */
function mapGtRarity(gtRarity: number | undefined): SkillRarity {
  if (gtRarity === 1) return 'white';
  if (gtRarity === 2) return 'gold';
  return 'unique'; // 3/4/5/6 (+ undefined) → unique
}

/** English display name from gametora, most-localized first. */
function jpSkillNameEn(gt: GtSkill): string {
  return gt.loc?.en?.name ?? gt.name_en ?? gt.enname ?? gt.jpname ?? `Skill ${gt.id}`;
}

/**
 * JP-ahead skills: gametora skills absent from the Global game that have a
 * dated card/uma source (server:'jp'). Display fields come from gametora; the
 * sim effect comes from the engine bundle keyed by id. Undated → dropped.
 */
export function buildJpSkills(inputs: {
  gametora: GtSkill[];
  masterSkillIds: ReadonlySet<string>;
  cardDates: ReadonlyMap<string, DateEntry>;
  umaDates: ReadonlyMap<string, DateEntry>;
  dataVersion: string;
}): SkillRecord[] {
  const { gametora, masterSkillIds, cardDates, umaDates, dataVersion } = inputs;
  const records: SkillRecord[] = [];
  // Tracks every id claimed so far (master + already-emitted JP records), so a
  // gene_version id can't collide with the master set OR with another JP
  // unique's gene_version pointing at the same inherited-unique id (observed:
  // gametora nests two evolution-stage uniques under one shared gene id).
  const claimedIds = new Set(masterSkillIds);
  for (const gt of gametora) {
    const skillId = String(gt.id);
    if (masterSkillIds.has(skillId)) continue; // Global skill
    const cardIds = [
      ...flattenIds(globalField(gt, 'sup_hint')),
      ...flattenIds(globalField(gt, 'sup_e')),
    ].map(String);
    const umaIds = [
      ...(globalField(gt, 'char') ?? []),
      ...(globalField(gt, 'char_e') ?? []),
    ].map(String);
    const { releaseDate, predicted } = resolveJpSkillDate(cardIds, umaIds, cardDates, umaDates);
    if (releaseDate === undefined) continue; // undatable → drop (spec decision E)
    const groups = gt.loc?.en?.condition_groups ?? gt.condition_groups;
    const record: SkillRecord = {
      skillId,
      nameEn: jpSkillNameEn(gt),
      nameJp: gt.jpname ?? '',
      baseSpCost: gt.cost ?? 0,
      rarity: mapGtRarity(gt.rarity),
      iconId: String(gt.iconid ?? ''),
      conditions: groups !== undefined && groups.length > 0 ? serializeConditions(groups) : '',
      server: 'jp',
      releaseDate,
      dataVersion,
    };
    if (predicted) record.releaseDatePredicted = true;
    const variants = (gt.versions ?? []).map(String).filter((id) => id !== skillId);
    if (variants.length > 0) record.variantSkillIds = variants;
    records.push(record);
    claimedIds.add(skillId);

    // Inherited-unique twin: gametora nests it under the native unique's gene_version
    // (same structure buildSkills reads for Global inherited uniques). Dated like its parent.
    if (record.rarity === 'unique' && gt.gene_version) {
      const geneId = String(gt.gene_version.id);
      if (!claimedIds.has(geneId)) {
        const geneGroups = gt.loc?.en?.gene_version?.condition_groups ?? gt.gene_version.condition_groups;
        const gene: SkillRecord = {
          skillId: geneId,
          nameEn: record.nameEn,
          nameJp: record.nameJp,
          baseSpCost: 0,
          rarity: 'inherited_unique',
          iconId: record.iconId,
          conditions: geneGroups !== undefined && geneGroups.length > 0 ? serializeConditions(geneGroups) : record.conditions,
          server: 'jp',
          releaseDate: record.releaseDate!,
          dataVersion,
        };
        if (record.releaseDatePredicted) gene.releaseDatePredicted = true;
        records.push(gene);
        claimedIds.add(geneId);
      }
    }
  }
  records.sort((a, b) => Number(a.skillId) - Number(b.skillId));
  return records;
}
