import { describe, expect, it, afterEach, vi } from 'vitest';
import { Editor, Extension, Node } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TableMap } from '@tiptap/pm/tables';
import { PaginationExtension, PaginationPluginKey, whenLayoutStable } from '../../src/index';
import { PlanningContext, type CoordinatedRowBoundaryRecord } from '../../src/planning-context';
import { TabularCoordinator, type TabularAdapter } from '../../src/tabular-coordinator';
import type { BreakCandidate, BreakDecision, LayoutConfig, LayoutDiagnostic } from '../../src/types';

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

function mountTestEditor(content: any, layout: LayoutConfig = BASE_LAYOUT) {
    const host = document.createElement('div');
    document.body.appendChild(host);
    hosts.push(host);
    const editor = new Editor({
        element: host,
        extensions: [
            StarterKit,
            PageBreak,
            TableRolesExtension,
            Table,
            TableRow,
            TableHeader,
            TableCell,
            PaginationExtension.configure({ layout }),
        ],
        content,
    });
    editors.push(editor);
    return { editor, controller: (editor.storage as any).pagination.controller };
}

function makeBoundaryRecord(
    boundaryIdx: number,
    anchorPos: number,
    targetNeutralY: number,
    sheetBottomScreen: number,
    disp: number,
    perCellEntries: Array<[number, number, number]>
): CoordinatedRowBoundaryRecord {
    return {
        boundaryIdx,
        anchorPos,
        targetNeutralY,
        sheetBottomScreen,
        spaceLeft: Math.max(0, disp - 220),
        disp,
        perCellSplits: new Map(
            perCellEntries.map(([cellIdx, pos, overflowTopScreen]) => [
                cellIdx,
                { pos, overflowTopScreen, disp },
            ])
        ),
    };
}

function mockBox(el: HTMLElement, rect: { top: number; bottom: number; left?: number; right?: number; width?: number }) {
    const height = Math.max(0, rect.bottom - rect.top);
    const left = rect.left ?? 96;
    const width = rect.width ?? 280;
    const right = rect.right ?? left + width;
    Object.defineProperty(el, 'offsetHeight', { value: height, configurable: true });
    el.getBoundingClientRect = () => ({
        top: rect.top,
        bottom: rect.bottom,
        left,
        right,
        width,
        height,
        x: left,
        y: rect.top,
        toJSON() { return this; },
    } as DOMRect);
}

function getRowOffsets(tableNode: any, tablePos: number) {
    const rows: Array<{
        rowIndex: number;
        rowPos: number;
        rowEnd: number;
        rowNode: any;
        cells: Array<{
            cellIndex: number;
            cellPos: number;
            cellEnd: number;
            cellNode: any;
            paras: Array<{ paraPos: number; paraEnd: number; paraNode: any }>;
        }>;
    }> = [];
    let rowPos = tablePos + 1;
    for (let r = 0; r < tableNode.childCount; r++) {
        const rowNode = tableNode.child(r);
        const rowEnd = rowPos + rowNode.nodeSize;
        const cells = [];
        let cellPos = rowPos + 1;
        for (let c = 0; c < rowNode.childCount; c++) {
            const cellNode = rowNode.child(c);
            const cellEnd = cellPos + cellNode.nodeSize;
            const paras = [];
            let childPos = cellPos + 1;
            for (let p = 0; p < cellNode.childCount; p++) {
                const paraNode = cellNode.child(p);
                paras.push({ paraPos: childPos, paraEnd: childPos + paraNode.nodeSize, paraNode });
                childPos += paraNode.nodeSize;
            }
            cells.push({ cellIndex: c, cellPos, cellEnd, cellNode, paras });
            cellPos = cellEnd;
        }
        rows.push({ rowIndex: r, rowPos, rowEnd, rowNode, cells });
        rowPos = rowEnd;
    }
    return rows;
}

function makeBaseAdapter(overrides: Partial<TabularAdapter> = {}): TabularAdapter {
    return {
        doc: { nodeAt: () => null },
        docSize: 1000,
        admittedMarks: new Set(['underline', 'strike']),
        isEligibleFlatSingleCellTable: () => false,
        isEligibleFlatSingleRowMultiCellTable: () => false,
        isEligibleFlatMultiRowMultiCellTable: () => false,
        resolveRowTargetFromCandidate: () => null,
        resolveIntegralTableTransport: () => ({ status: 'none' }),
        resolveCoordinatedIntrarowBreak: () => ({ status: 'none' }),
        resolveIntraparCellBreak: () => ({ status: 'none' }),
        findNextAdmissibleTableRowPos: () => null,
        findFirstTableCellPos: () => null,
        isAdmissibleTableRowBreakPos: () => false,
        evaluateBaseTablePolicy: () => ({
            status: 'blocked',
            code: 'TABLE_INTRAROW_UNSUPPORTED',
            pos: 10,
            effectiveDisplacement: 0,
            reasons: ['table_intrarow_unsupported'],
            renderer: 'table-row-spacer',
        }),
        validatePolicyDecision: () => {},
        ...overrides,
    };
}

describe('Consolidação: avaliação coordenada da linha, uso no planejamento e os 5 controles discriminantes', () => {
    it('Controle 1: contenção solicitada com e sem fronteira anterior fundamenta avanço no ponto real de uso (performLayout) e exercita também o percurso ordinário', async () => {
        const doc = {
            type: 'doc',
            content: [
                {
                    type: 'table',
                    content: [
                        {
                            type: 'tableRow',
                            content: [
                                {
                                    type: 'tableCell',
                                    content: [
                                        { type: 'paragraph', content: [{ type: 'text', text: 'R0C0 P0 cabe na folha 1' }] },
                                        { type: 'paragraph', content: [{ type: 'text', text: 'R0C0 P1 parcela restante comprida o suficiente para sonda cruzar folha 1 e caber na folha 2' }] },
                                    ],
                                },
                                {
                                    type: 'tableCell',
                                    content: [
                                        { type: 'paragraph', content: [{ type: 'text', text: 'R0C1 P0 cabe na folha 1' }] },
                                    ],
                                },
                            ],
                        },
                        {
                            type: 'tableRow',
                            content: [
                                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R1C0 cabe na folha 2' }] }] },
                                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R1C1 cabe na folha 2' }] }] },
                            ],
                        },
                    ],
                },
                { type: 'paragraph', content: [{ type: 'text', text: 'Parágrafo posterior em folha 2' }] },
            ],
        };

        const { editor, controller } = mountTestEditor(doc);
        const tableNode = editor.state.doc.firstChild!;
        const rows = getRowOffsets(tableNode, 0);
        const r0 = rows[0];
        const r1 = rows[1];
        const c0p0 = r0.cells[0].paras[0];
        const c0p1 = r0.cells[0].paras[1];
        const c1p0 = r0.cells[1].paras[0];
        const postParaPos = tableNode.nodeSize;

        // 1A. Uso direto em performLayout:
        // R0 estende de 900..1000 em folha 1 (bottom=960) -> requer k=0 em c0p1 (960).
        // Após k=0 (disp=220), em Passo 1/2 fechamento ou R1:
        // - R0 tem k=0 válida; simulamos rowHeight > 864 em R0 quando sonda atinge fechamento de R0 (r0.rowEnd - 3)
        //   para acionar avaliação coordenada com existingRowIntrapars=1 enquanto c0p1 cabe na folha 2 -> contained_advance!
        // - R1 cabe inteira na folha 2 e também pode ser sondada por altura/folga ou avançar ordinariamente!
        const getDisp = (pos: number, inclusive = false): number => {
            const st = PaginationPluginKey.getState(editor.state);
            const decos = st?.decorations?.find() || [];
            let d = 0;
            for (const dec of decos) {
                if (dec.spec?.structural && (inclusive ? pos >= dec.from : pos > dec.from)) {
                    d += dec.spec.effectiveDisplacement || 0;
                }
            }
            return d;
        };
        const mockDynBox = (el: HTMLElement | null, baseTop: number, baseBottom: number, posForBefore: number, posForAfter?: number) => {
            if (!el) return;
            Object.defineProperty(el, 'offsetHeight', { get: () => baseBottom - baseTop + (posForAfter !== undefined ? getDisp(posForAfter, true) - getDisp(posForBefore, false) : 0), configurable: true });
            el.getBoundingClientRect = () => {
                const db = getDisp(posForBefore, false);
                const da = posForAfter !== undefined ? getDisp(posForAfter, true) : db;
                const top = baseTop + db;
                const bottom = baseBottom + da;
                return { top, bottom, left: 96, right: 400, width: 304, height: Math.max(0, bottom - top), x: 96, y: top, toJSON() { return this; } } as DOMRect;
            };
        };

        vi.spyOn(editor.view.dom, 'getBoundingClientRect').mockReturnValue({
            top: 0, bottom: 2100, left: 0, right: 816, width: 816, height: 2100, x: 0, y: 0, toJSON() { return this; },
        } as DOMRect);
        const boxSpecs = new Map<number, [number, number, number, number]>([
            [0, [896, 1600, 0, tableNode.nodeSize]],
            [r0.rowPos, [896, 1010, r0.rowPos, r0.rowEnd]],
            [r0.cells[0].cellPos, [896, 1010, r0.cells[0].cellPos, r0.cells[0].cellEnd]],
            [r0.cells[1].cellPos, [896, 940, 0, 0]],
            [c0p0.paraPos, [900, 940, c0p0.paraPos, c0p0.paraEnd]],
            [c0p1.paraPos, [970, 1010, c0p1.paraPos + 1, c0p1.paraEnd]],
            [c1p0.paraPos, [900, 936, 0, 0]],
            [r1.rowPos, [1020, 1090, r1.rowPos, r1.rowEnd]],
        ]);
        for (const c of r1.cells) {
            boxSpecs.set(c.cellPos, [1020, 1090, c.cellPos, c.cellEnd]);
            for (const p of c.paras) boxSpecs.set(p.paraPos, [1030, 1060, p.paraPos, p.paraEnd]);
        }
        boxSpecs.set(postParaPos, [1120, 1150, postParaPos, postParaPos + 10]);

        const origNodeDOM1 = editor.view.nodeDOM.bind(editor.view);
        vi.spyOn(editor.view, 'nodeDOM').mockImplementation((p: number) => {
            const el = origNodeDOM1(p) as HTMLElement | null;
            const spec = boxSpecs.get(p);
            if (el && spec) {
                mockDynBox(el, spec[0], spec[1], spec[2], spec[3]);
            }
            return el;
        });

        vi.spyOn(editor.view, 'coordsAtPos').mockImplementation((p: number) => {
            const d = getDisp(p, false);
            if (p >= postParaPos) return { top: 1120 + d, bottom: 1150 + d, left: 96, right: 400 } as any;
            if (p >= r1.rowPos) return { top: 1030 + d, bottom: 1060 + d, left: 96, right: 400 } as any;
            if (p >= c0p1.paraPos && p < c0p1.paraEnd) return { top: 970 + getDisp(c0p1.paraPos + 1, false), bottom: 1010 + getDisp(c0p1.paraPos + 1, false), left: 96, right: 350 } as any;
            if (p >= c1p0.paraPos) return { top: 900, bottom: 936, left: 420, right: 680 } as any;
            return { top: 900 + d, bottom: 940 + d, left: 96, right: 350 } as any;
        });

        const snapOrdinary = await whenLayoutStable(editor);
        const stateOrdinary = controller.getLastRowEvaluationState();
        // Percurso ordinário + fronteira k=0 sem recusa nem quebra desnecessária após k=0:
        expect(snapOrdinary.diagnostics).toHaveLength(0);
        expect(snapOrdinary.breaks.map(b => b.pos)).toEqual([c0p1.paraPos]);
        expect(stateOrdinary.refusedUnitContinuities).toHaveLength(0);
        expect(stateOrdinary.blockedRegions).toHaveLength(0);
        expect(stateOrdinary.openRowEvaluations).toHaveLength(0);

        // 1B. Demonstração direta no ponto de uso do TabularCoordinator (resolveInitialTableDecision):
        // Tanto sem fronteira anterior (k=0) quanto após fronteira anterior válida (k=0 preservada):
        const coordinator = new TabularCoordinator();
        const diagList: LayoutDiagnostic[] = [];
        const ctxNoPrior = new PlanningContext({
            installedStructural: [],
            docSize: editor.state.doc.content.size,
            startY: 96,
            usableHeight: 864,
            totalGapSize: 220,
            initialTargetNeutralY: 960,
        });
        const candR1: BreakCandidate = {
            kind: 'table',
            exactPos: r1.cells[0].cellPos + 1,
            naturalPos: r1.rowEnd - 1,
            targetNeutralY: 960,
            tableNode,
            tablePos: 0,
            map: TableMap.get(tableNode),
            dom: editor.view.nodeDOM(0) as HTMLElement,
            lastBreakPos: 0,
        };
        const targetR1 = { rowIndex: 1, rowPos: r1.rowPos, rowEnd: r1.rowEnd, rowNode: r1.rowNode };
        // Para R1 dentro de sheetBottomScreen=1300 (cabe inteira):
        const resNoPrior = coordinator.resolveInitialTableDecision(
            ctxNoPrior,
            makeBaseAdapter({
                doc: editor.state.doc,
                docSize: editor.state.doc.content.size,
                isEligibleFlatMultiRowMultiCellTable: () => true,
                resolveRowTargetFromCandidate: () => targetR1,
                resolveCoordinatedIntrarowBreak: (c, ex, tr) =>
                    (controller as any).resolveCoordinatedIntrarowBreak(c, 1824, 0, 864, 220, ex, undefined, () => 0, tr),
            }),
            candR1,
            { status: 'blocked', code: 'TABLE_INTRAROW_UNSUPPORTED', pos: candR1.exactPos, effectiveDisplacement: 0, reasons: ['table_intrarow_unsupported'], renderer: 'table-row-spacer' },
            diagList,
            false,
            1824,
            t => t,
            candR1.exactPos
        );
        expect(resNoPrior.kind).toBe('contained_advance');
        expect(ctxNoPrior.breaks).toHaveLength(0);
        expect(ctxNoPrior.rowEvaluations.get(r1.rowPos)).toMatchObject({ conclusion: 'contained', sufficiency: 'resolved', reason: 'no_overflow' });
        expect(diagList).toHaveLength(0);

        // Com fronteira anterior k=0 em R0 e c0p1 cabendo em folha 2 (1180..2044):
        const ctxWithPrior = new PlanningContext({
            installedStructural: [],
            docSize: editor.state.doc.content.size,
            startY: 96,
            usableHeight: 864,
            totalGapSize: 220,
            initialTargetNeutralY: 960,
        });
        const k0Rec = makeBoundaryRecord(0, c0p1.paraPos, 960, 960, 220, [[0, c0p1.paraPos, 970]]);
        ctxWithPrior.incorporateBreak({
            decision: { status: 'accepted', origin: 'automatic', pos: c0p1.paraPos, effectiveDisplacement: 0, reasons: ['table_cell_intrapar_split', 'table_row_intrapar_split'], renderer: 'linear-widget' },
            breakNeutralY: 970,
            fingerprint: ctxWithPrior.captureFingerprint(0),
            scopePos: 0,
            intrarowBoundary: { tablePos: 0, tableEnd: tableNode.nodeSize, cellCount: 2, rowPos: r0.rowPos, rowEnd: r0.rowEnd, rowIndex: 0, record: k0Rec },
        });
        const candR0After = { ...candR1, exactPos: c0p1.paraPos + 2, naturalPos: r0.rowEnd - 1, targetNeutralY: ctxWithPrior.targetNeutralY, lastBreakPos: c0p1.paraPos };
        const targetR0 = { rowIndex: 0, rowPos: r0.rowPos, rowEnd: r0.rowEnd, rowNode: r0.rowNode };
        const rowMetaR0 = ctxWithPrior.intrarowTableMeta.get(0)!.rows!.get(r0.rowPos)!;
        const resAfter = coordinator.resolveInitialTableDecision(
            ctxWithPrior,
            makeBaseAdapter({
                doc: editor.state.doc,
                docSize: editor.state.doc.content.size,
                isEligibleFlatMultiRowMultiCellTable: () => true,
                resolveRowTargetFromCandidate: () => targetR0,
                resolveCoordinatedIntrarowBreak: (c, ex, tr) =>
                    (controller as any).resolveCoordinatedIntrarowBreak(c, ctxWithPrior.targetNeutralY, ctxWithPrior.getLastBreakPos(), 864, 220, ex, rowMetaR0, () => 0, tr),
            }),
            candR0After,
            { status: 'blocked', code: 'TABLE_INTRAROW_UNSUPPORTED', pos: candR0After.exactPos, effectiveDisplacement: 0, reasons: ['row_exceeds_page_height'], renderer: 'table-row-spacer' },
            diagList,
            false,
            ctxWithPrior.targetNeutralY + 20,
            t => t,
            candR0After.exactPos
        );
        expect(resAfter.kind).toBe('contained_advance');
        if (resAfter.kind === 'contained_advance') {
            expect(resAfter.existingBoundariesCount).toBe(1);
            expect(resAfter.reason).toBe('remaining_parcels_contained');
            expect(resAfter.advanceToPos).toBe(r0.rowEnd);
        }
        expect(ctxWithPrior.breaks.map(b => b.pos)).toEqual([c0p1.paraPos]);
        expect(ctxWithPrior.refusedUnitContinuities).toHaveLength(0);
        expect(ctxWithPrior.blockedRegions).toHaveLength(0);
        expect(diagList).toHaveLength(0);
    });

    it('Controle 2: encerramento precoce em Passo 1 por unidade indivisível > usableHeight fundamenta recusa no escopo da linha e preserva R0 e continuidade', () => {
        const doc = {
            type: 'doc',
            content: [
                {
                    type: 'table',
                    content: [
                        {
                            type: 'tableRow',
                            content: [
                                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R0C0 P0' }] }, { type: 'paragraph', content: [{ type: 'text', text: 'R0C0 P1' }] }] },
                                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R0C1 P0' }] }] },
                            ],
                        },
                        {
                            type: 'tableRow',
                            content: [
                                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R1C0 gigante indivisível' }] }] },
                                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R1C1 normal' }] }] },
                            ],
                        },
                    ],
                },
                { type: 'paragraph', content: [{ type: 'text', text: 'Continuação após recusa R1' }] },
            ],
        };
        const { editor, controller } = mountTestEditor(doc);
        const tableNode = editor.state.doc.firstChild!;
        const [r0, r1] = getRowOffsets(tableNode, 0);

        mockBox(editor.view.nodeDOM(0) as HTMLElement, { top: 96, bottom: 2300 });
        mockBox(editor.view.nodeDOM(r1.rowPos) as HTMLElement, { top: 1200, bottom: 2200 });
        mockBox(editor.view.nodeDOM(r1.cells[0].cellPos) as HTMLElement, { top: 1200, bottom: 2200 });
        mockBox(editor.view.nodeDOM(r1.cells[1].cellPos) as HTMLElement, { top: 1200, bottom: 1260 });
        mockBox(editor.view.nodeDOM(r1.cells[0].paras[0].paraPos) as HTMLElement, { top: 1200, bottom: 2150 }); // 950px > 864px
        mockBox(editor.view.nodeDOM(r1.cells[1].paras[0].paraPos) as HTMLElement, { top: 1200, bottom: 1240 });

        const targetR1 = { rowIndex: 1, rowPos: r1.rowPos, rowEnd: r1.rowEnd, rowNode: r1.rowNode };
        const candR1: BreakCandidate = {
            kind: 'table',
            exactPos: r1.cells[0].paras[0].paraPos,
            naturalPos: r1.rowEnd - 1,
            targetNeutralY: 2044,
            tableNode,
            tablePos: 0,
            map: TableMap.get(tableNode),
            dom: editor.view.nodeDOM(0) as HTMLElement,
            lastBreakPos: r0.cells[0].paras[1].paraPos,
        };

        const outcome = (controller as any).resolveCoordinatedIntrarowBreak(
            candR1,
            2044,
            r0.cells[0].paras[1].paraPos,
            864,
            220,
            0,
            undefined,
            () => 0,
            targetR1
        );
        expect(outcome.status).toBe('conclusive_impediment');
        expect(outcome.reason).toBe('indivisible_unit_exceeds_usable_height');
        expect(outcome.failingCellIndex).toBe(0);

        const ctx = new PlanningContext({
            installedStructural: [],
            docSize: editor.state.doc.content.size,
            startY: 96,
            usableHeight: 864,
            totalGapSize: 220,
            initialTargetNeutralY: 960,
        });
        const r0Bound = makeBoundaryRecord(0, r0.cells[0].paras[1].paraPos, 960, 960, 220, [[0, r0.cells[0].paras[1].paraPos, 970]]);
        ctx.incorporateBreak({
            decision: { status: 'accepted', origin: 'automatic', pos: r0.cells[0].paras[1].paraPos, effectiveDisplacement: 0, reasons: ['table_cell_intrapar_split', 'table_row_intrapar_split'], renderer: 'linear-widget' },
            breakNeutralY: 970,
            fingerprint: ctx.captureFingerprint(0),
            scopePos: 0,
            intrarowBoundary: { tablePos: 0, tableEnd: tableNode.nodeSize, cellCount: 2, rowPos: r0.rowPos, rowEnd: r0.rowEnd, rowIndex: 0, record: r0Bound },
        });
        const diagnostics: LayoutDiagnostic[] = [];
        const stepRes = new TabularCoordinator().resolveInitialTableDecision(
            ctx,
            makeBaseAdapter({
                doc: editor.state.doc,
                docSize: editor.state.doc.content.size,
                isEligibleFlatMultiRowMultiCellTable: () => true,
                resolveRowTargetFromCandidate: () => targetR1,
                resolveCoordinatedIntrarowBreak: () => outcome,
            }),
            candR1,
            { status: 'blocked', code: 'TABLE_INTRAROW_UNSUPPORTED', pos: candR1.exactPos, effectiveDisplacement: 0, reasons: ['row_exceeds_page_height'], renderer: 'table-row-spacer' },
            diagnostics,
            false,
            2100,
            t => t,
            candR1.exactPos
        );
        expect(stepRes.kind).toBe('blocked_advance');
        expect(ctx.breaks.map(b => b.pos)).toEqual([r0.cells[0].paras[1].paraPos]); // R0 preservada
        expect(ctx.blockedRegions).toEqual([expect.objectContaining({ start: r1.rowPos, end: tableNode.nodeSize })]);
        expect(ctx.refusedUnitContinuities).toHaveLength(1);
        expect(ctx.refusedUnitContinuities[0].status).toBe('pending');
        expect(ctx.rowEvaluations.get(r1.rowPos)?.reason).toBe('indivisible_unit_exceeds_usable_height');
        expect(diagnostics.some(d => d.code === 'TABLE_INTRAROW_UNSUPPORTED')).toBe(true);
    });

    it('Controle 3: diante de informação indisponível mantém linha em aberto (inclusive preservando k=0 prévia) e retoma fragmentação após restauração', async () => {
        const doc = {
            type: 'doc',
            content: [
                {
                    type: 'table',
                    content: [
                        {
                            type: 'tableRow',
                            content: [
                                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R0C0 cabe' }] }] },
                                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R0C1 cabe' }] }] },
                            ],
                        },
                        {
                            type: 'tableRow',
                            content: [
                                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R1C0 P0' }] }, { type: 'paragraph', content: [{ type: 'text', text: 'R1C0 P1' }] }] },
                                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R1C1 P0' }] }] },
                            ],
                        },
                    ],
                },
            ],
        };
        const { editor, controller } = mountTestEditor(doc);
        const tableNode = editor.state.doc.firstChild!;
        const [r0, r1] = getRowOffsets(tableNode, 0);
        const origNodeDOM = editor.view.nodeDOM.bind(editor.view);

        const getDisp3 = (pos: number, inclusive = false): number => {
            const st = PaginationPluginKey.getState(editor.state);
            const decos = st?.decorations?.find() || [];
            let d = 0;
            for (const dec of decos) {
                if (dec.spec?.structural && (inclusive ? pos >= dec.from : pos > dec.from)) {
                    d += dec.spec.effectiveDisplacement || 0;
                }
            }
            return d;
        };
        const mockDynBox3 = (el: HTMLElement | null, baseTop: number, baseBottom: number, posForBefore: number, posForAfter?: number) => {
            if (!el) return;
            Object.defineProperty(el, 'offsetHeight', { get: () => baseBottom - baseTop + (posForAfter !== undefined ? getDisp3(posForAfter, true) - getDisp3(posForBefore, false) : 0), configurable: true });
            el.getBoundingClientRect = () => {
                const db = getDisp3(posForBefore, false);
                const da = posForAfter !== undefined ? getDisp3(posForAfter, true) : db;
                const top = baseTop + db;
                const bottom = baseBottom + da;
                return { top, bottom, left: 96, right: 400, width: 304, height: Math.max(0, bottom - top), x: 96, y: top, toJSON() { return this; } } as DOMRect;
            };
        };

        vi.spyOn(editor.view.dom, 'getBoundingClientRect').mockReturnValue({
            top: 96, bottom: 1800, left: 96, right: 720, width: 624, height: 1704, x: 96, y: 96, toJSON() { return this; },
        } as DOMRect);
        mockDynBox3(editor.view.nodeDOM(0) as HTMLElement, 96, 1120, 0, tableNode.nodeSize);
        mockDynBox3(editor.view.nodeDOM(r0.rowPos) as HTMLElement, 96, 200, r0.rowPos, r0.rowEnd);
        for (const c of r0.cells) {
            mockDynBox3(editor.view.nodeDOM(c.cellPos) as HTMLElement, 96, 200, c.cellPos, c.cellEnd);
            for (const p of c.paras) mockDynBox3(editor.view.nodeDOM(p.paraPos) as HTMLElement, 100, 140, p.paraPos, p.paraEnd);
        }
        mockDynBox3(editor.view.nodeDOM(r1.rowPos) as HTMLElement, 200, 1120, r1.rowPos, r1.rowEnd);
        mockDynBox3(editor.view.nodeDOM(r1.cells[0].cellPos) as HTMLElement, 200, 1100, r1.cells[0].cellPos, r1.cells[0].cellEnd);
        mockDynBox3(editor.view.nodeDOM(r1.cells[0].paras[0].paraPos) as HTMLElement, 204, 300, r1.cells[0].paras[0].paraPos, r1.cells[0].paras[0].paraEnd);
        mockDynBox3(editor.view.nodeDOM(r1.cells[0].paras[1].paraPos) as HTMLElement, 940, 1080, r1.cells[0].paras[1].paraPos + 1, r1.cells[0].paras[1].paraEnd);

        let hideR1C1 = true;
        vi.spyOn(editor.view, 'nodeDOM').mockImplementation((p: number) => {
            if (hideR1C1 && p === r1.cells[1].cellPos) return null;
            return origNodeDOM(p);
        });
        vi.spyOn(editor.view, 'coordsAtPos').mockImplementation((p: number) => {
            const d = getDisp3(p, true);
            if (p < r1.rowPos) return { top: 110 + d, bottom: 130 + d, left: 100, right: 200 } as any;
            if (p < r1.cells[0].paras[1].paraPos) return { top: 210 + d, bottom: 230 + d, left: 100, right: 200 } as any;
            if (p < r1.cells[1].cellPos) return { top: 940 + d, bottom: 1080 + d, left: 100, right: 200 } as any;
            return { top: 1000 + d, bottom: 1110 + d, left: 420, right: 520 } as any;
        });

        const snapOpen = await whenLayoutStable(editor);
        const stateOpen = controller.getLastRowEvaluationState();
        expect(snapOpen.breaks).toHaveLength(0);
        expect(snapOpen.diagnostics.some(d => d.code === 'ROW_EVALUATION_INCONCLUSIVE')).toBe(true);
        expect(snapOpen.diagnostics.some(d => d.code === 'TABLE_INTRAROW_UNSUPPORTED')).toBe(false);
        expect(stateOpen.openRowEvaluations.some((o: any) => o.rowPos === r1.rowPos && o.reason === 'unavailable_cell_dom')).toBe(true);
        expect(stateOpen.refusedUnitContinuities).toHaveLength(0);
        expect(stateOpen.blockedRegions).toHaveLength(0);

        // Restaura informação pertinente e solicita novo layout -> retoma fragmentação em R1C0 P1!
        hideR1C1 = false;
        mockDynBox3(editor.view.nodeDOM(r1.cells[1].cellPos) as HTMLElement, 200, 260, r1.cells[1].cellPos, r1.cells[1].cellEnd);
        mockDynBox3(editor.view.nodeDOM(r1.cells[1].paras[0].paraPos) as HTMLElement, 204, 244, r1.cells[1].paras[0].paraPos, r1.cells[1].paras[0].paraEnd);
        editor.view.dispatch(editor.state.tr.setMeta('forceLayout', true));
        const snapRestored = await whenLayoutStable(editor);
        const stateRestored = controller.getLastRowEvaluationState();
        expect(snapRestored.diagnostics).toHaveLength(0);
        expect(snapRestored.breaks.map(b => b.pos)).toEqual([r1.cells[0].paras[1].paraPos]);
        expect(stateRestored.openRowEvaluations).toHaveLength(0);
    });

    it('Controle 4 (Altura estimada com geometria insuficiente): preserva H_row > U sem concluir recusa quando admissibilidade da fragmentação está indeterminada', () => {
        const doc = {
            type: 'doc',
            content: [
                {
                    type: 'table',
                    content: [
                        {
                            type: 'tableRow',
                            content: [
                                {
                                    type: 'tableCell',
                                    content: [
                                        { type: 'paragraph', content: [{ type: 'text', text: 'R0C0 P0 sem CSS layout' }] },
                                        { type: 'paragraph', content: [{ type: 'text', text: 'R0C0 P1 sem CSS layout' }] },
                                    ],
                                },
                                {
                                    type: 'tableCell',
                                    content: [
                                        { type: 'paragraph', content: [{ type: 'text', text: 'R0C1 P0 sem CSS layout' }] },
                                    ],
                                },
                            ],
                        },
                        {
                            type: 'tableRow',
                            content: [
                                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R1C0' }] }] },
                                { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R1C1' }] }] },
                            ],
                        },
                    ],
                },
            ],
        };
        const { editor, controller } = mountTestEditor(doc);
        const tableNode = editor.state.doc.firstChild!;
        const [r0] = getRowOffsets(tableNode, 0);

        // Sem layout CSS em cell/para (pRect={0,0,0,0}, lines=[]), mas coordsAtPos estima rowHeight = 2000 > usableHeight(864)
        vi.spyOn(editor.view, 'coordsAtPos').mockImplementation((p: number) => {
            if (p <= r0.cells[0].paras[0].paraEnd) return { top: 160, bottom: 180, left: 100, right: 300 } as any;
            return { top: 2140, bottom: 2160, left: 420, right: 620 } as any;
        });

        const cand: BreakCandidate = {
            kind: 'table',
            exactPos: r0.cells[0].cellPos + 1,
            naturalPos: r0.rowEnd - 1,
            targetNeutralY: 960,
            tableNode,
            tablePos: 0,
            map: TableMap.get(tableNode),
            dom: editor.view.nodeDOM(0) as HTMLElement,
            lastBreakPos: 0,
        };
        const targetR0 = { rowIndex: 0, rowPos: r0.rowPos, rowEnd: r0.rowEnd, rowNode: r0.rowNode };

        const outcome = (controller as any).resolveCoordinatedIntrarowBreak(
            cand,
            960,
            0,
            864,
            220,
            0,
            undefined,
            () => 0,
            targetR0
        );
        // Preserva o que a estimativa estabelece (rowHeight=2000 > 864), MAS permanece inconclusivo sem recusa conclusiva!
        expect(outcome.status).toBe('inconclusive');
        expect(outcome.reason).toBe('degenerate_or_nonfinite_geometry');
        expect(outcome.estimatedRowHeight).toBe(2000);
        expect(outcome.exceedsUsableHeight).toBe(true);

        const ctx = new PlanningContext({
            installedStructural: [],
            docSize: editor.state.doc.content.size,
            startY: 96,
            usableHeight: 864,
            totalGapSize: 220,
            initialTargetNeutralY: 960,
        });
        const diagnostics: LayoutDiagnostic[] = [];
        const stepRes = new TabularCoordinator().resolveInitialTableDecision(
            ctx,
            makeBaseAdapter({
                doc: editor.state.doc,
                docSize: editor.state.doc.content.size,
                isEligibleFlatMultiRowMultiCellTable: () => true,
                resolveRowTargetFromCandidate: () => targetR0,
                resolveCoordinatedIntrarowBreak: () => outcome,
            }),
            cand,
            { status: 'blocked', code: 'TABLE_INTRAROW_UNSUPPORTED', pos: cand.exactPos, effectiveDisplacement: 0, reasons: ['row_exceeds_page_height'], renderer: 'table-row-spacer' },
            diagnostics,
            false,
            980,
            t => t,
            cand.exactPos
        );

        expect(stepRes.kind).toBe('inconclusive_advance');
        if (stepRes.kind === 'inconclusive_advance') {
            expect(stepRes.estimatedRowHeight).toBe(2000);
            expect(stepRes.exceedsUsableHeight).toBe(true);
        }
        expect(ctx.refusedUnitContinuities).toHaveLength(0);
        expect(ctx.blockedRegions).toHaveLength(0);
        expect(ctx.openRowEvaluations[0]).toMatchObject({
            rowPos: r0.rowPos,
            estimatedRowHeight: 2000,
            exceedsUsableHeight: true,
        });
        expect(diagnostics[0].code).toBe('ROW_EVALUATION_INCONCLUSIVE');
    });

    it('Controle 5 (Reaproveitamento estrito): reutiliza na mesma época válida, não reutiliza inconclusivo e invalida entre épocas mesmo quando valores agregados coincidem', () => {
        const ctx = new PlanningContext({
            installedStructural: [],
            docSize: 1000,
            startY: 96,
            usableHeight: 864,
            totalGapSize: 220,
            initialTargetNeutralY: 960,
        });
        const tableNode = {
            nodeSize: 400,
            childCount: 2,
            child: (r: number) => ({ nodeSize: 199, childCount: 2 }),
        };
        const targetR0 = { rowIndex: 0, rowPos: 101, rowEnd: 300, rowNode: tableNode.child(0) };
        const targetR1 = { rowIndex: 1, rowPos: 300, rowEnd: 499, rowNode: tableNode.child(1) };
        const candR0: BreakCandidate = {
            kind: 'table',
            exactPos: 120,
            naturalPos: 299,
            targetNeutralY: 960,
            tablePos: 100,
            tableNode,
            map: { width: 2, height: 2 } as any,
            lastBreakPos: 0,
        };

        const spyResolve = vi.fn(() => ({
            status: 'contained' as const,
            reason: 'no_overflow' as const,
            existingBoundariesCount: 0,
            measuredCellCount: 2,
            sheetBottomScreen: 960,
        }));
        const adapter = makeBaseAdapter({
            isEligibleFlatMultiRowMultiCellTable: () => true,
            resolveRowTargetFromCandidate: (c) => (c.exactPos < 300 ? targetR0 : targetR1),
            resolveCoordinatedIntrarowBreak: spyResolve,
        });
        const coordinator = new TabularCoordinator();

        // 5A. Mesma época (epoch=0): segunda chamada reutiliza conclusão válida
        const ev1 = coordinator.evaluateOrRevertFlatMultiRow(ctx, adapter, candR0);
        expect(ev1.kind).toBe('contained');
        expect(ev1.reusedEvaluation).toBe(false);
        expect(spyResolve).toHaveBeenCalledTimes(1);

        const ev2 = coordinator.evaluateOrRevertFlatMultiRow(ctx, adapter, candR0);
        expect(ev2.kind).toBe('contained');
        expect(ev2.reusedEvaluation).toBe(true);
        expect(ctx.rowEvaluations.get(101)?.reusedCount).toBe(1);
        expect(spyResolve).toHaveBeenCalledTimes(1);

        // 5B. Mudança de condição relevante entre épocas com valores agregados voltando a coincidir:
        // Incorpora fronteira em R1 ([300..499)), alterando contexto para epoch=1, e reverte apenas R1 (epoch=2).
        // Os agregados em R0 (scopePos=100) voltam exatamente a: targetNeutralY=960, lastBreakPos=0, plannedDispAtScope=0!
        const r1Rec = makeBoundaryRecord(0, 350, 960, 960, 220, [[0, 350, 950]]);
        ctx.incorporateBreak({
            decision: { status: 'accepted', origin: 'automatic', pos: 350, effectiveDisplacement: 0, reasons: ['table_cell_intrapar_split', 'table_row_intrapar_split'], renderer: 'linear-widget' },
            breakNeutralY: 950,
            fingerprint: ctx.captureFingerprint(300),
            scopePos: 300,
            intrarowBoundary: { tablePos: 100, tableEnd: 500, cellCount: 2, rowPos: 300, rowEnd: 499, rowIndex: 1, record: r1Rec },
        });
        ctx.revertScope({ kind: 'row_intrarow', tablePos: 100, tableEnd: 500, rowPos: 300, rowEnd: 499, rowIndex: 1 });

        expect(ctx.contextEpoch).toBe(2);
        expect(ctx.targetNeutralY).toBe(960);
        expect(ctx.getLastBreakPos()).toBe(0);
        expect(ctx.getPlannedDisplacementBefore(100, false)).toBe(0);

        const ev3 = coordinator.evaluateOrRevertFlatMultiRow(ctx, adapter, candR0);
        expect(ev3.reusedEvaluation).toBe(false); // Sem reuso entre épocas!
        expect(spyResolve).toHaveBeenCalledTimes(2);

        // 5C. Inconclusivo nunca é reaproveitado em cache mesmo na mesma época
        const spyInconc = vi.fn(() => ({
            status: 'inconclusive' as const,
            reason: 'unavailable_cell_dom' as const,
            missingDetail: 'DOM indisponível',
        }));
        const adapterInconc = makeBaseAdapter({
            isEligibleFlatMultiRowMultiCellTable: () => true,
            resolveRowTargetFromCandidate: () => targetR1,
            resolveCoordinatedIntrarowBreak: spyInconc,
        });
        const candR1 = { ...candR0, exactPos: 320, naturalPos: 498 };
        const inc1 = coordinator.evaluateOrRevertFlatMultiRow(ctx, adapterInconc, candR1);
        const inc2 = coordinator.evaluateOrRevertFlatMultiRow(ctx, adapterInconc, candR1);
        expect(inc1.reusedEvaluation).toBe(false);
        expect(inc2.reusedEvaluation).toBe(false);
        expect(spyInconc).toHaveBeenCalledTimes(2);
    });

    it('Percurso compartilhado 1×N e preservação de fronteira prévia válida sob inconclusão', () => {
        const doc = {
            type: 'doc',
            content: [
                {
                    type: 'table',
                    content: [
                        {
                            type: 'tableRow',
                            content: [
                                {
                                    type: 'tableCell',
                                    content: [
                                        { type: 'paragraph', content: [{ type: 'text', text: '1x2 C0 P0' }] },
                                        { type: 'paragraph', content: [{ type: 'text', text: '1x2 C0 P1 restante' }] },
                                    ],
                                },
                                {
                                    type: 'tableCell',
                                    content: [
                                        { type: 'paragraph', content: [{ type: 'text', text: '1x2 C1 P0' }] },
                                    ],
                                },
                            ],
                        },
                    ],
                },
            ],
        };
        const { editor, controller } = mountTestEditor(doc);
        const tableNode = editor.state.doc.firstChild!;
        const r0 = getRowOffsets(tableNode, 0)[0];
        const coordinator = new TabularCoordinator();
        const diagnostics: LayoutDiagnostic[] = [];

        // A) Contenção direta em 1×N
        mockBox(editor.view.nodeDOM(0) as HTMLElement, { top: 96, bottom: 260 });
        mockBox(editor.view.nodeDOM(r0.rowPos) as HTMLElement, { top: 96, bottom: 260 });
        for (const c of r0.cells) {
            mockBox(editor.view.nodeDOM(c.cellPos) as HTMLElement, { top: 96, bottom: 260 });
            for (const p of c.paras) mockBox(editor.view.nodeDOM(p.paraPos) as HTMLElement, { top: 100, bottom: 160 });
        }
        const cand: BreakCandidate = {
            kind: 'table',
            exactPos: r0.cells[0].cellPos + 1,
            naturalPos: tableNode.nodeSize - 1,
            targetNeutralY: 960,
            tableNode,
            tablePos: 0,
            map: TableMap.get(tableNode),
            dom: editor.view.nodeDOM(0) as HTMLElement,
            lastBreakPos: 0,
        };
        const ctx1 = new PlanningContext({
            installedStructural: [],
            docSize: editor.state.doc.content.size,
            startY: 96,
            usableHeight: 864,
            totalGapSize: 220,
            initialTargetNeutralY: 960,
        });
        const res1 = coordinator.resolveInitialTableDecision(
            ctx1,
            makeBaseAdapter({
                doc: editor.state.doc,
                docSize: editor.state.doc.content.size,
                isEligibleFlatSingleRowMultiCellTable: () => true,
                resolveCoordinatedIntrarowBreak: (c, ex) =>
                    (controller as any).resolveCoordinatedIntrarowBreak(c, ctx1.targetNeutralY, ctx1.getLastBreakPos(), 864, 220, ex, undefined, () => 0),
            }),
            cand,
            { status: 'blocked', code: 'ROWSPAN_GROUP_EXCEEDS_PAGE', pos: cand.exactPos, effectiveDisplacement: 0, reasons: ['rowspan_group_exceeds_page'], renderer: 'table-row-spacer' },
            diagnostics,
            false,
            980,
            t => t,
            cand.exactPos
        );
        expect(res1.kind).toBe('contained_advance');
        expect(diagnostics).toHaveLength(0);

        // B) Com fronteira prévia k=0 válida em 1×N e parágrafo em C1 indisponível -> mantém k=0 e deixa suficiência em aberto
        const c0p1 = r0.cells[0].paras[1];
        const ctx2 = new PlanningContext({
            installedStructural: [],
            docSize: editor.state.doc.content.size,
            startY: 96,
            usableHeight: 864,
            totalGapSize: 220,
            initialTargetNeutralY: 960,
        });
        const k0Rec = makeBoundaryRecord(0, c0p1.paraPos, 960, 960, 220, [[0, c0p1.paraPos, 940]]);
        ctx2.incorporateBreak({
            decision: { status: 'accepted', origin: 'automatic', pos: c0p1.paraPos, effectiveDisplacement: 0, reasons: ['table_cell_intrapar_split', 'table_row_intrapar_split'], renderer: 'linear-widget' },
            breakNeutralY: 940,
            fingerprint: ctx2.captureFingerprint(0),
            scopePos: 0,
            intrarowBoundary: { tablePos: 0, tableEnd: tableNode.nodeSize, cellCount: 2, rowPos: r0.rowPos, rowEnd: r0.rowEnd, rowIndex: 0, record: k0Rec },
        });
        const origDom = editor.view.nodeDOM.bind(editor.view);
        vi.spyOn(editor.view, 'nodeDOM').mockImplementation((p: number) => {
            if (p === r0.cells[1].paras[0].paraPos) return null;
            return origDom(p);
        });
        const res2 = coordinator.resolveInitialTableDecision(
            ctx2,
            makeBaseAdapter({
                doc: editor.state.doc,
                docSize: editor.state.doc.content.size,
                isEligibleFlatSingleRowMultiCellTable: () => true,
                resolveCoordinatedIntrarowBreak: (c, ex) =>
                    (controller as any).resolveCoordinatedIntrarowBreak(c, ctx2.targetNeutralY, ctx2.getLastBreakPos(), 864, 220, ex, ctx2.intrarowTableMeta.get(0), () => 0),
            }),
            { ...cand, exactPos: c0p1.paraPos + 2, lastBreakPos: c0p1.paraPos },
            { status: 'blocked', code: 'ROWSPAN_GROUP_EXCEEDS_PAGE', pos: c0p1.paraPos + 2, effectiveDisplacement: 0, reasons: ['rowspan_group_exceeds_page'], renderer: 'table-row-spacer' },
            diagnostics,
            false,
            ctx2.targetNeutralY + 50,
            t => t,
            c0p1.paraPos + 2
        );
        expect(res2.kind).toBe('inconclusive_advance');
        expect(ctx2.breaks.map(b => b.pos)).toEqual([c0p1.paraPos]);
        expect(ctx2.refusedUnitContinuities).toHaveLength(0);
        expect(ctx2.openRowEvaluations[0].existingBoundariesCount).toBe(1);
    });
});
