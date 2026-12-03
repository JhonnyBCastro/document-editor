const puppeteer = require('puppeteer');
const { createServer } = require('vite');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert');

const peS = require('../fixtures/PE-S.json');
const peM = require('../fixtures/PE-M.json');
const peL = require('../fixtures/PE-L.json');

/**
 * Projeta o subconjunto de nós/atributos suportado pelo schema padrão do consumidor E2E
 * (@tiptap/starter-kit + @tiptap/extension-table equivalente). Não preserva atributos
 * customizados proprietários de editores externos (ex.: editable, fieldType, textAlign)
 * e ignora um eventual parágrafo vazio terminal inserido pelo schema após table/pageBreak.
 */
function projectConsumerSchemaSubset(node) {
    if (!node || typeof node !== 'object') return node;
    const out = { type: node.type };
    if (node.text !== undefined) out.text = node.text;
    if (node.attrs && typeof node.attrs === 'object') {
        const cleanAttrs = {};
        for (const [k, v] of Object.entries(node.attrs)) {
            if (v === null || v === undefined) continue;
            if (k === 'level' || k === 'colspan' || k === 'rowspan') {
                if ((k === 'colspan' || k === 'rowspan') && v === 1) continue;
                cleanAttrs[k] = v;
            }
        }
        if (Object.keys(cleanAttrs).length > 0) out.attrs = cleanAttrs;
    }
    if (Array.isArray(node.marks) && node.marks.length > 0) {
        out.marks = node.marks.map(m => ({ type: m.type }));
    }
    if (Array.isArray(node.content) && node.content.length > 0) {
        out.content = node.content.map(projectConsumerSchemaSubset);
    }
    return out;
}

async function waitStabilization(page) {
    return page.evaluate(async () => {
        const lab = window.__stressLab;
        if (!lab || !lab.instance) {
            throw new Error('Consumidor E2E __stressLab não inicializado.');
        }
        return (await lab.whenLayoutStable()) ?? lab.getSnapshot();
    });
}

(async () => {
    const root = process.cwd();
    const externalUrl = process.env.E2E_BASE_URL || '';
    let server = null;
    let baseUrl = externalUrl;

    if (!baseUrl) {
        if (!fs.existsSync(path.join(root, 'dist', 'compose', 'index.es.js'))) {
            throw new Error('Artefatos de build ausentes em dist/. Execute "npm run build" antes de "npm run test:e2e".');
        }
        const reqPort = process.env.E2E_PORT ? Number(process.env.E2E_PORT) : 0;
        try {
            server = await createServer({
                root,
                configFile: false,
                server: { port: reqPort, host: '127.0.0.1', strictPort: reqPort !== 0 },
            });
            await server.listen();
        } catch (err) {
            if (err && err.code === 'EADDRINUSE') {
                throw new Error(`Conflito de porta na porta ${reqPort} ao iniciar o servidor E2E reproduzível.`);
            }
            throw err;
        }
        baseUrl = `http://127.0.0.1:${server.httpServer.address().port}/tests/e2e/pagination-stress.html`;
    }

    const browser = await puppeteer.launch({
        headless: 'new',
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--window-size=1280,1024'],
        defaultViewport: { width: 1280, height: 1024 }
    });
    const page = await browser.newPage();
    const consoleErrors = [];
    const pageErrors = [];
    const results = {};

    try {
        page.on('console', msg => {
            if (msg.type() === 'error') consoleErrors.push(msg.text());
        });
        page.on('pageerror', err => pageErrors.push(err.message));

        await page.goto(baseUrl, { waitUntil: 'networkidle0' });
        await page.waitForSelector('.ProseMirror', { timeout: 10000 });
        await waitStabilization(page);

        async function runTest(fixtureName, fixtureData) {
            console.log(`\n--- Testando ${fixtureName} ---`);
            const startTime = Date.now();
            const preStableJson = await page.evaluate((json) => {
                const ed = window.__stressLab.instance.editor;
                ed.commands.setContent(json);
                return ed.getJSON();
            }, fixtureData);

            const snapshot = await waitStabilization(page);
            const duration = Date.now() - startTime;

            console.log(`Estabilizado em ${duration}ms. Páginas: ${snapshot.pages.length}, Auto: ${snapshot.breaks.filter(b => b.origin !== 'manual').length}, Manual: ${snapshot.breaks.filter(b => b.origin === 'manual').length}`);

            const geom = await page.evaluate(() => ({
                sheets: document.querySelectorAll('.document-presentation-sheet').length,
                headers: document.querySelectorAll('.document-presentation-header').length,
                footers: document.querySelectorAll('.document-presentation-footer').length,
            }));

            assert.strictEqual(geom.sheets, snapshot.pages.length, `${fixtureName}: folhas renderizadas divergem do snapshot`);
            assert.strictEqual(geom.headers, snapshot.pages.length, `${fixtureName}: cabeçalhos divergentes`);
            assert.strictEqual(geom.footers, snapshot.pages.length, `${fixtureName}: rodapés divergentes`);

            const postJson = await page.evaluate(() => window.__stressLab.instance.editor.getJSON());
            assert.deepStrictEqual(postJson, preStableJson, `${fixtureName}: paginação alterou JSON documental`);

            const projOrig = projectConsumerSchemaSubset(fixtureData);
            const projPost = projectConsumerSchemaSubset(postJson);
            if (
                Array.isArray(projPost.content) &&
                Array.isArray(projOrig.content) &&
                projPost.content.length === projOrig.content.length + 1 &&
                projPost.content[projPost.content.length - 1]?.type === 'paragraph' &&
                !projPost.content[projPost.content.length - 1]?.content
            ) {
                projPost.content = projPost.content.slice(0, projOrig.content.length);
            }
            assert.deepStrictEqual(projPost, projOrig, `${fixtureName}: perda estrutural frente ao fixture projetado no schema`);

            let tableCheck = {};
            if (fixtureName === 'PE-L') {
                tableCheck = await page.evaluate(() => {
                    const tables = Array.from(document.querySelectorAll('.ProseMirror table'));
                    if (tables.length < 3) return { ok: false, error: 'Tabelas ausentes em PE-L' };
                    const bigTable = tables.reduce((a, b) => (b.querySelectorAll('tr').length > a.querySelectorAll('tr').length ? b : a), tables[0]);
                    const dataRows = bigTable.querySelectorAll('tr').length;
                    const rowSpacers = (window.__stressLab.getSnapshot()?.breaks || []).filter(b => b.renderer === 'table-row-spacer').length;
                    return { ok: dataRows >= 40 && rowSpacers > 0, tableCount: tables.length, dataRows, rowSpacers };
                });
                console.log(`PE-L Table Check: Tables=${tableCheck.tableCount}, DataRows=${tableCheck.dataRows}, RowSpacers=${tableCheck.rowSpacers}`);
                assert.strictEqual(tableCheck.ok, true, `PE-L falhou na validação tabular: ${JSON.stringify(tableCheck)}`);
            }

            results[fixtureName] = {
                duration,
                pages: snapshot.pages.length,
                autoBreaks: snapshot.breaks.filter(b => b.origin !== 'manual').length,
                manualBreaks: snapshot.breaks.filter(b => b.origin === 'manual').length,
                diagnostics: snapshot.diagnostics,
                geom,
                tableCheck,
                deepJsonEqual: true
            };
        }

        await runTest('PE-S', peS);
        await runTest('PE-M', peM);
        await runTest('PE-L', peL);

        console.log('\n--- Testando PE-L Edit + Undo ---');
        const beforeEditJson = await page.evaluate(() => window.__stressLab.instance.editor.getJSON());
        await page.click('.ProseMirror');
        await page.evaluate(() => window.__stressLab.instance.editor.commands.focus('end'));
        await new Promise(r => setTimeout(r, 650));
        await page.keyboard.type(' TESTE DE INSERCAO MANUAL ');
        const snapEdit = await waitStabilization(page);
        const editedHasText = await page.evaluate(() => window.__stressLab.instance.editor.state.doc.textContent.includes('TESTE DE INSERCAO MANUAL'));
        assert.strictEqual(editedHasText, true, 'PE-L-Edit: inserção via teclado ausente');

        await page.evaluate(() => window.__stressLab.instance.editor.commands.undo());
        const snapUndo = await waitStabilization(page);
        const undoJson = await page.evaluate(() => window.__stressLab.instance.editor.getJSON());
        assert.deepStrictEqual(undoJson, beforeEditJson, 'PE-L-Edit: Undo não restaurou JSON pré-edição');
        results['PE-L-Edit'] = {
            editPages: snapEdit.pages.length,
            undoPages: snapUndo.pages.length,
            editedHasText,
            deepUndoRestored: true
        };

        console.log('\n--- Testando Rollback / Descarte ---');
        const rollbackResult = await page.evaluate(() => {
            window.__stressLab.instance.destroy();
            return {
                success: true,
                domCleared: document.querySelector('.ProseMirror') === null && document.querySelector('.document-presentation-sheet') === null,
            };
        });
        assert.strictEqual(rollbackResult.domCleared, true, 'Rollback: DOM não limpo após destroy()');
        results['Rollback'] = rollbackResult;

        assert.strictEqual(consoleErrors.length, 0, `Erros de console durante E2E: ${consoleErrors.join('; ')}`);
        assert.strictEqual(pageErrors.length, 0, `Erros de página durante E2E: ${pageErrors.join('; ')}`);

        if (process.env.E2E_REPORT_PATH) {
            fs.writeFileSync(process.env.E2E_REPORT_PATH, JSON.stringify({ ...results, consoleErrors, pageErrors }, null, 2) + '\n');
        }
        console.log('\nE2E Stress Summary:', JSON.stringify(results));
    } catch (err) {
        console.error('E2E Stress Failed:', err);
        process.exitCode = 1;
    } finally {
        await browser.close();
        if (server) await server.close();
    }
})();
