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

    const cellLineBoxesBySheet = new Map();
    for (const el of document.querySelectorAll('.ProseMirror td p')) {
      const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
        acceptNode: n => (n.parentElement?.closest('.page-break-widget, .document-cell-fragment-overlay')
          ? NodeFilter.FILTER_REJECT
          : (n.textContent?.trim()?.length ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT)),
      });
      const r = document.createRange();
      let tn;
      while ((tn = w.nextNode())) {
        r.selectNodeContents(tn);
        for (const rc of r.getClientRects()) {
          if (rc.width <= 0 || rc.height <= 0) continue;
          const sIdx = sheets.findIndex(s =>
            rc.top >= s.usable.top - SUBPIXEL_TOL &&
            rc.bottom <= s.usable.bottom + SUBPIXEL_TOL &&
            rc.left >= s.usable.left - SUBPIXEL_TOL &&
            rc.right <= s.usable.right + SUBPIXEL_TOL
          );
          if (sIdx >= 0) {
            const cur = cellLineBoxesBySheet.get(sIdx) || { top: Infinity, bottom: -Infinity, left: Infinity, right: -Infinity, count: 0 };
            cur.top = Math.min(cur.top, rc.top);
            cur.bottom = Math.max(cur.bottom, rc.bottom);
            cur.left = Math.min(cur.left, rc.left);
            cur.right = Math.max(cur.right, rc.right);
            cur.count++;
            cellLineBoxesBySheet.set(sIdx, cur);
          }
        }
      }
    }

    const frames = Array.from(document.querySelectorAll('.document-cell-fragment-frame')).map(el => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const sheetIdx = sheets.findIndex(s =>
        r.top >= s.usable.top - BORDER_TOL &&
        r.bottom <= s.usable.bottom + BORDER_TOL &&
        r.left >= s.usable.left - BORDER_TOL &&
        r.right <= s.usable.right + BORDER_TOL
      );
      return {
        idx: Number(el.getAttribute('data-fragment-index')),
        sheetIdx,
        rect: { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height },
        bg: cs.backgroundColor,
        bgImage: cs.backgroundImage,
        boxShadow: cs.boxShadow,
        borderTop: cs.borderTopStyle,
        borderBottom: cs.borderBottomStyle,
        singleSheet: evalBox(r, BORDER_TOL).singleSheet,
      };
    });

    let frameGeomCorrespondenceOk = true;
    const cellFragSheets = Array.from(cellLineBoxesBySheet.keys()).sort((a, b) => a - b);
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i];
      if (f.idx !== i || !f.singleSheet || f.rect.width <= 0 || f.rect.height <= 0) {
        frameGeomCorrespondenceOk = false;
        break;
      }
      if (i > 0 && f.sheetIdx !== frames[i - 1].sheetIdx + 1) {
        frameGeomCorrespondenceOk = false;
        break;
      }
      const lineBox = cellLineBoxesBySheet.get(f.sheetIdx);
      if (lineBox) {
        if (f.rect.top > lineBox.top + BORDER_TOL || f.rect.bottom < lineBox.bottom - BORDER_TOL) {
          frameGeomCorrespondenceOk = false;
          break;
        }
      }
      if (i === 0 && f.borderBottom !== 'dashed') {
        frameGeomCorrespondenceOk = false;
        break;
      }
      if (i > 0 && f.borderTop !== 'dashed') {
        frameGeomCorrespondenceOk = false;
        break;
      }
    }
    if (cellFragSheets.length > 0 && frames.length > 0) {
      const frameSheetSet = new Set(frames.map(f => f.sheetIdx));
      if (!cellFragSheets.every(s => frameSheetSet.has(s))) {
        frameGeomCorrespondenceOk = false;
      }
    }

    const spacers = Array.from(document.querySelectorAll('[data-intrapar-spacer="true"]'));
    const spacersAllTransparent = spacers.every(sp => {
      const els = [sp, ...Array.from(sp.children)];
      return els.every(el => {
        const cs = getComputedStyle(el);
        return (cs.backgroundColor === 'rgba(0, 0, 0, 0)' || cs.backgroundColor === 'transparent') &&
          cs.backgroundImage === 'none' &&
          cs.boxShadow === 'none';
      });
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
      framesNonZeroRect: frames.every(f => f.rect.width > 0 && f.rect.height > 0),
      frameGeomCorrespondenceOk,
      uncontainedFrames: frames.filter(f => !f.singleSheet).length,
      allFramesTransparent: frames.every(f =>
        (f.bg === 'rgba(0, 0, 0, 0)' || f.bg === 'transparent') &&
        f.bgImage === 'none' &&
        f.boxShadow === 'none'
      ),
      spacerCount: spacers.length,
      spacersAllTransparent,
      tdHasFragmentedClass: Array.from(document.querySelectorAll('.ProseMirror td')).some(td => td.classList.contains('document-fragmented-cell')),
      emptyParaSheets,
    };
  });
}

function assertFragmentedStateConsistency(snapshot, audit, label, { checkBlocks = true } = {}) {
  const splits = (snapshot?.breaks || []).filter(b => b.reasons.includes('table_cell_intrapar_split'));
  assert(splits.length >= 1, `${label}: esperada pelo menos 1 fronteira interna ativa`);
  assert(audit.lineCount > 0, `${label}: esperada contagem não nula de linhas avaliadas`);
  assert.strictEqual(audit.spacerCount, splits.length, `${label}: quantidade de espaçadores deve coincidir com splits internos`);
  assert.strictEqual(audit.spacersAllTransparent, true, `${label}: espaçadores devem preservar transparência B1`);
  assert.strictEqual(audit.tdHasFragmentedClass, true, `${label}: célula fragmentada deve possuir classe document-fragmented-cell`);
  assert.strictEqual(audit.frames.length, splits.length + 1, `${label}: quantidade de molduras deve ser splits + 1`);
  assert.strictEqual(audit.framesNonZeroRect, true, `${label}: todas as molduras devem ter dimensões > 0`);
  assert.strictEqual(audit.allFramesTransparent, true, `${label}: molduras devem preservar transparência B1`);
  assert.strictEqual(audit.frameGeomCorrespondenceOk, true, `${label}: molduras devem corresponder geometricamente aos fragmentos`);
  assert.strictEqual(audit.uncontainedLines, 0, `${label}: linhas fora da área útil`);
  if (checkBlocks) {
    assert.strictEqual(audit.uncontainedBlocks, 0, `${label}: blocos inteiros fora da área útil`);
  }
  assert.strictEqual(audit.uncontainedFrames, 0, `${label}: molduras fora da área útil`);
}

function assertObsoleteEffectsRemoved(snapshot, audit, label) {
  assert.strictEqual(
    (snapshot?.breaks || []).some(b => b.reasons.includes('table_cell_intrapar_split')),
    false,
    `${label}: fronteira interna obsoleta não removida`
  );
  assert.strictEqual(audit.spacerCount, 0, `${label}: espaçadores intracelulares obsoletos devem ser removidos`);
  assert.strictEqual(audit.frames.length, 0, `${label}: molduras fragmentadas obsoletas devem ser removidas`);
  assert.strictEqual(audit.tdHasFragmentedClass, false, `${label}: classe document-fragmented-cell deve ser removida`);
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
    assertFragmentedStateConsistency(sRc01, aRc01, 'RC-01');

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
    assertFragmentedStateConsistency(sTr, aTr, 'CV-01 pre-edit');

    await page.evaluate(async (posEdit) => {
      window.__fragSuite.instance.editor.chain().focus().insertContentAt(Math.max(10, posEdit - 200), ' INSERCAO EXTRA DINAMICA PARA RECALCULO GEOMETRICO. '.repeat(3)).run();
    }, trSplit.pos);
    const sTrPostEdit = await page.evaluate(() => window.__fragSuite.whenLayoutStable());
    const aTrPostEdit = await auditContainment2D(page);
    const trSplitAfter = sTrPostEdit.breaks.find(b => b.reasons.includes('table_cell_intrapar_split'));
    assert(trSplitAfter && trSplitAfter.pos !== trSplit.pos, 'CV-01: fronteira deve acompanhar edição');
    assertFragmentedStateConsistency(sTrPostEdit, aTrPostEdit, 'CV-01 post-edit');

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
    assertFragmentedStateConsistency(sEmptyIb, aEmptyIb, 'CA-02', { checkBlocks: false });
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

    // 5. Ciclo visual B1, impressão (pageGap=0) e restauração (CV-03 / TP-03)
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
    const aBeforePrint = await auditContainment2D(page);
    assertFragmentedStateConsistency(sBeforePrint, aBeforePrint, 'CV-03 pre-print');

    const printRes = await page.evaluate(async () => {
      const session = await window.__fragSuite.preparePrintSession();
      window.__printSession = session;
      return {
        hasPrintClass: document.body.classList.contains('print-mode'),
        snapshot: session.snapshot,
        breaks: session.snapshot.breaks,
        diags: session.snapshot.diagnostics,
      };
    });
    const aPrint = await auditContainment2D(page);
    assert.strictEqual(printRes.hasPrintClass, true, 'CV-03: print-mode esperado');
    assert.strictEqual(printRes.diags.length, 0, 'CV-03: diagnósticos inesperados na impressão');
    assertFragmentedStateConsistency(printRes.snapshot, aPrint, 'CV-03 print');
    assert(printRes.breaks.length > 0, 'CV-03: quebras não vazias esperadas na impressão');
    assert.strictEqual(printRes.breaks.length, sBeforePrint.breaks.length, 'CV-03: cardinalidade de quebras na impressão deve coincidir com pré-impressão');
    for (let i = 0; i < printRes.breaks.length; i++) {
      assert(
        Math.abs(printRes.breaks[i].effectiveDisplacement - (sBeforePrint.breaks[i].effectiveDisplacement - 28)) <= 0.1,
        `CV-03: deslocamento pageGap=0 esperado no índice ${i}`
      );
    }

    const restoreRes = await page.evaluate(async () => {
      await window.__printSession.restore();
      delete window.__printSession;
      const snap = await window.__fragSuite.whenLayoutStable();
      return { hasPrintClass: document.body.classList.contains('print-mode'), snap, breaks: snap.breaks };
    });
    const aRestore = await auditContainment2D(page);
    assert.strictEqual(restoreRes.hasPrintClass, false, 'CV-03: print-mode não removido em restore()');
    assertFragmentedStateConsistency(restoreRes.snap, aRestore, 'CV-03 restore');
    assert.strictEqual(restoreRes.breaks.length, sBeforePrint.breaks.length, 'CV-03: cardinalidade de quebras pós-restore deve coincidir com pré-impressão');
    for (let i = 0; i < restoreRes.breaks.length; i++) {
      assert.strictEqual(restoreRes.breaks[i].pos, sBeforePrint.breaks[i].pos, `CV-03: pos divergente após restore no índice ${i}`);
      assert.deepStrictEqual(restoreRes.breaks[i].reasons, sBeforePrint.breaks[i].reasons, `CV-03: reasons divergentes após restore no índice ${i}`);
      assert(
        Math.abs(restoreRes.breaks[i].effectiveDisplacement - sBeforePrint.breaks[i].effectiveDisplacement) <= 0.1,
        `CV-03: deslocamento não restaurado no índice ${i}`
      );
    }

    // 6. Limites, rollback com quebra manual posterior, aninhamento e remoção de efeitos obsoletos (RC-02, RC-03, TP-02)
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
    assertObsoleteEffectsRemoved(sNested, aNested, 'RC-02');

    const docOverLimitManual = {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [{
            type: 'tableRow',
            content: [{
              type: 'tableCell',
              attrs: { colspan: 1, rowspan: 1, colwidth: null, align: null },
              content: [{ type: 'paragraph', content: [{ type: 'text', text: makeSegs('Over', 1, 165, 'excede duas fronteiras internas para validar coerencia de rollback e obrigacao manual posterior.') }] }],
            }],
          }],
        },
        { type: 'pageBreak' },
        { type: 'paragraph', content: [{ type: 'text', text: 'Conteúdo posterior preservado após quebra manual.' }] },
      ],
    };
    const sOverLimitManual = await settleDoc(page, docOverLimitManual);
    const aOver = await auditContainment2D(page);
    assertObsoleteEffectsRemoved(sOverLimitManual, aOver, 'RC-03');
    assert(sOverLimitManual.diagnostics.some(d => d.code === 'ROWSPAN_GROUP_EXCEEDS_PAGE'), 'RC-03: diagnóstico de limite esperado');
    assert(sOverLimitManual.breaks.some(b => b.origin === 'manual' && b.reasons.includes('manual_page_break')), 'RC-03: quebra manual posterior preservada');
    const actualOverDoc = await page.evaluate(() => window.__fragSuite.instance.editor.getJSON());
    assert.deepStrictEqual(actualOverDoc, docOverLimitManual, 'RC-03: modelo documental deve permanecer preservado após rollback');

    // 7. Transições de elegibilidade e desaparecimento de fronteiras sobre a mesma célula (TP-01 + TP-02)
    const docTp01 = {
      type: 'doc',
      content: [
        {
          type: 'table',
          content: [{
            type: 'tableRow',
            content: [{
              type: 'tableCell',
              attrs: { colspan: 1, rowspan: 1, colwidth: null, align: null },
              content: [{ type: 'paragraph', content: [{ type: 'text', text: makeSegs('Trans', 1, 68, 'transicao de elegibilidade e reducao sobre a mesma celula.') }] }],
            }],
          }],
        },
        { type: 'pageBreak' },
        { type: 'paragraph', content: [{ type: 'text', text: 'Parágrafo canônico posterior preservado em todas as transições.' }] },
      ],
    };
    const sTp1 = await settleDoc(page, docTp01);
    const aTp1 = await auditContainment2D(page);
    assert.strictEqual(sTp1.diagnostics.length, 0, 'TP-01 estado 1: sem diagnósticos');
    assertFragmentedStateConsistency(sTp1, aTp1, 'TP-01 estado 1');
    assert(sTp1.breaks.some(b => b.origin === 'manual' && b.reasons.includes('manual_page_break')), 'TP-01 estado 1: quebra manual posterior esperada');
    const state1Json = await page.evaluate(() => window.__fragSuite.instance.editor.getJSON());
    assert.deepStrictEqual(state1Json, docTp01, 'TP-01 estado 1: JSON inicial divergente');

    // Estado 2 -> 3: transação real tornando célula inelegível (mark bold excluída) -> remoção de efeitos obsoletos
    const tpOffsets = await page.evaluate(() => {
      const ed = window.__fragSuite.instance.editor;
      const cell = ed.state.doc.firstChild.firstChild.firstChild;
      const textStart = 4;
      const text = cell.firstChild.textContent;
      ed.chain().setTextSelection({ from: textStart, to: textStart + 10 }).setBold().run();
      return { textStart, textLen: text.length, seg09Offset: text.indexOf('Trans-Seg-09') };
    });
    const sTp2 = await page.evaluate(() => window.__fragSuite.whenLayoutStable());
    const aTp2 = await auditContainment2D(page);
    const expectedState2Json = deepClone(state1Json);
    const fullTpText = expectedState2Json.content[0].content[0].content[0].content[0].content[0].text;
    expectedState2Json.content[0].content[0].content[0].content[0].content = [
      { type: 'text', marks: [{ type: 'bold' }], text: fullTpText.slice(0, 10) },
      { type: 'text', text: fullTpText.slice(10) },
    ];
    const actualState2Json = await page.evaluate(() => window.__fragSuite.instance.editor.getJSON());
    assert.deepStrictEqual(actualState2Json, expectedState2Json, 'TP-01 estado 2: JSON divergente após marca inelegível');
    assert.deepStrictEqual(await extractDomCellParagraphs(page), extractParagraphTexts(expectedState2Json), 'TP-01 estado 2: DOM divergente');
    assertObsoleteEffectsRemoved(sTp2, aTp2, 'TP-01 estado 2/3');
    assert(sTp2.diagnostics.some(d => d.code === 'ROWSPAN_GROUP_EXCEEDS_PAGE'), 'TP-01 estado 2/3: diagnóstico de bloco tabular não fragmentável esperado');
    assert(sTp2.breaks.some(b => b.origin === 'manual' && b.reasons.includes('manual_page_break')), 'TP-01 estado 2/3: quebra manual canônica deve ser preservada');

    // Estado 4 -> 5: retorno transacional às condições elegíveis (remoção da marca bold) -> redeterminação automática
    await page.evaluate((textStart) => {
      window.__fragSuite.instance.editor.chain().setTextSelection({ from: textStart, to: textStart + 10 }).unsetBold().run();
    }, tpOffsets.textStart);
    const sTp4 = await page.evaluate(() => window.__fragSuite.whenLayoutStable());
    const aTp4 = await auditContainment2D(page);
    const actualState4Json = await page.evaluate(() => window.__fragSuite.instance.editor.getJSON());
    assert.deepStrictEqual(actualState4Json, docTp01, 'TP-01 estado 4/5: JSON deve retornar integralmente ao estado suportado inicial');
    assert.deepStrictEqual(await extractDomCellParagraphs(page), extractParagraphTexts(docTp01), 'TP-01 estado 4/5: DOM divergente no retorno');
    assert.strictEqual(sTp4.diagnostics.length, 0, 'TP-01 estado 4/5: diagnósticos devem desaparecer no retorno');
    assertFragmentedStateConsistency(sTp4, aTp4, 'TP-01 estado 4/5');
    assert(sTp4.breaks.some(b => b.origin === 'manual' && b.reasons.includes('manual_page_break')), 'TP-01 estado 4/5: quebra manual posterior preservada');

    // Estado 6: redução real de conteúdo eliminando a necessidade de fragmentação -> desaparecimento limpo
    assert(tpOffsets.seg09Offset > 0, 'TP-01 estado 6: offset de corte esperado');
    await page.evaluate(({ textStart, seg09Offset, textLen }) => {
      window.__fragSuite.instance.editor.chain().deleteRange({
        from: textStart + seg09Offset - 1,
        to: textStart + textLen,
      }).run();
    }, tpOffsets);
    const sTp6 = await page.evaluate(() => window.__fragSuite.whenLayoutStable());
    const aTp6 = await auditContainment2D(page);
    const expectedState6Json = deepClone(docTp01);
    expectedState6Json.content[0].content[0].content[0].content[0].content[0].text = fullTpText.slice(0, tpOffsets.seg09Offset - 1);
    const actualState6Json = await page.evaluate(() => window.__fragSuite.instance.editor.getJSON());
    assert.deepStrictEqual(actualState6Json, expectedState6Json, 'TP-01 estado 6: JSON divergente após redução de conteúdo');
    assert.deepStrictEqual(await extractDomCellParagraphs(page), extractParagraphTexts(expectedState6Json), 'TP-01 estado 6: DOM divergente após redução');
    assert.strictEqual(sTp6.diagnostics.length, 0, 'TP-01 estado 6: sem diagnósticos após redução');
    assertObsoleteEffectsRemoved(sTp6, aTp6, 'TP-01 estado 6 / TP-02');
    assert.strictEqual(aTp6.uncontainedLines, 0, 'TP-01 estado 6: linhas fora da área útil');
    assert.strictEqual(aTp6.uncontainedBlocks, 0, 'TP-01 estado 6: blocos fora da área útil');
    assert(sTp6.breaks.some(b => b.origin === 'manual' && b.reasons.includes('manual_page_break')), 'TP-01 estado 6: quebra manual canônica preservada');

    // 8. Tabela plana 1×1 com dois hardBreak consecutivos: fragmentação interna (split) e transporte de entrada (B.1-02)
    const build1x1ConsecHbDoc = (preCount) => {
      const preParas = Array.from({ length: preCount }, (_, i) => ({
        type: 'paragraph',
        content: [{ type: 'text', text: `PRE-${String(i + 1).padStart(3, '0')} texto linear prévio simples para calibração de residual em 1×1.` }],
      }));
      const makeHbSegs = (prefix, count, suffix) =>
        Array.from({ length: count }, (_, i) => `${prefix}-${String(i + 1).padStart(3, '0')} ${suffix}`).join(' ');
      return {
        type: 'doc',
        content: [
          ...preParas,
          {
            type: 'table',
            content: [{
              type: 'tableRow',
              content: [{
                type: 'tableCell',
                attrs: { colspan: 1, rowspan: 1, colwidth: null, align: null },
                content: [{
                  type: 'paragraph',
                  content: [
                    { type: 'text', text: makeHbSegs('P', 28, 'prefixo longo 1×1 até a unidade visual vazia.') },
                    { type: 'hardBreak' },
                    { type: 'hardBreak' },
                    { type: 'text', text: makeHbSegs('S', 28, 'sufixo contínuo posterior aos dois hardBreak consecutivos.') },
                  ],
                }],
              }],
            }],
          },
          { type: 'paragraph', content: [{ type: 'text', text: 'Parágrafo posterior 1 após tabela 1×1.' }] },
          { type: 'paragraph', content: [{ type: 'text', text: 'Parágrafo posterior 2 após tabela 1×1.' }] },
        ],
      };
    };

    const audit1x1HardBreakScenario = async (expectedDoc, snap, label) => {
      return page.evaluate(({ d, s, scLabel }) => {
        const SUBPIXEL_TOL = 0.5;
        const BORDER_TOL = 1.5;
        const VISUAL_LINE_MERGE_TOL = 1;
        const suite = window.__fragSuite;
        const view = suite.instance.editor.view;
        const pmDoc = view.state.doc;
        const expectedSchemaDoc = suite.instance.editor.schema.nodeFromJSON(d);
        const docEqual =
          pmDoc.eq(expectedSchemaDoc) &&
          JSON.stringify(expectedSchemaDoc.toJSON()) === JSON.stringify(suite.instance.editor.getJSON());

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

        const evalBox = (box, tol) => {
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
          return {
            singleSheet: hits.length === 1,
            sheetIdx: hits.length === 1 ? hits[0] : bestSheet,
            worstDelta: Number(bestDelta.toFixed(2)),
          };
        };

        const docHardBreaks = [];
        let tablePos = -1;
        pmDoc.descendants((node, pos) => {
          if (node.type.name === 'table' && tablePos === -1) tablePos = pos;
          if (node.type.name === 'hardBreak') docHardBreaks.push({ pos });
        });

        const td = document.querySelector('.ProseMirror td');
        const rawTextRects = [];
        if (td) {
          const w = document.createTreeWalker(td, NodeFilter.SHOW_TEXT, {
            acceptNode: n => (
              n.parentElement?.closest('.page-break-widget, .document-cell-fragment-overlay')
                ? NodeFilter.FILTER_REJECT
                : (n.textContent?.trim()?.length ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT)
            ),
          });
          const rng = document.createRange();
          let tn;
          while ((tn = w.nextNode())) {
            rng.selectNodeContents(tn);
            for (const lr of Array.from(rng.getClientRects())) {
              if (lr.width <= 0.1 || lr.height <= 0.1) continue;
              rawTextRects.push({
                top: lr.top,
                bottom: lr.bottom,
                left: lr.left,
                right: lr.right,
                sample: tn.textContent.slice(0, 24),
              });
            }
          }
        }

        const cellVisualLines = [];
        for (const rc of rawTextRects) {
          const midY = (rc.top + rc.bottom) / 2;
          const existing = cellVisualLines.find(vl => midY >= vl.top - VISUAL_LINE_MERGE_TOL && midY <= vl.bottom + VISUAL_LINE_MERGE_TOL);
          if (existing) {
            existing.top = Math.min(existing.top, rc.top);
            existing.bottom = Math.max(existing.bottom, rc.bottom);
            existing.left = Math.min(existing.left, rc.left);
            existing.right = Math.max(existing.right, rc.right);
          } else {
            cellVisualLines.push({ ...rc });
          }
        }
        const cellVisualLineMetrics = cellVisualLines.map(vl => {
          const es = evalBox(vl, SUBPIXEL_TOL);
          return {
            top: Number(vl.top.toFixed(2)),
            bottom: Number(vl.bottom.toFixed(2)),
            sheetIdx: es.sheetIdx,
            singleSheet: es.singleSheet,
            sample: vl.sample,
          };
        });

        const effectiveBrEls = td
          ? Array.from(td.querySelectorAll('p br')).filter(
              br => !br.classList.contains('ProseMirror-trailingBreak') && !br.closest('.page-break-widget, .document-cell-fragment-overlay')
            )
          : [];

        const domEffectiveBrs = effectiveBrEls.map((br, idx) => {
          const rng = document.createRange();
          rng.selectNode(br);
          const rc = rng.getClientRects()[0] ?? br.getBoundingClientRect();
          const es = evalBox(rc, SUBPIXEL_TOL);
          return {
            idx,
            top: Number(rc.top.toFixed(2)),
            bottom: Number(rc.bottom.toFixed(2)),
            width: Number(rc.width.toFixed(2)),
            height: Number(rc.height.toFixed(2)),
            sheetIdx: es.sheetIdx,
            singleSheet: es.singleSheet,
            worstDelta: es.worstDelta,
          };
        });

        const brDocCorrelations = docHardBreaks.map((hb, idx) => {
          const nodeDom = view.nodeDOM(hb.pos);
          const isDomBr = nodeDom?.nodeType === 1 && nodeDom.tagName === 'BR';
          const effectiveEl = effectiveBrEls[idx] || null;
          const effectiveBr = domEffectiveBrs[idx] || null;
          return {
            idx,
            docPos: hb.pos,
            matchedDomBr: Boolean(isDomBr && effectiveEl && nodeDom === effectiveEl && effectiveBr),
            geom: effectiveBr,
          };
        });

        let prefixLastVisualLine = null;
        let suffixFirstVisualLine = null;
        if (domEffectiveBrs.length >= 2) {
          const firstBrTop = domEffectiveBrs[0].top;
          const lastBrBottom = domEffectiveBrs[domEffectiveBrs.length - 1].bottom;
          for (const vl of cellVisualLineMetrics) {
            if (vl.bottom <= firstBrTop + VISUAL_LINE_MERGE_TOL && (!prefixLastVisualLine || vl.top > prefixLastVisualLine.top)) {
              prefixLastVisualLine = vl;
            }
            if (vl.top >= lastBrBottom - VISUAL_LINE_MERGE_TOL && (!suffixFirstVisualLine || vl.top < suffixFirstVisualLine.top)) {
              suffixFirstVisualLine = vl;
            }
          }
        }

        const emptyVisualUnitOccupation = (domEffectiveBrs.length >= 2 && prefixLastVisualLine && suffixFirstVisualLine)
          ? {
              prefixLastLine: prefixLastVisualLine,
              br0: domEffectiveBrs[0],
              br1: domEffectiveBrs[1],
              suffixFirstLine: suffixFirstVisualLine,
              br1ToSuffixTopDelta: Number((suffixFirstVisualLine.top - domEffectiveBrs[1].top).toFixed(2)),
              br1ToSuffixGap: Number((suffixFirstVisualLine.top - domEffectiveBrs[1].bottom).toFixed(2)),
              br0ToBr1SameSheet: domEffectiveBrs[0].sheetIdx === domEffectiveBrs[1].sheetIdx,
              br1ToSuffixSameSheet: domEffectiveBrs[1].sheetIdx === suffixFirstVisualLine.sheetIdx,
            }
          : null;

        const spacers = td
          ? Array.from(td.querySelectorAll('.page-break-widget[data-intrapar-spacer="true"]')).map(el => {
              const r = el.getBoundingClientRect();
              return {
                top: Number(r.top.toFixed(2)),
                bottom: Number(r.bottom.toFixed(2)),
                heightRect: Number(r.height.toFixed(2)),
                heightStyle: el.style.height,
                insideParagraph: Boolean(el.closest('p')),
                overlapsCellVisualLines: cellVisualLineMetrics.filter(vl => vl.top < r.bottom - 0.5 && vl.bottom > r.top + 0.5).length,
              };
            })
          : [];

        const firstTable = document.querySelector('.ProseMirror table');
        const postTable = Array.from(document.querySelectorAll('.ProseMirror > p'))
          .filter(p => firstTable && Boolean(firstTable.compareDocumentPosition(p) & Node.DOCUMENT_POSITION_FOLLOWING))
          .map(p => {
            const r = p.getBoundingClientRect();
            const es = evalBox(r, SUBPIXEL_TOL);
            return {
              text: (p.textContent || '').slice(0, 32),
              sheetIdx: es.sheetIdx,
              singleSheet: es.singleSheet,
              top: Number(r.top.toFixed(2)),
              bottom: Number(r.bottom.toFixed(2)),
            };
          });

        const breaksResolved = (s.breaks || []).map(b => {
          const res = pmDoc.resolve(b.pos);
          const nodeAt = pmDoc.nodeAt(b.pos);
          return {
            pos: b.pos,
            reasons: b.reasons,
            disp: b.effectiveDisplacement,
            parentType: res.parent.type.name,
            parentOffset: res.parentOffset,
            nodeBeforeType: res.nodeBefore?.type?.name ?? null,
            nodeAfterType: res.nodeAfter?.type?.name ?? null,
            nodeAtType: nodeAt?.type?.name ?? null,
          };
        });

        return {
          label: scLabel,
          tolerances: { subpixelTol: SUBPIXEL_TOL, borderTol: BORDER_TOL, visualLineMergeTol: VISUAL_LINE_MERGE_TOL },
          docEqualScope: 'schema_nodeFromJSON_pmDoc_eq_and_getJSON',
          docEqual,
          tablePos,
          pages: s.pages.length,
          diagnostics: s.diagnostics,
          breaksResolved,
          rawTextRectsCount: rawTextRects.length,
          visualLinesCount: cellVisualLineMetrics.length,
          cellSheetIndices: Array.from(new Set(cellVisualLineMetrics.map(v => v.sheetIdx))).sort((a, b) => a - b),
          docHardBreaks,
          domEffectiveBrs,
          brDocCorrelations,
          emptyVisualUnitOccupation,
          spacers,
          postTable,
        };
      }, { d: expectedDoc, s: snap, scLabel: label });
    };

    // 8A. Fragmentação interna 1×1 entre dois hardBreak consecutivos
    const docHb1x1Split = build1x1ConsecHbDoc(14);
    const sHbSplit = await settleDoc(page, docHb1x1Split);
    const aHbSplit = await auditContainment2D(page);
    const obsHbSplit = await audit1x1HardBreakScenario(docHb1x1Split, sHbSplit, 'HB-1X1-SPLIT');

    assert.strictEqual(obsHbSplit.docEqual, true, 'HB-1X1-SPLIT: igualdade documental no schema esperada');
    assert.strictEqual(obsHbSplit.diagnostics.length, 0, 'HB-1X1-SPLIT: sem diagnósticos');
    assert.strictEqual(obsHbSplit.breaksResolved.length, 1, 'HB-1X1-SPLIT: exatamente 1 quebra publicada esperada');
    assert(obsHbSplit.breaksResolved[0].reasons.includes('table_cell_intrapar_split'), 'HB-1X1-SPLIT: motivo table_cell_intrapar_split esperado');
    assert.strictEqual(obsHbSplit.docHardBreaks.length, 2, 'HB-1X1-SPLIT: dois hardBreak documentais esperados');
    assert.strictEqual(obsHbSplit.domEffectiveBrs.length, 2, 'HB-1X1-SPLIT: dois <br> efetivos no DOM esperados (excluindo trailingBreak e widgets)');
    assert(obsHbSplit.brDocCorrelations.every(c => c.matchedDomBr), 'HB-1X1-SPLIT: correlação 1:1 documento <-> <br> DOM esperada');
    assert.strictEqual(obsHbSplit.docHardBreaks[0].pos + 1, obsHbSplit.docHardBreaks[1].pos, 'HB-1X1-SPLIT: hardBreaks consecutivos esperados');
    assert.strictEqual(obsHbSplit.breaksResolved[0].pos, obsHbSplit.docHardBreaks[1].pos, 'HB-1X1-SPLIT: fronteira deve coincidir com o 2º hardBreak entre os dois <br>');
    assert.strictEqual(obsHbSplit.breaksResolved[0].nodeBeforeType, 'hardBreak', 'HB-1X1-SPLIT: nó anterior à fronteira deve ser hardBreak');
    assert.strictEqual(obsHbSplit.breaksResolved[0].nodeAfterType, 'hardBreak', 'HB-1X1-SPLIT: nó na fronteira deve ser hardBreak');
    assert.strictEqual(obsHbSplit.domEffectiveBrs[0].sheetIdx, 0, 'HB-1X1-SPLIT: 1º <br> deve permanecer na folha 0');
    assert.strictEqual(obsHbSplit.domEffectiveBrs[0].singleSheet, true, 'HB-1X1-SPLIT: 1º <br> deve estar contido em folha única');
    assert.strictEqual(obsHbSplit.domEffectiveBrs[1].sheetIdx, 1, 'HB-1X1-SPLIT: 2º <br> deve materializar na folha 1');
    assert.strictEqual(obsHbSplit.domEffectiveBrs[1].singleSheet, true, 'HB-1X1-SPLIT: 2º <br> deve estar contido em folha única');
    assert(obsHbSplit.emptyVisualUnitOccupation, 'HB-1X1-SPLIT: métricas da unidade visual vazia esperadas');
    assert.strictEqual(obsHbSplit.emptyVisualUnitOccupation.br0ToBr1SameSheet, false, 'HB-1X1-SPLIT: unidade vazia dividida entre folhas 0 e 1');
    assert.strictEqual(obsHbSplit.emptyVisualUnitOccupation.br1ToSuffixSameSheet, true, 'HB-1X1-SPLIT: sufixo e 2º <br> na mesma folha 1');
    assert(obsHbSplit.domEffectiveBrs[1].height > 0, 'HB-1X1-SPLIT: altura efetiva do 2º <br> deve ser > 0');
    assert(obsHbSplit.emptyVisualUnitOccupation.br1ToSuffixTopDelta > obsHbSplit.domEffectiveBrs[1].height, 'HB-1X1-SPLIT: passo vertical da unidade visual vazia não pode colapsar');
    assert(obsHbSplit.emptyVisualUnitOccupation.br1ToSuffixGap > 0, 'HB-1X1-SPLIT: vão vertical abaixo do 2º <br> deve ser > 0');
    assertFragmentedStateConsistency(sHbSplit, aHbSplit, 'HB-1X1-SPLIT');
    assert.strictEqual(obsHbSplit.spacers.length, 1, 'HB-1X1-SPLIT: 1 espaçador intraparágrafo esperado');
    assert.strictEqual(obsHbSplit.spacers[0].insideParagraph, true, 'HB-1X1-SPLIT: espaçador deve estar dentro do parágrafo da célula');
    assert.strictEqual(obsHbSplit.spacers[0].overlapsCellVisualLines, 0, 'HB-1X1-SPLIT: espaçador não deve sobrepor linhas visuais');
    assert.strictEqual(obsHbSplit.postTable.length, 2, 'HB-1X1-SPLIT: 2 parágrafos pós-tabela esperados');
    assert(obsHbSplit.postTable.every(p => p.sheetIdx === 1 && p.singleSheet), 'HB-1X1-SPLIT: parágrafos pós-tabela contidos na folha 1');

    // 8B. Transporte de entrada 1×1 com dois hardBreak consecutivos (sem fronteira interna)
    const docHb1x1Transport = build1x1ConsecHbDoc(24);
    const sHbTransport = await settleDoc(page, docHb1x1Transport);
    const aHbTransport = await auditContainment2D(page);
    const obsHbTransport = await audit1x1HardBreakScenario(docHb1x1Transport, sHbTransport, 'HB-1X1-TRANSPORT');

    assert.strictEqual(obsHbTransport.docEqual, true, 'HB-1X1-TRANSPORT: igualdade documental no schema esperada');
    assert.strictEqual(obsHbTransport.diagnostics.length, 0, 'HB-1X1-TRANSPORT: sem diagnósticos');
    assert(obsHbTransport.breaksResolved.some(b => b.reasons.includes('table_cell_start_transport') && b.pos === obsHbTransport.tablePos), 'HB-1X1-TRANSPORT: transporte integral de entrada table_cell_start_transport esperado');
    assertObsoleteEffectsRemoved(sHbTransport, aHbTransport, 'HB-1X1-TRANSPORT');
    assert.deepStrictEqual(obsHbTransport.cellSheetIndices, [1], 'HB-1X1-TRANSPORT: tabela inteira deve residir na folha 1');
    assert.strictEqual(obsHbTransport.docHardBreaks.length, 2, 'HB-1X1-TRANSPORT: dois hardBreak documentais esperados');
    assert.strictEqual(obsHbTransport.domEffectiveBrs.length, 2, 'HB-1X1-TRANSPORT: dois <br> efetivos no DOM esperados');
    assert(obsHbTransport.brDocCorrelations.every(c => c.matchedDomBr), 'HB-1X1-TRANSPORT: correlação 1:1 documento <-> <br> DOM esperada');
    assert(obsHbTransport.domEffectiveBrs.every(b => b.sheetIdx === 1 && b.singleSheet && b.height > 0), 'HB-1X1-TRANSPORT: ambos os <br> devem residir contidos na folha 1');
    assert(obsHbTransport.emptyVisualUnitOccupation, 'HB-1X1-TRANSPORT: métricas da unidade visual vazia esperadas');
    assert.strictEqual(obsHbTransport.emptyVisualUnitOccupation.br0ToBr1SameSheet, true, 'HB-1X1-TRANSPORT: ambos os <br> na folha 1');
    assert.strictEqual(obsHbTransport.emptyVisualUnitOccupation.br1ToSuffixSameSheet, true, 'HB-1X1-TRANSPORT: sufixo na folha 1 com os <br>');
    assert(obsHbTransport.emptyVisualUnitOccupation.br1ToSuffixTopDelta > obsHbTransport.domEffectiveBrs[1].height, 'HB-1X1-TRANSPORT: passo vertical da unidade vazia preservado');
    assert(obsHbTransport.emptyVisualUnitOccupation.br1ToSuffixGap > 0, 'HB-1X1-TRANSPORT: vão vertical abaixo do 2º <br> > 0');
    assert.strictEqual(aHbTransport.uncontainedLines, 0, 'HB-1X1-TRANSPORT: nenhuma linha visual fora da área útil');
    assert.strictEqual(aHbTransport.uncontainedBlocks, 0, 'HB-1X1-TRANSPORT: nenhum bloco fora da área útil');
    assert.strictEqual(obsHbTransport.postTable.length, 2, 'HB-1X1-TRANSPORT: 2 parágrafos pós-tabela esperados');
    assert(obsHbTransport.postTable.every(p => p.singleSheet), 'HB-1X1-TRANSPORT: continuidade pós-tabela contida nas folhas');

    console.log('HB_1X1_E2E_PASS', JSON.stringify({ split: obsHbSplit, transport: obsHbTransport }));

    assert.strictEqual(consoleErrors.length, 0, `Erros no console: ${consoleErrors.join('; ')}`);
    assert.strictEqual(pageErrors.length, 0, `Exceções na página: ${pageErrors.join('; ')}`);

    console.log('TABLE_CELL_FRAGMENTATION_SUITE: PASS (CP-01 2D + CP-02 + CV-03/TP-03 + RC-02/RC-03 + TP-01/TP-02 + HB-1X1-SPLIT/TRANSPORT)');
  } finally {
    await browser.close();
    await server.close();
  }
}

run().catch(err => {
  console.error('TABLE_CELL_FRAGMENTATION_SUITE FAILED:', err);
  process.exit(1);
});

