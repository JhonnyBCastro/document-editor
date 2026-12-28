import { describe, expect, it, vi } from 'vitest';
import type { EditorView } from '@tiptap/pm/view';
import { PlanningContext } from '../../src/planning-context';
import { createTextProbe } from '../../src/text-probe';

function context(values: number[]) {
    return new PlanningContext({
        installedStructural: values.map((effectiveDisplacement, i) =>
            ({ from: 10 * (i + 1), spec: { effectiveDisplacement } })),
        docSize: 10000, startY: 0, usableHeight: 864, totalGapSize: 220, initialTargetNeutralY: 864,
    });
}

describe('installed displacement within one pass', () => {
    it('matches strict ordered sums at anchors, between anchors and on backwards jumps', () => {
        const values = Array.from({ length: 300 }, (_, i) => 0.1 + i % 11);
        const ctx = context(values);
        for (let i = 0; i < 3100; i++) {
            const pos = i * 937 % 3100;
            const sum = values.reduce((s, x, j) => 10 * (j + 1) < pos ? s + x : s, 0);
            expect(ctx.getInstalledDisplacementBefore(pos)).toBe(sum);
        }
        expect(context([]).getInstalledDisplacementBefore(100)).toBe(0);
    });
    it('limits overflow to the affected suffix', () => {
        const ctx = context([Number.MAX_VALUE, Number.MAX_VALUE, 1]);
        expect(ctx.getInstalledDisplacementBefore(30)).toBeNaN();
        expect(ctx.getInstalledDisplacementBefore(20)).toBe(Number.MAX_VALUE);
        expect(ctx.getInstalledDisplacementBefore(31)).toBeNaN();
    });
});

describe('interior text probes', () => {
    it('delegates the entire pass during composition', () => {
        const view = { composing: true, domAtPos: vi.fn(), coordsAtPos: vi.fn() };
        createTextProbe(view as unknown as EditorView)(12);
        expect(view.domAtPos).not.toHaveBeenCalled();
        expect(view.coordsAtPos).toHaveBeenCalledWith(12);
    });

    it('disables the optional path for this pass if Range geometry is missing', () => {
        const node = document.createTextNode('abcde');
        document.body.append(node);
        const view = { domAtPos: vi.fn(() => ({node, offset: 1})), coordsAtPos: vi.fn() };
        const spy = vi.spyOn(document, 'createRange').mockReturnValue({} as Range);
        try {
            const probe = createTextProbe(view as unknown as EditorView);
            probe(11);
            probe(20);
            expect(view.domAtPos).toHaveBeenCalledTimes(1);
            expect(view.coordsAtPos).toHaveBeenCalledTimes(2);
        } finally {
            spy.mockRestore();
            node.remove();
        }
    });

    it('reuses only the address, measures afresh, and delegates ambiguous positions', () => {
        const node = document.createTextNode('abcde');
        document.body.append(node);
        const fallback = { top: 99, bottom: 100, left: 8, right: 8 };
        const view = { domAtPos: vi.fn((pos: number) => ({node, offset: pos - 10})),
            coordsAtPos: vi.fn(() => fallback) };
        const probe = createTextProbe(view as unknown as EditorView);
        const range = document.createRange();
        const spy = vi.spyOn(document, 'createRange').mockReturnValue(range);
        let top = 1;
        const rects = vi.fn(() => [{ top, bottom: top + 2, left: range.startOffset }]);
        Object.defineProperty(range, 'getClientRects', {value: rects});
        try {
            expect(probe(11).top).toBe(1);
            top = 5;
            expect(probe(13)).toEqual({top: 5, bottom: 7, left: 3, right: 3});
            expect(view.domAtPos).toHaveBeenCalledTimes(1);
            rects.mockReturnValueOnce([]);
            expect(probe(12)).toBe(fallback);
            expect(probe(15)).toBe(fallback);
            expect(probe(10)).toBe(fallback);
            node.data = 'abאde';
            expect(probe(12)).toBe(fallback);
            node.data = 'abcde';
            expect(probe(12).top).toBe(5);
            view.domAtPos.mockImplementationOnce(() => { throw new Error('unavailable'); });
            expect(probe(50)).toBe(fallback);
        } finally {
            spy.mockRestore();
            node.remove();
        }
    });
});
