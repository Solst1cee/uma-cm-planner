/**
 * Loop-parenting persistence: veterans in Dexie `loopVeterans` (v5), branches +
 * manual match overrides + view prefs in the `settings` table. All local to the
 * browser (P2); account sync is a later concern.
 */
import { useCallback, useEffect, useState } from 'react';
import { mergeUpload, uploadDiff, type LoopBranch, type LoopVeteran, type MatchOverrides } from '@/core/loopLineage';
import { db, getSetting, setSetting } from '@/db';
import { parseVeteranExport } from './umadumpParser';

const K_BRANCHES = 'loopBranches';
const K_OVERRIDES = 'loopMatchOverrides';
const K_LAST_IMPORT = 'loopLastImportAt';
const K_PREV_IMPORT = 'loopPrevImportAt';
const K_DIM = 'loopDimUnbranched';

export interface LoopState {
  veterans: LoopVeteran[];
  branches: LoopBranch[];
  overrides: MatchOverrides;
  lastImportAt: string | null;
  /** The upload before the latest — the only one "new" / "released" compare against. */
  prevImportAt: string | null;
  dimUnbranched: boolean;
}

const EMPTY: LoopState = { veterans: [], branches: [], overrides: {}, lastImportAt: null, prevImportAt: null, dimUnbranched: false };

function readFileText(file: File): Promise<string> {
  if (typeof file.text === 'function') return file.text();
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result ?? ''));
    r.onerror = () => reject(r.error ?? new Error('File could not be read.'));
    r.readAsText(file);
  });
}

export function useLoopStore() {
  const [state, setState] = useState<LoopState>(EMPTY);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [veterans, branches, overrides, lastImportAt, prevImportAt, dim] = await Promise.all([
          db.loopVeterans.toArray(),
          getSetting<LoopBranch[]>(K_BRANCHES),
          getSetting<MatchOverrides>(K_OVERRIDES),
          getSetting<string>(K_LAST_IMPORT),
          getSetting<string>(K_PREV_IMPORT),
          getSetting<boolean>(K_DIM),
        ]);
        if (alive) setState({ veterans, branches: branches ?? [], overrides: overrides ?? {}, lastImportAt: lastImportAt ?? null, prevImportAt: prevImportAt ?? null, dimUnbranched: !!dim });
      } catch {
        // No IndexedDB (jsdom / private mode) → stay empty.
      }
      if (alive) setLoaded(true);
    })();
    return () => { alive = false; };
  }, []);

  /** Merge an export into history: veterans missing from it are kept (released
   *  in-game), and the latest vs previous upload drive the New / Released tags. */
  const importFile = useCallback(async (file: File) => {
    const now = new Date().toISOString();
    const { veterans: fresh, skipped } = parseVeteranExport(JSON.parse(await readFileText(file)), now);
    if (fresh.length === 0) throw new Error('No trained veterans found in this file.');
    const stored = await db.loopVeterans.toArray();
    const prevAt = (await getSetting<string>(K_LAST_IMPORT)) ?? null;
    await db.loopVeterans.bulkPut(mergeUpload(stored, fresh, now));
    if (prevAt) await setSetting(K_PREV_IMPORT, prevAt);
    await setSetting(K_LAST_IMPORT, now);
    const all = await db.loopVeterans.toArray();
    setState((s) => ({ ...s, veterans: all, lastImportAt: now, prevImportAt: prevAt }));
    const { newIds, releasedIds } = uploadDiff(all, prevAt, now);
    return { total: fresh.length, skipped, newCount: newIds.size, releasedCount: releasedIds.size, first: !prevAt };
  }, []);

  const setBranches = useCallback((update: (b: LoopBranch[]) => LoopBranch[]) => {
    setState((s) => {
      const branches = update(s.branches);
      void setSetting(K_BRANCHES, branches);
      return { ...s, branches };
    });
  }, []);

  const setOverride = useCallback((key: string, value: string | null) => {
    setState((s) => {
      const overrides = { ...s.overrides };
      if (value === null) delete overrides[key];
      else overrides[key] = value;
      void setSetting(K_OVERRIDES, overrides);
      return { ...s, overrides };
    });
  }, []);

  const setDimUnbranched = useCallback((dim: boolean) => {
    void setSetting(K_DIM, dim);
    setState((s) => ({ ...s, dimUnbranched: dim }));
  }, []);

  const deleteVeteran = useCallback(async (id: string) => {
    await db.loopVeterans.delete(id);
    setState((s) => ({ ...s, veterans: s.veterans.filter((v) => v.id !== id) }));
  }, []);

  return { ...state, loaded, importFile, setBranches, setOverride, setDimUnbranched, deleteVeteran };
}
