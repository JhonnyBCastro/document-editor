# API

Base canônica documental adotada como ponto de partida da preparação `AUTO-CSS-C01 V1` em `24/11/2026` (branch `main`): `fa199af49d0adabbd15d1a244b919451ff2a4d27`, tree `894f8badd5bd0cb83b3ad2f9c61deae582aad196` (após incorporação da linha `feature/compose-next` via Pull Request #3, correção de widow prevention no commit `90cc59b`, iniciativa F3 via Pull Request #16, consolidação documental R2 via Pull Request #20, manutenção pós-F3 via Pull Requests #21, #19 e #22 sobre o marco funcional pós-F3 `977f106c2fcf46771f46ae3a40813ddbc24f1297`, e consolidação documental pós-F3 via Pull Request #23). Esse registro histórico não estabelece o estado remoto de versões posteriores, e as entradas declaradas no [manifesto](../package.json) identificam a versão do pacote sem comprovar publicação npm.

Para instalação, schema, hosts e CSS, comece pelo [Quick Start](quick-start.md). Os exemplos usam somente entradas do pacote local identificado, não fontes ou a Live Demo.

## Composição coordenada opcional

O subpath público `@jhonny_bcastro/document-editor/compose` é ESM exclusivo. Não altera os quatro exports preexistentes. Os estilos são consumidos separadamente por `@jhonny_bcastro/document-editor/style.css` e `@jhonny_bcastro/document-editor/presentation.css`; a composição usa `injectCSS: false` no Editor.

### Assinatura e opções

```ts
import type {
  DocumentEditorOptions,
  DocumentEditorInstance,
  DocumentEditorIncident,
  DocumentEditorCleanupReport,
} from '@jhonny_bcastro/document-editor/compose';

// Assinatura pública; não é uma segunda implementação.
declare function createDocumentEditor(
  options: DocumentEditorOptions,
): DocumentEditorInstance;
```

O retorno expõe `readonly editor: Editor`, `readonly debugOverlay?: DocumentEditorDebugOverlayControl` (exclusivamente quando `options.debugOverlay` é fornecido) e `destroy(): void`. O host é `options.host`, não um argumento posicional. Não há getter de estado/snapshot, método próprio de renderização, adoção de Editor existente ou atualização dinâmica de layout.

| Opção | Tipo e alcance |
|---|---|
| `host` | `HTMLElement` obrigatório; destino dos nós próprios da composição. |
| `content`, `extensions`, `editable`, `autofocus`, `parseOptions` | Reutilizam os tipos das propriedades homônimas de `EditorOptions`. A composição instala sua própria paginação e normaliza `autofocus` omitido ou `undefined` para `false`, preservando integralmente qualquer valor explícito fornecido pelo consumidor (`false`, `null`, `true`, números, `'start'`, `'end'`, `'all'`). |
| `layout.page` | Subconjunto parcial de `width`, `height`, `marginTop`, `marginRight`, `marginBottom`, `marginLeft` e `pageGap`, todos numéricos opcionais. Não é DeepPartial genérico do Core. |
| `renderHeader`, `renderFooter` | `(context: RunningContentContext, mountPoint: HTMLElement) => void \| Disposer`. |
| `debugOverlay` | `DocumentEditorDebugOverlayOptions` opcional (`enabled?: boolean`, `onError?: (context: DocumentDebugOverlayErrorContext) => void`). Quando omitido, nenhuma camada diagnóstica é criada. |
| `onLayoutStable` | `(snapshot: LayoutSnapshot) => void`. |
| `onError` | `(incident: DocumentEditorIncident) => void`. |

As definições completas estão nos [tipos públicos da composição](../src/compose/types.ts). Veja o [exemplo coordenado do Quick Start](quick-start.md#composição-coordenada-v1--quick-start-primário), validado em consumidor independente. O encerramento da validação anterior do pacote e seu histórico de proveniência estão registrados em [proveniência](provenance.md); não alteram estas assinaturas e regras.

### Normalização e rejeições

Os defaults são largura `816`, altura `1056`, margens `96` nos quatro lados e `pageGap: 20`, em CSS px. Uma propriedade numérica omitida ou `undefined` recebe seu default; frações válidas são preservadas.

Na implementação inspecionada, cada um dos sete campos numéricos passa pelo mesmo validador: strings, `null`, `NaN` e infinitos são rejeitados com `TypeError`, sem coerção. Largura e altura devem ser estritamente positivas; margens e gap podem ser zero, mas não negativos.

Também são rejeitados: `height + pageGap` não finito; `width - marginLeft - marginRight` não finito ou não positivo; `height - marginTop - marginBottom` não finito ou não positivo. Essa enumeração descreve as expressões efetivamente verificadas, sem prometer validação de toda grandeza derivada possível.

Chaves desconhecidas na raiz, em `layout` ou em `layout.page` são rejeitadas. Valores fornecidos para `layout` e `layout.page` devem ser objetos não nulos e não arrays. O tipo público exige `HTMLElement`; a checagem de runtime observa objeto não nulo e `nodeType === 1`, não uma certificação exaustiva de objetos que imitem elementos.

As rejeições preliminares ocorrem antes da montagem própria. A duplicação direta de paginação é verificada antes da construção; a detecção defensiva de extensões agrupadas ocorre após expansão, durante a inicialização, e pode exigir rollback. Não atribua ausência de efeitos a toda falha de inicialização.

O default de `runningContent` do Core conserva footer habilitado, texto `Página {page} de {total}` e alinhamento à direita. Isso não cria automaticamente o renderer de footer da Presentation; forneça `renderFooter` para o conteúdo dessa camada.

Na composição coordenada, omitir `autofocus` ou passar `undefined` resulta em `autofocus: false` repassado ao `Editor`, evitando foco e rolagem involuntários na montagem inicial. Valores explícitos permanecem preservados sem alteração. Essa normalização pertence exclusivamente à factory `createDocumentEditor` e não deve ser extrapolada automaticamente para instâncias criadas manualmente com `new Editor(...)` nos fluxos standalone ou manuais.

### Lifecycle e callbacks síncronos

A factory cria e coordena Editor, Presentation, wrapper e disposers conhecidos. Em uma publicação aceita, aplica a Presentation e o frame antes de encaminhar `onLayoutStable`, respeitando as guardas de terminalidade. Não acrescenta um agendamento público por `requestAnimationFrame`.

Os callbacks são síncronos. Promises retornadas não são aguardadas nem transformam a operação em assíncrona; não há garantia geral de captura de rejeições futuras. O retorno de renderer previsto pelo contrato é `void` ou função disposer.

`instance.destroy()` e a chamada direta `instance.editor.destroy()`, enquanto resolve para o interceptador instalado na instância, iniciam o encerramento coordenado. A terminalidade lógica bloqueia imediatamente novos encaminhamentos próprios da composição. Não comprova cessação universal da atividade interna do Core.

Quando existe operação síncrona ativa, a limpeza física pode ser adiada até sua saída normal ou excepcional, incluindo disposers recebidos tardiamente. Terminalidade não cancela a finalização pendente. Chamadas repetidas ou reentrantes não reiniciam o encerramento; a tentativa nativa de destruição é feita no máximo uma vez quando devida e alcançável.

As tentativas de limpeza dos recursos próprios conhecidos e alcançáveis são independentes: falha no Editor não dispensa Presentation, wrapper ou outros disposers alcançáveis. Remover o wrapper não confirma liberação de outros recursos. A interceptação não cobre referências nativas previamente capturadas, chamadas diretas ao protótipo ou substituições posteriores do método que a contornem. Não há promessa de limpeza universal de recursos externos ou desconhecidos.

### Incidentes — representação agrupada aprovada (Opção B)

| Campo | Semântica |
|---|---|
| `operation` | Contexto originador: `initialization`, `render` ou `destroy`. Rollback não é uma operação pública. |
| `primary` | Primeira ocorrência causal, com `error: unknown`, `phase` e `resource` opcional. Inclusive `throw undefined` é representável. |
| `secondaryFailures` | Ocorrências adicionais, preservando a causa principal e sem repetir a mesma ocorrência. Duas ocorrências podem lançar o mesmo objeto ou valor e continuar distintas. |
| `state` | `active` ou `closed` no momento da comunicação; não é consulta viva à composição. |
| `cleanup` | Resultado de limpeza dos recursos próprios conhecidos e aquisições parciais relevantes, com detalhe e limitações. |

As fases públicas são `composition-setup`, `editor-construction`, `presentation-render`, `running-content-render`, `frame-update`, `layout-callback`, `running-content-dispose`, `editor-destroy`, `presentation-destroy`, `debug-overlay-destroy` e `wrapper-remove`; os tipos de recurso conhecidos em `DocumentEditorResourceRef['kind']` são `'editor' | 'presentation' | 'wrapper' | 'running-content' | 'debug-overlay'`. Sua existência no tipo não torna válida toda combinação com uma operação: aplicam-se os caminhos e as regras do contrato ratificado. Consumidores TypeScript que empreguem checagens exaustivas (`switch` com verificação `never`) sobre versões anteriores dessas uniões devem tratar explicitamente `'debug-overlay-destroy'` e `'debug-overlay'`.

Uma falha de inicialização permanece `operation: 'initialization'` mesmo quando as falhas adicionais surgem no rollback. Uma falha de limpeza pode ser a principal quando origina o incidente; não é necessariamente secundária. As fases dos renderers e de seus disposers são distintas.

| `cleanup.status` | Critério |
|---|---|
| `not_required` | A operação não exigiu limpeza ou rollback. Não significa limpeza ainda pendente ou adiada. |
| `completed` | Liberação confirmada de todos os recursos próprios relevantes no conjunto delimitado, sem incerteza relevante nesse conjunto. |
| `incomplete` | Ao menos uma falha comprovada, mesmo que coexistam incertezas, que permanecem registradas. |
| `unconfirmed` | Nenhuma falha comprovada, mas existe liberação relevante sem confirmação suficiente. |

A precedência é `incomplete` sobre `unconfirmed` sobre `completed` quando há limpeza exigida. `not_required` representa ausência de necessidade, não um grau dessa precedência.

`cleanup.resources` distingue `released`, `failed` e `unconfirmed` por recurso conhecido. A mera existência de um valor truthy retornado pelo getter `editor.view` não confirma, isoladamente, aquisição efetiva da `EditorView` (por exemplo sob proxies de acesso do Tiptap 3 antes da montagem); a verificação interna exige confirmação segura da presença do nó DOM montado. Retorno normal de `destroy()` sem view efetivamente adquirida não confirma liberação de aquisições parciais do Editor (`unconfirmed`). O resultado de disposer audita a execução da função entregue à composição, não recursos privados arbitrários do consumidor. Resultados já obtidos são preservados sem repetir a tentativa.

`cleanup.limitations` explica alcance, inacessibilidade e incertezas relevantes; não substitui falhas estruturadas nem duplica desnecessariamente a lista por recurso. A agregação não oculta resultados individuais.

Falha em `onLayoutStable` produz incidente não fatal; sem pedido de encerramento, a composição continua ativa. O incidente original conserva `state: 'active'` mesmo se o consumidor chamar `destroy()` dentro de `onError`. Incidentes terminais são distintos. Se `onError` lançar, o fallback preserva o incidente original e identifica separadamente a exceção do observador, sem recursão. Na ausência do observador, há contingência operacional em `console.error`.

A limitação de observabilidade aceita para V1 é estrita: durante a comunicação de um incidente não fatal, com composição ativa, o consumidor solicita `destroy()` dentro de `onError` e esse encerramento produz um incidente terminal distinto. Nesse caso não há garantia de entrega programática do segundo incidente por nova chamada a `onError`; `console.error` é a contingência operacional acordada, após a saída da operação ativa, as tentativas de limpeza pendentes e a consolidação dos resultados. Não generalize a exceção para todo descarte em `onError`.

Após comunicar um incidente, a composição não modifica nem reutiliza sua estrutura publicada. `readonly` é uma restrição estática; essa regra não promete congelamento profundo em runtime, imutabilidade dos erros originais ou proteção contra mutações do consumidor.

## Core

Entrada: `@jhonny_bcastro/document-editor`; CSS: `@jhonny_bcastro/document-editor/style.css`.

O [barrel Core](../src/index.ts) exporta os tipos de `types.ts`, `PaginationExtension`, `PaginationPluginKey`, `whenLayoutStable` e `preparePrintSession`/`PrintSession`. `PaginationController` não é exportado por esse barrel. A bridge de decorações e o payload de publicação são mecanismos internos, não API de composição do consumidor.

### PaginationExtension

O consumidor cria seu Editor e schema. Quebras automáticas são decorações; o schema e a serialização do nó de quebra manual pertencem ao consumidor.

| Opção | Contrato atual |
|---|---|
| `layout` | `LayoutConfig`: `page`, `policies` e `runningContent`. Defaults da extensão: 816×1056 CSS px, margens 96, gap 20; cabeçalho desativado e rodapé configurado como `Página {page} de {total}`. A Presentation usa seus próprios callbacks para pintar running content. |
| `visualMode` | Somente `'composed'`, também usado por omissão. O controller rejeita outros valores com `TypeError`. |
| `manualBreakNodeName` | Default `pageBreak`. Nome do nó semântico que o consumidor deve fornecer no schema. |
| `onLayoutStable` | Callback com `LayoutSnapshot` ao fim de uma rodada local, inclusive quando há paginação parcial diagnosticada. Não constitui certificação geométrica. |

```ts
const pagination = PaginationExtension.configure({ visualMode: 'composed' });
```

Esse trecho pressupõe o import da extensão e sua inclusão nas extensões de um Editor. Não monta Presentation, schema, insets ou área de rolagem. Alterar opções depois da criação não troca o modo visual do controller. O uso direto do Core não monta a composição coordenada. A factory possui normalização parcial específica de `layout.page`; isso não cria DeepPartial genérico nem uma operação pública `updateLayout`.

### Configuração parcial: limite dos tipos atuais

No Tiptap 3.32.0 ensaiado, `configure` faz merge profundo em runtime, mas sua assinatura é `Partial<Options>`. O objeto `layout` continua tipado como `LayoutConfig` completo: passar apenas `layout.page.pageGap` produziu TS2740. Não se anuncia suporte tipado a DeepPartial por essa constatação.

Para personalizar só o gap sem repetir os defaults nem usar casts:

```ts
import { PaginationExtension, type LayoutConfig } from '@jhonny_bcastro/document-editor';
const defaults = PaginationExtension.options.layout;
const layout: LayoutConfig = { ...defaults, page: { ...defaults.page, pageGap: 32 } };
const pagination = PaginationExtension.configure({ layout });
```

O consumidor também precisa derivar seus estilos geométricos do mesmo `layout.page`, como no Quick Start. Alterar apenas o Core não atualiza automaticamente os hosts. Não existe `Core({ gap })`. A normalização parcial da factory é específica da composição coordenada descrita acima, não uma mudança implícita da API do Core.

### Geometria e montagem

O Core usa `height - marginTop - marginBottom` como altura útil nominal e `marginBottom + pageGap + marginTop` como deslocamento básico entre áreas de conteúdo. Sua origem vertical é `editorRect.top + marginTop`, em coordenadas da viewport; os deslocamentos estruturais já instalados são descontados das medidas. A largura do texto vem do DOM efetivo: `page.width` e as margens horizontais dimensionam as projeções, mas não configuram a largura ou o padding do Editor.

Na composição manual, o consumidor precisa manter largura e insets do Editor coerentes com `layout.page` e alinhar a origem dos hosts às projeções locais. O Core aplica decorações; a Presentation aplica os retângulos recebidos, sem medir ou corrigir esse alinhamento. O [Quick Start](quick-start.md#coerência-geométrica-da-montagem-manual) deriva os estilos de uma única configuração. Esse mapeamento manual é necessário nesse fluxo, não uma exigência de duplicar números independentes nem uma garantia automática de coerência. A geometria nominal não certifica cada corte físico.

Na composição coordenada, a factory cria seus recursos e deriva a geometria estrutural inicial de `layout.page`. A Presentation continua aplicando projeções, sem calcular paginação. As garantias da factory não são transferidas implicitamente ao Core ou à Presentation isolados. Estilos métricos e mudanças externas continuam sujeitos aos limites documentados.

#### Comportamento CSS C-01 nativo (`AUTO-CSS-C01 V1`) e diagnósticos de medição

Sob o contrato `AUTO-CSS-C01 V1` (`C-CSS-01` a `C-CSS-06`), `PaginationExtension` (tanto via Compose quanto em montagem manual) anexa por padrão a classe `document-editor-paginated` à raiz editável `.ProseMirror` (`props.attributes`), e `@jhonny_bcastro/document-editor/style.css` fornece nativamente as regras C-01 escopadas por esse marcador (`.ProseMirror.document-editor-paginated` e `.ProseMirror.document-editor-paginated pre`, especificidades `(0,2,0)` e `(0,2,1)`): `white-space: pre-wrap`, `white-space: break-spaces` e `word-wrap: break-word` na raiz editável, e `white-space: pre-wrap` em blocos `<pre>`.

A aplicação consumidora continua devendo importar explicitamente `@jhonny_bcastro/document-editor/style.css` (e `@jhonny_bcastro/document-editor/presentation.css` quando aplicável): `createDocumentEditor` instancia o Editor com `injectCSS: false`, enquanto no consumo manual a opção `injectCSS` pertence à configuração do `Editor` consumidor (`PaginationExtension` não impõe esse valor, tendo a campanha experimental validado consumo manual tanto com injeção habilitada quanto desabilitada). A eventual injeção de CSS do Tiptap é distinta da importação explícita do stylesheet público da biblioteca, e não há opção pública de desativação do CSS nativo na versão V1 (`D-02`).

Não é mais obrigatório declarar regras CSS C-01 manuais no stylesheet da aplicação para o uso padrão (`C-CSS-01` a `C-CSS-03`, detalhado no [Quick Start](quick-start.md#comportamento-css-c-01-nativo-auto-css-c01-v1-e-personalização-opcional)). Caso deseje sobrescrever alguma dessas propriedades, o consumidor deve declarar seletores com especificidade igual ou superior após o import de `@jhonny_bcastro/document-editor/style.css` (`C-CSS-04`), observando que alterações em propriedades que afetam quebra ou medição geométrica modificam as medições do motor e o modo `baseline` sem CSS C-01 não é suportado.

No tocante ao escopo visual entre múltiplas instâncias: observou-se isolamento CSS em editores externos independentes, enquanto em editores externos fisicamente aninhados dentro da raiz de um editor paginado (e.g. via `NodeView`) a raiz interna não recebe a classe `document-editor-paginated`, mas pode herdar `white-space` e `overflow-wrap` se não os redefinir e sofre aplicação direta do seletor descendente `.ProseMirror.document-editor-paginated pre` sobre elementos `<pre>` internos. Essa interferência CSS foi demonstrada sem falha funcional nem corrupção documental demonstradas, constituindo limitação aceita de forma delimitada em `D-01` (e não correção técnica). Já `@jhonny_bcastro/document-editor/presentation.css` permanece focado nos estilos de apresentação da casca e das páginas.

Quando não há CSS C-01 efetivo (por exemplo, se `@jhonny_bcastro/document-editor/style.css` for omitido ou sobrescrito de forma incompatível), sequências de espaços ou quebras podem colapsar no navegador gerando retângulos `{ top: 0, right: 0, bottom: 0, left: 0 }` em `coordsAtPos()` e blocos `<pre>` podem exceder a largura útil sem quebra automática de linha. Nas faixas degeneradas, o controlador aplica `findEquivalentValidCoords()` dentro de limites estritos de bloco, raio (`SCAN_STRIDE`) e tolerância de linha visual (`1 px` difuso quando há `visualLines` ou `<= 4 px` verticais, e recuperação unilateral restrita a bordas de espaços colapsados); quando não há vizinho equivalente seguro, rejeita quebras falsas, aplica paginação parcial na sub-região degenerada e emite `LAYOUT_DEGENERATE_COORDS` no `LayoutSnapshot`.

Mesmo com o CSS C-01 nativo ativo e decisões conhecidas de quebra preservadas, diagnósticos previstos pelo contrato podem ser emitidos conforme o estado encontrado no DOM ou nas iterações de cálculo: `LAYOUT_DEGENERATE_COORDS`, `LAYOUT_CONVERGENCE_LIMIT` (quando alterações geométricas persistem após `MAX_CONVERGENCE_PASSES = 3`, emitindo snapshot com estabilização parcial) e `LAYOUT_ITERATION_LIMIT` (quando o orçamento linear de iterações é atingido). Valores não finitos em `coordsAtPos()` (`NaN` ou `Infinity`) provocam aborto seguro do passe sem publicação de snapshot corrompido.

### Conteúdo e schema reconhecidos

O controller percorre posições ProseMirror e consulta `coordsAtPos`. Para nós chamados `paragraph` e `heading`, agrupa retângulos DOM de `Range.getClientRects()` para orientar as políticas de linhas; keep-with-next reconhece a relação heading/parágrafo. Renomear esses nós pode retirar esse tratamento especializado, mesmo que o schema continue válido.

O caminho tabular reconhece `table`, procura células `tableCell`/`tableHeader` e usa `TableMap`. Exige estrutura compatível com prosemirror-tables: tabela/linhas/células, `tableRole` apropriado e atributos como `colspan`, `rowspan` e `colwidth`. Só renomear um nó ou renderizar HTML de tabela não estabelece esse contrato. Para `tableHeader`, tabelas aninhadas, spans não unitários, conteúdo heterogêneo ou estruturas fora dos recortes delimitados abaixo, linhas maiores que a altura útil e certos grupos com rowspan podem ser bloqueados com diagnósticos (`TABLE_INTRAROW_UNSUPPORTED` / `ROWSPAN_GROUP_EXCEEDS_PAGE`, emitidos em `LayoutSnapshot.diagnostics`, que integra a superfície pública existente sem transformar classificações probatórias experimentais em API pública; estados de recusa são compartilhados entre famílias).

Nos recortes delimitados de tabelas planas não aninhadas com `tableCell` unitários (`colspan = 1`, `rowspan = 1`) contendo apenas parágrafos textuais simples (inclusive vazios e de uma linha):

- **Tabelas `1×1`:** com marks apenas em `{'underline', 'strike'}`, o Core determina automaticamente fronteiras intracelulares interbloco e intraparágrafo (`reasons: ['table_cell_intrapar_split']`, até `2` fronteiras internas e `<= 3` áreas úteis) e transporte admissível de entrada (`reasons: ['table_cell_start_transport']`), mantendo edição básica contígua via mediação de `ArrowLeft`/`ArrowRight`/`ArrowUp`/`ArrowDown`/`Home`/`End` na `PaginationExtension`.
- **Tabelas `1×N` (`N >= 2` células):** preserva-se o transporte integral (`reasons: ['table_integral_transport']`) quando `R < H <= U` em qualquer parágrafo textual admitido sem filtro restritivo de marks (mecanismo distinto da entrada/continuidade coordenada de linha); quando necessário fragmentar e todas as células atendem também `marks ⊆ {'underline', 'strike'}`, o coordenador interno (`TabularCoordinator` e `PlanningContext`, que não constituem novas APIs públicas) planeja fronteiras compartilhadas entre células (`reasons: ['table_cell_intrapar_split', 'table_row_intrapar_split']`) até o mesmo teto de `2` fronteiras internas (`<= 3` áreas úteis), revertendo apenas o escopo em excesso com `ROWSPAN_GROUP_EXCEEDS_PAGE` e preservando a continuidade do fluxo posterior admissível.
- **Tabelas planas multilinha textuais `M×N` (`M >= 2` linhas e `N >= 2` colunas):** o mesmo coordenador avalia linhas comuns sucessivamente (fragmentação até `2` fronteiras internas por linha / `<= 3` áreas úteis com `marks ⊆ {'underline', 'strike'}`). Em `ML02`, demonstram-se a fragmentação de `2` linhas sucessivas e as `4` fronteiras internas acumuladas na mesma tabela; em `ML04a`, demonstram-se a recusa legítima acima do teto (`TABLE_INTRAROW_UNSUPPORTED`), a reversão localizada apenas da linha recusada, a preservação do prefixo válido e a continuidade posterior no alcance exercitado. Enquanto houver recusa ativa (`status !== 'catchup_achieved'`), a medição linear em início de bloco (`Opção 1B`), a projeção excepcional (`computePostRefusalMinPageCount`, estendendo `pages` além de `breaks.length + 1` apenas para conteúdo posterior acomodável fora de unidades recusadas ativas) e a fórmula manual em `emitManualBreakAtNeutralY` (`status === 'pending'`, preservando `RET-01.1` e `TB-03`) sustentam contenção pós-recusa em `TERM-01`/`TERM-02`. Nos cenários pós-recusa com retomada exercitados, observou-se o retorno de `pages === breaks.length + 1`; já as transições internas de `catchup_achieved` permanecem estado interno não exposto no snapshot público, com cobertura e generalização ainda qualificadas em [Limitações](limitations.md).
- **Molduras, alinhamento contextual, camadas Compose e impressão gerida:** o acabamento visual minimalista por molduras (`.document-cell-fragment-frame`) e a classe contextual `td.document-fragmented-cell` (com `vertical-align: top` e ocultação de borda nativa durante a sobreposição) exigem `@jhonny_bcastro/document-editor/style.css` importado pelo consumidor e a detecção de ao menos uma borda visível (`visibleEdges.length > 0`) — sem tornar bordas visíveis requisito contratual universal. Na Composição Coordenada (`createDocumentEditor`), `.document-editor-core-mount` recebe `position: relative` e `z-index: 2` para permanecer acima das folhas da Presentation (`z-index: 1`) e abaixo da camada visual/diagnóstica (`z-index: 10`), mantendo compatibilidade com `preparePrintSession()` (`pageGap = 0`) + `restore()` no cenário positivo multilinha exercitado, sem dispensar a aplicação consumidora de bloquear impressão integral gerida quando `LayoutSnapshot.diagnostics` acusar insuficiência conhecida.

Outros nós passam pelo caminho linear sem essa medição especializada de linhas. Não há protocolo público específico de medição/fragmentação para imagens, NodeViews ou blocos personalizados indivisíveis. Um bloco maior que a área útil não tem garantia geral de acomodação, divisão ou redução automática. O consumidor fornece schema, DOM e dimensões do conteúdo; isso não transfere a ele a obrigação de implementar quebras para simular suporte inexistente. Conteúdo personalizado precisa de validação própria antes de ser considerado suportado.

### Atualização e reatividade

O Core agenda cálculo na inicialização, em determinadas alterações documentais e quando recebe o sinal interno de configuração. Esse sinal não aplica opções por si só nem constitui uma API pública de atualização.

A detecção documental exige mudança de referência do documento e, então, mudança de tamanho ou diferença segundo `Node.eq` do ProseMirror. Assim, alterações de texto, marcas ou atributos representadas no documento podem agendar cálculo mesmo quando tamanho e estrutura permanecem iguais. Uma nova referência documental equivalente segundo `Node.eq`, seleção pura e publicação neutra de decorações, sem outro sinal de configuração, não provocam agendamento. Isso detecta diferenças documentais, não mudanças externas de geometria. O remapeamento de decorações, por si só, não garante atualização das quebras.

O Core não observa continuamente alterações externas de CSS, dimensões, imagens ou fontes. Verifica o estado das fontes quando inicia uma rodada e espera seu carregamento se necessário, mas não garante atualização após carregamentos posteriores. Prepare a geometria e as dimensões dos recursos conhecidos antes da montagem quando possível.

`presentation.render(snapshot)` atualiza a apresentação com as projeções fornecidas; não solicita novo cálculo ao Core. A coordenação dos recursos e das mudanças externas continua necessária, mas não há API pública dedicada que garanta invalidação e recálculo após qualquer mudança externa. O helper abaixo não substitui esse contrato.

### Snapshots e estabilidade

`LayoutSnapshot` contém `revision`, `pages`, `breaks` e `diagnostics`. As projeções usam coordenadas locais de layout (`DocumentLayoutSpace`), em CSS px; o deslocamento por `pageGap` já está incluído.

`revision` é um contador local do controller, iniciado em zero. Após uma publicação retornar sem falha e passar pela guarda de destruição, o controller conserva `pendingCyclePublishedChanges`, inclusive quando as decorações foram processadas e depois mapeadas por invalidação documental concorrente. Passes intermediários e rodadas abortadas por essa invalidação não incrementam a revisão. Ao alcançar o trecho de aceitação do resultado, inclusive no limite histórico de estabilização parcial, uma pendência provoca um único incremento e é limpa, mesmo se o conjunto recalculado for equivalente ao instalado. O incremento precede a construção do snapshot e a chamada aos callbacks; não certifica entrega bem-sucedida aos observadores. Não conta rodadas nem todas as mudanças de geometria.

`whenLayoutStable(editor)` exige o controller inicializado pela `PaginationExtension`; sem ele, a promise rejeita. A condição ociosa, isoladamente, não é suficiente para garantir novo agendamento: quando o orçamento de recuperação por invalidação documental (limite de três invalidações na mesma tentativa) se encontra esgotado, novas chamadas registram o aguardante sem reiniciar automaticamente o cálculo. Com o controller disponível, o comportamento é:

| Estado na chamada | Comportamento |
|---|---|
| Ocioso (sem timer, sem cálculo ativo) e orçamento de recuperação não esgotado | Registra o aguardante e agenda cálculo; não retorna um snapshot em cache. |
| Ocioso com orçamento de recuperação por invalidação esgotado | Registra o aguardante sem agendar novo cálculo; permanece pendente até uma retomada legítima (por exemplo edição documental externa ou invocação do mecanismo interno `setLayout` do controller — que não constitui nova API pública da factory, suporte público à atualização dinâmica de layout nem ampliação dos contratos homologados) iniciar nova tentativa e emitir snapshot. |
| Timer pendente | Aguarda uma conclusão sem garantir rodada adicional ou reiniciar o timer por essa chamada. |
| Cálculo em curso | Aguarda uma conclusão sem garantir rodada adicional posterior à chamada ou a uma mudança externa. |

Chamadas concorrentes podem receber o mesmo snapshot. Concluir uma rodada não comprova convergência completa, ausência de trabalho pendente, processamento integral nem geometria atual correta. Um snapshot pode representar paginação parcial acompanhada de diagnóstico em `snapshot.diagnostics`, como `LAYOUT_ITERATION_LIMIT` ou `LAYOUT_CONVERGENCE_LIMIT` (este último no limite histórico de três passes de convergência por ciclo); examine `diagnostics` antes de interpretar o resultado como completo. Distintamente, o esgotamento do orçamento de invalidações concorrentes interrompe a recuperação automática emitindo advertência operacional em `console.warn` (`LAYOUT_CONVERGENCE_LIMIT`), sem publicar snapshot obsoleto nem incluir esse aviso em um snapshot emitido.

Se o percurso não alcançar a emissão do snapshot — por exemplo em esgotamento do orçamento de invalidação documental, determinados abortos, erros ou destruição —, a promise pode permanecer pendente, sem cancelamento, timeout público ou rejeição automática por esses caminhos. Isso não significa que toda pendência seja permanente: uma retomada legítima posterior que conclua com emissão de snapshot resolve os aguardantes preservados, sem garantia universal de resolução espontânea ou dentro de determinado prazo.

Agendar cálculo, concluir uma rodada, atingir convergência completa e obter um resultado que reflita a geometria física atual são condições distintas. O helper não certifica alinhamento físico, idempotência ou atualização após mudanças externas posteriores.

### Preparação de impressão

`await preparePrintSession(editor)` retorna `PrintSession`, com `snapshot` e `restore(): Promise<void>`. O código ajusta temporariamente o gap e a classe global `print-mode`, com lock de sessão. Sempre aguarde a restauração em `finally`:

```ts
const session = await preparePrintSession(editor);
try {
  // Impressão/exportação e sua coordenação pertencem ao host.
} finally {
  await session.restore();
}
```

Não é um gerador de PDF nem uma garantia de impressão composta. A alteração global e o lock limitam coexistência de instâncias. Veja [limitações](limitations.md).

## Presentation

Entrada: `@jhonny_bcastro/document-editor/presentation`; CSS: `@jhonny_bcastro/document-editor/presentation.css`.

`createDocumentPresentation(host, options?)` retorna:

- `render(snapshot)`: projeta páginas e running content, sem calcular quebras; depois de `destroy`, lança erro.
- `clear()`: limpa recursos da renderização atual; depois de `destroy`, não produz efeito.
- `destroy()`: descarta estruturas próprias e previne renderizações; chamadas repetidas são ignoradas.

As opções `renderHeader` e `renderFooter` recebem contexto readonly e um ponto de montagem; podem retornar uma função de descarte. O conteúdo é visual, não interativo: não inserir elementos focáveis nem alterar a geometria do ponto de montagem.

Core isolado calcula e emite snapshots sem exigir Presentation. Presentation isolada pode renderizar snapshots fornecidos externamente, sem Editor ou cálculo de paginação; o [Quick Start](quick-start.md) inclui um exemplo sintético.

`RunningContentContext.pageIndex` é zero-based; `PageProjection.index` é one-based. Callbacks são opcionais e somente eles montam running content na Presentation: `layout.runningContent` não é encaminhado automaticamente. `render` recria os elementos e descarta recursos anteriores; `clear`/`destroy` também executam os disposers retornados. O contexto readonly é contrato TypeScript, não congelamento geral em runtime. Metadados via closure e nova chamada a render são coordenação da aplicação, não uma API dedicada de metadados. A camada é aria-hidden; não inserir controles focáveis nem depender exclusivamente dela para informação acessível essencial.

O host deve compartilhar origem e escala com DocumentLayoutSpace. O consumidor coordena insets, snapshots, Editor, Presentation e descarte. Não deve adicionar `pageGap` novamente aos retângulos recebidos. O contrato de descarte da Presentation não implica idempotência do cálculo de paginação.

Veja [arquitetura](architecture.md) e o consumidor em [Live Demo](../examples/live-demo/NOTES.md).

---

## Debug Overlay V1 (Presentation e Composição)

Camada visual diagnóstica opcional e independente do Editor, implementada em `@jhonny_bcastro/document-editor/presentation` com adaptador opcional em `@jhonny_bcastro/document-editor/compose`. Os estilos dependem da importação explícita de `@jhonny_bcastro/document-editor/presentation.css`.

### Contrato Isolado (`Presentation`)

```ts
import {
  createDocumentDebugOverlay,
  type DocumentDebugOverlay,
  type DocumentDebugOverlayOptions,
  type DocumentDebugOverlayErrorContext,
  type DocumentDebugOverlayState,
} from '@jhonny_bcastro/document-editor/presentation';
```

- `createDocumentDebugOverlay(host: HTMLElement, options?: DocumentDebugOverlayOptions): DocumentDebugOverlay`
  - `options.enabled?: boolean` — padrão `false`.
  - `options.onError?: (context: DocumentDebugOverlayErrorContext) => void` — canal próprio para erros de `'render' | 'setEnabled' | 'invalidate' | 'clear' | 'destroy'`. Em caso de falha interna de pintura/contenção, transita para `'faulted'`, oculta a camada sem depender de `replaceChildren()` e impede nova pintura.
- Métodos de `DocumentDebugOverlay`:
  - `render(snapshot: LayoutSnapshot): void` — retém cópia defensiva da última publicação (inclusive enquanto `enabled === false`); atualiza o DOM diagnóstico apenas quando habilitada e não terminal, aplicando posicionamento expandido em `headerRect`, fallback compacto dentro de reserva nominal livre ou omissão visual controlada quando não houver capacidade sem invadir a área útil nominal. Nunca solicita cálculo ao Core e não certifica geometria física atual.
  - `setEnabled(enabled: boolean): void` / `isEnabled(): boolean` — alterna exibição a partir da cópia retida sem chamar Core.
  - `invalidate(reason?: string): void` — marca visualmente a cópia retida como `'invalidated'` (ex.: mudança externa de CSS).
  - `clear(): void` — descarta a cópia retida sem destruir a instância.
  - `destroy(): void` — **descarte independente:** pertence exclusivamente à instância isolada de `Presentation`, é idempotente, libera referências internas e tenta remover a camada DOM do host (tornando chamadas subsequentes no-ops seguros); eventual erro durante essa limpeza é comunicado apenas pelo canal próprio `options.onError` (`operation: 'destroy'`). Não participa da composição nem produz, por si, um `DocumentEditorCleanupReport`.

### Adaptador Opcional na Composição (`Compose`)

- `options.debugOverlay?: DocumentEditorDebugOverlayOptions`: quando omitido, nenhuma camada diagnóstica é criada e nenhum recurso `'debug-overlay'` integra o cleanup coordenado.
- `instance.debugOverlay?: DocumentEditorDebugOverlayControl`: expõe `setEnabled(enabled)`, `isEnabled()` e `invalidate(reason?)` quando provisionado.
- **Descarte coordenado (`instance.destroy()`):** pertence à Composição Coordenada (`Compose`) e executa a desmontagem do conjunto Editor, Presentation e camada diagnóstica sob o contrato de `DocumentEditorCleanupReport`. Quando provisionada, a camada diagnóstica integra a contabilização oficial de cleanup desse relatório (`'released' | 'failed' | 'unconfirmed'`, atribuindo `resource: { kind: 'debug-overlay' }` e `phase: 'debug-overlay-destroy'` quando ocorrer incidente no teardown).
- **Distinção de estados:**
  1. *Não provisionado:* `options.debugOverlay` ausente; `instance.debugOverlay` é `undefined`.
  2. *Provisionado e desabilitado:* camada oculta (`hidden`), `data-overlay-enabled="false"`, `isEnabled() === false`; ainda retém o último snapshot recebido em `render(snapshot)`.
  3. *Provisionado e habilitado:* camada visível (`data-overlay-enabled="true"`), exibindo folhas, regiões reservadas, área útil nominal, gaps e painel de metadados quando houver capacidade nominal (ou aplicando fallback compacto / omissão visual controlada em reservas reduzidas ou nulas, preservando os estados `'empty' | 'available' | 'diagnostics' | 'partial' | 'invalidated'`).
  4. *Estado de falha (`faulted`):* falha isolada na overlay comunica `debugOverlay.onError`, desabilita/oculta a camada em caráter terminal e preserva Editor, Presentation e `onLayoutStable` ativos (salvo se o observador diagnóstico chamar reentrante `instance.destroy()` ou `editor.destroy()`).
  5. *Estados terminais (`overlay.destroy()` vs. `instance.destroy()`):* após o descarte (seja pelo descarte independente `overlay.destroy()` na montagem isolada, seja pelo descarte coordenado `instance.destroy()` na composição), chamadas subsequentes não recriam o DOM diagnóstico. No descarte coordenado, o recurso `'debug-overlay'`, quando provisionado, integra a apuração de cleanup e os eventuais incidentes comunicados a `options.onError`; `instance.destroy()` retorna `void`, não um `DocumentEditorCleanupReport`.
