# Ferramentas MCP 1.3 — referência histórica

> Para o catálogo definitivo da 1.6, os contratos consolidados e a migração dos 12 aliases, consulte [o guia da 1.6](mcp-1.6.md).

O servidor publica 80 ferramentas: 33 de terminal/arquivos/browser e 47 semânticas. Os nomes e schemas completos estão disponíveis em tools/list e em `npm run doctor`.

A branch `mcp-1.3` mantém os contratos da `mcp-1.2` e evolui os braços de browser por upsert: modos efêmero, persistente e compatibilidade CDP no `browser_start`, cursor visual overlay, execução planejada em lote, allowlist por sessão, perfis dedicados e encerramento dos browsers criados pelo MCP.

## Chamada e resposta

Cada ferramenta recebe os parâmetros da operação e devolve seu resultado. Ferramentas semânticas retornam JSON no formato `{ok,warnings,errors,data}`. Falhas retornam `isError=true`, motivo, mensagem e sugestões de ferramentas alternativas. Parâmetros incompatíveis com o schema são reportados pelo SDK.

## Browser - 18 ferramentas

| Ferramenta | Uso |
|---|---|
| screenshot_url | Abre URL em browser temporário e retorna screenshot. |
| browser_start | Cria sessão de browser. `mode="ephemeral"` preserva o comportamento antigo; `mode="persistent"` usa perfil dedicado; `mode="compatibility"` abre Edge/Chrome dedicado via CDP local. |
| browser_list_sessions | Lista sessões com modo, perfil, cursor, allowlist, porta CDP e processo próprio quando existir. |
| browser_open_url | Navega dentro da sessão, aplicando allowlist quando configurada. |
| browser_get_url | Retorna URL e título atuais. |
| browser_screenshot | Evidência visual de QA/debug; pode esconder cursor com `includeCursor: false` ou no `visualMode="ux"`. |
| browser_console | Evidência de QA/debug; retorna eventos recentes de console, page errors e rede após interações/checkpoints. |
| browser_resize | Redimensiona viewport. |
| browser_close | Fecha a sessão; no modo compatibility também encerra o browser dedicado criado pelo MCP. |
| browser_kill_owned | Fecha todas as sessões cujo processo de browser foi criado e rastreado pelo MCP. |
| browser_cursor | Controla o cursor visual overlay: `enable`, `disable`, `move`, `status`. |
| browser_run_actions | Padrão operacional para formulários e fluxos multi-ação. Use após `browser_snapshot` para executar a sequência planejada em lote; em QA, não usar como única evidência. |
| browser_snapshot | Mapeia a página com refs numeradas; primeiro passo recomendado antes de `browser_run_actions` e checkpoint de QA antes/depois de interações. |
| browser_click | Ação avulsa/fallback por ref/seletor; em QA passo a passo, use para observar estado após clique. |
| browser_fill | Ação avulsa/fallback por ref/seletor; em QA passo a passo, use para observar foco, validação ou blur. |
| browser_scroll | Rola a página. |
| browser_key | Ação avulsa/QA de teclado para foco, atalhos, tab order e submissão por Enter. |
| browser_hover | Ação avulsa/fallback por ref/seletor; em QA passo a passo, use para observar estado de hover. |
| browser_wait | Checkpoint de QA/espera antes de nova observação, screenshot ou leitura de console. |

### Modos de browser

`browser_start` aceita `mode: "ephemeral" | "persistent" | "compatibility"`.

- `ephemeral`: padrão antigo, headless por padrão, sem perfil persistente.
- `persistent`: perfil dedicado em `browser-profiles/<profileName>`, visível por padrão quando `headless` não é informado.
- `compatibility`: Edge/Chrome dedicado aberto pelo MCP com CDP em `127.0.0.1`, perfil dedicado e processo rastreado.

O MCP não usa o perfil pessoal principal. Dois browsers não devem usar o mesmo perfil dedicado ao mesmo tempo; o servidor bloqueia segunda sessão com o mesmo `profileName`.

### Cursor visual

O cursor visual é um overlay injetado na página. Ele não move o mouse real do Windows.

- Modo operação: cursor ligado por padrão em sessões visíveis/headed.
- Modo demonstração/gravação: usar `visualMode="demo"` ou `cursor=true` quando o usuário pedir explicitamente.
- Modo validação UX: usar `visualMode="ux"`; screenshots escondem/desligam o cursor por padrão. QA visual é executado pela IA, sem depender de operação manual do usuário.

### Ritmo e execução em lote

`browser_start` aceita `actionPace: "normal" | "slow"`.

- `normal`: padrão. O cursor continua visível quando habilitado, mas o MCP reduz esperas artificiais para executar rápido.
- `slow`: operação acompanhável, útil quando o usuário pedir apresentação lenta. Não é modo lesma; só aumenta a pausa do cursor entre ações.

`browser_run_actions` recebe uma lista de ações planejadas (`fill`, `select`, `click`, `hover`, `check`, `uncheck`, `key`, `scroll`, `wait`) e executa em uma única chamada. O contrato para agentes é: em operação normal/padrão, formulários e fluxos com várias ações devem seguir `browser_snapshot` -> análise/mapa da tela -> `browser_run_actions` com `pace: "normal"`. Quando o usuário pedir apresentação/lento/acompanhável, manter o mesmo lote e usar `pace: "slow"`. `browser_click`, `browser_fill` e `browser_hover` ficam para ações avulsas ou fallback.

Para QA funcional/UX feito pela IA, `browser_run_actions` pode preparar estado ou percorrer trechos repetitivos, mas não deve ser a única evidência. A validação deve intercalar ação, observação e checkpoint: `browser_snapshot` para estado estruturado, `browser_screenshot` para evidência visual limpa, `browser_console` para erros e warnings, e ações avulsas (`browser_click`, `browser_fill`, `browser_key`, `browser_hover`, `browser_wait`) quando for necessário observar foco, validação, hover, tab order, loading ou mensagens intermediárias.

Isso preserva o padrão adaptativo: a automação é montada para a tela atual e para a intenção do usuário, sem chumbar um site/formulário fixo.

### Allowlist

`allowedDomains` pode ser informado em `browser_start`. Lista vazia significa navegação livre. Regras aceitas:

- domínio exato: `example.com`;
- subdomínios: `.example.com` ou `*.example.com`;
- tudo: `*`.

URLs `about:` e `data:` são permitidas para fixtures/testes. Protocolos diferentes de HTTP/HTTPS são bloqueados em navegação normal.

## Cadernos e vault — 15 ferramentas

| Ferramenta | Uso |
|---|---|
| vault_resolve | Resolve Documents, vault e diretório de atividades. |
| vault_doctor | Diagnostica a estrutura mínima do vault/cadernos; somente leitura e sem reparo automático. |
| vault_bootstrap_plan | Monta plano dry-run para criar/reparar a estrutura mínima do vault; somente leitura. |
| vault_ensure_structure | Garante/repara a estrutura mínima do vault de forma idempotente, criando apenas itens ausentes. |
| vault_bootstrap_apply | Aplica o bootstrap do vault após aprovação explícita, sem sobrescrever arquivos existentes. |
| vault_read_preinstruction | Lê a pré-instrução inteira ou por linhas. |
| vault_find_activity | Busca por título, tags, card, status ou conteúdo. |
| vault_create_activity | Cria caderno com ID próprio; títulos repetidos geram IDs diferentes. Aceita `template: "standard" | "full"`. |
| vault_create_subactivity | Cria rodada vinculada ao parent. Aceita `template: "standard" | "full"`. |
| vault_resume_activity | Retorna contexto e arquivos de atividade existente. |
| vault_read_activity_file | Lê o arquivo indicado, completo ou por linhas. |
| vault_append_progress | Acrescenta andamento com timestamp. |
| vault_append_discovery | Acrescenta descoberta com timestamp. |
| vault_append_decision | Acrescenta decisão com timestamp. |
| vault_link_reference | Registra referência entre atividades. |

`activityId` ou `subactivityId` identifica o caderno de destino. Quando ambos são fornecidos, `subactivityId` seleciona o destino. Não há atividade global implícita. Retomada e append reconhecem os nomes legados `08_ANDAMENTO.md` e `05_DECISOES_E_GUARDRAILS.md`.

### Bootstrap autossuficiente do vault

`vault_doctor` é somente leitura. Ele verifica a estrutura mínima do `AI_Memory_Vault` e do `AI_Planejamento_de_Trabalho`, incluindo índices, `90_SYSTEM`, `CHATGPT_PREINSTRUCTION.md`, `PROTOCOL.md`, `SCHEMA.md`, `VAULT_ID.md`, `CHANGELOG.md` e `01_PROFILE/forma-de-trabalhar.md`. O retorno classifica o estado como `healthy`, `missing`, `degraded` ou `blocked`.

`vault_bootstrap_plan` também é somente leitura. Ele retorna ações planejadas como `create_directory`, `create_file`, `skip_existing` ou `conflict`, sempre com `willOverwrite: false`.

`vault_ensure_structure` executa reparo idempotente para o dia a dia: cria apenas pastas/arquivos ausentes, preserva conteúdo existente e pode ser chamado repetidas vezes sem reescrever o que já existe.

`vault_bootstrap_apply` é a aplicação explícita do bootstrap. Para evitar escrita acidental, exige `approval: "APPLY_VAULT_BOOTSTRAP"`. Mesmo aprovado, continua usando comportamento create-only e não sobrescreve arquivos existentes.

Estrutura mínima gerenciada:

```text
<Documentos>\AI_Memory_Vault\
  00_INDEX.md
  01_PROFILE\
    INDEX.md
    forma-de-trabalhar.md
  10_PROJECTS\
    INDEX.md
  20_TECH_PATTERNS\
    INDEX.md
  30_DOMAINS\
    INDEX.md
  80_MISC\
    INDEX.md
  90_SYSTEM\
    INDEX.md
    CHATGPT_PREINSTRUCTION.md
    PROTOCOL.md
    SCHEMA.md
    VAULT_ID.md
    CHANGELOG.md

<Documentos>\AI_Planejamento_de_Trabalho\
  INDEX.md
```

### Template opcional de atividade

`vault_create_activity` e `vault_create_subactivity` mantêm o comportamento padrão quando `template` é omitido ou `standard`. Com `template: "full"`, além dos arquivos já existentes, o caderno recebe:

```text
06_VALIDACOES.md
07_BACKLOG.md
```

Não foi criada uma ferramenta `vault_create_activity_from_template`, para evitar duplicação funcional com as tools já existentes.

## Arquivos/encoding — 9 ferramentas

| Ferramenta | Uso |
|---|---|
| file_search | Busca por nome/conteúdo na raiz indicada. |
| file_apply_patch | Substitui a primeira ocorrência de oldText por newText. |
| file_replace_exact | Mesmo contrato de substituição exata. |
| file_compare | Retorna diff textual. |
| file_read_json | Lê e interpreta JSON. |
| file_write_json_pretty | Cria ou substitui JSON formatado. |
| encoding_detect | Detecta UTF-8/UTF-16/BOM ou informa encoding desconhecido. |
| encoding_check_mojibake | Localiza padrões suspeitos por linha. |
| encoding_scan_folder_mojibake | Pesquisa padrões em arquivos textuais. |

Patch preserva o encoding/BOM e o texto fora do trecho substituído. `backup=true` cria uma cópia dos bytes anteriores. Se oldText não existir, retorna erro porque não há trecho para substituir. JSON inválido ou encoding não reconhecido são reportados como erros de formato. A escrita usa temporário no mesmo diretório e rename.

## Projeto/Git — 6 ferramentas

`project_detect`, `project_git_status`, `project_current_branch`, `project_safe_worktree_summary`, `project_require_known_repo`, `project_find_file`.

`project_require_known_repo` é uma consulta comparativa: devolve `rootMatches`, `branchMatches`, `salesforceMatches` e `matches`. As demais ferramentas não dependem dessa consulta. O status Git distingue staged, unstaged e untracked, usando porcelain com separador NUL.

## Salesforce/OmniStudio — 11 ferramentas

| Ferramenta | Uso |
|---|---|
| sf_org_list | Lista orgs/aliases. |
| sf_current_org | Exibe os dados da org indicada. |
| sf_query | Executa SOQL. |
| sf_query_tooling | Executa consulta pela Tooling API. |
| sf_deploy_metadata | Executa deploy dos componentes indicados. |
| sf_validate_deploy | Executa deploy start com dry-run. |
| sf_retrieve_metadata | Executa retrieve dos componentes indicados. |
| sf_run_apex_anonymous | Executa o arquivo Apex indicado. |
| sf_omnistudio_export_datapack | Exporta as keys indicadas via Vlocity Build. |
| sf_omnistudio_compare_versions | Compara DataPacks JSON locais. |
| sf_omnistudio_check_active_version | Consulta versões usando objeto/campos informados. |

Exemplo de chamada de metadata:

```json
{"cwd":"D:\\Trabalho\\repo","targetOrg":"uat","components":["ApexClass:MinhaClasse"],"testLevel":"RunLocalTests"}
```

`cwd` seleciona o diretório de execução e `targetOrg` a org. `components` usa o formato da CLI `Tipo:Nome`. `testLevel` e `tests` selecionam a execução de testes Salesforce. O retorno da CLI pode conter job pendente; o status retornado informa o andamento.

OmniStudio usa os nomes de objeto/campos fornecidos e não presume namespace. Export requer Vlocity Build e gera seu job em diretório de saída próprio. No Windows, os adaptadores localizam o pacote Node da CLI para preservar argumentos literalmente, incluindo espaços e aspas.

A exportação executa o YAML por nome relativo dentro do diretório gerado, compatível com o resolvedor de jobs do Vlocity no Windows. Usa `autoUpdateSettings: false` para limitar a operação à exportação. O resultado inclui `exportedFiles`, com arquivos `_DataPack.json` existentes e JSON validado; saída vazia retorna `datapack_export_empty`, mesmo que a CLI encerre com código zero. Isso verifica geração de artefatos, sem afirmar equivalência completa com cada componente da org.

## Evidências/logs — 6 ferramentas

`evidence_create_note`, `evidence_attach_file_reference`, `evidence_capture_command_result`, `evidence_summarize_test_run`, `log_tail_file`, `log_search`.

Evidências registram o conteúdo fornecido na atividade indicada. Captura de resultado não executa o comando: armazena os campos informados pelo chamador. Resumo conta passed/failed/skipped. Referências guardam caminho e motivo. Leituras retornam o conteúdo do arquivo, dentro da paginação selecionada.

## Configuração e aspectos técnicos

Documents é resolvido pelo Windows. `semantic.documentsPath`, `semantic.vaultRoot` e `semantic.planningRoot` permitem indicar outras localizações. `MCP_SETTINGS_PATH` seleciona outro JSON de configuração. JSON de configuração inválido é reportado durante a inicialização.

São mantidos limites operacionais de tempo, tamanho de saída e paginação. Leitura integral padrão: 5 MiB; resposta até 500 mil caracteres conforme ferramenta. Ranges são lidos em streaming e informam continuação. Buscas usam profundidade/tamanho e `search.skipDirs` para reduzir arquivos gerados. Links explícitos são tratados pelo filesystem; varreduras não seguem links para evitar ciclos.

Identificadores de processo/browser correspondem às sessões criadas pelo servidor. Arquivo inexistente, processo encerrado, CLI ausente, erro de formato e erro do sistema operacional são devolvidos ao chamador. A API das ferramentas e os limites da CLI/Windows definem os parâmetros suportados.

## Testes

`npm test`: contratos semânticos, arquivos/Git reais e executor Salesforce simulado. `npm run test:local`: contratos locais via stdio real, com fixtures próprias e sem acesso a org Salesforce. `npm run test:tools -- <scratch> <report.json>`: regressão das ferramentas originais via stdio. `npm run check`: sintaxe. `npm run doctor`: versão e descoberta.

As validações da `mcp-1.3` devem registrar a fatia de browser seguro, cursor overlay e CDP dedicado. As validações da `mcp-1.2` continuam em `docs/mcp-1.2-radar.md`; as validações históricas da `mcp-1.1` permanecem em `docs/mcp-1.1-radar.md`.
