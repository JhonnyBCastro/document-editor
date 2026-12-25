const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const puppeteer = require('puppeteer');
const { createServer } = require('vite');

const makeParas = (prefix, count) =>
  Array.from({ length: count }, (_, i) => ({
    type: 'paragraph',
    content: [{ type: 'text', text: `${prefix}-${String(i + 1).padStart(3, '0')} texto simples tabular M×1 contínuo para verificação física.` }],
  }));

const makeLongSinglePara = (prefix, segCount) => ([{
  type: 'paragraph',
  content: [{
    type: 'text',
    text: Array.from({ length: segCount }, (_, i) =>
      `${prefix}-${String(i + 1).padStart(3, '0')} segmento contínuo sem quebra manual para verificação intraparágrafo M×1.`
    ).join(' '),
  }],
}]);

const makeSegs = (prefix, start, count, suffix) =>
  Array.from({ length: count }, (_, i) => `${prefix}-${String(start + i).padStart(3, '0')} ${suffix}`).join(' ');

const build3x1 = (r0Paras, r1Paras, r2Paras = 3) => ({
  type: 'doc',
  content: [
    {
      type: 'table',
      content: [
        { type: 'tableRow', content: [{ type: 'tableCell', content: r0Paras }] },
        { type: 'tableRow', content: [{ type: 'tableCell', content: r1Paras }] },
        { type: 'tableRow', content: [{ type: 'tableCell', content: makeParas('R2C0', r2Paras) }] },
      ],
    },
    { type: 'paragraph', content: [{ type: 'text', text: 'Parágrafo posterior 1 após tabela 3×1.' }] },
    { type: 'paragraph', content: [{ type: 'text', text: 'Parágrafo posterior 2 após tabela 3×1.' }] },
  ],
});

async function audit3x1(page, label, doc) {
  return page.evaluate(async ({ label, d }) => {
    const TOL = 0.5;
    const BORDER_TOL = 1.0;
    const s = window.__canonE2E;
    s.instance.editor.commands.setContent(d);
    const snap = (await s.whenLayoutStable()) ?? s.getSnapshot();
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

    const ctrl = s.instance.editor.storage.pagination.controller;
    const rowEval = ctrl.getLastRowEvaluationState();
    const expectedDoc = s.instance.editor.schema.nodeFromJSON(d);
    const docEqual =
      s.instance.editor.state.doc.eq(expectedDoc) &&
      JSON.stringify(expectedDoc.toJSON()) === JSON.stringify(s.instance.editor.getJSON());

    const sheets = Array.from(document.querySelectorAll('.document-presentation-sheet')).map((sh, idx) => {
      const r = sh.getBoundingClientRect();
      return {
        idx,
        usable: {
          left: Number((r.left + 96).toFixed(2)),
          right: Number((r.right - 96).toFixed(2)),
          top: Number((r.top + 96).toFixed(2)),
          bottom: Number((r.bottom - 96).toFixed(2)),
        },
      };
    });

    const evalSheets = (box, tol) => {
      const hits = [];
      let bestDelta = Infinity;
      let bestSheet = -1;
      for (const sh of sheets) {
        const worst = Math.max(
          sh.usable.top - box.top,
          box.bottom - sh.usable.bottom,
          sh.usable.left - box.left,
          box.right - sh.usable.right
        );
        if (worst <= tol) hits.push(sh.idx);
        if (worst < bestDelta) { bestDelta = worst; bestSheet = sh.idx; }
      }
      return { singleSheet: hits.length === 1, sheetIdx: hits.length === 1 ? hits[0] : bestSheet };
    };
    const insideBox = (a, b, tol) => a.top >= b.top - tol && a.bottom <= b.bottom + tol && a.left >= b.left - tol && a.right <= b.right + tol;

    let outOfBoundsLines = 0, textToFrameMismatches = 0, frameOutOfBounds = 0, postTableOutOfBounds = 0;
    const postTable = [];
    const pm = document.querySelector('.ProseMirror');
    const firstTable = pm?.querySelector('table');
    if (pm) {
      for (const ch of Array.from(pm.children)) {
        if (ch.tagName === 'P') {
          const isAfter = firstTable ? Boolean(firstTable.compareDocumentPosition(ch) & Node.DOCUMENT_POSITION_FOLLOWING) : false;
          const w = document.createTreeWalker(ch, NodeFilter.SHOW_TEXT);
          let tn;
          while ((tn = w.nextNode())) {
            if (tn.parentElement?.closest('.page-break-widget')) continue;
            if (!tn.textContent?.trim()) continue;
            const r = document.createRange();
            r.selectNodeContents(tn);
            for (const lr of Array.from(r.getClientRects())) {
              if (lr.width <= 0.1 || lr.height <= 0.1) continue;
              const es = evalSheets(lr, TOL);
              if (!es.singleSheet) {
                outOfBoundsLines++;
                if (isAfter) postTableOutOfBounds++;
              }
              if (isAfter) postTable.push({ sheetIdx: es.sheetIdx, top: Number(lr.top.toFixed(2)), bottom: Number(lr.bottom.toFixed(2)) });
            }
          }
        }
      }
    }

    const trs = Array.from(document.querySelectorAll('.ProseMirror table > tbody > tr, .ProseMirror table > tr'));
    const pmDoc = s.instance.editor.state.doc;
    const tableDocNode = pmDoc.firstChild;
    const r1RowNode = tableDocNode?.childCount > 1 ? tableDocNode.child(1) : null;
    const r1CellNode = r1RowNode?.childCount > 0 ? r1RowNode.child(0) : null;
    const r1ParaNode = r1CellNode?.firstChild ?? null;
    let r1CellStart = null;
    if (tableDocNode && r1RowNode && r1CellNode) {
      r1CellStart = 1 + tableDocNode.child(0).nodeSize + 1 + 1;
    }
    const r1DocInspection = r1CellNode ? {
      cellChildCount: r1CellNode.childCount,
      firstChildType: r1ParaNode?.type?.name ?? null,
      paraTextLength: r1ParaNode?.textContent?.length ?? 0,
      paraContentSize: r1ParaNode?.content?.size ?? 0,
      hasHardBreak: (() => {
        let found = false;
        r1CellNode.descendants(n => { if (n.type.name === 'hardBreak') found = true; });
        return found;
      })(),
      breaksResolved: snap.breaks.map(b => {
        const res = pmDoc.resolve(b.pos);
        const insideR1SinglePara = Boolean(
          r1CellNode.childCount === 1 &&
          r1ParaNode &&
          res.parent === r1ParaNode &&
          res.parentOffset > 0 &&
          res.parentOffset < r1ParaNode.content.size
        );
        const textBefore = res.parent.textBetween(0, res.parentOffset);
        const textAfter = res.parent.textBetween(res.parentOffset, res.parent.content.size);
        return {
          pos: b.pos,
          parentType: res.parent.type.name,
          parentOffset: res.parentOffset,
          parentContentSize: res.parent.content.size,
          nodeBeforeType: res.nodeBefore?.type?.name ?? null,
          nodeAfterType: res.nodeAfter?.type?.name ?? null,
          insideR1SinglePara,
          textBeforeLen: textBefore.length,
          textAfterLen: textAfter.length,
          textBeforeTail: textBefore.slice(-28),
          textAfterHead: textAfter.slice(0, 28),
          r1CellStart,
        };
      }),
      brs: (() => {
        const view = s.instance.editor.view;
        const found = [];
        pmDoc.descendants((node, pos) => {
          if (node.type.name === 'hardBreak') {
            const dom = view.nodeDOM(pos);
            const rng = document.createRange();
            if (dom) rng.selectNode(dom);
            const rc = dom ? rng.getClientRects()[0] : null;
            const es = rc ? evalSheets(rc, TOL) : null;
            found.push({
              pos,
              rect: rc ? {
                top: Number(rc.top.toFixed(2)),
                bottom: Number(rc.bottom.toFixed(2)),
                sheetIdx: es.sheetIdx,
                singleSheet: es.singleSheet,
              } : null,
            });
          }
        });
        return found;
      })(),
    } : null;

    const perRow = trs.map((tr, ri) => {
      const tds = Array.from(tr.children).filter(el => el.tagName === 'TD' || el.tagName === 'TH');
      let minTop = Infinity, maxBottom = -Infinity;
      const sheetSet = new Set();
      const cells = tds.map((td, ci) => {
        const tdRect = td.getBoundingClientRect();
        const spacers = Array.from(td.querySelectorAll('.page-break-widget')).map(sp => {
          const r = sp.getBoundingClientRect();
          return {
            heightStyle: sp.style.height || null,
            breakPosAttr: sp.getAttribute('data-break-pos') ?? null,
            top: Number(r.top.toFixed(2)),
            bottom: Number(r.bottom.toFixed(2)),
            heightRect: Number(r.height.toFixed(2)),
            insideParagraph: Boolean(sp.closest('p')),
          };
        });
        const frames = Array.from(td.querySelectorAll('.document-cell-fragment-frame')).map(f => {
          const r = f.getBoundingClientRect();
          const es = evalSheets(r, BORDER_TOL);
          const rect = { top: Number(r.top.toFixed(2)), bottom: Number(r.bottom.toFixed(2)), left: Number(r.left.toFixed(2)), right: Number(r.right.toFixed(2)) };
          if (!es.singleSheet || es.sheetIdx < 0 || !insideBox(rect, sheets[es.sheetIdx].usable, BORDER_TOL)) {
            frameOutOfBounds++;
          }
          return { sheetIdx: es.sheetIdx, rect };
        });
        const w = document.createTreeWalker(td, NodeFilter.SHOW_TEXT);
        let tn;
        while ((tn = w.nextNode())) {
          if (tn.parentElement?.closest('.page-break-widget, .document-cell-fragment-overlay')) continue;
          if (!tn.textContent?.trim()) continue;
          const r = document.createRange();
          r.selectNodeContents(tn);
          for (const lr of Array.from(r.getClientRects())) {
            if (lr.width <= 0.1 || lr.height <= 0.1) continue;
            minTop = Math.min(minTop, lr.top);
            maxBottom = Math.max(maxBottom, lr.bottom);
            const es = evalSheets(lr, TOL);
            if (!es.singleSheet) outOfBoundsLines++;
            if (es.sheetIdx >= 0) sheetSet.add(es.sheetIdx);
            if (frames.length > 0) {
              if (frames.filter(fr => insideBox(lr, fr.rect, BORDER_TOL) && fr.sheetIdx === es.sheetIdx).length !== 1) textToFrameMismatches++;
            } else if (!insideBox(lr, tdRect, BORDER_TOL)) {
              textToFrameMismatches++;
            }
          }
        }
        return { ci, framesCount: frames.length, frames, spacersCount: spacers.length, spacers };
      });
      return {
        ri,
        minLineTop: Number.isFinite(minTop) ? Number(minTop.toFixed(2)) : null,
        maxLineBottom: Number.isFinite(maxBottom) ? Number(maxBottom.toFixed(2)) : null,
        sheets: Array.from(sheetSet).sort((a, b) => a - b),
        framesCount: cells[0].framesCount,
        frames: cells[0].frames,
        spacersCount: cells[0].spacersCount,
        spacers: cells[0].spacers,
      };
    });

    let rowOverlapCount = 0;
    for (let r = 1; r < perRow.length; r++) {
      if (perRow[r].minLineTop !== null && perRow[r - 1].maxLineBottom !== null && perRow[r].minLineTop < perRow[r - 1].maxLineBottom - 0.5) {
        rowOverlapCount++;
      }
    }

    return {
      label, docEqual, pages: snap.pages.length, sheets, breaks: snap.breaks, diagnostics: snap.diagnostics,
      rowEval, r1DocInspection, perRow, rowOverlapCount, outOfBoundsLines, textToFrameMismatches, frameOutOfBounds, postTableOutOfBounds, postTable,
    };
  }, { label, d: doc });
}

(async () => {
  const rootDir = path.resolve(__dirname, '../..');
  if (!fs.existsSync(path.join(rootDir, 'dist', 'pagination.es.js'))) {
    throw new Error('Run npm run build before E2E');
  }
  let server, browser;
  try {
    server = await createServer({ root: rootDir, configFile: false, optimizeDeps: { entries: ['tests/e2e/canonical-intrarow-evolution.html'] }, server: { port: 0, host: '127.0.0.1' } });
    await server.listen();
    const port = server.httpServer.address().port;
    browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox', '--disable-setuid-sandbox'] });
    const page = await browser.newPage();
    page.setDefaultTimeout(30000);
    await page.setViewport({ width: 1440, height: 1400 });
    await page.goto(`http://127.0.0.1:${port}/tests/e2e/canonical-intrarow-evolution.html`, { waitUntil: 'load' });
    await page.waitForFunction(() => Boolean(window.__canonE2E?.getSnapshot()), { timeout: 15000 });

    // 1. Principal: R0 cabe na Folha 0 (14 parágrafos), R1 (52 > 864px) fragmenta 0->1, R2 e pós-tabela na Folha 1
    const mainFit = await audit3x1(page, 'MX1_MAIN_FIT_R0_14', build3x1(makeParas('R0C0', 14), makeParas('R1C0', 52)));
    assert.strictEqual(mainFit.docEqual, true);
    assert.strictEqual(mainFit.diagnostics.length, 0);
    assert.strictEqual(mainFit.pages, 2);
    assert.deepStrictEqual(mainFit.breaks[0].reasons, ['table_cell_intrapar_split', 'table_row_intrapar_split']);
    assert.strictEqual(mainFit.perRow[0].framesCount, 0);
    assert.strictEqual(mainFit.perRow[1].framesCount, 2);
    assert.deepStrictEqual(mainFit.perRow[1].sheets, [0, 1]);
    assert.deepStrictEqual(mainFit.perRow[2].sheets, [1]);
    assert.strictEqual(mainFit.outOfBoundsLines, 0);
    assert.strictEqual(mainFit.frameOutOfBounds, 0);
    assert.strictEqual(mainFit.textToFrameMismatches, 0);
    assert.strictEqual(mainFit.postTableOutOfBounds, 0);
    assert.strictEqual(mainFit.rowOverlapCount, 0);

    // 2. Efeito verificável da disposição anterior: mesma R1 (52 parágrafos) com R0=24 agora exige 2 fronteiras (3 páginas)
    const shifted = await audit3x1(page, 'MX1_SHIFTED_PRIOR_FIT_R0_24', build3x1(makeParas('R0C0', 24), makeParas('R1C0', 52)));
    assert.strictEqual(shifted.docEqual, true);
    assert.strictEqual(shifted.diagnostics.length, 0);
    assert.strictEqual(shifted.pages, 3);
    assert.strictEqual(shifted.perRow[1].framesCount, 3);
    assert.deepStrictEqual(shifted.perRow[1].sheets, [0, 1, 2]);
    assert.deepStrictEqual(shifted.perRow[2].sheets, [2]);
    assert.strictEqual(shifted.outOfBoundsLines, 0);
    assert.strictEqual(shifted.frameOutOfBounds, 0);

    // 3. Disposição anterior com split próprio em R0 (0->1) + split em R1 (1->2) + R2 e pós-tabela contidos
    const priorSplit = await audit3x1(page, 'MX1_PRIOR_SPLIT_R0_44', build3x1(makeParas('R0C0', 44), makeParas('R1C0', 50)));
    assert.strictEqual(priorSplit.docEqual, true);
    assert.strictEqual(priorSplit.diagnostics.length, 0);
    assert.strictEqual(priorSplit.pages, 3);
    assert.strictEqual(priorSplit.perRow[0].framesCount, 2);
    assert.strictEqual(priorSplit.perRow[1].framesCount, 2);
    assert.deepStrictEqual(priorSplit.perRow[1].sheets, [1, 2]);
    assert.deepStrictEqual(priorSplit.perRow[2].sheets, [2]);
    assert.strictEqual(priorSplit.outOfBoundsLines, 0);
    assert.strictEqual(priorSplit.frameOutOfBounds, 0);
    assert.strictEqual(priorSplit.postTableOutOfBounds, 0);

    // 4. Contraste complementar: insuficiência localizada em R1 (130 parágrafos > 2 fronteiras) reverte R1 mantendo R0 e continuidade
    const insuff = await audit3x1(page, 'MX1_INSUFF_LOCAL_LIMIT_R1_130', build3x1(makeParas('R0C0', 44), makeParas('R1C0', 130)));
    assert.strictEqual(insuff.docEqual, true);
    const limitDiag = insuff.diagnostics.find(d => d.code === 'TABLE_INTRAROW_UNSUPPORTED');
    assert(limitDiag, 'Esperado diagnóstico TABLE_INTRAROW_UNSUPPORTED no limite de fronteiras');
    assert(!limitDiag.message.includes('1xN'), `Mensagem diagnóstica não deve referenciar 1xN: ${limitDiag.message}`);
    assert(limitDiag.message.includes('Linha excedeu o limite de 2 fronteiras internas'), `Mensagem inesperada: ${limitDiag.message}`);
    assert.strictEqual(insuff.perRow[0].framesCount, 2);
    assert.strictEqual(insuff.perRow[1].framesCount, 0);
    assert.strictEqual(insuff.rowEval.refusedUnitContinuities[0].revertedInternalSplits, 2);
    assert.strictEqual(insuff.rowEval.refusedUnitContinuities[0].status, 'catchup_achieved');
    assert.deepStrictEqual(insuff.perRow[2].sheets, [4]);
    assert.strictEqual(insuff.postTableOutOfBounds, 0);

    // 5a. hardBreak consecutivo (unidade visual vazia) admitido em M×1 plano 3×1 com R0 pertinente
    const hbMain = await audit3x1(page, 'MX1_HARDBREAK_EMPTY_UNIT_MAIN', build3x1(
      makeParas('R0C0', 14),
      [{
        type: 'paragraph',
        content: [
          { type: 'text', text: makeSegs('P', 1, 34, 'prefixo tabular longo M×1 até a unidade visual vazia.') },
          { type: 'hardBreak' },
          { type: 'hardBreak' },
          { type: 'text', text: makeSegs('S', 1, 32, 'sufixo contínuo posterior aos dois hardBreak consecutivos.') },
        ],
      }]
    ));
    assert.strictEqual(hbMain.docEqual, true);
    assert.strictEqual(hbMain.diagnostics.length, 0);
    assert.strictEqual(hbMain.pages, 2);
    assert.strictEqual(hbMain.r1DocInspection.cellChildCount, 1);
    assert.strictEqual(hbMain.r1DocInspection.firstChildType, 'paragraph');
    assert.strictEqual(hbMain.r1DocInspection.hasHardBreak, true);
    assert.strictEqual(hbMain.r1DocInspection.brs.length, 2);
    assert.strictEqual(hbMain.breaks.length, 1);
    const hbBr0 = hbMain.breaks[0];
    const hbBr0Res = hbMain.r1DocInspection.breaksResolved[0];
    const hbRowEval0 = hbMain.rowEval.rowEvaluations[0];
    assert.strictEqual(hbBr0Res.parentType, 'paragraph');
    assert.strictEqual(hbBr0Res.nodeBeforeType, 'hardBreak');
    assert.strictEqual(hbBr0Res.nodeAfterType, 'hardBreak');
    assert.strictEqual(hbBr0.pos, hbMain.r1DocInspection.brs[1].pos);
    assert.deepStrictEqual(hbBr0.reasons, ['table_cell_intrapar_split', 'table_row_intrapar_split']);
    assert.strictEqual(hbRowEval0.outcome.status, 'accepted');
    assert.strictEqual(hbRowEval0.outcome.decision.pos, hbBr0.pos);
    assert.strictEqual(hbRowEval0.outcome.boundaryRecord.anchorPos, hbBr0.pos);
    assert.strictEqual(hbMain.r1DocInspection.brs[0].rect.sheetIdx, 0);
    assert.strictEqual(hbMain.r1DocInspection.brs[0].rect.singleSheet, true);
    assert.strictEqual(hbMain.r1DocInspection.brs[1].rect.sheetIdx, 1);
    assert.strictEqual(hbMain.r1DocInspection.brs[1].rect.singleSheet, true);
    assert.strictEqual(hbMain.perRow[0].framesCount, 0);
    assert.strictEqual(hbMain.perRow[1].framesCount, 2);
    assert.deepStrictEqual(hbMain.perRow[1].sheets, [0, 1]);
    assert.strictEqual(hbMain.perRow[1].spacersCount, 1);
    assert.strictEqual(hbMain.perRow[1].spacers[0].insideParagraph, true);
    assert.strictEqual(hbMain.perRow[1].spacers[0].heightRect, hbBr0.effectiveDisplacement);
    assert.deepStrictEqual(hbMain.perRow[2].sheets, [1]);
    assert.strictEqual(hbMain.outOfBoundsLines, 0);
    assert.strictEqual(hbMain.frameOutOfBounds, 0);
    assert.strictEqual(hbMain.textToFrameMismatches, 0);
    assert.strictEqual(hbMain.postTableOutOfBounds, 0);
    assert.strictEqual(hbMain.rowOverlapCount, 0);

    // 5b. Contraste complementar: insuficiência localizada em R1 com hardBreak reverte apenas R1 preservando R0 e continuidade
    const hbInsuff = await audit3x1(page, 'MX1_HARDBREAK_INSUFF_CONTRAST', build3x1(
      makeParas('R0C0', 44),
      [{
        type: 'paragraph',
        content: [
          { type: 'text', text: makeSegs('P', 1, 36, 'prefixo extenso de contraste em R1.') },
          { type: 'hardBreak' },
          { type: 'hardBreak' },
          { type: 'text', text: makeSegs('S', 1, 140, 'sufixo muito longo para exceder o teto de duas fronteiras internas em R1.') },
        ],
      }]
    ));
    assert.strictEqual(hbInsuff.docEqual, true);
    assert(hbInsuff.diagnostics.some(d => d.code === 'TABLE_INTRAROW_UNSUPPORTED' && d.message.includes('Linha excedeu o limite de 2 fronteiras internas')));
    assert.strictEqual(hbInsuff.perRow[0].framesCount, 2);
    assert.strictEqual(hbInsuff.perRow[1].framesCount, 0);
    assert.strictEqual(hbInsuff.rowEval.refusedUnitContinuities[0].revertedInternalSplits, 2);
    assert.strictEqual(hbInsuff.rowEval.refusedUnitContinuities[0].status, 'catchup_achieved');
    assert.deepStrictEqual(hbInsuff.perRow[2].sheets, [4]);
    assert.strictEqual(hbInsuff.postTableOutOfBounds, 0);

    // 6. P-02 Controle funcional estritamente intraparágrafo em R1 (1 único nó paragraph longo, sem hardBreak)
    const singleLongPara = await audit3x1(page, 'MX1_SINGLE_LONG_PARA_INTRAPAR', build3x1(makeParas('R0C0', 14), makeLongSinglePara('R1LP', 48)));
    assert.strictEqual(singleLongPara.docEqual, true);
    assert.strictEqual(singleLongPara.diagnostics.length, 0);
    assert.strictEqual(singleLongPara.r1DocInspection.cellChildCount, 1);
    assert.strictEqual(singleLongPara.r1DocInspection.firstChildType, 'paragraph');
    assert.strictEqual(singleLongPara.r1DocInspection.hasHardBreak, false);
    assert.strictEqual(singleLongPara.breaks.length, 1);
    const br0 = singleLongPara.breaks[0];
    const br0Res = singleLongPara.r1DocInspection.breaksResolved[0];
    const rowEval0 = singleLongPara.rowEval.rowEvaluations[0];
    assert.strictEqual(br0Res.insideR1SinglePara, true, `Quebra não ficou estritamente no interior do único parágrafo de R1: ${JSON.stringify(br0Res)}`);
    assert(br0Res.textBeforeLen > 0 && br0Res.textAfterLen > 0, 'Esperado texto não vazio antes e depois da fronteira intraparágrafo');
    assert.strictEqual(rowEval0.outcome.status, 'accepted');
    assert.strictEqual(rowEval0.outcome.decision.pos, br0.pos);
    assert.strictEqual(rowEval0.outcome.boundaryRecord.anchorPos, br0.pos);
    assert.strictEqual(singleLongPara.perRow[0].framesCount, 0);
    assert.strictEqual(singleLongPara.perRow[1].framesCount, singleLongPara.breaks.length + 1);
    assert.strictEqual(singleLongPara.perRow[1].spacersCount, singleLongPara.breaks.length);
    assert.strictEqual(singleLongPara.perRow[1].spacers[0].insideParagraph, true);
    assert.strictEqual(singleLongPara.perRow[1].spacers[0].heightRect, br0.effectiveDisplacement);
    assert.deepStrictEqual(singleLongPara.perRow[2].sheets, [1]);
    assert.strictEqual(singleLongPara.outOfBoundsLines, 0);
    assert.strictEqual(singleLongPara.frameOutOfBounds, 0);
    assert.strictEqual(singleLongPara.textToFrameMismatches, 0);
    assert.strictEqual(singleLongPara.postTableOutOfBounds, 0);
    assert.strictEqual(singleLongPara.rowOverlapCount, 0);

    console.log('TABLE_MX1_MULTILINE_E2E_PASS', JSON.stringify({
      mainFit: { pages: mainFit.pages, breakPos: mainFit.breaks[0].pos, r1Frames: mainFit.perRow[1].framesCount, frameOutOfBounds: mainFit.frameOutOfBounds },
      shifted: { pages: shifted.pages, breaks: shifted.breaks.map(b => b.pos), r1Frames: shifted.perRow[1].framesCount, frameOutOfBounds: shifted.frameOutOfBounds },
      priorSplit: { pages: priorSplit.pages, breaks: priorSplit.breaks.map(b => b.pos), r0Frames: priorSplit.perRow[0].framesCount, r1Frames: priorSplit.perRow[1].framesCount },
      insuff: { pages: insuff.pages, reverted: insuff.rowEval.refusedUnitContinuities[0].revertedInternalSplits, r0Frames: insuff.perRow[0].framesCount, r1Frames: insuff.perRow[1].framesCount, r2Sheets: insuff.perRow[2].sheets, limitMsg: limitDiag.message },
      hbMain: { pages: hbMain.pages, breakPos: hbBr0.pos, brs: hbMain.r1DocInspection.brs, r1Frames: hbMain.perRow[1].framesCount, r1Spacers: hbMain.perRow[1].spacersCount, frameOutOfBounds: hbMain.frameOutOfBounds, outOfBoundsLines: hbMain.outOfBoundsLines },
      hbInsuff: { pages: hbInsuff.pages, reverted: hbInsuff.rowEval.refusedUnitContinuities[0].revertedInternalSplits, r0Frames: hbInsuff.perRow[0].framesCount, r1Frames: hbInsuff.perRow[1].framesCount, r2Sheets: hbInsuff.perRow[2].sheets, postTableOutOfBounds: hbInsuff.postTableOutOfBounds },
      singleLongPara: {
        pages: singleLongPara.pages,
        sheets: singleLongPara.sheets,
        breaks: singleLongPara.breaks,
        r1DocInspection: singleLongPara.r1DocInspection,
        rowEval: singleLongPara.rowEval,
        perRow: singleLongPara.perRow,
        postTable: singleLongPara.postTable,
        outOfBoundsLines: singleLongPara.outOfBoundsLines,
        frameOutOfBounds: singleLongPara.frameOutOfBounds,
        textToFrameMismatches: singleLongPara.textToFrameMismatches,
        postTableOutOfBounds: singleLongPara.postTableOutOfBounds,
        rowOverlapCount: singleLongPara.rowOverlapCount,
      },
    }, null, 2));
  } finally {
    await browser?.close();
    await server?.close();
  }
})();

