/**
 * What `pnpm data:game` prints: how the installed game differs from the current
 * public/data/, and what the game file cannot supply for its records.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { IconManifest } from '@/core/icons';
import type { SkillRecord, SupportCardRecord, TimelineEntry, UmaRecord } from '@/core/types';
import { ENGINE_DATA_DATE } from '@/sim/enginePin';
import { compareCms } from './lib/game-cms';
import { releaseFields, scenarioStrength, skillReleases, skillSources, type GameData, type ReleaseFields } from './lib/game-data';
import { OVERRIDES_DIR, PUBLIC_DATA_DIR, readBorrowedJson, readJson } from './lib/io';
import { loadRebalances } from './lib/rebalances';
import type { EventSkillSourcesJson, GtSkill, MasterSkill } from './lib/upstream-types';

interface Item {
  id: string;
  name: string;
  release: ReleaseFields;
}

export async function reportGameData(game: GameData): Promise<string> {
  const data = <T>(file: string): T => readJson<T>(join(PUBLIC_DATA_DIR, file));
  const eventSources = readBorrowedJson<EventSkillSourcesJson>('gametora/event-skill-sources.json');
  const { asOf } = game.manifest;
  const releases = skillReleases(game, skillSources(game, eventSources));
  const skills = Object.values(game.skills);

  const lines = [
    `Global game data as of ${asOf} (${game.manifest.dataVersion})`,
    ...section(
      'umas',
      game.umas.map((u) => ({ id: u.umaId, name: `${u.name} ${u.title}`, release: releaseFields(u.releasedOn, asOf) })),
      data<UmaRecord[]>('umas.json').filter((u) => u.server === 'global').map((u) => u.umaId),
    ),
    ...section(
      'support cards',
      game.cards.map((c) => ({ id: String(c.id), name: `${c.charaName} ${c.name}`, release: releaseFields(c.releasedOn, asOf) })),
      data<SupportCardRecord[]>('support_cards.json').filter((c) => c.server === 'global').map((c) => c.cardId),
    ),
  ];

  const published = new Map(data<SkillRecord[]>('skills.json').map((s) => [s.skillId, s]));
  lines.push(
    ...section(
      'skills',
      skills.map((s) => ({ id: s.id, name: s.name, release: releases.get(s.id)! })),
      [...published.values()].filter((s) => s.server === 'global').map((s) => s.skillId),
    ),
  );
  const renamed = skills.filter((s) => published.get(s.id)?.server === 'global' && published.get(s.id)!.nameEn !== s.name);
  lines.push(...list('renamed', renamed.map((s) => `${s.id} ${published.get(s.id)!.nameEn} → ${s.name}`)));

  const timeline = readJson<{ entries?: Partial<TimelineEntry>[] }>(join(OVERRIDES_DIR, 'timeline_overrides.json')).entries ?? [];
  const cms = compareCms(game.cms, timeline, game.manifest.dataVersion);
  if (cms.missing.length > 0) {
    lines.push('', `Champions Meetings to add to data-overrides/timeline_overrides.json: ${cms.missing.length}`);
    lines.push(...cms.missing.map((e) => `${JSON.stringify(e, null, 2)},`));
  }
  if (cms.different.length > 0) lines.push('', ...list('Champions Meetings recorded differently', cms.different));

  const icons = data<IconManifest>('icons/icon-manifest.json');
  const events = data<Record<string, unknown>>('uma_events.json');
  const gtSkills = readBorrowedJson<GtSkill[]>('gametora/skills.json');
  const named = new Set(gtSkills.flatMap((s) => [String(s.id), String(s.gene_version?.id)]));
  const missing = <T>(items: T[], id: (item: T) => string, have: readonly string[] = []): string[] =>
    [...new Set(items.map(id))].filter((i) => !have.includes(i));
  lines.push(
    '',
    'Not in the game file:',
    ...list('cards with no event skills', missing(game.cards, (c) => String(c.id), Object.keys(eventSources))),
    ...list('umas with no career events', missing(game.umas, (u) => u.umaId, Object.keys(events))),
    ...list('skills with no Japanese name', missing(skills, (s) => s.id, [...named])),
    ...list('missing skill icons', missing(skills, (s) => s.iconId, icons.skill)),
    ...list('missing card icons', missing(game.cards, (c) => String(c.id), icons.card)),
    ...list('missing uma icons', missing(game.umas, (u) => u.umaId, icons.uma)),
    ...list('SR and SSR cards with no full art', missing(game.cards.filter((c) => c.rarity > 1), (c) => String(c.id), icons.cardArt)),
  );
  const drifted = await engineDrift(game);
  lines.push('', ...list('skills the sim engine has other values for', drifted));
  return lines.join('\n');
}

function section(label: string, items: Item[], globalIds: string[]): string[] {
  const ids = new Set(items.map((i) => i.id));
  const lost = globalIds.filter((id) => !ids.has(id));
  // The game never takes these out: this is an older or another region's file.
  if (lost.length > 0) {
    throw new Error(`The game file lacks ${lost.length} ${label} that are already Global here (${lost.slice(0, 10).join(', ')}). Is it an old copy?`);
  }
  const known = new Set(globalIds);
  const out = items.filter((i) => i.release.server === 'global');
  const show = (i: Item): string => `${i.id} ${i.name}${'releaseDate' in i.release ? ` (${i.release.releaseDate})` : ''}`;
  return [
    '',
    `${label}: ${out.length} out`,
    ...list('new', out.filter((i) => !known.has(i.id)).map(show)),
    ...list('coming', items.filter((i) => 'releaseDate' in i.release).map(show)),
    ...list('held back', items.filter((i) => i.release.server === 'jp' && !('releaseDate' in i.release)).map(show)),
  ];
}

const SHOWN = 60;
function list(label: string, items: string[]): string[] {
  if (items.length === 0) return [];
  const more = items.length > SHOWN ? [`    … and ${items.length - SHOWN} more`] : [];
  return [`  ${label}: ${items.length}`, ...items.slice(0, SHOWN).map((i) => `    ${i}`), ...more];
}

/** Skills whose effect in the game differs from the engine's and that rebalances.json does not patch. */
async function engineDrift(game: GameData): Promise<string[]> {
  const { skillsService } = (await import('@/sim/vendor/umalator-wasm.bundle.mjs')) as unknown as {
    skillsService: { getById(id: string): MasterSkill | undefined };
  };
  const path = join(OVERRIDES_DIR, 'rebalances.json');
  const patched = new Set(
    (existsSync(path) ? loadRebalances(path) : [])
      .filter((r) => r.versions.some((v) => v.ver === r.globalVer && (v.globalDate ?? '') > ENGINE_DATA_DATE))
      .map((r) => r.skillId),
  );
  return Object.values(game.skills).flatMap((skill) => {
    const engine = skillsService.getById(skill.id);
    if (engine === undefined) return [`${skill.id} ${skill.name} (not in the engine)`];
    if (patched.has(skill.id)) return [];
    // The engine's own copy holds the game's plain value.
    const strength = (modifier: number): number => scenarioStrength(Number(skill.id), modifier);
    return effectShape(engine, strength) === effectShape(skill) ? [] : [`${skill.id} ${skill.name}`];
  });
}

/** 500 s, the engine's "fires once" cooldown. */
const FIRES_ONCE = 5_000_000;
/** The only skills the engine lets fire again after a cooldown. */
const CAN_REPEAT = /all_corner_random|straight_random/;

function effectShape(skill: MasterSkill, strength = (modifier: number): number => modifier): string {
  return JSON.stringify(
    skill.alternatives.map((a) => [
      a.precondition ?? '',
      a.condition,
      a.baseDuration,
      CAN_REPEAT.test(a.condition) ? a.cooldownTime || FIRES_ONCE : null,
      a.effects.map((e) => [e.type, Math.round(strength(e.modifier)), e.target]),
    ]),
  );
}
