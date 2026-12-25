import type { RebalanceInfo, SkillRarity, SkillRecord, UmaSkills } from '@/core/types';
import { BASE_URL } from '@/features/data/gameData';
import { fetchJsonCached } from '@/features/inheritance/dataCache';

export interface SkillSummary {
  skillId: string;
  nameEn: string;
  iconId: string;
  rarity: SkillRarity;
  baseSpCost: number;
  conditions: string;
  rebalance?: RebalanceInfo;
}

export interface RawSkillEffect {
  type?: number;
  modifier?: number;
  value?: number;
  target?: number;
  valueUsage?: number;
  valueLevelUsage?: number;
}

export interface RawSkillAlternative {
  precondition?: string;
  condition?: string;
  baseDuration?: number;
  cooldownTime?: number;
  effects?: RawSkillEffect[];
}

export interface RawSkillSource {
  outfitId?: number | string;
  /** Potential (awakening) level that unlocks this skill on that outfit; 0 = base kit (level 1). */
  needRank?: number;
  name?: string;
  outfit?: string;
}

export interface SkillTechnicalDetail {
  summary: SkillSummary;
  alternatives: RawSkillAlternative[];
  sources: RawSkillSource[];
}

interface RawSkill {
  id: string | number;
  name?: string;
  iconId?: string | number;
  baseCost?: number;
  rarity?: number;
  alternatives?: RawSkillAlternative[];
  sources?: RawSkillSource[];
  unique_version?: unknown;
}

interface RuntimeSkillsService {
  skillCollection?: Record<string, RawSkill>;
  getById?: (skillId: string) => RawSkill | undefined;
}

let skillCollectionPromise: Promise<Record<string, RawSkill>> | null = null;

export function skillRecordToSummary(skill: SkillRecord): SkillSummary {
  return {
    skillId: skill.skillId,
    nameEn: skill.nameEn,
    iconId: skill.iconId,
    rarity: skill.rarity,
    baseSpCost: skill.baseSpCost,
    conditions: skill.conditions,
    ...(skill.rebalance ? { rebalance: skill.rebalance } : {}),
  };
}

function rarityFromRaw(raw: RawSkill): SkillRarity {
  const id = String(raw.id);
  if (/^9\d{5}$/.test(id) || raw.unique_version !== undefined) return 'inherited_unique';
  if (raw.rarity === 1) return 'white';
  if (raw.rarity === 2) return 'gold';
  return 'unique';
}

function rawToSummary(raw: RawSkill): SkillSummary {
  const alternatives = raw.alternatives ?? [];
  return {
    skillId: String(raw.id),
    nameEn: raw.name ?? `Skill ${raw.id}`,
    iconId: String(raw.iconId ?? ''),
    rarity: rarityFromRaw(raw),
    baseSpCost: raw.baseCost ?? 0,
    conditions: alternatives.map((a) => a.condition ?? '').filter(Boolean).join('@'),
  };
}

async function loadSkillCollection(): Promise<Record<string, RawSkill>> {
  if (skillCollectionPromise === null) {
    skillCollectionPromise = import('@/sim/vendor/umalator-wasm.bundle.mjs').then((m) => {
      const service = m.skillsService as unknown as RuntimeSkillsService;
      return service.skillCollection ?? {};
    });
  }
  return skillCollectionPromise;
}

export async function loadSkillTechnicalDetail(
  skillId: string,
): Promise<SkillTechnicalDetail | null> {
  const skills = await loadSkillCollection();
  const raw = skills[skillId];
  if (!raw) return null;
  return {
    summary: rawToSummary(raw),
    alternatives: raw.alternatives ?? [],
    sources: raw.sources ?? [],
  };
}

const ACCEL_EFFECT_TYPE = 31;

let accelIdsPromise: Promise<Set<string>> | null = null;
export async function loadAccelSkillIds(): Promise<Set<string>> {
  if (accelIdsPromise === null) {
    accelIdsPromise = loadSkillCollection().then((skills) => {
      const set = new Set<string>();
      for (const raw of Object.values(skills)) {
        const hasAccel = (raw.alternatives ?? []).some((a) =>
          (a.effects ?? []).some((e) => e.type === ACCEL_EFFECT_TYPE),
        );
        if (hasAccel) set.add(String(raw.id));
      }
      return set;
    });
  }
  return accelIdsPromise;
}

/** Per accel skill id, the representative acceleration "effect" = the velocity (m/s) the skill
 *  adds over its activation = acceleration × duration.
 *
 *  Engine units (verified against skills.json): a type-31 effect's `modifier` is acceleration in
 *  1e-4 m/s² (e.g. 2000 → 0.2 m/s²); an alternative's `baseDuration` is in 1e-4 s (50000 → 5.0 s).
 *  So effect = (modifier / 10000) × (baseDuration / 10000). We take the strongest such product
 *  across the skill's alternatives. */
let effectValuesPromise: Promise<Map<string, number>> | null = null;
export async function loadSkillEffectValues(): Promise<Map<string, number>> {
  if (effectValuesPromise === null) {
    effectValuesPromise = loadSkillCollection().then((skills) => {
      const map = new Map<string, number>();
      for (const raw of Object.values(skills)) {
        let best = 0;
        for (const a of raw.alternatives ?? []) {
          const durationS = (a.baseDuration ?? 0) / 10000;
          for (const e of a.effects ?? []) {
            if (e.type === ACCEL_EFFECT_TYPE) {
              const accel = (e.modifier ?? e.value ?? 0) / 10000; // m/s²
              const product = accel * durationS; // m/s gained over the effect
              if (Math.abs(product) > Math.abs(best)) best = product;
            }
          }
        }
        if (best !== 0) map.set(String(raw.id), best);
      }
      return map;
    });
  }
  return effectValuesPromise;
}

/** Each uma's own skills, from the game. The engine's copy stops at its own pin date. */
function loadUmaSkills(): Promise<Record<string, UmaSkills>> {
  return fetchJsonCached<Record<string, UmaSkills>>(`${BASE_URL}data/uma_skills.json`);
}

/** Uma outfit id → its unique skill. */
export async function loadUniqueSkillByUmaId(): Promise<Map<string, SkillSummary>> {
  const [umaSkills, skills] = await Promise.all([loadUmaSkills(), loadSkillCollection()]);
  const byUma = new Map<string, SkillSummary>();
  for (const [umaId, { unique }] of Object.entries(umaSkills)) {
    const raw = skills[unique];
    if (raw) byUma.set(umaId, rawToSummary(raw));
  }
  return byUma;
}

/** Uma outfit id → its starting and potential skills (skillId → potential level that
 *  unlocks it, 1–5). The unique skill is not among them. */
export async function loadInnateSkillsByUmaId(): Promise<Map<string, Map<string, number>>> {
  const umaSkills = await loadUmaSkills();
  return new Map(
    Object.entries(umaSkills).map(([umaId, { innate }]) => [umaId, new Map(Object.entries(innate))]),
  );
}
