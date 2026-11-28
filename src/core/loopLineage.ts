/**
 * Loop-parenting lineage core (pure, engine-free).
 *
 * A veteran is trained from 2 parents + 4 grandparents. The game stores each
 * parent/grandparent as a frozen SNAPSHOT (card id + sparks + won saddles +
 * owner) on the child. To draw a loop we re-identify each parent snapshot:
 *
 *   1. exported parent id (`succession_trained_chara_id_N`) — authoritative, but
 *      ONLY for own snapshots: a rental's id is the friend's per-account counter
 *      and can collide with one of the user's own ids
 *   2. otherwise scoring: same outfit required; identical sparks (fixed after a
 *      career) is near-unique; race wins, the grandparents on that side, the
 *      veteran's use history and creation order corroborate
 *
 * Snapshot ownership comes from `owner_viewer_id`: 0 (or the user's own id) =
 * own, any other id = a friend's rental. Verified on a 235-veteran Global
 * export: 255 own / 215 rental parent slots, never two rentals on one veteran.
 *
 * An unmatched parent is classified, never silently called "borrowed":
 *   - borrowed   the snapshot is a friend's (owner ≠ user)
 *   - deleted    it was the user's own veteran but is no longer in the account
 *                and was never in an upload we kept (owner = user, or the other
 *                parent is a rental — only one rental is allowed per career)
 *   - unknown    the export carries no owner info; could be either. Two unknown
 *                parents can't both be rentals, so at least one was own.
 * Veterans released between uploads stay in local history, so they still match.
 *
 * Positions follow the game's SuccessionCharaPosition enum: 10/20 parents,
 * 11/12 under parent 1, 21/22 under parent 2 (umadump game_structs/enums.py).
 */
import type { Stat } from '@/core/types';

/** A parent/grandparent snapshot as stored on the child. */
export interface LineageSnap {
  cardId: string;
  factorIds: number[];
  winSaddles: number[];
  /** From `owner_viewer_id`; absent when the export doesn't carry it. */
  owner?: 'own' | 'foreign';
}

export interface LoopVeteran {
  /** trained_chara_id. */
  id: string;
  cardId: string;
  stats?: Record<Stat, number>;
  /** Exact rating score — rarely duplicated, the easiest way to find the veteran in-game. */
  rankScore?: number;
  /** ISO-ish creation time from the export (used for chronology). */
  createTime?: string;
  factorIds: number[];
  winSaddles: number[];
  /** Positions 10, 20. */
  parents: [LineageSnap | null, LineageSnap | null];
  /** Positions 11, 12, 21, 22. */
  grandparents: [LineageSnap | null, LineageSnap | null, LineageSnap | null, LineageSnap | null];
  /** Exported trained_chara_ids of the two parents, when the dump carries them
   *  (API dumps do; the umadump memory reader zeroes them). */
  parentIds?: [string | null, string | null];
  /** Card ids of the children this veteran was used (by the user) to train,
   *  from `succession_history_array`. */
  usedForCardIds?: string[];
  /** First upload that contained this veteran. */
  firstSeenAt?: string;
  /** Last upload that contained this veteran — older than the latest ⇒ released in-game. */
  lastSeenAt?: string;
}

export type MatchConfidence = 'high' | 'medium' | 'low';
export type MissingStatus = 'borrowed' | 'deleted' | 'unknown';

export interface ParentMatch {
  slot: 0 | 1;
  snap: LineageSnap;
  /** Matched roster veteran id, or null ⇒ not in the account (see `missing`). */
  vetId: string | null;
  /** Why it's not in the account; set once classified when vetId is null. */
  missing?: MissingStatus;
  confidence: MatchConfidence | null;
  score: number;
  /** Runner-up was within 5 points → user should confirm. */
  ambiguous: boolean;
  /** Decided by a manual override rather than scoring. */
  manual: boolean;
  /** Edge rebuilt from a child's grandparent data (parent of a deleted veteran). */
  reconstructed?: boolean;
  reasons: string[];
}

/** `${childId}:${slot}` → veteran id, 'borrowed', or 'deleted'. */
export type MatchOverrides = Record<string, string>;
export const overrideKey = (childId: string, slot: 0 | 1) => `${childId}:${slot}`;

const MIN_SCORE = 40;

function setEq(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  const s = new Set(a);
  return b.every((x) => s.has(x)) && new Set(b).size === s.size;
}
function jaccard(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 && b.length === 0) return 0;
  const sa = new Set(a);
  const sb = new Set(b);
  let inter = 0;
  for (const x of sa) if (sb.has(x)) inter++;
  return inter / (sa.size + sb.size - inter);
}
function sameSnap(a: LineageSnap | null | undefined, b: LineageSnap | null | undefined): boolean {
  return !!a && !!b && a.cardId === b.cardId && setEq(a.factorIds, b.factorIds);
}
/** Roster veteran that is an exact copy (outfit + sparks) of a snapshot. */
export function findExactVeteran(snap: LineageSnap, roster: readonly LoopVeteran[]): LoopVeteran | undefined {
  return roster.find((v) => v.cardId === snap.cardId && snap.factorIds.length > 0 && setEq(v.factorIds, snap.factorIds));
}

/** Score a roster veteran as the source of the child's parent snapshot. */
export function scoreCandidate(
  child: LoopVeteran,
  slot: 0 | 1,
  cand: LoopVeteran,
): { score: number; reasons: string[] } {
  const snap = child.parents[slot];
  if (!snap || cand.id === child.id || cand.cardId !== snap.cardId) return { score: 0, reasons: [] };
  const reasons: string[] = [];
  let score = 0;

  if (setEq(cand.factorIds, snap.factorIds) && snap.factorIds.length > 0) {
    score += 75; // fixed-after-career sparks + same outfit ⇒ near-unique
    reasons.push('sparks identical');
  } else {
    const j = jaccard(cand.factorIds, snap.factorIds);
    score += Math.round(j * 40);
    reasons.push(`sparks ${Math.round(j * 100)}% overlap`);
  }

  if (snap.winSaddles.length > 0 || cand.winSaddles.length > 0) {
    if (setEq(cand.winSaddles, snap.winSaddles)) {
      score += 15;
      reasons.push('race wins identical');
    } else {
      score += Math.round(jaccard(cand.winSaddles, snap.winSaddles) * 8);
    }
  }

  // GP cross-check: the candidate's own parents ≡ the child's grandparents on this side.
  const gps = slot === 0 ? [child.grandparents[0], child.grandparents[1]] : [child.grandparents[2], child.grandparents[3]];
  const candParents = cand.parents;
  const gpHits =
    (sameSnap(candParents[0], gps[0]) || sameSnap(candParents[0], gps[1]) ? 1 : 0) +
    (sameSnap(candParents[1], gps[0]) || sameSnap(candParents[1], gps[1]) ? 1 : 0);
  if (gpHits > 0) {
    score += gpHits * 10;
    reasons.push(`${gpHits}/2 grandparents match`);
  }

  if (cand.usedForCardIds?.includes(child.cardId)) {
    score += 15;
    reasons.push('its parent history lists this child');
  }

  if (child.createTime && cand.createTime) {
    if (cand.createTime < child.createTime) score += 5;
    else {
      score -= 40;
      reasons.push('created after the child');
    }
  }
  return { score, reasons };
}

function confidenceOf(score: number): MatchConfidence {
  return score >= 80 ? 'high' : score >= 60 ? 'medium' : 'low';
}

/** Match one parent slot against the roster (before missing-status classification). */
function matchSlot(child: LoopVeteran, slot: 0 | 1, roster: readonly LoopVeteran[], overrides: MatchOverrides): ParentMatch | null {
  const snap = child.parents[slot];
  if (!snap) return null;
  const base = { slot, snap } as const;
  const none = (reasons: string[], score = 0, manual = false, missing?: MissingStatus): ParentMatch => ({
    ...base, vetId: null, confidence: null, score, ambiguous: false, manual, reasons, ...(missing ? { missing } : {}),
  });

  const ov = overrides[overrideKey(child.id, slot)];
  if (ov === 'borrowed') return none(['marked borrowed'], 0, true, 'borrowed');
  if (ov === 'deleted') return none(['marked as own, deleted'], 0, true, 'deleted');
  if (ov && roster.some((v) => v.id === ov)) {
    return { ...base, vetId: ov, confidence: 'high', score: 100, ambiguous: false, manual: true, reasons: ['linked manually'] };
  }

  const exportedId = child.parentIds?.[slot];
  if (exportedId && snap.owner !== 'foreign' && roster.some((v) => v.id === exportedId)) {
    return { ...base, vetId: exportedId, confidence: 'high', score: 100, ambiguous: false, manual: false, reasons: ['parent id in export'] };
  }

  const ranked = roster
    .map((v) => ({ v, ...scoreCandidate(child, slot, v) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score);
  const best = ranked[0];
  const exact = best?.reasons.includes('sparks identical') ?? false;
  // A friend's snapshot only links on an exact spark match — keeps rentals from false-linking.
  if (!best || best.score < MIN_SCORE || (snap.owner === 'foreign' && !exact)) {
    return none([snap.owner === 'foreign' ? "a friend's veteran" : 'not in the account'], best?.score ?? 0);
  }
  const runnerUp = ranked[1];
  return {
    ...base,
    vetId: best.v.id,
    confidence: confidenceOf(best.score),
    score: best.score,
    ambiguous: !!runnerUp && best.score - runnerUp.score < 5,
    manual: false,
    reasons: best.reasons,
  };
}

/** Classify an unmatched slot using its owner flag and the other parent. */
function classifyMissing(m: ParentMatch, other: ParentMatch | null): ParentMatch {
  if (m.vetId || m.missing) return m;
  if (m.snap.owner === 'foreign') return { ...m, missing: 'borrowed' };
  if (m.snap.owner === 'own') return { ...m, missing: 'deleted', reasons: ['own veteran, no longer in the account'] };
  const otherBorrowed = !!other && !other.vetId && (other.missing === 'borrowed' || other.snap.owner === 'foreign');
  if (otherBorrowed) {
    return { ...m, missing: 'deleted', reasons: ['the other parent is a rental, so this one was own (one rental per career)'] };
  }
  const otherUnknown = !!other && !other.vetId && !other.snap.owner && other.missing !== 'deleted';
  return {
    ...m,
    missing: 'unknown',
    reasons: [
      otherUnknown
        ? 'not in the account; both parents cannot be rentals, so at least one was own'
        : 'not in the account; a rental or a deleted own veteran',
    ],
  };
}

/** Both parent slots of a veteran, matched and classified. */
export function matchParents(
  child: LoopVeteran,
  roster: readonly LoopVeteran[],
  overrides: MatchOverrides = {},
): [ParentMatch | null, ParentMatch | null] {
  const a = matchSlot(child, 0, roster, overrides);
  const b = matchSlot(child, 1, roster, overrides);
  return [a && classifyMissing(a, b), b && classifyMissing(b, a)];
}

/** Single-slot convenience (classified with the other slot as context). */
export function matchParent(child: LoopVeteran, slot: 0 | 1, roster: readonly LoopVeteran[], overrides: MatchOverrides = {}) {
  return matchParents(child, roster, overrides)[slot];
}

/** Roster candidates for a slot, best first (for the manual-link picker). */
export function rankCandidates(child: LoopVeteran, slot: 0 | 1, roster: readonly LoopVeteran[]) {
  return roster
    .map((v) => ({ vet: v, ...scoreCandidate(child, slot, v) }))
    .filter((r) => r.vet.cardId === child.parents[slot]?.cardId && r.vet.id !== child.id)
    .sort((a, b) => b.score - a.score);
}

/** Grandparent tag: in the account, or why not. */
export function grandparentStatus(gp: LineageSnap, roster: readonly LoopVeteran[]): { vetId: string } | { missing: MissingStatus } {
  const v = gp.owner !== 'foreign' ? findExactVeteran(gp, roster) : undefined;
  if (v) return { vetId: v.id };
  return { missing: gp.owner === 'foreign' ? 'borrowed' : gp.owner === 'own' ? 'deleted' : 'unknown' };
}

// -------------------------------------------------------------- uploads ----

/** What changed between the previous upload and the latest one. Only these
 *  two uploads are compared; on the very first upload nothing counts as new. */
export function uploadDiff(roster: readonly LoopVeteran[], prevAt: string | null, lastAt: string | null) {
  if (!prevAt || !lastAt) return { newIds: new Set<string>(), releasedIds: new Set<string>() };
  return {
    newIds: new Set(roster.filter((v) => v.firstSeenAt === lastAt).map((v) => v.id)),
    releasedIds: new Set(roster.filter((v) => v.lastSeenAt === prevAt).map((v) => v.id)),
  };
}

/** Merge a fresh upload into stored history: keep first-seen dates, keep
 *  veterans missing from the upload (released in-game) untouched. */
export function mergeUpload(stored: readonly LoopVeteran[], fresh: readonly LoopVeteran[], at: string): LoopVeteran[] {
  const prev = new Map(stored.map((v) => [v.id, v]));
  return fresh.map((v) => ({ ...v, firstSeenAt: prev.get(v.id)?.firstSeenAt ?? prev.get(v.id)?.lastSeenAt ?? at, lastSeenAt: at }));
}

// ---------------------------------------------------------------- graph ----

export type GraphNode =
  | { id: string; kind: 'owned'; vet: LoopVeteran }
  | {
      id: string;
      kind: 'missing';
      status: MissingStatus;
      snap: LineageSnap;
      usedBy: string[];
      /** Exported trained_chara_id of a deleted own veteran, when known. */
      exportedId?: string;
    };

export interface GraphEdge {
  from: string; // parent node id
  to: string; // child node id
  match: ParentMatch;
}

export interface LineageGraph {
  nodes: Map<string, GraphNode>;
  edges: GraphEdge[];
  /** node id → layer (0 = top). */
  layer: Map<string, number>;
  /** layer → ordered node ids. */
  layers: string[][];
  /** child id → [match p1, match p2]. */
  matches: Map<string, [ParentMatch | null, ParentMatch | null]>;
}

const fingerprint = (snap: LineageSnap) => `${snap.cardId}:${[...snap.factorIds].sort((a, b) => a - b).join('.')}`;

/** Node id for a parent not in the account. The same rental / deleted veteran
 *  used by several children collapses into one node. */
export function missingNodeId(m: ParentMatch, exportedId?: string): string {
  if (m.missing === 'deleted' && exportedId) return `d:${exportedId}`;
  return `${m.missing === 'borrowed' ? 'b' : m.missing === 'deleted' ? 'd' : 'u'}:${fingerprint(m.snap)}`;
}

export function buildLineageGraph(roster: readonly LoopVeteran[], overrides: MatchOverrides = {}): LineageGraph {
  const nodes = new Map<string, GraphNode>();
  const edges: GraphEdge[] = [];
  const matches = new Map<string, [ParentMatch | null, ParentMatch | null]>();
  /** deleted node id → grandparent snapshots on that side (= its own parents). */
  const deletedParents = new Map<string, Array<LineageSnap | null>>();
  for (const v of roster) nodes.set(v.id, { id: v.id, kind: 'owned', vet: v });

  for (const child of roster) {
    const pair = matchParents(child, roster, overrides);
    matches.set(child.id, pair);
    for (const m of pair) {
      if (!m) continue;
      let from = m.vetId;
      if (!from) {
        const exportedId = m.missing === 'deleted' && m.snap.owner !== 'foreign' ? child.parentIds?.[m.slot] ?? undefined : undefined;
        from = missingNodeId(m, exportedId);
        const existing = nodes.get(from);
        if (existing?.kind === 'missing') existing.usedBy.push(child.id);
        else nodes.set(from, { id: from, kind: 'missing', status: m.missing!, snap: m.snap, usedBy: [child.id], ...(exportedId ? { exportedId } : {}) });
        if (m.missing === 'deleted' && !deletedParents.has(from)) {
          deletedParents.set(from, m.slot === 0 ? [child.grandparents[0], child.grandparents[1]] : [child.grandparents[2], child.grandparents[3]]);
        }
      }
      edges.push({ from, to: child.id, match: m });
    }
  }

  // Bridge a deleted veteran to its own parents: the child's grandparents on
  // that side ARE the deleted veteran's parents, so an exact copy still in the
  // roster keeps the loop chain connected across the gap.
  for (const [nodeId, gps] of deletedParents) {
    gps.forEach((gp, i) => {
      if (!gp || gp.owner === 'foreign') return;
      const v = findExactVeteran(gp, roster);
      if (!v) return;
      edges.push({
        from: v.id,
        to: nodeId,
        match: {
          slot: i as 0 | 1, snap: gp, vetId: v.id, confidence: 'medium', score: 75,
          ambiguous: false, manual: false, reconstructed: true, reasons: ['rebuilt from grandparent data'],
        },
      });
    });
  }

  const layer = assignLayers(nodes, edges);
  const layers = orderLayers(nodes, edges, layer);
  return { nodes, edges, layer, layers, matches };
}

function assignLayers(nodes: Map<string, GraphNode>, edges: GraphEdge[]): Map<string, number> {
  const parentsOf = new Map<string, string[]>();
  const childrenOf = new Map<string, string[]>();
  for (const e of edges) {
    (parentsOf.get(e.to) ?? parentsOf.set(e.to, []).get(e.to)!).push(e.from);
    (childrenOf.get(e.from) ?? childrenOf.set(e.from, []).get(e.from)!).push(e.to);
  }
  // Longest path from roots (cycle-safe: a node on the stack counts as layer 0).
  const layer = new Map<string, number>();
  const visiting = new Set<string>();
  const depth = (id: string): number => {
    const known = layer.get(id);
    if (known !== undefined) return known;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const ps = parentsOf.get(id) ?? [];
    const d = ps.length ? 1 + Math.max(...ps.map(depth)) : 0;
    visiting.delete(id);
    layer.set(id, d);
    return d;
  };
  for (const id of nodes.keys()) depth(id);
  // Pull parentless nodes down to sit just above their earliest child, so a
  // rental or a one-off veteran doesn't float at the very top of the chart.
  for (const id of nodes.keys()) {
    if ((parentsOf.get(id) ?? []).length > 0) continue;
    const kids = childrenOf.get(id) ?? [];
    if (kids.length) layer.set(id, Math.max(0, Math.min(...kids.map((k) => layer.get(k)!)) - 1));
  }
  return layer;
}

function orderLayers(nodes: Map<string, GraphNode>, edges: GraphEdge[], layer: Map<string, number>): string[][] {
  const maxLayer = Math.max(-1, ...layer.values());
  const layers: string[][] = Array.from({ length: maxLayer + 1 }, () => []);
  const time = (id: string) => {
    const n = nodes.get(id)!;
    return n.kind === 'owned' ? n.vet.createTime ?? '' : '';
  };
  for (const id of nodes.keys()) layers[layer.get(id)!]!.push(id);
  for (const l of layers) l.sort((a, b) => time(a).localeCompare(time(b)) || a.localeCompare(b));

  const up = new Map<string, string[]>();
  const down = new Map<string, string[]>();
  for (const e of edges) {
    (up.get(e.to) ?? up.set(e.to, []).get(e.to)!).push(e.from);
    (down.get(e.from) ?? down.set(e.from, []).get(e.from)!).push(e.to);
  }
  // Barycenter sweeps to reduce edge crossings.
  const pos = new Map<string, number>();
  layers.forEach((l) => l.forEach((id, i) => pos.set(id, i)));
  const sweep = (l: string[], nbrs: Map<string, string[]>) => {
    const bc = new Map<string, number>();
    for (const id of l) {
      const ns = (nbrs.get(id) ?? []).filter((n) => pos.has(n));
      bc.set(id, ns.length ? ns.reduce((s, n) => s + pos.get(n)!, 0) / ns.length : pos.get(id)!);
    }
    l.sort((a, b) => bc.get(a)! - bc.get(b)!);
    l.forEach((id, i) => pos.set(id, i));
  };
  for (let iter = 0; iter < 4; iter++) {
    for (let i = 1; i < layers.length; i++) sweep(layers[i]!, up);
    for (let i = layers.length - 2; i >= 0; i--) sweep(layers[i]!, down);
  }
  return layers;
}

// ------------------------------------------------------------- branches ----

export interface LoopBranch {
  id: string;
  name: string;
  /** The newest veteran of the line; the branch = it + every ancestor. */
  tipId: string;
  role: 'main' | 'side';
  visible: boolean;
  color: string;
  /** Timeline CM entry id the branch is preparing for. */
  targetCmId?: string;
  note?: string;
}

/** Every node id reachable upward from `tipId` (incl. parents not in the account). */
export function ancestorsOf(graph: LineageGraph, tipId: string): Set<string> {
  const up = new Map<string, string[]>();
  for (const e of graph.edges) (up.get(e.to) ?? up.set(e.to, []).get(e.to)!).push(e.from);
  const out = new Set<string>();
  const stack = [tipId];
  while (stack.length) {
    const id = stack.pop()!;
    if (out.has(id) || !graph.nodes.has(id)) continue;
    out.add(id);
    stack.push(...(up.get(id) ?? []));
  }
  return out;
}

/** node id → branches it belongs to, main branches first. */
export function branchMembership(graph: LineageGraph, branches: readonly LoopBranch[]): Map<string, LoopBranch[]> {
  const ordered = [...branches].sort((a, b) => (a.role === b.role ? 0 : a.role === 'main' ? -1 : 1));
  const out = new Map<string, LoopBranch[]>();
  for (const b of ordered) {
    for (const id of ancestorsOf(graph, b.tipId)) (out.get(id) ?? out.set(id, []).get(id)!).push(b);
  }
  return out;
}

/** Grey a node when all its branches are hidden, or it has none and unbranched are dimmed. */
export function isDimmed(member: readonly LoopBranch[] | undefined, dimUnbranched: boolean): boolean {
  if (!member || member.length === 0) return dimUnbranched;
  return member.every((b) => !b.visible);
}
