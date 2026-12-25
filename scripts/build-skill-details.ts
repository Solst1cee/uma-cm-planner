/**
 * M1.7 skill-detail popup — per-skill effect / condition / duration.
 *
 * Emits public/data/skill_details.json = { skillId: { effect, condition, durationMs } }:
 *   effect      = readable summary
 *   condition   = activation DSL of the first alternative
 *   durationMs  = base duration of the first alternative (÷10000 = seconds)
 *
 * Skills in the Global game take all three from the game (`pnpm data:game`). JP-ahead
 * skills take them from daftuyda/UmaTools `skills_all.json` when that input is present,
 * and otherwise keep the rows already in the emitted file.
 *
 * ⚠️ PROVENANCE PATH B for the JP-ahead rows (docs/provenance.md §10):
 * GameTora/GameWith-derived, owner-authorised for the private build only; the input
 * stays localOnly (scripts/borrowed/daftuyda/, gitignored) and those rows MUST be
 * swapped before any public release.
 *
 * Part of `pnpm data:build`.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { GameSkill } from './lib/game-data';
import { BORROWED_DIR, OVERRIDES_DIR, PUBLIC_DATA_DIR, readJson, writeJsonDeterministic } from './lib/io';

interface DaftuydaConditionGroup { base_time?: number | null; condition?: string | null }
interface DaftuydaSkill { id: number; desc_en?: string | null; condition_groups?: DaftuydaConditionGroup[] | null }

export interface SkillDetail {
  effect?: string;
  condition?: string;
  durationMs?: number;
}

export function buildSkillDetails(daftuyda: DaftuydaSkill[], ourIds: Set<string>): Record<string, SkillDetail> {
  const out: Record<string, SkillDetail> = {};
  for (const s of daftuyda) {
    const id = String(s.id);
    if (!ourIds.has(id)) continue;
    const g = s.condition_groups?.[0];
    const detail: SkillDetail = {};
    const effect = (s.desc_en ?? '').trim();
    if (effect) detail.effect = effect;
    const condition = (g?.condition ?? '').trim();
    if (condition) detail.condition = condition;
    if (typeof g?.base_time === 'number' && g.base_time > 0) detail.durationMs = g.base_time;
    if (detail.effect || detail.condition || detail.durationMs !== undefined) out[id] = detail;
  }
  return out;
}

export function gameSkillDetail(skill: GameSkill): SkillDetail {
  const first = skill.alternatives[0];
  return {
    ...(skill.description ? { effect: skill.description } : {}),
    ...(first?.condition ? { condition: first.condition } : {}),
    ...(first?.baseDuration && first.baseDuration > 0 ? { durationMs: first.baseDuration } : {}),
  };
}

/** Hand-patch overrides (P5) — per-skill record replacement, applied LAST. */
export interface SkillDetailsOverrides {
  /** skillId → full SkillDetail replacement (overrides win). */
  setBySkill?: Record<string, SkillDetail>;
  /** skillIds dropped from the emitted map entirely. */
  removeSkillIds?: string[];
}

export function applySkillDetailsOverrides(
  base: Record<string, SkillDetail>,
  ov: SkillDetailsOverrides,
): Record<string, SkillDetail> {
  const out: Record<string, SkillDetail> = { ...base };
  for (const [id, detail] of Object.entries(ov.setBySkill ?? {})) out[id] = detail;
  for (const id of ov.removeSkillIds ?? []) delete out[id];
  return out;
}

export function generateSkillDetails(skillIds: string[], game: Record<string, GameSkill>): void {
  const outPath = join(PUBLIC_DATA_DIR, 'skill_details.json');
  const daftuydaPath = join(BORROWED_DIR, 'daftuyda', 'skills_all.json');
  const jpAhead = existsSync(daftuydaPath)
    ? buildSkillDetails(readJson<DaftuydaSkill[]>(daftuydaPath), new Set(skillIds))
    : readJson<Record<string, SkillDetail>>(outPath);
  const base: Record<string, SkillDetail> = {};
  for (const id of skillIds) {
    const detail = game[id] ? gameSkillDetail(game[id]) : jpAhead[id];
    if (detail) base[id] = detail;
  }
  // P5: merge the hand-patch overrides LAST (data-overrides/skill_details_overrides.json).
  const ovPath = join(OVERRIDES_DIR, 'skill_details_overrides.json');
  const ov = existsSync(ovPath) ? readJson<SkillDetailsOverrides>(ovPath) : {};
  const out = applySkillDetailsOverrides(base, ov);
  writeJsonDeterministic(outPath, out);
  console.log(`skill_details.json: ${Object.keys(out).length}/${skillIds.length} skills detailed`);
}
