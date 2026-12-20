import { expectOversizedUnitRefusals, mockOversizedRowBlocks } from './row-refusal-geometry';
import { describe, expect, it, afterEach, vi } from 'vitest';
import { Editor, Extension, Node } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TableMap } from '@tiptap/pm/tables';
import { PaginationExtension, PaginationPluginKey, whenLayoutStable } from '../../src/index';
import { PlanningContext, type CoordinatedRowBoundaryRecord } from '../../src/planning-context';
import { TabularCoordinator, type TabularAdapter } from '../../src/tabular-coordinator';
import type { BreakCandidate, LayoutConfig, LayoutDiagnostic } from '../../src/types';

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
    disp: number,
    splitPos: number
): CoordinatedRowBoundaryRecord {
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

describe('Evolução Canônica Multilinha M×N (ED-CANONICAL-TABLE-MULTILINE-MISSION-001)', () => {
    it('PlanningContext: acumula > 2 fronteiras na mesma tabela M×N (2 em R0 + 2 em R1) e reverte apenas R1 preservando R0', () => {
        const ctx = new PlanningContext({
            installedStructural: [],
            docSize: 1000,
            startY: 96,
            usableHeight: 864,
            totalGapSize: 220,
            initialTargetNeutralY: 960,
        });

        // R0: [101..400), 2 fronteiras internas (<= 2 por linha)
        const r0b0 = makeBoundaryRecord(0, 140, ctx.targetNeutralY, 240, 140);
        expect(ctx.incorporateBreak({
            decision: { status: 'accepted', origin: 'automatic', pos: 140, effectiveDisplacement: 0, reasons: ['table_cell_intrapar_split', 'table_row_intrapar_split'], renderer: 'linear-widget' },
            breakNeutralY: ctx.targetNeutralY,
            fingerprint: ctx.captureFingerprint(100),
            scopePos: 100,
            intrarowBoundary: { tablePos: 100, tableEnd: 900, cellCount: 2, rowPos: 101, rowEnd: 400, rowIndex: 0, record: r0b0 },
        }).applied).toBe(true);

        const r0b1 = makeBoundaryRecord(1, 260, ctx.targetNeutralY, 235, 260);
        expect(ctx.incorporateBreak({
            decision: { status: 'accepted', origin: 'automatic', pos: 260, effectiveDisplacement: 0, reasons: ['table_cell_intrapar_split', 'table_row_intrapar_split'], renderer: 'linear-widget' },
            breakNeutralY: ctx.targetNeutralY,
            fingerprint: ctx.captureFingerprint(100),
            scopePos: 100,
            intrarowBoundary: { tablePos: 100, tableEnd: 900, cellCount: 2, rowPos: 101, rowEnd: 400, rowIndex: 0, record: r0b1 },
        }).applied).toBe(true);

        const targetAfterR0 = ctx.targetNeutralY;

        // R1: [400..800), mais 2 fronteiras internas (total acumulado na tabela = 4 > 2!)
        const r1b0 = makeBoundaryRecord(0, 460, ctx.targetNeutralY, 230, 460);
        expect(ctx.incorporateBreak({
            decision: { status: 'accepted', origin: 'automatic', pos: 460, effectiveDisplacement: 0, reasons: ['table_cell_intrapar_split', 'table_row_intrapar_split'], renderer: 'linear-widget' },
            breakNeutralY: ctx.targetNeutralY,
            fingerprint: ctx.captureFingerprint(400),
            scopePos: 400,
            intrarowBoundary: { tablePos: 100, tableEnd: 900, cellCount: 2, rowPos: 400, rowEnd: 800, rowIndex: 1, record: r1b0 },
        }).applied).toBe(true);

        const r1b1 = makeBoundaryRecord(1, 610, ctx.targetNeutralY, 228, 610);
        expect(ctx.incorporateBreak({
            decision: { status: 'accepted', origin: 'automatic', pos: 610, effectiveDisplacement: 0, reasons: ['table_cell_intrapar_split', 'table_row_intrapar_split'], renderer: 'linear-widget' },
            breakNeutralY: ctx.targetNeutralY,
            fingerprint: ctx.captureFingerprint(400),
            scopePos: 400,
            intrarowBoundary: { tablePos: 100, tableEnd: 900, cellCount: 2, rowPos: 400, rowEnd: 800, rowIndex: 1, record: r1b1 },
        }).applied).toBe(true);

        expect(ctx.breaks.map(b => b.pos)).toEqual([140, 260, 460, 610]);
        expect(ctx.intrarowTableMeta.get(100)?.boundaries).toHaveLength(4);
        expect(ctx.intrarowTableMeta.get(100)?.rows?.get(101)?.boundaries).toHaveLength(2);
        expect(ctx.intrarowTableMeta.get(100)?.rows?.get(400)?.boundaries).toHaveLength(2);
        ctx.assertMetadataCoherence();

        // Rollback localizado apenas em R1 ([400..800)) preserva integralmente R0 e restaura targetAfterR0
        const revR1 = ctx.revertScope({
            kind: 'row_intrarow',
            tablePos: 100,
            tableEnd: 900,
            rowPos: 400,
            rowEnd: 800,
            rowIndex: 1,
        });
        expect(revR1.revertedBreaksCount).toBe(2);
        expect(revR1.restoredTarget).toBe(targetAfterR0);
        expect(ctx.breaks.map(b => b.pos)).toEqual([140, 260]);
        expect(ctx.intrarowTableMeta.get(100)?.boundaries).toHaveLength(2);
        expect(ctx.intrarowTableMeta.get(100)?.rows?.has(101)).toBe(true);
        expect(ctx.intrarowTableMeta.get(100)?.rows?.has(400)).toBe(false);
        ctx.assertMetadataCoherence();
    });

    it('TabularCoordinator: recusa TABLE_INTRAROW_UNSUPPORTED em R1 (> 2 fronteiras) com rollback apenas de R1, preservando R0 e avançando para R2', () => {
        const coordinator = new TabularCoordinator();
        const r0 = { nodeSize: 200, childCount: 2, type: { name: 'tableRow' } };
        const r1 = { nodeSize: 300, childCount: 2, type: { name: 'tableRow' } };
        const r2 = { nodeSize: 100, childCount: 2, type: { name: 'tableRow' } };
        const rows = [r0, r1, r2];
        const tableNode = {
            nodeSize: 602,
            childCount: 3,
            firstChild: r0,
            child: (i: number) => rows[i],
        };
        const candidate: BreakCandidate = {
            kind: 'table',
            exactPos: 420, // inside r1 [251..551)
            naturalPos: 420,
            targetNeutralY: 960,
            tablePos: 50,
            tableNode,
            map: { width: 2, height: 3 } as any,
        };

        const ctx = new PlanningContext({
            installedStructural: [],
            docSize: 800,
            startY: 96,
            usableHeight: 864,
            totalGapSize: 220,
            initialTargetNeutralY: 960,
        });

        // Prefixo válido em R0 [51..251): 2 fronteiras
        ctx.incorporateBreak({
            decision: { status: 'accepted', origin: 'automatic', pos: 90, effectiveDisplacement: 0, reasons: ['table_cell_intrapar_split', 'table_row_intrapar_split'], renderer: 'linear-widget' },
            breakNeutralY: 940,
            fingerprint: ctx.captureFingerprint(50),
            scopePos: 50,
            intrarowBoundary: { tablePos: 50, tableEnd: 652, cellCount: 2, rowPos: 51, rowEnd: 251, rowIndex: 0, record: makeBoundaryRecord(0, 90, 960, 240, 90) },
        });
        ctx.incorporateBreak({
            decision: { status: 'accepted', origin: 'automatic', pos: 160, effectiveDisplacement: 0, reasons: ['table_cell_intrapar_split', 'table_row_intrapar_split'], renderer: 'linear-widget' },
            breakNeutralY: ctx.targetNeutralY,
            fingerprint: ctx.captureFingerprint(50),
            scopePos: 50,
            intrarowBoundary: { tablePos: 50, tableEnd: 652, cellCount: 2, rowPos: 51, rowEnd: 251, rowIndex: 0, record: makeBoundaryRecord(1, 160, ctx.targetNeutralY, 236, 160) },
        });
        const targetAfterR0 = ctx.targetNeutralY;

        // Duas fronteiras em R1 [251..551) antes da 3ª exceder o teto local
        ctx.incorporateBreak({
            decision: { status: 'accepted', origin: 'automatic', pos: 300, effectiveDisplacement: 0, reasons: ['table_cell_intrapar_split', 'table_row_intrapar_split'], renderer: 'linear-widget' },
            breakNeutralY: ctx.targetNeutralY,
            fingerprint: ctx.captureFingerprint(251),
            scopePos: 251,
            intrarowBoundary: { tablePos: 50, tableEnd: 652, cellCount: 2, rowPos: 251, rowEnd: 551, rowIndex: 1, record: makeBoundaryRecord(0, 300, ctx.targetNeutralY, 230, 300) },
        });
        ctx.incorporateBreak({
            decision: { status: 'accepted', origin: 'automatic', pos: 410, effectiveDisplacement: 0, reasons: ['table_cell_intrapar_split', 'table_row_intrapar_split'], renderer: 'linear-widget' },
            breakNeutralY: ctx.targetNeutralY,
            fingerprint: ctx.captureFingerprint(251),
            scopePos: 251,
            intrarowBoundary: { tablePos: 50, tableEnd: 652, cellCount: 2, rowPos: 251, rowEnd: 551, rowIndex: 1, record: makeBoundaryRecord(1, 410, ctx.targetNeutralY, 228, 410) },
        });

        const diagnostics: LayoutDiagnostic[] = [];
        const adapter: TabularAdapter = {
            doc: {},
            docSize: 800,
            admittedMarks: new Set(['underline', 'strike']),
            isEligibleFlatSingleCellTable: () => false,
            isEligibleFlatSingleRowMultiCellTable: () => false,
            isEligibleFlatMultiRowMultiCellTable: () => true,
            resolveRowTargetFromCandidate: () => ({ rowIndex: 1, rowPos: 251, rowEnd: 551, rowNode: r1 }),
            resolveIntegralTableTransport: () => { throw new Error('M×N não deve acionar transporte integral'); },
            resolveCoordinatedIntrarowBreak: (_c, existing) => {
                expect(existing).toBe(2);
                return {
                    status: 'limit_exceeded',
                    message: 'Linha MxN excedeu o limite de 2 fronteiras internas (até 3 áreas úteis).',
                };
            },
            resolveIntraparCellBreak: () => ({ status: 'none' }),
            findNextAdmissibleTableRowPos: () => null,
            findFirstTableCellPos: () => null,
            isAdmissibleTableRowBreakPos: () => false,
            evaluateBaseTablePolicy: () => ({
                status: 'blocked',
                code: 'TABLE_INTRAROW_UNSUPPORTED',
                pos: 420,
                effectiveDisplacement: 0,
                reasons: ['row_exceeds_page_height'],
                renderer: 'table-row-spacer',
            }),
            validatePolicyDecision: () => {},
        };

        const res = coordinator.resolveInitialTableDecision(
            ctx,
            adapter,
            candidate,
            { status: 'blocked', code: 'TABLE_INTRAROW_UNSUPPORTED', pos: 420, effectiveDisplacement: 0, reasons: ['row_exceeds_page_height'], renderer: 'table-row-spacer' },
            diagnostics,
            false,
            targetAfterR0 + 900,
            t => t,
            420
        );

        expect(res.kind).toBe('blocked_advance');
        if (res.kind === 'blocked_advance') {
            expect(res.blockStart).toBe(251);
            expect(res.blockEnd).toBe(551);
            expect(res.advanceToPos).toBe(551); // Avança exatamente para R2!
        }
        expect(ctx.breaks.map(b => b.pos)).toEqual([90, 160]);
        expect(ctx.targetNeutralY).toBe(targetAfterR0);
        expect(diagnostics.some(d => d.code === 'TABLE_INTRAROW_UNSUPPORTED' && d.message.includes('2 fronteiras internas'))).toBe(true);
        ctx.assertMetadataCoherence();
    });

    it('PaginationController: elegibilidade M×N admite tabelas planas textuais >= 2×2 (underline/strike/vazio) e recusa 1×1, 1×N, header, span, lista e bold', () => {
        const { editor, controller } = mountTestEditor({ type: 'doc', content: [{ type: 'paragraph' }] });
        const admitted = new Set(['underline', 'strike']);
        const cell = (content: any[], attrs: any = {}) => ({ type: 'tableCell', attrs, content });
        const p = (text: string, marks?: any[]) => ({
            type: 'paragraph',
            content: text ? [{ type: 'text', text, ...(marks ? { marks } : {}) }] : [],
        });

        const checkMulti = (tableJson: any) => {
            editor.commands.setContent({ type: 'doc', content: [tableJson] });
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
            return (controller as any).isEligibleFlatMultiRowMultiCellTable(cand, admitted);
        };

        expect(checkMulti({
            type: 'table',
            content: [
                { type: 'tableRow', content: [cell([p('R0C0', [{ type: 'underline' }]), p('')]), cell([p('R0C1', [{ type: 'strike' }])]) ] },
                { type: 'tableRow', content: [cell([p('')]), cell([p('R1C1')])] },
            ],
        })).toBe(true);

        // Recusa 1x2, header, span != 1, lista, bold
        expect(checkMulti({
            type: 'table',
            content: [{ type: 'tableRow', content: [cell([p('A')]), cell([p('B')])] }],
        })).toBe(false);
        expect(checkMulti({
            type: 'table',
            content: [
                { type: 'tableRow', content: [{ type: 'tableHeader', content: [p('H')] }, cell([p('B')])] },
                { type: 'tableRow', content: [cell([p('C')]), cell([p('D')])] },
            ],
        })).toBe(false);
        expect(checkMulti({
            type: 'table',
            content: [
                { type: 'tableRow', content: [cell([p('Span')], { colspan: 2, rowspan: 1 })] },
                { type: 'tableRow', content: [cell([p('C')]), cell([p('D')])] },
            ],
        })).toBe(false);
        expect(checkMulti({
            type: 'table',
            content: [
                { type: 'tableRow', content: [cell([{ type: 'bulletList', content: [{ type: 'listItem', content: [p('L')] }] }]), cell([p('B')])] },
                { type: 'tableRow', content: [cell([p('C')]), cell([p('D')])] },
            ],
        })).toBe(false);
        expect(checkMulti({
            type: 'table',
            content: [
                { type: 'tableRow', content: [cell([p('Bold', [{ type: 'bold' }])]), cell([p('B')])] },
                { type: 'tableRow', content: [cell([p('C')]), cell([p('D')])] },
            ],
        })).toBe(false);
    });

    it('Overshoot pós-recusa (REC2-01): evita empurrar blocos lineares acomodáveis para a margem preservando continuação e quebra manual', async () => {
        const doc = {
            type: 'doc',
            content: [
                {
                    type: 'table',
                    content: [
                        { type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R0 fits' }] }] }, { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R0 c1' }] }] }] },
                        { type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R1 oversized refused' }] }] }, { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'R1 c1' }] }] }] },
                    ],
                },
                { type: 'paragraph', content: [{ type: 'text', text: 'Overshoot anchor block' }] },
                { type: 'paragraph', content: [{ type: 'text', text: 'Fits sheet 3 before margin A' }] },
                { type: 'paragraph', content: [{ type: 'text', text: 'Fits sheet 3 before margin B' }] },
                { type: 'paragraph', content: [{ type: 'text', text: 'Crosses sheet 3 usable bottom' }] },
                { type: 'paragraph', content: [{ type: 'text', text: 'Follows on sheet 4' }] },
                { type: 'pageBreak' },
                { type: 'paragraph', content: [{ type: 'text', text: 'Manual trailing anchor' }] },
            ],
        };
        const { editor } = mountTestEditor(doc, {
            ...BASE_LAYOUT,
            policies: { keepWithNext: false, widowOrphan: true, minLinesBeforeBreak: 2, minLinesAfterBreak: 2, keepWithNextMinLines: 2 },
        });
        const edDom = editor.view.dom as HTMLElement;
        vi.spyOn(edDom, 'getBoundingClientRect').mockReturnValue({
            top: 16, left: 312, right: 936, bottom: 9000, width: 624, height: 9000, x: 312, y: 16, toJSON() { return this; },
        } as DOMRect);

        const getAppliedDisplacement = (pos: number, includeAtPos = false): number => {
            const state = PaginationPluginKey.getState(editor.state);
            const decos = state?.decorations?.find() || [];
            let disp = 0;
            for (const d of decos) {
                if (d.spec?.structural && (includeAtPos ? pos >= d.from : pos > d.from)) {
                    disp += (d.spec.effectiveDisplacement || 0);
                }
            }
            return disp;
        };

        const tableNode = editor.state.doc.firstChild!;
        const tableEnd = tableNode.nodeSize;
        const r1Start = 1 + tableNode.child(0).nodeSize;
        const baseYs = [-1, 2500, 2740, 2800, 2940, 3000, -1, 3100];
        const paraRanges: Array<{ from: number; to: number; start: number; end: number; baseY: number }> = [];
        let manualPos = -1;
        editor.state.doc.forEach((child, offset, index) => {
            if (child.type.name === 'table') return;
            if (child.type.name === 'pageBreak') {
                manualPos = offset;
            } else {
                const entry = { from: offset, to: offset + child.nodeSize, start: offset + 1, end: offset + child.nodeSize - 1, baseY: baseYs[index] };
                paraRanges.push(entry);
                const pDom = editor.view.nodeDOM(offset) as HTMLElement | null;
                if (pDom) {
                    vi.spyOn(pDom, 'getBoundingClientRect').mockImplementation(() => {
                        const dispBefore = getAppliedDisplacement(entry.from, false);
                        const dispAt = getAppliedDisplacement(entry.end, true) - dispBefore;
                        const top = entry.baseY + dispBefore;
                        const bottom = top + 24 + dispAt;
                        return { top, bottom, left: 408, right: 1032, width: 624, height: bottom - top, x: 408, y: top, toJSON() { return this; } } as DOMRect;
                    });
                }
            }
        });

        mockOversizedRowBlocks(editor, r1Start, { top: 160, bottom: 2480, left: 408 }, pos => getAppliedDisplacement(pos, true));

        vi.spyOn(editor.view, 'coordsAtPos').mockImplementation((pos: number) => {
            if (pos === 0) return { top: 0, bottom: 0, left: 0, right: 0 };
            const disp = getAppliedDisplacement(pos, true);
            if (pos < r1Start) return { top: 112 + disp, bottom: 150 + disp, left: 408, right: 1032 };
            if (pos < tableEnd) {
                const y = (pos <= r1Start + 3 ? 160 : 2460) + disp;
                return { top: y, bottom: y + 20, left: 408, right: 1032 };
            }
            const p = paraRanges.find(r => pos >= r.from && pos < r.to);
            const y = (p ? p.baseY : 3100) + disp;
            return { top: y, bottom: y + 24, left: 408, right: 1032 };
        });

        const snap = await whenLayoutStable(editor);
        expectOversizedUnitRefusals(snap);
        const autoBreaks = snap.breaks.filter(b => b.origin === 'automatic');
        const manualBreaks = snap.breaks.filter(b => b.origin === 'manual');
        expect(snap.diagnostics.some(d => d.code === 'TABLE_INTRAROW_UNSUPPORTED')).toBe(true);
        expect(snap.diagnostics.filter(d => d.code === 'STALE_BREAK')).toHaveLength(0);
        expect(snap.diagnostics.filter(d => d.code === 'LAYOUT_CONVERGENCE_LIMIT')).toHaveLength(0);
        expect(snap.pages.length).toBe(snap.breaks.length + 1);
        expect(autoBreaks[0].pos).toBe(paraRanges[0].start);
        expect(autoBreaks.some(b => b.pos === paraRanges[1].start)).toBe(false);
        expect(autoBreaks.some(b => b.pos === paraRanges[2].start)).toBe(false);
        expect(autoBreaks[1].pos).toBe(paraRanges[3].start);
        expect(autoBreaks[1].effectiveDisplacement).toBe(220);
        expect(manualBreaks).toHaveLength(1);
        expect(manualBreaks[0].pos).toBe(manualPos + 1);
    });
});
