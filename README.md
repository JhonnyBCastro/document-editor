# Document Editor Library

Biblioteca de paginação para editores Tiptap/ProseMirror. Durante a edição, calcula como distribuir o conteúdo pelas folhas, aplica quebras automáticas por meio de decorações e fornece as projeções usadas para desenhá-las. O documento persistido permanece contínuo. A aplicação fornece a interface completa de edição, incluindo menus, ferramentas de formatação e regras de negócio.

## Como funciona a paginação?

A biblioteca mede o conteúdo no DOM e escolhe fronteiras segundo a geometria de página e as políticas aplicáveis. No texto, pode considerar linhas órfãs e viúvas e manter um título com o parágrafo seguinte. Uma quebra de página explícita pertence ao documento e requer um nó no schema da aplicação.

Para **tabelas planas elegíveis**, há políticas de transporte de unidades inteiras, fragmentação dentro de células ou linhas, continuidade do fluxo e representação visual dos fragmentos. As operações disponíveis dependem da estrutura, do conteúdo e da geometria. Um conteúdo indivisível maior que a área útil pode exceder a página. Os recortes tabulares e as condições de recusa estão na [matriz de elegibilidade](docs/limitations.md#elegibilidade-tabular).

Alterações documentais pertinentes podem reagendar a paginação. Em documentos extensos, o Core pode reaproveitar decisões de um prefixo já convergido quando suas condições de validade permanecem satisfeitas. Entre determinados passes, pode devolver o controle ao navegador para dar oportunidade ao tratamento de entradas e retomar o cálculo se a rodada continuar válida. Um passe ainda pode ocupar a thread principal, e a emissão pode conter um resultado parcial com diagnósticos.

## Escolher a integração

| Responsabilidade | O que faz |
| --- | --- |
| **Core** | Mede, decide as quebras, aplica os efeitos estruturais e publica snapshots com projeções. |
| **Presentation** | Desenha folhas e regiões reservadas a partir das projeções recebidas. |
| **Compose** | Cria o Editor Tiptap e coordena a montagem, a atualização visual e o descarte dos recursos da composição. |
| **Aplicação** | Define schema, conteúdo, persistência e experiência de edição. Na montagem manual, também coordena os componentes e sua geometria. |

Use a **composição coordenada** para começar com um Editor criado por `createDocumentEditor`. Use a **montagem manual** para configurar seu Editor e conectar explicitamente Core e Presentation. O **Core isolado** pode calcular a disposição em um Editor montado no DOM sem desenhar folhas. A **Presentation isolada** pode desenhá-las a partir de projeções compatíveis fornecidas pela aplicação. Veja os [percursos de integração](docs/quick-start.md).

## Começar

O pacote se chama `@jhonny_bcastro/document-editor` e declara a versão `0.1.0-rc.4`. O [Quick Start](docs/quick-start.md) parte do código-fonte em `main` e ensina a gerar um tarball local e instalá-lo em uma aplicação consumidora separada. A publicação no npm permanece suspensa.

Com o pacote instalado, crie um host `<div id="document"></div>` e monte a composição:

```ts
import StarterKit from '@tiptap/starter-kit';
import { createDocumentEditor } from '@jhonny_bcastro/document-editor/compose';
import '@jhonny_bcastro/document-editor/style.css';
import '@jhonny_bcastro/document-editor/presentation.css';

const host = document.querySelector<HTMLElement>('#document');
if (!host) throw new Error('Elemento #document não encontrado.');

const instance = createDocumentEditor({
  host,
  extensions: [StarterKit],
  content: Array.from({ length: 64 }, (_, i) =>
    `<p>Parágrafo ${i + 1}. Edite este texto para observar a paginação.</p>`
  ).join(''),
});
```

A factory instala a própria extensão de paginação. Use `instance.editor` para acessar o Editor e chame `instance.destroy()` ao desmontar o componente. A [receita completa](docs/quick-start.md#composição-coordenada-v1--quick-start-primário) inclui observação da disposição e descarte.

## Recursos da biblioteca

| Recurso | Como usar |
| --- | --- |
| **Preparação para impressão e PDF** | Prepare e restaure a disposição com `preparePrintSession` e `restore()`. A aplicação coordena a impressão ou o fluxo de geração de PDF. Consulte a [receita](docs/quick-start.md#preparar-uma-sessão-de-impressão). |
| **Cabeçalhos e rodapés** | Personalize o conteúdo visual por folha com callbacks. A reserva deriva das margens. Consulte a [receita de personalização](docs/quick-start.md#callbacks-de-cabeçalho-e-rodapé-runningcontentcontext). |
| **Debug Overlay** | Inspecione visualmente as projeções recebidas. O recurso pode ser provisionado na factory ou montado separadamente. Consulte o [guia de uso](docs/quick-start.md#debug-overlay-v1-opcional). |
| **Observação da disposição** | Receba snapshots pelo callback `onLayoutStable` ou aguarde uma disposição com `whenLayoutStable(editor)`, que pode agendar um cálculo. O snapshot inclui páginas, quebras, revisão e diagnósticos. O resultado descreve a disposição publicada nos termos da [API](docs/api.md#snapshots-e-estabilidade). |

## Limites essenciais

- **Geometria.** O cálculo depende do DOM, dos estilos e das fontes. A observação de mudanças externas é localizada. A montagem manual precisa alinhar os hosts à geometria usada pelo Core.
- **Conteúdo.** Fragmentação depende de schema e elegibilidade. Imagens, NodeViews e blocos indivisíveis não têm fragmentação geral.
- **Estabilidade e impressão.** A biblioteca pode emitir uma disposição parcial ou manter uma espera pendente nos caminhos documentados. Consulte os diagnósticos antes de decidir usar o resultado, sobretudo para impressão integral.

Use a [Live Demo](examples/live-demo/NOTES.md) para experimentar a edição paginada com seus próprios documentos JSON, editar tabelas e inspecionar a disposição com o Debug Overlay. A Demo é executada a partir do checkout local.

Veja as [limitações](docs/limitations.md), a [API](docs/api.md), a [arquitetura](docs/architecture.md) e a [proveniência](docs/provenance.md). Para trabalhar na própria biblioteca, consulte [Desenvolvimento](docs/development.md).

## Licença

[MIT](LICENSE), Copyright (c) 2026 Jhonny B. Castro.
