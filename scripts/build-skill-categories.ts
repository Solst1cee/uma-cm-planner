/**
 * M1.7 coverage-table sort metadata — per-skill family `group`.
 *
 * Emits public/data/skill_categories.json: `{ skillId: { group } }`, where
 * `group` is the game's `skill_data.group_id` (`pnpm data:game`), which clusters
 * a skill's gold/white/○/◎ family so the icon-spec sort (src/features/inheritance/
 * skillSort.ts) lands them adjacently. JP-ahead skills get group 0.
 *
 * Part of `pnpm data:build`.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { GameSkill } from './lib/game-data';
import { OVERRIDES_DIR, PUBLIC_DATA_DIR, readJson, writeJsonDeterministic } from './lib/io';
import type { SkillSortMeta } from '@/core/skillCategory';

/** Hand-patch overrides (P5) — per-skill record replacement, applied LAST. */
export interface SkillCategoriesOverrides {
  /** skillId → full SkillSortMeta replacement (overrides win). */
  setBySkill?: Record<string, SkillSortMeta>;
  /** skillIds dropped from the emitted map entirely. */
  removeSkillIds?: string[];
}

export function applySkillCategoriesOverrides(
  base: Record<string, SkillSortMeta>,
  ov: SkillCategoriesOverrides,
): Record<string, SkillSortMeta> {
  const out: Record<string, SkillSortMeta> = { ...base };
  for (const [id, meta] of Object.entries(ov.setBySkill ?? {})) out[id] = meta;
  for (const id of ov.removeSkillIds ?? []) delete out[id];
  return out;
}

export function generateSkillCategories(skillIds: string[], game: Record<string, GameSkill>): void {
  const base: Record<string, SkillSortMeta> = {};
  for (const id of skillIds) base[id] = { group: game[id]?.groupId ?? 0 };
  // P5: merge the hand-patch overrides LAST (data-overrides/skill_categories_overrides.json).
  const ovPath = join(OVERRIDES_DIR, 'skill_categories_overrides.json');
  const ov = existsSync(ovPath) ? readJson<SkillCategoriesOverrides>(ovPath) : {};
  writeJsonDeterministic(join(PUBLIC_DATA_DIR, 'skill_categories.json'), applySkillCategoriesOverrides(base, ov));
}
