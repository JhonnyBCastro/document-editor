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

function tableCandidate(editor: Editor, tableIdx = 0): BreakCandidate {
    let pos = 0;
    let found = 0;
    for (let i = 0; i < editor.state.doc.childCount; i++) {
        const ch = editor.state.doc.child(i);
        if (ch.type.name === 'table') {
            if (found === tableIdx) {
                return {
                    kind: 'table',
                    exactPos: pos + 3,
                    naturalPos: pos + 3,
                    targetNeutralY: 960,
                    tableNode: ch,
                    tablePos: pos,
                    map: TableMap.get(ch),
                    dom: editor.view.nodeDOM(pos) as HTMLElement,
                    lastBreakPos: 0,
                };
            }
            found++;
        }
        pos += ch.nodeSize;
    }
    throw new Error(`Table ${tableIdx} not found`);
}

function mockElementBox(el: HTMLElement | null, box: { top: number; bottom: number; left?: number; right?: number }) {
    if (!el) throw new Error('Expected DOM element for mockElementBox');
    const left = box.left ?? 96;
    const right = box.right ?? 720;
    const height = Math.max(0, box.bottom - box.top);
    const width = Math.max(0, right - left);
    Object.defineProperty(el, 'offsetHeight', { configurable: true, value: height });
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
        top: box.top, bottom: box.bottom, left, right, width, height, x: left, y: box.top, toJSON: () => ({}),
    } as DOMRect);
}

describe('ED-1XN-EMPTY-VISUAL-UNIT — Tabela 1×N com dois nós hardBreak consecutivos', () => {
    it('1. Preserva chamadores compartilhados de elegibilidade: admite hardBreak em 1×N (integral e coordenado), 1×1 (guarda especializada) e M×N', () => {
        const doc1x2DoubleHb = {
            type: 'doc',
            content: [{
                type: 'table',
                content: [{
                    type: 'tableRow',
                    content: [
                        {
                            type: 'tableCell',
                            content: [{
                                type: 'paragraph',
                                content: [
                                    { type: 'text', text: 'Linha A', marks: [{ type: 'underline' }] },
                                    { type: 'hardBreak' },
                                    { type: 'hardBreak' },
                                    { type: 'text', text: 'Linha B' },
                                ],
                            }],
                        },
                        { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Paralela' }] }] },
                    ],
                }],
            }],
        };

        const { editor, controller } = createHarness(doc1x2DoubleHb);
        const cand1x2 = tableCandidate(editor, 0);
        // Chamador 1 (coordenado com marks) e Chamador 2 (transporte integral sem marks) em 1xN
        expect(controller.isEligibleFlatSingleRowMultiCellTable(cand1x2, ADMITTED_MARKS)).toBe(true);
        expect(controller.isEligibleFlatSingleRowMultiCellTable(cand1x2, undefined)).toBe(true);

        // Transporte integral 1xN efetivamente aceita R < H <= U com hardBreak duplo
        editor.commands.setContent({
            type: 'doc',
            content: [
                { type: 'paragraph', content: [{ type: 'text', text: 'Pre' }] },
                doc1x2DoubleHb.content[0],
            ],
        });
        const candTr = tableCandidate(editor, 0);
        const tblDom = editor.view.nodeDOM(candTr.tablePos!) as HTMLElement;
        mockElementBox(tblDom, { top: 880, bottom: 1320 }); // H = 440 <= U = 864, R = 960 - 880 = 80 < 440
        const trRes = controller.resolveIntegralTableTransport(candTr, 960, 0, 864, () => 0);
        expect(trRes.status).toBe('accepted');
        if (trRes.status === 'accepted') {
            expect(trRes.decision.reasons).toEqual(['table_integral_transport']);
        }

        // Recusa mark não admitida em 1xN coordenado (mesmo com hardBreak), preservando integral sem marks
        editor.commands.setContent({
            type: 'doc',
            content: [{
                type: 'table',
                content: [{
                    type: 'tableRow',
                    content: [
                        {
                            type: 'tableCell',
                            content: [{
                                type: 'paragraph',
                                content: [
                                    { type: 'text', text: 'Bold', marks: [{ type: 'bold' }] },
                                    { type: 'hardBreak' },
                                    { type: 'hardBreak' },
                                    { type: 'text', text: 'Depois' },
                                ],
                            }],
                        },
                        { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Curta' }] }] },
                    ],
                }],
            }],
        });
        const candBold = tableCandidate(editor, 0);
        expect(controller.isEligibleFlatSingleRowMultiCellTable(candBold, ADMITTED_MARKS)).toBe(false);
        expect(controller.isEligibleFlatSingleRowMultiCellTable(candBold, undefined)).toBe(true);

        // Chamador 3 (1x1): guarda especializada admite hardBreak preservando verificação posterior de M×N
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
        expect(controller.isEligibleFlatSingleCellTable(tableCandidate(editor, 0))).toBe(true);

        // Chamador 4 (M×N) agora admite hardBreak preservando a abrangência global da guarda
        editor.commands.setContent({
            type: 'doc',
            content: [{
                type: 'table',
                content: [
                    {
                        type: 'tableRow',
                        content: [
                            { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R0' }, { type: 'hardBreak' }, { type: 'hardBreak' }] }] },
                            { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R0C1' }] }] },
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
            }],
        });
        expect(controller.isEligibleFlatMultiRowMultiCellTable(tableCandidate(editor, 0), ADMITTED_MARKS)).toBe(true);
    });

    it('2. Reconhecimento local: findFirstPosOnVisualLine localiza a posição entre os dois <br> somente com includeHardBreak=true e ignora ProseMirror-trailingBreak', () => {
        const doc = {
            type: 'doc',
            content: [{
                type: 'table',
                content: [{
                    type: 'tableRow',
                    content: [
                        {
                            type: 'tableCell',
                            content: [{
                                type: 'paragraph',
                                content: [
                                    { type: 'text', text: 'Antes' },
                                    { type: 'hardBreak' },
                                    { type: 'hardBreak' },
                                    { type: 'text', text: 'Depois' },
                                ],
                            }],
                        },
                        { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Par' }] }] },
                    ],
                }],
            }],
        };

        const { editor, controller } = createHarness(doc);
        const brPositions: number[] = [];
        editor.state.doc.descendants((node, pos) => {
            if (node.type.name === 'hardBreak') brPositions.push(pos);
        });
        expect(brPositions.length).toBe(2);
        const [br1Pos, br2Pos] = brPositions;
        expect(br2Pos).toBe(br1Pos + 1);

        const paraDom = editor.view.nodeDOM(3) as HTMLElement;
        const brEls = Array.from(paraDom.querySelectorAll('br'));
        expect(brEls.length).toBeGreaterThanOrEqual(2);
        const br1El = brEls[0];
        const br2El = brEls[1];

        // Simula geometria de linha em jsdom: texto + br1 na linha 936..952, br2 (linha vazia) em 959..975, texto seguinte em 982..998
        const origCreateRange = document.createRange.bind(document);
        vi.spyOn(document, 'createRange').mockImplementation(() => {
            const rng = origCreateRange();
            let selectedNode: Node | null = null;
            let startText: string | null = null;
            const origSelect = rng.selectNode.bind(rng);
            const origSetStart = rng.setStart.bind(rng);
            rng.selectNode = (n: Node) => { selectedNode = n; origSelect(n); };
            rng.setStart = (n: Node, off: number) => {
                selectedNode = n;
                startText = n.nodeType === Node.TEXT_NODE ? n.textContent : null;
                origSetStart(n, off);
            };
            rng.getClientRects = (() => {
                if (selectedNode === br1El) {
                    return [{ top: 936, bottom: 952, left: 200, right: 200, width: 0, height: 16 }] as any;
                }
                if (selectedNode === br2El) {
                    return [{ top: 959, bottom: 975, left: 100, right: 100, width: 0, height: 16 }] as any;
                }
                if (selectedNode?.nodeType === Node.TEXT_NODE) {
                    const y = startText === 'Antes' ? { top: 936, bottom: 952 } : { top: 982, bottom: 998 };
                    return [{ top: y.top, bottom: y.bottom, left: 100, right: 160, width: 60, height: 16 }] as any;
                }
                return [] as any;
            }) as any;
            return rng;
        });

        // Sem includeHardBreak (comportamento preservado de 1x1 / M×N): linha vazia sem texto retorna null
        expect(controller.findFirstPosOnVisualLine(paraDom, { top: 959, bottom: 975 })).toBeNull();
        // Com includeHardBreak=true (1×N): retorna exatamente a posição entre br1 e br2 (br2Pos)
        expect(controller.findFirstPosOnVisualLine(paraDom, { top: 959, bottom: 975 }, { includeHardBreak: true })).toBe(br2Pos);

        // TrailingBreak sintético do ProseMirror nunca é escolhido
        const fakeTrailing = document.createElement('br');
        fakeTrailing.className = 'ProseMirror-trailingBreak';
        paraDom.appendChild(fakeTrailing);
        expect(controller.findFirstPosOnVisualLine(paraDom, { top: 959, bottom: 975 }, { includeHardBreak: true })).toBe(br2Pos);
    });

    it('3. Preserva conclusões consolidadas (contenção, impedimento conclusivo e inconclusão) em tabela 1×N com dois hardBreaks', () => {
        const doc = {
            type: 'doc',
            content: [{
                type: 'table',
                content: [{
                    type: 'tableRow',
                    content: [
                        {
                            type: 'tableCell',
                            content: [{
                                type: 'paragraph',
                                content: [
                                    { type: 'text', text: 'Antes' },
                                    { type: 'hardBreak' },
                                    { type: 'hardBreak' },
                                    { type: 'text', text: 'Depois' },
                                ],
                            }],
                        },
                        { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Paralela' }] }] },
                    ],
                }],
            }],
        };

        const { editor, controller } = createHarness(doc);
        const cand = tableCandidate(editor, 0);
        const tblNode = cand.tableNode!;
        const rowNode = tblNode.firstChild!;
        const c0Pos = 2;
        const p0Pos = 3;
        const c1Pos = c0Pos + rowNode.child(0).nodeSize;
        const p1Pos = c1Pos + 1;

        const rowDom = editor.view.nodeDOM(1) as HTMLElement;
        const c0Dom = editor.view.nodeDOM(c0Pos) as HTMLElement;
        const p0Dom = editor.view.nodeDOM(p0Pos) as HTMLElement;
        const c1Dom = editor.view.nodeDOM(c1Pos) as HTMLElement;
        const p1Dom = editor.view.nodeDOM(p1Pos) as HTMLElement;

        // 3a. Contenção sem overflow
        mockElementBox(rowDom, { top: 120, bottom: 220 });
        mockElementBox(c0Dom, { top: 120, bottom: 220 });
        mockElementBox(p0Dom, { top: 120, bottom: 200 });
        mockElementBox(c1Dom, { top: 120, bottom: 220 });
        mockElementBox(p1Dom, { top: 120, bottom: 150 });
        const origCreateRange = document.createRange.bind(document);
        const brEls = Array.from(p0Dom.querySelectorAll('br'));
        let mode: 'contained' | 'indivisible' = 'contained';
        vi.spyOn(document, 'createRange').mockImplementation(() => {
            const rng = origCreateRange();
            let targetNode: Node | null = null;
            const origSelect = rng.selectNode.bind(rng);
            const origSelectContents = rng.selectNodeContents.bind(rng);
            rng.selectNode = (n: Node) => { targetNode = n; origSelect(n); };
            rng.selectNodeContents = (n: Node) => { targetNode = n; origSelectContents(n); };
            rng.getClientRects = (() => {
                if (mode === 'indivisible' && targetNode && p0Dom.contains(targetNode)) {
                    return [{ top: 120, bottom: 1080, left: 100, right: 300, width: 200, height: 960 }] as any;
                }
                if (targetNode === brEls[1]) {
                    return [{ top: 145, bottom: 161, left: 100, right: 100, width: 0, height: 16 }] as any;
                }
                if (p1Dom.contains(targetNode)) {
                    return [{ top: 120, bottom: 140, left: 420, right: 500, width: 80, height: 20 }] as any;
                }
                if (p0Dom.contains(targetNode)) {
                    return [{ top: 120, bottom: 140, left: 100, right: 200, width: 100, height: 20 }] as any;
                }
                return [] as any;
            }) as any;
            return rng;
        });

        const containedOutcome = controller.resolveCoordinatedIntrarowBreak(
            cand, 960, 0, 864, 220, 0, undefined, () => 0
        );
        expect(containedOutcome).toMatchObject({ status: 'contained', reason: 'no_overflow' });

        // 3b. Impedimento conclusivo (unidade inicial indivisível > usableHeight)
        mode = 'indivisible';
        const impOutcome = controller.resolveCoordinatedIntrarowBreak(
            cand, 960, 0, 864, 220, 0, undefined, () => 0
        );
        expect(impOutcome).toMatchObject({
            status: 'conclusive_impediment',
            reason: 'indivisible_unit_exceeds_usable_height',
            failingCellIndex: 0,
        });

        // 3c. Inconclusão diante de DOM ausente da célula paralela no TabularCoordinator
        mode = 'contained';
        const coordinator = new TabularCoordinator();
        const ctx = new PlanningContext({
            installedStructural: [],
            docSize: editor.state.doc.content.size,
            startY: 96,
            usableHeight: 864,
            totalGapSize: 220,
            initialTargetNeutralY: 960,
        });
        const diags: LayoutDiagnostic[] = [];
        const adapter: TabularAdapter = {
            admittedMarks: ADMITTED_MARKS,
            isEligibleFlatSingleCellTable: () => false,
            isEligibleFlatSingleRowMultiCellTable: (c, m) => controller.isEligibleFlatSingleRowMultiCellTable(c, m),
            resolveIntegralTableTransport: () => ({ status: 'none' }),
            resolveCoordinatedIntrarowBreak: () => ({
                status: 'inconclusive',
                reason: 'unavailable_cell_dom',
                missingDetail: 'DOM da célula c=1 ausente.',
            }),
            resolveSingleCellIntraparBreak: () => ({ status: 'none' }),
        };
        const step = coordinator.resolveInitialTableDecision(
            ctx, adapter, cand,
            { status: 'blocked', code: 'ROWSPAN_GROUP_EXCEEDS_PAGE', pos: 3, effectiveDisplacement: 0, reasons: ['rowspan_group_exceeds_page'], renderer: 'table-row-spacer' },
            diags, false, 960, (p) => p, 0
        );
        expect(step.kind).toBe('inconclusive_advance');
        expect(diags[0]?.code).toBe('ROW_EVALUATION_INCONCLUSIVE');
        expect(ctx.breaks.length).toBe(0);
        expect(ctx.openRowEvaluations.length).toBe(1);

        // 3d. Contenção após fronteira prévia e recusa por exceder 2 fronteiras com reversão em 1×N
        const rowNodeTarget = cand.tableNode!.firstChild!;
        const brPositions: number[] = [];
        editor.state.doc.descendants((node, pos) => {
            if (node.type.name === 'hardBreak') brPositions.push(pos);
        });
        const br2Pos = brPositions[1];
        const ctxPost = new PlanningContext({
            installedStructural: [],
            docSize: editor.state.doc.content.size,
            startY: 96,
            usableHeight: 864,
            totalGapSize: 220,
            initialTargetNeutralY: 960,
        });
        ctxPost.incorporateBreak({
            decision: {
                status: 'accepted',
                pos: br2Pos,
                effectiveDisplacement: 0,
                reasons: ['table_cell_intrapar_split', 'table_row_intrapar_split'],
                renderer: 'linear-widget',
                origin: 'automatic',
            },
            breakNeutralY: 960,
            fingerprint: ctxPost.captureFingerprint(0),
            scopePos: 0,
            intrarowBoundary: {
                tablePos: 0,
                tableEnd: cand.tableNode!.nodeSize,
                cellCount: rowNodeTarget.childCount,
                record: {
                    boundaryIdx: 0,
                    anchorPos: br2Pos,
                    targetNeutralY: 960,
                    sheetBottomScreen: 960,
                    spaceLeft: 0,
                    disp: 220,
                    perCellSplits: new Map([[0, { pos: br2Pos, overflowTopScreen: 965, disp: 220 }]]),
                },
            },
        });
        const containedAfter = controller.resolveCoordinatedIntrarowBreak(
            cand, 1824, br2Pos, 864, 220, 1,
            ctxPost.intrarowTableMeta.get(0),
            (p: number) => (p >= br2Pos ? 220 : 0)
        );
        expect(containedAfter).toMatchObject({
            status: 'contained',
            reason: 'remaining_parcels_contained',
            existingBoundariesCount: 1,
        });

        // Exceder limite de 2 fronteiras na mesma tabela 1×N com hardBreak dispara limit_exceeded e reversão no coordenador
        const diagsLimit: LayoutDiagnostic[] = [];
        const tableEnd = cand.tableNode!.nodeSize;
        ctxPost.incorporateBreak({
            decision: {
                status: 'accepted',
                pos: br2Pos + 3,
                effectiveDisplacement: 0,
                reasons: ['table_cell_intrapar_split', 'table_row_intrapar_split'],
                renderer: 'linear-widget',
                origin: 'automatic',
            },
            breakNeutralY: 1824,
            fingerprint: ctxPost.captureFingerprint(0),
            scopePos: 0,
            intrarowBoundary: {
                tablePos: 0,
                tableEnd,
                cellCount: rowNodeTarget.childCount,
                record: {
                    boundaryIdx: 1,
                    anchorPos: br2Pos + 3,
                    targetNeutralY: 1824,
                    sheetBottomScreen: 2044,
                    spaceLeft: 0,
                    disp: 220,
                    perCellSplits: new Map([[0, { pos: br2Pos + 3, overflowTopScreen: 2050, disp: 220 }]]),
                },
            },
        });
        expect(ctxPost.breaks.length).toBe(2);
        const adapterLimit: TabularAdapter = {
            ...adapter,
            resolveCoordinatedIntrarowBreak: () => ({
                status: 'limit_exceeded',
                message: 'Linha 1xN excedeu o limite de 2 fronteiras internas (até 3 áreas úteis).',
            }),
        };
        const limitStep = coordinator.resolveInitialTableDecision(
            ctxPost, adapterLimit, cand,
            { status: 'blocked', code: 'ROWSPAN_GROUP_EXCEEDS_PAGE', pos: br2Pos + 5, effectiveDisplacement: 0, reasons: ['rowspan_group_exceeds_page'], renderer: 'table-row-spacer' },
            diagsLimit, false, 2688, (p) => p, br2Pos + 4
        );
        expect(limitStep.kind).toBe('blocked_advance');
        expect(ctxPost.breaks.length).toBe(0);
        expect(diagsLimit.some(d => d.code === 'ROWSPAN_GROUP_EXCEEDS_PAGE' && d.message.includes('2 fronteiras internas'))).toBe(true);
    });
});

