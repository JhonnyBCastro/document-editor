const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert');
const puppeteer = require('puppeteer');
const { createServer } = require('vite');

const EXPECTED_CUSTODIED_SHA256 = 'a09de7ef83cfe5741a15e0f891885c78f494da6c95fa38a2a2706c50766d8957';

async function settleDoc(page, doc) {
  return page.evaluate(async (d) => {
    const s = window.__canonE2E;
    s.instance.editor.commands.setContent(d);
    return (await s.whenLayoutStable()) ?? s.getSnapshot();
  }, doc);
}

async function auditCorrespondence(page, opts = {}) {
  return page.evaluate((options) => {
    const s = window.__canonE2E;
    const editor = s.instance.editor;
    const controller = editor.storage.pagination.controller;
    const snap = s.getSnapshot();
    const rowState = controller.getLastRowEvaluationState();
    const pluginState = editor.state.plugins
      .map(p => p.getState(editor.state))
      .find(st => st && st.decorations);
    const decos = pluginState?.decorations?.find?.() || [];
    const structuralDecos = decos.filter(d => d.spec && d.spec.structural);

    const sheets = Array.from(document.querySelectorAll('.document-presentation-sheet')).map((el, idx) => {
      const r = el.getBoundingClientRect();
      return {
        idx,
        usable: {
          top: r.top + 96,
          bottom: r.bottom - 96,
          left: r.left + 96,
          right: r.right - 96,
        },
      };
    });

    const SUBPIXEL_TOL = 0.5;
    const FRAME_TOL = 1.0;
    const evalBox = (box, tol) => {
      let bestSheetIdx = -1;
      let worstDelta = Infinity;
      const matching = [];
      for (const sh of sheets) {
        const dTop = sh.usable.top - box.top;
        const dBottom = box.bottom - sh.usable.bottom;
        const dLeft = sh.usable.left - box.left;
        const dRight = box.right - sh.usable.right;
        const worst = Math.max(dTop, dBottom, dLeft, dRight);
        if (worst <= tol) matching.push(sh.idx);
        if (worst < worstDelta) {
          worstDelta = worst;
          bestSheetIdx = sh.idx;
        }
      }
      return { contained: matching.length === 1, sheetIdx: matching[0] ?? -1, bestSheetIdx, worstDelta };
    };

    const excludeRowIndices = new Set(options.excludeRowIndices || []);
    const pm = document.querySelector('.ProseMirror');
    const walker = document.createTreeWalker(pm, NodeFilter.SHOW_TEXT, {
      acceptNode: n => (n.parentElement?.closest('.page-break-widget, .document-cell-fragment-overlay')
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT),
    });

    let lineCount = 0;
    let outOfBoundsLines = 0;
    let nonExcludedOutOfBoundsLines = 0;
    let maxWorstDelta = -Infinity;
    const trList = Array.from(document.querySelectorAll('.ProseMirror tr'));

    let tn;
    while ((tn = walker.nextNode())) {
      if (!tn.textContent || !tn.textContent.trim()) continue;
      const tr = tn.parentElement?.closest('tr');
      const rIdx = tr ? trList.indexOf(tr) : -1;
      const range = document.createRange();
      range.selectNodeContents(tn);
      for (const rect of Array.from(range.getClientRects())) {
        if (rect.width <= 0.1 || rect.height <= 0.1) continue;
        lineCount++;
        const ev = evalBox(rect, SUBPIXEL_TOL);
        if (ev.worstDelta > maxWorstDelta) maxWorstDelta = ev.worstDelta;
        if (!ev.contained) {
          outOfBoundsLines++;
          if (rIdx === -1 || !excludeRowIndices.has(rIdx)) {
            nonExcludedOutOfBoundsLines++;
          }
        }
      }
    }

    const domIntraparSpacers = document.querySelectorAll('.ProseMirror .page-break-widget[data-intrapar-spacer="true"]').length;
    const domFragmentFrames = document.querySelectorAll('.ProseMirror .document-cell-fragment-frame').length;
    const frameBoxes = Array.from(document.querySelectorAll('.ProseMirror .document-cell-fragment-frame')).map(el => {
      const r = el.getBoundingClientRect();
      return { height: r.height, width: r.width, ev: evalBox(r, FRAME_TOL) };
    });
    const outOfBoundsOverlays = frameBoxes.filter(o => o.width > 0 && o.height > 0 && !o.ev.contained).length;

    const structuralMatchesBreaks =
      structuralDecos.length === snap.breaks.length &&
      structuralDecos.every((d, i) => d.from === snap.breaks[i].pos && Math.abs(d.spec.effectiveDisplacement - snap.breaks[i].effectiveDisplacement) < 0.01);

    return {
      pagesCount: snap.pages.length,
      sheetsCount: sheets.length,
      breaks: snap.breaks.map(b => ({
        pos: b.pos,
        disp: Number(b.effectiveDisplacement.toFixed(2)),
        origin: b.origin,
        renderer: b.renderer,
        reasons: b.reasons,
      })),
      diagnostics: snap.diagnostics,
      structuralMatchesBreaks,
      domIntraparSpacers,
      domFragmentFrames,
      outOfBoundsOverlays,
      lineCount,
      outOfBoundsLines,
      nonExcludedOutOfBoundsLines,
      maxWorstDelta: Number.isFinite(maxWorstDelta) ? Number(maxWorstDelta.toFixed(2)) : 0,
      rowState,
    };
  }, opts);
}

(async () => {
  const repoRoot = path.resolve(__dirname, '../..');
  const distEs = path.join(repoRoot, 'dist/pagination.es.js');
  assert(fs.existsSync(distEs), 'dist/pagination.es.js ausente; execute npm run build antes.');

  const specimenPath = path.join(repoRoot, 'tests/fixtures/documento-1797269337692.json');
  const specimenBytes = fs.readFileSync(specimenPath);
  const specimenSha256 = crypto.createHash('sha256').update(specimenBytes).digest('hex');
  assert.strictEqual(
    specimenSha256,
    EXPECTED_CUSTODIED_SHA256,
    `SHA-256 divergente para exemplar custodiado: esperado=${EXPECTED_CUSTODIED_SHA256}, obtido=${specimenSha256}`
  );
  const custodiedDoc = JSON.parse(specimenBytes.toString('utf8'));

  let server;
  let browser;
  const consoleErrors = [];
  const pageErrors = [];
  const summary = {
    specimenIdentity: {
      path: 'tests/fixtures/documento-1797269337692.json',
      sha256: specimenSha256,
    },
    controls: {},
    integratedCorrespondence: {},
  };

  const makePara = text => ({ type: 'paragraph', content: [{ type: 'text', text }] });
  const makeMultiLinePara = (prefix, lines) => ({
    type: 'paragraph',
    content: [{
      type: 'text',
      text: Array.from({ length: lines }, (_, i) => `${prefix} linha ${i + 1} preenchimento textual uniforme`).join(' '),
    }],
  });

  try {
    server = await createServer({
      root: repoRoot,
      configFile: false,
      server: { port: 0, host: '127.0.0.1' },
    });
    await server.listen();
    const port = server.httpServer.address().port;

    browser = await puppeteer.launch({
      headless: 'new',
      args: ['--no-sandbox', '--disable-setuid-sandbox'],
    });
    const page = await browser.newPage();
    page.setDefaultTimeout(30000);
    await page.setViewport({ width: 1440, height: 1400 });
    page.on('console', m => {
      if (m.type() === 'error' && !m.text().includes('404 (Not Found)')) consoleErrors.push(m.text());
    });
    page.on('pageerror', e => pageErrors.push(e.message));

    await page.goto(`http://127.0.0.1:${port}/tests/e2e/canonical-intrarow-evolution.html`, { waitUntil: 'load' });
    await page.waitForFunction(() => Boolean(window.__canonE2E?.getSnapshot()), { timeout: 25000 });

    // =========================================================================
    // CTRL-1: Contenção com/sem fronteira anterior no ponto de uso + percurso ordinário
    // =========================================================================
    const synthCtrl1Doc = {
      type: 'doc',
      content: [
        ...Array.from({ length: 16 }, (_, i) => makePara(`SYNTH-CTRL-1 prefixo ${i + 1}`)),
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: Array.from({ length: 10 }, (_, k) => makeMultiLinePara(`CTRL1 R0C0-${k + 1}`, 3)) },
                { type: 'tableCell', content: Array.from({ length: 10 }, (_, k) => makeMultiLinePara(`CTRL1 R0C1-${k + 1}`, 3)) },
              ],
            },
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: [makePara('CTRL1 R1C0 contido em folha 2')] },
                { type: 'tableCell', content: [makePara('CTRL1 R1C1 contido em folha 2')] },
              ],
            },
          ],
        },
        makePara('SYNTH-CTRL-1 conteúdo ordinário pós-tabela em folha 2'),
      ],
    };
    const sCtrl1 = await settleDoc(page, synthCtrl1Doc);
    const aCtrl1 = await auditCorrespondence(page);
    const ctrl1Use = await page.evaluate(() => {
      const ed = window.__canonE2E.instance.editor;
      const controller = ed.storage.pagination.controller;
      const coordinator = controller.tabularCoordinator;
      const doc = ed.state.doc;
      let tPos = -1;
      doc.descendants((n, pos) => {
        if (n.type.name === 'table' && tPos === -1) { tPos = pos; return false; }
      });
      const tNode = doc.nodeAt(tPos);
      const r0Pos = tPos + 1;
      const r0Node = tNode.child(0);
      const r0End = r0Pos + r0Node.nodeSize;
      const r1Pos = r0End;
      const r1Node = tNode.child(1);
      const r1End = r1Pos + r1Node.nodeSize;
      const sheets = Array.from(document.querySelectorAll('.document-presentation-sheet'));
      const sh0Bottom = sheets[0].getBoundingClientRect().bottom - 96;
      const sh1Bottom = sheets[1].getBoundingClientRect().bottom - 96;
      const b0 = window.__canonE2E.getSnapshot().breaks.find(
        b => b.pos > r0Pos && b.pos < r0End && b.reasons.includes('table_row_intrapar_split')
      );
      if (!b0) return { error: 'Fronteira k=0 ausente em R0' };

      const targetR0 = { rowIndex: 0, rowPos: r0Pos, rowEnd: r0End, rowNode: r0Node };
      const targetR1 = { rowIndex: 1, rowPos: r1Pos, rowEnd: r1End, rowNode: r1Node };
      const prevMetaR0 = {
        tablePos: tPos,
        tableEnd: tPos + tNode.nodeSize,
        rowPos: r0Pos,
        rowEnd: r0End,
        rowIndex: 0,
        cellCount: 2,
        boundaries: [{
          boundaryIdx: 0,
          anchorPos: b0.pos,
          targetNeutralY: sh0Bottom,
          sheetBottomScreen: sh0Bottom,
          spaceLeft: Math.max(0, b0.effectiveDisplacement - 220),
          disp: b0.effectiveDisplacement,
          perCellSplits: new Map([[0, { pos: b0.pos, overflowTopScreen: sh0Bottom, disp: b0.effectiveDisplacement }]]),
        }],
      };

      const makeAdapter = (targetRow, targetY, prevMeta, lastBreak) => ({
        doc,
        docSize: doc.content.size,
        admittedMarks: new Set(['underline', 'strike']),
        isEligibleFlatSingleCellTable: () => false,
        isEligibleFlatSingleRowMultiCellTable: () => false,
        isEligibleFlatMultiRowMultiCellTable: () => true,
        resolveRowTargetFromCandidate: () => targetRow,
        resolveIntegralTableTransport: () => ({ status: 'none' }),
        resolveCoordinatedIntrarowBreak: (c, ex, tr) =>
          controller.resolveCoordinatedIntrarowBreak(c, targetY, lastBreak, 864, 220, ex, prevMeta, () => 0, tr),
        resolveIntraparCellBreak: () => ({ status: 'none' }),
        findNextAdmissibleTableRowPos: () => null,
        findFirstTableCellPos: () => null,
        isAdmissibleTableRowBreakPos: () => false,
        evaluateBaseTablePolicy: () => ({
          status: 'blocked', code: 'TABLE_INTRAROW_UNSUPPORTED', pos: r0Pos + 2, effectiveDisplacement: 0, reasons: ['row_exceeds_page_height'], renderer: 'table-row-spacer',
        }),
        validatePolicyDecision: () => {},
      });

      // A) Sem fronteira anterior solicitada em R1 (folha 2 contém R1)
      const PlanningCtor = controller.tabularCoordinator.constructor;
      // Usa instancia real de PlanningContext capturada indiretamente via state/controller? Construtor não exportado, então usamos eval em adapter com mock mínimo compatível ou verificamos resolveCoordinatedIntrarowBreak + evaluateOrRevert via controller:
      const outcomeR1 = controller.resolveCoordinatedIntrarowBreak(
        { kind: 'table', exactPos: r1Pos + 2, naturalPos: r1End - 1, targetNeutralY: sh1Bottom, tableNode: tNode, tablePos: tPos, map: { width: 2, height: 2 }, dom: ed.view.nodeDOM(tPos), lastBreakPos: b0.pos },
        sh1Bottom, b0.pos, 864, 220, 0, undefined, () => 0, targetR1
      );
      // B) Após fronteira anterior k=0 em R0
      const outcomeR0After = controller.resolveCoordinatedIntrarowBreak(
        { kind: 'table', exactPos: b0.pos + 2, naturalPos: r0End - 1, targetNeutralY: sh1Bottom, tableNode: tNode, tablePos: tPos, map: { width: 2, height: 2 }, dom: ed.view.nodeDOM(tPos), lastBreakPos: b0.pos },
        sh1Bottom, b0.pos, 864, 220, 1, prevMetaR0, () => 0, targetR0
      );
      return {
        b0Pos: b0.pos,
        outcomeR1,
        outcomeR0After,
        coordinatorHasHelper: typeof coordinator.resolveInitialTableDecision === 'function',
      };
    });
    assert.strictEqual(sCtrl1.diagnostics.length, 0);
    assert.strictEqual(sCtrl1.pages.length, 2);
    assert.strictEqual(sCtrl1.breaks.length, 1);
    assert.strictEqual(aCtrl1.outOfBoundsLines, 0);
    assert.strictEqual(ctrl1Use.outcomeR1.status, 'contained');
    assert.strictEqual(ctrl1Use.outcomeR1.reason, 'no_overflow');
    assert.strictEqual(ctrl1Use.outcomeR0After.status, 'contained');
    assert.strictEqual(ctrl1Use.outcomeR0After.reason, 'remaining_parcels_contained');
    assert.strictEqual(ctrl1Use.outcomeR0After.existingBoundariesCount, 1);
    summary.controls.CTRL_1_CONTAINMENT = {
      kind: 'synthetic',
      ordinaryAdvance: { pages: sCtrl1.pages.length, breaks: sCtrl1.breaks.length, diagnostics: sCtrl1.diagnostics.length, outOfBoundsLines: aCtrl1.outOfBoundsLines },
      withoutPriorBoundary: ctrl1Use.outcomeR1,
      afterPriorBoundary: ctrl1Use.outcomeR0After,
    };

    // =========================================================================
    // CTRL-2: Impedimento conclusivo precoce (Passo 1) + limite excedido com continuidade
    // =========================================================================
    await page.addStyleTag({ content: '#document.early-ctrl-mode .ProseMirror tr:nth-child(2) td:first-child p { min-height: 920px; }' });
    const synthCtrl2EarlyDoc = {
      type: 'doc',
      content: [
        ...Array.from({ length: 14 }, (_, i) => makePara(`SYNTH-CTRL-2-EARLY prefixo ${i + 1}`)),
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: Array.from({ length: 10 }, (_, k) => makeMultiLinePara(`EARLY R0C0-${k + 1}`, 3)) },
                { type: 'tableCell', content: Array.from({ length: 10 }, (_, k) => makeMultiLinePara(`EARLY R0C1-${k + 1}`, 3)) },
              ],
            },
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: [{ type: 'paragraph', content: [] }] },
                { type: 'tableCell', content: [makePara('EARLY R1C1 normal')] },
              ],
            },
          ],
        },
        ...Array.from({ length: 18 }, (_, i) => makePara(`SYNTH-CTRL-2-EARLY pós-recusa parágrafo ${i + 1}`)),
      ],
    };
    await page.evaluate(() => document.getElementById('document').classList.add('early-ctrl-mode'));
    const snapEarly = await settleDoc(page, synthCtrl2EarlyDoc);
    const earlyRes = await page.evaluate((snap) => ({
      snap,
      rowState: window.__canonE2E.instance.editor.storage.pagination.controller.getLastRowEvaluationState(),
    }), snapEarly);
    const aEarly = await auditCorrespondence(page, { excludeRowIndices: [1] });
    await page.evaluate(() => document.getElementById('document').classList.remove('early-ctrl-mode'));
    assert(earlyRes.snap.diagnostics.some(d => d.code === 'TABLE_INTRAROW_UNSUPPORTED'));
    assert(
      earlyRes.rowState.rowEvaluations.some(ev => ev.rowIndex === 1 && ev.conclusion === 'conclusive_impediment' && ev.reason === 'indivisible_unit_exceeds_usable_height'),
      `Esperava motivo explícito indivisible_unit_exceeds_usable_height: ${JSON.stringify(earlyRes.rowState.rowEvaluations)}`
    );
    assert(earlyRes.rowState.refusedUnitContinuities.some(r => r.status === 'catchup_achieved'));
    assert.strictEqual(aEarly.nonExcludedOutOfBoundsLines, 0);

    summary.controls.CTRL_2_CONCLUSIVE_IMPEDIMENT = {
      kind: 'synthetic',
      earlyTermination: {
        diagnostics: earlyRes.snap.diagnostics.map(d => ({ code: d.code, pos: d.pos, message: d.message })),
        ground: earlyRes.rowState.rowEvaluations.find(ev => ev.rowIndex === 1),
        refusedUnitContinuities: earlyRes.rowState.refusedUnitContinuities,
        nonExcludedOutOfBoundsLines: aEarly.nonExcludedOutOfBoundsLines,
      },
    };

    // =========================================================================
    // CTRL-3: Inconclusão integrada + retomada após restauração
    // =========================================================================
    const synthCtrl3Doc = {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: [makePara('CTRL3 R0C0 cabe na folha 1')] },
                { type: 'tableCell', content: [makePara('CTRL3 R0C1 cabe na folha 1')] },
              ],
            },
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: Array.from({ length: 16 }, (_, k) => makeMultiLinePara(`CTRL3 R1C0-${k + 1}`, 3)) },
                { type: 'tableCell', content: Array.from({ length: 16 }, (_, k) => makeMultiLinePara(`CTRL3 R1C1-${k + 1}`, 3)) },
              ],
            },
          ],
        },
        makePara('CTRL3 conteúdo posterior'),
      ],
    };
    await settleDoc(page, synthCtrl3Doc);
    const ctrl3Res = await page.evaluate(async () => {
      const ed = window.__canonE2E.instance.editor;
      const controller = ed.storage.pagination.controller;
      const doc = ed.state.doc;
      let tPos = -1;
      doc.descendants((n, pos) => { if (n.type.name === 'table' && tPos === -1) { tPos = pos; return false; } });
      const tNode = doc.nodeAt(tPos);
      const r1Pos = tPos + 1 + tNode.child(0).nodeSize;
      const r1C1Pos = r1Pos + 1 + tNode.child(1).child(0).nodeSize;

      const origNodeDOM = ed.view.nodeDOM.bind(ed.view);
      let hideCell = true;
      ed.view.nodeDOM = (p) => (hideCell && p === r1C1Pos ? null : origNodeDOM(p));
      ed.view.dispatch(ed.state.tr.setMeta('forceLayout', true));
      const snapOpen = await window.__canonE2E.whenLayoutStable();
      const rowStateOpen = controller.getLastRowEvaluationState();

      hideCell = false;
      ed.view.nodeDOM = origNodeDOM;
      ed.view.dispatch(ed.state.tr.setMeta('forceLayout', true));
      const snapRestored = await window.__canonE2E.whenLayoutStable();
      const rowStateRestored = controller.getLastRowEvaluationState();
      return { snapOpen, rowStateOpen, snapRestored, rowStateRestored, r1Pos };
    });
    assert(ctrl3Res.snapOpen.diagnostics.some(d => d.code === 'ROW_EVALUATION_INCONCLUSIVE'));
    assert.strictEqual(ctrl3Res.snapOpen.diagnostics.some(d => d.code === 'TABLE_INTRAROW_UNSUPPORTED'), false);
    assert(ctrl3Res.rowStateOpen.openRowEvaluations.some(o => o.rowPos === ctrl3Res.r1Pos && o.reason === 'unavailable_cell_dom'));
    assert.strictEqual(ctrl3Res.rowStateOpen.refusedUnitContinuities.length, 0);
    assert.strictEqual(ctrl3Res.rowStateOpen.blockedRegions.length, 0);
    assert.strictEqual(ctrl3Res.snapOpen.breaks.filter(b => b.pos > ctrl3Res.r1Pos).length, 0);
    assert.strictEqual(ctrl3Res.snapRestored.diagnostics.length, 0);
    assert.strictEqual(ctrl3Res.rowStateRestored.openRowEvaluations.length, 0);
    assert(ctrl3Res.snapRestored.breaks.some(b => b.pos > ctrl3Res.r1Pos));
    summary.controls.CTRL_3_INCONCLUSIVE_AND_RESUME = {
      kind: 'synthetic',
      openDiagnostics: ctrl3Res.snapOpen.diagnostics,
      openBreaksCount: ctrl3Res.snapOpen.breaks.length,
      openRowEvaluations: ctrl3Res.rowStateOpen.openRowEvaluations,
      refusedWhileOpen: ctrl3Res.rowStateOpen.refusedUnitContinuities.length,
      blockedWhileOpen: ctrl3Res.rowStateOpen.blockedRegions.length,
      restoredDiagnostics: ctrl3Res.snapRestored.diagnostics.length,
      restoredBreaks: ctrl3Res.snapRestored.breaks.length,
      restoredOpenRows: ctrl3Res.rowStateRestored.openRowEvaluations.length,
    };

    // =========================================================================
    // CTRL-4: Altura estimada > usableHeight em R1 com geometria celular insuficiente
    // =========================================================================
    const ctrl4Res = await page.evaluate(async () => {
      const ed = window.__canonE2E.instance.editor;
      const controller = ed.storage.pagination.controller;
      const doc = ed.state.doc;
      let tPos = -1;
      doc.descendants((n, pos) => { if (n.type.name === 'table' && tPos === -1) { tPos = pos; return false; } });
      const tNode = doc.nodeAt(tPos);
      const r1Pos = tPos + 1 + tNode.child(0).nodeSize;
      const r1C1P0Pos = r1Pos + 1 + tNode.child(1).child(0).nodeSize + 1;

      // R1 já excede usableHeight (> 900px) por conteúdo, mas um parágrafo de R1C1 fica indisponível (display:none) ->
      // altura total estimada excede área útil, mas admissibilidade da fragmentação permanece indeterminada!
      const pEl = ed.view.nodeDOM(r1C1P0Pos);
      if (pEl) pEl.style.display = 'none';
      const origNodeDOM = ed.view.nodeDOM.bind(ed.view);
      ed.view.nodeDOM = (p) => (p === r1C1P0Pos ? null : origNodeDOM(p));
      ed.view.dispatch(ed.state.tr.setMeta('forceLayout', true));
      const snapH = await window.__canonE2E.whenLayoutStable();
      const rowStateH = controller.getLastRowEvaluationState();
      ed.view.nodeDOM = origNodeDOM;
      if (pEl) pEl.style.display = '';
      return { snapH, rowStateH, r1Pos };
    });
    assert(ctrl4Res.snapH.diagnostics.some(d => d.code === 'ROW_EVALUATION_INCONCLUSIVE'));
    assert.strictEqual(ctrl4Res.snapH.diagnostics.some(d => d.code === 'TABLE_INTRAROW_UNSUPPORTED'), false);
    const openCtrl4 = ctrl4Res.rowStateH.openRowEvaluations.find(o => o.rowPos === ctrl4Res.r1Pos);
    assert(openCtrl4 && openCtrl4.exceedsUsableHeight === true && openCtrl4.estimatedRowHeight > 864, `Esperava preservação da estimativa H>U: ${JSON.stringify(openCtrl4)}`);
    assert.strictEqual(ctrl4Res.rowStateH.refusedUnitContinuities.length, 0);
    summary.controls.CTRL_4_HEIGHT_ESTIMATE_INSUFFICIENT_GEOM = {
      kind: 'synthetic',
      openRowEvaluation: openCtrl4,
      diagnostics: ctrl4Res.snapH.diagnostics,
      refusedUnitContinuities: ctrl4Res.rowStateH.refusedUnitContinuities.length,
    };

    // =========================================================================
    // CONFERÊNCIA INTEGRADA — 1×N favorável, M×N 4 fronteiras e Exemplar Custodiado
    // =========================================================================
    const synthFav1x2 = {
      type: 'doc',
      content: [
        ...Array.from({ length: 18 }, (_, i) => makePara(`SYNTH-FAV-1x2 pre ${i + 1}`)),
        {
          type: 'table',
          content: [{
            type: 'tableRow',
            content: [
              { type: 'tableCell', content: Array.from({ length: 18 }, (_, k) => makeMultiLinePara(`FAV1x2 C0-${k + 1}`, 3)) },
              { type: 'tableCell', content: Array.from({ length: 14 }, (_, k) => makeMultiLinePara(`FAV1x2 C1-${k + 1}`, 3)) },
            ],
          }],
        },
        makePara('SYNTH-FAV-1x2 pós'),
      ],
    };
    const sFav1x2 = await settleDoc(page, synthFav1x2);
    const aFav1x2 = await auditCorrespondence(page);
    assert.strictEqual(sFav1x2.diagnostics.length, 0);
    assert.strictEqual(sFav1x2.pages.length, sFav1x2.breaks.length + 1);
    assert.strictEqual(aFav1x2.structuralMatchesBreaks, true);
    assert.strictEqual(aFav1x2.outOfBoundsLines, 0);
    assert.strictEqual(aFav1x2.outOfBoundsOverlays, 0);
    summary.integratedCorrespondence.SYNTH_FAV_1x2 = {
      kind: 'synthetic',
      pages: aFav1x2.pagesCount,
      breaks: aFav1x2.breaks.length,
      structuralMatchesBreaks: aFav1x2.structuralMatchesBreaks,
      domIntraparSpacers: aFav1x2.domIntraparSpacers,
      domFragmentFrames: aFav1x2.domFragmentFrames,
      outOfBoundsLines: aFav1x2.outOfBoundsLines,
      outOfBoundsOverlays: aFav1x2.outOfBoundsOverlays,
    };

    const synthFavMxN = {
      type: 'doc',
      content: [
        ...Array.from({ length: 14 }, (_, i) => makePara(`SYNTH-FAV-MxN pre ${i + 1}`)),
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: Array.from({ length: 15 }, (_, k) => makeMultiLinePara(`FAVMxN R0C0-${k + 1}`, 3)) },
                { type: 'tableCell', content: Array.from({ length: 10 }, (_, k) => makeMultiLinePara(`FAVMxN R0C1-${k + 1}`, 3)) },
              ],
            },
            {
              type: 'tableRow',
              content: [
                { type: 'tableCell', content: Array.from({ length: 15 }, (_, k) => makeMultiLinePara(`FAVMxN R1C0-${k + 1}`, 3)) },
                { type: 'tableCell', content: Array.from({ length: 10 }, (_, k) => makeMultiLinePara(`FAVMxN R1C1-${k + 1}`, 3)) },
              ],
            },
          ],
        },
        makePara('SYNTH-FAV-MxN pós'),
      ],
    };
    const sFavMxN = await settleDoc(page, synthFavMxN);
    const aFavMxN = await auditCorrespondence(page);
    assert.strictEqual(sFavMxN.diagnostics.length, 0);
    assert.strictEqual(sFavMxN.pages.length, sFavMxN.breaks.length + 1);
    assert.strictEqual(aFavMxN.structuralMatchesBreaks, true);
    assert.strictEqual(aFavMxN.outOfBoundsLines, 0);
    assert.strictEqual(aFavMxN.outOfBoundsOverlays, 0);
    summary.integratedCorrespondence.SYNTH_FAV_MxN = {
      kind: 'synthetic',
      pages: aFavMxN.pagesCount,
      breaks: aFavMxN.breaks.length,
      intrarowBreaks: aFavMxN.breaks.filter(b => b.reasons.includes('table_row_intrapar_split')).length,
      structuralMatchesBreaks: aFavMxN.structuralMatchesBreaks,
      domIntraparSpacers: aFavMxN.domIntraparSpacers,
      domFragmentFrames: aFavMxN.domFragmentFrames,
      outOfBoundsLines: aFavMxN.outOfBoundsLines,
      outOfBoundsOverlays: aFavMxN.outOfBoundsOverlays,
    };

    await page.addStyleTag({
      content: '.ProseMirror { font-family: Arial, Helvetica, sans-serif; font-size: 14px; line-height: 1.5; } .ProseMirror td, .ProseMirror th { padding: 6px 10px; font-size: 14px; line-height: 1.5; }',
    });
    const sCustodied = await settleDoc(page, custodiedDoc);
    const aCustodied = await auditCorrespondence(page);
    assert.strictEqual(sCustodied.diagnostics.length, 0);
    assert.strictEqual(sCustodied.pages.length, sCustodied.breaks.length + 1);
    assert.strictEqual(aCustodied.structuralMatchesBreaks, true);
    assert.strictEqual(aCustodied.outOfBoundsLines, 0);
    summary.integratedCorrespondence.CUSTODIED_1797269337692 = {
      kind: 'custodied_specimen',
      sha256: specimenSha256,
      pages: aCustodied.pagesCount,
      breaks: aCustodied.breaks.length,
      structuralMatchesBreaks: aCustodied.structuralMatchesBreaks,
      lineCount: aCustodied.lineCount,
      outOfBoundsLines: aCustodied.outOfBoundsLines,
      diagnostics: aCustodied.diagnostics.length,
    };

    assert.strictEqual(consoleErrors.length, 0, `Console errors: ${JSON.stringify(consoleErrors)}`);
    assert.strictEqual(pageErrors.length, 0, `Page errors: ${JSON.stringify(pageErrors)}`);

    console.log('ROW_COORD_CONSOLIDATE_E2E_OK');
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    if (browser) await browser.close();
    if (server) await server.close();
  }
})();

