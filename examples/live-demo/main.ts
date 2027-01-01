import { Editor, Node, type JSONContent } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { Table, TableRow, TableHeader, TableCell } from '@tiptap/extension-table';
import { PaginationExtension, preparePrintSession, type LayoutSnapshot } from '@jhonny_bcastro/document-editor';
import { createDocumentDebugOverlay, createDocumentPresentation, type RunningContentContext } from '@jhonny_bcastro/document-editor/presentation';
import { createDocumentEditor } from '@jhonny_bcastro/document-editor/compose';
import '@jhonny_bcastro/document-editor/style.css';
import '@jhonny_bcastro/document-editor/presentation.css';
import './demo.css';
import { ExemplarAttributes, readDocument } from './document-json';

declare const __DEMO_COMMIT__: string | null;

declare global {
  interface Window {
    // Inspeção da aplicação e compatibilidade com o ponteiro do checker histórico.
    __editor?: Editor;
    __snap?: LayoutSnapshot;
  }
}

function element<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Elemento #${id} ausente.`);
  return node as T;
}

const stage = element('stage');
const flow = element<HTMLSelectElement>('flow');
const message = element('message');
const diagnostics = element('diag');
const diagnosticCodes = element('diagnostic-codes');
const overlayToggle = element<HTMLButtonElement>('overlay');
const app = element('app');
const viewport = element('viewport');
let overlayEnabled = false;
let setOverlayEnabled: ((enabled: boolean) => void) | undefined;
const dialog = element<HTMLDialogElement>('import-dialog');
const file = element<HTMLInputElement>('file');
const fileName = element('file-name');
const json = element<HTMLTextAreaElement>('json');
const applyImport = element<HTMLButtonElement>('apply-import');
const jsonError = element('json-error');
let disposeCurrent: (() => void) | undefined;

element('provenance').textContent = __DEMO_COMMIT__
  ? `Biblioteca compilada neste checkout · commit-base ${__DEMO_COMMIT__}`
  : 'Biblioteca compilada a partir das fontes locais';

const PageBreak = Node.create({
  name: 'pageBreak',
  group: 'block',
  atom: true,
  parseHTML: () => [{ tag: 'div.page-break' }, { tag: 'div[data-type="page-break"]' }],
  renderHTML: () => ['div', { class: 'page-break', 'data-type': 'page-break' }],
});

const extensions = [StarterKit, PageBreak, Table.configure({ resizable: false }),
  TableRow, TableHeader, TableCell, ExemplarAttributes];
const defaults = PaginationExtension.options.layout;
const page = { ...defaults.page, pageGap: 28 };
const layout = { ...defaults, page };
stage.style.setProperty('--page-width', `${page.width}px`);
stage.style.setProperty('--page-margin',
  [page.marginTop, page.marginRight, page.marginBottom, page.marginLeft].map(value => `${value}px`).join(' '));

function paragraph(text: string): JSONContent {
  return { type: 'paragraph', content: [{ type: 'text', text }] };
}

const textSample: JSONContent = {
  type: 'doc',
  content: Array.from({ length: 60 }, (_, i) =>
    paragraph(`Parágrafo ${i + 1}. ` + 'Edite este texto para observar a disposição. '.repeat(4))),
};

const tableSample: JSONContent = {
  type: 'doc',
  content: [
    ...textSample.content!.slice(0, 12),
    {
      type: 'table',
      content: Array.from({ length: 5 }, (_, row) => ({
        type: 'tableRow',
        content: Array.from({ length: 3 }, (_, col) => ({
          type: 'tableCell',
          content: [paragraph(`Linha ${row + 1}, célula ${col + 1}. ` +
            'Edite o conteúdo desta célula. '.repeat(row === 1 ? 15 : 4))],
        })),
      })),
    },
    paragraph('Conteúdo após a tabela.'),
  ],
};

const examples: Record<string, JSONContent> = {
  empty: { type: 'doc', content: [{ type: 'paragraph' }] },
  mini: textSample,
  code: {
    type: 'doc',
    content: [
      paragraph('Edite o bloco para observar espaços, quebras de linha e paginação.'),
      { type: 'codeBlock', content: [{ type: 'text', text: 'function exemplo() {\n  return "dois  espaços";\n}' }] },
      paragraph('Conteúdo após o bloco de código.'),
    ],
  },
  table: tableSample,
};

function renderFooter(context: RunningContentContext, mount: HTMLElement) {
  mount.textContent = `Página ${context.pageIndex + 1} de ${context.totalPages}`;
  mount.style.textAlign = 'right';
}

function showSnapshot(snapshot: LayoutSnapshot) {
  window.__snap = snapshot;
  const codes = snapshot.diagnostics.map(diagnostic => `${diagnostic.code} @ ${diagnostic.pos}`);
  diagnostics.textContent = [
    `Revisão ${snapshot.revision}`, `${snapshot.pages.length} pág.`, `${snapshot.breaks.length} quebra(s)`,
  ].join(' · ');
  diagnosticCodes.textContent = codes.length ? `Diagnósticos: ${codes.join(', ')}` : '';
  diagnosticCodes.hidden = codes.length === 0;
}

function markPending() {
  window.__snap = undefined;
  diagnostics.textContent = 'Atualizando paginação…';
  diagnosticCodes.hidden = true;
}

function syncToolbar() {
  const editor = window.__editor;
  document.querySelectorAll<HTMLButtonElement>('[data-command], [data-document-action]').forEach(button => {
    button.disabled = !editor || (button.hasAttribute('data-table') && !editor.isActive('table'));
  });
}

function dispose() {
  disposeCurrent?.();
  disposeCurrent = undefined;
  setOverlayEnabled = undefined;
  window.__editor = undefined;
  window.__snap = undefined;
  syncToolbar();
}

function mountManual(content: JSONContent): Editor {
  const pages = document.createElement('div');
  pages.id = 'presentation-host';
  const mount = document.createElement('div');
  mount.id = 'editor';
  stage.append(pages, mount);
  const presentation = createDocumentPresentation(pages, { renderFooter });
  const overlay = createDocumentDebugOverlay(stage, { enabled: overlayEnabled });
  let editor: Editor;
  try {
    editor = new Editor({
      element: mount,
      extensions: [...extensions, PaginationExtension.configure({
        layout,
        onLayoutStable(snapshot) {
          presentation.render(snapshot);
          overlay.render(snapshot);
          const last = snapshot.pages.at(-1);
          stage.style.minHeight = `${last ? last.sheetRect.top + last.sheetRect.height : page.height}px`;
          showSnapshot(snapshot);
        },
      })],
      content,
    });
  } catch (error) {
    overlay.destroy();
    presentation.destroy();
    throw error;
  }
  setOverlayEnabled = enabled => overlay.setEnabled(enabled);
  disposeCurrent = () => {
    try {
      editor.destroy();
    } finally {
      try { overlay.destroy(); } finally { presentation.destroy(); }
    }
  };
  return editor;
}

function start(content: JSONContent) {
  dispose();
  stage.replaceChildren();
  stage.style.minHeight = '';
  stage.className = flow.value;
  markPending();
  if (flow.value === 'manual') {
    window.__editor = mountManual(content);
  } else {
    const instance = createDocumentEditor({
      host: stage,
      extensions,
      content,
      layout: { page },
      renderFooter,
      onLayoutStable: showSnapshot,
      debugOverlay: { enabled: overlayEnabled },
      onError(incident) {
        message.textContent = `Incidente ${incident.operation}: ${incident.primary.phase} (${incident.state}).`;
        console.error('Incidente da composição:', incident);
      },
    });
    disposeCurrent = () => instance.destroy();
    setOverlayEnabled = enabled => instance.debugOverlay?.setEnabled(enabled);
    window.__editor = instance.editor;
  }
  window.__editor.on('selectionUpdate', syncToolbar);
  window.__editor.on('transaction', syncToolbar);
  window.__editor.on('update', markPending);
  syncToolbar();
}

function runCommand(command: string, editor: Editor) {
  const chain = editor.chain().focus();
  switch (command) {
    case 'bold': return chain.toggleBold().run();
    case 'italic': return chain.toggleItalic().run();
    case 'heading1': return chain.toggleHeading({ level: 1 }).run();
    case 'heading2': return chain.toggleHeading({ level: 2 }).run();
    case 'bulletList': return chain.toggleBulletList().run();
    case 'orderedList': return chain.toggleOrderedList().run();
    case 'codeBlock': return chain.toggleCodeBlock().run();
    case 'undo': return chain.undo().run();
    case 'redo': return chain.redo().run();
    case 'pageBreak': return chain.insertContent([{ type: 'pageBreak' }, { type: 'paragraph' }]).run();
    case 'insertTable': return chain.insertTable({ rows: 3, cols: 3, withHeaderRow: false }).run();
    case 'addRowAfter': return chain.addRowAfter().run();
    case 'deleteRow': return chain.deleteRow().run();
    case 'addColumnAfter': return chain.addColumnAfter().run();
    case 'deleteColumn': return chain.deleteColumn().run();
    case 'deleteTable': return chain.deleteTable().run();
    default: return false;
  }
}

function showImportError(error: unknown) {
  jsonError.textContent = `Importação recusada. ${error instanceof Error ? error.message : String(error)}`;
  jsonError.hidden = false;
}

function clearImportError() {
  jsonError.textContent = '';
  jsonError.hidden = true;
}

flow.addEventListener('change', () => start(window.__editor?.getJSON() ?? textSample));
document.querySelectorAll<HTMLButtonElement>('[data-sample]').forEach(button => {
  button.onclick = () => {
    const content = examples[button.dataset.sample ?? ''];
    if (!content || !window.__editor?.commands.setContent(content)) return;
    viewport.scrollTo(0, 0);
    message.textContent = `Exemplo carregado: ${button.textContent?.trim()}.`;
  };
});
document.querySelectorAll<HTMLButtonElement>('[data-command]').forEach(button => {
  button.onclick = () => {
    const editor = window.__editor;
    if (editor && !runCommand(button.dataset.command ?? '', editor)) {
      message.textContent = 'Comando indisponível na seleção atual.';
    }
  };
});

element('import').onclick = () => {
  json.value = '';
  fileName.textContent = '';
  clearImportError();
  dialog.showModal();
};
element('choose-file').onclick = () => file.click();
element('cancel-import').onclick = () => dialog.close();
file.onchange = async () => {
  const selected = file.files?.[0];
  file.value = '';
  if (!selected) return;
  clearImportError();
  applyImport.disabled = true;
  try {
    json.value = await selected.text();
    fileName.textContent = selected.name;
  } catch (error) {
    showImportError(error);
  } finally {
    applyImport.disabled = false;
  }
};
applyImport.onclick = () => {
  const editor = window.__editor;
  if (!editor) return;
  clearImportError();
  try {
    const content = readDocument(json.value, editor.schema);
    if (!editor.commands.setContent(content, { errorOnInvalidContent: true })) {
      throw new Error('O editor recusou a substituição.');
    }
    dialog.close();
    viewport.scrollTo(0, 0);
    message.textContent = 'JSON importado. As exportações são novas cópias.';
  } catch (error) {
    showImportError(error);
  }
};
element('export').onclick = () => {
  if (!window.__editor) return;
  const content = JSON.stringify(window.__editor.getJSON(), null, 2);
  const url = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `documento-demo-${Date.now()}.json`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
  message.textContent = 'Cópia JSON exportada.';
};

overlayToggle.onclick = () => {
  overlayEnabled = !overlayEnabled;
  setOverlayEnabled?.(overlayEnabled);
  overlayToggle.setAttribute('aria-pressed', String(overlayEnabled));
  overlayToggle.textContent = overlayEnabled ? 'Overlay ON' : 'Overlay OFF';
};
element('print').onclick = async () => {
  const editor = window.__editor;
  if (!editor || app.inert) return;
  app.inert = true;
  try {
    const session = await preparePrintSession(editor);
    try {
      if (session.snapshot.diagnostics.length > 0) {
        message.textContent = 'Impressão interrompida: ' + session.snapshot.diagnostics.map(item => item.code).join(', ') + '.';
        return;
      }
      window.print();
    } finally {
      await session.restore();
    }
  } catch (error) {
    message.textContent = `Não foi possível preparar ou restaurar a impressão: ${String(error)}`;
  } finally {
    app.inert = false;
  }
};

window.addEventListener('pagehide', dispose, { once: true });
if (import.meta.hot) import.meta.hot.dispose(dispose);
start(textSample);
