# Data + Timeline Refresh Runbook

How to keep the game data and CM timeline from rotting. Run the procedure whose
trigger applies. All commands run from the repo root.

---

## 0. Refresh Global umas, cards and skills from the installed game

**Trigger:** a Global game update, or a new banner that the app doesn't show yet.
Do this on a computer with the Global Steam client. Start the game once first, so
that it downloads its newest data; it may stay open while you run the commands.

```sh
pnpm data:fetch                                     # first time, or if scripts/borrowed/ may be old
git checkout -- scripts/borrowed/.gitignore         # the fetch rewrites this tracked file
pnpm data:game                                      # read the game, print what changed
pnpm data:build                                     # rebuild public/data/
pnpm typecheck && pnpm test && pnpm build
```

`pnpm data:game` copies the game's `master.mdb` (plain SQLite, in
`%USERPROFILE%\AppData\LocalLow\Cygames\Umamusume\master\`) to a temporary folder,
reads only the copy, and saves what the build needs in `scripts/borrowed/game/`
(gitignored). To read another Global `master.mdb`, pass its path. It refuses a file
that lacks records already marked Global here: that is an old copy or another region's.

**What comes from the game**, for every uma, card and skill in it:

| Data | Used for |
|---|---|
| Release dates | `server` and `releaseDate` (below) |
| Uma names, titles, aptitudes, growth | `umas.json` |
| Each uma's unique, starting and potential skills | `uma_skills.json` |
| Card names, types, passives, hint pools, unique effects | `support_cards.json`, `card_effects.json`, `card_unique_effects.json` |
| Skill names, costs, icons, families, conditions, scenarios, descriptions | `skills.json`, `skill_categories.json`, `skill_details.json` |

**Release rule.** An item dated on or before the day you ran `data:game` becomes
`server:'global'`. A later date keeps it `server:'jp'` with that announced date, so
the app hides it until the day and then shows it without another refresh (the SP
optimizer is the exception: it counts only `global` skills, so it needs the next
refresh). Items the game holds back (dated 2099) stay `jp` with no date. A skill is
out when its first source is: an uma, a card, or for an evolved skill both the uma
and the evolution. Dates are whole UTC days, but banners open at 22:00 UTC, so on the
release day the app is up to 22 hours early: publish a refresh for that day after 22:00.

**Champions Meetings.** The report also prints a ready-made entry for every CM newer
than the latest one on the timeline, and names any recorded CM that differs from the
game. Paste the entries into `data-overrides/timeline_overrides.json`, add the JP date
of the third CM after the newest to `data-overrides/jp-schedule.json` (§2b), then run
`pnpm data:build`.

**What the game file does not have**, and the report lists what is missing:

| Missing | Where it comes from | What to do |
|---|---|---|
| Card event skills | GameTora snapshot + Tachyons-lab (provenance §4) | Add them in `card_source_overrides.json` |
| Uma career events | `uma_events.json` (provenance §10) | Rebake by hand |
| Japanese names, JP-ahead records | GameTora snapshot, frozen at the July 2026 pin | Nothing newer is available |
| Icons | the local uma-tools dump (provenance §2.1) | `pnpm tsx scripts/build-icons.ts` where the dump is |
| Card full art | extracted from the client (provenance §2.1) | Extract and add it to `public/data/card-art/` |

**If a step complains:**

- *"skills the sim engine has other values for"* in the report: the engine has its own
  frozen skill data, so these simulate slightly off. If a Global patch changed them,
  record it (§4); `scripts/rebalance-datamine/` can diff the two files directly.
- *"Already out on Global, so delete their release dates from data-overrides/"*: a
  hand-entered date that the game has caught up with. Delete it and rebuild.
- `skillSort.test.ts` names an icon: place it (`docs/skill-icon-sort-workflow.md`).

---

## 1. Pin bump (new umalator-global release)

> **On hold since 2026-08-12:** the upstream repository was rewritten and no longer
> publishes game data (provenance §1.3). Use §0 for Global umas, cards and skills.
> The pinned files still supply courses, CM presets, the GameTora snapshot and the
> skill values the engine was built with.

**Trigger:** a new `jalbarrang/umalator-global` tag appears, or the upstream
skills/cards dataset has updated content you want to pull.

**Since the 2026-07-10 Rust/WASM re-platform, ONE pin covers both the compiled
engine and the borrowed game data.** A pin bump now rebuilds `public/data/`
**and** the wasm engine together (there is no longer a "data-only" bump — the
old "sim engine is pinned separately" carve-out is gone). If you only want the
newer *data* and not the newer engine physics, that's a deliberate split you
have to engineer by hand; the default is: bump everything to one pin.

**Step 1 — update the pin.**

In `scripts/fetch-borrowed.ts`, update `UPSTREAM_COMMIT` to the full 40-char
SHA of the new upstream commit. `DATA_VERSION` flows automatically:

```ts
// scripts/fetch-borrowed.ts
export const UPSTREAM_COMMIT = '<new-full-sha>';
// DATA_VERSION = `global-${UPSTREAM_COMMIT.slice(0, 8)}` — auto-derived, do not touch
```

Update `TACHYONS_COMMIT` in the same file if jechto/Tachyons-lab has a newer
commit touching `front/src/app/data/data.json`. (It is a separate repo with its
own pin — at the 2026-07-10 re-platform refresh it was bumped to its 2026-07-01
commit `1e8692a3…`; only `UPSTREAM_COMMIT` is the unified app+engine pin
`484539f5…`.)

**Step 1b — bump the engine-data date.**

In `src/sim/enginePin.ts`, update `ENGINE_DATA_DATE` to the new pin's baked
master.mdb date (the date of the game-data version the engine compiled against —
e.g. game data `10006860` → `'2026-07-09'`). This gates the rebalance-patch
pin-lag system (`src/core/rebalance.ts` `isInPin`): a confirmed rebalance dated
on/before this date is treated as already-computed-by-the-engine (no
`skillPatches` injection, no "engine pin pending" chip). Get it wrong low and
in-pin patches double-apply; wrong high and real pin-lag patches stop applying.

**Step 2 — fetch + build data, then rebuild the engine.**

```sh
pnpm data:fetch
pnpm data:build
pnpm sim:build      # rebuild the wasm engine at the new pin (see prereqs below)
```

`pnpm data:fetch` downloads the pinned upstream files into `scripts/borrowed/`
(gitignored; skipped for `localOnly` files — see below). `pnpm data:build`
normalises, merges all `data-overrides/` files, and emits `public/data/`.
`pnpm sim:build` recompiles the Rust engine to wasm + rebuilds the wrapper
bundle (`src/sim/vendor/pkg/` + `umalator-wasm.bundle.mjs`) — this needs the
Rust toolchain and the engine patch re-applied to the fresh clone; see
`src/sim/vendor/README.md` for the toolchain prereqs and the exact
checkout-`484539f5`-then-`git apply engine-patches/2026-07-10-multifire-rust.patch`
flow. **A pin bump can move simulated numbers** — that is expected (new upstream
physics + fresh data), not a regression; re-baseline `src/sim/fidelity.test.ts`
deliberately (see mechanics-notes §12) and record the deltas.

**Step 3 — reconcile `card_additions.json` on a duplicate-id failure.**

If `pnpm data:build` throws:

```
card_additions record "<id>": already emitted by the generator — the upstream pin caught up; delete this addition.
```

the new upstream commit now includes that card. Open
`data-overrides/card_additions.json` and delete the stale record(s) whose
`cardId` appears in the error, then rebuild:

```sh
pnpm data:build
```

The same logic applies to `skill_additions.json` for upcoming-skill inserts
(error text: `already emitted by the generator — delete this addition`).

**Step 4 — update `scripts/outputs.test.ts`.**

Set its `PINNED` constant to `global-<new8>`, and the `cm_presets.json` count if it
changed. The uma, card and skill counts are minimums, so a refresh doesn't break them.

Grep for all occurrences of the old `global-<old8>` fragment:

```sh
grep -rn "global-<old8>" src scripts
```

Replace every hit with `global-<new8>` (the first 8 chars of the new
`UPSTREAM_COMMIT`).

**Step 5 — run the full gate.**

```sh
pnpm typecheck && pnpm test && pnpm build
```

CI expects all three green. A clean build also confirms that the data pipeline
emitted valid JSON consumed by the app.

**Notes:**

- **`localOnly` files** (`relation.json`, `relation_member.json`) are not
  published on raw.githubusercontent.com and are never re-fetched by
  `pnpm data:fetch`. They live in the committed `scripts/borrowed/` copy and
  are stable game data (affinity groups). `--from-spikes` recopies them from
  the local mdb clone if you ever need to refresh them.
- **`scripts/borrowed/.gitignore` is regenerated as `*` on every fetch** (the
  fetch step rewrites it to ignore the whole re-fetchable borrowed dir).
  Files already tracked in git stay tracked (git ignores `.gitignore` for
  already-tracked paths), so a normal refresh needs no action. But **adding or
  re-adding a `localOnly` file to git requires `git add -f`** (e.g.
  `git add -f scripts/borrowed/relation.json`) — a plain `git add` is silently
  ignored by the `*` rule.
- **The engine and the data now share ONE pin** (the 2026-07-10 re-platform).
  `src/sim/vendor/` is the compiled wasm engine + wrapper bundle, rebuilt with
  `pnpm sim:build`. A pin bump rebuilds both (Step 2). Only skip `pnpm sim:build`
  if you are *deliberately* keeping the engine physics frozen while pulling
  newer data — an unusual, hand-engineered split, not the default.
- **Collision-resolution reality (learned at the re-platform pin, Task 8):** the
  first full data build against a much newer pin surfaced two pre-existing
  build-script bugs that a modest bump would have hidden. If `pnpm data:build`
  fails on the new pin, check these before assuming your override is wrong:
  (a) `scripts/merge-overrides` `DIRECT_OVERRIDE_FILES` — 4 override files were
  missing from that list (so their edits silently didn't merge); (b)
  `assertTachyonsParity` had an empty-hint-pool false-positive (the reverse
  parity check is intact — the assertion just tripped on a legitimately empty
  pool). Both are fixed on `main`; a future bump that touches those code paths
  should re-verify them rather than re-introducing the same shapes.

---

## 2. Add a confirmed CM

**Trigger:** Umamusume Global official news announces a Champions Meeting with
a confirmed date, track, and finals date.

**If the CM is already in the installed game, `pnpm data:game` prints the whole entry**
(§0). Write one by hand only for a CM announced further ahead.

### 2a — resolve the `courseId`

Open `scripts/borrowed/course_data.json` (available after `pnpm data:fetch`).
Find the entry matching racetrack, distance, and surface. Its key is the
`courseId` to use. The `cm_presets.json` entries in `public/data/` (or
`scripts/borrowed/cm-presets.json` pre-build) are also a useful cross-reference
— each preset already carries a `courseId`.

Example for CM10–15 (the first six Global CMs, added 2026-06-19):

| CM | Track + distance + surface | `courseId` |
|---|---|---|
| CM10 Aquarius Cup | Tokyo dirt 1600m (mile) | `10611` |
| CM11 Pisces Cup | Hanshin turf 3200m (long) | `10914` |
| CM12 Aries Cup | Nakayama turf 2000m (medium) | `10504` |
| CM13 Taurus Cup | Tokyo turf 2400m (medium) | `10606` |
| CM14 Gemini Cup | Tokyo turf 1600m (mile) | `10602` |
| CM15 Cancer Cup | Hanshin turf 2200m (medium) | `10906` |

### 2b — append the `TimelineEntry` to `data-overrides/timeline_overrides.json`

Unknown `id` values are **inserted** as full entries; known `id` values are
patched. For a new CM, insert a full entry:

```jsonc
// data-overrides/timeline_overrides.json → entries array
{
  "id": "cm16-leo-cup",          // kebab-case: cm<N>-<name>-cup
  "type": "cm",
  "title": "Leo Cup",
  "dates": {
    "start": "2026-07-12",       // sign-ups open
    "round1": "2026-07-15",      // Round 1 opens (sets the prediction clock and what the CM can use)
    "finals": "2026-07-19",      // the final round opens (drives sorting)
    "end": "2026-07-21"          // the event closes (drives currentCm)
  },
  "cm": {
    "cmNumber": 16,
    "courseId": "<id from step 2a>",
    "trackSummary": "<human label, e.g. Tokyo turf 2400m (medium)>",
    "conditions": {                // the planner derives the race chooser's
      "ground": "good",            //   ground/weather/season from HERE — the
      "weather": "cloudy",         //   timeline is the SSOT for CM conditions
      "season": "summer"           //   (omit and it falls back to defaults:
    }                              //   good / sunny / season-from-finals-month)
  },
  "tier": "official",
  "status": "confirmed",
  "source": {
    "kind": "official_news",
    "url": "https://umamusume.com/news/<id>/"  // real permalink from the news post
  },
  "server": "global",
  "dataVersion": "global-271be4dc"             // current DATA_VERSION
}
```

> **Dates are UTC days**, and rounds open at 22:00 UTC. The usual pattern is sign-ups,
> Round 1 three or four days later, the finals four days after that, and the close two
> days after the finals. Predictions compare `round1` with `jpDate` in
> `data-overrides/jp-schedule.json`, which is JP's Round 1 day, so never put a sign-up
> or finals day in either. Keep `jp-schedule.json` three CMs ahead of the latest
> confirmed one: the next three are predicted from it.

> **`cm.conditions` values** (from [`src/core/raceConditions.ts`](../src/core/raceConditions.ts)):
> `ground` ∈ `firm | good | soft | heavy`, `weather` ∈ `sunny | cloudy | rainy | snowy`,
> `season` ∈ `spring | summer | fall | winter`. Since 2026-06-20 the M4 race chooser
> is a derived view of `CmPlan.cmRef`, and a `kind:'cm'` ref reads its conditions
> straight from this timeline entry — so curating `conditions` here is what makes a
> saved CM plan show the real ground/weather/season. No `cm_presets.json` / `PRESETS`
> edit is needed; adding the timeline entry auto-populates the chooser.

### 2c — regenerate

```sh
pnpm data:build
```

`timeline.json` in `public/data/` is rebuilt from the overrides file every
run; no separate step is needed.

Alternatively, `pnpm timeline:rebuild` (`tsx scripts/rebuild-timeline.ts`) runs
only the timeline step; use it if you are iterating quickly and don't want to
wait for the full build. (For the `cm_tracks.json` index — used by the timeline
synthesis to seed predicted future CMs — `pnpm timeline:import`
(`tsx scripts/import-official-news.ts && tsx scripts/import-uma-guide.ts`)
re-imports data from the structured feeds into `public/data/cm_tracks.json`.
Run it when sourcing from the official-news or uma.guide importers, not
hand-editing.)

---

## 3. Add an upcoming card or skill (JP-preview content)

**Trigger:** an upcoming support card or skill is announced in JP news and you
want the skill chart's "show upcoming" toggle to surface it for plans whose
CM date falls on or after the predicted Global release.

### Skills — `data-overrides/skill_additions.json`

Append a full `SkillRecord` to the `records` array:

```jsonc
// data-overrides/skill_additions.json → records array
{
  "skillId": "<numeric string id>",
  "nameEn": "<English name>",
  "nameJp": "<Japanese name>",
  "rarity": "white",           // "white" | "gold" | "unique" | "inherited_unique"
  "baseSpCost": 120,
  "conditions": "<conditions string from source>",
  "server": "jp",              // REQUIRED: P4 — upcoming preview
  "releaseDate": "2026-10-15", // confirmed Global release date from official news
  // OR, if only JP date is known:
  // "releaseDate": "<predictGlobalDateDefault(jpISO) result>",
  // "releaseDatePredicted": true,   // flag: this is a pace-derived estimate (P3)
  "dataVersion": "global-271be4dc"  // current DATA_VERSION
}
```

If only the JP announcement date is available, predict the Global date with:

```ts
import { predictGlobalDateDefault } from '@/core/timeline';
predictGlobalDateDefault('2026-04-10'); // → approx Global date
```

Then set `releaseDatePredicted: true` on the record so the UI can distinguish
predicted from confirmed release gates.

Rebuild:

```sh
pnpm data:build
```

The new skill appears in `public/data/skills.json` alongside the Global
records, with `server:'jp'`. The skill chart "show upcoming" toggle (Phase B)
gates on `isReleasedBy(skill, cmStartDate)` from `src/core/availability.ts` —
that predicate is already wired and ready.

**Clean-up:** when the upstream pin catches up and the skill appears in
the generated output, `pnpm data:build` will fail with:

```
skill_additions record "<skillId>": already emitted by the generator — delete this addition.
```

Delete that record from `skill_additions.json` and rebuild.

### Support cards — `data-overrides/upcoming_cards.json`

Append a full `SupportCardRecord` to the `records` array — same shape as
`card_additions.json` but `server:'jp'` + a required `releaseDate` (skills are
validated by format only, so an upcoming card may grant upcoming skills you also
add to `skill_additions.json`):

```jsonc
// data-overrides/upcoming_cards.json → records array
{
  "cardId": "<numeric string id>",
  "nameEn": "...", "charName": "...",
  "rarity": "SSR", "type": "speed",
  "perLevel": [ /* exactly 5 entries, limitBreak 0-4 */ ],
  "skills": [ { "skillId": "...", "sourceType": "hint_pool", "hintLevels": 1 } ],
  "hintPoolSize": 1,             // must equal the hint_pool entry count
  "server": "jp",               // REQUIRED: P4 — upcoming preview
  "releaseDate": "2026-10-15",  // announced Global date, else predictGlobalDateDefault(jpDate)
  "releaseDatePredicted": true, // set when releaseDate is a prediction (P3)
  "dataVersion": "global-<pin8>"
}
```

Then `pnpm data:build`. The card lands in `public/data/support_cards.json` with
`server:'jp'`. Delete the entry once it releases on Global (the build fails with
`already emitted as a Global card — move it to card_additions.json or delete`).

**Where it shows + the guard (deferred toggle):** the legacy sourcing panel
(`src/features/skill-acq/SourcingPanel.tsx`) is **guarded to Global-only cards**
(P4), so upcoming cards do NOT appear as sources there. The card-source
**"include upcoming" toggle** — which opts them in, gated by the CM date via
`isReleasedBy` — is **deferred to M4 §3** (the main-planner sourcing table). The
data pipeline + predicate are built and ready; only that toggle UI remains.

---

## 4. Record a skill rebalance

**Trigger:** JP patch notes (or, later, Global patch notes) change a skill's
conditions/modifier/duration/cooldown. This is a hand-curated history, separate
from the AUTO condition-diff detector (`detectCandidates`) that flags JP-vs-Global
skill drift on every rebuild — a curated entry here absorbs that flagged
candidate into a full versioned record instead of leaving it a placeholder.

**Global patches are datamined, not read from patch notes** (the official notes
lack the exact condition/value changes). For a Global patch, don't hand-author
the entries — use the standing feed at [`scripts/rebalance-datamine/`](../scripts/rebalance-datamine/):
diff the umalator-global git-history master.mdb extracts (engine-pin vs
post-patch) and let `gen-rebalances.mjs` emit the entries, which respect the
build-time guards so they bake clean. Full workflow in that directory's README;
the first adoption (the 2026-07-01 patch, 95 skills) came from it.

### JP patch notes land

Open `data-overrides/rebalances.json` and add a new entry (new skill) or append
a new version (skill already tracked). Full schema + validation rules:
[`data-overrides/README.md` § `rebalances.json` schema](../data-overrides/README.md#rebalancesjson-schema);
recap of the rules that bite:

- `versions` must be `ver`-ascending and unique; `ver: 1` is the **baseline** and
  must carry no `modifier`/`duration`/`cooldown` (only later versions record changes).
- `globalVer` names which version is *currently live on Global* — leave it
  pointing at the last Global-confirmed version; it does **not** move just
  because JP got a new version.
- `conditions` uses the engine condition DSL (e.g. `"corner==2"`) — same
  syntax as the rest of the skill data.
- **Honesty ladder (P3):** any version `>= 2` that sets `modifier`, `duration`,
  or `cooldown` **requires `sourceUrl`** — a conditions-only version may omit
  it, but a numeric change without a cited source fails `loadRebalances`.
- `jpDate` (when the version is JP-only) lets the shared foresight clock
  project a Global arrival; `globalDate` (once Global patch notes confirm it —
  see *Global patch notes confirm it* below) wins over that projection.

Example — adding a JP-only ver 2 to a tracked skill:

```jsonc
// data-overrides/rebalances.json
{
  "skillId": "200012",
  "globalVer": 1,               // Global is still on the baseline
  "versions": [
    { "ver": 1 },
    {
      "ver": 2,
      "jpDate": "2026-06-15",   // JP patch-note date — projects a Global arrival
      "modifier": 0.25,
      "sourceUrl": "https://umamusume.jp/news/<id>/",  // required: ver>=2 sets modifier
      "note": "JP nerf, 2026-06 balance patch"
    }
  ]
}
```

### Global patch notes confirm it

When the same change lands on Global, patch the version's own object in place:
set `globalDate` to the announced/confirmed date and flip the entry's
`globalVer` to that version's `ver`. Don't touch `jpDate` or delete it — it
stays as the historical JP record.

```jsonc
{
  "ver": 2,
  "jpDate": "2026-06-15",
  "globalDate": "2026-09-02",   // NEW: confirmed Global date, wins over projection
  "modifier": 0.25,
  "sourceUrl": "https://umamusume.jp/news/<id>/",
  "note": "JP nerf, 2026-06 balance patch"
}
```

```jsonc
{ "skillId": "200012", "globalVer": 2, "versions": [ /* ... */ ] }  // bumped from 1
```

### Rebuild (both cases)

```sh
pnpm data:build
```

**Always the FULL build, never `pnpm timeline:rebuild` alone** — this is the
same rule as confirming a CM (§2). Rebalance arrivals project on the shared
foresight calibration clock (`calibrateFromConfirmed`, one clock for record
dating, `cmSynthesis`, and rebalance `globalArrival`); a partial rebuild leaves
projected arrival dates on the stale clock even though the override file
itself changed.

**What the build produces:**

- `public/data/skills.json` — each affected `SkillRecord` gains a baked
  `rebalance: RebalanceInfo` (versions + resolved `globalArrival`/
  `globalDatePredicted` per version, from `bakeRebalances`).
- A `TimelineEntry` (`type: 'patch'`) for any version whose Global arrival
  falls on the timeline, so it shows up as a patch marker in the M3 timeline.
- The M4 skill chart/detail Δ badge and the version-history readout, driven
  off the baked `rebalance` field — no separate UI wiring needed once the
  data is baked.

As of slice 4b, the engine (sim) **does** apply the effective version's
rebalanced modifier/duration/cooldown values when running skill comparisons
(`skillPatches`, data-driven from the baked `rebalance` field — no engine
rebuild needed). After the confirmation rebuild above, sims at Current
immediately use the confirmed version's parameters (the pin-lag path: a
confirmed `globalVer ≥ 2` applies even though the in-game engine hasn't
shipped it yet).

---

## Quick reference

| Task | File(s) to edit | Command |
|---|---|---|
| Refresh Global umas, cards and skills | — | `pnpm data:game && pnpm data:build` |
| Pin bump (on hold) | `scripts/fetch-borrowed.ts` | `pnpm data:fetch && pnpm data:build` |
| Add confirmed CM | `data-overrides/timeline_overrides.json` | `pnpm data:build` |
| Add upcoming skill | `data-overrides/skill_additions.json` | `pnpm data:build` |
| Add upcoming card | `data-overrides/upcoming_cards.json` | `pnpm data:build` |
| Record a skill rebalance | `data-overrides/rebalances.json` | `pnpm data:build` |
| Full rebuild from local mdb | — | `pnpm data:build -- --from-spikes` |
