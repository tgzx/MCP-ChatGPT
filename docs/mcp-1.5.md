# MCP 1.5 — desempenho, recuperação de informação e ciclo de vida

A versão preserva as 80 ferramentas do baseline 1.3. Não adiciona ferramentas semânticas, novas restrições de busca, novas proteções Salesforce, anotações de risco, WarmShell, redução de resolução ou compressão de screenshots. O padrão de read_file e ps continua 120000 caracteres. Limites existentes de read_process permanecem. Sem troca automática do túnel ou do servidor ativo.

## Uso
- read_file: leitura normal continua como texto; em leituras parciais/range, segundo bloco de texto contém metadados JSON. Use nextOffset como startOffset e revision recebido para continuar. Offset em unidades UTF-16, não dividir pares Unicode. startLine/lineCount selecionam linhas; CRLF preservado. O máximo atual de 500000 continua configurável por chamada. Se o arquivo mudou, reiniciar a leitura. UTF-16 com BOM é suportado.
- ps/start_ps: informe activityId ou subactivityId explícito do caderno real quando trabalhar em atividade. Não é obrigatório para comandos avulsos. Não existe associação global de atividade atual. ps mantém saída final de até 120k por canal por padrão; maxChars opcional. Se retornar sessionId, consulte read_process com stdoutOffset:0 e stderrOffset:0, depois endOffset/nextOffset de cada canal. outputPending significa que canais ainda podem produzir saída; não é prova de trabalho concluído.
- list_processes: padrão detalhado e lista de start_ps preservados. detailed:false para consultar só metadados; activityId para isolar a listagem do caderno; includePs:true inclui execuções ps retidas. sessionId é identificador opaco, não PID; pid continua disponível separadamente.
- Arquivos de saída extensa ou de start_ps encerrados ficam em <caderno>/_mcp_logs/processes/<instanceId>/<runtimeId>/<executionId>/ (stdout.log, stderr.log, metadata.json). Não carregar logs brutos ao retomar caderno. Caso sem caderno explícito, usa %LOCALAPPDATA%/MCP-ChatGPT/<instanceId>/unassigned/<runtimeId>/<executionId>. Diagnóstico global em diagnostics/<runtimeId>. Config opcional logs.root redefine a raiz local, não o caderno. Uma instalação/runtime usa IDs próprios; não presumir que o túnel disponibiliza ID de conversa. Após reiniciar o MCP, o ID em memória pode não existir: recupere diretamente os arquivos pelo logPath/caderno usando read_file. A listagem padrão sem activityId continua global para a instalação, portanto prefira filtro explícito em trabalhos independentes.
- Captura avulsa screenshot_url reaproveita browser por até 30s ociosos (browser.screenshotIdleMs), contextos separados, PNG e fullPage atuais; browser_start e perfis dedicados não são reaproveitados por essa rotina. waitMs=0 respeitado.
- Logs de diagnóstico guardam duração interna, nome da ferramenta, status, caracteres de resposta e detalhes permitidos, não argumentos brutos. A opção logs.audit:false desliga auditoria. Rotação sem exclusão automática, logs.rotateBytes padrão 10 MiB. Logs operacionais preservam saída autorizada, que pode conter dados sensíveis; não inserir credenciais em comandos/logs desnecessariamente.

## Limpeza manual sob demanda
Não há autodestruição de logs nem tarefa agendada. A nota de manutenção no Vault é apenas lembrete para sugerir limpeza quando pertinente. O usuário solicita a execução; a IA não exclui por conta própria.
Simulação sem apagar:
    npm run logs:dry-run
    node scripts/cleanup-logs.mjs --dry-run --days=14
Aplicar uma rodada somente com autorização explícita:
    node scripts/cleanup-logs.mjs --apply --days=14
O prazo de 14 dias é referência configurável do script manual, não uma obrigação de excluir por calendário. O cálculo conservado no script considera fechamento, dias úteis e 11h; não dispara nada sozinho. Logs ativos, incertos, em erro de gravação ou fixados com .keep são protegidos. Resumo verificado antes de excluir bruto; preservar evidências e descobertas no caderno. Não apagar caderno, Vault, Git, logs externos ou outros hosts. Os logs não são memória da IA nem KV cache. Cadernos sincronizados podem replicar logs; não alterar sincronização sem autorização.

## Distribuição
    powershell -NoProfile -File scripts/package-release.ps1
Dry-run lista o manifesto. -Create -OutputPath <novo-zip> gera um pacote-fonte sem config/settings.json local, node_modules, logs, perfis autenticados, screenshots, tokens, Git e binário do túnel. O pacote usa configuração padrão quando o arquivo local não existe. Instalar via npm ci e obter o binário oficial do túnel conforme TUNNEL_SETUP.md. Não é necessário instalar serviços ou usar a cópia ativa.

## Validação
    npm run check
    npm test
    npm run test:local
    npm run test:1.5
Testes da 1.5 usam cadernos e dados fictícios. Não executar em orgs reais. Os testes de imagem usam browser dedicado, sem perfil pessoal. Verificar o resultado de cada teste, não somente código de saída do lote.

## Limitações conhecidas
O teste Windows de pipes herdados não reproduziu a espera longa do Linux; código distingue exit/close, mas não afirmar melhoria numérica Windows nesse cenário. Encerramento de árvore após pai sair identifica descendentes observáveis com intervalo de criação; não equivale a Job Objects nativos nem prova eliminação de toda árvore se intermediários desapareceram. Desconexão STDIO limpa temporários conhecidos e preserva start_ps intencional; crash abrupto e transporte Secure MCP Tunnel real não estão comprovados. Sem garantia de isolamento automático por chat quando não há identificação confiável; activityId explícito e IDs opacos evitam atribuição global. Logs de execução fechada persistem no caderno, mas read_process consulta IDs registrados no runtime atual; após reiniciar use arquivos no caderno. Nenhuma exclusão/sincronização automática foi ativada durante desenvolvimento.
