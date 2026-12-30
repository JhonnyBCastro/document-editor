import { describe, it, expect } from 'vitest';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import {
    buildDecorationsWithConservedReuse,
    computeDirtyMinPosSinceSeq,
    computeFullLayoutSignature,
    computePageStyleSignature,
    resolveUpperProtectedBlockBounds,
    selectValidPrefixCheckpoint,
    type PrefixCheckpoint,
    type SettledPrefixStore,
} from '../../src/prefix-checkpoint';
import type { BreakDecision, LayoutConfig } from '../../src/types';

const baseLayout: LayoutConfig = {
    page: {
        width: 816,
        height: 1056,
        marginTop: 96,
        marginRight: 96,
        marginBottom: 96,
        marginLeft: 96,
        pageGap: 28,
    },
    policies: {
        keepWithNext: true,
        widowOrphan: true,
        minLinesBeforeBreak: 2,
        minLinesAfterBreak: 2,
        keepWithNextMinLines: 2,
    },
    runningContent: {
        header: { enabled: false, text: '', align: 'center' },
        footer: { enabled: true, text: 'Página {page} de {total}', align: 'right' },
        differentFirstPage: false,
    },
};

function makeTestEditor(count: number) {
    const content = Array.from({ length: count }, (_, i) => ({
        type: 'paragraph',
        content: [{ type: 'text', text: `Paragrafo ${i}: conteudo de teste continuo.` }],
    }));
    const el = document.createElement('div');
    return new Editor({
        element: el,
        extensions: [StarterKit],
        content: { type: 'doc', content },
    });
}

describe('ICA-01 — Prefix Checkpoint & Conserved Decoration Reuse', () => {
    it('certifies deepest checkpoint strictly before edited block and refuses edits inside protected interval', () => {
        const editor = makeTestEditor(10);
        const settledDoc = editor.state.doc;

        const b0: BreakDecision = {
            status: 'accepted',
            pos: 40,
            effectiveDisplacement: 265,
            origin: 'automatic',
            renderer: 'linear-widget',
            reasons: ['orphan_prevention'],
        };
        // Max touched pos inside block 2 -> protected interval covers block 2 completely
        let blk1After = 0;
        let blk2After = 0;
        settledDoc.forEach((n, off, idx) => {
            if (idx === 1) blk1After = off + n.nodeSize;
            if (idx === 2) blk2After = off + n.nodeSize;
        });
        const bounds0 = resolveUpperProtectedBlockBounds(settledDoc, blk2After - 2);
        expect(bounds0.prefixBlocksEndChildIdx).toBe(2);
        expect(bounds0.protectedUpperBound).toBe(blk2After);

        const cp0: PrefixCheckpoint = {
            breakIndex: 0,
            decision: b0,
            nextScanPos: 41,
            targetOffsetFromStartY: 864,
            protectedUpperBound: bounds0.protectedUpperBound,
            prefixBlocksEndChildIdx: bounds0.prefixBlocksEndChildIdx,
            prefixBreaks: [b0],
        };

        const store: SettledPrefixStore = {
            settledDoc,
            docSize: settledDoc.content.size,
            settledEditSeq: 1,
            fullLayoutSignature: computeFullLayoutSignature(baseLayout, 'composed'),
            pageStyleSignature: computePageStyleSignature(baseLayout, 'composed'),
            editorWidth: 816,
            fontsStatus: 'loaded',
            fontsCount: 0,
            dpr: 1,
            checkpoints: [cp0],
        };

        const currentStructural = [{
            from: 40,
            to: 40,
            spec: {
                structural: true,
                effectiveDisplacement: 265,
                origin: 'automatic',
                renderer: 'linear-widget',
                reasons: ['orphan_prevention'],
            },
        }];

        // Case 1: Edit strictly after protectedUpperBound (in block 8) -> certified
        let blk8End = 0;
        settledDoc.forEach((n, off, idx) => {
            if (idx === 8) blk8End = off + 1 + n.content.size;
        });
        const trBeyond = editor.state.tr.insertText('X', blk8End);
        const selBeyond = selectValidPrefixCheckpoint({
            store,
            doc: trBeyond.doc,
            changeInfo: {
                docChanged: true,
                settingsChanged: false,
                docEditSeq: 2,
                oldestRetainedSeq: 2,
                txTrail: [{ seq: 2, minNew: blk8End, mapping: trBeyond.mapping }],
            },
            fullLayoutSignature: store.fullLayoutSignature,
            editorWidth: 816,
            fontsStatus: 'loaded',
            fontsCount: 0,
            dpr: 1,
            currentStructural,
            externalStyleDrift: false,
        });
        expect(selBeyond.checkpoint?.breakIndex).toBe(0);
        expect(selBeyond.minDirtyPos).toBe(blk8End);

        // Case 2: Edit inside protected block 2 -> refused
        const trInside = editor.state.tr.insertText('X', blk1After + 3);
        const selInside = selectValidPrefixCheckpoint({
            store,
            doc: trInside.doc,
            changeInfo: {
                docChanged: true,
                settingsChanged: false,
                docEditSeq: 2,
                oldestRetainedSeq: 2,
                txTrail: [{ seq: 2, minNew: blk1After + 3, mapping: trInside.mapping }],
            },
            fullLayoutSignature: store.fullLayoutSignature,
            editorWidth: 816,
            fontsStatus: 'loaded',
            fontsCount: 0,
            dpr: 1,
            currentStructural,
            externalStyleDrift: false,
        });
        expect(selInside.checkpoint).toBeNull();
        expect(selInside.reason).toBe('no_eligible_checkpoint_before_edit');

        // Case 3: Composition or external style drift -> refused
        const selWidth = selectValidPrefixCheckpoint({
            store,
            doc: trBeyond.doc,
            changeInfo: {
                docChanged: true,
                settingsChanged: false,
                docEditSeq: 2,
                oldestRetainedSeq: 2,
                txTrail: [{ seq: 2, minNew: blk8End, mapping: trBeyond.mapping }],
            },
            fullLayoutSignature: store.fullLayoutSignature,
            editorWidth: 900,
            fontsStatus: 'loaded',
            fontsCount: 0,
            dpr: 1,
            currentStructural,
            externalStyleDrift: false,
        });
        expect(selWidth.checkpoint).toBeNull();
        expect(selWidth.reason).toBe('editor_width_changed');

        const selDrift = selectValidPrefixCheckpoint({
            store,
            doc: trBeyond.doc,
            changeInfo: {
                docChanged: true,
                settingsChanged: false,
                docEditSeq: 2,
                oldestRetainedSeq: 2,
                txTrail: [{ seq: 2, minNew: blk8End, mapping: trBeyond.mapping }],
            },
            fullLayoutSignature: store.fullLayoutSignature,
            editorWidth: 816,
            fontsStatus: 'loaded',
            fontsCount: 0,
            dpr: 1,
            currentStructural,
            externalStyleDrift: true,
        });
        expect(selDrift.checkpoint).toBeNull();
        expect(selDrift.reason).toBe('external_style_or_dom_drift');

        editor.destroy();
    });

    it('tracks minDirtyPos conservatively across chained edits and invalidates on trail overflow', () => {
        const editor = makeTestEditor(4);
        const tr1 = editor.state.tr.insertText('X', 80);
        const minOk = computeDirtyMinPosSinceSeq(1, {
            docChanged: true,
            settingsChanged: false,
            docEditSeq: 2,
            oldestRetainedSeq: 2,
            txTrail: [{ seq: 2, minNew: 80, mapping: tr1.mapping }],
        });
        expect(minOk).toBe(80);

        const minOverflow = computeDirtyMinPosSinceSeq(1, {
            docChanged: true,
            settingsChanged: false,
            docEditSeq: 40,
            oldestRetainedSeq: 9,
            txTrail: [],
        });
        expect(minOverflow).toBeNull();
        editor.destroy();
    });

    it('reuses identical linear decoration instances and rebuilds changed suffix entries', () => {
        const b0: BreakDecision = {
            status: 'accepted',
            pos: 100,
            effectiveDisplacement: 265,
            origin: 'automatic',
            renderer: 'linear-widget',
            reasons: ['orphan_prevention'],
        };
        const b1Old: BreakDecision = {
            status: 'accepted',
            pos: 300,
            effectiveDisplacement: 265,
            origin: 'automatic',
            renderer: 'linear-widget',
            reasons: ['orphan_prevention'],
        };
        const b1New: BreakDecision = {
            status: 'accepted',
            pos: 280,
            effectiveDisplacement: 277,
            origin: 'automatic',
            renderer: 'linear-widget',
            reasons: ['widow_prevention'],
        };
        const existingDeco0 = {
            from: 100,
            to: 100,
            spec: { structural: true, effectiveDisplacement: 265, origin: 'automatic', renderer: 'linear-widget', reasons: ['orphan_prevention'] },
        } as any;
        const existingDeco1 = {
            from: 300,
            to: 300,
            spec: { structural: true, effectiveDisplacement: 265, origin: 'automatic', renderer: 'linear-widget', reasons: ['orphan_prevention'] },
        } as any;

        const out = buildDecorationsWithConservedReuse({
            breaks: [b0, b1New],
            currentStructural: [existingDeco0, existingDeco1],
            reuseAllowed: true,
            createForBreak: (b) => [{ from: b.pos, to: b.pos, spec: { rebuilt: true } } as any],
        });
        expect(out.reusedCount).toBe(1);
        expect(out.rebuiltCount).toBe(1);
        expect(out.decorations[0]).toBe(existingDeco0);
        expect((out.decorations[1] as any).spec.rebuilt).toBe(true);
        void b1Old;
    });
});

