import { describe, it, expect, vi } from 'vitest';
import { PlanningContext } from '../../src/planning-context';
import { TabularCoordinator, type TabularAdapter } from '../../src/tabular-coordinator';
import type { BreakCandidate, BreakDecision, LayoutDiagnostic } from '../../src/types';

function makeBaseAdapter(overrides: Partial<TabularAdapter> = {}): TabularAdapter {
    return {
        doc: { nodeAt: () => null },
        docSize: 500,
        admittedMarks: new Set(['underline', 'strike']),
        isEligibleFlatSingleCellTable: () => false,
        isEligibleFlatSingleRowMultiCellTable: () => false,
        resolveIntegralTableTransport: () => ({ status: 'none' }),
        resolveCoordinatedIntrarowBreak: () => ({ status: 'none' }),
        resolveIntraparCellBreak: () => ({ status: 'none' }),
        findNextAdmissibleTableRowPos: () => null,
        findFirstTableCellPos: () => null,
        isAdmissibleTableRowBreakPos: () => false,
        evaluateBaseTablePolicy: () => ({
            status: 'blocked',
            code: 'ROWSPAN_GROUP_EXCEEDS_PAGE',
            pos: 10,
            effectiveDisplacement: 0,
            reasons: ['rowspan_group_exceeds_page'],
            renderer: 'table-row-spacer',
        }),
        validatePolicyDecision: () => {},
        ...overrides,
    };
}

describe('CORRECTIVE-001 — CE-COR-01 & CE-COR-02 Contratos de Contexto e Coordenador', () => {
    it('CE-COR-01: registra continuidade pendente pós-recusa 1×N após reversão de escopo e transita para catchup_achieved ou insufficient_boundaries', () => {
        const ctx = new PlanningContext({
            installedStructural: [],
            docSize: 800,
            startY: 112,
            usableHeight: 864,
            totalGapSize: 220,
            initialTargetNeutralY: 976,
        });

        // Incorporar duas fronteiras internas válidas dentro da tabela [10..210]
        const d1: BreakDecision = { status: 'accepted', pos: 80, effectiveDisplacement: 0, reasons: ['table_row_intrapar_split'], renderer: 'linear-widget', origin: 'automatic' };
        const r1 = ctx.incorporateBreak({
            decision: d1,
            breakNeutralY: 970,
            fingerprint: ctx.captureFingerprint(10),
            scopePos: 10,
            intrarowBoundary: {
                tablePos: 10,
                tableEnd: 210,
                cellCount: 2,
                record: { boundaryIdx: 0, anchorPos: 80, targetNeutralY: 976, sheetBottomScreen: 976, spaceLeft: 0, disp: 220, perCellSplits: new Map([[0, { pos: 80, overflowTopScreen: 980, disp: 220 }]]) },
            },
        });
        expect(r1.applied).toBe(true);

        const d2: BreakDecision = { status: 'accepted', pos: 140, effectiveDisplacement: 0, reasons: ['table_row_intrapar_split'], renderer: 'linear-widget', origin: 'automatic' };
        const r2 = ctx.incorporateBreak({
            decision: d2,
            breakNeutralY: 1830,
            fingerprint: ctx.captureFingerprint(10),
            scopePos: 10,
            intrarowBoundary: {
                tablePos: 10,
                tableEnd: 210,
                cellCount: 2,
                record: { boundaryIdx: 1, anchorPos: 140, targetNeutralY: 1840, sheetBottomScreen: 2060, spaceLeft: 0, disp: 220, perCellSplits: new Map([[0, { pos: 140, overflowTopScreen: 2065, disp: 220 }]]) },
            },
        });
        expect(r2.applied).toBe(true);

        // Terceira tentativa excede o teto via TabularCoordinator: reverte os 2 splits e registra continuidade pendente
        const coordinator = new TabularCoordinator();
        const diagnostics: LayoutDiagnostic[] = [];
        const tableNode = { nodeSize: 200, childCount: 1, firstChild: { childCount: 2 } };
        const candidate: BreakCandidate = {
            kind: 'table',
            exactPos: 180,
            naturalPos: 180,
            targetNeutralY: ctx.targetNeutralY,
            tablePos: 10,
            tableNode,
            map: { width: 2, height: 1, map: [1, 1] } as any,
            lastBreakPos: 140,
        };
        const adapter = makeBaseAdapter({
            isEligibleFlatSingleRowMultiCellTable: () => true,
            resolveCoordinatedIntrarowBreak: () => ({ status: 'limit_exceeded', message: 'Linha 1xN excedeu o limite de 2 fronteiras internas (até 3 áreas úteis).' }),
        });
        const initialBlocked: BreakDecision = {
            status: 'blocked',
            code: 'ROWSPAN_GROUP_EXCEEDS_PAGE',
            pos: 180,
            effectiveDisplacement: 0,
            reasons: ['rowspan_group_exceeds_page'],
            renderer: 'table-row-spacer',
        };

        const stepRes = coordinator.resolveInitialTableDecision(
            ctx,
            adapter,
            candidate,
            initialBlocked,
            diagnostics,
            false,
            2500,
            (t) => t,
            180
        );

        expect(stepRes.kind).toBe('blocked_advance');
        expect(ctx.breaks.length).toBe(0);
        expect(ctx.targetNeutralY).toBe(976);
        const cont = ctx.getActiveRefusedContinuityForPos(210);
        expect(cont).not.toBeNull();
        expect(cont!.revertedInternalSplits).toBe(2);
        expect(cont!.status).toBe('pending');

        // Retomadas intermediárias mantêm pendência até o alcance do alvo (spaceLeft > 0)
        ctx.onBreakIncorporatedAfterRefusal(210, false);
        ctx.onBreakIncorporatedAfterRefusal(240, false);
        expect(ctx.getActiveRefusedContinuityForPos(250)?.resumptionBreaksCount).toBe(2);
        ctx.onBreakIncorporatedAfterRefusal(270, true);
        expect(ctx.getActiveRefusedContinuityForPos(280)).toBeNull();
        expect(ctx.refusedUnitContinuities[0].status).toBe('catchup_achieved');
    });

    it('CE-COR-01: marca insufficient_boundaries quando não restam fronteiras admissíveis pós-recusa sem fabricar quebras', () => {
        const ctx = new PlanningContext({
            installedStructural: [],
            docSize: 300,
            startY: 112,
            usableHeight: 864,
            totalGapSize: 220,
            initialTargetNeutralY: 976,
        });
        ctx.recordRefusedUnitContinuity({
            unitPos: 0,
            unitEnd: 210,
            reason: 'ROWSPAN_GROUP_EXCEEDS_PAGE',
            revertedInternalSplits: 0,
        });
        ctx.onBreakIncorporatedAfterRefusal(210, false);
        expect(ctx.getActiveRefusedContinuityForPos(250)?.status).toBe('pending');
        ctx.markRefusedContinuityInsufficient(0);
        expect(ctx.getActiveRefusedContinuityForPos(250)).toBeNull();
        expect(ctx.refusedUnitContinuities[0].status).toBe('insufficient_boundaries');
    });

    it('CE-COR-01: preserva contabilização de splits revertidos também na recusa 1×1 e bloqueio M×N', () => {
        const coordinator = new TabularCoordinator();
        const ctx = new PlanningContext({
            installedStructural: [],
            docSize: 500,
            startY: 112,
            usableHeight: 864,
            totalGapSize: 220,
            initialTargetNeutralY: 976,
        });
        const diags: LayoutDiagnostic[] = [];
        const res = coordinator.resolveInitialTableDecision(
            ctx,
            makeBaseAdapter(),
            {
                kind: 'table',
                exactPos: 20,
                naturalPos: 20,
                targetNeutralY: 976,
                tablePos: 5,
                tableNode: { nodeSize: 90, childCount: 2 },
                map: { width: 2, height: 2, map: [1, 2, 3, 4] } as any,
                lastBreakPos: 0,
            },
            {
                status: 'blocked',
                code: 'TABLE_INTRAROW_UNSUPPORTED',
                pos: 20,
                effectiveDisplacement: 0,
                reasons: ['row_exceeds_page_height'],
                renderer: 'table-row-spacer',
            },
            diags,
            false,
            1200,
            (t) => t,
            20
        );
        expect(res.kind).toBe('blocked_advance');
        const active = ctx.getActiveRefusedContinuityForPos(95);
        expect(active?.unitPos).toBe(5);
        expect(active?.unitEnd).toBe(95);
        expect(active?.revertedInternalSplits).toBe(0);
    });
});
