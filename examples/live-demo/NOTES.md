# Live Demo — Document Editor Library

A Demo usa as entradas públicas da biblioteca compilada a partir deste checkout. Sua dependência local aponta para a raiz do repositório, onde o build gera `dist/`. A identificação mostrada na interface indica o commit-base do checkout, quando recuperável. Se houver alterações locais, o build também as incorpora.

## Executar a partir do repositório

Use Node.js 24 e execute, a partir da raiz:

```sh
npm ci
cd examples/live-demo
npm ci
npm run dev
```

Abra [a Demo local](http://127.0.0.1:8544/) e use Ctrl+C para encerrar. A porta é estrita e pode ser definida com `DEMO_PORT`. O comando `dev` recompila a biblioteca pelo script da raiz antes de iniciar o servidor. Ao trocar de corte ou alterar a biblioteca, reinicie a Demo para refazer o build. O primeiro `npm ci` pode baixar o navegador do Puppeteer, usado pelos testes da biblioteca. O uso da Demo no seu navegador dispensa esse download. Se desejar omiti-lo, execute `PUPPETEER_SKIP_DOWNLOAD=true npm ci` na raiz.

## Editar e observar

- A montagem **Coordenada** usa Compose. A montagem **Manual** usa Core e Presentation com ciclos de vida geridos pela Demo. A troca recria o editor e leva o conteúdo JSON para a nova instância.
- O menu **Documentos** oferece os exemplos **Em branco**, **Texto longo**, **Código e espaços** e **Tabelas**. Escolher um exemplo substitui o documento em edição. A barra superior oferece formatação básica, listas, bloco de código, quebra manual e desfazer/refazer. A área central tem rolagem própria. Para tabelas planas, permite inserir uma tabela, editar células e adicionar ou remover linhas e colunas. As condições de fragmentação dependem do conteúdo e da topologia. Consulte a [matriz de elegibilidade](../../docs/limitations.md).
- **Importar JSON** aceita arquivo ou texto colado. Se o schema recusar nós, marcas, atributos ou estrutura, o documento aberto é conservado. A Demo reconhece metadados de exemplares históricos para preservá-los na exportação; a semântica da aplicação de origem fica a cargo dela. **Exportar JSON** baixa uma nova cópia.
- A barra inferior mostra a revisão, o número de páginas, as quebras e os códigos de diagnóstico. O cabeçalho reúne o seletor de montagem e os detalhes de procedência. **Debug Overlay** alterna a projeção diagnóstica nos dois modos, desativada inicialmente.
- **Imprimir** usa a sessão de preparação da biblioteca. A Demo interrompe a impressão se o snapshot preparado registrar diagnósticos e restaura a sessão. Nos demais casos, abre o diálogo do navegador, que pode oferecer a opção de salvar em PDF. A fidelidade da saída depende do navegador, da configuração de impressão e dos [limites documentados](../../docs/limitations.md).
- O rodapé numerado, os exemplos, o schema e o CSS de conteúdo pertencem à Demo. O pacote fornece a paginação, a projeção, a camada diagnóstica e o preparo da sessão de impressão. A Demo cobre exploração local. Para conferir instalação e uso em outro projeto, siga o [Quick Start](../../docs/quick-start.md).

## Gerar uma demonstração estática

Em `examples/live-demo`, execute `npm run build`. O comando recompila a biblioteca, confere os tipos da aplicação e gera a saída em `examples/live-demo/dist/`. Sirva a saída por HTTP. O caminho base relativo permite hospedar essa pasta sob um subcaminho.

Mantenha o servidor de desenvolvimento em loopback. O Vite 6.4.5 fixado nesta revisão está na faixa afetada pelo [GHSA-p4f5-76q4-ffq7](https://github.com/advisories/GHSA-p4f5-76q4-ffq7) quando o servidor de desenvolvimento é exposto à rede. Para demonstração pública, use a saída estática com um servidor próprio de arquivos estáticos.

## Registro histórico da Demo linear

Os comandos, a configuração e os resultados subsequentes pertencem à manutenção de 29/10/2026.

## Live Demo — instruções atuais

Exemplo de desenvolvimento com dois fluxos: **Coordenado V1**, via `createDocumentEditor({ host, ... })`, e **Manual**, via Editor, PaginationExtension e Presentation. Todos os imports da biblioteca usam o nome público do pacote e os subpaths exportados, incluindo CSS. A autorreferência resolve para os artefatos já existentes em `dist/` deste checkout; não há alias para `src/`, import de fixtures internas ou instalação por tarball neste Demo. Isso não substitui o consumidor independente V1, cuja validação permanece encerrada com ressalvas.

### Pré-requisitos e execução

São necessários Node, Vite, Tiptap Core/PM e artefatos `dist/` que contenham as entradas públicas e suas declarações. Consulte [desenvolvimento](../../docs/development.md) antes de preparar um ambiente novo. Se os artefatos estiverem ausentes ou desatualizados em relação às fontes, o Demo não comprova o código-fonte atual: será necessária uma preparação separada do build da biblioteca.

A partir da raiz, com as dependências já disponíveis:

```sh
node ./node_modules/vite/bin/vite.js examples/live-demo --config examples/live-demo/vite.config.ts --host 127.0.0.1 --port 8544
```

Acesse `http://127.0.0.1:8544/`. O seletor escolhe o fluxo; **Recriar editor** descarta a instância anterior e monta novamente o conteúdo linear. Edite diretamente na folha. A configuração mantém porta estrita, deduplicação dos módulos Tiptap/ProseMirror e cache em `node_modules/.vite-live-demo-8544`. `DEMO_PORT` altera a porta configurada e o sufixo do cache. Encerre o servidor ao terminar. Nenhum comando instrui instalação automática.

### Conteúdo e relação com os exemplos públicos

O schema mínimo usa `Node.create` para documento, parágrafo, texto, títulos e quebra manual. Não usa StarterKit. No ambiente local observado em 29/10/2026, Core/PM eram 2.27.3 e StarterKit 3.31.4; esta manutenção não altera nem certifica essa combinação. PE-S/M/L são tabulares e aparecem como opção indisponível, sem substituir silenciosamente a escolha por outro conteúdo. A importação antes inutilizada das fixtures de testes e as regras CSS de tabelas foram removidas; cenários tabulares continuam fora do Demo.

O fluxo coordenado exemplifica `options.host`, schema sem PaginationExtension duplicada, footer síncrono, atualização por `instance.editor.commands.setContent()` e descarte por `instance.destroy()`. O manual deriva layout dos defaults públicos, encaminha snapshots a `presentation.render()` e descarta os dois componentes. O CSS da aplicação coloca o texto editável acima das folhas decorativas; o modo manual também aplica largura e margens antes da montagem. Esse estilo da aplicação é necessário para a demonstração visual e não cria um novo contrato da biblioteca.

Para integração por tarball em outra aplicação, veja [Começar no README](../../README.md#começar) e a [receita coordenada do Quick Start](../../docs/quick-start.md#composição-coordenada-v1--quick-start-primário). Na verificação histórica abaixo, os exemplos da época foram confrontados com os tipos, exports e os dois fluxos da Demo, com adaptações de schema e CSS. Aquela conferência não executou literalmente os exemplos completos com StarterKit. A receita manual histórica conserva a identidade do seu próprio tarball.

### Verificação focal desta manutenção — 29/10/2026

- Checagem TypeScript do `main.ts`, por executável local: aprovada.
- Build Vite somente do Demo, com saída separada em diretório temporário: aprovado. Não houve rebuild da biblioteca.
- Navegação automatizada em Chrome 154.0.8037.57: nos dois fluxos, 5 folhas e 5 footers iniciais; após substituição, 1 folha e footer “Página 1 de 1”; texto visível e edição por teclado observados, sem erros de página ou HTTP no recorte. Capturas inspecionadas separadamente; isso não equivale a uma sessão manual exploratória pelo usuário.
- Não houve instalação, execução do checker histórico, nova campanha de geometria/lifecycle, commit, push ou publicação. As evidências e comandos desta manutenção ficam em relatório separado; não substituem resultados negativos anteriores.

### Checker histórico — uso separado

O arquivo `check.cjs` foi preservado. Usa `puppeteer-core` local e Chrome do sistema em `/usr/bin/google-chrome`, sem download automático. Com o servidor ativo:

```sh
BASE=http://127.0.0.1:8544/ SCENARIOS=mini node examples/live-demo/check.cjs
```

Seu padrão completo é `mini,p:370,p:600`; os sintéticos são configurados pelo próprio checker. Ele usa a ponte de inspeção da aplicação `window.__editor`/`window.__snap` e acessa o controlador interno: **não é exemplo de consumo exclusivamente público nem critério novo de aprovação**. Não foi executado nesta manutenção. O retorno zero pode acompanhar resultados desfavoráveis. A ampliação dos testes exige escopo posterior próprio.

### Como interpretar o checker

- `freshLayoutRound`: informa se foi observada uma nova rodada após a solicitação de recálculo.
- `idempotent`: compara assinaturas das quebras entre rodadas; não é sinônimo de rodada nova.
- `violations`: quantidade de retângulos de texto fora dos limites usados pelo checker.
- `diag` e `lastLineOnLastPage`: observações adicionais, sem equivalência com homologação geral.

O processo pode retornar zero com `idempotent: false` e violações; leia os campos, não apenas o retorno. No ciclo CONS-014 de 22/10/2026:

| Cenário | Páginas / quebras | `freshLayoutRound` | `idempotent` | Violações |
|---|---|---|---|---:|
| `mini` | 5 / 4 | `true` | `false` | 3 |
| `p:370` | 31 / 30 | `true` | `false` | 19 |
| `p:600` | 50 / 49 | `true` | `false` | 60 |

Também houve HTTP 404 sem origem identificada. A sessão manual posterior foi favorável em cenários exercitados, com lentidão em centenas de páginas; não concluiu a investigação das inconsistências visuais anteriores. Veja [limitações](../../docs/limitations.md).

### Histórico

As notas anteriores, inclusive procedimentos hoje removidos e comparações com RC.4, foram preservadas no [diário histórico da Demo](../../docs/archive/live-demo/experiment-notes.md). Seus resultados e comandos pertencem aos respectivos cortes. Consulte o [ADR composed-only](../../docs/decisions/ADR-004-composed-only.md) e a [proveniência](../../docs/provenance.md) para a linha atual.
