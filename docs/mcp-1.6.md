# MCP ChatGPT Full PC Dev — guia técnico da 1.6

**Branch:** mcp-1.6 · **Versão do pacote:** 1.6.0-dev.0 · **Catálogo:** 71 ferramentas públicas. Homologação funcional local e pelo túnel Windows concluída nos cenários abaixo. Este guia é a referência atual; [histórico F0–F9](mcp-1.6-dev.md) registra a evolução, e [1.5](mcp-1.5.md) documenta o baseline.

## Instalação, atualização e operação independente

Siga o [README](../README.md) e o [guia do túnel](../TUNNEL_SETUP.md). Em uma nova máquina, clone a branch mcp-1.6, execute install-deps.cmd e doctor.cmd. Confirme version=1.6.0-dev.0 e toolCount=71. Obtenha o executável do túnel separadamente e configure seu próprio acesso. O servidor é local; o GitHub hospeda o código, não o servidor em execução.

Ao migrar da 1.5, preserve uma instalação funcional para rollback, encerre apenas o túnel que pretende substituir, inicie a 1.6 e atualize Scan Tools/Refresh do conector. Confirme 71 ferramentas e read_file.returnFormat. O mesmo tunnel_id não deve ser usado por dois clientes simultaneamente. Não compartilhe chave, perfil autenticado, logs, configuração privada ou Vault. O campo antigo toolProfile não seleciona catálogos nesta versão.

O MCP funciona **sem Vault**: os schemas e as descrições publicados ensinam quando usar ferramentas individuais, agrupar argumentos conhecidos, proteger revisões e recuperar resultados. Vault e cadernos são opcionais para conhecimento especializado e continuidade. Se desejar usá-los, diagnostique com vault_doctor, consulte vault_bootstrap_plan e aplique somente o bootstrap autorizado; não é necessário copiar memórias de outra pessoa.

## Escolha operacional

| Necessidade | Recurso |
|---|---|
| Várias leituras, inspeções ou escritas com argumentos conhecidos | execute_batch; sequencial, até 200 operações |
| Alterações distintas no mesmo arquivo | file_apply_patch com patches e expectedRevision |
| Criar sem sobrescrever / substituir integralmente | write_file mode=create / replace com expectedRevision |
| Texto cuja indentação, espaços ou quebras importam | read_file returnFormat=json |
| Arquivo grande, janela pequena e pressão de RAM | read_file readMode=stream |
| Vários termos na mesma raiz | file_search queries |
| Apenas branch Git | project_git_status mode=branch |
| Raiz do projeto e inspeção Git | project_detect inspect |
| Bootstrap / checkpoint | vault_read_preinstruction includeIndex; vault_append_record records |
| CLI, scripts e diagnóstico genérico | ps; para processo longo start_ps/read_process |
| Formulário com ações conhecidas / QA intermediário | browser_run_actions / snapshot, screenshot e ações individuais |

Não agrupe uma decisão cujo argumento depende de interpretar a saída anterior. Não limite o terminal para encaixar um caso em ferramenta especializada. Use sessões Playwright dedicadas; não use perfil pessoal por padrão.

## Batch — agrupar, recuperar e liberar

Exemplo (substitua UUID e caminhos por valores conhecidos):

```json
{"batchId":"00000000-0000-4000-8000-000000000001","operations":[{"id":"a","tool":"read_file","arguments":{"targetPath":"C:/repo/a.py","returnFormat":"json"}},{"id":"b","tool":"read_file","arguments":{"targetPath":"C:/repo/b.py","returnFormat":"json"}}]}
```

IDs únicos, nomes locais sem prefixo. dependsOn contém IDs anteriores que precisam ter sucesso; não interpola saídas. stopOnError=true é padrão; false continua itens independentes. maxDurationMs limita agendamento entre itens; não cancela imediatamente o handler ativo. Sucesso da chamada start_ps não prova sucesso do processo; leia estado/exitCode. Não é transação de vários arquivos.

Forneça UUID próprio **antes de mutações**. Em desconexão ou efeito incerto, consulte mode=status com o mesmo batchId; use mode=read_result com itemId e contentIndex para recuperar blocos. Use nextOffset/startOffset para texto; PNG é retornado como bloco nativo. Sem contentIndex, a resposta MCP bruta é recuperável como JSON paginado. Não repita mutação com novo UUID para recuperar sua saída. maxChars limita resultados inline, não todos os metadados/escapes. Resultados deferidos ficam disponíveis no journal.

Journal local por instância/UUID; associação opcional activityId/subactivityId grava referência no caderno antes dos efeitos, sem duplicar o payload. Se gravação do resultado falhar, o efeito pode ter ocorrido (unknown), não há rollback garantido. Para liberar resultados de lote concluído, use mode=release_results, batchId e confirm=RELEASE_BATCH_RESULTS; preserva antirreplay, não libera lote ativo/incerto ou protegido. Não há limpeza automática dos lotes. Logs podem conter dados sensíveis.

## Arquivos, busca e integridade

```json
{"targetPath":"C:/repo/a.py","returnFormat":"json","startOffset":0,"maxChars":10000}
```

O campo text preserva o texto decodificado, incluindo vazio, tabs e CRLF, com revision SHA-256 dos bytes integrais, returnedChars, totalChars, startOffset, endOffset, nextOffset, hasMore, truncated, offsetUnit e note. O modo text legado permanece padrão; alguns clientes removem whitespace das extremidades. Para fidelidade use JSON ou o envelope do Batch. Não faça trim do campo text. Se hasMore, use nextOffset e a revision recebida; se houver conflito, releia. Offsets são unidades UTF-16, sem dividir pares surrogate. startOffset prevalece sobre startLine. maxChars (100–500000; padrão 120000) limita a janela decodificada, não bytes da resposta JSON. JSON não é transporte binário.

readMode=stream percorre todos os bytes para hash/totalChars, guarda janela e lookahead; reduz memória, não garante menor latência ou I/O. UTF-8/UTF-16 com BOM, CRLF e tratamento legado de entradas malformadas preservados. A leitura revalida alterações observáveis, não promete snapshot contra qualquer escritor externo.

Para várias edições conhecidas, use file_apply_patch com expectedRevision real da leitura e patches:[{oldText,newText,occurrence?}]. Patches são sequenciais no conteúdo em memória e publicados de uma vez por arquivo. Se trecho repetido, occurrence é obrigatório; revisão obsoleta/trecho inválido impede publicação. O modo simples oldText/newText mantém primeira ocorrência. write_file mode=create não sobrescreve e falha se a publicação exclusiva não for suportada. mode=replace exige revisão e preserva BOM/encoding; overwrite é legado. Não use essas operações como editor binário.

Coordenação por caminho canônico/identidade e mutex cooperativo Windows entre instâncias 1.6 no mesmo host. Não coordena todos os programas externos, hosts ou árvores de diretórios; hardlinks existentes são recusados no replace guardado para não quebrar identidade. Staging/revalidação reduzem TOCTOU, não são CAS universal.

file_search queries admite até 32 termos com id, query, field=name/content/both, caseSensitive e offset. Cada arquivo elegível é lido uma vez por chamada, com contexto, revisão, totais e nextOffset por consulta. Paginar relê origem; se arquivos mudarem, reinicie. maxResultChars é orçamento de matches, não tamanho total da resposta. Consulta simples query+includeContent mantém contrato antigo. Sem cache persistente.

## Terminal e navegador

ps retorna stdout, stderr e exitCode; leia outputPending e sessionId quando houver. start_ps inicia processo em segundo plano. read_process usa stdoutOffset/stderrOffset independentes e informa continuação; não reexecute comando apenas para recuperar saída. Limite padrão de ps 120000 por canal; read_process máximo 120000 por página. Persistência local e limpeza manual seguem a [documentação 1.5](mcp-1.5.md), com inventário de lotes na 1.6. Não remova journals incertos.

Use browser_start em modo ephemeral, persistent ou compatibility (CDP dedicado); este último é modo de navegador, não perfil de catálogo. Reutilize sessão apropriada e feche apenas a sessão própria. browser_run_actions agrupa ações conhecidas; use snapshot/screenshot/console e interações avulsas quando o QA exigir inspeção intermediária. Screenshot de lote pode ser recuperado sem nova captura.

## Catálogo público (71)

- Terminal/processos (5): ps, start_ps, read_process, stop_process, list_processes.
- Arquivos/pastas (9): list_directory, get_file_info, create_directory, read_file, write_file, append_file, delete_path, move_path, search_names.
- Navegador (19): screenshot_url, browser_start, browser_list_sessions, browser_open_url, browser_get_url, browser_screenshot, browser_console, browser_resize, browser_close, browser_kill_owned, browser_cursor, browser_run_actions, browser_snapshot, browser_click, browser_fill, browser_scroll, browser_key, browser_hover, browser_wait.
- Vault (12): vault_resolve, vault_doctor, vault_bootstrap_plan, vault_ensure_structure, vault_bootstrap_apply, vault_read_preinstruction, vault_find_activity, vault_create_activity, vault_resume_activity, vault_read_activity_file, vault_append_record, vault_link_reference.
- Arquivos semânticos (8): file_apply_patch, file_compare, file_search, file_read_json, file_write_json_pretty, encoding_detect, encoding_check_mojibake, encoding_scan_folder_mojibake.
- Projetos/Git (4): project_detect, project_require_known_repo, project_git_status, project_find_file.
- Salesforce/OmniStudio (10): sf_org_list, sf_current_org, sf_query, sf_deploy_metadata, sf_validate_deploy, sf_retrieve_metadata, sf_run_apex_anonymous, sf_omnistudio_compare_versions, sf_omnistudio_check_active_version, sf_omnistudio_export_datapack.
- Evidências/logs (3): evidence_record, log_tail_file, log_search.
- Orquestração (1): execute_batch.

Os nomes e schemas exatos são fonte de verdade em tools/list; npm run doctor lista o catálogo. Não confundir a contagem das ferramentas públicas com o registro interno.

## Migração dos nomes redundantes

| Nome antigo (somente via Batch interno) | Chamada pública consolidada |
|---|---|
| file_replace_exact | file_apply_patch oldText/newText |
| project_current_branch | project_git_status mode=branch |
| project_safe_worktree_summary | project_git_status mode=summary |
| vault_append_progress | vault_append_record type=progress |
| vault_append_discovery | vault_append_record type=discovery |
| vault_append_decision | vault_append_record type=decision |
| vault_create_subactivity | vault_create_activity parentActivityId |
| sf_query_tooling | sf_query api=tooling |
| evidence_create_note | evidence_record record.type=note |
| evidence_attach_file_reference | evidence_record record.type=file |
| evidence_capture_command_result | evidence_record record.type=command |
| evidence_summarize_test_run | evidence_record record.type=tests |

Os 12 aliases preservam schemas antigos exclusivamente via execute_batch; novos consumidores usam os canônicos. vault_append_record aceita records ordenados e explicita falhas parciais. evidence_record recebe IDs dentro de record; tipo command apenas registra evidência, não executa. Salesforce: query data/tooling explícita, targetOrg/cwd confirmados; validate_deploy é validação, deploy altera org, retrieve altera arquivos. Não acessar PROD por padrão. Testes desta entrega usam mock Salesforce, não org real.

## Resultados e limites

| Medição | Resultado |
|---|---|
| Túnel 1.6 inicial, seis leituras, n=3 | 9,912 → 2,289 s, 4,33× |
| Túnel 1.6 inicial, seis criações protegidas, n=3 | 10,507 → 1,918 s, 5,48× |
| Multi-patch local, 6 edições / ~1 MiB | 61,35 → 23,18 ms |
| Streaming local 64 MiB | RSS 250952 → 63352 KiB (~75% menor), latência semelhante |
| Busca agrupada local 6 termos / 48 arquivos | 288 → 48 leituras, mediana 217,76 → 37,06 ms |
| Catálogo final | 71 / 46322 bytes serializados, vs 83 / 52577 na etapa anterior |
| Testes finais locais | 98 pass / 0 fail / 1 skip; STDIO 23 pass / 0 fail / 5 skips; isolados 47/47 |

Os ganhos de túnel comparam chamadas individuais e agrupadas no mesmo runtime 1.6 antes da redução final do catálogo, não a velocidade de toda a 1.6 frente à 1.5. Amostra inicial pequena, sem p95 robusto. Coordenação/journal custa mais localmente: leitura/escrita individual teve +0,26–0,79 ms por arquivo (+21–40%) nos ensaios pareados; meta local de 10% não foi atingida. Preservou-se a segurança. Não há promessa de economia de tokens: 46322 bytes é maior que o catálogo 1.5 de 39278 bytes. JSON pode expandir payload (especialmente escapes); use quando exatidão importar.

Homologação direta final: 71 ferramentas, JSON exato nos nove casos de whitespace/vazio, full/stream com páginas e hash, recuperação de Batch; 300000 unidades de stdout/stderr recuperadas, UTF-16LE/BOM com revisão stale recusada, busca paginada sem duplicação, antirreplay após release, PNG recuperado, leitura JSON exata de 210000 unidades, 200/200 operações em ~4,62 s (uma amostra), checkpoint/evidências/referência de caderno. Interrupção de processo, falha de journal, mutex concorrente e recuperação foram testados em servidores isolados; não derrubamos o túnel ativo. Todos os cenários adicionais passaram. Alguns limites: não garante durabilidade sob perda de energia, cancelamento imediato, snapshot contra escritor externo nem comportamento de todos os clientes.

Ainda pendentes: avaliação comportamental cega A/B de escolha de ferramentas sem Vault e com Vault (E01–E19); ampliação de benchmarks de túnel para n>=10; Salesforce em org DEV autorizada quando necessário. Não são falhas funcionais observadas nem afirmação de cobertura exaustiva. Ver [testes](../tests/README.md) e [histórico de engenharia](mcp-1.6-dev.md).
