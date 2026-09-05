# Ferramentas MCP 1.1

O servidor publica 73 ferramentas: 30 de terminal/arquivos/browser e 43 semânticas. Os nomes e schemas completos estão disponíveis em tools/list e em `npm run doctor`.

## Chamada e resposta

Cada ferramenta recebe os parâmetros da operação e devolve seu resultado. Ferramentas semânticas retornam JSON no formato `{ok,warnings,errors,data}`. Falhas retornam `isError=true`, motivo, mensagem e sugestões de ferramentas alternativas. Parâmetros incompatíveis com o schema são reportados pelo SDK.

## Cadernos — 11 ferramentas

| Ferramenta | Uso |
|---|---|
| vault_resolve | Resolve Documents, vault e diretório de atividades. |
| vault_read_preinstruction | Lê a pré-instrução inteira ou por linhas. |
| vault_find_activity | Busca por título, tags, card, status ou conteúdo. |
| vault_create_activity | Cria caderno com ID próprio; títulos repetidos geram IDs diferentes. |
| vault_create_subactivity | Cria rodada vinculada ao parent. |
| vault_resume_activity | Retorna contexto e arquivos de atividade existente. |
| vault_read_activity_file | Lê o arquivo indicado, completo ou por linhas. |
| vault_append_progress | Acrescenta andamento com timestamp. |
| vault_append_discovery | Acrescenta descoberta com timestamp. |
| vault_append_decision | Acrescenta decisão com timestamp. |
| vault_link_reference | Registra referência entre atividades. |

`activityId` ou `subactivityId` identifica o caderno de destino. Quando ambos são fornecidos, `subactivityId` seleciona o destino. Não há atividade global implícita. Retomada e append reconhecem os nomes legados `08_ANDAMENTO.md` e `05_DECISOES_E_GUARDRAILS.md`.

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

`npm test`: contratos semânticos, arquivos/Git reais e executor Salesforce simulado. `npm run test:tools -- <scratch> <report.json>`: regressão das ferramentas originais via stdio. `npm run check`: sintaxe. `npm run doctor`: versão e descoberta.

A validação em org real e pelo túnel/conector está registrada em `docs/mcp-1.1-radar.md`.
