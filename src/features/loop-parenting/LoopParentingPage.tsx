/**
 * Loop Parenting — track parent loops across veterans.
 *
 * Import the trained-veteran export (umadump `trained_chara_data.json`), and
 * every veteran's two parent snapshots are re-identified against the roster
 * (see core/loopLineage). The chart links parent → veteran top-down; branches
 * are named lines (a tip veteran + its ancestry) the user can mark main/side,
 * aim at a CM, and show or grey out.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ancestorsOf,
  branchMembership,
  buildLineageGraph,
  grandparentStatus,
  isDimmed,
  overrideKey,
  rankCandidates,
  type GraphEdge,
  type LoopBranch,
  type LoopVeteran,
  type MissingStatus,
  type ParentMatch,
  uploadDiff,
} from '@/core/loopLineage';
import { filterG1 } from '@/core/g1Saddle';
import { rankLabelFromScore } from '@/core/rankScore';
import { useGameData } from '@/features/data/gameData';
import { GameIcon } from '@/features/data/GameIcon';
import { RankBadge } from '@/features/inheritance/RankBadge';
import { useG1SaddleSet } from '@/features/inheritance/useG1SaddleSet';
import { makeWhiteResolver } from '@/features/inheritance/useRoster';
import { aptitudeLabel, STAT_LABEL } from '@/features/parents/sparkMeta';
import { LineageGraph, type EdgeStyle } from './LineageGraph';
import { decodeSparks, whiteStars, type DecodedSparks } from './sparks';
import { useLoopStore } from './useLoopStore';
import './loop-parenting.css';

const BRANCH_COLORS = ['#3b82f6', '#e0564f', '#16a34a', '#d97706', '#9333ea', '#0891b2', '#db2777'];
const GP_LABELS = ['GP 1-1', 'GP 1-2', 'GP 2-1', 'GP 2-2'];

/** Exact in-game rating score, e.g. 12,345 — rarely duplicated, so it's the
 *  quickest way to find a veteran in the game's list. */
const fmtRating = (n: number) => n.toLocaleString('en-US');
const bandOf = (v: LoopVeteran) => (v.rankScore !== undefined ? rankLabelFromScore(v.rankScore) : undefined);

/** Parents/grandparents not in the account — never all lumped as "borrowed". */
const MISSING: Record<MissingStatus, { label: string; help: string }> = {
  borrowed: { label: 'Borrowed', help: "A friend's veteran (rental) — the export marks it as another player's." },
  deleted: {
    label: 'Deleted (own)',
    help: 'Your own veteran, but it is no longer in the account and was never in an upload kept here (deleted before your first upload, or between two uploads far apart).',
  },
  unknown: {
    label: 'Not in account',
    help: "Not in the account and the export doesn't say whose it was: a rental or a deleted own veteran. Set it under Link if you know.",
  },
};

function stars(n: number) {
  return '★'.repeat(n);
}

export function LoopParentingPage() {
  const store = useLoopStore();
  const { veterans, branches, overrides, lastImportAt, prevImportAt, dimUnbranched } = store;
  const { skills, skillById, umaById, timeline } = useGameData();
  const g1Set = useG1SaddleSet();
  const resolveWhite = useMemo(() => makeWhiteResolver(skills), [skills]);
  const [selected, setSelected] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [onlyBranches, setOnlyBranches] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  // Bring the selected node into view — the chart can be thousands of px wide,
  // and selection often comes from the side lists (branch tip, new/released).
  useEffect(() => {
    if (!selected) return;
    const id = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(selected) : selected;
    const el = document.querySelector(`[data-node-id="${id}"]`);
    el?.scrollIntoView?.({ block: 'nearest', inline: 'center', behavior: 'smooth' });
  }, [selected]);

  const graph = useMemo(() => buildLineageGraph(veterans, overrides), [veterans, overrides]);
  const membership = useMemo(() => branchMembership(graph, branches), [graph, branches]);
  /** Chart view: everything, or only nodes in a visible branch. */
  const view = useMemo(() => {
    if (!onlyBranches) return graph;
    const keep = (id: string) => (membership.get(id) ?? []).some((b) => b.visible);
    return {
      ...graph,
      layers: graph.layers.map((l) => l.filter(keep)).filter((l) => l.length > 0),
      edges: graph.edges.filter((e) => keep(e.from) && keep(e.to)),
    };
  }, [graph, membership, onlyBranches]);
  const cms = useMemo(
    () => (timeline ?? []).filter((t) => t.type === 'cm').sort((a, b) => (a.cm?.cmNumber ?? 0) - (b.cm?.cmNumber ?? 0)),
    [timeline],
  );

  const umaName = (cardId: string) => umaById?.get(cardId)?.nameEn ?? `Uma ${cardId}`;
  const epithet = (cardId: string) => umaById?.get(cardId)?.epithet;
  const skillName = (id: string) => skillById.get(id)?.nameEn ?? id;
  const sparksOf = (ids: readonly number[]) => decodeSparks(ids, resolveWhite);
  const released = (v: LoopVeteran) => !!lastImportAt && !!v.lastSeenAt && v.lastSeenAt < lastImportAt;
  /** New / released compare ONLY the latest upload with the one before it. */
  const diff = useMemo(() => uploadDiff(veterans, prevImportAt, lastImportAt), [veterans, prevImportAt, lastImportAt]);
  const vetById = useMemo(() => new Map(veterans.map((v) => [v.id, v])), [veterans]);
  const missingCounts = useMemo(() => {
    const c: Record<MissingStatus, number> = { borrowed: 0, deleted: 0, unknown: 0 };
    for (const n of graph.nodes.values()) if (n.kind === 'missing') c[n.status]++;
    return c;
  }, [graph]);
  const missingTag = (st: MissingStatus) => (
    <span className={`lp-tag lp-tag-${st}`} title={MISSING[st].help}>{MISSING[st].label}</span>
  );

  const onImport = async (file: File) => {
    try {
      const r = await store.importFile(file);
      const base = `Imported ${r.total} veteran${r.total === 1 ? '' : 's'}${r.skipped ? ` · ${r.skipped} skipped` : ''}.`;
      setStatus(
        r.first
          ? `${base} First upload — the next one will show what's new.`
          : `${base} +${r.newCount} new · ${r.releasedCount} released since the previous upload.`,
      );
    } catch (err) {
      setStatus(`Import failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const addBranch = () => {
    if (!selected || graph.nodes.get(selected)?.kind !== 'owned') return;
    const n = branches.length;
    store.setBranches((b) => [
      ...b,
      {
        id: crypto.randomUUID(),
        name: `Loop ${n + 1}`,
        tipId: selected,
        role: b.some((x) => x.role === 'main') ? 'side' : 'main',
        visible: true,
        color: BRANCH_COLORS[n % BRANCH_COLORS.length]!,
      },
    ]);
  };
  const patchBranch = (id: string, patch: Partial<LoopBranch>) =>
    store.setBranches((b) => b.map((x) => (x.id === id ? { ...x, ...patch } : x)));

  const edgeStyle = (e: GraphEdge): EdgeStyle => {
    const childBranches = (membership.get(e.to) ?? []).filter((b) => b.visible);
    const parentBranches = new Set((membership.get(e.from) ?? []).map((b) => b.id));
    const shared = childBranches.find((b) => parentBranches.has(b.id));
    const dimmed = isDimmed(membership.get(e.to), dimUnbranched) || isDimmed(membership.get(e.from), dimUnbranched);
    const m = e.match;
    const what = m.reconstructed
      ? 'rebuilt from grandparent data'
      : m.vetId
        ? `${m.confidence} confidence${m.ambiguous ? ', ambiguous' : ''}${m.manual ? ', manual' : ''}`
        : MISSING[m.missing ?? 'unknown'].label.toLowerCase();
    return {
      color: m.ambiguous ? '#d97706' : shared?.color ?? 'var(--fg-muted)',
      dash: m.reconstructed ? '2 4' : !m.vetId || m.confidence === 'low' ? '6 5' : undefined,
      dimmed,
      title: `Parent ${m.slot + 1} link — ${what}`,
    };
  };

  const sparkChips = (s: DecodedSparks, compact: boolean): ReactNode => (
    <span className="lp-chips">
      {s.blue.map((b, i) => (
        <span key={`b${i}`} className="badge spark-blue">{compact ? STAT_LABEL[b.stat].slice(0, 3) : STAT_LABEL[b.stat]} {stars(b.stars)}</span>
      ))}
      {s.pink.map((p, i) => (
        <span key={`p${i}`} className="badge spark-pink">{aptitudeLabel(p.aptitude)} {stars(p.stars)}</span>
      ))}
      {s.green.map((g, i) => (
        <span key={`g${i}`} className="badge spark-green" title={skillName(g.skillId)}>
          {compact ? 'Unique' : skillName(g.skillId)} {stars(g.stars)}
        </span>
      ))}
      {compact && s.white.length > 0 && (
        <span className="badge spark-white" title={s.white.map((w) => `${skillName(w.skillId)} ${stars(w.stars)}`).join('\n')}>
          W×{s.white.length} · {whiteStars(s)}★
        </span>
      )}
    </span>
  );

  const renderNode = (id: string) => {
    const node = graph.nodes.get(id)!;
    const member = membership.get(id) ?? [];
    const dim = isDimmed(member, dimUnbranched);
    const cardId = node.kind === 'owned' ? node.vet.cardId : node.snap.cardId;
    const factorIds = node.kind === 'owned' ? node.vet.factorIds : node.snap.factorIds;
    const isNew = node.kind === 'owned' && diff.newIds.has(id);
    const cls = [
      'lp-node',
      node.kind === 'missing' && `is-missing is-${node.status}`,
      isNew && 'is-new',
      dim && 'is-dimmed',
      selected === id && 'is-selected',
    ]
      .filter(Boolean)
      .join(' ');
    return (
      <button type="button" className={cls} onClick={() => setSelected(id)} aria-pressed={selected === id}>
        <span className="lp-node-head">
          <GameIcon kind="uma" id={cardId} size={30} alt="" />
          <span className="lp-node-name">
            <span className="lp-node-title">{umaName(cardId)}</span>
            <span className="lp-node-sub">{epithet(cardId) ?? ''}</span>
          </span>
          {node.kind === 'owned' && node.vet.rankScore !== undefined && (
            <span className="lp-rating">
              <RankBadge rating={bandOf(node.vet)} size={22} />
              <span className="lp-rating-num" title="Rating score — find it in-game">{fmtRating(node.vet.rankScore)}</span>
            </span>
          )}
        </span>
        {sparkChips(sparksOf(factorIds), true)}
        <span className="lp-node-tags">
          {node.kind === 'missing' && missingTag(node.status)}
          {isNew && <span className="lp-tag lp-tag-new" title="Not in the previous upload">New</span>}
          {node.kind === 'owned' && released(node.vet) && (
            <span className="lp-tag" title={`Last seen in the upload of ${node.vet.lastSeenAt?.slice(0, 10)} — kept for lineage history`}>Released</span>
          )}
          {member.map((b) => (
            <span key={b.id} className="lp-branch-dot" style={{ background: b.color }} title={`${b.name} (${b.role})`} />
          ))}
        </span>
      </button>
    );
  };

  // ------------------------------------------------------------ detail ----
  const selNode = selected ? graph.nodes.get(selected) : undefined;

  const matchLine = (child: LoopVeteran, m: ParentMatch | null, slot: 0 | 1) => {
    if (!m) return <li key={slot} className="lp-muted">Parent {slot + 1}: not in export</li>;
    const cands = rankCandidates(child, slot, veterans);
    const key = overrideKey(child.id, slot);
    return (
      <li key={slot} className="lp-parent-row">
        <div className="lp-parent-head">
          <GameIcon kind="uma" id={m.snap.cardId} size={26} alt="" />
          <strong>P{slot + 1} · {umaName(m.snap.cardId)}</strong>
          {(() => {
            const linked = m.vetId ? veterans.find((x) => x.id === m.vetId) : undefined;
            return linked?.rankScore !== undefined ? <span className="lp-rating-num">{fmtRating(linked.rankScore)}</span> : null;
          })()}
          {m.vetId ? (
            <button type="button" className="lp-link" onClick={() => setSelected(m.vetId)}>
              {m.manual ? 'linked' : `${m.confidence} match`}
              {m.ambiguous ? ' ⚠ ambiguous' : ''}
            </button>
          ) : (
            missingTag(m.missing ?? 'unknown')
          )}
        </div>
        {sparkChips(sparksOf(m.snap.factorIds), true)}
        <div className="lp-muted lp-small">{m.reasons.join(' · ')} · G1 wins {filterG1(m.snap.winSaddles.map(String), g1Set).length}</div>
        <label className="lp-small">
          Link:{' '}
          <select value={overrides[key] ?? ''} onChange={(e) => store.setOverride(key, e.target.value || null)}>
            <option value="">Auto</option>
            <option value="borrowed">Borrowed (a friend's)</option>
            <option value="deleted">Mine, deleted from account</option>
            {cands.map((c) => (
              <option key={c.vet.id} value={c.vet.id}>
                {c.vet.rankScore !== undefined ? `Rating ${fmtRating(c.vet.rankScore)}` : `#${c.vet.id}`} · match {c.score}{released(c.vet) ? ' · released' : ''}{c.vet.createTime ? ` · ${c.vet.createTime.slice(0, 10)}` : ''}
              </option>
            ))}
          </select>
        </label>
      </li>
    );
  };

  let detail: ReactNode = <p className="lp-muted">Select a veteran in the chart to see its sparks, parents and grandparents.</p>;
  if (selNode?.kind === 'owned') {
    const v = selNode.vet;
    const s = sparksOf(v.factorIds);
    const [m1, m2] = graph.matches.get(v.id) ?? [null, null];
    detail = (
      <>
        <div className="lp-detail-head">
          <GameIcon kind="uma" id={v.cardId} size={44} alt="" />
          <div>
            <div className="lp-node-title">{umaName(v.cardId)}</div>
            <div className="lp-muted lp-small">{epithet(v.cardId)} · #{v.id}{v.createTime ? ` · ${v.createTime.slice(0, 10)}` : ''}</div>
          </div>
          <span className="lp-rating lp-rating-lg">
            <RankBadge rating={bandOf(v)} size={30} />
            {v.rankScore !== undefined && <span className="lp-rating-num" title="Rating score — find it in-game">{fmtRating(v.rankScore)}</span>}
          </span>
        </div>
        {diff.newIds.has(v.id) && <p className="lp-small lp-new-note">New since the previous upload.</p>}
        {released(v) && (
          <p className="lp-muted lp-small">
            Not in the latest upload — released in-game. Last seen {v.lastSeenAt?.slice(0, 10)}; kept so its children still link to it.
          </p>
        )}
        {v.stats && (
          <div className="lp-stats">
            {(['spd', 'sta', 'pow', 'gut', 'wit'] as const).map((k) => (
              <span key={k}><span className="lp-muted">{STAT_LABEL[k]}</span> {v.stats![k]}</span>
            ))}
          </div>
        )}
        <h4>Sparks</h4>
        {sparkChips(s, false)}
        <span className="lp-chips">
          {s.white.map((w, i) => (
            <span key={i} className="badge spark-white">{skillName(w.skillId)} {stars(w.stars)}</span>
          ))}
        </span>
        <div className="lp-muted lp-small">G1 wins: {filterG1(v.winSaddles.map(String), g1Set).length}</div>
        <h4>Parents</h4>
        <ul className="lp-list">{[matchLine(v, m1, 0), matchLine(v, m2, 1)]}</ul>
        <h4>Grandparents</h4>
        <ul className="lp-list">
          {v.grandparents.map((g, i) =>
            g ? (
              <li key={i} className="lp-gp-row">
                <GameIcon kind="uma" id={g.cardId} size={22} alt="" />
                <span>{GP_LABELS[i]} · {umaName(g.cardId)}</span>
                {(() => {
                  const st = grandparentStatus(g, veterans);
                  return 'vetId' in st ? (
                    <button type="button" className="lp-link" onClick={() => setSelected(st.vetId)}>in account</button>
                  ) : (
                    missingTag(st.missing)
                  );
                })()}
                {sparkChips(sparksOf(g.factorIds), true)}
              </li>
            ) : (
              <li key={i} className="lp-muted">{GP_LABELS[i]}: —</li>
            ),
          )}
        </ul>
        <div className="lp-detail-actions">
          <button type="button" onClick={addBranch}>New branch ending here</button>
          <button
            type="button"
            className="lp-danger"
            onClick={() => {
              if (window.confirm('Remove this veteran from loop history? (Re-importing brings it back if it is still in your export.)')) {
                void store.deleteVeteran(v.id);
                setSelected(null);
              }
            }}
          >
            Remove
          </button>
        </div>
      </>
    );
  } else if (selNode?.kind === 'missing') {
    detail = (
      <>
        <div className="lp-detail-head">
          <GameIcon kind="uma" id={selNode.snap.cardId} size={44} alt="" />
          <div>
            <div className="lp-node-title">{umaName(selNode.snap.cardId)}</div>
            {missingTag(selNode.status)}
            {selNode.exportedId && <span className="lp-muted lp-small"> · was #{selNode.exportedId}</span>}
          </div>
        </div>
        <p className="lp-muted lp-small">{MISSING[selNode.status].help}</p>
        <h4>Sparks</h4>
        {sparkChips(sparksOf(selNode.snap.factorIds), false)}
        <span className="lp-chips">
          {sparksOf(selNode.snap.factorIds).white.map((w, i) => (
            <span key={i} className="badge spark-white">{skillName(w.skillId)} {stars(w.stars)}</span>
          ))}
        </span>
        <h4>Used by</h4>
        <ul className="lp-list">
          {selNode.usedBy.map((cid) => (
            <li key={cid}>
              <button type="button" className="lp-link" onClick={() => setSelected(cid)}>
                {umaName(vetById.get(cid)?.cardId ?? '')} #{cid}
              </button>
            </li>
          ))}
        </ul>
        <p className="lp-muted lp-small">Wrong? Fix it from a child's Parents → Link menu.</p>
      </>
    );
  }

  return (
    <div className="lp-page">
      <aside className="lp-side">
        <section className="lp-card">
          <h3>Veterans</h3>
          <p className="lp-muted lp-small">
            Import <code>trained_chara_data.json</code> from{' '}
            <a href="https://github.com/Werseter/umadump" target="_blank" rel="noreferrer">umadump</a> (UmaExtractor <code>data.json</code> also works).
            Re-import any time — released veterans stay in your history.
          </p>
          <input
            ref={fileRef}
            type="file"
            accept="application/json,.json"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void onImport(f);
              e.target.value = '';
            }}
          />
          <button type="button" onClick={() => fileRef.current?.click()}>Import JSON…</button>
          <div className="lp-muted lp-small">
            {veterans.length} veterans ({veterans.length - veterans.filter(released).length} in account) · parents not in account:{' '}
            {missingCounts.borrowed} borrowed · {missingCounts.deleted} deleted · {missingCounts.unknown} unknown
          </div>
          {status && <div className="lp-small" role="status">{status}</div>}
        </section>

        {lastImportAt && (
          <section className="lp-card">
            <h3>Since last upload</h3>
            {!prevImportAt ? (
              <p className="lp-muted lp-small">One upload so far ({lastImportAt.slice(0, 10)}). Upload a newer export to see new and released veterans.</p>
            ) : (
              <>
                <p className="lp-muted lp-small">
                  {lastImportAt.slice(0, 10)} vs {prevImportAt.slice(0, 10)} · {diff.newIds.size} new · {diff.releasedIds.size} released
                </p>
                {(['new', 'released'] as const).map((kind) => {
                  const ids = [...(kind === 'new' ? diff.newIds : diff.releasedIds)];
                  if (ids.length === 0) return null;
                  return (
                    <div key={kind} className="lp-change-group">
                      <span className={`lp-tag ${kind === 'new' ? 'lp-tag-new' : ''}`}>{kind === 'new' ? 'New' : 'Released'}</span>
                      {ids.map((id) => {
                        const v = vetById.get(id)!;
                        return (
                          <button key={id} type="button" className="lp-link lp-small" onClick={() => setSelected(id)}>
                            {umaName(v.cardId)}{v.rankScore !== undefined ? ` ${fmtRating(v.rankScore)}` : ''}
                          </button>
                        );
                      })}
                    </div>
                  );
                })}
              </>
            )}
          </section>
        )}

        <section className="lp-card">
          <h3>Branches</h3>
          <p className="lp-muted lp-small">A branch is a line ending at a veteran (its tip) plus all its ancestors. Select a veteran, then:</p>
          <button type="button" onClick={addBranch} disabled={selNode?.kind !== 'owned'}>+ New branch from selected</button>
          <ul className="lp-branches">
            {branches.map((b) => (
              <li key={b.id} className={b.visible ? 'lp-branch' : 'lp-branch is-hidden'}>
                <div className="lp-branch-row">
                  <input type="color" value={b.color} onChange={(e) => patchBranch(b.id, { color: e.target.value })} aria-label="Branch colour" />
                  <input className="lp-branch-name" type="text" value={b.name} onChange={(e) => patchBranch(b.id, { name: e.target.value })} aria-label="Branch name" />
                  <button type="button" className="lp-icon-btn" onClick={() => patchBranch(b.id, { visible: !b.visible })} aria-pressed={b.visible} title={b.visible ? 'Hide (grey out)' : 'Show'}>
                    {b.visible ? '👁' : '⊘'}
                  </button>
                </div>
                <div className="lp-branch-row">
                  <select value={b.role} onChange={(e) => patchBranch(b.id, { role: e.target.value as LoopBranch['role'] })} aria-label="Branch role">
                    <option value="main">Main</option>
                    <option value="side">Side</option>
                  </select>
                  <select value={b.targetCmId ?? ''} onChange={(e) => patchBranch(b.id, { targetCmId: e.target.value || undefined })} aria-label="Target CM">
                    <option value="">No target CM</option>
                    {cms.map((c) => (
                      <option key={c.id} value={c.id}>{c.title}{c.status !== 'confirmed' ? ' (predicted)' : ''}</option>
                    ))}
                  </select>
                </div>
                <div className="lp-branch-row lp-small">
                  <button type="button" className="lp-link" onClick={() => setSelected(b.tipId)}>
                    Tip: {graph.nodes.get(b.tipId)?.kind === 'owned' ? umaName((graph.nodes.get(b.tipId) as { vet: LoopVeteran }).vet.cardId) : 'missing'} · {ancestorsOf(graph, b.tipId).size} nodes
                  </button>
                  {selNode?.kind === 'owned' && selected !== b.tipId && (
                    <button type="button" className="lp-link" onClick={() => patchBranch(b.id, { tipId: selected! })}>Move tip to selected</button>
                  )}
                  <button type="button" className="lp-link lp-danger" onClick={() => store.setBranches((x) => x.filter((y) => y.id !== b.id))}>Delete</button>
                </div>
              </li>
            ))}
          </ul>
          <label className="lp-small">
            <input type="checkbox" checked={onlyBranches} onChange={(e) => setOnlyBranches(e.target.checked)} /> Show only visible branches
          </label>
          <label className="lp-small">
            <input type="checkbox" checked={dimUnbranched} onChange={(e) => store.setDimUnbranched(e.target.checked)} /> Grey out veterans in no branch
          </label>
        </section>

        <section className="lp-card lp-legend lp-small">
          <h3>Legend</h3>
          <div><span className="lp-legend-line" /> matched parent (high/medium)</div>
          <div><span className="lp-legend-line is-dashed" /> parent not in account, or low confidence</div>
          <div><span className="lp-legend-line is-dotted" /> rebuilt from grandparent data (across a deleted veteran)</div>
          <div><span className="lp-legend-line is-amber" /> ambiguous — confirm the link</div>
          <div className="lp-legend-tags">{missingTag('borrowed')}{missingTag('deleted')}{missingTag('unknown')}</div>
          <p className="lp-muted">
            Parents are matched by the exported parent id, else outfit + sparks + race wins + grandparents + creation order.
            Released veterans stay in your history so their children keep linking; a parent deleted before it was ever uploaded
            shows as Deleted (own), and its own parents are rebuilt from the child's grandparent data.
          </p>
        </section>
      </aside>

      <section className="lp-canvas" aria-label="Lineage chart">
        {onlyBranches && view.layers.length === 0 && veterans.length > 0 ? (
          <div className="lp-empty">No visible branches — create one or untick “Show only visible branches”.</div>
        ) : veterans.length === 0 ? (
          <div className="lp-empty">{store.loaded ? 'No veterans yet — import your umadump export to draw your loops.' : 'Loading…'}</div>
        ) : (
          <LineageGraph graph={view} renderNode={renderNode} edgeStyle={edgeStyle} />
        )}
      </section>

      <aside className="lp-detail lp-card">{detail}</aside>
    </div>
  );
}
