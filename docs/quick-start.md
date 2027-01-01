# Quick Start — Guia de Início Rápido

Este guia monta um editor paginado em uma aplicação Vite com TypeScript, usando apenas as entradas públicas do pacote. Comece pela [composição coordenada](#composição-coordenada-v1--quick-start-primário). A [montagem manual](#composição-manual-avançada) e os [módulos isolados](#módulos-isolados) têm receitas próprias.

## 1. Preparação do Ambiente e Instalação

### Geração do Pacote Local

Use Git e Node.js 24 com npm, tomando o ambiente do CI como referência. Em uma pasta de trabalho, obtenha o repositório e gere o pacote local:

```sh
git clone https://github.com/JhonnyBCastro/document-editor.git
cd document-editor
npm ci
npm run build
npm pack
```

O manifesto declara `0.1.0-rc.4`, que gera `jhonny_bcastro-document-editor-0.1.0-rc.4.tgz`. Esse arquivo será instalado na aplicação consumidora. A publicação npm permanece suspensa. O [marco funcional descrito](provenance.md#marco-funcional-desta-documentação) e o histórico de tarballs estão em Proveniência.

### Estrutura da Aplicação Consumidora

A partir da raiz do repositório, crie uma pasta irmã para a aplicação e copie o tarball:

```sh
cd ..
mkdir document-editor-quickstart
cp document-editor/jhonny_bcastro-document-editor-0.1.0-rc.4.tgz document-editor-quickstart/
cd document-editor-quickstart
mkdir src
```

Nesta pasta, crie os arquivos a seguir.

`package.json`:
```json
{
  "name": "document-editor-quickstart",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "vite --host 127.0.0.1",
    "check": "tsc --noEmit",
    "build": "npm run check && vite build"
  },
  "dependencies": {
    "@jhonny_bcastro/document-editor": "file:./jhonny_bcastro-document-editor-0.1.0-rc.4.tgz",
    "@tiptap/core": "3.35.0",
    "@tiptap/pm": "3.35.0",
    "@tiptap/starter-kit": "3.35.0"
  },
  "devDependencies": {
    "typescript": "5.9.3",
    "vite": "6.4.5"
  }
}
```

Com o tarball ao lado de `package.json`, instale as dependências:
```bash
npm install
```

> **Ambiente de referência.** A receita usa Tiptap 3.35.0, TypeScript 5.9.3 e Vite 6.4.5, versões resolvidas no corte descrito. O percurso coordenado primário foi executado literalmente em um consumidor isolado com Node.js 24.22.3, npm 11.19.1 e Chromium 158.0.8127.88, usando o tarball gerado no corte `a8864424`. O clone da receita acompanha `main`. Para reproduzir a validação registrada, selecione esse commit antes de gerar o pacote. Consulte a [procedência, os resultados e as ressalvas do ensaio](provenance.md#validação-do-quick-start-primário). As verificações anteriores de consumo têm [ambientes e tarballs próprios](provenance.md#validação-do-consumidor-v1--encerramento-de-29102026). O manifesto declara peers Tiptap 2 e 3. A faixa declarada não é uma matriz de combinações verificadas.

### Configuração TypeScript e Tipos CSS

`tsconfig.json`:
```json
{
  "compilerOptions": {
    "target": "ES2020",
    "useDefineForClassFields": true,
    "module": "ESNext",
    "lib": ["ES2020", "DOM", "DOM.Iterable"],
    "skipLibCheck": true,
    "moduleResolution": "bundler",
    "resolveJsonModule": true,
    "isolatedModules": true,
    "strict": true,
    "noEmit": true,
    "noUncheckedSideEffectImports": true
  },
  "include": ["src"]
}
```

`src/vite-env.d.ts`:
```ts
/// <reference types="vite/client" />
```
*(Esta diretiva permite que o TypeScript reconheça as importações dos subpaths CSS `@jhonny_bcastro/document-editor/style.css` e `@jhonny_bcastro/document-editor/presentation.css`).*

---

## Composição coordenada V1 — Quick Start primário

A composição coordenada cria o Editor a partir das extensões e do conteúdo informados, aplica a geometria inicial e sincroniza as projeções com a Presentation. A [API](api.md#composição-coordenada-opcional) descreve a normalização das opções e o alcance da configuração durante a sessão.

### HTML (`index.html`)

```html
<!doctype html>
<html lang="pt-BR">
  <head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Primeiro editor — Document Editor Library</title>
  </head>
  <body>
    <button id="dispose" type="button">Encerrar editor</button>
    <p id="layout-status" role="status">Aguardando paginação.</p>
    <div id="document"></div>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
```

### TypeScript (`src/main.ts`)

```ts
import StarterKit from '@tiptap/starter-kit';
import { createDocumentEditor } from '@jhonny_bcastro/document-editor/compose';
import '@jhonny_bcastro/document-editor/style.css';
import '@jhonny_bcastro/document-editor/presentation.css';

const host = document.querySelector<HTMLElement>('#document');
if (!host) throw new Error('Elemento #document não encontrado.');

const status = document.querySelector<HTMLElement>('#layout-status');
const close = document.querySelector<HTMLButtonElement>('#dispose');

const instance = createDocumentEditor({
  host,
  extensions: [StarterKit],
  content: Array.from({ length: 64 }, (_, i) =>
    `<p>Parágrafo ${i + 1}. Edite este texto para observar a paginação.</p>`
  ).join(''),
  onLayoutStable(snapshot) {
    if (status) {
      status.textContent =
        `Folhas: ${snapshot.pages.length}. Diagnósticos: ${snapshot.diagnostics.length}.`;
    }
    if (snapshot.diagnostics.length) console.warn(snapshot.diagnostics);
  },
});

function dispose() {
  instance.destroy();
  if (close) close.disabled = true;
  if (status) status.textContent = 'Editor encerrado.';
}

close?.addEventListener('click', dispose, { once: true });
window.addEventListener('pagehide', dispose, { once: true });
if (import.meta.hot) import.meta.hot.dispose(dispose);
```

A factory já instala `PaginationExtension`. As duas folhas de estilo do pacote bastam para este exemplo.

### Comportamento CSS C-01 Nativo (`AUTO-CSS-C01 V1`) e Personalização Opcional

A biblioteca distribui os estilos do Core (`@jhonny_bcastro/document-editor/style.css`) e das folhas decorativas (`@jhonny_bcastro/document-editor/presentation.css`). **O import explícito de `@jhonny_bcastro/document-editor/style.css` continua obrigatório** tanto na **Composição Coordenada V1** quanto no **Core manual**. Na factory `createDocumentEditor`, o Tiptap é instanciado com `injectCSS: false`; já no consumo manual com `new Editor(...)`, a opção `injectCSS` pertence à configuração do `Editor` consumidor (`PaginationExtension` não impõe esse valor, e a campanha experimental contemplou consumo manual com `injectCSS` habilitado e desabilitado). Em qualquer modo, a eventual injeção de CSS do Tiptap não substitui a importação explícita de `@jhonny_bcastro/document-editor/style.css`.

Quando `@jhonny_bcastro/document-editor/style.css` está carregado, o comportamento **`CSS C-01`** passa a ser aplicado **nativamente por padrão** a todo editor que utilize `PaginationExtension`, por meio da classe interna `document-editor-paginated` adicionada pelo plugin à raiz editável:

- `.ProseMirror.document-editor-paginated` (`(0,2,0)`): aplica `word-wrap: break-word; white-space: pre-wrap; white-space: break-spaces;` em ordem de fallback, contribuindo para que palavras longas sem espaços quebrem na largura útil da folha e sequências de espaços mantenham caixas mensuráveis em `view.coordsAtPos()`.
- `.ProseMirror.document-editor-paginated pre` (`(0,2,1)`): aplica `white-space: pre-wrap;` para quebra de linhas longas em blocos `<pre><code>`.

Na integração padrão **não é necessário** declarar manualmente essas regras em `src/style.css`.

#### Personalização opcional pela cascata CSS

Não existe opção pública de desativação (`autoCSS` ou equivalente). Caso sua aplicação precise sobrescrever alguma dessas propriedades para um editor específico, importe seu stylesheet **após** `@jhonny_bcastro/document-editor/style.css` e utilize seletor escopado ao host (`>= (0,2,0)` para raiz ou `>= (0,2,1)` para `pre`, pois seletores simples `.ProseMirror` de `(0,1,0)` têm especificidade inferior):

```css
/* src/style.css: sobrescrita opcional, escopada ao host #document */
#document .ProseMirror {
  white-space: pre-wrap;
}
```

Para usar esse exemplo de personalização, crie `src/style.css` e importe `./style.css` após as folhas do pacote. Substituir propriedades que alteram métricas de linha e quebra exige considerar o impacto sobre a geometria medida pelo controlador. A omissão de `@jhonny_bcastro/document-editor/style.css` ou dos seus efeitos equivalentes corresponde ao controle experimental histórico `baseline` (sujeito a `{0,0,0,0}` em espaços colapsados) e não constitui configuração suportada; veja [Limitações](limitations.md) e [API](api.md#geometria-e-montagem).

### Executar a Aplicação

Na pasta consumidora, execute `npm run dev` e abra a URL que o Vite indicar. O editor deve mostrar o texto distribuído em mais de uma folha. Edite um parágrafo, acompanhe a próxima disposição no indicador e inspecione a lista de diagnósticos no console quando houver ocorrências. Use **Encerrar editor** para observar o descarte e encerre o servidor com `Ctrl+C`.

`npm run check` é a conferência de tipos da aplicação. `npm run build` encadeia essa conferência e o build do consumidor. A [Live Demo](../examples/live-demo/NOTES.md) é outro percurso, voltado a explorar a biblioteca compilada a partir do próprio repositório. A interface oferece edição tabular, importação e exportação de JSON, diagnósticos, Debug Overlay e impressão.

## Presets e configurações cotidianas

### Configuração de Dimensões e Margens (`layout.page`)

A propriedade `layout.page` aceita valores numéricos finitos em **CSS pixels** (96 DPI):

```ts
// Preset Carta / Letter (Padrão: 8.5" x 11" ≈ 816px x 1056px)
export const LETTER_PAGE = {
  width: 816,
  height: 1056,
  marginTop: 96,
  marginRight: 96,
  marginBottom: 96,
  marginLeft: 96,
  pageGap: 20,
};

// Preset A4 (210mm x 297mm ≈ 794px x 1123px)
export const A4_PAGE = {
  width: 794,
  height: 1123,
  marginTop: 96,
  marginRight: 96,
  marginBottom: 96,
  marginLeft: 96,
  pageGap: 24,
};
```

Para aplicar o preset A4 na Composição Coordenada:
```ts
const options: DocumentEditorOptions = {
  host,
  extensions: [StarterKit],
  layout: {
    page: A4_PAGE,
  },
  // ...
};
```

### Callbacks de Cabeçalho e Rodapé (`RunningContentContext`)

Os callbacks `renderHeader` e `renderFooter` recebem o contexto da folha atual e o elemento container `mountPoint`:
- `context.pageIndex`: Índice da página com base zero (`0, 1, 2...`).
- `context.totalPages`: Total de páginas emitidas no snapshot atual.
- `context.region`: `'header' | 'footer'`.
- `context.rect`: Retângulo da região reservada, calculado a partir das margens da página. A altura do conteúdo renderizado não altera essa reserva.

> **Atenção:** Os elementos renderizados são puramente visuais (`aria-hidden`). Não injete controles focáveis (inputs, botões navegáveis por tab) nem altere as margens externas do `mountPoint`.

---

## Preparar uma sessão de impressão

Use o Editor com a extensão de paginação inicializada. O helper prepara temporariamente a disposição e devolve o snapshot e a função de restauração. A aplicação decide se o resultado pode ser usado e coordena a impressão ou a geração de PDF.

```ts
import {
  preparePrintSession,
  type LayoutSnapshot,
} from '@jhonny_bcastro/document-editor';
import type { Editor } from '@tiptap/core';

async function imprimirDocumento(
  editor: Editor,
  imprimir: (snapshot: LayoutSnapshot) => Promise<void>,
) {
  const session = await preparePrintSession(editor);
  try {
    if (session.snapshot.diagnostics.length > 0) {
      console.warn('Examine os diagnósticos antes de imprimir.', session.snapshot.diagnostics);
      return;
    }
    await imprimir(session.snapshot);
  } finally {
    await session.restore();
  }
}
```

Passe `instance.editor` na composição coordenada ou seu Editor na montagem manual. A função `imprimir` pertence à aplicação e deve concluir quando for seguro restaurar a disposição de edição. O exemplo adota um critério conservador e interrompe a impressão diante de qualquer diagnóstico. Consulte o [contrato de impressão](api.md#preparação-de-impressão) para o bloqueio de sessão e o efeito sobre o `body`.

## Composição manual avançada

Caso sua aplicação necessite gerenciar diretamente os ciclos de vida, personalizar eventos do Tiptap ou desacoplar o container do Editor da camada de folhas, utilize a **Composição Manual**.

### HTML (`index.html`)

```html
<!doctype html>
<html lang="pt-BR">
  <head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Composição Manual</title>
  </head>
  <body>
    <div id="document" class="qs-frame">
      <div id="pages" class="qs-pages"></div>
      <div id="editor" class="qs-editor"></div>
    </div>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
```

### CSS Estrutural (`src/style.css`)

```css
body {
  margin: 0;
  padding: 24px;
  background: #e8e8e8;
  font-family: system-ui, sans-serif;
}

.qs-frame {
  position: relative;
  width: var(--page-width, 816px);
  min-height: var(--page-height, 1056px);
  margin-inline: auto;
}

.qs-pages {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 0;
}

.qs-editor {
  position: relative;
  z-index: 1;
}

.qs-editor > .ProseMirror {
  box-sizing: border-box;
  width: 100%;
  min-height: var(--page-height, 1056px);
  padding: var(--page-top, 96px) var(--page-right, 96px) var(--page-bottom, 96px) var(--page-left, 96px);
  margin: 0;
  background: transparent;
  color: #222;
  font-size: 16px;
  line-height: 1.5;
  /* As regras de quebra e espaços (CSS C-01) vêm nativamente de @jhonny_bcastro/document-editor/style.css */
}

.qs-editor p {
  margin: 0 0 1em;
}
```

### TypeScript (`src/main.ts`)

```ts
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import {
  PaginationExtension,
  type LayoutConfig,
  type LayoutSnapshot,
} from '@jhonny_bcastro/document-editor';
import '@jhonny_bcastro/document-editor/style.css';
import { createDocumentPresentation } from '@jhonny_bcastro/document-editor/presentation';
import '@jhonny_bcastro/document-editor/presentation.css';
// O CSS C-01 é fornecido nativamente via import '@jhonny_bcastro/document-editor/style.css' acima;
// import './style.css' é necessário aqui para as dimensões e aparência da montagem manual
import './style.css';

const frame = document.querySelector<HTMLElement>('#document')!;
const editorHost = document.querySelector<HTMLElement>('#editor')!;
const presentationHost = document.querySelector<HTMLElement>('#pages')!;

// Deriva a configuração a partir dos padrões públicos da extensão
const defaults = PaginationExtension.options.layout;
const layout: LayoutConfig = {
  ...defaults,
  page: { ...defaults.page, pageGap: 32 },
};

// Sincroniza as variáveis CSS da moldura com a geometria
const page = layout.page;
for (const [name, value] of Object.entries({
  width: page.width,
  height: page.height,
  top: page.marginTop,
  right: page.marginRight,
  bottom: page.marginBottom,
  left: page.marginLeft,
})) {
  frame.style.setProperty(`--page-${name}`, `${value}px`);
}

let disposed = false;
let latestSnapshot: LayoutSnapshot | undefined;

// 1. Inicializa a camada de apresentação
const presentation = createDocumentPresentation(presentationHost, {
  renderFooter: (context, mount) => {
    mount.textContent = `Página ${context.pageIndex + 1} de ${context.totalPages}`;
    mount.style.textAlign = 'right';
  },
});

// 2. Inicializa o Editor conectando o snapshot à apresentação
const editor = new Editor({
  element: editorHost,
  extensions: [
    StarterKit,
    PaginationExtension.configure({
      layout,
      onLayoutStable(snapshot) {
        if (disposed) return;
        latestSnapshot = snapshot;
        presentation.render(snapshot);

        // Atualiza a altura do frame conforme a última folha
        const last = snapshot.pages[snapshot.pages.length - 1];
        frame.style.minHeight = `${
          last ? last.sheetRect.top + last.sheetRect.height : page.height
        }px`;
      },
    }),
  ],
  content: '<h1>Documento</h1>' + Array.from({ length: 20 }, (_, i) =>
    `<p>Parágrafo ${i + 1}. Conteúdo para demonstrar a paginação contínua.</p>`
  ).join(''),
});

// 3. Função de descarte limpo
export function dispose() {
  if (disposed) return;
  disposed = true;
  editor.destroy();
  presentation.destroy();
}

window.addEventListener('pagehide', dispose, { once: true });
if (import.meta.hot) import.meta.hot.dispose(dispose);
```

### Coerência Geométrica da Montagem Manual

| Elemento | Relação e Contrato |
|---|---|
| **Frame (`.qs-frame`)** | Posicionamento relativo; largura correspondente à folha (`page.width`); sem padding ou borda próprios. |
| **Pages Host (`.qs-pages`)** | Posicionamento absoluto com `inset: 0` e `pointer-events: none` para ficar sob o texto. |
| **Editor Host (`.qs-editor`)** | Posicionamento relativo com `z-index: 1`; fluxo normal. |
| **ProseMirror (`.ProseMirror`)** | `box-sizing: border-box`; fundo transparente; padding correspondente exatamente às margens da página. |
| **Folhas (`sheetRect`)** | Posicionadas de forma absoluta pela Presentation no top local `i * (height + pageGap)`. |

---

## Módulos Isolados

### Core Isolado (Cálculo sem Desenho de Folhas)

Útil para aplicações que desejam obter os pontos de quebra e snapshots sem desenhar as folhas da Presentation. A medição continua dependendo de um editor montado no DOM: configure sua largura e padding conforme `layout.page`, como na receita manual acima. O import `style.css` não configura essas dimensões:

```ts
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { PaginationExtension, type LayoutSnapshot } from '@jhonny_bcastro/document-editor';
import '@jhonny_bcastro/document-editor/style.css';

let currentSnapshot: LayoutSnapshot | undefined;

const editor = new Editor({
  element: document.querySelector<HTMLElement>('#editor')!,
  extensions: [
    StarterKit,
    PaginationExtension.configure({
      onLayoutStable(snapshot) {
        currentSnapshot = snapshot;
        console.log('Quebras calculadas:', snapshot.breaks.length);
      },
    }),
  ],
  content: '<p>Texto sob análise de paginação.</p>',
});
```

### Presentation Isolada (Visualização de Projeções Externas)

Útil para renderizar projeções de páginas pré-calculadas ou recebidas de um backend sem instanciar um editor ProseMirror:

```ts
import { createDocumentPresentation } from '@jhonny_bcastro/document-editor/presentation';
import '@jhonny_bcastro/document-editor/presentation.css';
import type { LayoutSnapshot } from '@jhonny_bcastro/document-editor';

const host = document.querySelector<HTMLElement>('#pages')!;
const presentation = createDocumentPresentation(host, {
  renderFooter(context, mount) {
    mount.textContent = `Página ${context.pageIndex + 1} de ${context.totalPages}`;
  },
});

// Fornece um snapshot previamente calculado
presentation.render(externalSnapshot);
```

---

## Debug Overlay V1 (Opcional)

A camada diagnóstica visual opcional (`Debug Overlay V1`) permanece desabilitada por padrão e permite inspecionar visualmente folhas projetadas, regiões reservadas (`header`/`footer`), área útil nominal, gaps e metadados da última publicação recebida (aplicando fallback compacto ou omissão visual controlada quando não houver reserva nominal livre sem invadir a área útil), sem solicitar recálculo ao Core nem modificar o documento JSON.

### 1. Provisionamento na Composição Coordenada (`createDocumentEditor`)

Importe explicitamente `@jhonny_bcastro/document-editor/style.css` e `@jhonny_bcastro/document-editor/presentation.css`:

```ts
import StarterKit from '@tiptap/starter-kit';
import {
  createDocumentEditor,
  type DocumentEditorOptions,
} from '@jhonny_bcastro/document-editor/compose';
import '@jhonny_bcastro/document-editor/style.css';
import '@jhonny_bcastro/document-editor/presentation.css';

const host = document.querySelector<HTMLElement>('#document')!;

const options: DocumentEditorOptions = {
  host,
  extensions: [StarterKit],
  content: '<p>Documento sob inspeção diagnóstica.</p>',
  debugOverlay: {
    enabled: false, // Provisionada e inicialmente desabilitada (retém o último snapshot)
    onError(context) {
      console.warn('Falha diagnóstica isolada:', context.operation, context.error);
    },
  },
};

const instance = createDocumentEditor(options);

// Habilitação e desabilitação dinâmicas sem acionar recálculo do Core:
instance.debugOverlay?.setEnabled(true);
const ativo = instance.debugOverlay?.isEnabled() ?? false;

// Marcação explícita da cópia retida após mudança externa fora do editor:
instance.debugOverlay?.invalidate('external_css_change');

// Desabilitação preservando a retenção da última publicação:
instance.debugOverlay?.setEnabled(false);

// O descarte coordenado também limpa e remove a camada diagnóstica:
instance.destroy();
```

### 2. Montagem Independente (`createDocumentDebugOverlay`)

Em montagens manuais ou isoladas, o host da overlay deve compartilhar origem e escala com `DocumentLayoutSpace` (sem somar novamente `pageGap`):

```ts
import {
  createDocumentDebugOverlay,
  type DocumentDebugOverlayOptions,
} from '@jhonny_bcastro/document-editor/presentation';
import '@jhonny_bcastro/document-editor/presentation.css';
import type { LayoutSnapshot } from '@jhonny_bcastro/document-editor';

const overlayHost = document.querySelector<HTMLElement>('#overlay-host')!;
const overlayOptions: DocumentDebugOverlayOptions = {
  enabled: true,
  onError(context) {
    console.warn('Erro diagnóstico:', context.operation, context.error);
  },
};

const overlay = createDocumentDebugOverlay(overlayHost, overlayOptions);

// Encaminha cada LayoutSnapshot publicado pelo Core/Editor sem alterar geometria:
export function updateOverlay(snapshot: LayoutSnapshot) {
  overlay.render(snapshot);
}

// Descarte independente da overlay isolada (não produz DocumentEditorCleanupReport):
export function disposeOverlay() {
  overlay.destroy();
}
```

---

## 4. Próximos Passos e Referências

- **[Referência Completa de API](api.md):** Tipagem detalhada de `DocumentEditorOptions`, tratamento de incidentes e métodos auxiliares como `whenLayoutStable`.
- **[Limitações Técnicas Conhecidas](limitations.md):** Reatividade documental, regras para tabelas e blocos indivisíveis.
- **[Demonstração Interativa (Live Demo)](../examples/live-demo/NOTES.md):** Aplicação executável localmente para testar os fluxos interativos.
