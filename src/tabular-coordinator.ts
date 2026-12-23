import type { BreakCandidate, BreakDecision, LayoutDiagnostic } from './types';
import {
    CoordinatedRowBoundaryRecord,
    CoordinatedRowConclusion,
    CoordinatedRowSufficiency,
    EvaluationContextFingerprint,
    PlanningContext,
} from './planning-context';

export type IntraparCellOutcome =
    | { status: 'accepted'; kind: 'transport' | 'intracell'; decision: BreakDecision }
    | { status: 'limit_exceeded'; message: string }
    | { status: 'none' };

export type CoordinatedIntrarowOutcome =
    | { status: 'accepted'; kind: 'transport'; decision: BreakDecision }
    | { status: 'accepted'; kind: 'row_transport'; decision: BreakDecision }
    | { status: 'accepted'; kind: 'intrarow'; decision: BreakDecision; boundaryRecord: CoordinatedRowBoundaryRecord }
    | {
        status: 'contained';
        reason: 'no_overflow' | 'remaining_parcels_contained';
        existingBoundariesCount: number;
        measuredCellCount: number;
        sheetBottomScreen: number;
    }
    | {
        status: 'conclusive_impediment';
        reason:
            | 'indivisible_unit_exceeds_usable_height'
            | 'unresolvable_first_unit_overflow'
            | 'invalid_anchor_after_overflow';
        message: string;
        failingCellIndex?: number;
    }
    | {
        status: 'inconclusive';
        reason:
            | 'unavailable_row_target'
            | 'unavailable_cell_dom'
            | 'unavailable_para_dom'
            | 'degenerate_or_nonfinite_geometry'
            | 'non_finite_displacement';
        missingDetail: string;
        estimatedRowHeight?: number;
        exceedsUsableHeight?: boolean;
    }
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
    rowEntry?: {
        tablePos: number;
        rowPos: number;
    };
    intrarowBoundary?: {
        tablePos: number;
        tableEnd: number;
        cellCount: number;
        rowPos?: number;
        rowEnd?: number;
        rowIndex?: number;
        record: CoordinatedRowBoundaryRecord;
    };
    intracellSplit?: {
        tablePos: number;
        tableEnd: number;
    };
};

export type FlatSingleRowEvaluationOutcome =
    | { kind: 'accepted'; plan: TabularBreakPlan; reusedEvaluation?: boolean }
    | {
        kind: 'contained';
        rowPos: number;
        rowEnd: number;
        advanceToPos: number;
        existingBoundariesCount: number;
        reason: 'no_overflow' | 'remaining_parcels_contained';
        reusedEvaluation?: boolean;
    }
    | {
        kind: 'inconclusive';
        rowPos: number;
        rowEnd: number;
        advanceToPos: number;
        existingBoundariesCount: number;
        reason: string;
        missingDetail: string;
        estimatedRowHeight?: number;
        exceedsUsableHeight?: boolean;
        reusedEvaluation?: boolean;
    }
    | {
        kind: 'blocked';
        didRollback: boolean;
        revertedBreaksCount: number;
        diagnosticMessage: string | null;
        blockStart: number;
        blockEnd: number;
        reusedEvaluation?: boolean;
    };

export type TabularStepResolution =
    | { kind: 'proceed_with_plan'; plan: TabularBreakPlan }
    | {
        kind: 'contained_advance';
        advanceToPos: number;
        rowPos: number;
        rowEnd: number;
        existingBoundariesCount: number;
        reason: string;
    }
    | {
        kind: 'inconclusive_advance';
        advanceToPos: number;
        rowPos: number;
        rowEnd: number;
        existingBoundariesCount: number;
        reason: string;
        missingDetail: string;
        estimatedRowHeight?: number;
        exceedsUsableHeight?: boolean;
    }
    | { kind: 'blocked_advance'; advanceToPos: number; blockStart: number; blockEnd: number }
    | { kind: 'manual_preemption'; neutralY: number; atPendingManual: boolean; blockStart?: number; blockEnd?: number };

export type CoordinatedRowTarget = {
    rowIndex: number;
    rowPos: number;
    rowEnd: number;
    rowNode: any;
};

export interface TabularAdapter {
    readonly doc: any;
    readonly docSize: number;
    readonly admittedMarks: ReadonlySet<string>;
    isEligibleFlatSingleCellTable(candidate: BreakCandidate): boolean;
    isEligibleFlatSingleRowMultiCellTable(candidate: BreakCandidate, admittedMarks?: ReadonlySet<string>): boolean;
    isEligibleFlatMultiRowMultiCellTable?(candidate: BreakCandidate, admittedMarks?: ReadonlySet<string>): boolean;
    resolveRowTargetFromCandidate?(candidate: BreakCandidate): CoordinatedRowTarget | null;
    resolveIntegralTableTransport(candidate: BreakCandidate): { status: 'accepted'; decision: BreakDecision } | { status: 'none' };
    resolveCoordinatedIntrarowBreak(
        candidate: BreakCandidate,
        existingRowIntrapars: number,
        targetRow?: CoordinatedRowTarget
    ): CoordinatedIntrarowOutcome;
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
    private evaluateCoordinatedOutcomeCached(
        ctx: PlanningContext,
        adapter: TabularAdapter,
        candidate: BreakCandidate,
        tablePos: number,
        rowPos: number,
        rowEnd: number,
        rowIndex: number,
        scopePos: number,
        existingRowIntrapars: number,
        fingerprint: EvaluationContextFingerprint,
        targetRow?: CoordinatedRowTarget
    ): { outcome: CoordinatedIntrarowOutcome; reused: boolean } {
        const cached = ctx.getValidRowEvaluation<CoordinatedIntrarowOutcome>(
            rowPos,
            scopePos,
            existingRowIntrapars
        );
        if (cached) {
            cached.reusedCount += 1;
            return { outcome: cached.outcome, reused: true };
        }

        const outcome = adapter.resolveCoordinatedIntrarowBreak(candidate, existingRowIntrapars, targetRow);
        let conclusion: CoordinatedRowConclusion;
        let sufficiency: CoordinatedRowSufficiency;
        let reason: string;
        let detail: string | undefined;
        let estimatedRowHeight: number | undefined;
        let exceedsUsableHeight: boolean | undefined;

        if (outcome.status === 'accepted') {
            if (outcome.kind === 'transport') {
                conclusion = 'transport';
                sufficiency = 'pending_remaining_parcels';
                reason = 'table_cell_start_transport';
            } else if (outcome.kind === 'row_transport') {
                conclusion = 'row_transport';
                sufficiency = 'pending_remaining_parcels';
                reason = 'natural_table_row';
            } else {
                conclusion = 'boundary_accepted';
                sufficiency = 'pending_remaining_parcels';
                reason = `boundary_idx_${outcome.boundaryRecord.boundaryIdx}`;
            }
        } else if (outcome.status === 'contained') {
            conclusion = 'contained';
            sufficiency = 'resolved';
            reason = outcome.reason;
        } else if (outcome.status === 'inconclusive') {
            conclusion = 'inconclusive';
            sufficiency = 'open';
            reason = outcome.reason;
            detail = outcome.missingDetail;
            estimatedRowHeight = outcome.estimatedRowHeight;
            exceedsUsableHeight = outcome.exceedsUsableHeight;
        } else if (outcome.status === 'limit_exceeded') {
            conclusion = 'conclusive_impediment';
            sufficiency = 'refused';
            reason = 'boundary_limit_exceeded';
            detail = outcome.message;
        } else if (outcome.status === 'conclusive_impediment') {
            conclusion = 'conclusive_impediment';
            sufficiency = 'refused';
            reason = outcome.reason;
            detail = outcome.message;
        } else {
            conclusion = 'conclusive_impediment';
            sufficiency = 'refused';
            reason = 'legacy_none_blocked';
        }

        ctx.recordRowEvaluation({
            tablePos,
            rowPos,
            rowEnd,
            rowIndex,
            scopePos,
            existingRowIntrapars,
            conclusion,
            sufficiency,
            reason,
            detail,
            estimatedRowHeight,
            exceedsUsableHeight,
            fingerprint,
            outcome,
        });

        return { outcome, reused: false };
    }

    private finalizeNonAcceptedRowOutcome(params: {
        ctx: PlanningContext;
        coordOutcome: Exclude<CoordinatedIntrarowOutcome, { status: 'accepted' }>;
        reusedEvaluation: boolean;
        tableStart: number;
        tableEnd: number;
        rowPos: number;
        rowEnd: number;
        rowIndex: number;
        existingRowIntrapars: number;
        blockStart: number;
        blockEnd: number;
        advanceToPos: number;
        isMultiRow: boolean;
    }): FlatSingleRowEvaluationOutcome {
        const {
            ctx,
            coordOutcome,
            reusedEvaluation,
            tableStart,
            tableEnd,
            rowPos,
            rowEnd,
            rowIndex,
            existingRowIntrapars,
            blockStart,
            blockEnd,
            advanceToPos,
            isMultiRow,
        } = params;

        const clearUnbackedEntries = () => {
            if (existingRowIntrapars > 0) return;
            if (rowIndex === 0 && !ctx.breaks.some(b => b.pos === tableStart)) {
                ctx.tableEntries.delete(tableStart);
            }
            if (isMultiRow && !ctx.breaks.some(b => b.pos === rowPos)) {
                ctx.rowEntries.delete(rowPos);
            }
        };

        if (coordOutcome.status === 'contained') {
            clearUnbackedEntries();
            return {
                kind: 'contained',
                rowPos,
                rowEnd,
                advanceToPos,
                existingBoundariesCount: coordOutcome.existingBoundariesCount,
                reason: coordOutcome.reason,
                reusedEvaluation,
            };
        }

        if (coordOutcome.status === 'inconclusive') {
            clearUnbackedEntries();
            return {
                kind: 'inconclusive',
                rowPos,
                rowEnd,
                advanceToPos,
                existingBoundariesCount: existingRowIntrapars,
                reason: coordOutcome.reason,
                missingDetail: coordOutcome.missingDetail,
                estimatedRowHeight: coordOutcome.estimatedRowHeight,
                exceedsUsableHeight: coordOutcome.exceedsUsableHeight,
                reusedEvaluation,
            };
        }

        let didRollback = false;
        let revertedBreaksCount = 0;
        let diagnosticMessage: string | null = null;
        const isConclusiveImpediment =
            coordOutcome.status === 'limit_exceeded' || coordOutcome.status === 'conclusive_impediment';
        if (isConclusiveImpediment || existingRowIntrapars > 0) {
            const rev = ctx.revertScope(
                isMultiRow
                    ? { kind: 'row_intrarow', tablePos: tableStart, tableEnd, rowPos, rowEnd, rowIndex }
                    : { kind: 'row_intrarow', tablePos: tableStart, tableEnd }
            );
            revertedBreaksCount = rev.revertedBreaksCount;
            didRollback = rev.revertedBreaksCount > 0 || isConclusiveImpediment;
            if (coordOutcome.status === 'limit_exceeded' || coordOutcome.status === 'conclusive_impediment') {
                diagnosticMessage = coordOutcome.message;
            }
        } else {
            clearUnbackedEntries();
        }

        return {
            kind: 'blocked',
            didRollback,
            revertedBreaksCount,
            diagnosticMessage,
            blockStart,
            blockEnd,
            reusedEvaluation,
        };
    }

    private resolveEvalOutcomeToStepResolution(params: {
        ctx: PlanningContext;
        evalOutcome: FlatSingleRowEvaluationOutcome;
        policyDecision: BreakDecision;
        fallbackCode: string;
        tableStart: number;
        rowIndex: number;
        diagnostics: LayoutDiagnostic[];
        atPendingManual: boolean;
        neutralY: number;
        guardManualStep: (target: number) => number;
        pos: number;
    }): TabularStepResolution {
        const {
            ctx,
            evalOutcome,
            policyDecision,
            fallbackCode,
            tableStart,
            rowIndex,
            diagnostics,
            atPendingManual,
            neutralY,
            guardManualStep,
            pos,
        } = params;

        if (evalOutcome.kind === 'accepted') {
            return { kind: 'proceed_with_plan', plan: evalOutcome.plan };
        }

        if (evalOutcome.kind === 'contained') {
            if (atPendingManual) {
                return { kind: 'manual_preemption', neutralY, atPendingManual: true };
            }
            return {
                kind: 'contained_advance',
                advanceToPos: guardManualStep(Math.max(pos + 1, evalOutcome.advanceToPos)),
                rowPos: evalOutcome.rowPos,
                rowEnd: evalOutcome.rowEnd,
                existingBoundariesCount: evalOutcome.existingBoundariesCount,
                reason: evalOutcome.reason,
            };
        }

        if (evalOutcome.kind === 'inconclusive') {
            if (!ctx.hasOpenRowEvaluationInCurrentContext(evalOutcome.rowPos)) {
                diagnostics.push({
                    code: 'ROW_EVALUATION_INCONCLUSIVE',
                    pos: evalOutcome.rowPos,
                    message: `${evalOutcome.reason}: ${evalOutcome.missingDetail}`,
                });
            }
            ctx.recordOpenRowEvaluation({
                tablePos: tableStart,
                rowPos: evalOutcome.rowPos,
                rowEnd: evalOutcome.rowEnd,
                rowIndex,
                reason: evalOutcome.reason,
                missingDetail: evalOutcome.missingDetail,
                existingBoundariesCount: evalOutcome.existingBoundariesCount,
                estimatedRowHeight: evalOutcome.estimatedRowHeight,
                exceedsUsableHeight: evalOutcome.exceedsUsableHeight,
            });
            if (atPendingManual) {
                return { kind: 'manual_preemption', neutralY, atPendingManual: true };
            }
            return {
                kind: 'inconclusive_advance',
                advanceToPos: guardManualStep(Math.max(pos + 1, evalOutcome.advanceToPos)),
                rowPos: evalOutcome.rowPos,
                rowEnd: evalOutcome.rowEnd,
                existingBoundariesCount: evalOutcome.existingBoundariesCount,
                reason: evalOutcome.reason,
                missingDetail: evalOutcome.missingDetail,
                estimatedRowHeight: evalOutcome.estimatedRowHeight,
                exceedsUsableHeight: evalOutcome.exceedsUsableHeight,
            };
        }

        if (!ctx.isRegionBlockedInCurrentContext(evalOutcome.blockStart, evalOutcome.blockEnd)) {
            diagnostics.push({
                code: policyDecision.code || 'BLOCKED',
                pos: policyDecision.pos,
                message: evalOutcome.diagnosticMessage || policyDecision.reasons.join(', '),
            });
        }
        ctx.recordBlockedRegion(evalOutcome.blockStart, evalOutcome.blockEnd);
        ctx.recordRefusedUnitContinuity({
            unitPos: evalOutcome.blockStart,
            unitEnd: evalOutcome.blockEnd,
            reason: evalOutcome.diagnosticMessage || policyDecision.code || fallbackCode,
            revertedInternalSplits: evalOutcome.revertedBreaksCount,
        });
        if (atPendingManual) {
            return {
                kind: 'manual_preemption',
                neutralY,
                atPendingManual: true,
                blockStart: evalOutcome.blockStart,
                blockEnd: evalOutcome.blockEnd,
            };
        }
        return {
            kind: 'blocked_advance',
            advanceToPos: guardManualStep(Math.max(pos + 1, evalOutcome.blockEnd)),
            blockStart: evalOutcome.blockStart,
            blockEnd: evalOutcome.blockEnd,
        };
    }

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

        const rowPos = tableStart + 1;
        const rowEnd = tableEnd - 1;
        const fingerprint = ctx.captureFingerprint(tableStart);
        const { outcome: coordOutcome, reused } = this.evaluateCoordinatedOutcomeCached(
            ctx,
            adapter,
            candidate,
            tableStart,
            rowPos,
            rowEnd,
            0,
            tableStart,
            existingRowIntrapars,
            fingerprint
        );

        if (coordOutcome.status === 'accepted') {
            if (coordOutcome.kind === 'transport' || coordOutcome.kind === 'row_transport') {
                return {
                    kind: 'accepted',
                    reusedEvaluation: reused,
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
                reusedEvaluation: reused,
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

        return this.finalizeNonAcceptedRowOutcome({
            ctx,
            coordOutcome,
            reusedEvaluation: reused,
            tableStart,
            tableEnd,
            rowPos,
            rowEnd,
            rowIndex: 0,
            existingRowIntrapars,
            blockStart: tableStart,
            blockEnd: tableEnd,
            advanceToPos: tableEnd,
            isMultiRow: false,
        });
    }

    /** Avalia ou reverte uma linha específica de tabela plana M×N sob o contexto planejado atual. */
    public evaluateOrRevertFlatMultiRow(
        ctx: PlanningContext,
        adapter: TabularAdapter,
        candidate: BreakCandidate
    ): FlatSingleRowEvaluationOutcome {
        const tableStart = candidate.tablePos!;
        const tableNode = candidate.tableNode!;
        const tableEnd = tableStart + tableNode.nodeSize;

        if (!adapter.isEligibleFlatMultiRowMultiCellTable?.(candidate, adapter.admittedMarks)) {
            return {
                kind: 'blocked',
                didRollback: false,
                revertedBreaksCount: 0,
                diagnosticMessage: null,
                blockStart: tableStart,
                blockEnd: tableEnd,
            };
        }

        const targetRow = adapter.resolveRowTargetFromCandidate?.(candidate);
        if (!targetRow) {
            return {
                kind: 'blocked',
                didRollback: false,
                revertedBreaksCount: 0,
                diagnosticMessage: null,
                blockStart: tableStart,
                blockEnd: tableEnd,
            };
        }

        const { rowIndex, rowPos, rowEnd, rowNode } = targetRow;
        const existingRowIntrapars = ctx.breaks.filter(
            b => b.pos > rowPos && b.pos < rowEnd && b.reasons.includes('table_row_intrapar_split')
        ).length;

        if (rowIndex === 0) {
            ctx.ensureTableEntryTarget(tableStart);
        }
        ctx.ensureRowEntryTarget(tableStart, rowPos);

        const scopePos = rowIndex === 0 ? tableStart : rowPos;
        const fingerprint = ctx.captureFingerprint(scopePos);
        const { outcome: coordOutcome, reused } = this.evaluateCoordinatedOutcomeCached(
            ctx,
            adapter,
            candidate,
            tableStart,
            rowPos,
            rowEnd,
            rowIndex,
            scopePos,
            existingRowIntrapars,
            fingerprint,
            targetRow
        );

        if (coordOutcome.status === 'accepted') {
            if (coordOutcome.kind === 'transport') {
                return {
                    kind: 'accepted',
                    reusedEvaluation: reused,
                    plan: {
                        decision: coordOutcome.decision,
                        fingerprint,
                        scopePos,
                        tableEntry: {
                            tablePos: tableStart,
                            kind: 'table_cell_start_transport',
                        },
                    },
                };
            }
            if (coordOutcome.kind === 'row_transport') {
                return {
                    kind: 'accepted',
                    reusedEvaluation: reused,
                    plan: {
                        decision: coordOutcome.decision,
                        fingerprint,
                        scopePos,
                        rowEntry: {
                            tablePos: tableStart,
                            rowPos,
                        },
                    },
                };
            }
            return {
                kind: 'accepted',
                reusedEvaluation: reused,
                plan: {
                    decision: coordOutcome.decision,
                    fingerprint,
                    scopePos,
                    intrarowBoundary: {
                        tablePos: tableStart,
                        tableEnd,
                        cellCount: rowNode.childCount,
                        rowPos,
                        rowEnd,
                        rowIndex,
                        record: coordOutcome.boundaryRecord,
                    },
                },
            };
        }

        const rowAdvanceEnd = rowIndex === tableNode.childCount - 1 ? tableEnd : rowEnd;
        return this.finalizeNonAcceptedRowOutcome({
            ctx,
            coordOutcome,
            reusedEvaluation: reused,
            tableStart,
            tableEnd,
            rowPos,
            rowEnd,
            rowIndex,
            existingRowIntrapars,
            blockStart: rowPos,
            blockEnd: rowAdvanceEnd,
            advanceToPos: rowAdvanceEnd,
            isMultiRow: true,
        });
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
            return this.resolveEvalOutcomeToStepResolution({
                ctx,
                evalOutcome: flatEval,
                policyDecision: initialDecision,
                fallbackCode: 'ROWSPAN_GROUP_EXCEEDS_PAGE',
                tableStart: tablePos,
                rowIndex: 0,
                diagnostics,
                atPendingManual,
                neutralY,
                guardManualStep,
                pos,
            });
        }

        // 3. Especialização coordenada por linha em tabela plana M×N / M×1 (sem transporte integral)
        if (
            (initialDecision.code === 'ROWSPAN_GROUP_EXCEEDS_PAGE' || initialDecision.code === 'TABLE_INTRAROW_UNSUPPORTED') &&
            candidate.map &&
            candidate.map.height >= 2 &&
            candidate.map.width >= 1 &&
            adapter.isEligibleFlatMultiRowMultiCellTable?.(candidate, adapter.admittedMarks)
        ) {
            const multiEval = this.evaluateOrRevertFlatMultiRow(ctx, adapter, candidate);
            const targetRow = adapter.resolveRowTargetFromCandidate?.(candidate);
            return this.resolveEvalOutcomeToStepResolution({
                ctx,
                evalOutcome: multiEval,
                policyDecision: initialDecision,
                fallbackCode: 'TABLE_INTRAROW_UNSUPPORTED',
                tableStart: tablePos,
                rowIndex: targetRow?.rowIndex ?? 0,
                diagnostics,
                atPendingManual,
                neutralY,
                guardManualStep,
                pos,
            });
        }

        // 4. Bloqueio tabular fora das especializações admitidas (ex.: spans != 1, headers, aninhamento)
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

        let recoveredCandidate: BreakCandidate | null = null;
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
                        recoveredCandidate = reevalCandidate;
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

        if (
            blockedPolicyDecision &&
            blockedPolicyDecision.code === 'TABLE_INTRAROW_UNSUPPORTED' &&
            recoveredCandidate &&
            recoveredCandidate.map &&
            recoveredCandidate.map.height >= 2 &&
            recoveredCandidate.map.width >= 1 &&
            adapter.isEligibleFlatMultiRowMultiCellTable?.(recoveredCandidate, adapter.admittedMarks)
        ) {
            const multiEval = this.evaluateOrRevertFlatMultiRow(ctx, adapter, recoveredCandidate);
            const targetRow = adapter.resolveRowTargetFromCandidate?.(recoveredCandidate);
            return this.resolveEvalOutcomeToStepResolution({
                ctx,
                evalOutcome: multiEval,
                policyDecision: blockedPolicyDecision,
                fallbackCode: blockedPolicyDecision.code,
                tableStart: tablePos!,
                rowIndex: targetRow?.rowIndex ?? 0,
                diagnostics,
                atPendingManual,
                neutralY,
                guardManualStep,
                pos,
            });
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

