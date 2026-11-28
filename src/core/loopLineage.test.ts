import { describe, expect, it } from 'vitest';
import {
  ancestorsOf,
  branchMembership,
  buildLineageGraph,
  grandparentStatus,
  isDimmed,
  matchParent,
  matchParents,
  mergeUpload,
  overrideKey,
  uploadDiff,
  type LineageSnap,
  type LoopBranch,
  type LoopVeteran,
} from './loopLineage';

const snapOf = (v: LoopVeteran, owner: LineageSnap['owner'] = 'own'): LineageSnap => ({
  cardId: v.cardId, factorIds: [...v.factorIds], winSaddles: [...v.winSaddles], owner,
});
const rental: LineageSnap = { cardId: '100301', factorIds: [103, 3203], winSaddles: [], owner: 'foreign' };

function vet(
  id: string, cardId: string, factorIds: number[], time: string,
  parents: LoopVeteran['parents'] = [null, null],
  gps: LoopVeteran['grandparents'] = [null, null, null, null],
): LoopVeteran {
  return { id, cardId, factorIds, winSaddles: [], createTime: time, parents, grandparents: gps };
}

const A = vet('A', '100101', [101, 1101, 2010011], '2026-01-01');
const B = vet('B', '100201', [202, 3302], '2026-01-02');
const C = vet('C', '100401', [303, 2201], '2026-02-01', [snapOf(A), rental]);
const D = vet('D', '100501', [502, 3402], '2026-03-01', [snapOf(C), snapOf(B)], [snapOf(A), rental, null, null]);
const roster = [A, B, C, D];

describe('matchParent', () => {
  it('links an exact-spark snapshot with high confidence and GP corroboration', () => {
    const m = matchParent(D, 0, roster)!;
    expect(m.vetId).toBe('C');
    expect(m.confidence).toBe('high');
    expect(m.reasons).toContain('2/2 grandparents match');
  });
  it("classifies a friend's snapshot as borrowed", () => {
    expect(matchParent(C, 1, roster)).toMatchObject({ vetId: null, missing: 'borrowed' });
  });
  it('rejects a candidate created after the child', () => {
    const late = { ...A, id: 'A2', createTime: '2026-12-01' };
    expect(matchParent(C, 0, [late, C])!.vetId).toBeNull();
  });
  it('flags ambiguity when two copies have identical sparks', () => {
    const twin = { ...A, id: 'A-twin' };
    expect(matchParent(C, 0, [A, twin, C])!.ambiguous).toBe(true);
  });
  it('honours manual overrides (link, borrowed, deleted)', () => {
    expect(matchParent(C, 0, roster, { [overrideKey('C', 0)]: 'borrowed' })).toMatchObject({ vetId: null, missing: 'borrowed', manual: true });
    expect(matchParent(C, 0, roster, { [overrideKey('C', 0)]: 'deleted' })).toMatchObject({ vetId: null, missing: 'deleted' });
    const B2 = { ...B, id: 'B2', cardId: '100101' };
    expect(matchParent(C, 0, [...roster, B2], { [overrideKey('C', 0)]: 'B2' })!.manual).toBe(true);
  });
  it('trusts an exported parent id for own snapshots only', () => {
    const own = { ...C, parentIds: ['B', null] as [string, null] };
    expect(matchParent(own, 0, roster)).toMatchObject({ vetId: 'B', reasons: ['parent id in export'] });
    // A rental's id is the friend's own counter and may collide with ours.
    const collide = { ...C, parentIds: [null, 'B'] as [null, string] };
    expect(matchParent(collide, 1, roster)).toMatchObject({ vetId: null, missing: 'borrowed' });
  });
  it('boosts a candidate whose use history lists the child card', () => {
    const withHist = { ...A, usedForCardIds: ['100401'] };
    expect(matchParent(C, 0, [withHist, B, C])!.reasons).toContain('its parent history lists this child');
  });
});

describe('missing-parent classification', () => {
  it('own snapshot no longer in the account ⇒ deleted', () => {
    expect(matchParent(C, 0, [B, C, D])).toMatchObject({ vetId: null, missing: 'deleted' });
  });
  it('no owner info: the partner of a rental must have been own ⇒ deleted', () => {
    const noOwner = { ...snapOf(A), owner: undefined };
    const child = vet('X', '100601', [104], '2026-04-01', [noOwner, rental]);
    expect(matchParents(child, [child])[0]).toMatchObject({ missing: 'deleted' });
  });
  it('no owner info on both ⇒ unknown, noting both cannot be rentals', () => {
    const s1 = { ...snapOf(A), owner: undefined };
    const s2 = { ...snapOf(B), owner: undefined };
    const child = vet('X', '100601', [104], '2026-04-01', [s1, s2]);
    const [m1, m2] = matchParents(child, [child]);
    expect(m1!.missing).toBe('unknown');
    expect(m2!.reasons[0]).toMatch(/at least one was own/);
  });
  it('grandparent status: in account / borrowed / deleted / unknown', () => {
    expect(grandparentStatus(snapOf(A), roster)).toEqual({ vetId: 'A' });
    expect(grandparentStatus(rental, roster)).toEqual({ missing: 'borrowed' });
    expect(grandparentStatus(snapOf(A), [B])).toEqual({ missing: 'deleted' });
    expect(grandparentStatus({ ...snapOf(A), owner: undefined }, [B])).toEqual({ missing: 'unknown' });
  });
});

describe('buildLineageGraph', () => {
  const g = buildLineageGraph(roster);
  it('creates owned + missing nodes and parent→child edges', () => {
    const missing = [...g.nodes.values()].filter((n) => n.kind === 'missing');
    expect(missing).toHaveLength(1);
    expect(missing[0]).toMatchObject({ status: 'borrowed', usedBy: ['C'] });
    expect(g.edges.map((e) => `${e.from}>${e.to}`).sort()).toEqual(['A>C', 'B>D', 'C>D', `${missing[0]!.id}>C`].sort());
  });
  it('layers parents above children and pulls roots down to their child', () => {
    expect(g.layer.get('A')).toBe(0);
    expect(g.layer.get('C')).toBe(1);
    expect(g.layer.get('D')).toBe(2);
    expect(g.layer.get('B')).toBe(1);
    expect(g.layers.flat().length).toBe(g.nodes.size);
  });
  it('bridges a deleted parent to its own parents via the child grandparent data', () => {
    // C was deleted before any upload; D still records C (parent) and A (GP).
    const d = { ...D, parentIds: ['C-old', null] as [string, null] };
    const gg = buildLineageGraph([A, B, d]);
    expect(gg.nodes.get('d:C-old')).toMatchObject({ kind: 'missing', status: 'deleted', exportedId: 'C-old' });
    expect(gg.edges.find((e) => e.to === 'd:C-old')).toMatchObject({ from: 'A', match: { reconstructed: true } });
    expect(ancestorsOf(gg, 'D').has('A')).toBe(true); // the loop chain survives the gap
  });
  it('collects ancestry for branches and dims hidden ones', () => {
    const branches: LoopBranch[] = [
      { id: 'b1', name: 'Libra', tipId: 'D', role: 'main', visible: false, color: '#f00' },
      { id: 'b2', name: 'Side', tipId: 'C', role: 'side', visible: true, color: '#0f0' },
    ];
    expect(ancestorsOf(g, 'D').size).toBe(5);
    const mem = branchMembership(g, branches);
    expect(mem.get('A')!.map((b) => b.id)).toEqual(['b1', 'b2']);
    expect(isDimmed(mem.get('B'), false)).toBe(true);
    expect(isDimmed(mem.get('A'), false)).toBe(false);
    expect(isDimmed(undefined, true)).toBe(true);
  });
});

describe('uploads', () => {
  it('merges an upload: keeps first-seen, released veterans untouched', () => {
    const stored = [{ ...A, firstSeenAt: 'T1', lastSeenAt: 'T1' }, { ...B, firstSeenAt: 'T1', lastSeenAt: 'T1' }];
    const merged = mergeUpload(stored, [A, C], 'T2');
    expect(merged.map((v) => [v.id, v.firstSeenAt, v.lastSeenAt])).toEqual([['A', 'T1', 'T2'], ['C', 'T2', 'T2']]);
  });
  it('diffs only the latest upload against the previous one', () => {
    const all = [
      { ...A, firstSeenAt: 'T1', lastSeenAt: 'T3' }, // kept
      { ...B, firstSeenAt: 'T1', lastSeenAt: 'T1' }, // released before the previous upload
      { ...C, firstSeenAt: 'T2', lastSeenAt: 'T2' }, // released in the latest upload
      { ...D, firstSeenAt: 'T3', lastSeenAt: 'T3' }, // new
    ];
    const d = uploadDiff(all, 'T2', 'T3');
    expect([...d.newIds]).toEqual(['D']);
    expect([...d.releasedIds]).toEqual(['C']);
    expect(uploadDiff(all, null, 'T3').newIds.size).toBe(0); // first upload: nothing is "new"
  });
});
