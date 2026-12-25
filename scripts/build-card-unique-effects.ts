/**
 * public/data/card_unique_effects.json — per-support-card "Unique Effect" block,
 * shaped as { [cardId]: CardEffect[] } (CardUniqueEffects).
 *
 * Sources (provenance §6b), all from the game (`pnpm data:game`) except the enum:
 * - the numbers: `support_card_unique_effect` (one row per card, two effect
 *   slots `_0`/`_1`, `type_N=0` = empty);
 * - the id→English label + value formatting: the effect-type enum derived from
 *   master.mdb `text_data` (scripts/borrowed/gametora/support-effects.json);
 * - effects with `type >= 101` are conditional: their lines come from
 *   data-overrides/unique_effect_text_overrides.json, else from the numbers
 *   (type 101, a bond-gauge threshold), else from the game's own summary.
 */
import type { CardEffect, CardUniqueEffects } from '@/core/types';
import { existsSync } from 'node:fs';
import { readGameData, type GameCard } from './lib/game-data';
import { readBorrowedJson, readJson, writeJsonDeterministic, OVERRIDES_DIR, PUBLIC_DATA_DIR } from './lib/io';
import { join } from 'node:path';

/** A row of master.mdb support_card_unique_effect. */
export interface UniqueEffectRow {
  id: number;
  lv: number;
  type_0: number; value_0: number;
  value_0_1: number; value_0_2: number; value_0_3: number; value_0_4: number;
  type_1: number; value_1: number;
  value_1_1: number; value_1_2: number; value_1_3: number; value_1_4: number;
  /** The game's one-line summary, e.g. "Power Bonus (Friendship 80+)"; it leaves out the values. */
  text?: string;
}

/** An entry of the effect-type enum (support-effects.json). */
export interface EffectType {
  id: number;
  name_en: string;
  desc_en: string;
  symbol: string; // 'percent' | 'level' | 'none' | …
}

const asSymbol = (s: string): CardEffect['symbol'] =>
  s === 'percent' ? 'percent' : s === 'level' ? 'level' : 'none';

/** A finished sentence: `conditional: []` makes the UI show descEn as is, with no "(N)". */
function conditionalLine(type: number, line: string): CardEffect {
  return { type, nameEn: 'Unique Effect', descEn: line, value: 0, symbol: 'none', conditional: [] };
}

/** Type 101: bonuses that apply from a bond-gauge threshold. `sub` = [type, value, type, value]. */
function bondEffectText(threshold: number, sub: number[], byType: ReadonlyMap<number, EffectType>): string | undefined {
  const bonuses: string[] = [];
  for (const i of [0, 2]) {
    if (!sub[i]) continue;
    const effect = byType.get(sub[i]);
    if (effect === undefined) return undefined;
    bonuses.push(`${effect.name_en} +${sub[i + 1]}${effect.symbol === 'percent' ? '%' : ''}`);
  }
  const when = threshold >= 100 ? 'full' : `${threshold} or higher`;
  return `When bond gauge is ${when}: ${bonuses.join(', ')}`;
}

/**
 * Join the unique-effect rows with the type enum → cardId → CardEffect[].
 * `overrides` (data-overrides/unique_effect_text_overrides.json) supplies the
 * hand-written English lines for the compound/conditional (type >= 101) effects,
 * one string per displayed line; when present they win for that card.
 */
export function buildCardUniqueEffects(
  rows: UniqueEffectRow[],
  effectTypes: EffectType[],
  overrides: Record<string, string[]> = {},
): CardUniqueEffects {
  const byType = new Map<number, EffectType>(effectTypes.map((e) => [e.id, e]));
  const out: CardUniqueEffects = {};

  for (const row of rows) {
    const cardId = String(row.id);
    const override = overrides[cardId];
    const slots = [
      { type: row.type_0, value: row.value_0, sub: [row.value_0_1, row.value_0_2, row.value_0_3, row.value_0_4] },
      { type: row.type_1, value: row.value_1, sub: [row.value_1_1, row.value_1_2, row.value_1_3, row.value_1_4] },
    ];
    const effects: CardEffect[] = [];
    for (const slot of slots) {
      if (slot.type === 0) continue; // empty slot
      if (slot.type >= 101) {
        // Compound/conditional — handled at the card level from `override` below.
        if (override && override.length > 0) continue;
        const text = (slot.type === 101 ? bondEffectText(slot.value, slot.sub, byType) : undefined) ?? row.text;
        effects.push(
          text === undefined
            ? {
                type: slot.type,
                nameEn: 'Conditional effect',
                descEn: 'Special conditional effect (see in-game)',
                value: slot.value,
                symbol: 'none',
                conditional: slot.sub,
              }
            : conditionalLine(slot.type, text),
        );
        continue;
      }
      const e = byType.get(slot.type);
      if (!e) continue; // unknown type id — skip rather than fabricate
      effects.push({
        type: slot.type,
        nameEn: e.name_en,
        descEn: e.desc_en,
        value: slot.value,
        symbol: asSymbol(e.symbol),
      });
    }
    for (const line of override ?? []) effects.push(conditionalLine(row.type_0, line));
    if (effects.length > 0) out[cardId] = effects;
  }
  return out;
}

/** Read the enum + overrides, build, and write the dataset. */
export function generateCardUniqueEffects(cards: GameCard[]): CardUniqueEffects {
  const rows = cards.flatMap((c) => c.uniqueEffect ?? []);
  const effectTypes = readBorrowedJson<EffectType[]>('gametora/support-effects.json');
  const overridePath = join(OVERRIDES_DIR, 'unique_effect_text_overrides.json');
  const overrides = existsSync(overridePath) ? readJson<Record<string, string[]>>(overridePath) : {};
  const data = buildCardUniqueEffects(rows, effectTypes, overrides);
  writeJsonDeterministic(join(PUBLIC_DATA_DIR, 'card_unique_effects.json'), data);
  return data;
}

// Standalone runner: `tsx scripts/build-card-unique-effects.ts`
if (process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('build-card-unique-effects.ts')) {
  const data = generateCardUniqueEffects(readGameData().cards);
  console.log(`card_unique_effects.json → ${Object.keys(data).length} cards`);
}
