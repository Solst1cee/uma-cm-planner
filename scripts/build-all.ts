/**
 * Data pipeline orchestrator (plan §6 build step 1):
 * scripts/borrowed/ (the installed game's own data + pinned upstream JSON) →
 * normalize → merge
 * data-overrides/ LAST → emit public/data/ (git-tracked, generated — never
 * edit by hand, P5).
 *
 * Usage:
 *   pnpm data:build                  — requires scripts/borrowed/ (pnpm data:fetch, then pnpm data:game)
 *   pnpm data:build -- --from-spikes — (re)copy inputs from the local Phase-0 clone first
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { CmPreset, CmTrack, JpCmDate, SkillRecord, SupportCardRecord, TimelineEntry, UmaRecord } from '@/core/types';
import { buildAffinity } from './build-affinity';
import { assertTachyonsParity, buildCards, buildJpCards, recomputeHintPoolSizes } from './build-cards';
import { confirmedCms } from '@/core/foresight';
import { buildForesightCalibration } from './lib/foresight-build';
import { generateCardUniqueEffects } from './build-card-unique-effects';
import { generateCardEffects } from './build-card-effects';
import { buildCmPresets } from './build-cm-presets';
import { buildIcons } from './build-icons';
import { buildJpSkills, buildSkills } from './build-skills';
import type { DateEntry } from './lib/jpSkillDate';
import { bakeRebalances, detectCandidates, loadRebalances } from './lib/rebalances';
import { buildSparkRates } from './build-spark-rates';
import { buildTimeline } from './build-timeline';
import { generateSkillCategories } from './build-skill-categories';
import { generateSkillDetails } from './build-skill-details';
import { buildJpUmas, buildUmas, buildUmaSkills } from './build-umas';
import { borrowedFilesPresent, copyFromSpikes, DATA_VERSION } from './fetch-borrowed';
import { readGameData, skillReleases, skillSources } from './lib/game-data';
import { loadCardAdditions } from './lib/card-additions';
import { loadSkillAdditions } from './lib/skill-additions';
import { loadUpcomingCards } from './lib/upcoming-cards';
import { OVERRIDES_DIR, PUBLIC_DATA_DIR, readBorrowedJson, readJson, writeJsonDeterministic } from './lib/io';
import type {
  CourseDataJson,
  EventSkillSourcesJson,
  GtCard,
  GtCharacterCard,
  GtSkill,
  TachyonsDataJson,
  UpstreamCmPreset,
} from './lib/upstream-types';
import { applyOverrides, loadOverrideFiles } from './merge-overrides';

export async function buildAll(opts: { fromSpikes: boolean }): Promise<void> {
  if (opts.fromSpikes) {
    copyFromSpikes();
  } else if (!borrowedFilesPresent()) {
    throw new Error(
      'scripts/borrowed/ is missing inputs — run `pnpm data:fetch` (network) or ' +
        '`pnpm data:build -- --from-spikes` (local clone).',
    );
  }

  const game = readGameData();
  const { asOf, dataVersion: gameVersion } = game.manifest;
  const gameSkillIds = new Set(Object.keys(game.skills));
  const eventSources = readBorrowedJson<EventSkillSourcesJson>('gametora/event-skill-sources.json');
  const sources = skillSources(game, eventSources);
  const tachyons = readBorrowedJson<TachyonsDataJson>('tachyons-data.json');
  const gametoraSkills = readBorrowedJson<GtSkill[]>('gametora/skills.json');
  let skills = buildSkills({
    game: game.skills,
    releases: skillReleases(game, sources),
    sourcedSkillIds: new Set(sources.keys()),
    gametora: gametoraSkills,
    dataVersion: gameVersion,
  });
  // Additions: full records for upcoming (server:'jp') skills not yet in the Global cutover
  // — inserted BEFORE overrides so overrides can still patch them.
  const skillAdditions = loadSkillAdditions(join(OVERRIDES_DIR, 'skill_additions.json'), {
    existingSkillIds: new Set(skills.map((s) => s.skillId)),
  });
  if (skillAdditions.length > 0) {
    skills = [...skills, ...skillAdditions].sort((a, b) => Number(a.skillId) - Number(b.skillId));
    console.log(`applied skill_additions.json → ${skillAdditions.length} upcoming skill(s)`);
  }
  const gametoraCards = readBorrowedJson<GtCard[]>('gametora/support-cards.json');
  let cards = buildCards({
    cards: game.cards,
    gametoraCards,
    eventSources,
    tachyons,
    gameSkillIds,
    asOf,
    dataVersion: gameVersion,
  });
  // Additions: full records for Global cards newer than the upstream pin
  // (provenance §3.2) — inserted BEFORE overrides so overrides can patch them.
  const additions = loadCardAdditions(join(OVERRIDES_DIR, 'card_additions.json'), {
    existingCardIds: new Set(cards.map((c) => c.cardId)),
    releasedSkillIds: gameSkillIds,
  });
  if (additions.length > 0) {
    cards = [...cards, ...additions].sort((a, b) => Number(a.cardId) - Number(b.cardId));
    console.log(`applied card_additions.json → ${additions.length} record(s): ${additions.map((c) => c.cardId).join(', ')}`);
  }
  // Upcoming: full records for announced/anticipated Global cards not yet released
  // (server:'jp' + releaseDate) — preview, gated by CM date in the UI (P4). Inserted
  // after card_additions, before overrides so overrides can still patch them.
  const upcomingCards = loadUpcomingCards(join(OVERRIDES_DIR, 'upcoming_cards.json'), {
    existingCardIds: new Set(cards.map((c) => c.cardId)),
  });
  if (upcomingCards.length > 0) {
    cards = [...cards, ...upcomingCards].sort((a, b) => Number(a.cardId) - Number(b.cardId));
    console.log(`applied upcoming_cards.json → ${upcomingCards.length} upcoming card(s)`);
  }
  // JP-ahead cards, dated by build-time foresight.
  const jpSchedule = readJson<{ cms?: JpCmDate[] }>(join(OVERRIDES_DIR, 'jp-schedule.json'));
  const timelineOverrides = readJson<{ entries?: Array<Partial<TimelineEntry> & { id: string }> }>(join(OVERRIDES_DIR, 'timeline_overrides.json')).entries ?? [];
  const cal = buildForesightCalibration(jpSchedule.cms ?? [], confirmedCms(timelineOverrides));
  const jpCards = buildJpCards({
    gametoraCards,
    gameCardIds: new Set(game.cards.map((c) => c.id)),
    eventSources,
    releasedSkillIds: gameSkillIds,
    cal,
    dataVersion: DATA_VERSION,
  });
  console.log(`build-cards: emitted ${jpCards.length} JP-ahead card(s) (${jpCards.filter((c) => c.releaseDatePredicted).length} date-projected)`);
  cards = [...cards, ...jpCards].sort((a, b) => Number(a.cardId) - Number(b.cardId));
  let presets = buildCmPresets({
    presets: readBorrowedJson<UpstreamCmPreset[]>('cm-presets.json'),
    courses: readBorrowedJson<CourseDataJson>('course_data.json'),
    dataVersion: DATA_VERSION,
  });
  const gametoraChars = readBorrowedJson<GtCharacterCard[]>('gametora/character-cards.json');
  const umaRecords = buildUmas({ umas: game.umas, asOf, dataVersion: gameVersion });
  const jpUmas = buildJpUmas({
    gametoraChars,
    gameUmaIds: new Set(umaRecords.map((u) => u.umaId)),
    cal,
    dataVersion: DATA_VERSION,
  });
  console.log(`build-umas: emitted ${jpUmas.length} JP-ahead uma(s) (${jpUmas.filter((u) => u.releaseDatePredicted).length} date-projected)`);
  let umas = [...umaRecords, ...jpUmas].sort((a, b) => Number(a.umaId) - Number(b.umaId));
  const cardDates = new Map<string, DateEntry>();
  for (const c of jpCards) {
    if (c.releaseDate) cardDates.set(c.cardId, { date: c.releaseDate, predicted: c.releaseDatePredicted === true });
  }
  const umaDates = new Map<string, DateEntry>();
  for (const u of jpUmas) {
    if (u.releaseDate) umaDates.set(u.umaId, { date: u.releaseDate, predicted: u.releaseDatePredicted === true });
  }
  const jpSkills = buildJpSkills({
    gametora: gametoraSkills,
    // Dedup JP skills against every id already present (master + skill_additions),
    // not just master, so a hand-added upcoming skill can't be emitted twice.
    masterSkillIds: new Set(skills.map((s) => s.skillId)),
    cardDates,
    umaDates,
    dataVersion: DATA_VERSION,
  });
  console.log(`build-skills: emitted ${jpSkills.length} JP-ahead skill(s) (${jpSkills.filter((s) => s.releaseDatePredicted).length} date-projected)`);
  skills = [...skills, ...jpSkills].sort((a, b) => Number(a.skillId) - Number(b.skillId));
  const sparkRates = buildSparkRates();
  const relation = readBorrowedJson<{ relation_type: number; relation_point: number }[]>('relation.json');
  const relationMember = readBorrowedJson<{ id: number; relation_type: number; chara_id: number }[]>('relation_member.json');
  const affinity = buildAffinity({ relation, relationMember, dataVersion: DATA_VERSION });

  // Overrides win, applied LAST (P5). spark_rates is already hand-encoded
  // (mechanics-notes) and is not override-targetable.
  for (const override of loadOverrideFiles(OVERRIDES_DIR)) {
    switch (override._target) {
      case 'skills':
        skills = applyOverrides<SkillRecord>(skills, override, 'skillId', override.fileName);
        break;
      case 'support_cards':
        cards = applyOverrides<SupportCardRecord>(cards, override, 'cardId', override.fileName);
        break;
      case 'cm_presets':
        presets = applyOverrides<CmPreset>(presets, override, 'name', override.fileName);
        break;
      case 'umas':
        umas = applyOverrides<UmaRecord>(umas, override, 'umaId', override.fileName);
        break;
      default:
        throw new Error(`${override.fileName}: unknown _target "${override._target}"`);
    }
    console.log(`applied ${override.fileName} → ${override._target}`);
  }
  recomputeHintPoolSizes(cards); // hintPoolSize is derived; overrides may re-type sources
  // A release date on a Global record means an override the game data has caught up with.
  const stale = [...skills, ...cards, ...umas].filter((r) => r.server === 'global' && r.releaseDate !== undefined);
  if (stale.length > 0) {
    const ids = stale.map((r) => ('skillId' in r ? r.skillId : 'cardId' in r ? r.cardId : r.umaId));
    throw new Error(`Already out on Global, so delete their release dates from data-overrides/: ${ids.join(', ')}`);
  }

  // Skill rebalances (Availability #4a slice 4a): bake auto-detected (JP-vs-Global
  // condition diff) + hand-curated version history onto the final skills array.
  // skillShapes guards two curation foot-guns against the game's own data:
  // modifier-on-multi-effect and conditions '@'-arity (see bakeRebalances).
  const skillShapes = new Map(Object.values(game.skills).map((m) => [String(m.id), {
    maxEffectsPerAlternative: m.alternatives.reduce((max, a) => Math.max(max, a.effects.length), 0),
    patchableAlternatives: m.alternatives.filter((a) => a.condition !== '').length,
  }]));
  const rebalanceMap = bakeRebalances({
    candidates: detectCandidates(gametoraSkills, game.skills),
    curated: loadRebalances(join(OVERRIDES_DIR, 'rebalances.json')),
    cal,
    knownSkillIds: new Set(skills.map((s) => s.skillId)),
    skillShapes,
  });
  skills = skills.map((s) => {
    const info = rebalanceMap.get(s.skillId);
    return info ? { ...s, rebalance: info } : s;
  });
  console.log(`rebalances: ${rebalanceMap.size} annotated (${[...rebalanceMap.values()].filter((r) => r.uncuratedCandidate).length} uncurated candidates)`);

  // Timeline `patch` entries for curated (non-candidate) rebalance versions with
  // a resolved Global arrival — uncurated candidates emit no timeline entry.
  const skillNameById = new Map(skills.map((s) => [s.skillId, s.nameEn]));
  const rebalancePatchEntries: TimelineEntry[] = [];
  for (const [skillId, info] of rebalanceMap) {
    if (info.uncuratedCandidate) continue;
    const skillName = skillNameById.get(skillId) ?? skillId;
    for (const v of info.versions) {
      if (v.globalArrival === undefined) continue;
      rebalancePatchEntries.push({
        id: `patch-${skillId}-v${v.ver}`,
        type: 'patch',
        title: `Skill rebalance: ${skillName} v${v.ver}`,
        dates: { start: v.globalArrival },
        tier: v.globalDatePredicted ? 'prediction' : 'official',
        status: v.globalDatePredicted ? 'unconfirmed' : 'confirmed',
        source: { kind: 'manual', url: v.sourceUrl ?? '' },
        server: 'global',
        dataVersion: DATA_VERSION,
      });
    }
  }

  // Timeline: built after cm_preset overrides are applied so patched presets flow in.
  // Read directly (not via loadOverrideFiles) — timeline_overrides.json is insert-capable.
  // cm_tracks.json is generated out-of-band by `pnpm timeline:import`; read it if
  // present so synthesis can append predicted CMs (empty → no predictions).
  const cmTracksPath = join(PUBLIC_DATA_DIR, 'cm_tracks.json');
  const tracks = existsSync(cmTracksPath)
    ? readJson<{ tracks: CmTrack[] }>(cmTracksPath).tracks
    : [];
  const timeline = buildTimeline({
    presets,
    overrides: timelineOverrides,
    tracks,
    jpCms: jpSchedule.cms ?? [],
    dataVersion: DATA_VERSION,
    extraEntries: rebalancePatchEntries,
  });

  // Build-time oracle (provenance §4.1): emitted cards must agree with the
  // independent Tachyons-lab event-reward source — catches regressions of the
  // Phase-1 critical finding (dropped chain choices / date events / grants).
  assertTachyonsParity(cards, tachyons, gameSkillIds);

  writeJsonDeterministic(join(PUBLIC_DATA_DIR, 'skills.json'), skills);
  writeJsonDeterministic(join(PUBLIC_DATA_DIR, 'support_cards.json'), cards);
  generateCardUniqueEffects(game.cards); // → public/data/card_unique_effects.json
  generateCardEffects(game.cards); // → public/data/card_effects.json (base effects, LB-aware)
  writeJsonDeterministic(join(PUBLIC_DATA_DIR, 'spark_rates.json'), sparkRates);
  writeJsonDeterministic(join(PUBLIC_DATA_DIR, 'cm_presets.json'), presets);
  writeJsonDeterministic(join(PUBLIC_DATA_DIR, 'umas.json'), umas);
  writeJsonDeterministic(join(PUBLIC_DATA_DIR, 'uma_skills.json'), buildUmaSkills(game.umas));
  const skillIds = skills.map((s) => s.skillId);
  generateSkillCategories(skillIds, game.skills);
  generateSkillDetails(skillIds, game.skills);
  writeJsonDeterministic(join(PUBLIC_DATA_DIR, 'affinity.json'), affinity);
  writeJsonDeterministic(join(PUBLIC_DATA_DIR, 'timeline.json'), timeline);
  writeJsonDeterministic(
    join(PUBLIC_DATA_DIR, 'foresight.json'),
    cal
      ? { pace: cal.pace, gapDays: cal.gapDays, windowSteps: cal.windowSteps, anchorJp: cal.anchorJp, anchorGlobal: cal.anchorGlobal, dataVersion: DATA_VERSION }
      : { cal: null, dataVersion: DATA_VERSION },
  );

  console.log(
    `public/data written: ${skills.length} skills, ${cards.length} support cards, ` +
      `${presets.length} cm presets, ${umas.length} umas, spark_rates (${sparkRates.dataVersion}), ` +
      `${affinity.groups.length} affinity groups, ${timeline.entries.length} timeline entries.`,
  );

  // Icons run LAST — they read the id lists from the JSON just written above.
  // Self-skips with a warning if the gitignored source dump is absent (CI):
  // the 5 outputs above must still build (provenance §2/§7).
  await buildIcons({ dataVersion: DATA_VERSION });
}

const isMain = (process.argv[1] ?? '').replace(/\\/g, '/').endsWith('scripts/build-all.ts');
if (isMain) {
  buildAll({ fromSpikes: process.argv.includes('--from-spikes') }).catch((err: unknown) => {
    console.error(err);
    process.exitCode = 1;
  });
}
