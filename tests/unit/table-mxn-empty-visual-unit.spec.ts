import { afterEach, describe, expect, it, vi } from 'vitest';
import { Editor, Extension, Mark, Node } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TableMap } from '@tiptap/pm/tables';
import { PaginationExtension } from '../../src/extension';
import { PlanningContext } from '../../src/planning-context';
import { TabularCoordinator, type TabularAdapter } from '../../src/tabular-coordinator';
import type { BreakCandidate, LayoutConfig, LayoutDiagnostic } from '../../src/types';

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

const Underline = Mark.create({
    name: 'underline',
    parseHTML() { return [{ tag: 'u' }]; },
    renderHTML() { return ['u', 0]; },
});

const ADMITTED_MARKS = new Set(['underline', 'strike']);

const BASE_LAYOUT: LayoutConfig = {
    page: { width: 816, height: 1056, marginTop: 96, marginRight: 96, marginBottom: 96, marginLeft: 96, pageGap: 28 },
    policies: { keepWithNext: true, widowOrphan: true, minLinesBeforeBreak: 2, minLinesAfterBreak: 2, keepWithNextMinLines: 2 },
    runningContent: {
        header: { enabled: false, text: '', align: 'center' },
        footer: { enabled: false, text: '', align: 'center' },
        differentFirstPage: false,
    },
};

const editors: Editor[] = [];
const hosts: HTMLElement[] = [];

afterEach(() => {
    for (const ed of editors.splice(0)) ed.destroy();
    for (const h of hosts.splice(0)) h.remove();
    vi.restoreAllMocks();
});

function createHarness(content: any) {
    const host = document.createElement('div');
    document.body.appendChild(host);
    hosts.push(host);
    const editor = new Editor({
        element: host,
        extensions: [StarterKit, Underline, TableRolesExtension, Table, TableRow, TableHeader, TableCell, PaginationExtension.configure({ layout: BASE_LAYOUT })],
        content,
    });
    editors.push(editor);
    const controller = (editor.storage as any).pagination.controller;
    return { editor, controller };
}

function tableCandidate(editor: Editor, exactPos?: number): BreakCandidate {
    const ch = editor.state.doc.firstChild!;
    return {
        kind: 'table',
        exactPos: exactPos ?? 3,
        naturalPos: exactPos ?? 3,
        targetNeutralY: 960,
        tableNode: ch,
        tablePos: 0,
        map: TableMap.get(ch),
        dom: editor.view.nodeDOM(0) as HTMLElement,
        lastBreakPos: 0,
    };
}

function mockElementBox(el: HTMLElement | null, box: { top: number; bottom: number; left?: number; right?: number }) {
    if (!el) throw new Error('Expected DOM element');
    const left = box.left ?? 96;
    const right = box.right ?? 720;
    const height = Math.max(0, box.bottom - box.top);
    const width = Math.max(0, right - left);
    Object.defineProperty(el, 'offsetHeight', { configurable: true, value: height });
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
        top: box.top, bottom: box.bottom, left, right, width, height, x: left, y: box.top, toJSON: () => ({}),
    } as DOMRect);
}

function make3x2Doc(opts?: { r2Bold?: boolean; r1List?: boolean }) {
    return {
        type: 'doc',
        content: [{
            type: 'table',
            content: [
                {
                    type: 'tableRow',
                    content: [
                        { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R0C0 anterior' }] }] },
                        { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R0C1' }] }] },
                    ],
                },
                {
                    type: 'tableRow',
                    content: [
                        {
                            type: 'tableCell',
                            content: opts?.r1List
                                ? [{ type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Item' }] }] }] }]
                                : [{
                                    type: 'paragraph',
                                    content: [
                                        { type: 'text', text: 'R1 antes', marks: [{ type: 'underline' }] },
                                        { type: 'hardBreak' },
                                        { type: 'hardBreak' },
                                        { type: 'text', text: 'R1 depois' },
                                    ],
                                }],
                        },
                        { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R1C1 paralela' }] }] },
                    ],
                },
                {
                    type: 'tableRow',
                    content: [
                        { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R2C0 seguinte', ...(opts?.r2Bold ? { marks: [{ type: 'bold' }] } : {}) }] }] },
                        { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R2C1' }] }] },
                    ],
                },
            ],
        }],
    };
}

describe('ED-MXN-EMPTY-VISUAL-UNIT — Linha intermediária 3×2 com dois hardBreak consecutivos', () => {
    it('1. Preserva abrangência global da guarda M×N e escopo dos chamadores compartilhados (1×1 segue fechado)', () => {
        const { editor, controller } = createHarness(make3x2Doc());
        const candEligible = tableCandidate(editor);
        expect(controller.isEligibleFlatMultiRowMultiCellTable(candEligible, ADMITTED_MARKS)).toBe(true);

        // Condição estrutural ou mark excluída em R2 bloqueia a tabela inteira (abrangência global da guarda M×N preservada)
        editor.commands.setContent(make3x2Doc({ r2Bold: true }));
        expect(controller.isEligibleFlatMultiRowMultiCellTable(tableCandidate(editor), ADMITTED_MARKS)).toBe(false);

        editor.commands.setContent(make3x2Doc({ r1List: true }));
        expect(controller.isEligibleFlatMultiRowMultiCellTable(tableCandidate(editor), ADMITTED_MARKS)).toBe(false);

        // Chamador irmão 1×1 (resolveSingleCellIntraparBreak) continua recusando hardBreak
        editor.commands.setContent({
            type: 'doc',
            content: [{
                type: 'table',
                content: [{
                    type: 'tableRow',
                    content: [{
                        type: 'tableCell',
                        content: [{
                            type: 'paragraph',
                            content: [{ type: 'text', text: 'A' }, { type: 'hardBreak' }, { type: 'hardBreak' }, { type: 'text', text: 'B' }],
                        }],
                    }],
                }],
            }],
        });
        expect(controller.isEligibleFlatSingleCellTable(tableCandidate(editor))).toBe(false);
    });

    it('2. Reconhecimento local em R1 (isMultiRow=true) resolve a posição entre os dois <br> sem contaminar 1×1', () => {
        const { editor, controller } = createHarness(make3x2Doc());
        const tNode = editor.state.doc.firstChild!;
        const r0Node = tNode.child(0);
        const r1Node = tNode.child(1);
        const r0Pos = 1;
        const r1Pos = r0Pos + r0Node.nodeSize;
        const r1C0Pos = r1Pos + 1;
        const r1P0Pos = r1C0Pos + 1;
        const r1C1Pos = r1C0Pos + r1Node.child(0).nodeSize;
        const r1P1Pos = r1C1Pos + 1;

        const brPositions: number[] = [];
        editor.state.doc.descendants((node, pos) => {
            if (node.type.name === 'hardBreak') brPositions.push(pos);
        });
        expect(brPositions.length).toBe(2);
        const [br1Pos, br2Pos] = brPositions;
        expect(br2Pos).toBe(br1Pos + 1);

        const rowDom = editor.view.nodeDOM(r1Pos) as HTMLElement;
        const c0Dom = editor.view.nodeDOM(r1C0Pos) as HTMLElement;
        const p0Dom = editor.view.nodeDOM(r1P0Pos) as HTMLElement;
        const c1Dom = editor.view.nodeDOM(r1C1Pos) as HTMLElement;
        const p1Dom = editor.view.nodeDOM(r1P1Pos) as HTMLElement;
        mockElementBox(rowDom, { top: 410, bottom: 1360 });
        mockElementBox(c0Dom, { top: 410, bottom: 1360 });
        mockElementBox(p0Dom, { top: 410, bottom: 1360 });
        mockElementBox(c1Dom, { top: 410, bottom: 1360 });
        mockElementBox(p1Dom, { top: 410, bottom: 440 });

        const brEls = Array.from(p0Dom.querySelectorAll('br'));
        expect(brEls.length).toBeGreaterThanOrEqual(2);
        const origCreateRange = document.createRange.bind(document);
        vi.spyOn(document, 'createRange').mockImplementation(() => {
            const rng = origCreateRange();
            let targetNode: Node | null = null;
            let startText: string | null = null;
            const origSelect = rng.selectNode.bind(rng);
            const origSelectContents = rng.selectNodeContents.bind(rng);
            const origSetStart = rng.setStart.bind(rng);
            rng.selectNode = (n: Node) => { targetNode = n; origSelect(n); };
            rng.selectNodeContents = (n: Node) => { targetNode = n; origSelectContents(n); };
            rng.setStart = (n: Node, off: number) => {
                targetNode = n;
                startText = n.nodeType === Node.TEXT_NODE ? n.textContent : null;
                origSetStart(n, off);
            };
            rng.getClientRects = (() => {
                if (targetNode === brEls[0]) return [{ top: 948, bottom: 964, left: 200, right: 200, width: 0, height: 16 }] as any;
                if (targetNode === brEls[1]) return [{ top: 972, bottom: 988, left: 100, right: 100, width: 0, height: 16 }] as any;
                if (p1Dom.contains(targetNode)) return [{ top: 410, bottom: 430, left: 420, right: 500, width: 80, height: 20 }] as any;
                if (p0Dom.contains(targetNode)) {
                    const y = (startText && startText.includes('depois')) ? { top: 995, bottom: 1011 } : { top: 948, bottom: 964 };
                    return [{ top: y.top, bottom: y.bottom, left: 100, right: 260, width: 160, height: 16 }] as any;
                }
                return [] as any;
            }) as any;
            return rng;
        });

        // 1x1 sem flag mantém null; M×N (via resolveCoordinatedIntrarowBreak) resolve br2Pos
        expect(controller.findFirstPosOnVisualLine(p0Dom, { top: 972, bottom: 988 })).toBeNull();
        const cand = tableCandidate(editor, r1C0Pos + 1);
        const outcome = controller.resolveCoordinatedIntrarowBreak(
            cand, 960, 0, 864, 220, 0, undefined, () => 0,
            { rowIndex: 1, rowPos: r1Pos, rowEnd: r1Pos + r1Node.nodeSize, rowNode: r1Node }
        );
        expect(outcome.status).toBe('accepted');
        if (outcome.status === 'accepted' && outcome.kind === 'intrarow') {
            expect(outcome.decision.pos).toBe(br2Pos);
            expect(outcome.decision.reasons).toEqual(['table_cell_intrapar_split', 'table_row_intrapar_split']);
        }
    });

    it('3. Preserva fechamento assimétrico (findTableClosingOverflowOnStep), reversão localizada em R1 preservando R0, impedimento e inconclusão', () => {
        const { editor, controller } = createHarness(make3x2Doc());
        const tNode = editor.state.doc.firstChild!;
        const r0Node = tNode.child(0);
        const r1Node = tNode.child(1);
        const r0Pos = 1;
        const r0End = r0Pos + r0Node.nodeSize;
        const r1Pos = r0End;
        const r1End = r1Pos + r1Node.nodeSize;
        const r1C1Pos = r1Pos + 1 + r1Node.child(0).nodeSize;

        // 3a. Chamador findTableClosingOverflowOnStep detecta saída iminente na célula curta de R1 assimétrica
        const r1Dom = editor.view.nodeDOM(r1Pos) as HTMLElement;
        mockElementBox(r1Dom, { top: 410, bottom: 1300 });
        const ctxClose = new PlanningContext({
            installedStructural: [],
            docSize: editor.state.doc.content.size,
            startY: 96,
            usableHeight: 864,
            totalGapSize: 220,
            initialTargetNeutralY: 960,
        });
        const closingAnchor = controller.findTableClosingOverflowOnStep(ctxClose, r1C1Pos + 1, r1End + 2, Infinity, 864, () => 0);
        expect(closingAnchor).toBe(r1End - 2);

        // 3b. Reversão localizada em R1 quando R1 excede 2 fronteiras, preservando quebra prévia em R0
        const coordinator = new TabularCoordinator();
        const ctxRev = new PlanningContext({
            installedStructural: [],
            docSize: editor.state.doc.content.size,
            startY: 96,
            usableHeight: 864,
            totalGapSize: 220,
            initialTargetNeutralY: 960,
        });
        const r0BreakPos = r0Pos + 3;
        expect(ctxRev.incorporateBreak({
            decision: { status: 'accepted', pos: r0BreakPos, effectiveDisplacement: 0, reasons: ['table_cell_intrapar_split', 'table_row_intrapar_split'], renderer: 'linear-widget', origin: 'automatic' },
            breakNeutralY: 960,
            fingerprint: ctxRev.captureFingerprint(0),
            scopePos: 0,
            intrarowBoundary: {
                tablePos: 0, tableEnd: tNode.nodeSize, cellCount: 2, rowPos: r0Pos, rowEnd: r0End, rowIndex: 0,
                record: { boundaryIdx: 0, anchorPos: r0BreakPos, targetNeutralY: 960, sheetBottomScreen: 960, spaceLeft: 0, disp: 220, perCellSplits: new Map([[0, { pos: r0BreakPos, overflowTopScreen: 965, disp: 220 }]]) },
            },
        }).applied).toBe(true);

        const brPositions: number[] = [];
        editor.state.doc.descendants((node, pos) => { if (node.type.name === 'hardBreak') brPositions.push(pos); });
        const br2Pos = brPositions[1];
        expect(ctxRev.incorporateBreak({
            decision: { status: 'accepted', pos: br2Pos, effectiveDisplacement: 0, reasons: ['table_cell_intrapar_split', 'table_row_intrapar_split'], renderer: 'linear-widget', origin: 'automatic' },
            breakNeutralY: 1824,
            fingerprint: ctxRev.captureFingerprint(r1Pos),
            scopePos: r1Pos,
            intrarowBoundary: {
                tablePos: 0, tableEnd: tNode.nodeSize, cellCount: 2, rowPos: r1Pos, rowEnd: r1End, rowIndex: 1,
                record: { boundaryIdx: 0, anchorPos: br2Pos, targetNeutralY: 1824, sheetBottomScreen: 2044, spaceLeft: 0, disp: 220, perCellSplits: new Map([[0, { pos: br2Pos, overflowTopScreen: 2050, disp: 220 }]]) },
            },
        }).applied).toBe(true);

        const diagsLimit: LayoutDiagnostic[] = [];
        const adapterLimit: TabularAdapter = {
            admittedMarks: ADMITTED_MARKS,
            isEligibleFlatSingleCellTable: () => false,
            isEligibleFlatSingleRowMultiCellTable: () => false,
            isEligibleFlatMultiRowMultiCellTable: (c, m) => controller.isEligibleFlatMultiRowMultiCellTable(c, m),
            resolveRowTargetFromCandidate: () => ({ rowIndex: 1, rowPos: r1Pos, rowEnd: r1End, rowNode: r1Node }),
            resolveIntegralTableTransport: () => ({ status: 'none' }),
            resolveCoordinatedIntrarowBreak: () => ({ status: 'limit_exceeded', message: 'Linha excedeu 2 fronteiras.' }),
            resolveSingleCellIntraparBreak: () => ({ status: 'none' }),
        };
        const candR1 = tableCandidate(editor, br2Pos + 2);
        const revStep = coordinator.resolveInitialTableDecision(
            ctxRev, adapterLimit, candR1,
            { status: 'blocked', code: 'TABLE_INTRAROW_UNSUPPORTED', pos: br2Pos + 2, effectiveDisplacement: 0, reasons: ['table_intrarow_unsupported'], renderer: 'table-row-spacer' },
            diagsLimit, false, 2688, (p) => p, br2Pos + 2
        );
        expect(revStep.kind).toBe('blocked_advance');
        expect(ctxRev.breaks.map(b => b.pos)).toEqual([r0BreakPos]); // R0 preservada; R1 revertida

        // 3c. Inconclusão diante de DOM ausente em R1 sem fabricar quebra
        const ctxOpen = new PlanningContext({
            installedStructural: [],
            docSize: editor.state.doc.content.size,
            startY: 96,
            usableHeight: 864,
            totalGapSize: 220,
            initialTargetNeutralY: 960,
        });
        const diagsOpen: LayoutDiagnostic[] = [];
        const openStep = coordinator.resolveInitialTableDecision(
            ctxOpen,
            {
                ...adapterLimit,
                resolveCoordinatedIntrarowBreak: () => ({
                    status: 'inconclusive',
                    reason: 'unavailable_cell_dom',
                    missingDetail: 'DOM da célula c=1 em R1 ausente.',
                }),
            },
            candR1,
            { status: 'blocked', code: 'TABLE_INTRAROW_UNSUPPORTED', pos: br2Pos, effectiveDisplacement: 0, reasons: ['table_intrarow_unsupported'], renderer: 'table-row-spacer' },
            diagsOpen, false, 960, (p) => p, 0
        );
        expect(openStep.kind).toBe('inconclusive_advance');
        expect(diagsOpen[0]?.code).toBe('ROW_EVALUATION_INCONCLUSIVE');
        expect(ctxOpen.breaks.length).toBe(0);
        expect(ctxOpen.openRowEvaluations.length).toBe(1);
    });
});
