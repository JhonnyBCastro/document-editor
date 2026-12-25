import { afterEach, describe, expect, it, vi } from 'vitest';
import { Editor, Extension, Mark, Node } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TableMap } from '@tiptap/pm/tables';
import { PaginationExtension } from '../../src/extension';
import { evaluateTablePolicies, findFirstTableCellPos, findNextAdmissibleTableRowPos, isAdmissibleTableRowBreakPos } from '../../src/policies';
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

const Table = Node.create({ name: 'table', group: 'block', content: 'tableRow+', parseHTML: () => [{ tag: 'table' }], renderHTML: () => ['table', ['tbody', 0]] });
const TableRow = Node.create({ name: 'tableRow', content: '(tableCell | tableHeader)+', parseHTML: () => [{ tag: 'tr' }], renderHTML: () => ['tr', 0] });
const TableCell = Node.create({
    name: 'tableCell',
    content: 'block+',
    addAttributes() { return { colspan: { default: 1 }, rowspan: { default: 1 } }; },
    parseHTML: () => [{ tag: 'td' }],
    renderHTML: () => ['td', 0],
});
const TableHeader = Node.create({
    name: 'tableHeader',
    content: 'block+',
    addAttributes() { return { colspan: { default: 1 }, rowspan: { default: 1 } }; },
    parseHTML: () => [{ tag: 'th' }],
    renderHTML: () => ['th', 0],
});
const Underline = Mark.create({ name: 'underline', parseHTML: () => [{ tag: 'u' }], renderHTML: () => ['u', 0] });

const BASE_LAYOUT: LayoutConfig = {
    page: { width: 816, height: 1056, marginTop: 96, marginRight: 96, marginBottom: 96, marginLeft: 96, pageGap: 20 },
    header: { height: 96, content: '' },
    footer: { height: 96, content: '' },
};

const ADMITTED_MARKS = new Set(['underline', 'strike']);
const editors: Editor[] = [];

afterEach(() => {
    vi.restoreAllMocks();
    while (editors.length > 0) editors.pop()?.destroy();
});

function createHarness(docJson: any) {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const editor = new Editor({
        element: host,
        extensions: [
            StarterKit,
            Underline,
            TableRolesExtension,
            Table,
            TableRow,
            TableHeader,
            TableCell,
            PaginationExtension.configure({ layout: BASE_LAYOUT }),
        ],
        content: docJson,
    });
    editors.push(editor);
    return { editor, controller: editor.storage.pagination.controller };
}

function tableCandidate(editor: Editor, exactPos = 3): BreakCandidate {
    const tableNode = editor.state.doc.firstChild!;
    return {
        kind: 'table',
        exactPos,
        naturalPos: exactPos,
        targetNeutralY: 960,
        tableNode,
        tablePos: 0,
        map: TableMap.get(tableNode),
        dom: editor.view.nodeDOM(0) as HTMLElement,
        lastBreakPos: 0,
    };
}

function mockBox(el: HTMLElement | null, top: number, bottom: number) {
    if (!el) throw new Error('Expected DOM element');
    const height = Math.max(0, bottom - top);
    Object.defineProperty(el, 'offsetHeight', { configurable: true, value: height });
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
        top, bottom, left: 96, right: 720, width: 624, height, x: 96, y: top, toJSON: () => ({}),
    } as DOMRect);
}

function make3x1SimpleDoc(opts?: { withHardBreakInR1?: boolean; r2Bold?: boolean; withSpan?: boolean }) {
    const r1Content = opts?.withHardBreakInR1
        ? [{ type: 'paragraph', content: [{ type: 'text', text: 'Antes' }, { type: 'hardBreak' }, { type: 'text', text: 'Depois' }] }]
        : [
            { type: 'paragraph', content: [{ type: 'text', text: 'R1 parágrafo 1 cabe na folha' }] },
            { type: 'paragraph', content: [{ type: 'text', text: 'R1 parágrafo 2 continua na 2a folha' }] },
            { type: 'paragraph', content: [{ type: 'text', text: 'R1 parágrafo 3 excede a 3a folha' }] },
        ];
    return {
        type: 'doc',
        content: [
            {
                type: 'table',
                content: [
                    { type: 'tableRow', content: [{ type: 'tableCell', attrs: opts?.withSpan ? { colspan: 1, rowspan: 2 } : {}, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R0 parágrafo único' }] }] }] },
                    { type: 'tableRow', content: opts?.withSpan ? [] : [{ type: 'tableCell', content: r1Content }] },
                    { type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R2 continuação', ...(opts?.r2Bold ? { marks: [{ type: 'bold' }] } : {}) }] }] }] },
                ],
            },
            { type: 'paragraph', content: [{ type: 'text', text: 'Parágrafo pós-tabela' }] },
        ],
    };
}

describe('ED-MX1-MULTILINE — Cooperação M×1 com percurso multilinha existente', () => {
    it('1. Admite tabela plana M×1 de parágrafos simples inclusive com hardBreak, preserva guarda global/marks/spans/exclusão de 1×1 na rota multilinha e reconhece admissão na guarda 1×1', () => {
        const { editor, controller } = createHarness(make3x1SimpleDoc());
        expect(controller.isEligibleFlatMultiRowMultiCellTable(tableCandidate(editor), ADMITTED_MARKS)).toBe(true);

        // M×1 plano admite hardBreak na guarda multilinha coordenada
        editor.commands.setContent(make3x1SimpleDoc({ withHardBreakInR1: true }));
        expect(controller.isEligibleFlatMultiRowMultiCellTable(tableCandidate(editor), ADMITTED_MARKS)).toBe(true);

        // Abrangência global da guarda: tabela 3×1 com hardBreak em R1 continua recusada se outra linha tiver marca não admitida ou span
        editor.commands.setContent(make3x1SimpleDoc({ withHardBreakInR1: true, r2Bold: true }));
        expect(controller.isEligibleFlatMultiRowMultiCellTable(tableCandidate(editor), ADMITTED_MARKS)).toBe(false);

        editor.commands.setContent(make3x1SimpleDoc({ withHardBreakInR1: true, withSpan: true }));
        expect(controller.isEligibleFlatMultiRowMultiCellTable(tableCandidate(editor), ADMITTED_MARKS)).toBe(false);

        // 1×1 com hardBreak segue excluído da rota multilinha M×N/M×1, enquanto a guarda especializada 1×1 o admite
        editor.commands.setContent({
            type: 'doc',
            content: [{
                type: 'table',
                content: [{
                    type: 'tableRow',
                    content: [{
                        type: 'tableCell',
                        content: [{ type: 'paragraph', content: [{ type: 'text', text: '1x1 A' }, { type: 'hardBreak' }, { type: 'text', text: '1x1 B' }] }],
                    }],
                }],
            }],
        });
        expect(controller.isEligibleFlatMultiRowMultiCellTable(tableCandidate(editor), ADMITTED_MARKS)).toBe(false);
        expect(controller.isEligibleFlatSingleCellTable(tableCandidate(editor))).toBe(true);

        // M×N continua admitindo hardBreak normalmente
        editor.commands.setContent({
            type: 'doc',
            content: [{
                type: 'table',
                content: [
                    { type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'A' }, { type: 'hardBreak' }, { type: 'text', text: 'B' }] }] }, { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'C' }] }] }] },
                    { type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'D' }] }] }, { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'E' }] }] }] },
                ],
            }],
        });
        expect(controller.isEligibleFlatMultiRowMultiCellTable(tableCandidate(editor), ADMITTED_MARKS)).toBe(true);

        // Guarda global M×1 recusa bold em R2 e rowspan != 1
        editor.commands.setContent(make3x1SimpleDoc({ r2Bold: true }));
        expect(controller.isEligibleFlatMultiRowMultiCellTable(tableCandidate(editor), ADMITTED_MARKS)).toBe(false);

        editor.commands.setContent(make3x1SimpleDoc({ withSpan: true }));
        expect(controller.isEligibleFlatMultiRowMultiCellTable(tableCandidate(editor), ADMITTED_MARKS)).toBe(false);
    });

    it('2. Rota multilinha real avalia R1 M×1 (resolveInitialTableDecision -> resolveCoordinatedIntrarowBreak) e reverte apenas R1 preservando R0', () => {
        const { editor, controller } = createHarness(make3x1SimpleDoc());
        const tNode = editor.state.doc.firstChild!;
        const r0Node = tNode.child(0);
        const r1Node = tNode.child(1);
        const r0Pos = 1;
        const r0End = r0Pos + r0Node.nodeSize;
        const r1Pos = r0End;
        const r1End = r1Pos + r1Node.nodeSize;
        const r1C0Pos = r1Pos + 1;
        const r1P0Pos = r1C0Pos + 1;
        const r1P1Pos = r1P0Pos + r1Node.firstChild!.child(0).nodeSize;
        const r1P2Pos = r1P1Pos + r1Node.firstChild!.child(1).nodeSize;

        const r1Dom = editor.view.nodeDOM(r1Pos) as HTMLElement;
        const c0Dom = editor.view.nodeDOM(r1C0Pos) as HTMLElement;
        const p0Dom = editor.view.nodeDOM(r1P0Pos) as HTMLElement;
        const p1Dom = editor.view.nodeDOM(r1P1Pos) as HTMLElement;
        const p2Dom = editor.view.nodeDOM(r1P2Pos) as HTMLElement;
        mockBox(r1Dom, 1400, 4200);
        mockBox(c0Dom, 1400, 4200);
        mockBox(p0Dom, 1400, 2040);
        mockBox(p1Dom, 2060, 2940);
        mockBox(p2Dom, 2960, 4200);
        vi.spyOn(editor.view, 'coordsAtPos').mockImplementation((p: number) => {
            if (p >= r1End - 2) return { top: 4180, bottom: 4200, left: 96, right: 720 } as any;
            return { top: 1400, bottom: 1420, left: 96, right: 720 } as any;
        });

        const ctx = new PlanningContext({
            installedStructural: [],
            docSize: editor.state.doc.content.size,
            startY: 96,
            usableHeight: 864,
            totalGapSize: 220,
            initialTargetNeutralY: 960,
        });
        const r0BreakPos = r0Pos + 3;
        expect(ctx.incorporateBreak({
            decision: { status: 'accepted', pos: r0BreakPos, effectiveDisplacement: 0, reasons: ['table_cell_intrapar_split', 'table_row_intrapar_split'], renderer: 'linear-widget', origin: 'automatic' },
            breakNeutralY: 960,
            fingerprint: ctx.captureFingerprint(0),
            scopePos: 0,
            intrarowBoundary: {
                tablePos: 0, tableEnd: tNode.nodeSize, cellCount: 1, rowPos: r0Pos, rowEnd: r0End, rowIndex: 0,
                record: { boundaryIdx: 0, anchorPos: r0BreakPos, targetNeutralY: 960, sheetBottomScreen: 960, spaceLeft: 0, disp: 220, perCellSplits: new Map([[0, { pos: r0BreakPos, overflowTopScreen: 965, disp: 220 }]]) },
            },
        }).applied).toBe(true);

        const realAdapter: TabularAdapter = {
            doc: editor.state.doc,
            docSize: editor.state.doc.content.size,
            admittedMarks: ADMITTED_MARKS,
            isEligibleFlatSingleCellTable: (c) => controller.isEligibleFlatSingleCellTable(c),
            isEligibleFlatSingleRowMultiCellTable: (c, marks) => controller.isEligibleFlatSingleRowMultiCellTable(c, marks),
            isEligibleFlatMultiRowMultiCellTable: (c, marks) => controller.isEligibleFlatMultiRowMultiCellTable(c, marks),
            resolveRowTargetFromCandidate: (c) => controller.resolveRowTargetFromCandidate(c),
            resolveIntegralTableTransport: () => ({ status: 'none' }),
            resolveCoordinatedIntrarowBreak: (c, existingRowIntrapars, targetRow) =>
                controller.resolveCoordinatedIntrarowBreak(
                    c, ctx.targetNeutralY, ctx.getLastBreakPos(), 864, 220, existingRowIntrapars,
                    targetRow ? ctx.intrarowTableMeta.get(0)?.rows?.get(targetRow.rowPos) : undefined,
                    () => 220, targetRow
                ),
            resolveSingleCellIntraparBreak: () => ({ status: 'none' }),
            findNextAdmissibleTableRowPos: (tp, tn, mp) => findNextAdmissibleTableRowPos(editor.state.doc, tp, tn, mp),
            findFirstTableCellPos: (rp, rn) => findFirstTableCellPos(editor.state.doc, rp, rn),
            isAdmissibleTableRowBreakPos: (p) => isAdmissibleTableRowBreakPos(editor.state.doc, p),
            evaluateBaseTablePolicy: (c) => evaluateTablePolicies(c, editor.view, controller.layout),
            validatePolicyDecision: () => {},
        };

        const coordinator = new TabularCoordinator();
        // 2a. Recuperação de candidato obsoleto em R0 entra em R1 M×1 via resolveStaleTableRecovery
        const recStep = coordinator.resolveStaleTableRecovery(
            ctx,
            realAdapter,
            tableCandidate(editor, r0BreakPos),
            { status: 'accepted', pos: r0BreakPos, effectiveDisplacement: 0, reasons: ['table_cell_intrapar_split'], renderer: 'linear-widget', origin: 'automatic' },
            r0BreakPos,
            Infinity,
            false,
            ctx.targetNeutralY,
            [],
            (p) => p,
            r0BreakPos
        );
        expect(recStep.kind).toBe('proceed_with_plan');
        if (recStep.kind === 'proceed_with_plan') {
            expect(recStep.plan.decision.pos).toBe(r1P1Pos);
            expect(recStep.plan.decision.reasons).toEqual(['table_cell_intrapar_split', 'table_row_intrapar_split']);
            expect(ctx.incorporateBreak({
                decision: recStep.plan.decision,
                breakNeutralY: ctx.targetNeutralY,
                fingerprint: recStep.plan.fingerprint,
                scopePos: recStep.plan.scopePos,
                intrarowBoundary: recStep.plan.intrarowBoundary,
            }).applied).toBe(true);
        }
        expect(ctx.breaks.map(b => b.pos)).toEqual([r0BreakPos, r1P1Pos]);

        // 2b. Insuficiência localizada em R1 (teto de 2 fronteiras) reverte somente R1 mantendo R0
        expect(ctx.incorporateBreak({
            decision: { status: 'accepted', pos: r1P2Pos, effectiveDisplacement: 0, reasons: ['table_cell_intrapar_split', 'table_row_intrapar_split'], renderer: 'linear-widget', origin: 'automatic' },
            breakNeutralY: ctx.targetNeutralY,
            fingerprint: ctx.captureFingerprint(r1Pos),
            scopePos: r1Pos,
            intrarowBoundary: {
                tablePos: 0, tableEnd: tNode.nodeSize, cellCount: 1, rowPos: r1Pos, rowEnd: r1End, rowIndex: 1,
                record: { boundaryIdx: 1, anchorPos: r1P2Pos, targetNeutralY: ctx.targetNeutralY, sheetBottomScreen: 2924, spaceLeft: 0, disp: 220, perCellSplits: new Map([[0, { pos: r1P2Pos, overflowTopScreen: 2960, disp: 220 }]]) },
            },
        }).applied).toBe(true);

        const diags: LayoutDiagnostic[] = [];
        const limitStep = coordinator.resolveInitialTableDecision(
            ctx,
            realAdapter,
            tableCandidate(editor, r1P2Pos + 2),
            { status: 'blocked', code: 'TABLE_INTRAROW_UNSUPPORTED', pos: r1P2Pos + 2, effectiveDisplacement: 0, reasons: ['row_exceeds_page_height'], renderer: 'table-row-spacer' },
            diags,
            false,
            ctx.targetNeutralY,
            (p) => p,
            r1P2Pos + 2
        );
        expect(limitStep.kind).toBe('blocked_advance');
        expect(diags[0]?.code).toBe('TABLE_INTRAROW_UNSUPPORTED');
        expect(ctx.breaks.map(b => b.pos)).toEqual([r0BreakPos]); // Somente R0 preservada; as 2 fronteiras de R1 foram revertidas
        expect(ctx.refusedUnitContinuities.some(r => r.unitPos === r1Pos && r.revertedInternalSplits === 2)).toBe(true);
    });

    it('3. Mensagem de limit_exceeded em resolveCoordinatedIntrarowBreak preserva contrato sem referência a 1xN', () => {
        const baseDoc = make3x1SimpleDoc();
        baseDoc.content[0].content[1].content[0].content.push({
            type: 'paragraph',
            content: [{ type: 'text', text: 'R1 quarto parágrafo' }],
        });
        const { editor, controller } = createHarness(baseDoc);
        const tNode = editor.state.doc.firstChild!;
        const r0Node = tNode.child(0);
        const r1Node = tNode.child(1);
        const r1Pos = 1 + r0Node.nodeSize;
        const r1End = r1Pos + r1Node.nodeSize;
        const r1C0Pos = r1Pos + 1;
        const r1P0Pos = r1C0Pos + 1;
        const r1P1Pos = r1P0Pos + r1Node.firstChild!.child(0).nodeSize;
        const r1P2Pos = r1P1Pos + r1Node.firstChild!.child(1).nodeSize;
        const r1P3Pos = r1P2Pos + r1Node.firstChild!.child(2).nodeSize;

        mockBox(editor.view.nodeDOM(r1Pos) as HTMLElement, 1400, 4200);
        mockBox(editor.view.nodeDOM(r1C0Pos) as HTMLElement, 1400, 4200);
        mockBox(editor.view.nodeDOM(r1P0Pos) as HTMLElement, 1400, 2040);
        mockBox(editor.view.nodeDOM(r1P1Pos) as HTMLElement, 2060, 2940);
        mockBox(editor.view.nodeDOM(r1P2Pos) as HTMLElement, 2960, 3480);
        mockBox(editor.view.nodeDOM(r1P3Pos) as HTMLElement, 3500, 4200);
        vi.spyOn(editor.view, 'coordsAtPos').mockImplementation((p: number) => {
            if (p >= r1End - 2) return { top: 4180, bottom: 4200, left: 96, right: 720 } as any;
            return { top: 1400, bottom: 1420, left: 96, right: 720 } as any;
        });

        const targetRow = {
            rowPos: r1Pos,
            rowEnd: r1End,
            rowIndex: 1,
            rowNode: r1Node,
            cellCount: 1,
            isFlatMultiRow: true,
        };
        const rowMeta = {
            rowPos: r1Pos,
            rowEnd: r1End,
            boundaries: [
                {
                    boundaryIdx: 0,
                    anchorPos: r1P1Pos,
                    targetNeutralY: 2050,
                    sheetBottomScreen: 2050,
                    spaceLeft: 0,
                    disp: 220,
                    perCellSplits: new Map([[0, { pos: r1P1Pos, overflowTopScreen: 2060, disp: 220 }]]),
                },
                {
                    boundaryIdx: 1,
                    anchorPos: r1P2Pos,
                    targetNeutralY: 2950,
                    sheetBottomScreen: 2950,
                    spaceLeft: 0,
                    disp: 220,
                    perCellSplits: new Map([[0, { pos: r1P2Pos, overflowTopScreen: 2960, disp: 220 }]]),
                },
            ],
        };

        const outcome = controller.resolveCoordinatedIntrarowBreak(
            tableCandidate(editor, r1P3Pos + 2),
            2688,
            r1P2Pos,
            864,
            220,
            2,
            rowMeta,
            () => 0,
            targetRow
        );
        expect(outcome.status).toBe('limit_exceeded');
        if (outcome.status === 'limit_exceeded') {
            expect(outcome.message).toBe('Linha excedeu o limite de 2 fronteiras internas (até 3 áreas úteis).');
            expect(outcome.message).not.toContain('1xN');
        }
    });
});

