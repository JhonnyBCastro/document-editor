import type { BreakCandidate, BreakDecision, LayoutDiagnostic } from './types';
import {
    CoordinatedRowBoundaryRecord,
    EvaluationContextFingerprint,
    PlanningContext,
} from './planning-context';

export type IntraparCellOutcome =
    | { status: 'accepted'; kind: 'transport' | 'intracell'; decision: BreakDecision }
    | { status: 'limit_exceeded'; message: string }
    | { status: 'none' };

export type CoordinatedIntrarowOutcome =
    | { status: 'accepted'; kind: 'transport'; decision: BreakDecision }
    | { status: 'accepted'; kind: 'intrarow'; decision: BreakDecision; boundaryRecord: CoordinatedRowBoundaryRecord }
    | { status: 'limit_exceeded'; message: string }
    | { status: 'none' };

export type TabularBreakPlan = {
    decision: BreakDecision;
    fingerprint: EvaluationContextFingerprint;
    scopePos: number;
    tableEntry?: {
        tablePos: number;
        kind: 'table_cell_start_transport' | 'table_integral_transport';
    };
    intrarowBoundary?: {
        tablePos: number;
        tableEnd: number;
        cellCount: number;
        record: CoordinatedRowBoundaryRecord;
    };
    intracellSplit?: {
        tablePos: number;
        tableEnd: number;
    };
};

export type FlatSingleRowEvaluationOutcome =
    | { kind: 'accepted'; plan: TabularBreakPlan }
    | {
        kind: 'blocked';
        didRollback: boolean;
        revertedBreaksCount: number;
        diagnosticMessage: string | null;
        blockStart: number;
        blockEnd: number;
    };

export type TabularStepResolution =
    | { kind: 'proceed_with_plan'; plan: TabularBreakPlan }
    | { kind: 'blocked_advance'; advanceToPos: number; blockStart: number; blockEnd: number }
    | { kind: 'manual_preemption'; neutralY: number; atPendingManual: boolean; blockStart?: number; blockEnd?: number };

export interface TabularAdapter {
    readonly doc: any;
    readonly docSize: number;
    readonly admittedMarks: ReadonlySet<string>;
    isEligibleFlatSingleCellTable(candidate: BreakCandidate): boolean;
    isEligibleFlatSingleRowMultiCellTable(candidate: BreakCandidate, admittedMarks?: ReadonlySet<string>): boolean;
    resolveIntegralTableTransport(candidate: BreakCandidate): { status: 'accepted'; decision: BreakDecision } | { status: 'none' };
    resolveCoordinatedIntrarowBreak(candidate: BreakCandidate, existingRowIntrapars: number): CoordinatedIntrarowOutcome;
    resolveIntraparCellBreak(candidate: BreakCandidate, existingCellIntrapars: number): IntraparCellOutcome;
    findNextAdmissibleTableRowPos(tablePos: number, tableNode: any, minExclusivePos: number): number | null;
    findFirstTableCellPos(tablePos: number, tableNode: any): number | null;
    isAdmissibleTableRowBreakPos(pos: number): boolean;
    evaluateBaseTablePolicy(candidate: BreakCandidate): BreakDecision;
    validatePolicyDecision(decision: BreakDecision): void;
}

/**
 * Coordenador tabular canônico: unifica decisão de tabela, preservação do transporte integral
 * (1×N), fragmentação coordenada de linha única (1×N), fragmentação 1×1, reversão por escopo
 * e recuperação de decisões estagnadas em tabelas multilinha sob política canônica.
 */
export class TabularCoordinator {
    /** Avalia ou reverte tabela plana 1×N sob o contexto planejado atual. */
    public evaluateOrRevertFlatSingleRow(
        ctx: PlanningContext,
        adapter: TabularAdapter,
        candidate: BreakCandidate,
        allowIntegralTransport: boolean
    ): FlatSingleRowEvaluationOutcome {
        const tableStart = candidate.tablePos!;
        const tableNode = candidate.tableNode!;
        const tableEnd = tableStart + tableNode.nodeSize;
        const lastBreakPos = ctx.getLastBreakPos();

        // Preserva admissibilidade canônica mais ampla do transporte integral (IMPL-001) antes de fragmentar.
        if (allowIntegralTransport && tableStart > lastBreakPos && adapter.isEligibleFlatSingleRowMultiCellTable(candidate)) {
            const integralOutcome = adapter.resolveIntegralTableTransport(candidate);
            if (integralOutcome.status === 'accepted') {
                return {
                    kind: 'accepted',
                    plan: {
                        decision: integralOutcome.decision,
                        fingerprint: ctx.captureFingerprint(tableStart),
                        scopePos: tableStart,
                        tableEntry: {
                            tablePos: tableStart,
                            kind: 'table_integral_transport',
                        },
                    },
                };
            }
        }

        if (!adapter.isEligibleFlatSingleRowMultiCellTable(candidate, adapter.admittedMarks)) {
            return {
                kind: 'blocked',
                didRollback: false,
                revertedBreaksCount: 0,
                diagnosticMessage: null,
                blockStart: tableStart,
                blockEnd: tableEnd,
            };
        }

        const existingRowIntrapars = ctx.breaks.filter(
            b => b.pos > tableStart && b.pos < tableEnd && b.reasons.includes('table_row_intrapar_split')
        ).length;
        ctx.ensureTableEntryTarget(tableStart);

        const fingerprint = ctx.captureFingerprint(tableStart);
        const coordOutcome = adapter.resolveCoordinatedIntrarowBreak(candidate, existingRowIntrapars);

        if (coordOutcome.status === 'accepted') {
            if (coordOutcome.kind === 'transport') {
                return {
                    kind: 'accepted',
                    plan: {
                        decision: coordOutcome.decision,
                        fingerprint,
                        scopePos: tableStart,
                        tableEntry: {
                            tablePos: tableStart,
                            kind: 'table_cell_start_transport',
                        },
                    },
                };
            }

            return {
                kind: 'accepted',
                plan: {
                    decision: coordOutcome.decision,
                    fingerprint,
                    scopePos: tableStart,
                    intrarowBoundary: {
                        tablePos: tableStart,
                        tableEnd,
                        cellCount: tableNode.firstChild?.childCount ?? 0,
                        record: coordOutcome.boundaryRecord,
                    },
                },
            };
        }

        let didRollback = false;
        let revertedBreaksCount = 0;
        let diagnosticMessage: string | null = null;
        if (coordOutcome.status === 'limit_exceeded' || existingRowIntrapars > 0) {
            const rev = ctx.revertScope({
                kind: 'row_intrarow',
                tablePos: tableStart,
                tableEnd,
            });
            revertedBreaksCount = rev.revertedBreaksCount;
            didRollback = rev.revertedBreaksCount > 0 || coordOutcome.status === 'limit_exceeded';
            if (coordOutcome.status === 'limit_exceeded') {
                diagnosticMessage = coordOutcome.message;
            }
        } else if (!ctx.breaks.some(b => b.pos === tableStart)) {
            ctx.tableEntries.delete(tableStart);
        }

        return {
            kind: 'blocked',
            didRollback,
            revertedBreaksCount,
            diagnosticMessage,
            blockStart: tableStart,
            blockEnd: tableEnd,
        };
    }

    /** Trata decisão tabular inicial (aceita ou bloqueada) sob política unificada e contexto planejado. */
    public resolveInitialTableDecision(
        ctx: PlanningContext,
        adapter: TabularAdapter,
        candidate: BreakCandidate,
        initialDecision: BreakDecision,
        diagnostics: LayoutDiagnostic[],
        atPendingManual: boolean,
        neutralY: number,
        guardManualStep: (target: number) => number,
        pos: number
    ): TabularStepResolution {
        const tablePos = candidate.tablePos!;
        const tableNode = candidate.tableNode!;
        const tableEnd = tablePos + tableNode.nodeSize;

        if (initialDecision.status !== 'blocked') {
            return {
                kind: 'proceed_with_plan',
                plan: {
                    decision: initialDecision,
                    fingerprint: ctx.captureFingerprint(initialDecision.pos),
                    scopePos: initialDecision.pos,
                },
            };
        }

        // 1. Especialização 1×1 delimitada
        if (initialDecision.code === 'ROWSPAN_GROUP_EXCEEDS_PAGE' && adapter.isEligibleFlatSingleCellTable(candidate)) {
            const existingCellIntrapars = ctx.breaks.filter(
                b => b.pos > tablePos && b.pos < tableEnd && b.reasons.includes('table_cell_intrapar_split')
            ).length;
            ctx.ensureTableEntryTarget(tablePos);

            const fingerprint = ctx.captureFingerprint(tablePos);
            const outcome = adapter.resolveIntraparCellBreak(candidate, existingCellIntrapars);
            if (outcome.status === 'accepted') {
                return {
                    kind: 'proceed_with_plan',
                    plan: outcome.kind === 'transport'
                        ? {
                            decision: outcome.decision,
                            fingerprint,
                            scopePos: tablePos,
                            tableEntry: { tablePos, kind: 'table_cell_start_transport' },
                        }
                        : {
                            decision: outcome.decision,
                            fingerprint,
                            scopePos: tablePos,
                            intracellSplit: { tablePos, tableEnd },
                        },
                };
            }

            let overrideDiagMessage: string | null = null;
            let cellRevertedCount = 0;
            if (outcome.status === 'limit_exceeded' || existingCellIntrapars > 0) {
                const cellRev = ctx.revertScope({ kind: 'cell_intrapar', tablePos, tableEnd });
                cellRevertedCount = cellRev.revertedBreaksCount;
                if (outcome.status === 'limit_exceeded') {
                    overrideDiagMessage = outcome.message;
                }
            } else if (!ctx.breaks.some(b => b.pos === tablePos)) {
                ctx.tableEntries.delete(tablePos);
            }

            if (!ctx.isRegionBlockedInCurrentContext(tablePos, tableEnd)) {
                diagnostics.push({
                    code: initialDecision.code || 'BLOCKED',
                    pos: initialDecision.pos,
                    message: overrideDiagMessage || initialDecision.reasons.join(', '),
                });
            }
            ctx.recordBlockedRegion(tablePos, tableEnd);
            ctx.recordRefusedUnitContinuity({
                unitPos: tablePos,
                unitEnd: tableEnd,
                reason: overrideDiagMessage || initialDecision.code || 'ROWSPAN_GROUP_EXCEEDS_PAGE',
                revertedInternalSplits: cellRevertedCount,
            });
            if (atPendingManual) {
                return { kind: 'manual_preemption', neutralY, atPendingManual: true, blockStart: tablePos, blockEnd: tableEnd };
            }
            return {
                kind: 'blocked_advance',
                advanceToPos: guardManualStep(Math.max(pos + 1, tableEnd)),
                blockStart: tablePos,
                blockEnd: tableEnd,
            };
        }

        // 2. Especialização coordenada 1×N (preservando transporte integral e limite <= 2 fronteiras)
        if (
            initialDecision.code === 'ROWSPAN_GROUP_EXCEEDS_PAGE' &&
            candidate.map &&
            candidate.map.height === 1 &&
            candidate.map.width >= 2
        ) {
            const flatEval = this.evaluateOrRevertFlatSingleRow(ctx, adapter, candidate, true);
            if (flatEval.kind === 'accepted') {
                return { kind: 'proceed_with_plan', plan: flatEval.plan };
            }

            if (!ctx.isRegionBlockedInCurrentContext(flatEval.blockStart, flatEval.blockEnd)) {
                diagnostics.push({
                    code: initialDecision.code || 'BLOCKED',
                    pos: initialDecision.pos,
                    message: flatEval.diagnosticMessage || initialDecision.reasons.join(', '),
                });
            }
            ctx.recordBlockedRegion(flatEval.blockStart, flatEval.blockEnd);
            ctx.recordRefusedUnitContinuity({
                unitPos: flatEval.blockStart,
                unitEnd: flatEval.blockEnd,
                reason: flatEval.diagnosticMessage || initialDecision.code || 'ROWSPAN_GROUP_EXCEEDS_PAGE',
                revertedInternalSplits: flatEval.revertedBreaksCount,
            });
            if (atPendingManual) {
                return {
                    kind: 'manual_preemption',
                    neutralY,
                    atPendingManual: true,
                    blockStart: flatEval.blockStart,
                    blockEnd: flatEval.blockEnd,
                };
            }
            return {
                kind: 'blocked_advance',
                advanceToPos: guardManualStep(Math.max(pos + 1, flatEval.blockEnd)),
                blockStart: flatEval.blockStart,
                blockEnd: flatEval.blockEnd,
            };
        }

        // 3. Bloqueio tabular fora das especializações admitidas (ex.: M×N indivisível, spans != 1, headers, aninhamento)
        if (!ctx.isRegionBlockedInCurrentContext(tablePos, tableEnd)) {
            diagnostics.push({
                code: initialDecision.code || 'BLOCKED',
                pos: initialDecision.pos,
                message: initialDecision.reasons.join(', '),
            });
        }
        ctx.recordBlockedRegion(tablePos, tableEnd);
        ctx.recordRefusedUnitContinuity({
            unitPos: tablePos,
            unitEnd: tableEnd,
            reason: initialDecision.code || 'TABLE_BLOCKED',
            revertedInternalSplits: 0,
        });
        if (atPendingManual) {
            return { kind: 'manual_preemption', neutralY, atPendingManual: true, blockStart: tablePos, blockEnd: tableEnd };
        }
        return {
            kind: 'blocked_advance',
            advanceToPos: guardManualStep(Math.max(pos + 1, tableEnd)),
            blockStart: tablePos,
            blockEnd: tableEnd,
        };
    }

    /**
     * Recuperação controlada de decisão tabular estagnada (`isStale === true`),
     * preservando MF-PROB-01 (`STALE_BREAK` + `stale_break_recovered_via_table_policy`)
     * e a precedência de quebra manual pendente (`nextManualPos`).
     */
    public resolveStaleTableRecovery(
        ctx: PlanningContext,
        adapter: TabularAdapter,
        candidate: BreakCandidate,
        staleDecision: BreakDecision,
        lastBreakPos: number,
        nextManualPos: number,
        atPendingManual: boolean,
        neutralY: number,
        diagnostics: LayoutDiagnostic[],
        guardManualStep: (target: number) => number,
        pos: number
    ): TabularStepResolution {
        const tablePos = candidate.tablePos;
        const tableNode = candidate.tableNode;
        let recoveredPlan: TabularBreakPlan | null = null;
        let blockedPolicyDecision: BreakDecision | null = null;

        if (tablePos !== undefined && tableNode) {
            const nextCandidateRowPos = adapter.findNextAdmissibleTableRowPos(tablePos, tableNode, lastBreakPos);
            if (nextCandidateRowPos !== null) {
                const rowNode = adapter.doc.nodeAt(nextCandidateRowPos);
                const rowFirstCell = rowNode ? adapter.findFirstTableCellPos(nextCandidateRowPos, rowNode) : null;
                if (rowFirstCell !== null) {
                    const reevalCandidate: BreakCandidate = {
                        ...candidate,
                        exactPos: rowFirstCell,
                        naturalPos: rowFirstCell,
                    };
                    const reevalDecision = adapter.evaluateBaseTablePolicy(reevalCandidate);
                    adapter.validatePolicyDecision(reevalDecision);

                    const respectsManualCeiling = nextManualPos === Infinity || reevalDecision.pos <= nextManualPos;
                    if (
                        reevalDecision.status === 'accepted' &&
                        reevalDecision.pos > lastBreakPos &&
                        adapter.isAdmissibleTableRowBreakPos(reevalDecision.pos)
                    ) {
                        if (!respectsManualCeiling) {
                            return { kind: 'manual_preemption', neutralY, atPendingManual };
                        }
                        recoveredPlan = {
                            decision: {
                                ...reevalDecision,
                                reasons: [...reevalDecision.reasons, 'stale_break_recovered_via_table_policy'],
                            },
                            fingerprint: ctx.captureFingerprint(reevalDecision.pos),
                            scopePos: reevalDecision.pos,
                        };
                    } else if (reevalDecision.status === 'blocked') {
                        blockedPolicyDecision = reevalDecision;
                    }
                }
            }
        }

        if (recoveredPlan) {
            diagnostics.push({
                code: 'STALE_BREAK',
                pos: recoveredPlan.decision.pos,
                message: `Break decision at pos=${staleDecision.pos} não avançou além da última quebra em ${lastBreakPos}. Recuperada sob política tabular para pos=${recoveredPlan.decision.pos}.`,
            });
            return { kind: 'proceed_with_plan', plan: recoveredPlan };
        }

        if (blockedPolicyDecision) {
            diagnostics.push({
                code: blockedPolicyDecision.code || 'BLOCKED',
                pos: blockedPolicyDecision.pos,
                message: blockedPolicyDecision.reasons.join(', '),
            });
            if (tablePos !== undefined && tableNode) {
                const tEnd = tablePos + tableNode.nodeSize;
                ctx.recordBlockedRegion(tablePos, tEnd);
                ctx.recordRefusedUnitContinuity({
                    unitPos: tablePos,
                    unitEnd: tEnd,
                    reason: blockedPolicyDecision.code || 'TABLE_INTRAROW_UNSUPPORTED',
                    revertedInternalSplits: 0,
                });
            }
        } else {
            diagnostics.push({
                code: 'STALE_BREAK',
                pos,
                message: `Break decision at pos=${staleDecision.pos} e exactPos=${candidate.exactPos} sem tableRow admissível pelas políticas além de ${lastBreakPos}. Avançando sem fabricar quebra.`,
            });
            if (tablePos !== undefined && tableNode) {
                const tEnd = tablePos + tableNode.nodeSize;
                ctx.recordBlockedRegion(Math.max(tablePos, lastBreakPos), tEnd);
                ctx.recordRefusedUnitContinuity({
                    unitPos: tablePos,
                    unitEnd: tEnd,
                    reason: staleDecision.code || 'TABLE_STALE_ADVANCE',
                    revertedInternalSplits: 0,
                });
            }
        }

        if (atPendingManual) {
            const bStart = tablePos !== undefined && tableNode ? Math.max(tablePos, lastBreakPos) : pos;
            const bEnd = tablePos !== undefined && tableNode ? tablePos + tableNode.nodeSize : Math.max(pos + 20, lastBreakPos + 1);
            return { kind: 'manual_preemption', neutralY, atPendingManual: true, blockStart: bStart, blockEnd: bEnd };
        }
        const staleAdvanceTarget = tablePos !== undefined && tableNode
            ? Math.max(pos + SCAN_STRIDE_FALLBACK, tablePos + tableNode.nodeSize)
            : Math.max(pos + SCAN_STRIDE_FALLBACK, lastBreakPos + 1);
        return {
            kind: 'blocked_advance',
            advanceToPos: guardManualStep(staleAdvanceTarget),
            blockStart: tablePos !== undefined && tableNode ? Math.max(tablePos, lastBreakPos) : pos,
            blockEnd: tablePos !== undefined && tableNode ? tablePos + tableNode.nodeSize : staleAdvanceTarget,
        };
    }
}

const SCAN_STRIDE_FALLBACK = 20;

