import { describe, expect, it, vi, afterEach } from 'vitest';
import { Editor, Extension, Node } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TableMap } from '@tiptap/pm/tables';
import { PaginationExtension, PaginationPluginKey } from '../../src/index';
import { PlanningContext } from '../../src/planning-context';
import { resolveTableStructuralPosition, evaluateTablePolicies } from '../../src/policies';
import type { BreakCandidate, LayoutConfig } from '../../src/types';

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

const BASE_LAYOUT: LayoutConfig = {
    page: { width: 816, height: 1056, marginTop: 96, marginRight: 96, marginBottom: 96, marginLeft: 96, pageGap: 28 },
    policies: { keepWithNext: true, widowOrphan: true, minLinesBeforeBreak: 2, minLinesAfterBreak: 2, keepWithNextMinLines: 2 },
    runningContent: {
        header: { enabled: false, text: '', align: 'center' },
        footer: { enabled: false, text: '', align: 'center' },
        differentFirstPage: false,
    },
};

const hosts: HTMLElement[] = [];
const editors: Editor[] = [];

afterEach(() => {
    for (const ed of editors.splice(0)) ed.destroy();
    for (const h of hosts.splice(0)) h.remove();
    vi.restoreAllMocks();
});

function mountTestEditor(content: any) {
    const host = document.createElement('div');
    document.body.appendChild(host);
    hosts.push(host);
    const editor = new Editor({
        element: host,
        extensions: [
            StarterKit,
            TableRolesExtension,
            Table,
            TableRow,
            TableHeader,
            TableCell,
            PaginationExtension.configure({ layout: BASE_LAYOUT }),
        ],
        content,
    });
    editors.push(editor);
    return { editor, controller: (editor.storage as any).pagination.controller };
}

function makeParagraphs(lines: string[]) {
    return lines.map(text => ({
        type: 'paragraph',
        content: text ? [{ type: 'text', text }] : undefined,
    }));
}

function buildAsymmetric3x3Doc() {
    return {
        type: 'doc',
        content: [
            {
                type: 'table',
                content: [
                    {
                        type: 'tableRow',
                        content: [
                            { type: 'tableCell', content: makeParagraphs(['R0C0 line 1', 'R0C0 line 2', 'R0C0 line 3', 'R0C0 line 4']) },
                            { type: 'tableCell', content: makeParagraphs(['R0C1 line 1', 'R0C1 line 2']) },
                            { type: 'tableCell', content: makeParagraphs(['R0C2 line 1']) },
                        ],
                    },
                    {
                        type: 'tableRow',
                        content: [
                            { type: 'tableCell', content: makeParagraphs(['R1C0 a', 'R1C0 b', 'R1C0 c', 'R1C0 d', 'R1C0 e', 'R1C0 f']) },
                            { type: 'tableCell', content: makeParagraphs(['R1C1 a', 'R1C1 b', 'R1C1 c', 'R1C1 d', 'R1C1 e', 'R1C1 f', 'R1C1 g']) },
                            { type: 'tableCell', content: makeParagraphs(['R1C2 short']) },
                        ],
                    },
                    {
                        type: 'tableRow',
                        content: [
                            { type: 'tableCell', content: makeParagraphs(['R2C0 line 1']) },
                            { type: 'tableCell', content: makeParagraphs(['R2C1 line 1']) },
                            { type: 'tableCell', content: makeParagraphs(['R2C2 line 1']) },
                        ],
                    },
                ],
            },
        ],
    };
}

function getRowOffsets(doc: any, rowIndex: number) {
    const tNode = doc.child(0);
    let rPos = 1;
    for (let i = 0; i < rowIndex; i++) {
        rPos += tNode.child(i).nodeSize;
    }
    const rNode = tNode.child(rowIndex);
    const rEnd = rPos + rNode.nodeSize;
    let cPos = rPos + 1;
    const cells: Array<{ cPos: number; cEnd: number }> = [];
    for (let c = 0; c < rNode.childCount; c++) {
        const cNode = rNode.child(c);
        cells.push({ cPos, cEnd: cPos + cNode.nodeSize });
        cPos += cNode.nodeSize;
    }
    return { tNode, rPos, rEnd, cells };
}

function makeTestCtx(docSize: number, targetNeutralY = 976) {
    return new PlanningContext({
        installedStructural: [],
        docSize,
        startY: 112.5,
        usableHeight: 864,
        totalGapSize: 220,
        initialTargetNeutralY: targetNeutralY,
    });
}

describe('Intermediate row anchor resolution in M×N flat textual tables', () => {
    it.each([false, true])('anchors intermediate-row collective overflow inside the last cell (step exits table: %s)', (crossesTableExit) => {
        const { editor, controller } = mountTestEditor(buildAsymmetric3x3Doc());
        const doc = editor.state.doc;
        const { tNode, rPos: r1Pos, rEnd: r1End, cells } = getRowOffsets(doc, 1);
        const lastCell = cells[cells.length - 1];
        const expectedAnchor = lastCell.cEnd - 1;
        expect(expectedAnchor).toBe(r1End - 2);
        expect(expectedAnchor).toBeGreaterThanOrEqual(lastCell.cPos);
        expect(expectedAnchor).toBeLessThan(r1End - 1);

        vi.spyOn(editor.view.dom, 'getBoundingClientRect').mockReturnValue({
            top: 16.5,
            bottom: 1300,
            left: 96,
            right: 720,
            width: 624,
            height: 1283.5,
        } as DOMRect);

        const tableDom = document.createElement('table');
        const r1Dom = document.createElement('tr');
        Object.defineProperty(r1Dom, 'offsetHeight', { value: 348, configurable: true });
        r1Dom.getBoundingClientRect = () => ({ top: 692.5, bottom: 1041.5, left: 96, right: 720, width: 624, height: 349 } as DOMRect);

        vi.spyOn(editor.view, 'nodeDOM').mockImplementation((p: number) => {
            if (p === 0) return tableDom;
            if (p === r1Pos) return r1Dom;
            return null;
        });

        const ctx = makeTestCtx(doc.content.size, 976);
        const hit = controller.findTableClosingOverflowOnStep(
            ctx,
            lastCell.cPos + 2,
            crossesTableExit ? tNode.nodeSize : r1End,
            Infinity,
            864,
            () => 0
        );

        expect(hit).toBe(expectedAnchor);
        expect(hit).not.toBe(r1End - 1);

        // Preserve distinct structural roles across row_boundary, first cell, last-cell anchor, unresolvable closing, and next row_boundary
        expect(resolveTableStructuralPosition(doc, 0, tNode, r1Pos).kind).toBe('row_boundary');
        expect(resolveTableStructuralPosition(doc, 0, tNode, r1Pos + 1)).toMatchObject({ kind: 'cell', cellPos: cells[0].cPos });
        expect(resolveTableStructuralPosition(doc, 0, tNode, hit!)).toMatchObject({ kind: 'cell', cellPos: lastCell.cPos });
        expect(resolveTableStructuralPosition(doc, 0, tNode, r1End - 1).kind).toBe('unresolvable');
        expect(resolveTableStructuralPosition(doc, 0, tNode, r1End)).toMatchObject({ kind: 'row_boundary', rowStart: r1End });
        expect(resolveTableStructuralPosition(doc, 0, tNode, tNode.nodeSize - 1).kind).toBe('table_closing');

        vi.spyOn(editor.view, 'coordsAtPos').mockImplementation((p: number) => {
            if (p < r1End - 2) return { top: 694, bottom: 710, left: 100, right: 100 } as any;
            return { top: 840, bottom: 856, left: 520, right: 520 } as any;
        });

        const cand: BreakCandidate = {
            kind: 'table',
            exactPos: hit!,
            naturalPos: hit!,
            targetNeutralY: 976,
            tableNode: tNode,
            tablePos: 0,
            map: TableMap.get(tNode),
            dom: tableDom,
            lastBreakPos: 0,
        };
        const decision = evaluateTablePolicies(cand, editor.view, BASE_LAYOUT);
        expect(decision.status).toBe('accepted');
        expect(decision.pos).toBe(r1Pos);
        expect(decision.reasons).toContain('natural_table_row');
    });

    it('runs full performLayout without TABLE_CELL_RESOLUTION_FAILED and emits natural_table_row at r1Pos when c2 step jumps past r1End', () => {
        const { editor, controller } = mountTestEditor(buildAsymmetric3x3Doc());
        const doc = editor.state.doc;
        const { rPos: r0Pos } = getRowOffsets(doc, 0);
        const { rPos: r1Pos, rEnd: r1End, cells: r1Cells } = getRowOffsets(doc, 1);
        const { rPos: r2Pos, rEnd: r2End } = getRowOffsets(doc, 2);

        vi.spyOn(editor.view.dom, 'getBoundingClientRect').mockReturnValue({
            top: 16.5,
            bottom: 1300,
            left: 96,
            right: 720,
            width: 624,
            height: 1283.5,
        } as DOMRect);

        const tableDom = document.createElement('table');
        const r0Dom = document.createElement('tr');
        const r1Dom = document.createElement('tr');
        const r2Dom = document.createElement('tr');

        const spacerOffset = () => {
            const decos = PaginationPluginKey.getState(editor.view.state)?.decorations?.find() ?? [];
            const rowDeco = decos.find((d: any) => d.from === r1Pos && d.spec?.effectiveDisplacement);
            return Number(rowDeco?.spec?.effectiveDisplacement ?? 0);
        };

        Object.defineProperty(r0Dom, 'offsetHeight', { value: 580, configurable: true });
        r0Dom.getBoundingClientRect = () => ({ top: 112.5, bottom: 692.5, left: 96, right: 720, width: 624, height: 580 } as DOMRect);

        Object.defineProperty(r1Dom, 'offsetHeight', { value: 349, configurable: true });
        r1Dom.getBoundingClientRect = () => {
            const disp = spacerOffset();
            return { top: 692.5, bottom: 1041.5 + disp, left: 96, right: 720, width: 624, height: 349 + disp } as DOMRect;
        };

        Object.defineProperty(r2Dom, 'offsetHeight', { value: 120, configurable: true });
        r2Dom.getBoundingClientRect = () => {
            const disp = spacerOffset();
            return { top: 1041.5 + disp, bottom: 1161.5 + disp, left: 96, right: 720, width: 624, height: 120 } as DOMRect;
        };

        vi.spyOn(editor.view, 'nodeDOM').mockImplementation((p: number) => {
            if (p === 0) return tableDom;
            if (p === r0Pos) return r0Dom;
            if (p === r1Pos) return r1Dom;
            if (p === r2Pos) return r2Dom;
            return null;
        });

        vi.spyOn(editor.view, 'coordsAtPos').mockImplementation((p: number) => {
            const disp = p > r1Pos ? spacerOffset() : 0;
            if (p < r1Pos) {
                const top = 120 + ((p / r1Pos) * 540);
                return { top, bottom: top + 16, left: 100, right: 100 } as any;
            }
            if (p < r1Cells[2].cPos) {
                // Early cells overflow before c2 starts; ensure c2 is hit on step 20 and r1 < r1End - 1
                const frac = (p - r1Pos) / (r1Cells[2].cPos - r1Pos);
                const top = 700 + frac * 140 + disp;
                return { top, bottom: top + 16, left: 100, right: 100 } as any;
            }
            if (p < r1End - 1) {
                const top = 840 + disp;
                return { top, bottom: top + 16, left: 520, right: 520 } as any;
            }
            if (p < r2Pos) {
                return { top: 1041.5 + disp, bottom: 1041.5 + disp, left: 520, right: 520 } as any;
            }
            if (p <= r2End) {
                const frac = (p - r2Pos) / Math.max(1, r2End - r2Pos);
                const top = 1045 + frac * 100 + disp;
                return { top, bottom: top + 16, left: 100, right: 100 } as any;
            }
            const top = 1170 + disp;
            return { top, bottom: top + 16, left: 100, right: 100 } as any;
        });

        let latestSnap: any = null;
        controller.deferStableIfChanged = false;
        controller.onLayoutStable = (snap: any) => { latestSnap = snap; };

        controller.performLayout();
        controller.performLayout();

        expect(latestSnap).not.toBeNull();
        expect(latestSnap.diagnostics.some((d: any) => d.code === 'TABLE_CELL_RESOLUTION_FAILED')).toBe(false);
        expect(latestSnap.breaks).toHaveLength(1);
        expect(latestSnap.breaks[0].pos).toBe(r1Pos);
        expect(latestSnap.breaks[0].reasons).toContain('natural_table_row');
    });

    it('preserves monotonic progress guard when currentLastBreakPos is inside r1 and leaves table_closing untouched', () => {
        const { editor, controller } = mountTestEditor(buildAsymmetric3x3Doc());
        const doc = editor.state.doc;
        const { rPos: r1Pos, rEnd: r1End, cells } = getRowOffsets(doc, 1);
        const lastCell = cells[cells.length - 1];
        const expectedAnchor = lastCell.cEnd - 1;

        vi.spyOn(editor.view.dom, 'getBoundingClientRect').mockReturnValue({
            top: 16.5,
            bottom: 1300,
            left: 96,
            right: 720,
            width: 624,
            height: 1283.5,
        } as DOMRect);

        const tableDom = document.createElement('table');
        const r1Dom = document.createElement('tr');
        Object.defineProperty(r1Dom, 'offsetHeight', { value: 920, configurable: true });
        r1Dom.getBoundingClientRect = () => ({ top: 200, bottom: 1120, left: 96, right: 720, width: 624, height: 920 } as DOMRect);

        vi.spyOn(editor.view, 'nodeDOM').mockImplementation((p: number) => {
            if (p === 0) return tableDom;
            if (p === r1Pos) return r1Dom;
            return null;
        });

        const ctxMid = makeTestCtx(doc.content.size, 976);
        ctxMid.breaks.push({
            status: 'accepted',
            pos: cells[0].cPos + 8,
            effectiveDisplacement: 220,
            reasons: ['table_intrarow_coordinated'],
            renderer: 'linear-widget',
            origin: 'automatic',
        });
        expect(
            controller.findTableClosingOverflowOnStep(ctxMid, lastCell.cPos + 1, r1End, Infinity, 864, () => 0)
        ).toBe(expectedAnchor);

        const ctxAtAnchor = makeTestCtx(doc.content.size, 976);
        ctxAtAnchor.breaks.push({
            status: 'accepted',
            pos: expectedAnchor,
            effectiveDisplacement: 220,
            reasons: ['table_intrarow_coordinated'],
            renderer: 'linear-widget',
            origin: 'automatic',
        });
        expect(
            controller.findTableClosingOverflowOnStep(ctxAtAnchor, lastCell.cPos + 1, r1End, Infinity, 864, () => 0)
        ).toBeNull();

        // Final-row / table_closing case still resolves to tableEnd - 1
        const tableEnd = doc.child(0).nodeSize;
        const r2Dom = document.createElement('tr');
        Object.defineProperty(r2Dom, 'offsetHeight', { value: 260, configurable: true });
        r2Dom.getBoundingClientRect = () => ({ top: 880, bottom: 1140, left: 96, right: 720, width: 624, height: 260 } as DOMRect);
        const { rPos: r2Pos } = getRowOffsets(doc, 2);
        vi.spyOn(editor.view, 'nodeDOM').mockImplementation((p: number) => {
            if (p === 0) return tableDom;
            if (p === r2Pos) return r2Dom;
            return null;
        });
        const ctxClosing = makeTestCtx(doc.content.size, 976);
        expect(
            controller.findTableClosingOverflowOnStep(ctxClosing, tableEnd - 4, doc.content.size, Infinity, 864, () => 0)
        ).toBe(tableEnd - 1);
    });
});
