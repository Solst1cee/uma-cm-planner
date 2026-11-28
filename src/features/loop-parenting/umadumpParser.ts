/**
 * Trained-veteran export → LoopVeteran[] (pure).
 *
 * Primary source: umadump `trained_chara_data.json` (https://github.com/Werseter/umadump,
 * MPL-2.0 — we only consume its JSON output; format read 2026-11-28 from
 * json_encoders/trained_chara.py): a bare array of records with
 * `factor_info_array: [{factor_id, level}]` and `succession_chara_array`
 * entries at position_id 10/20 (parents) and 11/12/21/22 (grandparents).
 * Also accepts the UmaExtractor `data.json` shape (`factor_id_array: number[]`).
 *
 * Privacy: viewer ids are only compared (own vs a friend's snapshot) and
 * are never stored.
 */
import type { Stat } from '@/core/types';
import type { LineageSnap, LoopVeteran } from '@/core/loopLineage';

type Json = Record<string, unknown>;
const isObj = (x: unknown): x is Json => typeof x === 'object' && x !== null;
const num = (x: unknown): number | undefined => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);
const ints = (x: unknown): number[] => (Array.isArray(x) ? x.filter((n): n is number => typeof n === 'number') : []);

function factorIds(v: Json): number[] {
  if (Array.isArray(v.factor_info_array)) {
    return v.factor_info_array.map((f) => (isObj(f) ? num(f.factor_id) : undefined)).filter((n): n is number => !!n);
  }
  return ints(v.factor_id_array);
}

function statsOf(v: Json): Record<Stat, number> | undefined {
  const s = [num(v.speed), num(v.stamina), num(v.power), num(v.guts), num(v.wiz) ?? num(v.wisdom)];
  if (s.some((n) => n === undefined)) return undefined;
  const [spd, sta, pow, gut, wit] = s as number[];
  return { spd: spd!, sta: sta!, pow: pow!, gut: gut!, wit: wit! };
}

function snapOf(node: unknown, ownerId: number | undefined): LineageSnap | null {
  if (!isObj(node)) return null;
  const cardId = num(node.card_id);
  if (!cardId) return null;
  const snap: LineageSnap = { cardId: String(cardId), factorIds: factorIds(node), winSaddles: ints(node.win_saddle_id_array) };
  // owner_viewer_id: 0 or the user's own id ⇒ own; any other id ⇒ a friend's
  // rental. Absent ⇒ unknown (the matcher then infers from the other parent).
  const nodeOwner = num(node.owner_viewer_id);
  if (nodeOwner !== undefined) snap.owner = nodeOwner === 0 || nodeOwner === ownerId ? 'own' : 'foreign';
  return snap;
}

export interface LoopParseResult {
  veterans: LoopVeteran[];
  skipped: number;
}

export function parseVeteranExport(json: unknown, importedAt: string): LoopParseResult {
  const list: unknown[] = Array.isArray(json)
    ? json
    : isObj(json) && 'trained_chara_id' in json
      ? [json] // a single-record dump
    : isObj(json) && Array.isArray(json.trained_chara_array)
      ? json.trained_chara_array
      : isObj(json) && Array.isArray(json.data)
        ? json.data
        : [];
  const veterans: LoopVeteran[] = [];
  let skipped = 0;
  for (const v of list) {
    if (!isObj(v)) { skipped++; continue; }
    const id = num(v.trained_chara_id);
    const cardId = num(v.card_id);
    const useType = num(v.use_type);
    // use_type 1 = rental, 2 = ghost: someone else's veteran cached on the client.
    if (!id || !cardId || useType === 1 || useType === 2) { skipped++; continue; }
    const ownerId = num(v.owner_viewer_id) || num(v.viewer_id);
    const succ = Array.isArray(v.succession_chara_array) ? v.succession_chara_array : [];
    const at = (pos: number) => snapOf(succ.find((n) => isObj(n) && num(n.position_id) === pos), ownerId);
    const vet: LoopVeteran = {
      id: String(id),
      cardId: String(cardId),
      factorIds: factorIds(v),
      winSaddles: ints(v.win_saddle_id_array),
      parents: [at(10), at(20)],
      grandparents: [at(11), at(12), at(21), at(22)],
      firstSeenAt: importedAt,
      lastSeenAt: importedAt,
    };
    const p1 = num(v.succession_trained_chara_id_1);
    const p2 = num(v.succession_trained_chara_id_2);
    if (p1 || p2) vet.parentIds = [p1 ? String(p1) : null, p2 ? String(p2) : null];
    // succession_history_array: each time THIS veteran was used as a parent.
    // rental_viewer_id ≠ 0 means a friend rented it — not part of the user's own loop.
    const hist = Array.isArray(v.succession_history_array) ? v.succession_history_array : [];
    const usedFor = hist
      .filter((h): h is Json => isObj(h) && !num(h.rental_viewer_id))
      .map((h) => num(h.succession_card_id))
      .filter((n): n is number => !!n)
      .map(String);
    if (usedFor.length) vet.usedForCardIds = [...new Set(usedFor)];
    const stats = statsOf(v);
    if (stats) vet.stats = stats;
    const rs = num(v.rank_score);
    if (rs !== undefined) vet.rankScore = rs;
    const ct = v.create_time ?? v.register_time;
    if (typeof ct === 'string' && ct) vet.createTime = ct;
    veterans.push(vet);
  }
  return { veterans, skipped };
}
