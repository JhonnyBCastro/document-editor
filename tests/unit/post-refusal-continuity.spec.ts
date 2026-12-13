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
});
