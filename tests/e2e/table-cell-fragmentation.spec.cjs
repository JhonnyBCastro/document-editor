const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');
const puppeteer = require('puppeteer');
const { createServer } = require('vite');

function makeSegs(prefix, a, b, phrase) {
  return Array.from({ length: b - a + 1 }, (_, i) => `${prefix}-Seg-${String(a + i).padStart(2, '0')} ${phrase}`).join(' ');
}

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function extractParagraphTexts(docJson) {
  const td = docJson.content[0].content[0].content[0];
  return td.content.map(p => (p.content ? p.content.map(n => n.text || '').join('') : ''));
}

async function settleDoc(page, doc) {
  return page.evaluate(async (d) => {
    const s = window.__fragSuite;
    s.instance.editor.commands.setContent(d);
    return (await s.whenLayoutStable()) ?? s.getSnapshot();
  }, doc);
}

async function extractDomCellParagraphs(page) {
  return page.evaluate(() => {
    const td = document.querySelector('.ProseMirror td');
    if (!td) return [];
    return Array.from(td.querySelectorAll('p')).map(p => {
      let text = '';
      const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT, {
        acceptNode: n => (n.parentElement?.closest('.page-break-widget, .document-cell-fragment-overlay')
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT),
      });
      let tn;
      while ((tn = walker.nextNode())) text += tn.textContent || '';
      return text;
    });
  });
}

async function auditContainment2D(page) {
  return page.evaluate(() => {
    const SUBPIXEL_TOL = 0.5;
    const BORDER_TOL = 1.5;

    const sheets = Array.from(document.querySelectorAll('.document-presentation-sheet')).map((s, idx) => {
      const r = s.getBoundingClientRect();
      return {
        idx,
        usable: {
          left: r.left + 96,
          right: r.right - 96,
          top: r.top + 96,
          bottom: r.bottom - 96,
        },
      };
    });

    const evalBox = (box, tol) => {
      const matchingSheets = [];
      let worstDelta = Infinity;
      for (const s of sheets) {
        const dTop = s.usable.top - box.top;
        const dBottom = box.bottom - s.usable.bottom;
        const dLeft = s.usable.left - box.left;
        const dRight = box.right - s.usable.right;
        const worst = Math.max(dTop, dBottom, dLeft, dRight);
        if (worst <= tol) matchingSheets.push(s.idx);
        if (worst < worstDelta) worstDelta = worst;
      }
      return { singleSheet: matchingSheets.length === 1, worstDelta };
    };

    const paraEls = Array.from(document.querySelectorAll('.ProseMirror > p, .ProseMirror td p'));
    let lineCount = 0;
    let uncontainedLines = 0;
    let uncontainedBlocks = 0;

    for (const p of paraEls) {
      const hasSplitSpacer = Boolean(p.querySelector('.page-break-widget'));
      const rawRects = [];
      const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT, {
        acceptNode: n => (n.parentElement?.closest('.page-break-widget, .document-cell-fragment-overlay')
          ? NodeFilter.FILTER_REJECT
          : (n.textContent?.length ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT)),
      });
      const range = document.createRange();
      let tn;
      while ((tn = walker.nextNode())) {
        range.selectNodeContents(tn);
        for (const rc of range.getClientRects()) {
          if (rc.height > 0 && rc.width > 0) {
            rawRects.push({ left: rc.left, right: rc.right, top: rc.top, bottom: rc.bottom });
          }
        }
      }
      const visualLines = [];
      for (const rc of rawRects) {
        const midY = (rc.top + rc.bottom) / 2;
        const line = visualLines.find(vl => midY >= vl.top - 1 && midY <= vl.bottom + 1);
        if (line) {
          line.top = Math.min(line.top, rc.top);
          line.bottom = Math.max(line.bottom, rc.bottom);
          line.left = Math.min(line.left, rc.left);
          line.right = Math.max(line.right, rc.right);
        } else {
          visualLines.push({ ...rc });
        }
      }
      for (const vl of visualLines) {
        lineCount++;
        if (!evalBox(vl, SUBPIXEL_TOL).singleSheet) uncontainedLines++;
      }
      if (!hasSplitSpacer) {
        const pr = p.getBoundingClientRect();
        if (pr.height > 0 && pr.width > 0 && !evalBox(pr, SUBPIXEL_TOL).singleSheet) {
          uncontainedBlocks++;
        }
      }
    }

    const frames = Array.from(document.querySelectorAll('.document-cell-fragment-frame')).map(el => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        idx: el.getAttribute('data-fragment-index'),
        bg: cs.backgroundColor,
        borderTop: cs.borderTopStyle,
        borderBottom: cs.borderBottomStyle,
        singleSheet: evalBox(r, BORDER_TOL).singleSheet,
      };
    });

    const emptyParaSheets = Array.from(document.querySelectorAll('.ProseMirror td p'))
      .filter(p => p.textContent === '')
      .map(p => {
        const pr = p.getBoundingClientRect();
        return sheets.findIndex(s => pr.top >= s.usable.top - 0.5 && pr.bottom <= s.usable.bottom + 0.5 && pr.left >= s.usable.left - 0.5 && pr.right <= s.usable.right + 0.5);
      });

    return {
      sheetCount: sheets.length,
      lineCount,
      uncontainedLines,
      uncontainedBlocks,
      frames,
      uncontainedFrames: frames.filter(f => !f.singleSheet).length,
      allFramesTransparent: frames.every(f => f.bg === 'rgba(0, 0, 0, 0)' || f.bg === 'transparent'),
      spacerCount: document.querySelectorAll('[data-intrapar-spacer="true"]').length,
      tdHasFragmentedClass: Array.from(document.querySelectorAll('.ProseMirror td')).some(td => td.classList.contains('document-fragmented-cell')),
      emptyParaSheets,
    };
  });
}

async function run() {
  const root = process.cwd();
  if (!fs.existsSync(path.join(root, 'dist', 'compose', 'index.es.js'))) {
    throw new Error('Artefatos de build ausentes em dist/. Execute "npm run build" antes da suíte funcional.');
  }

  const reqPort = process.env.FRAG_PORT ? Number(process.env.FRAG_PORT) : 0;
  let server;
  try {
    server = await createServer({
      root,
      configFile: false,
      server: { port: reqPort, host: '127.0.0.1', strictPort: reqPort !== 0 },
    });
    await server.listen();
  } catch (err) {
    if (err && err.code === 'EADDRINUSE') {
      throw new Error(`Conflito de porta na porta ${reqPort} ao iniciar o servidor Vite de teste.`);
    }
    throw err;
  }

  const port = server.httpServer.address().port;
  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });
  const consoleErrors = [];
  const pageErrors = [];

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 4600 });
    page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    page.on('pageerror', e => pageErrors.push(e.message));

    await page.goto(`http://127.0.0.1:${port}/tests/e2e/table-cell-fragmentation.html`, { waitUntil: 'networkidle0' });
    await page.waitForFunction(() => Boolean(window.__fragSuite?.getSnapshot()), { timeout: 10000 });

    // 1. Geometria 2D completa (RC-01 deslocamentos precedentes + quebra manual + pós-tabela)
    const docRc01 = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: makeSegs('PrevA', 1, 55, 'gera quebra automatica previa antes da quebra manual.') }] },
        { type: 'pageBreak' },
        { type: 'paragraph', content: [{ type: 'text', text: makeSegs('PrevB', 1, 10, 'ocupa faixa inicial apos quebra manual.') }] },
        {
          type: 'table',
          content: [{
            type: 'tableRow',
            content: [{
              type: 'tableCell',
              attrs: { colspan: 1, rowspan: 1 },
              content: [{ type: 'paragraph', content: [{ type: 'text', text: makeSegs('Cell', 1, 68, 'fragmenta internamente mantendo contencao 2D integral.') }] }],
            }],
          }],
        },
        { type: 'paragraph', content: [{ type: 'text', text: makeSegs('Trail', 1, 5, 'paragrafo posterior acomodado na folha final.') }] },
      ],
    };
    const sRc01 = await settleDoc(page, docRc01);
    const aRc01 = await auditContainment2D(page);
    const firstManual = sRc01.breaks.find(b => b.reasons.includes('manual_page_break'));
    assert(firstManual, 'RC-01: quebra manual prévia esperada');
    assert(sRc01.breaks.some(b => b.origin === 'automatic' && b.pos < firstManual.pos), 'RC-01: quebra automática prévia esperada');
    assert(sRc01.breaks.some(b => b.reasons.includes('table_cell_intrapar_split')), 'RC-01: quebra intracelular esperada');
    assert.strictEqual(aRc01.uncontainedLines, 0, 'RC-01: linhas fora da área útil');
    assert.strictEqual(aRc01.uncontainedBlocks, 0, 'RC-01: blocos inteiros fora da área útil');
    assert.strictEqual(aRc01.uncontainedFrames, 0, 'RC-01: molduras fora da área útil');
    assert.strictEqual(aRc01.allFramesTransparent, true, 'RC-01: molduras devem ser transparentes (B1)');

    // 2. Transporte admissível seguido de fragmentação + manutenção pós-edição
    const docTransportSplit = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: makeSegs('PreTr', 1, 36, 'ocupa até quase a borda inferior cabendo todo antes de T1 sem natural_overflow.') }] },
        {
          type: 'table',
          content: [{
            type: 'tableRow',
            content: [{
              type: 'tableCell',
              attrs: { colspan: 1, rowspan: 1 },
              content: [{ type: 'paragraph', content: [{ type: 'text', text: makeSegs('TrCell', 1, 68, 'transporta inicio da tabela e fragmenta internamente na folha seguinte.') }] }],
            }],
          }],
        },
        { type: 'paragraph', content: [{ type: 'text', text: makeSegs('PostTr', 1, 4, 'conteudo posterior apos tabela transportada.') }] },
      ],
    };
    const sTr = await settleDoc(page, docTransportSplit);
    const aTr = await auditContainment2D(page);
    assert(sTr.breaks.some(b => b.reasons.includes('table_cell_start_transport')), 'CV-01: transporte inicial esperado');
    const trSplit = sTr.breaks.find(b => b.reasons.includes('table_cell_intrapar_split'));
    assert(trSplit, 'CV-01: fragmentação pós-transporte esperada');
    assert.strictEqual(aTr.uncontainedLines, 0, 'CV-01: linhas fora após transporte+split');
    assert.strictEqual(aTr.uncontainedFrames, 0, 'CV-01: molduras fora após transporte+split');

    await page.evaluate(async (posEdit) => {
      window.__fragSuite.instance.editor.chain().focus().insertContentAt(Math.max(10, posEdit - 200), ' INSERCAO EXTRA DINAMICA PARA RECALCULO GEOMETRICO. '.repeat(3)).run();
    }, trSplit.pos);
    const sTrPostEdit = await page.evaluate(() => window.__fragSuite.whenLayoutStable());
    const aTrPostEdit = await auditContainment2D(page);
    const trSplitAfter = sTrPostEdit.breaks.find(b => b.reasons.includes('table_cell_intrapar_split'));
    assert(trSplitAfter && trSplitAfter.pos !== trSplit.pos, 'CV-01: fronteira deve acompanhar edição');
    assert.strictEqual(aTrPostEdit.uncontainedLines, 0, 'CV-01 post-edit: linhas fora da área útil');
    assert.strictEqual(aTrPostEdit.uncontainedFrames, 0, 'CV-01 post-edit: molduras fora da área útil');

    // 3. Interbloco com parágrafo vazio na fronteira
    const docEmptyInterblock = {
      type: 'doc',
      content: [{
        type: 'table',
        content: [{
          type: 'tableRow',
          content: [{
            type: 'tableCell',
            attrs: { colspan: 1, rowspan: 1 },
            content: Array.from({ length: 48 }, (_, i) => ({
              type: 'paragraph',
              content: i === 40 ? [] : [{ type: 'text', text: `L-${String(i + 1).padStart(2, '0')} bloco curto de 1 linha.` }],
            })),
          }],
        }],
      }],
    };
    const sEmptyIb = await settleDoc(page, docEmptyInterblock);
    const aEmptyIb = await auditContainment2D(page);
    assert(sEmptyIb.breaks.some(b => b.reasons.includes('table_cell_intrapar_split')), 'CA-02: interbloco esperado');
    assert.strictEqual(aEmptyIb.uncontainedLines, 0, 'CA-02: linhas fora no interbloco');
    assert.deepStrictEqual(aEmptyIb.emptyParaSheets, [1], 'CA-02: parágrafo vazio na fronteira deve estar integralmente na folha 2');

    // 4. Integridade documental e edição interativa (CP-02: seleção, substituição, Backspace, junção interbloco)
    const docEdit = {
      type: 'doc',
      content: [{
        type: 'table',
        content: [{
          type: 'tableRow',
          content: [{
            type: 'tableCell',
            attrs: { colspan: 1, rowspan: 1 },
            content: [{ type: 'paragraph', content: [{ type: 'text', text: makeSegs('Edit', 1, 65, 'verifica colapso substituicao remocao e integridade integral.') }] }],
          }],
        }],
      }],
    };
    const sEdit = await settleDoc(page, docEdit);
    const sp = sEdit.breaks.find(b => b.reasons.includes('table_cell_intrapar_split'))?.pos;
    assert(sp, 'CP-02: splitPos esperado');

    await page.click('.ProseMirror td p');
    await page.evaluate((p) => window.__fragSuite.instance.editor.commands.setTextSelection({ from: p - 3, to: p + 3 }), sp);
    await page.keyboard.press('ArrowRight');
    const colRight = await page.evaluate(() => {
      const sel = window.__fragSuite.instance.editor.state.selection;
      return { from: sel.from, to: sel.to, empty: sel.empty };
    });
    assert.deepStrictEqual(colRight, { from: sp + 3, to: sp + 3, empty: true }, 'CP-02: ArrowRight deve colapsar em selection.to');

    const preOp1Doc = await page.evaluate(() => window.__fragSuite.instance.editor.getJSON());
    const expectedOp1Doc = deepClone(preOp1Doc);
    const t1 = expectedOp1Doc.content[0].content[0].content[0].content[0].content[0].text;
    expectedOp1Doc.content[0].content[0].content[0].content[0].content[0].text = t1.slice(0, sp - 3 - 4) + 'XYZ' + t1.slice(sp + 3 - 4);
    await page.evaluate((p) => window.__fragSuite.instance.editor.commands.setTextSelection({ from: p - 3, to: p + 3 }), sp);
    await page.keyboard.type('XYZ');
    const sOp1 = await page.evaluate(() => window.__fragSuite.whenLayoutStable());
    const actualOp1Doc = await page.evaluate(() => window.__fragSuite.instance.editor.getJSON());
    assert.deepStrictEqual(actualOp1Doc, expectedOp1Doc, 'CP-02 Op1: JSON divergente após substituição cruzando fronteira');
    assert.deepStrictEqual(await extractDomCellParagraphs(page), extractParagraphTexts(expectedOp1Doc), 'CP-02 Op1: DOM divergente');

    const sp2 = sOp1.breaks.find(b => b.reasons.includes('table_cell_intrapar_split'))?.pos;
    assert(sp2, 'CP-02 Op2: splitPos pós-substituição ausente');
    const preOp2Doc = deepClone(actualOp1Doc);
    const expectedOp2Doc = deepClone(preOp2Doc);
    const t2 = expectedOp2Doc.content[0].content[0].content[0].content[0].content[0].text;
    expectedOp2Doc.content[0].content[0].content[0].content[0].content[0].text = t2.slice(0, sp2 - 4 - 1) + t2.slice(sp2 - 4);
    await page.evaluate((p) => window.__fragSuite.instance.editor.commands.setTextSelection(p), sp2);
    await page.keyboard.press('Backspace');
    await page.evaluate(() => window.__fragSuite.whenLayoutStable());
    const actualOp2Doc = await page.evaluate(() => window.__fragSuite.instance.editor.getJSON());
    assert.deepStrictEqual(actualOp2Doc, expectedOp2Doc, 'CP-02 Op2: JSON divergente após Backspace na fronteira');
    assert.deepStrictEqual(await extractDomCellParagraphs(page), extractParagraphTexts(expectedOp2Doc), 'CP-02 Op2: DOM divergente');

    // Junção estrutural interbloco
    const docJoin = {
      type: 'doc',
      content: [{
        type: 'table',
        content: [{
          type: 'tableRow',
          content: [{
            type: 'tableCell',
            attrs: { colspan: 1, rowspan: 1 },
            content: Array.from({ length: 48 }, (_, i) => ({
              type: 'paragraph',
              content: [{ type: 'text', text: `IB-${String(i + 1).padStart(2, '0')} juncao estrutural interbloco.` }],
            })),
          }],
        }],
      }],
    };
    const sJoinPre = await settleDoc(page, docJoin);
    const ibPos = sJoinPre.breaks.find(b => b.reasons.includes('table_cell_intrapar_split'))?.pos;
    assert(ibPos, 'CP-02 Op3: split interbloco esperado');
    const joinInfo = await page.evaluate((splitP) => {
      const ed = window.__fragSuite.instance.editor;
      const cell = ed.state.doc.firstChild.firstChild.firstChild;
      let cp = 3;
      let idx = -1;
      for (let i = 0; i < cell.childCount; i++) {
        if (cp === splitP) { idx = i; break; }
        cp += cell.child(i).nodeSize;
      }
      return { idx, preDoc: ed.getJSON() };
    }, ibPos);
    assert(joinInfo.idx > 0, 'CP-02 Op3: índice interbloco válido esperado');
    const expectedOp3Doc = deepClone(joinInfo.preDoc);
    const cArr = expectedOp3Doc.content[0].content[0].content[0].content;
    cArr[joinInfo.idx - 1] = {
      type: 'paragraph',
      content: [{ type: 'text', text: cArr[joinInfo.idx - 1].content[0].text + cArr[joinInfo.idx].content[0].text }],
    };
    cArr.splice(joinInfo.idx, 1);

    await page.click('.ProseMirror td p');
    await page.evaluate((p) => window.__fragSuite.instance.editor.commands.setTextSelection(p + 1), ibPos);
    await page.keyboard.press('Backspace');
    await page.evaluate(() => window.__fragSuite.whenLayoutStable());
    const actualOp3Doc = await page.evaluate(() => window.__fragSuite.instance.editor.getJSON());
    assert.deepStrictEqual(actualOp3Doc, expectedOp3Doc, 'CP-02 Op3: JSON divergente após junção interbloco');
    assert.deepStrictEqual(await extractDomCellParagraphs(page), extractParagraphTexts(expectedOp3Doc), 'CP-02 Op3: array DOM de parágrafos divergente');

    // 5. Ciclo visual B1, impressão (pageGap=0) e restauração (CV-03)
    const sBeforePrint = await settleDoc(page, {
      type: 'doc',
      content: [{
        type: 'table',
        content: [{
          type: 'tableRow',
          content: [{
            type: 'tableCell',
            attrs: { colspan: 1, rowspan: 1 },
            content: [{ type: 'paragraph', content: [{ type: 'text', text: makeSegs('Vis', 1, 72, 'valida impressao pageGap zero e restauracao.'), marks: [{ type: 'underline' }, { type: 'strike' }] }] }],
          }],
        }],
      }],
    });
    const printRes = await page.evaluate(async () => {
      const session = await window.__fragSuite.preparePrintSession();
      window.__printSession = session;
      return {
        hasPrintClass: document.body.classList.contains('print-mode'),
        breaks: session.snapshot.breaks,
        diags: session.snapshot.diagnostics,
        frames: document.querySelectorAll('.document-cell-fragment-frame').length,
      };
    });
    assert.strictEqual(printRes.hasPrintClass, true, 'CV-03: print-mode esperado');
    assert.strictEqual(printRes.diags.length, 0, 'CV-03: diagnósticos inesperados na impressão');
    assert(printRes.breaks.every((b, i) => Math.abs(b.effectiveDisplacement - (sBeforePrint.breaks[i].effectiveDisplacement - 28)) <= 0.1), 'CV-03: deslocamento pageGap=0 esperado');

    const restoreRes = await page.evaluate(async () => {
      await window.__printSession.restore();
      delete window.__printSession;
      const snap = await window.__fragSuite.whenLayoutStable();
      return { hasPrintClass: document.body.classList.contains('print-mode'), breaks: snap.breaks };
    });
    assert.strictEqual(restoreRes.hasPrintClass, false, 'CV-03: print-mode não removido em restore()');
    assert.strictEqual(restoreRes.breaks[0].effectiveDisplacement, sBeforePrint.breaks[0].effectiveDisplacement, 'CV-03: deslocamento não restaurado');

    // 6. Limites, rollback com quebra manual posterior, aninhamento e remoção de efeitos obsoletos (RC-02, RC-03, CA-06)
    const sNested = await settleDoc(page, {
      type: 'doc',
      content: [{
        type: 'table',
        content: [{
          type: 'tableRow',
          content: [{
            type: 'tableCell',
            attrs: { colspan: 1, rowspan: 1 },
            content: [{
              type: 'table',
              content: [{
                type: 'tableRow',
                content: [{
                  type: 'tableCell',
                  attrs: { colspan: 1, rowspan: 1 },
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: makeSegs('Nest', 1, 70, 'tabela 1x1 aninhada.') }] }],
                }],
              }],
            }],
          }],
        }],
      }],
    });
    const aNested = await auditContainment2D(page);
    assert.strictEqual(sNested.breaks.some(b => b.reasons.includes('table_cell_intrapar_split')), false, 'RC-02: tabela aninhada fragmentada');
    assert.strictEqual(aNested.frames.length, 0, 'RC-02: moldura indevida em tabela aninhada');

    const sOverLimitManual = await settleDoc(page, {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [{
            type: 'tableRow',
            content: [{
              type: 'tableCell',
              attrs: { colspan: 1, rowspan: 1 },
              content: [{ type: 'paragraph', content: [{ type: 'text', text: makeSegs('Over', 1, 165, 'excede duas fronteiras internas para validar coerencia de rollback e obrigacao manual posterior.') }] }],
            }],
          }],
        },
        { type: 'pageBreak' },
        { type: 'paragraph', content: [{ type: 'text', text: 'Conteúdo posterior preservado após quebra manual.' }] },
      ],
    });
    const aOver = await auditContainment2D(page);
    assert.strictEqual(sOverLimitManual.breaks.some(b => b.reasons.includes('table_cell_intrapar_split')), false, 'RC-03: rollback esperado');
    assert(sOverLimitManual.diagnostics.some(d => d.code === 'ROWSPAN_GROUP_EXCEEDS_PAGE'), 'RC-03: diagnóstico de limite esperado');
    assert(sOverLimitManual.breaks.some(b => b.origin === 'manual' && b.reasons.includes('manual_page_break')), 'RC-03: quebra manual posterior preservada');
    assert.strictEqual(aOver.frames.length, 0, 'RC-03: sem molduras após rollback');
    assert.strictEqual(aOver.tdHasFragmentedClass, false, 'RC-03: classe fragmentada removida');

    assert.strictEqual(consoleErrors.length, 0, `Erros no console: ${consoleErrors.join('; ')}`);
    assert.strictEqual(pageErrors.length, 0, `Exceções na página: ${pageErrors.join('; ')}`);

    console.log('TABLE_CELL_FRAGMENTATION_SUITE: PASS (CP-01 2D + CP-02 + CV-03 + RC-02/RC-03)');
  } finally {
    await browser.close();
    await server.close();
  }
}

run().catch(err => {
  console.error('TABLE_CELL_FRAGMENTATION_SUITE FAILED:', err);
  process.exit(1);
});

