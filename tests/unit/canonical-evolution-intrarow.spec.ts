import { describe, expect, it, vi, afterEach } from 'vitest';
import { Editor, Extension, Node } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TableMap } from '@tiptap/pm/tables';
import { PaginationExtension, PaginationPluginKey } from '../../src/index';
import { PlanningContext, type CoordinatedRowBoundaryRecord } from '../../src/planning-context';
import { TabularCoordinator, type TabularAdapter } from '../../src/tabular-coordinator';
import type { BreakCandidate, BreakDecision, LayoutConfig, LayoutDiagnostic } from '../../src/types';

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

function makeBoundaryRecord(boundaryIdx: number, anchorPos: number, targetNeutralY: number, disp: number, splitPos: number): CoordinatedRowBoundaryRecord {
    return {
        boundaryIdx,
        anchorPos,
        targetNeutralY,
        sheetBottomScreen: targetNeutralY,
        spaceLeft: Math.max(0, disp - 220),
        disp,
        perCellSplits: new Map([[0, { pos: splitPos, overflowTopScreen: targetNeutralY - 10, disp }]]),
    };
}

describe('Evolução Canônica — Maturidade Arquitetural & Coordenação Intralinha (CE-B-06 a CE-B-08)', () => {
    it('CE-B-08: PlanningContext distingue instalado vs planejado, invalida contexto obsoleto no mesmo passe e reverte escopo preservando transporte de entrada', () => {
        const ctx = new PlanningContext({
            installedStructural: [{ from: 10, spec: { effectiveDisplacement: 260, structural: true } }],
            docSize: 500,
            startY: 96,
            usableHeight: 864,
            totalGapSize: 220,
            initialTargetNeutralY: 960,
        });

        // Separação instalado vs planejado em tela
        expect(ctx.getInstalledDisplacementBefore(200)).toBe(260);
        expect(ctx.getPlannedDisplacementBefore(200)).toBe(0);
        expect(ctx.domYToPlannedScreenY(600, 200)).toBe(340);

        const fpTable = ctx.captureFingerprint(100);
        // Outra decisão no mesmo passe (sem mudança de DOM) avança época e invalida fingerprint anterior
        ctx.incorporateManualBreak({
            status: 'accepted',
            origin: 'manual',
            pos: 50,
            effectiveDisplacement: 220,
            reasons: ['manual_page_break'],
            renderer: 'manual-spacer',
        }, 1824);

        const staleAttempt = ctx.incorporateBreak({
            decision: {
                status: 'accepted',
                origin: 'automatic',
                pos: 100,
                effectiveDisplacement: 0,
                reasons: ['table_cell_start_transport'],
                renderer: 'linear-widget',
            },
            breakNeutralY: 920,
            fingerprint: fpTable,
            scopePos: 100,
        });
        expect(staleAttempt).toEqual({ applied: false, reason: 'stale_context' });

        // Novo contexto válido incorpora transporte inicial + 2 fronteiras intralinha
        const fpEntry = ctx.captureFingerprint(100);
        const entryInc = ctx.incorporateBreak({
            decision: {
                status: 'accepted',
                origin: 'automatic',
                pos: 100,
                effectiveDisplacement: 0,
                reasons: ['table_cell_start_transport'],
                renderer: 'linear-widget',
            },
            breakNeutralY: 1700,
            fingerprint: fpEntry,
            scopePos: 100,
            tableEntry: { tablePos: 100, kind: 'table_cell_start_transport' },
        });
        expect(entryInc.applied).toBe(true);
        const targetAfterValidEntry = ctx.targetNeutralY;

        const fpB0 = ctx.captureFingerprint(100);
        const b0 = makeBoundaryRecord(0, 140, targetAfterValidEntry, 240, 140);
        expect(ctx.incorporateBreak({
            decision: {
                status: 'accepted',
                origin: 'automatic',
                pos: 140,
                effectiveDisplacement: 0,
                reasons: ['table_cell_intrapar_split', 'table_row_intrapar_split'],
                renderer: 'linear-widget',
            },
            breakNeutralY: targetAfterValidEntry,
            fingerprint: fpB0,
            scopePos: 100,
            intrarowBoundary: { tablePos: 100, tableEnd: 300, cellCount: 2, record: b0 },
        }).applied).toBe(true);

        const fpB1 = ctx.captureFingerprint(100);
        const b1 = makeBoundaryRecord(1, 210, ctx.targetNeutralY, 235, 210);
        expect(ctx.incorporateBreak({
            decision: {
                status: 'accepted',
                origin: 'automatic',
                pos: 210,
                effectiveDisplacement: 0,
                reasons: ['table_cell_intrapar_split', 'table_row_intrapar_split'],
                renderer: 'linear-widget',
            },
            breakNeutralY: ctx.targetNeutralY,
            fingerprint: fpB1,
            scopePos: 100,
            intrarowBoundary: { tablePos: 100, tableEnd: 300, cellCount: 2, record: b1 },
        }).applied).toBe(true);

        expect(ctx.breaks.map(b => b.pos)).toEqual([50, 100, 140, 210]);
        ctx.assertMetadataCoherence();

        // Reversão do escopo 1×N remove apenas os 2 splits internos e preserva manual + transporte de entrada
        const rev = ctx.revertScope({ kind: 'row_intrarow', tablePos: 100, tableEnd: 300 });
        expect(rev.revertedBreaksCount).toBe(2);
        expect(rev.preservedEntryTransport).toBe(true);
        expect(rev.restoredTarget).toBe(targetAfterValidEntry);
        expect(ctx.breaks.map(b => b.pos)).toEqual([50, 100]);
        expect(ctx.intrarowTableMeta.size).toBe(0);
        ctx.assertMetadataCoherence();
    });

    it('CE-B-08: TabularCoordinator preserva transporte integral com bold antes da fragmentação e executa rollback ao exceder 2 fronteiras', () => {
        const coordinator = new TabularCoordinator();
        const tableNode = { nodeSize: 200, childCount: 1, firstChild: { childCount: 2 } };
        const candidate: BreakCandidate = {
            kind: 'table',
            exactPos: 53,
            naturalPos: 53,
            targetNeutralY: 960,
            tablePos: 50,
            tableNode,
            map: { width: 2, height: 1 } as any,
        };

        // 1. Preserva admissibilidade mais ampla do transporte integral canônico (marks=undefined) mesmo se mark filter fosse falso
        const ctxIntegral = new PlanningContext({
            installedStructural: [],
            docSize: 400,
            startY: 96,
            usableHeight: 864,
            totalGapSize: 220,
            initialTargetNeutralY: 960,
        });
        const adapterIntegral: TabularAdapter = {
            doc: {},
            docSize: 400,
            admittedMarks: new Set(['underline', 'strike']),
            isEligibleFlatSingleCellTable: () => false,
            isEligibleFlatSingleRowMultiCellTable: (_c, marks) => marks === undefined, // ex.: bold aceito só no integral
            resolveIntegralTableTransport: () => ({
                status: 'accepted',
                decision: {
                    status: 'accepted',
                    pos: 50,
                    effectiveDisplacement: 0,
                    reasons: ['table_integral_transport'],
                    renderer: 'linear-widget',
                    origin: 'automatic',
                },
            }),
            resolveCoordinatedIntrarowBreak: () => {
                throw new Error('Não deveria fragmentar quando transporte integral já aceitou');
            },
            resolveIntraparCellBreak: () => ({ status: 'none' }),
            findNextAdmissibleTableRowPos: () => null,
            findFirstTableCellPos: () => null,
            isAdmissibleTableRowBreakPos: () => false,
            evaluateBaseTablePolicy: () => ({ status: 'blocked', code: 'ROWSPAN_GROUP_EXCEEDS_PAGE', pos: 53, effectiveDisplacement: 0, reasons: ['rowspan_group_exceeds_page'], renderer: 'table-row-spacer' }),
            validatePolicyDecision: () => {},
        };
        const resIntegral = coordinator.evaluateOrRevertFlatSingleRow(ctxIntegral, adapterIntegral, candidate, true);
        expect(resIntegral.kind).toBe('accepted');
        if (resIntegral.kind === 'accepted') {
            expect(resIntegral.plan.tableEntry?.kind).toBe('table_integral_transport');
        }

        // 2. Ao atingir 2 fronteiras e precisar de 3ª (limit_exceeded), reverte escopo mantendo prefixo anterior
        const ctxLimit = new PlanningContext({
            installedStructural: [],
            docSize: 400,
            startY: 96,
            usableHeight: 864,
            totalGapSize: 220,
            initialTargetNeutralY: 960,
        });
        ctxLimit.incorporateManualBreak({
            status: 'accepted',
            origin: 'manual',
            pos: 10,
            effectiveDisplacement: 220,
            reasons: ['manual_page_break'],
            renderer: 'manual-spacer',
        }, 1824);
        ctxLimit.incorporateBreak({
            decision: {
                status: 'accepted',
                origin: 'automatic',
                pos: 90,
                effectiveDisplacement: 0,
                reasons: ['table_cell_intrapar_split', 'table_row_intrapar_split'],
                renderer: 'linear-widget',
            },
            breakNeutralY: 1800,
            fingerprint: ctxLimit.captureFingerprint(50),
            scopePos: 50,
            intrarowBoundary: { tablePos: 50, tableEnd: 250, cellCount: 2, record: makeBoundaryRecord(0, 90, 1824, 244, 90) },
        });
        ctxLimit.incorporateBreak({
            decision: {
                status: 'accepted',
                origin: 'automatic',
                pos: 150,
                effectiveDisplacement: 0,
                reasons: ['table_cell_intrapar_split', 'table_row_intrapar_split'],
                renderer: 'linear-widget',
            },
            breakNeutralY: ctxLimit.targetNeutralY,
            fingerprint: ctxLimit.captureFingerprint(50),
            scopePos: 50,
            intrarowBoundary: { tablePos: 50, tableEnd: 250, cellCount: 2, record: makeBoundaryRecord(1, 150, ctxLimit.targetNeutralY, 238, 150) },
        });

        const diagnostics: LayoutDiagnostic[] = [];
        const stepBlocked = coordinator.resolveInitialTableDecision(
            ctxLimit,
            {
                ...adapterIntegral,
                isEligibleFlatSingleRowMultiCellTable: () => true,
                resolveIntegralTableTransport: () => ({ status: 'none' }),
                resolveCoordinatedIntrarowBreak: () => ({
                    status: 'limit_exceeded',
                    message: 'Linha 1xN excedeu o limite de 2 fronteiras internas (até 3 áreas úteis).',
                }),
            },
            candidate,
            {
                status: 'blocked',
                code: 'ROWSPAN_GROUP_EXCEEDS_PAGE',
                pos: 53,
                effectiveDisplacement: 0,
                reasons: ['rowspan_group_exceeds_page'],
                renderer: 'table-row-spacer',
            },
            diagnostics,
            false,
            1900,
            t => t,
            190
        );
        expect(stepBlocked.kind).toBe('blocked_advance');
        expect(ctxLimit.breaks.map(b => b.pos)).toEqual([10]);
        expect(ctxLimit.targetNeutralY).toBe(1824);
        expect(diagnostics.some(d => d.message.includes('2 fronteiras internas'))).toBe(true);
        ctxLimit.assertMetadataCoherence();
    });

    it('CE-B-06 / CE-B-07: elegibilidade 1×N admite texto/underline/strike/vazio, recusa bold/M×N/spans/headers/aninhamento e fecha corretamente 1×N assimétrica', () => {
        const { editor, controller } = mountTestEditor({ type: 'doc', content: [{ type: 'paragraph' }] });
        const admitted = new Set(['underline', 'strike']);
        const cell = (content: any[], attrs: any = {}) => ({ type: 'tableCell', attrs, content });
        const p = (text: string, marks?: any[]) => ({
            type: 'paragraph',
            content: text ? [{ type: 'text', text, ...(marks ? { marks } : {}) }] : [],
        });

        const isIntrarow = (tableNodeJson: any, withMarks = true) => {
            editor.commands.setContent({ type: 'doc', content: [tableNodeJson] });
            const tableNode = editor.state.doc.firstChild!;
            const cand: BreakCandidate = {
                kind: 'table',
                exactPos: 3,
                naturalPos: 3,
                targetNeutralY: 960,
                tableNode,
                tablePos: 0,
                map: TableMap.get(tableNode),
                dom: editor.view.nodeDOM(0) as HTMLElement,
                lastBreakPos: 0,
            };
            return controller.isEligibleFlatSingleRowMultiCellTable(cand, withMarks ? admitted : undefined);
        };

        // 1x3 com underline, strike e parágrafo vazio aceitos
        expect(isIntrarow({
            type: 'table',
            content: [{
                type: 'tableRow',
                content: [
                    cell([p('A1', [{ type: 'underline' }]), p('')]),
                    cell([p('B1', [{ type: 'strike' }])]),
                    cell([p('C1')]),
                ],
            }],
        })).toBe(true);

        // Bold aceito no transporte integral canônico (withMarks=false), recusado na fragmentação coordenada
        expect(isIntrarow({
            type: 'table',
            content: [{ type: 'tableRow', content: [cell([p('Negrito', [{ type: 'bold' }])]), cell([p('Outro')])] }],
        }, false)).toBe(true);
        expect(isIntrarow({
            type: 'table',
            content: [{ type: 'tableRow', content: [cell([p('Negrito', [{ type: 'bold' }])]), cell([p('Outro')])] }],
        }, true)).toBe(false);

        // Recusa M×N (2×2), header, span!=1, lista
        expect(isIntrarow({
            type: 'table',
            content: [
                { type: 'tableRow', content: [cell([p('R0C0')]), cell([p('R0C1')])] },
                { type: 'tableRow', content: [cell([p('R1C0')]), cell([p('R1C1')])] },
            ],
        })).toBe(false);
        expect(isIntrarow({
            type: 'table',
            content: [{ type: 'tableRow', content: [{ type: 'tableHeader', content: [p('H')] }, cell([p('C')])] }],
        })).toBe(false);
        expect(isIntrarow({
            type: 'table',
            content: [{ type: 'tableRow', content: [cell([p('Span')], { colspan: 2, rowspan: 1 }), cell([p('C')])] }],
        })).toBe(false);
        expect(isIntrarow({
            type: 'table',
            content: [{ type: 'tableRow', content: [cell([{ type: 'bulletList', content: [{ type: 'listItem', content: [p('L')] }] }]), cell([p('C')])] }],
        })).toBe(false);

        // Fechamento de tabela assimétrica 1×2 quando varredura cruza fim da tabela pela coluna curta
        editor.commands.setContent({
            type: 'doc',
            content: [{
                type: 'table',
                content: [{ type: 'tableRow', content: [cell([p('Coluna 0 longa')]), cell([p('Curta')])] }],
            }],
        });
        const tNode = editor.state.doc.firstChild!;
        const tEl = editor.view.nodeDOM(0) as HTMLElement;
        vi.spyOn(tEl, 'getBoundingClientRect').mockReturnValue({
            top: 200, bottom: 1120, height: 920, left: 0, right: 624, width: 624, x: 0, y: 200, toJSON: () => ({}),
        });
        const ctxClose = new PlanningContext({
            installedStructural: [],
            docSize: editor.state.doc.content.size,
            startY: 96,
            usableHeight: 864,
            totalGapSize: 220,
            initialTargetNeutralY: 960,
        });
        const insideLastColPos = tNode.nodeSize - 4;
        const closingHit = controller.findTableClosingOverflowOnStep(
            ctxClose,
            insideLastColPos,
            editor.state.doc.content.size,
            Infinity,
            864,
            () => 0
        );
        expect(closingHit).toBe(tNode.nodeSize - 1);
    });
});

