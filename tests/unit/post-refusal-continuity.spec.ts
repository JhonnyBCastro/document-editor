import { expectOversizedUnitRefusals, mockOversizedRowBlocks } from './row-refusal-geometry';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { Editor, Extension, Node } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { PaginationExtension, PaginationPluginKey, whenLayoutStable } from '../../src/index';
import { calculatePageProjections } from '../../src/projection';
import type { LayoutConfig } from '../../src/types';

const TEST_LAYOUT: LayoutConfig = {
    page: {
        width: 816,
        height: 1056,
        marginTop: 96,
        marginBottom: 96,
        marginLeft: 96,
        marginRight: 96,
        pageGap: 28,
    },
    policies: {
        widowOrphan: true,
        minLinesBeforeBreak: 2,
        minLinesAfterBreak: 2,
        keepWithNext: true,
        keepWithNextMinLines: 2,
    },
    runningContent: {
        header: { enabled: false, text: '', align: 'center' },
        footer: { enabled: false, text: '', align: 'center' },
        differentFirstPage: false,
    },
};

const PageBreak = Node.create({
    name: 'pageBreak',
    group: 'block',
    atom: true,
    parseHTML() { return [{ tag: 'div[data-type="page-break"]' }]; },
    renderHTML() { return ['div', { 'data-type': 'page-break' }]; },
});

const TableRolesExtension = Extension.create({
    name: 'tableRoles',
    extendNodeSchema(extension) {
        if (extension.name === 'table') return { tableRole: 'table' };
        if (extension.name === 'tableRow') return { tableRole: 'row' };
        if (extension.name === 'tableCell') return { tableRole: 'cell' };
        if (extension.name === 'tableHeader') return { tableRole: 'header_cell' };
        return {};
    },
});

const Table = Node.create({
    name: 'table',
    group: 'block',
    content: 'tableRow+',
    parseHTML() { return [{ tag: 'table' }]; },
    renderHTML() { return ['table', ['tbody', 0]]; },
});

const TableRow = Node.create({
    name: 'tableRow',
    content: '(tableCell | tableHeader)+',
    parseHTML() { return [{ tag: 'tr' }]; },
    renderHTML() { return ['tr', 0]; },
});

const TableCell = Node.create({
    name: 'tableCell',
    content: 'block+',
    addAttributes() { return { colspan: { default: 1 }, rowspan: { default: 1 } }; },
    parseHTML() { return [{ tag: 'td' }]; },
    renderHTML() { return ['td', 0]; },
});

const TableHeader = Node.create({
    name: 'tableHeader',
    content: 'block+',
    addAttributes() { return { colspan: { default: 1 }, rowspan: { default: 1 } }; },
    parseHTML() { return [{ tag: 'th' }]; },
    renderHTML() { return ['th', 0]; },
});

const hosts: HTMLElement[] = [];
const editors: Editor[] = [];

afterEach(() => {
    for (const ed of editors.splice(0)) ed.destroy();
    for (const h of hosts.splice(0)) h.remove();
    vi.restoreAllMocks();
});

function mountEditor(content: any) {
    const holder = document.createElement('div');
    document.body.appendChild(holder);
    hosts.push(holder);
    const editor = new Editor({
        element: holder,
        extensions: [
            StarterKit,
            PageBreak,
            TableRolesExtension,
            Table,
            TableRow,
            TableHeader,
            TableCell,
            PaginationExtension.configure({ layout: TEST_LAYOUT }),
        ],
        content,
    });
    editors.push(editor);

    const edDom = editor.view.dom as HTMLElement;
    vi.spyOn(edDom, 'getBoundingClientRect').mockReturnValue({
        top: 0, left: 96, right: 720, bottom: 9000, width: 624, height: 9000, x: 96, y: 0, toJSON() { return this; },
    } as DOMRect);

    const getAppliedDisplacement = (pos: number, inclusive = false) => {
        const decos = PaginationPluginKey.getState(editor.view.state)?.decorations?.find() || [];
        let sum = 0;
        for (const d of decos) {
            if (!d.spec?.structural) continue;
            if (inclusive ? pos >= d.from : pos > d.from) {
                sum += d.spec.effectiveDisplacement || 0;
            }
        }
        return sum;
    };

    return { editor, getAppliedDisplacement };
}

function makeTable(rows: number, cols: number, prefix: string) {
    return {
        type: 'table',
        content: Array.from({ length: rows }, (_, r) => ({
            type: 'tableRow',
            content: Array.from({ length: cols }, (_, c) => ({
                type: 'tableCell',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: `${prefix}-R${r}C${c}` }] }],
            })),
        })),
    };
}

describe('Post-Refusal Continuity — Projection & Terminal/Pre-Manual Guards (Alternativa A)', () => {
    it('preserves breaks.length + 1 in calculatePageProjections by default and only extends when minPageCount exceeds it', () => {
        const breaks = [
            { status: 'accepted', pos: 100, effectiveDisplacement: 220, reasons: ['natural_overflow'], renderer: 'linear-widget', origin: 'automatic' },
        ] as any;
        expect(calculatePageProjections(breaks, TEST_LAYOUT)).toHaveLength(2);
        expect(calculatePageProjections(breaks, TEST_LAYOUT, 1)).toHaveLength(2);
        expect(calculatePageProjections(breaks, TEST_LAYOUT, 4)).toHaveLength(4);
    });

    it('TERM-01 (afterBlockPos === docSize): keeps trailing fittable block inside Sheet 2 and extends projection without virtual targetNeutralY', async () => {
        const doc = {
            type: 'doc',
            content: [
                makeTable(2, 2, 'Term01'),
                { type: 'paragraph', content: [{ type: 'text', text: 'Trailing P1' }] },
                { type: 'paragraph', content: [{ type: 'text', text: 'Trailing P2' }] },
            ],
        };
        const { editor, getAppliedDisplacement } = mountEditor(doc);
        const tbl = editor.state.doc.firstChild!;
        const tableEnd = tbl.nodeSize;
        const r1Start = 1 + tbl.child(0).nodeSize;
        const p1Pos = tableEnd;
        const p2Pos = tableEnd + editor.state.doc.child(1).nodeSize;

        for (const [pos, baseTop] of [[p1Pos, 2820], [p2Pos, 2860]] as Array<[number, number]>) {
            const dom = editor.view.nodeDOM(pos) as HTMLElement | null;
            if (dom) {
                vi.spyOn(dom, 'getBoundingClientRect').mockImplementation(() => {
                    const dispBefore = getAppliedDisplacement(pos, false);
                    const dispIn = getAppliedDisplacement(pos + 2, true) - dispBefore;
                    const top = baseTop + dispBefore;
                    const bottom = top + 24 + dispIn;
                    return { top, bottom, left: 96, right: 720, width: 624, height: bottom - top, x: 96, y: top, toJSON() { return this; } } as DOMRect;
                });
            }
        }

        mockOversizedRowBlocks(editor, r1Start, { top: 140, bottom: 2820 }, getAppliedDisplacement);

        vi.spyOn(editor.view, 'coordsAtPos').mockImplementation((pos: number) => {
            if (pos === 0) return { top: 0, bottom: 0, left: 0, right: 0 };
            const disp = getAppliedDisplacement(pos, true);
            if (pos < r1Start) return { top: 96 + disp, bottom: 130 + disp, left: 96, right: 720 };
            if (pos < tableEnd) {
                const y = (pos <= r1Start + 3 ? 140 : 2800) + disp;
                return { top: y, bottom: y + 20, left: 96, right: 720 };
            }
            const y = (pos < p2Pos ? 2820 : 2860) + disp;
            return { top: y, bottom: y + 24, left: 96, right: 720 };
        });

        const snap = await whenLayoutStable(editor);
        expectOversizedUnitRefusals(snap);
        expect(snap.diagnostics.some(d => d.code === 'TABLE_INTRAROW_UNSUPPORTED')).toBe(true);
        expect(snap.diagnostics.some(d => d.code === 'STALE_BREAK')).toBe(false);
        expect(snap.breaks.some(b => b.pos === p2Pos + 1)).toBe(false);
        expect(snap.breaks.every(b => b.effectiveDisplacement >= 220)).toBe(true);
        expect(snap.pages.length).toBeGreaterThanOrEqual(3);
        const p2FinalTop = 2860 + getAppliedDisplacement(p2Pos + 1, true);
        const sheet2Top = snap.pages[2].sheetRect.top + TEST_LAYOUT.page.marginTop;
        const sheet2Bot = snap.pages[2].sheetRect.top + TEST_LAYOUT.page.height - TEST_LAYOUT.page.marginBottom;
        expect(p2FinalTop).toBeGreaterThanOrEqual(sheet2Top);
        expect(p2FinalTop + 24).toBeLessThanOrEqual(sheet2Bot);
    });

    it('TERM-02 (afterBlockPos === nextManualPos): keeps pre-manual block in Sheet 2, aligns manual-spacer to Sheet 3 without STALE_BREAK, and represents Sheet 3', async () => {
        const doc = {
            type: 'doc',
            content: [
                makeTable(2, 2, 'Term02'),
                { type: 'paragraph', content: [{ type: 'text', text: 'PreManual P1' }] },
                { type: 'paragraph', content: [{ type: 'text', text: 'PreManual P2' }] },
                { type: 'pageBreak' },
                { type: 'paragraph', content: [{ type: 'text', text: 'AfterManual P3' }] },
            ],
        };
        const { editor, getAppliedDisplacement } = mountEditor(doc);
        const tbl = editor.state.doc.firstChild!;
        const tableEnd = tbl.nodeSize;
        const r1Start = 1 + tbl.child(0).nodeSize;
        const p1Pos = tableEnd;
        const p2Pos = p1Pos + editor.state.doc.child(1).nodeSize;
        const pbPos = p2Pos + editor.state.doc.child(2).nodeSize;
        const p3Pos = pbPos + editor.state.doc.child(3).nodeSize;

        for (const [pos, baseTop] of [[p1Pos, 2820], [p2Pos, 2860], [p3Pos, 2900]] as Array<[number, number]>) {
            const dom = editor.view.nodeDOM(pos) as HTMLElement | null;
            if (dom) {
                vi.spyOn(dom, 'getBoundingClientRect').mockImplementation(() => {
                    const dispBefore = getAppliedDisplacement(pos, pos === p3Pos);
                    const dispIn = pos === p3Pos ? 0 : (getAppliedDisplacement(pos + 2, true) - dispBefore);
                    const top = baseTop + dispBefore;
                    const bottom = top + 24 + dispIn;
                    return { top, bottom, left: 96, right: 720, width: 624, height: bottom - top, x: 96, y: top, toJSON() { return this; } } as DOMRect;
                });
            }
        }

        mockOversizedRowBlocks(editor, r1Start, { top: 140, bottom: 2820 }, getAppliedDisplacement);

        vi.spyOn(editor.view, 'coordsAtPos').mockImplementation((pos: number) => {
            if (pos === 0) return { top: 0, bottom: 0, left: 0, right: 0 };
            const disp = getAppliedDisplacement(pos, true);
            if (pos < r1Start) return { top: 96 + disp, bottom: 130 + disp, left: 96, right: 720 };
            if (pos < tableEnd) {
                const y = (pos <= r1Start + 3 ? 140 : 2800) + disp;
                return { top: y, bottom: y + 20, left: 96, right: 720 };
            }
            if (pos < p2Pos) return { top: 2820 + disp, bottom: 2844 + disp, left: 96, right: 720 };
            if (pos < pbPos) return { top: 2860 + disp, bottom: 2884 + disp, left: 96, right: 720 };
            if (pos === pbPos) return { top: 2890 + disp, bottom: 2890 + disp, left: 96, right: 720 };
            return { top: 2900 + disp, bottom: 2924 + disp, left: 96, right: 720 };
        });

        const snap = await whenLayoutStable(editor);
        expectOversizedUnitRefusals(snap);
        expect(snap.diagnostics.some(d => d.code === 'TABLE_INTRAROW_UNSUPPORTED')).toBe(true);
        expect(snap.diagnostics.some(d => d.code === 'STALE_BREAK')).toBe(false);
        expect(snap.breaks.some(b => b.pos === p2Pos + 1)).toBe(false);
        const manualBreak = snap.breaks.find(b => b.origin === 'manual' && b.renderer === 'manual-spacer');
        expect(manualBreak).toBeDefined();
        expect(manualBreak!.effectiveDisplacement).toBeGreaterThanOrEqual(220);
        expect(snap.pages.length).toBeGreaterThanOrEqual(4);
        const p3FinalTop = 2900 + getAppliedDisplacement(p3Pos + 1, true);
        const sheet3Top = snap.pages[3].sheetRect.top + TEST_LAYOUT.page.marginTop;
        const sheet3Bot = snap.pages[3].sheetRect.top + TEST_LAYOUT.page.height - TEST_LAYOUT.page.marginBottom;
        expect(p3FinalTop).toBeGreaterThanOrEqual(sheet3Top);
        expect(p3FinalTop + 24).toBeLessThanOrEqual(sheet3Bot);
    });

    it('Option 1B ordinary non-refusal preservation: computes identical natural breaks when no table refusal exists', async () => {
        const origGetClientRects = Range.prototype.getClientRects;
        const doc = {
            type: 'doc',
            content: [
                { type: 'paragraph', content: [{ type: 'text', text: 'Ord P1' }] },
                { type: 'paragraph', content: [{ type: 'text', text: 'Ord P2' }] },
                { type: 'pageBreak' },
                { type: 'paragraph', content: [{ type: 'text', text: 'Ord After Manual' }] },
            ],
        };
        const { editor, getAppliedDisplacement } = mountEditor(doc);
        const p1Pos = 0;
        const p2Pos = editor.state.doc.child(0).nodeSize;
        const pbPos = p2Pos + editor.state.doc.child(1).nodeSize;
        const p3Pos = pbPos + editor.state.doc.child(2).nodeSize;

        Range.prototype.getClientRects = function () {
            const text = this.startContainer?.textContent || '';
            const base = text.includes('Ord P1') ? 920 : text.includes('Ord P2') ? 950 : text.includes('Ord After Manual') ? 990 : -1;
            if (base < 0) return origGetClientRects.call(this);
            const targetPos = base === 920 ? p1Pos : base === 950 ? p2Pos : p3Pos;
            const d = getAppliedDisplacement(targetPos + 1, true);
            const r = { top: base + d, bottom: base + 24 + d, left: 96, right: 720, width: 624, height: 24, x: 96, y: base + d, toJSON() { return this; } } as DOMRect;
            return { 0: r, length: 1, item: (i: number) => (i === 0 ? r : null), [Symbol.iterator]: function* () { yield r; } } as unknown as DOMRectList;
        };

        try {
            for (const [pos, baseTop] of [[p1Pos, 920], [p2Pos, 950], [p3Pos, 990]] as Array<[number, number]>) {
                const dom = editor.view.nodeDOM(pos) as HTMLElement | null;
                if (dom) {
                    vi.spyOn(dom, 'getBoundingClientRect').mockImplementation(() => {
                        const dispBefore = getAppliedDisplacement(pos, pos === p3Pos);
                        const dispIn = pos === p3Pos ? 0 : (getAppliedDisplacement(pos + 2, true) - dispBefore);
                        const top = baseTop + dispBefore;
                        const bottom = top + 24 + dispIn;
                        return { top, bottom, left: 96, right: 720, width: 624, height: bottom - top, x: 96, y: top, toJSON() { return this; } } as DOMRect;
                    });
                }
            }
            vi.spyOn(editor.view, 'coordsAtPos').mockImplementation((pos: number) => {
                if (pos === 0) return { top: 0, bottom: 0, left: 0, right: 0 };
                const disp = getAppliedDisplacement(pos, false);
                if (pos < p2Pos) return { top: 920 + disp, bottom: 944 + disp, left: 96, right: 720 };
                if (pos < pbPos) return { top: 950 + disp, bottom: 974 + disp, left: 96, right: 720 };
                if (pos === pbPos) return { top: 980 + disp, bottom: 980 + disp, left: 96, right: 720 };
                return { top: 990 + disp, bottom: 1014 + disp, left: 96, right: 720 };
            });

            const snap = await whenLayoutStable(editor);
            expect(snap.diagnostics).toHaveLength(0);
            // p2 (950..974 crosses T1=960) emits natural break with spaceLeft = 960 - 950 = 10 -> D = 230
            const autoBreak = snap.breaks.find(b => b.origin === 'automatic');
            expect(autoBreak).toBeDefined();
            expect(autoBreak!.effectiveDisplacement).toBe(230);
            expect(snap.pages.length).toBe(snap.breaks.length + 1);
        } finally {
            Range.prototype.getClientRects = origGetClientRects;
        }
    });

    it('Retires exceptional projection when catchup_achieved is reached and keeps ordinary breaks.length + 1 for EOF-only refusal', async () => {
        // Refused table at EOF with no post-refusal admissible content -> must NOT extend pages beyond breaks.length + 1
        const docEofRefusal = {
            type: 'doc',
            content: [
                makeTable(2, 2, 'EofRefused'),
            ],
        };
        const { editor, getAppliedDisplacement } = mountEditor(docEofRefusal);
        const tbl = editor.state.doc.firstChild!;
        const tableEnd = tbl.nodeSize;
        const r1Start = 1 + tbl.child(0).nodeSize;

        mockOversizedRowBlocks(editor, r1Start, { top: 140, bottom: 2820 }, getAppliedDisplacement);

        vi.spyOn(editor.view, 'coordsAtPos').mockImplementation((pos: number) => {
            if (pos === 0) return { top: 0, bottom: 0, left: 0, right: 0 };
            const disp = getAppliedDisplacement(pos, true);
            if (pos < r1Start) return { top: 96 + disp, bottom: 130 + disp, left: 96, right: 720 };
            const y = (pos <= r1Start + 3 ? 140 : 2800) + disp;
            return { top: y, bottom: y + 20, left: 96, right: 720 };
        });

        const snap = await whenLayoutStable(editor);
        expectOversizedUnitRefusals(snap);
        expect(snap.diagnostics.some(d => d.code === 'TABLE_INTRAROW_UNSUPPORTED')).toBe(true);
        expect(snap.breaks).toHaveLength(0);
        expect(snap.pages).toHaveLength(1);
    });

    it('Successive refusals: T1 catches up (retired) while later T2 remains pending and governs post-T2 projection + manual alignment', async () => {
        const origGetClientRects = Range.prototype.getClientRects;
        // T1 refused (96..3380, sheets 0..3 -> 3 internal boundaries) -> 4 catchup paras emit breaks with spaceLeft > 0 on Sheet 3 -> T1 retired (catchup_achieved).
        // Later T2 refused (ends on Sheet 7 physical y~7760) -> P_t2 fits on Sheet 7 + pageBreak -> Obrigacao T2 on Sheet 8!
        const doc = {
            type: 'doc',
            content: [
                makeTable(2, 2, 'T1'),
                { type: 'paragraph', content: [{ type: 'text', text: 'T1 Catchup 1' }] },
                { type: 'paragraph', content: [{ type: 'text', text: 'T1 Catchup 2' }] },
                { type: 'paragraph', content: [{ type: 'text', text: 'T1 Catchup 3' }] },
                { type: 'paragraph', content: [{ type: 'text', text: 'T1 Catchup 4' }] },
                makeTable(2, 2, 'T2'),
                { type: 'paragraph', content: [{ type: 'text', text: 'T2 PostPara' }] },
                { type: 'pageBreak' },
                { type: 'paragraph', content: [{ type: 'text', text: 'T2 AfterManual' }] },
            ],
        };
        const { editor, getAppliedDisplacement } = mountEditor(doc);
        const t1 = editor.state.doc.child(0);
        const t1End = t1.nodeSize;
        const t1R1Start = 1 + t1.child(0).nodeSize;
        const c1Pos = t1End;
        const c2Pos = c1Pos + editor.state.doc.child(1).nodeSize;
        const c3Pos = c2Pos + editor.state.doc.child(2).nodeSize;
        const c4Pos = c3Pos + editor.state.doc.child(3).nodeSize;
        const t2Pos = c4Pos + editor.state.doc.child(4).nodeSize;
        const t2 = editor.state.doc.child(5);
        const t2End = t2Pos + t2.nodeSize;
        const t2R1Start = t2Pos + 1 + t2.child(0).nodeSize;
        const pT2Pos = t2End;
        const pbPos = pT2Pos + editor.state.doc.child(6).nodeSize;
        const pAfterPos = pbPos + editor.state.doc.child(7).nodeSize;

        const paraMap: Array<[string, number, number]> = [
            ['T1 Catchup 1', c1Pos, 3420],
            ['T1 Catchup 2', c2Pos, 3450],
            ['T1 Catchup 3', c3Pos, 3480],
            ['T1 Catchup 4', c4Pos, 3535],
            ['T2 PostPara', pT2Pos, 7480],
            ['T2 AfterManual', pAfterPos, 7530],
        ];
        Range.prototype.getClientRects = function () {
            const text = this.startContainer?.textContent || '';
            const hit = paraMap.find(([lbl]) => text.includes(lbl));
            if (!hit) return origGetClientRects.call(this);
            const [, pPos, baseTop] = hit;
            const d = getAppliedDisplacement(pPos + 1, true);
            const r = { top: baseTop + d, bottom: baseTop + 24 + d, left: 96, right: 720, width: 624, height: 24, x: 96, y: baseTop + d, toJSON() { return this; } } as DOMRect;
            return { 0: r, length: 1, item: (i: number) => (i === 0 ? r : null), [Symbol.iterator]: function* () { yield r; } } as unknown as DOMRectList;
        };

        try {
            for (const [, pos, baseTop] of paraMap) {
                const dom = editor.view.nodeDOM(pos) as HTMLElement | null;
                if (dom) {
                    vi.spyOn(dom, 'getBoundingClientRect').mockImplementation(() => {
                        const dispBefore = getAppliedDisplacement(pos, pos === pAfterPos);
                        const dispIn = pos === pAfterPos ? 0 : (getAppliedDisplacement(pos + 2, true) - dispBefore);
                        const top = baseTop + dispBefore;
                        const bottom = top + 24 + dispIn;
                        return { top, bottom, left: 96, right: 720, width: 624, height: bottom - top, x: 96, y: top, toJSON() { return this; } } as DOMRect;
                    });
                }
            }

            mockOversizedRowBlocks(editor, t1R1Start, { top: 140, bottom: 3400 }, getAppliedDisplacement);
            mockOversizedRowBlocks(editor, t2R1Start, { top: 3630, bottom: 7460 }, getAppliedDisplacement);

            vi.spyOn(editor.view, 'coordsAtPos').mockImplementation((pos: number) => {
                if (pos === 0) return { top: 0, bottom: 0, left: 0, right: 0 };
                const disp = getAppliedDisplacement(pos, false);
                if (pos < t1R1Start) return { top: 96 + disp, bottom: 130 + disp, left: 96, right: 720 };
                if (pos < t1End) {
                    const y = (pos <= t1R1Start + 3 ? 140 : 3380) + disp;
                    return { top: y, bottom: y + 20, left: 96, right: 720 };
                }
                if (pos < c2Pos) return { top: 3420 + disp, bottom: 3444 + disp, left: 96, right: 720 };
                if (pos < c3Pos) return { top: 3450 + disp, bottom: 3474 + disp, left: 96, right: 720 };
                if (pos < c4Pos) return { top: 3480 + disp, bottom: 3504 + disp, left: 96, right: 720 };
                if (pos < t2Pos) return { top: 3535 + disp, bottom: 3559 + disp, left: 96, right: 720 };
                if (pos < t2R1Start) return { top: 3585 + disp, bottom: 3615 + disp, left: 96, right: 720 };
                if (pos < t2End) {
                    const y = (pos <= t2R1Start + 3 ? 3630 : 7440) + disp;
                    return { top: y, bottom: y + 20, left: 96, right: 720 };
                }
                if (pos < pbPos) return { top: 7480 + disp, bottom: 7504 + disp, left: 96, right: 720 };
                if (pos === pbPos) return { top: 7520 + disp, bottom: 7520 + disp, left: 96, right: 720 };
                return { top: 7530 + disp, bottom: 7554 + disp, left: 96, right: 720 };
            });

            const snap = await whenLayoutStable(editor);
            expectOversizedUnitRefusals(snap, 2);
            expect(snap.diagnostics.filter(d => d.code === 'TABLE_INTRAROW_UNSUPPORTED')).toHaveLength(2);
            expect(snap.diagnostics.filter(d => d.code === 'STALE_BREAK')).toHaveLength(0);
            const manualBreak = snap.breaks.find(b => b.origin === 'manual' && b.renderer === 'manual-spacer');
            expect(manualBreak).toBeDefined();
            expect(manualBreak!.effectiveDisplacement).toBeGreaterThanOrEqual(220);
            // After T1 catchup (+897px): T2 PostPara at 8377 (Sheet 7: 7684..8548) -> manual aligns T2 AfterManual to Sheet 8 (idx 8)
            expect(snap.pages.length).toBeGreaterThanOrEqual(9);
            const pAfterFinalTop = 7530 + getAppliedDisplacement(pAfterPos + 1, true);
            const sheet8Top = snap.pages[8].sheetRect.top + TEST_LAYOUT.page.marginTop;
            const sheet8Bot = snap.pages[8].sheetRect.top + TEST_LAYOUT.page.height - TEST_LAYOUT.page.marginBottom;
            expect(pAfterFinalTop).toBeGreaterThanOrEqual(sheet8Top);
            expect(pAfterFinalTop + 24).toBeLessThanOrEqual(sheet8Bot);
        } finally {
            Range.prototype.getClientRects = origGetClientRects;
        }
    });
});
