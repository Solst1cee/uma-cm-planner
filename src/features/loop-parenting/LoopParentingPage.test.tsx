import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { LoopVeteran } from '@/core/loopLineage';

const vets: LoopVeteran[] = [
  { id: '1', cardId: '100101', factorIds: [101, 1101], winSaddles: [], createTime: '2026-01-01', parents: [null, null], grandparents: [null, null, null, null] },
  { id: '2', cardId: '100201', factorIds: [202], winSaddles: [], createTime: '2026-02-01', parents: [{ cardId: '100101', factorIds: [101, 1101], winSaddles: [], owner: 'own' }, { cardId: '100301', factorIds: [303], winSaddles: [], owner: 'foreign' }], grandparents: [null, null, null, null] },
];
const setBranches = vi.fn();
vi.mock('./useLoopStore', () => ({
  useLoopStore: () => ({
    veterans: vets, branches: [], overrides: {}, lastImportAt: null, prevImportAt: null, dimUnbranched: false, loaded: true,
    importFile: vi.fn(), setBranches, setOverride: vi.fn(), setDimUnbranched: vi.fn(), deleteVeteran: vi.fn(),
  }),
}));
vi.mock('@/features/data/gameData', () => ({
  useGameData: () => ({
    skills: [], skillById: new Map(), timeline: [], iconManifest: null,
    umaById: new Map([['100101', { umaId: '100101', nameEn: 'Special Week' }], ['100201', { umaId: '100201', nameEn: 'Silence Suzuka' }], ['100301', { umaId: '100301', nameEn: 'Tokai Teio' }]]),
  }),
  BASE_URL: '/',
}));

import { LoopParentingPage } from './LoopParentingPage';

afterEach(cleanup);

describe('LoopParentingPage', () => {
  it('draws owned + borrowed nodes and opens parent detail on click', () => {
    render(<LoopParentingPage />);
    expect(document.querySelector('.lp-node.is-borrowed')).toBeTruthy(); // the Tokai Teio rental node
    fireEvent.click(screen.getByRole('button', { name: /Silence Suzuka/ }));
    expect(screen.getByText(/P1 · Special Week/)).toBeTruthy();
    expect(screen.getByText(/high match/)).toBeTruthy();
  });
  it('creates a branch tipped at the selected veteran', () => {
    render(<LoopParentingPage />);
    fireEvent.click(screen.getByRole('button', { name: /Silence Suzuka/ }));
    fireEvent.click(screen.getByRole('button', { name: '+ New branch from selected' }));
    const next = setBranches.mock.calls[0]![0]([]);
    expect(next[0]).toMatchObject({ tipId: '2', role: 'main', visible: true });
  });
});
