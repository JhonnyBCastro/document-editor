# Proveniência

## Marco funcional desta documentação

A revisão documental descreve o código integrado na [PR #44](https://github.com/JhonnyBCastro/document-editor/pull/44), commit `a8864424ac3e59d03784a1c433cc12a37d2666b7`, árvore `e2007b80a2e7167687ac097118935c9c757a5d8c`, sobre `81c2ead1`. Esse identificador fixa a referência funcional, independentemente do commit em que esta revisão editorial for incorporada. A versão declarada continua `0.1.0-rc.4`. Os tarballs históricos mantêm seus próprios cortes e hashes.

A PR integrou por squash o primeiro conjunto seletivo de otimização, avaliado na composição `78c8af06` de árvore idêntica. O [CI da PR](https://github.com/JhonnyBCastro/document-editor/actions/runs/52825021879) pertence ao corte de integração. A distribuição experimental avaliada tem SHA-256 `e3d740f918a642c56af717e33f9bafb387fc78e16205a295a32687281b69016d`. A classificação da realização permanece **Resultado parcial ou misto**, com **82/85** correspondências do manifesto e ressalvas de procedência instrumental. A observação qualitativa de uso tem alcance próprio.

As verificações do conjunto sustentam os casos exercitados de contabilização da publicação, retomada de prefixo, continuidade e contenção na região focal de B120. Permanecem os limites relativos ao custo de certas edições próximas ao início, ao bloqueio síncrono, à fase de tratamento da entrada e à apresentação visual intermediária. A retirada do atalho de sufixo explica a varredura adicional observada nesses casos, sem isolar toda a diferença temporal. [Árvore da composição avaliada](https://github.com/JhonnyBCastro/document-editor/tree/78c8af0620c0eeddd3cf1da45d155f1df3ee5c5d)

A convergência de sufixo no planejamento e a elegibilidade de checkpoints que dela dependam ficaram fora da composição por insuficiência de garantia sobre o trecho herdado. O [estado experimental](https://github.com/JhonnyBCastro/document-editor/tree/f5f7a4bdc42609befb4668d0bcadd6dfb69494c5) preserva a implementação. O modelo geométrico derivado por bloco permanece hipótese. A documentação de uso apresenta as capacidades integradas.

## Validação do Quick Start primário

O [percurso coordenado primário](quick-start.md#composição-coordenada-v1--quick-start-primário) foi executado a partir do repositório em `a8864424ac3e59d03784a1c433cc12a37d2666b7`, árvore `e2007b80a2e7167687ac097118935c9c757a5d8c`. A receita pública acompanha `main`. Para reproduzir este ensaio, selecione esse commit após o clone e antes de preparar as dependências e gerar o pacote.

| Identificação | Registro |
| --- | --- |
| Ambiente | Node.js 24.22.3, npm 11.19.1, Tiptap 3.35.0, TypeScript 5.9.3, Vite 6.4.5 e Chromium 158.0.8127.88. |
| Tarball local | `jhonny_bcastro-document-editor-0.1.0-rc.4.tgz`, SHA-256 `23fef6101cc083556df6fcdb3556f4e81d2885c270a6649ab4d97240b610e6a6`. |
| Consumidor | Cinco arquivos copiados literalmente do guia. Instalação pelo tarball em aplicação isolada, com integridade conferida no lockfile e **44/44 arquivos instalados** iguais aos do pacote. Checagem TypeScript e build de produção concluídos. |
| Navegador | No servidor de desenvolvimento, abriu 64 parágrafos em 3 folhas. A edição do primeiro parágrafo produziu nova atualização do indicador, com zero diagnósticos antes e depois. Ao encerrar, Editor e Presentation foram removidos e o servidor foi desligado. |

O reconhecimento se restringe ao percurso primário, ao ambiente e ao tarball acima. O build de produção foi conferido separadamente da observação no navegador. As receitas manual e isoladas, outros navegadores e combinações de dependências, impressão, cobertura geométrica integral e execução do bundle de produção no navegador ficam fora do ensaio.

A primeira tentativa de inspeção falhou no script auxiliar ao resolver o caminho do Chromium, antes de abrir a página. A observação seguinte concluiu com a mesma receita. O único HTTP 404 observado foi o do favicon. O build do consumidor registrou aviso de tamanho de bundle. A instalação registrou avisos sobre scripts e achados da auditoria npm, incluindo um alerta crítico no consumidor. O ensaio foi funcional e o impacto ou a explorabilidade desses achados não foram avaliados.

## Marcos tabulares posteriores à PR 35

| Integração | Recorte atribuído |
| --- | --- |
| [PR #36](https://github.com/JhonnyBCastro/document-editor/pull/36) | Resolução posicional focal de linha intermediária em tabela plana multilinha no espécime da ocorrência `379`, detalhada no registro abaixo. |
| [PR #37](https://github.com/JhonnyBCastro/document-editor/pull/37) | Consolidação das conclusões de avaliação por linha, reutilização de informações no mesmo ciclo sob guardas e estimativa de altura de alcance delimitado. |
| [PR #38](https://github.com/JhonnyBCastro/document-editor/pull/38) | Reconhecimento de unidade visual vazia com `hardBreak` consecutivos em coordenação plana `1×N`. |
| [PR #39](https://github.com/JhonnyBCastro/document-editor/pull/39) | Reconhecimento de unidades visuais vazias e `hardBreak` no recorte plano `M×N`, com controles de entrada em linha, retomada e continuidade. |
| [PR #41](https://github.com/JhonnyBCastro/document-editor/pull/41) | Admissão do recorte textual plano `M×1` no coordenador multilinha e complementação probatória intraparágrafo. |
| [PR #42](https://github.com/JhonnyBCastro/document-editor/pull/42) | Admissão de `hardBreak` e unidade visual vazia no recorte elegível `M×1`. |
| [PR #43](https://github.com/JhonnyBCastro/document-editor/pull/43) | Admissão de `hardBreak` e unidade visual vazia no percurso especializado `1×1`, com controles tabulares focais. |

A [matriz de elegibilidade](limitations.md#elegibilidade-tabular) reúne as condições vigentes. Os registros a seguir mantêm o contexto e a suficiência próprios de cada evolução.

## Referências documentais anteriores

A preparação local do contrato CSS C-01 em 24/11/2026 tomou como referência `fa199af49d0adabbd15d1a244b919451ff2a4d27`, árvore `894f8badd5bd0cb83b3ad2f9c61deae582aad196`, sucessora do marco funcional pós-F3 `977f106c` após as PRs #3, #16, #21, #19, #22 e #23. A candidata estava então pendente de revisão e integração. O corte `7d6c06fe`, identificado com a [PR #26](https://github.com/JhonnyBCastro/document-editor/pull/26), serviu de referência documental em 26/11/2026. As aberturas anteriores dos guias remetiam a esses marcos ou ao fechamento da [PR #35](https://github.com/JhonnyBCastro/document-editor/pull/35), identificado por `7419ec67`.

A receita anterior do Quick Start exemplificava Tiptap 3.32.0, TypeScript 7.0.2 e Vite 8.3.5. Esse exemplo histórico é distinto das verificações da PR #22: o tarball identificado naquele registro foi exercitado em consumidores independentes com Tiptap 2.27.3 e 3.35.0, TypeScript 5.9.3 e Vite 6.4.5.

## Integração focal da resolução posicional tabular — ocorrência `379` (`feat/pos379-table-row-resolution-001`)

- **Base canônica de partida:** `main` em [`7419ec6727278fff6455e926723ece28e70c6bea`](https://github.com/JhonnyBCastro/document-editor/commit/7419ec6727278fff6455e926723ece28e70c6bea) (`HEAD^{tree}: 1b1b6ed2e0564022b66edadd1554d9f36e4917d6`, originada da [Pull Request #35](https://github.com/JhonnyBCastro/document-editor/pull/35)).
- **Objetos originais importados em ordem literal sobre `7419ec67`:**
  1. `313efa931206612f008a9d7b4112106f772e0284` (`tree 900eb6fb051a0d067f2be00c5fee4823703a6024`) — solução produtiva focal em `src/controller.ts` (`+17/-1`, ancoragem na última célula em `findTableClosingOverflowOnStep`), suíte unitária `tests/unit/table-intermediate-row-anchor.spec.ts` e suíte E2E `tests/e2e/table-intermediate-row-anchor.spec.cjs` (`exp(pos379): anchor overflowing intermediate M×N table rows inside last cell`);
  2. `d4972db1e26a0a7a9ff96c6e57b8ae7222ee3cb2` (`tree 1e7a648628b3ddddd275a5f7682347b5d73bfabd`) — amadurecimento instrumental e coleta `COMP-001` (`tests/e2e/specimen-selector.cjs`, `tests/e2e/semantic-compare.cjs`, `tests/unit/specimen-selector.spec.ts` e ajustes em `table-intermediate-row-anchor.spec.cjs`, mantendo `0` linhas de diff produtivo em `src/`).
- **Commits subsequentes do corte de integração:**
  3. Adaptação instrumental separada (`0aff6a674d58e0a339a1321740cbc74795f1cdbb`, `tree 49c54bf6ac83b30a66c5195d91139804fe335e30`): inclusão do exemplar verificado `tests/fixtures/documento-1797269337692.json` (`SHA-256 a09de7ef83cfe5741a15e0f891885c78f494da6c95fa38a2a2706c50766d8957`), caminho padrão do seletor no repositório, registro de `browserVersion` e controle focal pós-build no job `verify` (`.github/workflows/ci.yml`).
  4. Commit exclusivamente documental nesta sequência (`docs/provenance.md`, `docs/limitations.md`, `README.md`).
- **Distribuições e atribuição:**
  - *Tarball experimental preservado (`313efa93` / `COMP-001` `d4972db1`):* `jhonny_bcastro-document-editor-0.1.0-rc.4.tgz` (`187.434` bytes, `SHA-256 2f32ce922b37981013796f3cac53d17791a29146aa4d0d33921f985de6cf0cd0`), com `39/39` arquivos em `dist/`, `LICENSE` e `package.json` preservados e paridade verificada no consumidor isolado da `COMP-001`.
  - *Tarball de conferência pré-promoção (`feat/pos379-table-row-resolution-001`):* empacotado localmente após o commit documental e comparado byte a byte nos `39/39` arquivos de `dist/`, `package.json` e `LICENSE` contra `2f32ce92...`, atribuindo variação exclusivamente ao `README.md` atualizado no 4º commit documental e sustentando o reaproveitamento das evidências semânticas e físicas da `COMP-001`.
- **Ressalvas e reservas preservadas:** mantêm-se inalteradas a versão nominal `0.1.0-rc.4`, o erro histórico único `TS2454` em `src/controller.ts:2093` (não bloqueante quando exclusivo e satisfeitas as regras/checks do repositório), as qualificações históricas do stress E2E e demais famílias em [Limitações](limitations.md), e permanecem reservadas a publicação npm, alteração de versão, tags, atualização de consumidores históricos e ampliações gerais em `src/policies.ts`.

## Integração delimitada `ED-CANONICAL-TABLE-MULTILINE-INTEGRATION-001` (`feat/canonical-table-multiline-integration-002`)

- **Base canônica de partida:** `main` em [`fc7bd83bfc2ebd032e3314ce5ec08215a549eac0`](https://github.com/JhonnyBCastro/document-editor/commit/fc7bd83bfc2ebd032e3314ce5ec08215a549eac0) (`HEAD^{tree}: f0bb8ee29147ad6120a937d88c9c0e6342d8d676`, originada da [Pull Request #33](https://github.com/JhonnyBCastro/document-editor/pull/33)).
- **Sequência funcional avaliada e importada literalmente na ordem original sobre `fc7bd83b`:**
  1. `49ee5f48a8aacd3f3bb183f15e664224d9f762d1` (`tree 2a0ba594cd0f5d4f19ce644a4d0886095cf2c688`) — ampliação da coordenação intralinha textual para tabelas planas multilinha `M×N` (`feat(pagination): extend coordinated intrarow fragmentation to flat MxN tables`);
  2. `b66d2ece55aad667ae88e3222f91b2d3c8f1aded` (`tree a33831808d3ce1e5c6c4f1bd2964eebc7510a026`) — suítes unitárias e E2E multilinha canônicas (`test(multiline): add canonical MxN unit and E2E verification suites`);
  3. `7b5121e679bf0b1971ab471459f1a886931a77c7` (`tree cfe2f106f526bf8ca4ec05f0581d317bffabd321`) — projeção de continuidade pós-recusa, contenção `TERM-01`/`TERM-02` e complementação `ML03` (`feat(pagination): post-refusal continuity projection and terminal/pre-manual containment (TERM-01/02, ML03)`);
  4. `624f3a2424a561e4715a9b2cdb8aa1d2ae364bc6` (`tree 77b83cc72189c23448c291726c03d6134abff0f2`) — adequação contextual da medição linear `1B`, projeção excepcional apenas para recusas ativas não alcançadas e fórmula manual `nextTarget = intermediate - spaceLeft` (`feat(pagination): scope linear measurement, exceptional projection, and manual formula to active post-refusal bounds`).
- **Identificação das distribuições por origem e branch de conferência:**
  - *Distribuição histórica da candidata aceita `624f3a2` (branch `feat/canonical-table-multiline-scope-001`):* tarball `jhonny_bcastro-document-editor-0.1.0-rc.4.tgz` em `ed-canonical-table-multiline-scope-001/distribution/`, `186.482` bytes, `42` arquivos internos (`39` arquivos em `dist/`, `LICENSE`, `README.md` e `package.json`), `SHA-256 581327b15e9bc2b3298751dd108d9205ca16b961bc3c0063d0eb09c323fb78f5`, preservado integralmente sem sobrescrita.
  - *Distribuição de conferência do corte anterior em Draft (branch `feat/canonical-table-multiline-integration-001`, commit `c9d53b265339e3416ae5d533c3582199d6f3ceb9`, PR #34 preservada em Draft):* tarball `jhonny_bcastro-document-editor-0.1.0-rc.4.tgz` em `ed-canonical-table-multiline-integration-001/distribution/`, `186.896` bytes, `42` arquivos internos, `SHA-256 d138e2192f771ab99248db243966ec4669d371d91abd81820bdf0962daa6f2d7`, com `39/39` `dist/`, `LICENSE` e `package.json` idênticos byte a byte a `624f3a2`.
  - *Distribuição de conferência pré-promoção deste corte:* produzida e atribuída na **branch de conferência pré-promoção `feat/canonical-table-multiline-integration-002`**, confrontando os `39/39` arquivos `dist/`, `LICENSE` e `package.json` byte a byte contra a distribuição histórica `581327b1...` (atribuindo eventual variação de bytes do tarball exclusivamente ao `README.md` atualizado no 5º commit documental dessa branch).
- **Linhagens experimentais distintas preservadas fora desta integração e reservas:** permanecem excluídas a linhagem experimental texto+imagem (`86a85c2`), variantes experimentais não integradas (`81df9cc0`/`recovery-002`, `H1/H2`), alteração de versão (`0.1.0-rc.4` apenas nominal), tags de distribuição, release e publicação no registro npm, bem como a atualização futura do consumidor independente (reservada a deliberação própria pós-encerramento). Preservam-se também a distinção entre `ML02` (2 linhas / 4 fronteiras) e `ML04a` (recusa/reversão localizada/prefixo/continuidade), as reservas sobre outras famílias de recusa, transições internas de `catchup_achieved`, cobertura de oráculos e registros de encerramento da etapa `SCOPE-001`, além do `TS2454` histórico em `src/controller.ts:2093`.

## Integração delimitada `ED-CANONICAL-UTILIZATION-INTEGRATION-001` (`feat/canonical-utilization-integration-001`)

- **Base canônica de partida:** `main` em [`a4396a7bb57f7750a0dacf5a7a6f2fd5371d357a`](https://github.com/JhonnyBCastro/document-editor/commit/a4396a7bb57f7750a0dacf5a7a6f2fd5371d357a) (`HEAD^{tree}: c86e676a9bcd5253c68432c23fe183eadde61fd4`).
- **Sequência funcional avaliada e importada sobre `a4396a7b`:**
  1. `fc88671da88cb475f5b8dee63db735ebeb2d37a8` (`feat(pagination): evolve canonical tabular coordinator and 1xN intrarow planning`) — evolução arquitetural interna (`PlanningContext`, `TabularCoordinator`) e coordenação intralinha textual `1×N`;
  2. `7573cef3fb417ff287f805146baf15f685bacc09` (`fix(pagination): scope vertical-align to fragmented cells and resume admissible post-refusal flow (CORRECTIVE-001)`) — escopo contextual de `vertical-align: top` em `td.document-fragmented-cell` e continuidade condicional pós-recusa;
  3. `b2874ce09233a5ba9788b64ee708cb537ec0dc03` (`fix(compose): position core mount above presentation layer in coordinated composition`, `tree 322862160ae9b817bd86952f4ac6a1f98e086e80`) — posicionamento coordenado de `.document-editor-core-mount` (`z-index: 2`).
- **Distribuição histórica preservada de `b2874ce`:** tarball local `jhonny_bcastro-document-editor-0.1.0-rc.4.tgz` de `ed-composition-layer-maturation-001`, `SHA-256 8589bb007d8f5c3d93191a2055718dd80c79474437b14c269f68f3edae2a8bc1`, preservado integralmente sem sobrescrita; os `39` arquivos compilados em `dist/` servem de referência material para confrontar a nova distribuição de conferência gerada após o commit documental focal.
- **Linhagens experimentais distintas preservadas fora desta importação:** não foram importadas literalmente a candidata `2d9d075a`, a linhagem multilinha experimental (`recovery-002`, commit `81df9cc0`, na qual permanecem as insuficiências `TERM-01`/`02`), o recorte de bloco indivisível texto+imagem (`86a85c2`, capacidade experimental própria) nem alternativas `H1`/`H2`. A versão em `package.json` permanece nominal (`0.1.0-rc.4`), sem publicação no npm, release ou tag de distribuição.

## Homologação técnica canônica `R2-MANUAL-FIX` — `ED-TABLE-BOUNDARY-INV-001` (`PR #26`, `26/11/2026`)

- **Integração e homologação canônica (`D-CV-71`–`D-CV-75`):** a correção `R2-MANUAL-FIX` da iniciativa `CROSS-LAB-001/ED-TABLE-BOUNDARY-INV-001` foi integrada por squash and merge na branch `main` via [Pull Request #26](https://github.com/JhonnyBCastro/document-editor/pull/26) em `26/11/2026`, às `20:04:34 UTC`, no commit canônico homologado [`7d6c06fe7c67fbfa89015fc6b4d029509a897be3`](https://github.com/JhonnyBCastro/document-editor/commit/7d6c06fe7c67fbfa89015fc6b4d029509a897be3) (`HEAD^{tree}: 110e09c1ffb69a008ed57737007c05d5609e414d`, pai único [`5ee782fdb856aa966103644cc9fad8111f857f27`](https://github.com/JhonnyBCastro/document-editor/commit/5ee782fdb856aa966103644cc9fad8111f857f27)). A versão no manifesto permanece `0.1.0-rc.4` (apenas nominal); a homologação refere-se à correção integrada no recorte demonstrado e não implica tag, release, publicação no npm ou reconstrução binária de uma nova distribuição canônica.
- **Distribuição experimental homologada (`R2-MANUAL-FIX`):** pacote `@jhonny_bcastro/document-editor@0.1.0-rc.4` (`130.559` bytes, `38` arquivos internos, SHA-256 `8291ca5d8a6f4e8387993fdaf8ad956dd7e55d1ee2e932f6d0029f60890a7c61`), distinta do commit canônico integrado e das árvores Git abaixo.
- **Reconstrução, correspondência e escopo integrado (`+2.220/-28`):** o patch da etapa `CANONICAL-PREP` (`117.208` bytes, `2.418` linhas, SHA-256 `943d143d9e316e7c9711ad7d353a7230a248241e56cf120dc0a4cfde1a83e84b`) reconstruiu os `8` arquivos autorizados com correspondência dos `15` fontes produtivos em `src/` contra a candidata homologada `R2-MANUAL-FIX`: delta produtivo `+400/-28` em `src/controller.ts` e `src/policies.ts`, somado aos `6` arquivos unitários de regressão (`tests/unit/table-boundary-corrective.spec.ts`, `table-boundary-r2-regressions.spec.ts`, `table-boundary-r2-prob.spec.ts`, `table-boundary-r2-manual-fix.spec.ts` com `12.623` bytes e SHA-256 `fa64393ac38bb4f9775dff23bfac9aee9ac16a0b87e4361133b3f7bad598f5cf`, `table-boundary-mf-prob.spec.ts` e `table-boundary-mf-coincidence.spec.ts`).
- **Continuidade entre candidata, CI e commit canônico:** o commit candidato `715fe4bd813266018015ef6b9b58e0322c4ef7ae` (branch `fix/table-boundary-manual-break-progress`, preservada sem exclusão), o commit sintético efetivamente utilizado pela CI pré-merge (`1c72dfdd2a870cc164e5a74b587f7784b1efed67`, `CI/verify` Run `45883859646`, Job `140129590735`, `completed`/`success`) e o commit canônico integrado `7d6c06fe...` compartilham integralmente a mesma `tree 110e09c1ffb69a008ed57737007c05d5609e414d`. Após o merge não houve nova execução de CI (`total_count: 0`): a identidade de árvore sustenta a continuidade das evidências, não execução adicional pós-merge.
- **Validação prática do Autor (`VP-01`–`VP-03`):** aceite favorável do Autor no alcance efetivamente exercitado nos ensaios práticos (incluindo os cenários de quebra manual e edição em `VP-03`), sem reprodução do congelamento observado anteriormente nos casos relatados, sem implicar cobertura de todas as operações históricas ou de todos os cenários possíveis.
- **Custódia e integridade dos acervos externos:** mantêm-se preservados em seus respectivos diretórios e manifestos externos os resultados efetivos de conferência e retificação histórica:

| Acervo | Conferência efetiva | Observação preservada |
|---|---:|---|
| `R2-PROB` | `5/6` | Divergência histórica preservada sem regeneração |
| `R2-MANUAL` | `1/2` | Divergência histórica preservada sem regeneração |
| `R2-MANUAL-FIX` | `17/17` | Tarball e fontes homologados |
| `MF-PROB` | `2/3` | Divergência histórica preservada sem regeneração |
| `MF-COINCIDENCE` | `2/3` | Divergência histórica preservada sem regeneração |
| `CANONICAL-PREP` | `14/15` | Manifesto `1.606` B preservado; inventário observado em `5.530` B (`a9d6f54b785626a746fce3690a1eee8f3581dfbeb1d427992ba14878a83d8c5d`), reconciliado em memória sem o último LF em `5.529` B (`193d59698d2623eeb28fba679bf77bff061b88a6cb9cd0e013b88f7086167902`), após retificação pela Frente A |
| `CANONICAL-PROMOTION` | `20/20` | Gates limpos em Node `v24.22.3` / npm `11.19.1` e PR #26 |
| `CANONICAL-MERGE` | `9/9` | Manifesto `966` B (SHA-256 `acb74d4d3221856e6caeabd9b490c6bd5df9e481a82e66f863116201e4bbd464`); uso da trava `sha` no merge reportado com resposta da API catalogada, sem o corpo da requisição |

## Integração `Debug Overlay V1` (`DEBUG-OVERLAY-001`, 25/11/2026)

- **Base canônica adotada e integração posterior:** preparada sobre o commit [`2cb8e65c2b1a63e8aabf36f353cc49408af589a3`](https://github.com/JhonnyBCastro/document-editor/commit/2cb8e65c2b1a63e8aabf36f353cc49408af589a3) (tree `8014d92f47d75778e174574dec0a5d7d11eed003`) na branch `main` (após integração canônica da iniciativa `AUTO-CSS-C01 V1` via [PR #24](https://github.com/JhonnyBCastro/document-editor/pull/24)), e posteriormente integrada por squash na `main` via [PR #25](https://github.com/JhonnyBCastro/document-editor/pull/25) em [`5ee782fdb856aa966103644cc9fad8111f857f27`](https://github.com/JhonnyBCastro/document-editor/commit/5ee782fdb856aa966103644cc9fad8111f857f27), sem publicação no npm.
- **Linha experimental homologada (`R1`):** implementada e verificada em `ed-debug-overlay-v1-r1` (`candidate-debug-overlay-v1-r1-0.1.0-rc.4.tgz`, `120.816` bytes, `38` arquivos, SHA-256 `849cf238b066478dc553fa51bf74b9771e481d6598f50bf51caffff36beb6b6f`), sucedendo o marco experimental `R0` e acompanhada de seu acervo `R1`, complemento documental (`ED-DEBUG-OVERLAY-V1-R1-DOCUMENTARY-ADDENDUM-001.md`) e regularização probatória residual (`reconciliation-record.json`), homologada pelas decisões `D-OVL-20` a `D-OVL-24`.
- **Registro da preparação anterior (`feat/debug-overlay-v1-ret`):** preparada localmente após as decisões `D-OVL-25` a `D-OVL-35`, incorporando os ajustes visuais `OVL-VIS-01` e `OVL-VIS-02` com fallback hierárquico e omissão controlada; a formulação daquela preparação como pendente de merge precede a integração efetiva da PR #25 registrada acima.

## Consolidação documental pós-F3 (PR #23) e preparação AUTO-CSS-C01 V1

- **Consolidação documental pós-F3 integrada em `main`:** a [Pull Request #23](https://github.com/JhonnyBCastro/document-editor/pull/23) foi integrada por squash em `main` no commit `fa199af49d0adabbd15d1a244b919451ff2a4d27` (tree `894f8badd5bd0cb83b3ad2f9c61deae582aad196`), sucessora do marco funcional pós-F3 `977f106c2fcf46771f46ae3a40813ddbc24f1297` (PR #22) e base canônica documental adotada na preparação de `24/11/2026`.
- **Experimentação controlada homologada (`AUTO-CSS-C01`):** sobre a base `fa199af49d0adabbd15d1a244b919451ff2a4d27`, a candidata `Modelo A` (`src/extension.ts` `+5/-0`, `src/style.css` `+11/-0`, `tests/unit/auto-css-c01.spec.ts`) foi submetida a campanha experimental de `24` pares em Tiptap `2.27.3` e `3.35.0` no `Chrome/154.0.8037.57`, registrada no relatório `ED-AUTO-CSS-C01-EXPERIMENT-REPORT-001.md` (SHA-256 `a8c1989aaba26340ea7affe7d3b5630a46716b97e0c8b0d9cfe4336be957cc6f`) e complementada por `ED-AUTO-CSS-C01-EXPERIMENT-ADDENDUM-001.md` (SHA-256 `0ee8972004d407fb7177b517e03f8a0cb2b3549b0126b691ba3ab824f49cf2a6`). Tarballs comparados no experimento: referência **`reference-post-f3-0.1.0-rc.4.tgz`** (`108.184` B, `35` arquivos, SHA-256 `fd99696cd6fbfbb02fc08d8dcd217a56db0cedaadc5a93ac97cecfc768057ea4`) e candidata experimental **`candidate-auto-css-c01-0.1.0-rc.4.tgz`** (`108.328` B, `35` arquivos, SHA-256 `c13368bd60dcf453098714d6f7701936313a097d5c75ac1754ebb0e47383d050`).
- **Decisões originais `D-01` a `D-04` e precisões `AD-CSS-01` a `AD-CSS-09`:** após revisões independentes das Frentes A e B e homologação pelo Autor, vigoram com seus sentidos originais preservados:
  - **`D-01`:** aceitação delimitada da limitação de isolamento CSS em editores externos fisicamente aninhados na raiz de um editor paginado para a primeira versão (`V1`), sem certificação de isolamento completo nem renúncia a evolução futura.
  - **`D-02`:** direção arquitetural para CSS C-01 nativo (`Modelo A`: marcador em `PaginationExtension`, reuso de `@jhonny_bcastro/document-editor/style.css`, importação explícita pelo consumidor, personalização por cascata CSS, ausência inicial de opção pública de desativação e preservação de Compose e Core manual).
  - **`D-03`:** realização do complemento documental independente (`ED-AUTO-CSS-C01-EXPERIMENT-ADDENDUM-001.md`), preservando integralmente o relatório e o acervo experimental originais.
  - **`D-04`:** dispensa de rodada corretiva experimental, novos ensaios e reconstrução da candidata naquela etapa complementar, preservando as delimitações `AD-CSS-01` a `AD-CSS-09` (`Range.getClientRects()` restrito à borda direita `> 0,001 px` com `charOverflow: null`/`N/A` em `erro-1`, leitura `getBoundingClientRect()` não instrumentada antes de `coordsAtPos()`, impressão focal em `erro-1` adaptado de `10` páginas em T2, rollback de inicialização efetivamente ensaiado com `hostChildrenAfterRollback: 0`, `orphanPaginatedElements: 0` e `cleanupStatus: "unconfirmed"`, e consolidação de `345 -> 339` nós inline na remoção de `link` em T2 preservando `146` parágrafos e `12.992` caracteres).
- **Registro da preparação local (`24/11/2026`):** mediante autorização específica posterior de preparação da integração canônica (distinta de `D-03` e `D-04`) e correção documental focal `R1`, o código homologado, o teste focal e esta documentação ativa foram consolidados na branch isolada `prep/auto-css-c01-v1` sobre a base canônica documental `fa199af49d0adabbd15d1a244b919451ff2a4d27`. Na preparação local de `24/11/2026` sobre essa base, a candidata encontrava-se pendente de revisão e integração; esse registro descreve aquele corte histórico e não estabelece o estado remoto de versões posteriores nem comprova publicação no registro npm.

## Manutenção pós-F3 — Issue #15, PR #19 e Candidata T1-R2 / PR #22

Após o encerramento técnico-prático da iniciativa F3 e a consolidação documental R2 (via [Pull Request #20](https://github.com/JhonnyBCastro/document-editor/pull/20)), o ciclo de manutenção pós-F3 incorporou três marcos distintos à branch canônica `main`:

- **Remediação da Issue #15 via [Pull Request #21](https://github.com/JhonnyBCastro/document-editor/pull/21):** commit [`88aa3393a961d9c55318172fbedb993c4664810f`](https://github.com/JhonnyBCastro/document-editor/commit/88aa3393a961d9c55318172fbedb993c4664810f) — migração para `vite-plugin-dts` `^5.1.2` (`unplugin-dts` `1.1.2`), remoção de `minimatch` e `@microsoft/api-extractor` do lockfile de desenvolvimento e ampliação de `test:types:public` para `.`, `./presentation` e `./compose`; [Issue #15](https://github.com/JhonnyBCastro/document-editor/issues/15) encerrada como `completed`.
- **Atualização do Vitest via [Pull Request #19](https://github.com/JhonnyBCastro/document-editor/pull/19):** commit [`1f689059639a3160b4fe0fd6afb440bc8d48db25`](https://github.com/JhonnyBCastro/document-editor/commit/1f689059639a3160b4fe0fd6afb440bc8d48db25) (`HEAD^{tree}: 4948ede6b8746f050894b856cc9aaa4fc606b5c4`) — atualização de `vitest` para `5.1.1`.
- **Alinhamento Tiptap e correções de compatibilidade v2/v3 (`T1-R2`) via [Pull Request #22](https://github.com/JhonnyBCastro/document-editor/pull/22):** integrada por squash and merge em `24/11/2026`, às `19:31:56 UTC`, no marco funcional pós-F3 utilizado como base desta consolidação documental: [`977f106c2fcf46771f46ae3a40813ddbc24f1297`](https://github.com/JhonnyBCastro/document-editor/commit/977f106c2fcf46771f46ae3a40813ddbc24f1297) (pai único `1f689059639a3160b4fe0fd6afb440bc8d48db25`). A árvore candidata (`a8051788...`), a árvore validada pelo `CI/verify` (Run `45435569900`, Job `138592317584`, commit sintético `99cf8de603bfe3e56a94d28c27ef232ca8316c6b`) e a árvore integrada na `main` correspondem integralmente a `f961be2ebca7f675445fa9d765a1205d893b55ee`.
- **Encerramento automático das PRs #17 e #18 pelo `dependabot[bot]`:** posteriormente ao merge da PR #22, em `24/11/2026`, o `dependabot[bot]` encerrou automaticamente, sem merge individual e sem intervenção manual do Construtor, a [PR #17](https://github.com/JhonnyBCastro/document-editor/pull/17) (campo REST `closed_at`: `19:34:04 UTC`; evento de encerramento: `19:34:05 UTC`) e a [PR #18](https://github.com/JhonnyBCastro/document-editor/pull/18) (campo REST `closed_at`: `19:34:05 UTC`; evento de encerramento: `19:34:06 UTC`), uma vez que as dependências já se encontravam atualizadas na `main`. Não houve nova execução do workflow `CI/verify` após o merge no recorte consultado (as execuções `45471444376` e `45471444835` pertencem ao Dependabot).
- **Distribuição experimental integral `T1-R2`:** versão nominal `0.1.0-rc.4`, `107.674` bytes, `35` arquivos, SHA-256 `63da938292df3ac6b577cf6d3b6be2bebc40d43e46912068189e719f09651d0a`. Sua identidade byte a byte com o tarball reconstruído na preparação da PR #22 foi confirmada independentemente pela Frente A. Esse artefato é distinto do tarball histórico `M-01` da F3 (`cdce16900a...`, `105.255` bytes, `26` arquivos) e não comprova publicação no registro npm.
- **Validações da `T1-R2` (em seus respectivos recortes):** `223` testes aprovados em `20` arquivos (não métrica de cobertura), 3 builds aprovados, verificação pública TypeScript, consumidores independentes em Tiptap `2.27.3` e `3.35.0` com instalações congeladas (`npm ci`) e validação focal em navegador com medições geométricas físicas selecionadas, sem certificação universal de versões, navegadores, geometria ou segurança (veja [limitações](limitations.md#manutenção-pós-f3--alcance-e-ressalvas-da-candidata-t1-r2-pr-22-977f106c) e [desenvolvimento](development.md#manutenção-pós-f3--candidata-t1-r2-e-pr-22-24-de-novembro-de-2026)).

## Iniciativa F3 — marco histórico de incorporação e validação (`PR #16`)

A iniciativa `CROSS-LAB-001/ED-PACKAGE-RUNTIME-F3` incorporou à branch `main`, via [Pull Request #16](https://github.com/JhonnyBCastro/document-editor/pull/16), o commit homologado [`a0c92d5765a9832c5c03794e196fa23552fe0cbc`](https://github.com/JhonnyBCastro/document-editor/commit/a0c92d5765a9832c5c03794e196fa23552fe0cbc) (`HEAD^{tree}: f5fb00cdff33c8b17957fd6da4a01d72118f18b8`), contemplando a guarda de coordenadas degeneradas e precedência manual (`C-02/R3`) e a distinção entre aborto e convergência em ciclo multi-passe com remoção pública de `getLastConvergenceState()` (`C-03/R2`).

- **Pacote empacotado a partir desse commit (`M-01`):** `jhonny_bcastro-document-editor-0.1.0-rc.4.tgz` (`105.255` bytes, `26` arquivos, SHA-256 `cdce16900a7c6d3c09a827803a2367add3f495d53481a8ae86d283c7f19f99d0`, integridade `sha512-IRFvmlg2NL/YmNxdj0pZvF15DmwZV12ZrOj+y86vD52PThSTgpLJbccb3XEZ9iOyP+qvHcMK3mjNBOKu95Ldwg==`). Como a versão `0.1.0-rc.4` do manifesto repete a string anterior, a procedência binária é comprovada pelo SHA-256 do tarball e dos `26` arquivos internos, sem equivaler a publicação no registro npm.
- **Validações associadas (com ressalvas):** suíte unitária `18/18` (`209/209` testes em `M-01`), campanha consumidora pós-merge (`M-00 a M-06` e complemento `E-00 a E-04`, aprovados com ressalvas) e validação prática pelo Autor (`U-02 a U-05`, homologada com as ressalvas `OBS-U05-01`, `OBS-U05-02`, `UX-U03-01` e `DOC-U05-01`).
- **Reconciliação de referências históricas:** os vetores e tamanhos primários de referência são definidos diretamente pelos arquivos brutos (`cv01-state-a.json`, `cv01-state-b.json`, `cv02-erro1-c01-scroll1.json`, `m00-preflight-record.json`), nos termos do adendo `ED-PACKAGE-RUNTIME-F3-HISTORICAL-REFERENCE-RECONCILIATION-ADDENDUM-001` e do seu complemento corretivo `ED-PACKAGE-RUNTIME-F3-HISTORICAL-REFERENCE-RECONCILIATION-CORRIGENDUM-001`.

## Corte posterior — Composição Coordenada V1

A implementação, a revisão independente e a homologação técnica da Composição Coordenada V1 foram concluídas no escopo autorizado e nos ambientes verificados, conforme a decisão do responsável pelo projeto e o parecer conclusivo já registrados. Este texto referencia esse fechamento; não cria nova decisão de homologação nem amplia seu alcance.

O responsável pelo projeto declarou ter realizado o commit e enviado as alterações ao GitHub para preservar o estado do código. Não foram informados aqui hash, branch ou data dessa operação, nem houve confirmação independente do conteúdo remoto nesta análise documental. O envio não equivale a release, publicação npm ou autorização para essas ações.

A leitura local de documentação, implementação, tipos e manifesto não comprova identidade com o remoto ou com qualquer tarball. As referências de commits e distribuição abaixo pertencem aos respectivos cortes históricos; não são tratadas como HEAD atual nem recebem retroativamente a Composição Coordenada V1.

O [registro de aprovações](https://app.notion.com/p/40701a4f21f68173a384e3502bbb6b57) e a [investigação de composição](https://app.notion.com/p/40501a4f21f681359935df0f1d95e42c) mantêm as decisões e revisões de origem, sujeitos ao acesso ao workspace. A separação entre resultados reproduzidos na revisão conclusiva, rodadas anteriores e relatos do construtor está em [desenvolvimento](development.md#composição-coordenada-v1--evidências-por-procedência). Nenhum comando de teste ou build foi repetido para produzir esta atualização documental; não se afirma preservação remota de arquivos temporários locais.

## Validação do consumidor V1 — encerramento de 29/10/2026

A validação independente do consumidor foi formalmente encerrada pelo responsável pelo projeto, com ressalvas, no escopo autorizado e nos ambientes verificados, após o parecer conclusivo da Frente A sobre a Rodada 3. Esse encerramento é distinto da homologação técnica anterior da biblioteca e não constitui nova homologação, release ou publicação npm.

O laboratório usou o tarball `jhonny_bcastro-document-editor-0.1.0-rc.4.tgz`, SHA-256 `ce99cf63c920d889048806d30b238101281f255889d0cab86845fec7374c715f`. Ele não deve ser confundido com o artefato histórico de hash `fa869168a25bd9c6266188a1075fe714d2db15c3fa5fdf964ec35584e37dee14` citado na receita manual. A versão `0.1.0-rc.4`, isoladamente, não identifica esses bytes.

Os registros de origem são o [encerramento definitivo](https://drive.google.com/file/d/1xaWpOYhO64jIo2PZXlsKsPs1Q-RNJt_U/view), SHA-256 `4f0a28e43478c62819b444c706c30a7a823bf54959a59b85d99a4d798508ca35`, e o [parecer independente da Rodada 3](https://drive.google.com/file/d/1oV_aovKdVbfJ42YPwjwc4zmh_SqPNnZy/view), SHA-256 `b5c2f8ccaa5b3b696cd2e341213128a23824ebc46f15abe5006ba877cd2b7ca8`. O [backup das evidências](https://drive.google.com/drive/folders/11KQASZhYEyQkql3Y7dww5bOzkGE2zlR1) preserva os relatórios e resultados anteriores; esses links podem exigir permissão e não são dependências de runtime.

O parecer combina resultados anteriores preservados, inspeção dos verificadores e artefatos e recálculo independente da geometria. TypeScript e build do consumidor são sustentados pelos logs contemporâneos do executor, não por nova execução da Frente A. Os detalhes de ambiente e alcance estão em [desenvolvimento](development.md#validação-do-consumidor-v1--29-de-outubro-de-2026) e [limitações](limitations.md#consumidor-v1--alcance-do-encerramento-de-29102026).

O fechamento do laboratório não comprova a execução literal dos exemplos propostos do README/Quick Start nem uma matriz universal de compatibilidade. A divergência de metadados `rc.4` no manifesto de origem e `rc.2` no lockfile permanece registrada, sem alteração desses arquivos por esta atualização.

## Manutenção posterior — normalização de metadados e Live Demo, 29/10/2026

A versão canônica de trabalho permanece `0.1.0-rc.4`, conforme o manifesto vigente. Foram alinhados apenas `package-lock.json.version` e `package-lock.json.packages[""].version`, antes em `0.1.0-rc.2`. A comparação estrutural confirmou que os demais metadados e registros de dependências do lockfile permaneceram iguais. Não houve instalação, nova versão, regeneração ou substituição do tarball validado, release ou publicação. A divergência registrada acima pertence ao artefato e ao corte de origem; está preservada como histórico, sem continuar como candidata de versão atual.

O Live Demo passou a consumir entradas públicas por autorreferência aos artefatos existentes de `dist/`, com fluxos coordenado e manual. Sua checagem TypeScript, build próprio e navegação focal são evidências desta manutenção, distintas dos logs do consumidor V1. Não foi reconstruída a biblioteca nem reaberta a homologação/validação anterior. Veja [notas, alcance e resultados daquela manutenção](../examples/live-demo/NOTES.md#registro-histórico-da-demo-linear). Os exemplos documentais completos continuam identificados como propostos; esta manutenção verificou fluxos adaptados, não sua execução literal.

## Linha e distribuição — corte histórico de 22/10/2026

Referência documental: `dev/cons014-composed-20261022`, commit `1962cdbb3456cc989b064017137d48a8df143d3d`. A branch foi enviada ao remoto e sua presença foi confirmada pelo usuário no GitHub em 22/10/2026. Isso não constitui publicação de pacote, merge ou homologação geral.

O manifesto declara `@jhonny_bcastro/document-editor` e `0.1.0-rc.4`. A declaração permanece no arquivo; o código desta linha não é identificado como os bytes do tarball RC.4 histórico. Não se anuncia uma nova versão nem se presume publicação npm do estado atual. A licença permanece [MIT](../LICENSE).

## CONS-014 — preservação e reprodução, 22/10/2026

| Referência | OID | Alcance |
|---|---|---|
| Base canônica | `1680a5905bcf321fafa73af38534362e326f0cf8` | Base histórica anterior à preservação das alterações locais. |
| Checkpoint canônico | `2ae591a35e97add1d854cb78276688cebf2acf84` | Preservação das seis modificações rastreadas e três testes locais inventariados. |
| Snapshot experimental independente | `318da90db44eb7604ee13f320a2fdf58cdcc8629` | Commit-raiz em repositório separado; não inventa ancestralidade Git para a cópia física. |
| Reprodução experimental | `835f75df0693a1807f39cfc003081b0fd2f36442` | Descendente do checkpoint canônico; reprodução do conjunto inventariado. |
| Desenvolvimento composed | `1962cdbb3456cc989b064017137d48a8df143d3d` | Descendente da reprodução, com adaptação focal de cinco arquivos da Live Demo. |

A matriz de reprodução registrou 133 caminhos: 11 adicionados, 16 substituídos, 66 preservados literalmente, um `.gitignore` adaptado e 39 excluídos apenas na reprodução. A árvore candidata contém 94 arquivos; a diferença intencional de `.gitignore` permite fixtures PNG. Arquivos excluídos da candidata permanecem recuperáveis no checkpoint, sem exigir restauração dos consumidores antigos.

O snapshot experimental é uma fonte identificada, não selo de correção integral. A linha de desenvolvimento mantém parentesco com o checkpoint canônico; isso não atribui histórico próprio comprovado à cópia experimental.

## Evidências e alcance

Os relatórios CONS-014 registraram 118 testes em 11 arquivos, builds Core/Presentation e execução headless delimitada. No checker, `freshLayoutRound: true` coexistiu com `idempotent: false` e violações geométricas. O usuário relatou sessão manual favorável, sem homologação geral. A suíte focal C-05 pertence a outro workspace e não foi incorporada por presunção a esta evidência.

Os dossiês completos de preservação, reprodução e validação permanecem externos ao repositório, nas sessões `session-20261022T210900Z_a7f3d2e1` e `session-20261022T172500Z_e83b1a4f`. Não foram importados logs, capturas ou backups para completar artificialmente o arquivo público. Essas referências permitem identificar os registros de origem, mas não prometem disponibilidade pública dos artefatos.

A revisão final confirmou o índice e os nove arquivos locais originais contra as referências anteriores, além da branch criada no repositório canônico. As ressalvas do Checkpoint 0 e da Fase 1 permanecem; não se converte preservação observada em prova de ausência global de escritas concorrentes.

Veja [história](project-history.md), [limitações](limitations.md) e [arquivo](archive/README.md).

---

## Registro anterior preservado

O texto abaixo conserva o corte da consolidação anterior. Expressões como “vigente”, “não publicada” e “sem commit” pertencem àquela etapa, não ao estado atual da branch. Apenas o destino do link ao arquivo histórico foi atualizado.

### Proveniência do produto — corte anterior

### Origem histórica

Extração document-editor a partir do laboratório editor-lab@0.2.2 em02/10/2026, referência histórica ec1c69765648e12b6ce224fb5ef19e4b3210803d. ExperimentosEXP e registros permanecem no laboratório/arquivo; não são dependências de runtime. ADR-001/002/003 e releases locais conservam seus textos/datas/alcances.

### Consolidação canônicaA —12/10/2026

Linha-base fix/reopen-002-f2-r4, HEAD83389999102626309dcb90ff8e8a1d38d3f05a4e, pai8a8f3ef45df1cc6e21bd491ad3a482cd155ef3f8. O relatório GATE-VANILLA-PARTIAL-RUN-001 exclusivo dessa linha permanece preservado. A presença de d6918c noutra branch não significava incorporação; a consolidação aplica deltas de produto sem cherry-pick/merge/commit.

| Commit de origem | Pai | Arquivos/regiões pertinentes |
|---|---|---|
| d6918c1233030667f3c8aae3ccf2e41f3787babb | 8a8f3ef45df1cc6e21bd491ad3a482cd155ef3f8 | controller.scheduleRender e novo core-stability.spec.ts |
| a25e69182a42ee5344fc297c796a8ff43a6d51ba | d6918c1233030667f3c8aae3ccf2e41f3787babb | controller/decorations/extension/types e paint-mode.spec.ts: seleção de pintura |
| d6770323018bd460e557b4c2bfb4fd4e4b997e84 | a25e69182a42ee5344fc297c796a8ff43a6d51ba | decorations/types e paint-mode.spec.ts: arestas geométricasB1 e regressões |

Quatro fontes e dois testes correspondem às fontes finaisB1 aprovadas no escopo. Outros src, configs, package-lock, exports/peers/versão e históricos permanecem fora dessa integração. Package altera somente scripts.test; documentos vivos refletem estado vigente, sem importar governança inteira.

### Alcance das evidências

B1 teve aceite unitário/técnico delimitado: tentativa inicial de testes falhou por normalizaçãoJSDOM e a correção no teste foi registrada. Ensaios históricos não são resultados próprios da canônica consolidada. Campanha004 satisfez paresL/T delimitados, manteve diferençasS/saída3 e revisão visual separada; não homologação. DV2 teve interrupção de supervisão e vídeo complementar, sem causa/correção geral demonstrada.

Autorizações, patches, recuperação e capturas desta consolidação ficam no dossiê externo identificado como CANONICAL-CONSOLIDATION-A-001, sob revisãoFrenteA e autoridadeBoby. Este índice fornece identificadores portáteis, não caminhos de máquina para consumo do produto. Não houve nova publicação nem transferência de selo/PASS histórico. Ver [índice da consolidação](archive/consolidation/CANONICAL-CONSOLIDATION-001.md).
