/** Decode raw factor ids into display sparks (blue / pink / green / white). */
import type { Stat } from '@/core/types';
import { decodeFactor } from '@/features/inheritance/factorDecode';

export interface DecodedSparks {
  blue: Array<{ stat: Stat; stars: number }>;
  pink: Array<{ aptitude: string; stars: number }>;
  green: Array<{ skillId: string; stars: number }>;
  white: Array<{ skillId: string; stars: number }>;
}

export function decodeSparks(factorIds: readonly number[], resolveWhite: (groupBase: number) => string | undefined): DecodedSparks {
  const out: DecodedSparks = { blue: [], pink: [], green: [], white: [] };
  for (const id of factorIds) {
    const d = decodeFactor(id);
    if (d.kind === 'blue') out.blue.push({ stat: d.stat, stars: d.star });
    else if (d.kind === 'pink') out.pink.push({ aptitude: d.aptitude, stars: d.star });
    else if (d.kind === 'green') out.green.push({ skillId: d.uniqueSkillId, stars: d.star });
    else if (d.kind === 'white') {
      const skillId = resolveWhite(d.groupBase);
      if (skillId) out.white.push({ skillId, stars: d.star });
    }
  }
  return out;
}

export const whiteStars = (s: DecodedSparks) => s.white.reduce((n, w) => n + w.stars, 0);
