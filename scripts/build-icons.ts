/**
 * public/data/icons/ — a curated, Global-only WebP icon subset (plan §4
 * "Image assets" sourcing decision; docs/provenance.md §2). Bundled for full
 * offline use (P2); NOT hotlinked, NOT the 415 MB wholesale dump.
 *
 * Source dump: spikes/repos/uma-tools/icons/ (GITIGNORED — present only on a
 * local dev machine, never in CI). The icon PNGs are Cygames property included
 * under the fair-use/asset-exclusion notice (NOTICE.md), outside the GPL grant.
 *
 * Inputs (read AFTER skills/cards/umas JSON are written by build-all):
 *   public/data/skills.json   → iconId (deduped; ~56 distinct cover all 578)
 *   public/data/support_cards.json → cardId
 *   public/data/umas.json     → umaId + charaId
 *
 * Outputs (git-tracked, generated — never hand-edit, P5):
 *   public/data/icons/skill/<iconId>.webp     (56)
 *   public/data/icons/support/<cardId>.webp   (220)
 *   public/data/icons/uma/<umaId>.webp        (84)
 *   public/data/icons/icon-manifest.json      (contract, below)
 *
 * Filename templates in the source dump (provenance §2 / spikes/image-ui-research.json):
 *   skill   → skill/utx_ico_skill_<iconId.padStart(5,'0')>.png
 *   support → support/support_card_s_<cardId>.png   (256px, has rarity badge)
 *             ⚠ 30024 / 30061 ship ONLY as uppercase `Support_card_s_…` →
 *             lowercase on output (case-sensitive-host 404 hazard).
 *   uma     → chara/trained_chr_icon_<charaId>_<iconAssetId>_02.png (gold frame) when
 *             present, else fall back to chara/chr_icon_<charaId>.png (base
 *             portrait). Some Global alt outfits use a different icon asset id.
 *
 * GUARD: if the spikes dump is absent (CI), LOG a warning and SKIP — existing
 * committed public/data/icons/ stays intact, and data:build's other 5 outputs
 * still build. Regeneration requires the local dump.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import sharp from 'sharp';
import type { SkillRecord, SupportCardRecord, UmaRecord } from '@/core/types';
import { PUBLIC_DATA_DIR, readJson, REPO_ROOT, writeJsonDeterministic } from './lib/io';
import { computeRankSpriteMap, rankIconFilename, rankLabelsOrdered } from './lib/rank-sprites';

/** Source PNG dump (gitignored). See docs/provenance.md §2 + §7. */
export const ICON_DUMP_DIR = join(REPO_ROOT, 'spikes', 'repos', 'uma-tools', 'icons');

/**
 * Rank-rating badge atlas (gitignored vendored input). Single sprite sheet
 * `Rank_tex.png` from daftuyda/UmaTools (provenance §2.1); the per-badge rects
 * live in `scripts/lib/rank-sprites.ts`. Refresh: download
 * https://raw.githubusercontent.com/daftuyda/UmaTools/main/assets/Rank_tex.png
 * to this path, then `pnpm data:build` (or `tsx scripts/build-icons.ts`).
 */
export const RANK_ATLAS_FILE = join(REPO_ROOT, 'spikes', 'repos', 'daftuyda-umatools', 'Rank_tex.png');

/**
 * Coloured stat-tile sources (gitignored vendored input): `stat-{spd,sta,pow,
 * gut,wit}.png`, the in-game `utx_ico_obtain_00..04` sprites (glyph on a colour
 * tile) extracted from the Global client (provenance §2.1). When present, these
 * OVERRIDE the white-glyph `status_0n.png` for the `stat-*` UI icons; absent →
 * fall back to the white dump source (CI keeps the committed coloured webps).
 */
export const COLOR_STAT_ICON_DIR = join(REPO_ROOT, 'spikes', 'assets', 'stat-icons-colored');

/**
 * Uma portrait sources extracted from the Global client (gitignored vendored
 * input): `<umaId>.png`, the game-native `trained_chr_icon_<charaId>_<assetId>_02`
 * textures. The uma-tools dump horizontally STRETCHED these (wide gold frame);
 * the game natives are correctly proportioned, so when present they OVERRIDE the
 * dump source per umaId. Absent → fall back to the dump (CI keeps committed webps).
 */
export const UMA_ICON_GAME_DIR = join(REPO_ROOT, 'spikes', 'assets', 'uma-icons-game');
const ICONS_OUT_DIR = join(PUBLIC_DATA_DIR, 'icons');
/**
 * Support-card full art, web-sized (512px WebP), committed at
 * `public/data/card-art/<cardId>.webp`. NOT produced by this dump pipeline —
 * extracted + resized from the Global client by the asset-extraction tool
 * (provenance §2.1 / asset-acquisition memory). `buildIcons` only INDEXES the
 * committed files into the manifest's `cardArt` array.
 */
const CARD_ART_DIR = join(PUBLIC_DATA_DIR, 'card-art');
// Build into a sibling staging dir and swap on success, so a partial/corrupt
// dump that throws mid-build can never destroy the committed icons.
const ICONS_STAGING_DIR = join(PUBLIC_DATA_DIR, 'icons.staging');

/** WebP quality (plan §4: sharp q80, visually near-lossless on flat game art). */
const WEBP_QUALITY = 80;
const ICON_SWAP_RETRIES = 5;

/** Cards that exist in the dump ONLY as uppercase `Support_card_s_…` (provenance §2). */
const UPPERCASE_SUPPORT_CARD_IDS: ReadonlySet<string> = new Set(['30024', '30061']);

/**
 * umaIds whose trained icon asset id differs from the umaId itself. The asset id
 * is a per-character OUTFIT CATALOGUE id, not derivable from the umaId — without
 * an entry here the resolver silently falls back to the base `chr_icon_<charaId>`
 * school-uniform portrait, so an alt outfit ships the wrong art.
 *
 * ⚠ An existing `trained_chr_icon_<charaId>_<umaId>_02.png` does NOT prove that it
 * is this uma's art. The asset ids share the umaId number space, so `106802` the
 * ASSET is card 106803, while card 106802 (Kitasan Black, New Year) wears asset
 * `106810`. Trusting the name match swapped the `…02`/`…03` outfits of 13
 * characters until 2026-12-23.
 *
 * DERIVATION (re-run this when the dump or umas.json gains outfits):
 *  1. Global umas: `race_dress_id` at the highest rarity in `card_rarity_data` of the
 *     client's `master.mdb` (plain SQLite) IS the asset id. This is authoritative.
 *  2. JP-ahead umas: take the character's remaining asset ids. One uma and one
 *     asset left forces the pairing.
 *  3. Otherwise pair them by LOOKING at the art, against a source keyed by card id
 *     (umamusu.wiki `Game_Playable_Icon_<umaId>`). Id ordering is NOT a valid
 *     tiebreak (`100402`→`100430` but `100403`→`100410`).
 *
 * Known to have NO trained art in the dump (base-portrait fallback is correct):
 * 102203 Fine Motion, 102503 Manhattan Cafe, 107703 Narita Top Road,
 * 111602 Gentildonna, 113401 Curren Bouquetd'or.
 */
export const UMA_TRAINED_ICON_ID_OVERRIDES: Readonly<Record<string, string>> = {
  '100102': '100130',
  '100103': '100102',
  '100202': '100230',
  '100303': '100343',
  '100402': '100430',
  '100403': '100410',
  '100502': '100520',
  '100503': '100550',
  '100602': '100646',
  '100603': '100602',
  '100702': '100730',
  '100703': '100702',
  '100802': '100846',
  '100902': '100946',
  '101002': '101023',
  '101003': '101013',
  '101102': '101116',
  '101103': '101102',
  '101202': '101226',
  '101303': '101330',
  '101402': '101416',
  '101502': '101510',
  '101702': '101743',
  '101802': '101826',
  '101902': '101940',
  '102002': '102020',
  '102102': '102143',
  '102202': '102226',
  '102302': '102346',
  '102303': '102302',
  '102402': '102426',
  '102403': '102440',
  '102502': '102513',
  '102602': '102613',
  '102702': '102713',
  '102802': '102840',
  '102902': '102913',
  '103002': '103040',
  '103003': '103002',
  '103102': '103113',
  '103103': '103102',
  '103202': '103230',
  '103203': '103202',
  '103302': '103346',
  '103402': '103443',
  '103502': '103516',
  '103503': '103502',
  '103602': '103640',
  '103702': '103713',
  '103703': '103730',
  '103802': '103826',
  '103902': '103943',
  '104002': '104043',
  '104003': '104002',
  '104102': '104150',
  '104103': '104120',
  '104202': '104240',
  '104402': '104426',
  '104502': '104540',
  '104503': '104550',
  '104603': '104650',
  '104702': '104723',
  '104802': '104823',
  '104803': '104840',
  '104902': '104946',
  '105002': '105016',
  '105003': '105002',
  '105102': '105126',
  '105202': '105210',
  '105302': '105323',
  '105502': '105540',
  '105602': '105623',
  '105702': '105710',
  '105802': '105840',
  '105902': '105923',
  '106002': '106050',
  '106003': '106010',
  '106102': '106150',
  '106103': '106126',
  '106202': '106250',
  '106302': '106310',
  '106402': '106446',
  '106502': '106520',
  '106702': '106710',
  '106703': '106702',
  '106802': '106810',
  '106803': '106802',
  '106902': '106920',
  '107102': '107120',
  '107202': '107250',
  '107402': '107446',
  '107602': '107610',
  '107702': '107746',
  '107802': '107813',
  '108202': '108220',
  '108302': '108340',
  '108402': '108420',
  '108502': '108520',
  '108602': '108626',
  '108702': '108713',
  '108802': '108830',
  '108902': '108930',
  '109102': '109130',
  '109302': '109323',
  '109402': '109450',
  '109802': '109850',
  '109902': '109930',
  '110202': '110213',
  '110402': '110410',
  '110502': '110523',
  '110602': '110623',
  '110702': '110720',
  '111002': '111026',
  '111902': '111946',
  '112402': '112410',
};

export interface IconManifest {
  dataVersion: string;
  format: 'webp';
  /** Available skill iconIds (sorted). */
  skill: string[];
  /** Available support cardIds (sorted). */
  card: string[];
  /** Available uma umaIds (sorted). */
  uma: string[];
  /** Available small UI icon ids. */
  ui: string[];
  /** Available rank-rating badge labels (G … LS24, ascending order). */
  rank: string[];
  /** Available support-card full-art ids (public/data/card-art/<id>.webp). */
  cardArt: string[];
  /** umaIds that fell back to the base chr_icon (no outfit-specific trained icon). */
  _fallbackUmas: string[];
}

const UI_ICON_SOURCES: Record<string, string> = {
  'apt-G': 'utx_ico_statusrank_00.png',
  'apt-F': 'utx_ico_statusrank_01.png',
  'apt-E': 'utx_ico_statusrank_02.png',
  'apt-D': 'utx_ico_statusrank_03.png',
  'apt-C': 'utx_ico_statusrank_04.png',
  'apt-B': 'utx_ico_statusrank_05.png',
  'apt-A': 'utx_ico_statusrank_06.png',
  'apt-S': 'utx_ico_statusrank_07.png',
  'stat-spd': 'status_00.png',
  'stat-sta': 'status_01.png',
  'stat-pow': 'status_02.png',
  'stat-gut': 'status_03.png',
  'stat-wit': 'status_04.png',
  'mood--2': 'global/utx_ico_motivation_m_00.png',
  'mood--1': 'global/utx_ico_motivation_m_01.png',
  'mood-0': 'global/utx_ico_motivation_m_02.png',
  'mood-1': 'global/utx_ico_motivation_m_03.png',
  'mood-2': 'global/utx_ico_motivation_m_04.png',
};

/**
 * Support-card TYPE tiles that exist ONLY as the coloured in-game sprite (no
 * white-glyph equivalent in the uma-tools dump): the Friend ("Pal") and Group
 * types — `utx_ico_obtain_05/06` from `atlas/common/common`, alongside the 5
 * coloured stat tiles. Sourced from `COLOR_STAT_ICON_DIR/<id>.png` only.
 */
const COLOR_ONLY_STAT_IDS = ['stat-friend', 'stat-group'] as const;

// ---------------------------------------------------------------------------
// Pure source-filename resolvers (unit-tested in build-icons.test.ts)
// ---------------------------------------------------------------------------

/** skill/utx_ico_skill_<iconId padded to ≥5>.png (the two 7-digit ids are a no-op pad). */
export function skillSourceFile(iconId: string): string {
  return `skill/utx_ico_skill_${iconId.padStart(5, '0')}.png`;
}

/**
 * support/support_card_s_<cardId>.png — but 30024 / 30061 only exist uppercase
 * in the dump, so resolve those to the capital-S filename (output is always
 * lowercased by the caller).
 */
export function supportSourceFile(cardId: string): string {
  const stem = UPPERCASE_SUPPORT_CARD_IDS.has(cardId)
    ? `Support_card_s_${cardId}`
    : `support_card_s_${cardId}`;
  return `support/${stem}.png`;
}

/**
 * uma source resolver with the trained → base fallback. `trainedExists` answers
 * whether the relative trained icon path exists (injected so this stays
 * pure/testable). Returns the relative source path + whether the base chr_icon
 * fallback was used.
 */
export function umaSourceFile(
  umaId: string,
  charaId: string,
  trainedExists: (relPath: string) => boolean,
): { source: string; fallback: boolean } {
  const iconAssetId = UMA_TRAINED_ICON_ID_OVERRIDES[umaId] ?? umaId;
  const trained = `chara/trained_chr_icon_${charaId}_${iconAssetId}_02.png`;
  if (UMA_TRAINED_ICON_ID_OVERRIDES[umaId]) return { source: trained, fallback: false };
  if (trainedExists(trained)) return { source: trained, fallback: false };
  return { source: `chara/chr_icon_${charaId}.png`, fallback: true };
}

/**
 * Every OTHER portrait the dump has for this character: the base chr_icon plus the
 * trained `_02` icons that are not `source`. A game-native file matching one of
 * these was saved under the wrong umaId.
 */
export function otherPortraitFiles(
  charaId: string,
  source: string,
  charaFiles: readonly string[],
): string[] {
  return charaFiles
    .filter(
      (f) =>
        f === `chr_icon_${charaId}.png` ||
        (f.startsWith(`trained_chr_icon_${charaId}_`) && f.endsWith('_02.png')),
    )
    .map((f) => `chara/${f}`)
    .filter((rel) => rel !== source);
}

/** Edge length of the greyscale sample used to compare two portraits. */
const PORTRAIT_SAMPLE_EDGE = 16;

/**
 * Mean absolute per-pixel difference of two equal-length greyscale samples (0 =
 * identical, 255 = inverted). Deliberately crude: it only has to separate "this
 * is literally the same artwork" from "this is a different outfit".
 */
export function portraitDistance(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length) {
    throw new Error(`portraitDistance: sample length mismatch (${a.length} vs ${b.length}).`);
  }
  let total = 0;
  for (let i = 0; i < a.length; i++) total += Math.abs((a[i] ?? 0) - (b[i] ?? 0));
  return Math.round(total / a.length);
}

/**
 * Distance below which a game-native portrait is judged to BE a given dump icon.
 * Measured against the real dump: the two known-bad game-native files (Taiki
 * Shuttle 101002, Mejiro Dober 105902 — whose client extraction hit the same
 * missing-asset-id fallback this module has) score 0 and 2, while all 17
 * originally-correct ones score 24-45. 8 sits in the middle of that gap. Against
 * the character's other outfits the same holds: same art 0-2, different art 12+.
 */
export const BASE_PORTRAIT_MAX_DISTANCE = 8;

/**
 * Should the vendored game-native portrait win over the uma-tools dump?
 *
 * Normally yes — it is the same artwork at correct proportions (provenance §2.1).
 * The exception is a game-native file that is itself just the base chr_icon while
 * the dump holds the uma's REAL trained outfit art: preferring it there would
 * silently shadow `UMA_TRAINED_ICON_ID_OVERRIDES` and ship the school-uniform
 * portrait. The same goes for a file showing a DIFFERENT outfit: the client
 * extraction saved asset `100102` under uma 100102, which is really 100103's art.
 * Correct art beats correct proportions.
 */
export function preferGameNativePortrait(opts: {
  gameIconExists: boolean;
  dumpHasTrainedArt: boolean;
  gameIconShowsOtherArt: boolean;
}): boolean {
  if (!opts.gameIconExists) return false;
  return !(opts.dumpHasTrainedArt && opts.gameIconShowsOtherArt);
}

// ---------------------------------------------------------------------------
// Build (impure: reads the dump, converts via sharp, writes WebP + manifest)
// ---------------------------------------------------------------------------

/**
 * Convert one source PNG → WebP at the given output path (deterministic given
 * same input). Optional `resize` forces a fixed output size (fit:'fill') — used
 * to re-aspect the square uma portraits (provenance §2.1).
 */
async function convertToWebp(
  sourceAbs: string,
  outAbs: string,
  resize?: { width: number; height: number },
): Promise<void> {
  let img = sharp(sourceAbs);
  if (resize) img = img.resize(resize.width, resize.height, { fit: 'fill' });
  await img.webp({ quality: WEBP_QUALITY, effort: 4 }).toFile(outAbs);
}

/**
 * Uma portrait output size — the source icons are square 256², but they read as
 * slightly stretched-wide, so the committed webp is re-aspected to 0.9 (230×256).
 */
const UMA_ICON_OUTPUT = { width: 230, height: 256 } as const;

/**
 * Slice the Rank_tex.png atlas into one WebP per rank badge (G … LS24) under
 * `outDir`. Returns the ordered label list for the manifest. Throws if the
 * gitignored atlas is absent (consistent with the other source-missing guards;
 * the whole build already self-skips when the icon dump is absent in CI).
 */
async function sliceRankIcons(outDir: string): Promise<string[]> {
  if (!existsSync(RANK_ATLAS_FILE)) {
    throw new Error(
      `build-icons: missing rank atlas ${RANK_ATLAS_FILE}. Download Rank_tex.png from ` +
        'daftuyda/UmaTools (provenance §2.1) to that path, then rebuild.',
    );
  }
  mkdirSync(outDir, { recursive: true });
  const rects = computeRankSpriteMap();
  for (const [label, r] of Object.entries(rects)) {
    await sharp(RANK_ATLAS_FILE)
      .extract({ left: r.x, top: r.y, width: r.w, height: r.h })
      .webp({ quality: WEBP_QUALITY, effort: 4 })
      .toFile(join(outDir, `${rankIconFilename(label)}.webp`));
  }
  return rankLabelsOrdered();
}

/** Greyscale PORTRAIT_SAMPLE_EDGE² sample of one image, for `portraitDistance`. */
async function portraitSample(sourceAbs: string): Promise<number[]> {
  const raw = await sharp(sourceAbs)
    .flatten({ background: '#ffffff' })
    .resize(PORTRAIT_SAMPLE_EDGE, PORTRAIT_SAMPLE_EDGE, { fit: 'fill' })
    .greyscale()
    .raw()
    .toBuffer();
  return [...raw];
}

/** Is `sourceAbs` the same artwork as any of `candidates`? */
async function matchesAnyPortrait(sourceAbs: string, candidates: string[]): Promise<boolean> {
  const sample = await portraitSample(sourceAbs);
  for (const candidate of candidates) {
    if (portraitDistance(sample, await portraitSample(candidate)) <= BASE_PORTRAIT_MAX_DISTANCE) {
      return true;
    }
  }
  return false;
}

/** Remove + recreate an output kind dir so a rebuild can't leave stale icons behind. */
function freshDir(abs: string): void {
  rmSync(abs, { recursive: true, force: true });
  mkdirSync(abs, { recursive: true });
}

export async function buildIcons(opts: { dataVersion: string }): Promise<void> {
  if (!existsSync(ICON_DUMP_DIR)) {
    console.warn(
      `build-icons: source dump ${ICON_DUMP_DIR} is absent — SKIPPING icon regeneration. ` +
        'CI/Pages builds use the committed public/data/icons/; regeneration needs the local ' +
        'uma-tools dump (gitignored, provenance §2/§7). The other public/data outputs are unaffected.',
    );
    return;
  }

  const skills = readJson<SkillRecord[]>(join(PUBLIC_DATA_DIR, 'skills.json'));
  const cards = readJson<SupportCardRecord[]>(join(PUBLIC_DATA_DIR, 'support_cards.json'));
  const umas = readJson<UmaRecord[]>(join(PUBLIC_DATA_DIR, 'umas.json'));

  const trainedExists = (relPath: string): boolean => existsSync(join(ICON_DUMP_DIR, relPath));
  const srcAbs = (relPath: string): string => join(ICON_DUMP_DIR, relPath);

  // JP-ahead content (server:'jp') references icons the Global-scoped uma-tools
  // dump does not carry. Those are EXPECTED-missing → warn + skip (GameIcon falls
  // back to its placeholder, and the icon lands when the dump next refreshes).
  // A missing GLOBAL icon is a real regression → still throws. Skipped ids are
  // dropped from the manifest so it never claims an icon that isn't on disk.
  const globalSkillIconIds = new Set(
    skills.filter((s) => s.server === 'global').map((s) => s.iconId),
  );
  const skippedSkillIcons = new Set<string>();
  const skippedCards = new Set<string>();
  const skippedUmas = new Set<string>();

  // --- skill icons (dedup by iconId; ~56 distinct, not 578) -----------------
  const skillIconIds = [...new Set(skills.map((s) => s.iconId))].sort(
    (a, b) => Number(a) - Number(b),
  );
  freshDir(ICONS_STAGING_DIR);
  mkdirSync(join(ICONS_STAGING_DIR, 'skill'), { recursive: true });
  for (const iconId of skillIconIds) {
    const src = srcAbs(skillSourceFile(iconId));
    if (!existsSync(src)) {
      if (globalSkillIconIds.has(iconId)) {
        throw new Error(`build-icons: missing skill icon source ${src} (iconId ${iconId}).`);
      }
      skippedSkillIcons.add(iconId); // JP-only icon absent from the Global dump — skip
      continue;
    }
    await convertToWebp(src, join(ICONS_STAGING_DIR, 'skill', `${iconId}.webp`));
  }

  // --- support card chips (keyed by cardId; lowercase the 2 case-variants) --
  const serverByCardId = new Map(cards.map((c) => [c.cardId, c.server]));
  const cardIds = [...new Set(cards.map((c) => c.cardId))].sort((a, b) => Number(a) - Number(b));
  mkdirSync(join(ICONS_STAGING_DIR, 'support'), { recursive: true });
  for (const cardId of cardIds) {
    const src = srcAbs(supportSourceFile(cardId));
    if (!existsSync(src)) {
      if (serverByCardId.get(cardId) === 'global') {
        throw new Error(`build-icons: missing support card source ${src} (cardId ${cardId}).`);
      }
      skippedCards.add(cardId); // JP-ahead card absent from the Global dump — skip
      continue;
    }
    // Output is always lowercase <cardId>.webp regardless of source case.
    await convertToWebp(src, join(ICONS_STAGING_DIR, 'support', `${cardId}.webp`));
  }

  // --- uma portraits (trained _02 → base chr_icon fallback) -----------------
  const umaIds = [...new Set(umas.map((u) => u.umaId))].sort((a, b) => Number(a) - Number(b));
  const charaByUmaId = new Map(umas.map((u) => [u.umaId, u.charaId]));
  const serverByUmaId = new Map(umas.map((u) => [u.umaId, u.server]));
  const fallbackUmas: string[] = [];
  const charaFiles = readdirSync(join(ICON_DUMP_DIR, 'chara'));
  mkdirSync(join(ICONS_STAGING_DIR, 'uma'), { recursive: true });
  for (const umaId of umaIds) {
    const charaId = charaByUmaId.get(umaId);
    if (charaId === undefined) {
      throw new Error(`build-icons: uma ${umaId} has no charaId in umas.json.`);
    }
    // Prefer the correctly-proportioned game-native portrait when vendored;
    // otherwise use the uma-tools dump (which stretches the icon — provenance §2.1).
    // A game-native file that shows the base chr_icon or another outfit does NOT
    // win over the right art in the dump (see `preferGameNativePortrait`).
    const gameIcon = join(UMA_ICON_GAME_DIR, `${umaId}.png`);
    const { source, fallback } = umaSourceFile(umaId, charaId, trainedExists);
    const gameIconExists = existsSync(gameIcon);
    const dumpHasTrainedArt = !fallback && existsSync(srcAbs(source));
    const gameIconShowsOtherArt =
      gameIconExists &&
      dumpHasTrainedArt &&
      (await matchesAnyPortrait(
        gameIcon,
        otherPortraitFiles(charaId, source, charaFiles).map(srcAbs).filter(existsSync),
      ));

    let src: string;
    if (preferGameNativePortrait({ gameIconExists, dumpHasTrainedArt, gameIconShowsOtherArt })) {
      src = gameIcon;
    } else {
      src = srcAbs(source);
      if (!existsSync(src)) {
        if (serverByUmaId.get(umaId) === 'global') {
          throw new Error(`build-icons: missing uma portrait source ${src} (umaId ${umaId}).`);
        }
        skippedUmas.add(umaId); // JP-ahead uma absent from the Global dump — skip
        continue;
      }
      if (fallback) fallbackUmas.push(umaId);
    }
    await convertToWebp(src, join(ICONS_STAGING_DIR, 'uma', `${umaId}.webp`), UMA_ICON_OUTPUT);
  }

  const uiIconEntries = Object.entries(UI_ICON_SOURCES).sort(([a], [b]) => a.localeCompare(b));
  const uiIconIds = [...uiIconEntries.map(([id]) => id), ...COLOR_ONLY_STAT_IDS].sort((a, b) =>
    a.localeCompare(b),
  );
  mkdirSync(join(ICONS_STAGING_DIR, 'ui'), { recursive: true });
  for (const [id, relPath] of uiIconEntries) {
    // Prefer the coloured stat tile (utx_ico_obtain_*) when the vendored source
    // is present; otherwise fall back to the white-glyph dump source.
    const coloredStat = join(COLOR_STAT_ICON_DIR, `${id}.png`);
    const src = id.startsWith('stat-') && existsSync(coloredStat) ? coloredStat : srcAbs(relPath);
    if (!existsSync(src)) {
      throw new Error(`build-icons: missing UI icon source ${src} (id ${id}).`);
    }
    await convertToWebp(src, join(ICONS_STAGING_DIR, 'ui', `${id}.webp`));
  }
  // Coloured-only type tiles (Friend/Pal + Group) — no white dump fallback.
  for (const id of COLOR_ONLY_STAT_IDS) {
    const src = join(COLOR_STAT_ICON_DIR, `${id}.png`);
    if (!existsSync(src)) {
      throw new Error(
        `build-icons: missing coloured type-tile source ${src} (id ${id}). ` +
          'Extract it from the Global client (provenance §2.1).',
      );
    }
    await convertToWebp(src, join(ICONS_STAGING_DIR, 'ui', `${id}.webp`));
  }

  // --- rank-rating badges (sliced from the single Rank_tex.png atlas) -------
  const rankLabels = await sliceRankIcons(join(ICONS_STAGING_DIR, 'rank'));

  // --- card art (committed externally; just index it into the manifest) -----
  const cardArtIds = existsSync(CARD_ART_DIR)
    ? readdirSync(CARD_ART_DIR)
        .filter((f) => f.endsWith('.webp'))
        .map((f) => f.slice(0, -'.webp'.length))
        .sort((a, b) => Number(a) - Number(b))
    : [];

  // Manifest lists only icons actually on disk — drop the skipped JP-ahead ids
  // so GameIcon never requests a webp that was never written.
  const manifestSkill = skillIconIds.filter((id) => !skippedSkillIcons.has(id));
  const manifestCards = cardIds.filter((id) => !skippedCards.has(id));
  const manifestUmas = umaIds.filter((id) => !skippedUmas.has(id));
  const totalSkipped = skippedSkillIcons.size + skippedCards.size + skippedUmas.size;
  if (totalSkipped > 0) {
    console.warn(
      `build-icons: skipped ${totalSkipped} JP-ahead icon(s) absent from the Global dump ` +
        `(${skippedSkillIcons.size} skill, ${skippedCards.size} card, ${skippedUmas.size} uma) — ` +
        'GameIcon falls back to its placeholder until the dump refreshes.',
    );
  }

  const manifest: IconManifest = {
    dataVersion: opts.dataVersion,
    format: 'webp',
    skill: manifestSkill,
    card: manifestCards,
    uma: manifestUmas,
    ui: uiIconIds,
    rank: rankLabels,
    cardArt: cardArtIds,
    _fallbackUmas: fallbackUmas,
  };
  writeJsonDeterministic(join(ICONS_STAGING_DIR, 'icon-manifest.json'), manifest);

  // Atomic swap: only now, with every file converted and the manifest written,
  // do we replace the committed icons. A throw above leaves them untouched.
  await swapIconsDir();

  const onDiskBytes = dirBytes(ICONS_OUT_DIR);
  console.log(
    `public/data/icons written: ${manifestSkill.length} skill, ${manifestCards.length} support, ` +
      `${manifestUmas.length} uma (${fallbackUmas.length} chr_icon fallbacks), ${rankLabels.length} rank, ` +
      `${cardArtIds.length} card-art, ` +
      `${(onDiskBytes / 1024 / 1024).toFixed(2)} MB total.`,
  );
  if (fallbackUmas.length > 0) {
    console.log(`  fallback umas (no trained _02 icon): ${fallbackUmas.join(', ')}`);
  }
}

async function swapIconsDir(): Promise<void> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= ICON_SWAP_RETRIES; attempt += 1) {
    try {
      rmSync(ICONS_OUT_DIR, { recursive: true, force: true });
      renameSync(ICONS_STAGING_DIR, ICONS_OUT_DIR);
      return;
    } catch (err) {
      lastError = err;
      if (attempt === ICON_SWAP_RETRIES) break;
      await sleep(150 * (attempt + 1));
    }
  }
  try {
    rmSync(ICONS_OUT_DIR, { recursive: true, force: true });
    cpSync(ICONS_STAGING_DIR, ICONS_OUT_DIR, { recursive: true });
    rmSync(ICONS_STAGING_DIR, { recursive: true, force: true });
  } catch {
    throw lastError;
  }
}

/** Recursive on-disk byte size of a directory (for the build summary). */
function dirBytes(dir: string): number {
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    total += entry.isDirectory() ? dirBytes(abs) : statSync(abs).size;
  }
  return total;
}

const isMain = (process.argv[1] ?? '').replace(/\\/g, '/').endsWith('scripts/build-icons.ts');
if (isMain) {
  // Standalone run uses the same dataVersion convention as build-all.
  import('./fetch-borrowed')
    .then(({ UPSTREAM_COMMIT }) =>
      buildIcons({ dataVersion: `global-${UPSTREAM_COMMIT.slice(0, 8)}` }),
    )
    .catch((err: unknown) => {
      console.error(err);
      process.exitCode = 1;
    });
}
