import type { BreakDecision } from './types';

export type IntraparBreakRecord = {
    pos: number;
    targetNeutralY: number;
    spaceLeft: number;
    disp: number;
};

export type CoordinatedCellSplit = {
    pos: number;
    overflowTopScreen: number;
    disp: number;
};

export type CoordinatedRowBoundaryRecord = {
    boundaryIdx: number;
    anchorPos: number;
    targetNeutralY: number;
    sheetBottomScreen: number;
    spaceLeft: number;
    disp: number;
    perCellSplits: Map<number, CoordinatedCellSplit>;
};

export type CoordinatedRowMeta = {
    rowPos: number;
    rowEnd: number;
    rowIndex: number;
    cellCount: number;
    boundaries: CoordinatedRowBoundaryRecord[];
};

export type CoordinatedRowConclusion =
    | 'transport'
    | 'row_transport'
    | 'boundary_accepted'
    | 'contained'
    | 'conclusive_impediment'
    | 'inconclusive';

export type CoordinatedRowSufficiency =
    | 'resolved'
    | 'pending_remaining_parcels'
    | 'refused'
    | 'open';

export type CoordinatedRowEvaluationRecord<TOutcome = any> = {
    tablePos: number;
    rowPos: number;
    rowEnd: number;
    rowIndex: number;
    scopePos: number;
    existingRowIntrapars: number;
    prevBoundaryCount: number;
    conclusion: CoordinatedRowConclusion;
    sufficiency: CoordinatedRowSufficiency;
    reason: string;
    detail?: string;
    estimatedRowHeight?: number;
    exceedsUsableHeight?: boolean;
    reusedCount: number;
    fingerprint: EvaluationContextFingerprint;
    outcome: TOutcome;
};

export type OpenRowEvaluationRecord = {
    tablePos: number;
    rowPos: number;
    rowEnd: number;
    rowIndex: number;
    reason: string;
    missingDetail: string;
    existingBoundariesCount: number;
    estimatedRowHeight?: number;
    exceedsUsableHeight?: boolean;
    targetNeutralY: number;
    lastBreakPos: number;
    contextEpoch: number;
};

export type TableEntryRecord = {
    tablePos: number;
    kind: 'table_cell_start_transport' | 'table_integral_transport';
    targetBeforeEntry: number;
    targetAfterEntry: number;
    transportBreakPos: number;
};

export type RowEntryRecord = {
    rowPos: number;
    tablePos: number;
    targetBeforeEntry: number;
    targetAfterEntry: number;
    transportBreakPos: number;
};

export type BlockedRegionRecord = {
    start: number;
    end: number;
    targetNeutralY: number;
    lastBreakPos: number;
    plannedDispAtStart: number;
    contextEpoch: number;
};

export type RefusedUnitContinuityRecord = {
    unitPos: number;
    unitEnd: number;
    reason: string;
    revertedInternalSplits: number;
    lastResumptionPos: number;
    resumptionBreaksCount: number;
    status: 'pending' | 'catchup_achieved' | 'insufficient_boundaries';
};

export type EvaluationContextFingerprint = {
    contextEpoch: number;
    targetNeutralY: number;
    lastBreakPos: number;
    plannedDispAtScope: number;
};

export type BreakIncorporationSpec = {
    decision: BreakDecision;
    breakNeutralY: number;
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

export type ReversalScopeSpec =
    | {
        kind: 'row_intrarow';
        tablePos: number;
        tableEnd: number;
        rowPos?: number;
        rowEnd?: number;
        rowIndex?: number;
    }
    | {
        kind: 'cell_intrapar';
        tablePos: number;
        tableEnd: number;
    };

export type IncorporationResult =
    | { applied: true; spaceLeft: number; effectiveDisplacement: number; nextTarget: number }
    | { applied: false; reason: 'stale_context' | 'invalid_numbers' };

export type ReversalResult = {
    revertedBreaksCount: number;
    preservedEntryTransport: boolean;
    preservedPrefixCount: number;
    restoredTarget: number;
};

/**
 * Contexto explícito de planejamento de um único passe em `performLayout`.
 * Distingue deslocamentos já instalados no DOM (`installedStructural`) de decisões
 * planejadas/revertidas no próprio passe (`breaks`, metas e `targetNeutralY`),
 * mantendo validade contextual (época/fingerprint), incorporação atômica e reversão por escopo.
 */
export class PlanningContext {
    public readonly installedStructural: readonly any[];
    public readonly docSize: number;
    public readonly startY: number;
    public readonly usableHeight: number;
    public readonly totalGapSize: number;
    public readonly sheetStride: number;

    public readonly breaks: BreakDecision[] = [];
    public readonly tableEntries = new Map<number, TableEntryRecord>();
    public readonly rowEntries = new Map<number, RowEntryRecord>();
    public readonly intraparTableBreakMeta = new Map<number, { tableEnd: number; breaks: IntraparBreakRecord[] }>();
    public readonly intrarowTableMeta = new Map<number, {
        tablePos: number;
        tableEnd: number;
        cellCount: number;
        boundaries: CoordinatedRowBoundaryRecord[];
        rows?: Map<number, CoordinatedRowMeta>;
    }>();
    public readonly blockedRegions: BlockedRegionRecord[] = [];
    public readonly refusedUnitContinuities: RefusedUnitContinuityRecord[] = [];
    public readonly rowEvaluations = new Map<number, CoordinatedRowEvaluationRecord>();
    public readonly openRowEvaluations: OpenRowEvaluationRecord[] = [];

    public targetNeutralY: number;
    private _contextEpoch = 0;
    private readonly installedFroms: number[];
    private readonly installedPrefixDisp: number[];
    private lastInstalledQueryPos = -1;
    private lastInstalledQueryIdx = 0;
    private plannedPrefixDisp: number[] = [0];

    constructor(params: {
        installedStructural: readonly any[];
        docSize: number;
        startY: number;
        usableHeight: number;
        totalGapSize: number;
        initialTargetNeutralY: number;
    }) {
        this.installedStructural = params.installedStructural;
        this.docSize = params.docSize;
        this.startY = params.startY;
        this.usableHeight = params.usableHeight;
        this.totalGapSize = params.totalGapSize;
        this.sheetStride = params.usableHeight + params.totalGapSize;
        this.targetNeutralY = params.initialTargetNeutralY;

        const len = this.installedStructural.length;
        this.installedFroms = new Array(len);
        this.installedPrefixDisp = new Array(len + 1);
        this.installedPrefixDisp[0] = 0;
        let running = 0;
        for (let i = 0; i < len; i++) {
            const d = this.installedStructural[i];
            this.installedFroms[i] = d.from;
            const nextTotal = running + d.spec.effectiveDisplacement;
            running = Number.isFinite(nextTotal) ? nextTotal : Number.NaN;
            this.installedPrefixDisp[i + 1] = running;
        }
    }

    public get contextEpoch(): number {
        return this._contextEpoch;
    }

    public getLastBreakPos(): number {
        return this.breaks.length > 0 ? this.breaks[this.breaks.length - 1].pos : 0;
    }

    /** Semeia prefixo de quebras já validadas no início do passe (reaproveitamento verificado). */
    public seedPrefixBreaks(decisions: readonly BreakDecision[], nextTargetNeutralY: number): void {
        this.breaks.length = 0;
        this.plannedPrefixDisp = [0];
        let running = 0;
        for (let i = 0; i < decisions.length; i++) {
            const b = decisions[i];
            this.breaks.push(b);
            running += b.effectiveDisplacement;
            this.plannedPrefixDisp.push(running);
        }
        this.targetNeutralY = nextTargetNeutralY;
        this._contextEpoch++;
    }

    /** Anexa sufixo de quebras validadas após convergência de fronteira (Tail Convergence). */
    public appendSuffixBreaks(decisions: readonly BreakDecision[], finalTargetNeutralY: number): void {
        let running = this.plannedPrefixDisp[this.plannedPrefixDisp.length - 1] ?? 0;
        for (let i = 0; i < decisions.length; i++) {
            const b = decisions[i];
            this.breaks.push(b);
            running += b.effectiveDisplacement;
            this.plannedPrefixDisp.push(running);
        }
        this.targetNeutralY = finalTargetNeutralY;
        this._contextEpoch++;
    }

    /** Retorna o índice da primeira decoração estrutural instalada com `d.from >= atPos`, ou `len`. */
    public findFirstInstalledIndexAtOrAfter(atPos: number): number {
        const froms = this.installedFroms;
        const len = froms.length;
        if (len === 0 || atPos <= froms[0]) return 0;
        if (atPos > froms[len - 1]) return len;

        // Caminho rápido monotônico O(1) amortizado em varreduras crescentes
        if (this.lastInstalledQueryPos !== -1 && atPos >= this.lastInstalledQueryPos) {
            let idx = this.lastInstalledQueryIdx;
            if (idx < len && froms[idx] >= atPos && (idx === 0 || froms[idx - 1] < atPos)) {
                this.lastInstalledQueryPos = atPos;
                return idx;
            }
            if (idx + 1 < len && froms[idx] < atPos && froms[idx + 1] >= atPos) {
                this.lastInstalledQueryPos = atPos;
                this.lastInstalledQueryIdx = idx + 1;
                return idx + 1;
            }
            let lo = idx;
            let hi = len;
            while (lo < hi) {
                const mid = (lo + hi) >>> 1;
                if (froms[mid] < atPos) lo = mid + 1;
                else hi = mid;
            }
            this.lastInstalledQueryPos = atPos;
            this.lastInstalledQueryIdx = lo;
            return lo;
        }

        let lo = 0;
        let hi = len;
        while (lo < hi) {
            const mid = (lo + hi) >>> 1;
            if (froms[mid] < atPos) lo = mid + 1;
            else hi = mid;
        }
        this.lastInstalledQueryPos = atPos;
        this.lastInstalledQueryIdx = lo;
        return lo;
    }

    /** Deslocamento cumulativo das decorações atualmente instaladas no DOM antes de `atPos` (`d.from < atPos`). */
    public getInstalledDisplacementBefore(atPos: number): number {
        const len = this.installedFroms.length;
        if (len === 0) return 0;
        const idx = this.findFirstInstalledIndexAtOrAfter(atPos);
        return this.installedPrefixDisp[idx];
    }

    /** Deslocamento cumulativo planejado no passe atual para quebras aceitas até `atPos`. */
    public getPlannedDisplacementBefore(atPos: number, inclusive = false): number {
        const len = this.breaks.length;
        if (len === 0) return 0;
        if (this.plannedPrefixDisp.length === len + 1) {
            let lo = 0;
            let hi = len;
            if (inclusive) {
                while (lo < hi) {
                    const mid = (lo + hi) >>> 1;
                    if (this.breaks[mid].pos <= atPos) lo = mid + 1;
                    else hi = mid;
                }
            } else {
                while (lo < hi) {
                    const mid = (lo + hi) >>> 1;
                    if (this.breaks[mid].pos < atPos) lo = mid + 1;
                    else hi = mid;
                }
            }
            return this.plannedPrefixDisp[lo];
        }
        let total = 0;
        for (let i = 0; i < len; i++) {
            const b = this.breaks[i];
            if (inclusive ? b.pos > atPos : b.pos >= atPos) break;
            total += b.effectiveDisplacement;
        }
        return total;
    }

    private rebuildPlannedPrefixDisp(): void {
        const len = this.breaks.length;
        const arr = new Array<number>(len + 1);
        arr[0] = 0;
        let running = 0;
        for (let i = 0; i < len; i++) {
            running += this.breaks[i].effectiveDisplacement;
            arr[i + 1] = running;
        }
        this.plannedPrefixDisp = arr;
    }

    /** Projeta coordenada DOM instalada para a posição em tela resultante das decisões incorporadas neste passe. */
    public domYToPlannedScreenY(domY: number, refPos: number, inclusivePlanned = false): number {
        const installed = this.getInstalledDisplacementBefore(refPos);
        const planned = this.getPlannedDisplacementBefore(refPos, inclusivePlanned);
        return (domY - installed) + planned;
    }

    public captureFingerprint(scopePos: number): EvaluationContextFingerprint {
        return {
            contextEpoch: this._contextEpoch,
            targetNeutralY: this.targetNeutralY,
            lastBreakPos: this.getLastBreakPos(),
            plannedDispAtScope: this.getPlannedDisplacementBefore(scopePos, false),
        };
    }

    public isFingerprintValid(fp: EvaluationContextFingerprint, scopePos: number): boolean {
        if (fp.contextEpoch === this._contextEpoch) {
            return true;
        }
        return (
            Math.abs(this.targetNeutralY - fp.targetNeutralY) < 1e-6 &&
            this.getLastBreakPos() === fp.lastBreakPos &&
            Math.abs(this.getPlannedDisplacementBefore(scopePos, false) - fp.plannedDispAtScope) < 1e-6
        );
    }

    public getValidRowEvaluation<TOutcome = any>(
        rowPos: number,
        scopePos: number,
        existingRowIntrapars: number
    ): CoordinatedRowEvaluationRecord<TOutcome> | null {
        const existing = this.rowEvaluations.get(rowPos);
        if (!existing) return null;
        if (existing.conclusion === 'inconclusive') return null;
        // Reaproveitamento estrito na mesma época contextual e mesmas pré-condições da linha (sem reuso entre épocas)
        if (existing.fingerprint.contextEpoch !== this._contextEpoch) return null;
        if (existing.scopePos !== scopePos) return null;
        if (existing.existingRowIntrapars !== existingRowIntrapars) return null;
        const currentPrevBoundaries = this.intrarowTableMeta.get(existing.tablePos)?.rows?.get(rowPos)?.boundaries.length ?? 0;
        if (existing.prevBoundaryCount !== currentPrevBoundaries) return null;
        if (
            Math.abs(this.targetNeutralY - existing.fingerprint.targetNeutralY) >= 1e-6 ||
            this.getLastBreakPos() !== existing.fingerprint.lastBreakPos ||
            Math.abs(this.getPlannedDisplacementBefore(scopePos, false) - existing.fingerprint.plannedDispAtScope) >= 1e-6
        ) {
            return null;
        }
        return existing as CoordinatedRowEvaluationRecord<TOutcome>;
    }

    public recordRowEvaluation<TOutcome = any>(
        record: Omit<CoordinatedRowEvaluationRecord<TOutcome>, 'reusedCount' | 'prevBoundaryCount'>
    ): CoordinatedRowEvaluationRecord<TOutcome> {
        const prevBoundaryCount = this.intrarowTableMeta.get(record.tablePos)?.rows?.get(record.rowPos)?.boundaries.length ?? 0;
        const stored: CoordinatedRowEvaluationRecord<TOutcome> = {
            ...record,
            prevBoundaryCount,
            reusedCount: 0,
        };
        this.rowEvaluations.set(record.rowPos, stored);
        return stored;
    }

    public recordOpenRowEvaluation(
        params: Omit<OpenRowEvaluationRecord, 'targetNeutralY' | 'lastBreakPos' | 'contextEpoch'>
    ): void {
        const lastBreak = this.getLastBreakPos();
        const alreadyOpenInContext = this.openRowEvaluations.some(o =>
            o.rowPos === params.rowPos &&
            o.reason === params.reason &&
            Math.abs(o.targetNeutralY - this.targetNeutralY) < 0.01 &&
            o.lastBreakPos === lastBreak
        );
        if (alreadyOpenInContext) return;
        this.openRowEvaluations.push({
            ...params,
            targetNeutralY: this.targetNeutralY,
            lastBreakPos: lastBreak,
            contextEpoch: this._contextEpoch,
        });
    }

    public hasOpenRowEvaluationInCurrentContext(rowPos: number): boolean {
        const lastBreak = this.getLastBreakPos();
        return this.openRowEvaluations.some(o =>
            o.rowPos === rowPos &&
            Math.abs(o.targetNeutralY - this.targetNeutralY) < 0.01 &&
            o.lastBreakPos === lastBreak
        );
    }

    /** Garante registro base de entrada para reversão coerente mesmo sem transporte inicial. */
    public ensureTableEntryTarget(tablePos: number): number {
        const existing = this.tableEntries.get(tablePos);
        if (existing) {
            return existing.targetAfterEntry;
        }
        this.tableEntries.set(tablePos, {
            tablePos,
            kind: 'table_cell_start_transport',
            targetBeforeEntry: this.targetNeutralY,
            targetAfterEntry: this.targetNeutralY,
            transportBreakPos: tablePos,
        });
        return this.targetNeutralY;
    }

    /** Garante registro de entrada por linha (`tableRow`) para reversão isolada de linhas em tabelas M×N. */
    public ensureRowEntryTarget(tablePos: number, rowPos: number): number {
        const existing = this.rowEntries.get(rowPos);
        if (existing) {
            return existing.targetAfterEntry;
        }
        this.rowEntries.set(rowPos, {
            rowPos,
            tablePos,
            targetBeforeEntry: this.targetNeutralY,
            targetAfterEntry: this.targetNeutralY,
            transportBreakPos: rowPos,
        });
        return this.targetNeutralY;
    }

    /** Incorpora quebra manual preservando atualização de `targetNeutralY` e época contextual. */
    public incorporateManualBreak(decision: BreakDecision, nextTarget: number): void {
        this.breaks.push(decision);
        const prev = this.plannedPrefixDisp[this.plannedPrefixDisp.length - 1] ?? 0;
        this.plannedPrefixDisp.push(prev + decision.effectiveDisplacement);
        this.targetNeutralY = nextTarget;
        this._contextEpoch++;
    }

    /** Incorpora atomicamente uma decisão estrutural e seus efeitos locais se o contexto permanecer válido. */
    public incorporateBreak(spec: BreakIncorporationSpec): IncorporationResult {
        if (!this.isFingerprintValid(spec.fingerprint, spec.scopePos)) {
            return { applied: false, reason: 'stale_context' };
        }

        const priorTarget = this.targetNeutralY;
        const difference = priorTarget - spec.breakNeutralY;
        if (!Number.isFinite(difference)) {
            return { applied: false, reason: 'invalid_numbers' };
        }

        const spaceLeft = spec.intrarowBoundary
            ? spec.intrarowBoundary.record.spaceLeft
            : Math.max(0, difference);
        const effectiveDisplacement = spec.intrarowBoundary
            ? spec.intrarowBoundary.record.disp
            : (this.totalGapSize + spaceLeft);
        const intermediate = priorTarget + this.usableHeight;
        const nextTarget = intermediate - spaceLeft;

        if (
            !Number.isFinite(spaceLeft) ||
            !Number.isFinite(effectiveDisplacement) ||
            !Number.isFinite(intermediate) ||
            !Number.isFinite(nextTarget)
        ) {
            return { applied: false, reason: 'invalid_numbers' };
        }

        spec.decision.effectiveDisplacement = effectiveDisplacement;
        this.breaks.push(spec.decision);
        const prevPlanned = this.plannedPrefixDisp[this.plannedPrefixDisp.length - 1] ?? 0;
        this.plannedPrefixDisp.push(prevPlanned + effectiveDisplacement);

        if (spec.tableEntry) {
            const prevEntry = this.tableEntries.get(spec.tableEntry.tablePos);
            this.tableEntries.set(spec.tableEntry.tablePos, {
                tablePos: spec.tableEntry.tablePos,
                kind: spec.tableEntry.kind,
                targetBeforeEntry: prevEntry ? prevEntry.targetBeforeEntry : priorTarget,
                targetAfterEntry: nextTarget,
                transportBreakPos: spec.decision.pos,
            });
        } else if (spec.rowEntry) {
            const prevRowEntry = this.rowEntries.get(spec.rowEntry.rowPos);
            this.rowEntries.set(spec.rowEntry.rowPos, {
                rowPos: spec.rowEntry.rowPos,
                tablePos: spec.rowEntry.tablePos,
                targetBeforeEntry: prevRowEntry ? prevRowEntry.targetBeforeEntry : priorTarget,
                targetAfterEntry: nextTarget,
                transportBreakPos: spec.decision.pos,
            });
        } else if (spec.intrarowBoundary) {
            const { tablePos, tableEnd, cellCount, record } = spec.intrarowBoundary;
            const rowPos = spec.intrarowBoundary.rowPos ?? (tablePos + 1);
            const rowEnd = spec.intrarowBoundary.rowEnd ?? (tableEnd - 1);
            const rowIndex = spec.intrarowBoundary.rowIndex ?? 0;

            if (rowIndex === 0 && !this.tableEntries.has(tablePos)) {
                this.tableEntries.set(tablePos, {
                    tablePos,
                    kind: 'table_cell_start_transport',
                    targetBeforeEntry: priorTarget,
                    targetAfterEntry: priorTarget,
                    transportBreakPos: tablePos,
                });
            }
            if (!this.rowEntries.has(rowPos)) {
                this.rowEntries.set(rowPos, {
                    rowPos,
                    tablePos,
                    targetBeforeEntry: priorTarget,
                    targetAfterEntry: priorTarget,
                    transportBreakPos: rowPos,
                });
            }
            let coordMeta = this.intrarowTableMeta.get(tablePos);
            if (!coordMeta) {
                coordMeta = { tablePos, tableEnd, cellCount, boundaries: [], rows: new Map() };
                this.intrarowTableMeta.set(tablePos, coordMeta);
            } else if (!coordMeta.rows) {
                coordMeta.rows = new Map();
            }
            const rowsMap = coordMeta.rows ?? (coordMeta.rows = new Map());
            let rowMeta = rowsMap.get(rowPos);
            if (!rowMeta) {
                rowMeta = { rowPos, rowEnd, rowIndex, cellCount, boundaries: [] };
                rowsMap.set(rowPos, rowMeta);
            }
            rowMeta.boundaries.push(record);
            coordMeta.boundaries.push(record);
        } else if (spec.intracellSplit) {
            const { tablePos, tableEnd } = spec.intracellSplit;
            if (!this.tableEntries.has(tablePos)) {
                this.tableEntries.set(tablePos, {
                    tablePos,
                    kind: 'table_cell_start_transport',
                    targetBeforeEntry: priorTarget,
                    targetAfterEntry: priorTarget,
                    transportBreakPos: tablePos,
                });
            }
            let meta = this.intraparTableBreakMeta.get(tablePos);
            if (!meta) {
                meta = { tableEnd, breaks: [] };
                this.intraparTableBreakMeta.set(tablePos, meta);
            }
            meta.breaks.push({
                pos: spec.decision.pos,
                targetNeutralY: priorTarget,
                spaceLeft,
                disp: effectiveDisplacement,
            });
        }

        this.targetNeutralY = nextTarget;
        this._contextEpoch++;

        return {
            applied: true,
            spaceLeft,
            effectiveDisplacement,
            nextTarget,
        };
    }

    /**
     * Reversão transacional por escopo explícito (`row_intrarow` para 1×N ou `cell_intrapar` para 1×1).
     * Remove apenas quebras e metadados internos da tabela insuficiente, preservando eventuais
     * prefixos anteriores e transporte válido de entrada e restaurando o `targetNeutralY` coerente.
     */
    public revertScope(scope: ReversalScopeSpec): ReversalResult {
        const beforeCount = this.breaks.length;
        const reasonTag = scope.kind === 'row_intrarow' ? 'table_row_intrapar_split' : 'table_cell_intrapar_split';
        const rangeStart = scope.kind === 'row_intrarow' && scope.rowPos !== undefined ? scope.rowPos : scope.tablePos;
        const rangeEnd = scope.kind === 'row_intrarow' && scope.rowEnd !== undefined ? scope.rowEnd : scope.tableEnd;

        for (let bi = this.breaks.length - 1; bi >= 0; bi--) {
            const b = this.breaks[bi];
            if (b.pos > rangeStart && b.pos < rangeEnd && b.reasons.includes(reasonTag)) {
                this.breaks.splice(bi, 1);
            }
        }

        let preservedEntryTransport = false;
        if (scope.kind === 'row_intrarow') {
            if (scope.rowPos !== undefined) {
                const coordMeta = this.intrarowTableMeta.get(scope.tablePos);
                if (coordMeta?.rows) {
                    coordMeta.rows.delete(scope.rowPos);
                    coordMeta.boundaries = Array.from(coordMeta.rows.values())
                        .sort((a, b) => a.rowIndex - b.rowIndex)
                        .flatMap(r => r.boundaries);
                    if (coordMeta.rows.size === 0) {
                        this.intrarowTableMeta.delete(scope.tablePos);
                    }
                } else {
                    this.intrarowTableMeta.delete(scope.tablePos);
                }
            } else {
                this.intrarowTableMeta.delete(scope.tablePos);
            }
        } else {
            this.intraparTableBreakMeta.delete(scope.tablePos);
        }

        const isNonInitialRow = scope.kind === 'row_intrarow' && scope.rowPos !== undefined && scope.rowPos > scope.tablePos + 1;
        if (isNonInitialRow) {
            const rEntry = this.rowEntries.get(scope.rowPos!);
            if (rEntry) {
                preservedEntryTransport = this.breaks.some(
                    b => b.pos === rEntry.transportBreakPos && b.renderer === 'table-row-spacer'
                );
                this.targetNeutralY = preservedEntryTransport ? rEntry.targetAfterEntry : rEntry.targetBeforeEntry;
                if (!preservedEntryTransport) {
                    this.rowEntries.delete(scope.rowPos!);
                }
            }
        } else {
            const tEntry = this.tableEntries.get(scope.tablePos);
            if (tEntry) {
                preservedEntryTransport = this.breaks.some(
                    b =>
                        b.pos === tEntry.transportBreakPos &&
                        (b.reasons.includes('table_cell_start_transport') || b.reasons.includes('table_integral_transport'))
                );
                this.targetNeutralY = preservedEntryTransport ? tEntry.targetAfterEntry : tEntry.targetBeforeEntry;
                if (!preservedEntryTransport) {
                    this.tableEntries.delete(scope.tablePos);
                }
            }
            if (scope.kind === 'row_intrarow' && scope.rowPos !== undefined) {
                if (!preservedEntryTransport) {
                    this.rowEntries.delete(scope.rowPos);
                }
            }
        }

        const revertedBreaksCount = beforeCount - this.breaks.length;
        if (revertedBreaksCount > 0) {
            this.rebuildPlannedPrefixDisp();
        }
        if (scope.kind === 'row_intrarow') {
            if (scope.rowPos !== undefined) {
                const existingEval = this.rowEvaluations.get(scope.rowPos);
                if (existingEval && existingEval.conclusion !== 'conclusive_impediment') {
                    this.rowEvaluations.delete(scope.rowPos);
                }
            } else {
                for (const [rPos, ev] of this.rowEvaluations.entries()) {
                    if (ev.tablePos === scope.tablePos && ev.conclusion !== 'conclusive_impediment') {
                        this.rowEvaluations.delete(rPos);
                    }
                }
            }
        }
        this._contextEpoch++;

        return {
            revertedBreaksCount,
            preservedEntryTransport,
            preservedPrefixCount: this.breaks.length,
            restoredTarget: this.targetNeutralY,
        };
    }

    public recordBlockedRegion(start: number, end: number): void {
        this.blockedRegions.push({
            start,
            end,
            targetNeutralY: this.targetNeutralY,
            lastBreakPos: this.getLastBreakPos(),
            plannedDispAtStart: this.getPlannedDisplacementBefore(start, false),
            contextEpoch: this._contextEpoch,
        });
    }

    public isRegionBlockedInCurrentContext(start: number, end?: number): boolean {
        const lastBreak = this.getLastBreakPos();
        const plannedAtStart = this.getPlannedDisplacementBefore(start, false);
        return this.blockedRegions.some(r =>
            r.start === start &&
            (end === undefined || r.end === end) &&
            Math.abs(r.targetNeutralY - this.targetNeutralY) < 0.01 &&
            r.lastBreakPos === lastBreak &&
            Math.abs(r.plannedDispAtStart - plannedAtStart) < 0.01
        );
    }

    public getBlockedScanFloor(target: number, lastBreak: number): number {
        const len = this.blockedRegions.length;
        if (len === 0) return lastBreak;
        let floor = lastBreak;
        for (let i = 0; i < len; i++) {
            const r = this.blockedRegions[i];
            const plannedAtStart = this.getPlannedDisplacementBefore(r.start, false);
            if (
                Math.abs(r.targetNeutralY - target) < 0.01 &&
                r.lastBreakPos === lastBreak &&
                Math.abs(r.plannedDispAtStart - plannedAtStart) < 0.01 &&
                r.end > floor
            ) {
                floor = r.end;
            }
        }
        return floor;
    }

    /** Registra unidade indivisível/recusada cuja ocupação residual pendente requer continuidade posterior admissível. */
    public recordRefusedUnitContinuity(params: {
        unitPos: number;
        unitEnd: number;
        reason: string;
        revertedInternalSplits: number;
    }): void {
        const existing = this.refusedUnitContinuities.find(r => r.unitPos === params.unitPos);
        if (existing) {
            existing.unitEnd = params.unitEnd;
            existing.reason = params.reason;
            existing.revertedInternalSplits = params.revertedInternalSplits;
            return;
        }
        this.refusedUnitContinuities.push({
            unitPos: params.unitPos,
            unitEnd: params.unitEnd,
            reason: params.reason,
            revertedInternalSplits: params.revertedInternalSplits,
            lastResumptionPos: Math.max(params.unitEnd, this.getLastBreakPos()),
            resumptionBreaksCount: 0,
            status: 'pending',
        });
    }

    public getActiveRefusedContinuityForPos(pos: number): RefusedUnitContinuityRecord | null {
        for (let i = this.refusedUnitContinuities.length - 1; i >= 0; i--) {
            const rec = this.refusedUnitContinuities[i];
            if (rec.status === 'pending' && pos >= rec.unitEnd) {
                return rec;
            }
        }
        return null;
    }

    public onBreakIncorporatedAfterRefusal(breakPos: number, caughtUp: boolean): void {
        for (let i = 0; i < this.refusedUnitContinuities.length; i++) {
            const rec = this.refusedUnitContinuities[i];
            if (rec.status === 'pending' && breakPos >= rec.unitEnd) {
                rec.lastResumptionPos = Math.max(rec.lastResumptionPos, breakPos);
                rec.resumptionBreaksCount += 1;
                if (caughtUp) {
                    rec.status = 'catchup_achieved';
                }
            }
        }
    }

    public markRefusedContinuityInsufficient(unitPos: number): void {
        const rec = this.refusedUnitContinuities.find(r => r.unitPos === unitPos);
        if (rec && rec.status === 'pending') {
            rec.status = 'insufficient_boundaries';
        }
    }

    /** Verifica correspondência estrita entre decisões aceitas (`breaks`) e metas/efeitos locais retidos. */
    public assertMetadataCoherence(): void {
        for (const [tablePos, meta] of this.intraparTableBreakMeta.entries()) {
            for (const rec of meta.breaks) {
                if (!this.breaks.some(b => b.pos === rec.pos && b.reasons.includes('table_cell_intrapar_split'))) {
                    throw new Error(`PlanningContext: registro intracelular órfão em tablePos=${tablePos}, pos=${rec.pos}.`);
                }
            }
        }
        for (const [tablePos, meta] of this.intrarowTableMeta.entries()) {
            for (const boundary of meta.boundaries) {
                if (!this.breaks.some(b => b.pos === boundary.anchorPos && b.reasons.includes('table_row_intrapar_split'))) {
                    throw new Error(`PlanningContext: registro intralinha órfão em tablePos=${tablePos}, anchorPos=${boundary.anchorPos}.`);
                }
            }
            if (meta.rows) {
                for (const [rowPos, rowMeta] of meta.rows.entries()) {
                    for (const boundary of rowMeta.boundaries) {
                        if (!this.breaks.some(b => b.pos === boundary.anchorPos && b.reasons.includes('table_row_intrapar_split'))) {
                            throw new Error(`PlanningContext: registro intralinha órfão em tablePos=${tablePos}, rowPos=${rowPos}, anchorPos=${boundary.anchorPos}.`);
                        }
                    }
                }
            }
        }
    }
}

