# MCP ChatGPT Full PC Dev

Servidor MCP local para ampliar a capacidade operacional de agentes de IA no Windows. O ChatGPT, por meio do PC Controller, pode consultar arquivos, executar comandos, controlar sessões dedicadas de navegador, investigar projetos e trabalhar com memória externa em Vault e cadernos de atividade.

**Versão `1.8.2` na branch `mcp-1.8.2`**. O MCP oferece 71 ferramentas, perfis independentes e recuperação supervisionada do túnel no Windows.

A recuperação automática começa ao abrir qualquer perfil pelo menu ou por `tunnel-run.cmd <perfil>`. Cada sessão usa a credencial de runtime informada no terminal, inclusive durante as tentativas de recuperação. Consulte [operação, diagnóstico e rollback](docs/tunnel-recovery.md).

Na 1.8.2, o supervisor registra erros de pipe e verifica o estado do MCP antes de reiniciar a sessão. Quando a prontidão do túnel e a resposta do MCP são confirmadas após a recuperação, o contador de tentativas consecutivas volta a zero. Se uma chamada foi interrompida, confira o resultado antes de repeti-la.

O princípio do projeto é o básico que funciona: dar à IA acesso às ferramentas e informações necessárias, sem tentar substituir seu raciocínio por automações rígidas. O servidor roda localmente; o túnel é a ponte de acesso, não uma implantação do MCP na nuvem.

## Início rápido dos perfis

Na pasta do MCP 1.8, abra **`tunnel-menu.cmd`** com dois cliques. Escolha **Cadastrar um clone** e informe um nome, como `eduard`, e o ID do túnel criado na OpenAI Platform. Depois use **Abrir um perfil** e escolha pelo número. A janela do perfil recebe a chave de runtime. Quando **Consultar status** mostrar `Pronto`, vincule o mesmo ID ao plugin no ChatGPT.

Use **a mesma pasta do MCP e os mesmos arquivos** para Eduard, Maria e o principal. Para abrir diretamente pelo PowerShell, passe o nome do perfil ao comando. O argumento omitido seleciona o principal.

| Plugin no ChatGPT | Perfil no terminal | Como abrir depois do cadastro |
| --- | --- | --- |
| PC Controller | `mcp-chatgpt-full-pc-dev` | `.\tunnel-run.cmd` |
| PC CTRL Eduard | `eduard` | `.\tunnel-run.cmd eduard` |
| PC Controller Maria | `maria` | `.\tunnel-run.cmd maria` |

**Próximos usos.** Escolha um perfil já cadastrado no menu ou execute o comando da tabela. Cada clone tem sessões, navegador, capturas, logs e resultados de lote próprios. Para adicionar Maria, repita o cadastro com `maria` e outro túnel.

O [guia de configuração](TUNNEL_SETUP.md#clones-do-pc-controller) mostra o passo a passo, como usar o clone em um [chat ou Workspace Agent](TUNNEL_SETUP.md#usar-o-clone-em-um-chat-ou-workspace-agent) e o que conferir se o plugin não descobrir as ferramentas.

Os testes locais confirmaram chamadas sobrepostas por stdio em perfis distintos e, com o cliente oficial e o plano de controle em loopback, a recuperação independente de cada perfil. A homologação ponta a ponta com dois plugins reais do ChatGPT ainda está pendente.

## MCP 1.6 — contratos preservados

Execução agrupada, multi-patch com revisão, busca agrupada, leitura streaming e consolidação definitiva de ferramentas, preservando capacidades e terminal genérico. Sem cache persistente de conteúdo e sem WarmShell. O MCP é autossuficiente: descrições e schemas orientam seu uso mesmo em uma máquina sem Vault. O Vault é complementar e opcional.

- `execute_batch`: recebe `operations` com id único, tool, arguments e dependsOn de IDs anteriores. Sequencial, stopOnError padrão; dependências falhas/pending não executam. Resultados por item, com estado e paginação. UUID fornecido pelo chamador evita replay do mesmo lote (não substitui idempotência de operações isoladas). Use status antes de repetir mutações após desconexão. Orçamentos de tempo/cancelamento interrompem agendamento entre operações, não garantem cancelamento imediato de handler ativo. Sucesso de chamada assíncrona não significa conclusão de processo/job externo.
- `file_apply_patch`: modo legado preservado; modo patches ordenados exige expectedRevision SHA-256, obtida por read_file com startOffset=0. Um commit por arquivo; conflito ou trecho inválido cancela todos os patches desse arquivo. occurrence explícita para trecho repetido. BOM e encoding preservados.
- `write_file`: modo legado overwrite preservado; create publica arquivo novo sem sobrescrever; replace exige expectedRevision e preserva encoding/BOM.
- Coordenação de acesso por caminho canônico e identidade de hardlinks no runtime participante. Guarded replacement recusa hardlinks que seriam desfeitos por rename. Staging e revalidação antes de cada retry reduzem TOCTOU; não são CAS contra processos externos. Diretórios e operações externas não possuem transação global.
- Resultados de lote no armazenamento local de logs, isolados por instância e UUID. Recuperação de conteúdo original por read_result; imagens em blocos nativos. Liberação manual de lotes completos via release_results com confirmação, preservando tombstone do ID. Não há limpeza automática nem duplicação de mutação por retry.

- `file_search`: consultas múltiplas com contexto, revisão e paginação por consulta; lê cada arquivo uma vez no lote.
- `read_file`: readMode=stream opcional, reduz pico de memória mantendo revisão integral; returnFormat=json opcional para leitura exata (indentação, espaços, quebras de linha e paginação), com texto e metadados em um objeto JSON. O formato text e os defaults anteriores permanecem preservados.
- Operações compostas em ferramentas existentes: `project_detect` com inspect, `vault_read_preinstruction` com includeIndex, `vault_append_record` com registros ordenados; checkpoint de arquivos explícitos via execute_batch + write_file/patch guardados.
- Catálogo público único de 71 ferramentas: sem seletor de perfil de exposição. Os 12 nomes redundantes não aparecem em tools/list nem aceitam chamada direta; suas capacidades estão consolidadas nos contratos canônicos. Aliases internos continuam acessíveis pelo execute_batch para não quebrar lotes legados. Configurações históricas toolProfile não alteram a exposição. Ferramentas avulsas de browser mantidas devido às diferenças de contrato e QA.

- **F7 — experiência operacional da IA:** descrições e parâmetros orientam agrupamento, escolha de modo, recuperação e checkpoints, sem limitar PowerShell/CLI. Contratos canônicos preservados (71 ferramentas); catálogo e fidelidade JSON homologados pelo túnel. Avaliação comportamental controlada sem Vault ainda pendente.

Contratos, exemplos, migração, benchmarks e limites: [Guia técnico da 1.6](docs/mcp-1.6.md). Histórico de engenharia: [F0–F9](docs/mcp-1.6-dev.md). Execute `npm run test:1.6` para a nova suíte.

### Resultados de homologação

| Cenário | Resultado observado |
|---|---|
| Seis leituras pelo túnel (amostra inicial, n=3) | 9,912 s → 2,289 s (4,33×) |
| Seis criações protegidas pelo túnel (n=3) | 10,507 s → 1,918 s (5,48×) |
| Streaming local de 64 MiB | Pico RSS ~75% menor; sem promessa de aceleração |
| Fidelidade JSON pelo túnel | 9/9 casos exatos; páginas e SHA-256 verificados |
| Lote de 200 operações pelo túnel | 200/200, ~4,62 s em uma execução |
| Regressão local / STDIO / isolados | 98 aprovados, 1 skip; 23 aprovados, 5 skips; 47/47; zero falhas |

Medições de latência iniciais foram realizadas no mesmo motor 1.6 antes da consolidação definitiva do catálogo; não são comparação completa entre versões nem garantia de velocidade. O custo local da coordenação/journal aumentou em algumas jornadas. Salesforce foi testado com mock, não org real. Consulte limites e pendências no guia técnico.

As seções históricas a seguir descrevem a evolução das versões anteriores.

## MCP 1.5

A branch `mcp-1.5` parte da `mcp-1.3`, preserva as 80 ferramentas existentes e suas capacidades. Não adiciona dependências obrigatórias, ferramentas semânticas, serviços permanentes, novos bloqueios de busca ou redução da qualidade das capturas.

### O que mudou na prática

| Capacidade | MCP 1.3 | MCP 1.5 |
|---|---|---|
| Leitura de arquivos | Corte sem aviso explícito | Aviso, revisão do arquivo e continuação por offset; seleção de linhas |
| Saída extensa de terminal | Retorno limitado; recuperação dependia do tipo de execução | Recuperação por canal, sem repetir o comando |
| Listagem de processos | Detalhada | Modo enxuto opcional e filtro por atividade |
| Histórico de processos | Acúmulo em RAM | Persistência no SSD quando necessário, inclusive processos start_ps encerrados |
| Captura avulsa | Inicializa navegador a cada chamada | Reutiliza navegador ocioso, com contexto isolado por captura |
| Diagnóstico | Registro de operações | Duração, volume, status, correlação e rotação de logs |
| Vault | Caminho legado de pré-instrução | Reconhece AI_PREINSTRUCTION.md e alias legado |

O limite padrão de `read_file` e `ps` permanece em 120.000 caracteres (por canal no terminal). O máximo configurável de leitura é 500.000 por chamada. O limite da resposta não impede acesso ao restante do conteúdo. A IA pode consultar trechos relevantes sem scripts auxiliares nem reexecução de comandos; não há carregamento automático de logs no contexto.

### Exemplos de uso das ferramentas existentes

- `read_file`: quando a resposta indicar `hasMore`, repetir com `startOffset: nextOffset` e a `revision` recebida. Para linhas específicas, usar `startLine` e `lineCount`. Se a revisão mudar, reiniciar a leitura. Suporte a UTF-16 com BOM e preservação de Unicode.
- `ps` / `start_ps`: informar `activityId` ou `subactivityId` real quando houver caderno associado. Comandos avulsos continuam possíveis sem esses parâmetros.
- `read_process`: quando houver `sessionId`, usar `stdoutOffset: 0` e `stderrOffset: 0` para recuperar o início e avançar pelos offsets retornados. `outputPending` indica que a saída ainda pode crescer.
- `list_processes`: usar `detailed: false` para metadados, `activityId` para filtrar a atividade e `includePs: true` para incluir execuções ps retidas. O modo detalhado anterior continua disponível.
- `screenshot_url`: mantém PNG, fullPage e resolução solicitada, respeita `waitMs: 0` e reutiliza o navegador descartável por até 30 segundos ociosos. Sessões autenticadas e perfis dedicados não são reaproveitados por esse mecanismo.

### Memória operacional e logs

Vault e cadernos são a memória externa da IA. Código-fonte e ambiente são as fontes do estado real. Logs do MCP são evidências técnicas temporárias, não memória cognitiva, histórico integral da conversa ou KV cache.

- Logs de execuções vinculadas ficam em `<caderno>/_mcp_logs/processes/<instanceId>/<runtimeId>/<executionId>/`.
- Sem vínculo explícito, ficam em `%LOCALAPPDATA%/MCP-ChatGPT/<instanceId>/unassigned/`.
- Diagnósticos internos ficam em `%LOCALAPPDATA%/MCP-ChatGPT/<instanceId>/diagnostics/`, com rotação padrão de 10 MiB, sem exclusão automática.
- Após reiniciar o MCP, consultar arquivos persistidos diretamente pelo caderno ou logPath. IDs de execução anteriores podem não existir no novo runtime.
- Não carregar logs brutos automaticamente na retomada do caderno; preservar descobertas, decisões e evidências úteis de forma concisa.

**Limpeza exclusivamente manual, mediante solicitação do usuário.** Não há agendador, daemon ou autodestruição. A referência de 14 dias é ajustável, não uma obrigação de exclusão.

```powershell
# Simular: não apaga arquivos
npm run logs:dry-run

# Aplicar somente quando autorizado
node scripts/cleanup-logs.mjs --apply --days=14
```

Preservar processos ativos, logs incertos, evidências fixadas com .keep, Vault, planos e demais arquivos do caderno. O script verifica um resumo antes de remover o log bruto elegível. Logs operacionais podem conter dados sensíveis e ser replicados pela sincronização de cadernos; não compartilhar nem versionar esses dados.

### Resultados verificados

| Cenário | Resultado |
|---|---|
| Leitura pelo túnel | 179.998 caracteres recuperados exatamente em 120.000 + 59.998 |
| Terminal pelo túnel | 179.996 caracteres recuperados sem reexecução, stderr e exit code preservados |
| Capturas pelo túnel | Primeira captura: 506 ms internos; seguintes: 134–190 ms, média ~170 ms (redução de ~66%); PNGs idênticos na série comparada |
| Benchmark sintético de logs (32 MiB) | Heap adicional de ~32,06 MiB para ~75,2 KiB; hash do conteúdo igual; escrita de ~42 para ~83 ms |
| Regressão local do snapshot publicado | 27 testes principais, 11 da 1.5 e 23 STDIO aprovados; zero falhas, com 1 e 5 skips nas respectivas suítes principal/local |

Os tempos de screenshot são internos ao servidor; o tempo total observado no conector variou entre ~1,4 e ~2,2 segundos. A medição de heap é sintética, não a RAM total do MCP. Não há medição de economia total de tokens nem garantia de aceleração equivalente em todas as tarefas.

**Status:** homologação funcional em um computador e uma conversa concluída. Isolamento automático entre chats/computadores, crash abrupto, árvores arbitrárias de processos e cenário de pipes herdados Windows ainda não estão plenamente validados. Não presumir ownership por chat apenas pelo túnel; usar identificadores explícitos.

Mais detalhes: [documentação técnica da 1.5](docs/mcp-1.5.md).

## Histórico — MCP 1.3

A branch `mcp-1.3` parte da `mcp-1.2`, preserva o catálogo existente por upsert e publica 80 ferramentas. A nova fatia evolui browser com perfis dedicados, modo compatibilidade CDP, cursor visual overlay, execução planejada em lote e allowlist por sessão. Servidor e pacote anunciam a mesma versão: `1.3.0`.

Novidades principais da 1.3:

- `browser_start`: aceita `mode: "ephemeral" | "persistent" | "compatibility"`, mantendo o comportamento antigo por padrão.
- `mode: "persistent"`: abre browser com perfil dedicado em `browser-profiles`.
- `mode: "compatibility"`: abre Edge/Chrome dedicado via CDP local em `127.0.0.1`.
- `browser_cursor`: controla o overlay visual do cursor dentro da página, sem mover o mouse real.
- `browser_run_actions`: executa uma sequência planejada de ações em lote, útil para formulários e telas repetitivas depois de mapear a estrutura com `browser_snapshot`.
- `browser_kill_owned`: fecha browsers criados e rastreados pelo MCP.
- Upsert dos braços existentes: `browser_click`, `browser_fill`, `browser_hover`, `browser_open_url`, `browser_screenshot`, `browser_close` e `browser_list_sessions` foram evoluídos em vez de duplicados.

Contrato operacional para agentes:

- Operação normal/padrão em formulários ou fluxos com várias ações: usar `browser_snapshot` para mapear a tela e depois `browser_run_actions` com `pace: "normal"` para executar a sequência planejada.
- Operação lenta/apresentação: usar o mesmo `browser_run_actions`, mas com `pace: "slow"` para ficar acompanhável.
- Ação avulsa: usar `browser_click`, `browser_fill` e `browser_hover` somente para uma ação isolada ou fallback.
- QA visual da IA: usar `visualMode: "ux"` para capturas limpas; o cursor não deve contaminar screenshot/análise visual.
- QA funcional/UX da IA: não usar `browser_run_actions` rápido como única evidência. Para validar comportamento, intercalar ação, `browser_snapshot`, `browser_screenshot` e `browser_console`; `browser_click`, `browser_fill`, `browser_key`, `browser_hover` e `browser_wait` são adequados para checkpoints passo a passo.

## Histórico — MCP 1.2

A branch `mcp-1.2` parte da `mcp-1.1`, mantém as 30 ferramentas da master e publica 47 ferramentas semânticas, totalizando 77 ferramentas. A nova fatia adiciona bootstrap autossuficiente do vault com diagnóstico, plano dry-run, reparo idempotente e aplicação explícita de bootstrap. Servidor e pacote anunciam a mesma versão: `1.2.0`.

Novidades principais da 1.2:

- `vault_doctor`: diagnostica a estrutura mínima do vault/cadernos sem escrever nada.
- `vault_bootstrap_plan`: monta plano dry-run de criação/reparo.
- `vault_ensure_structure`: cria/repara somente itens mínimos ausentes de forma idempotente.
- `vault_bootstrap_apply`: aplica bootstrap com aprovação explícita, sem sobrescrever arquivos existentes.
- `vault_create_activity` e `vault_create_subactivity`: agora aceitam `template: "standard" | "full"`; o template `full` adiciona validações e backlog ao caderno vivo.

A branch `mcp-1.1` adicionou as ferramentas semânticas de cadernos, arquivos/encoding, projeto/Git, Salesforce/OmniStudio e evidências/logs. Também corrigiu encerramento por falha ao iniciar PowerShell, exclusão de diretório vazio, descoberta de checkbox/radio no snapshot e rolagem horizontal do navegador.

- Contratos, exemplos e limites: [ferramentas semânticas](docs/semantic-tools.md).
- Como executar as suítes de teste: [testes](tests/README.md).
- Contratos das ferramentas descritos na [documentação técnica da 1.6](docs/mcp-1.6.md).
- Histórico: [radar da 1.3](docs/mcp-1.3-radar.md).
- Histórico da versão anterior: [radar da 1.2](docs/mcp-1.2-radar.md).
- `npm test`: testes dos novos contratos com arquivos/Git reais e Salesforce simulado.
- `npm run test:local`: contratos locais via stdio real, sem acessar org Salesforce.
- `npm run check`: sintaxe de todos os módulos de código e teste.
- `npm run doctor`: versão, configuração e lista completa das 71 ferramentas.
- `npm run test:1.6`: regressão de Batch, integridade, buscas, streaming, consolidação, catálogo e fidelidade textual.
- `npm run test:1.7` valida o isolamento entre instâncias stdio e a criação de perfis no Windows com o cliente instalado.
- `npm run test:1.8` valida o supervisor com o cliente de túnel instalado e um plano de controle de teste em loopback.
- `npm run test:1.5`: regressão de leitura, terminal, logs, processos, navegador e auditoria com dados fictícios.

## Fonte de verdade da documentação

- `README.md` reúne instalação, configuração e operação do MCP.
- `TUNNEL_SETUP.md` documenta a configuração do túnel principal e dos clones.
- `docs/mcp-1.6.md`: contratos, exemplos de uso e limitações atuais; `docs/mcp-1.5.md` e `docs/semantic-tools.md` preservam documentação histórica.
- `PLANEJAMENTO.md` e `checklist.txt` são arquivos locais de versões anteriores.

O MCP não é deployado na OpenAI. Ele roda localmente no computador autorizado e é exposto ao ChatGPT pelo `tunnel-client.exe` usando um Secure MCP Tunnel.

Para carregar as novas ferramentas em uma conexão existente, reinicie o servidor/túnel MCP e atualize a descoberta de ferramentas do conector.

## Status atual

Validado em Windows com OpenAI Tunnel.

Fluxo comprovado:

```txt
ChatGPT
→ Custom Connector / App em modo desenvolvedor
→ OpenAI Secure MCP Tunnel
→ tunnel-client.exe rodando no PC
→ servidor MCP local em Node.js via stdio
→ ferramentas como list_directory, read_file e ps
```

Além da cobertura da 1.5, foram validados pelo túnel real os contratos da 1.6 de agrupamento, recuperação, integridade, busca, streaming, JSON, catálogo consolidado, processos, PNG e cadernos em fixtures descartáveis.

## Ferramentas disponíveis

A série 1.8 expõe 71 ferramentas. Consulte [o catálogo](docs/mcp-1.6.md) e confira os schemas anunciados em `tools/list` e os nomes via `npm run doctor`.

Resumo por grupo:

- terminal/processos;
- arquivos e pastas;
- browser Playwright com modos efêmero, persistente e compatibilidade CDP;
- vault/cadernos vivos;
- bootstrap autossuficiente do vault;
- busca/patch/diff/JSON/encoding/mojibake;
- projeto/Git;
- Salesforce/OmniStudio;
- evidências e logs.

## Estrutura principal

```txt
MCP ChatGPT
├─ config/settings.json     # configuração local opcional
├─ src/app.mjs
├─ src/core
├─ src/tools
├─ scripts/                 # testes, benchmark, limpeza manual e pacote
├─ tests/
├─ docs/
├─ package.json
├─ package-lock.json
├─ install-deps.cmd
├─ doctor.cmd
├─ run-mcp.cmd
├─ tunnel-init.cmd
├─ tunnel-doctor.cmd
├─ tunnel-run.cmd
├─ tunnel-status.cmd
├─ tunnel-menu.cmd
├─ tunnel-client.exe        # obtido separadamente
├─ README.md
└─ TUNNEL_SETUP.md
```

## Requisitos em uma nova máquina

- Windows.
- Node.js LTS instalado, com `node` e `npm` no PATH.
- Conta ChatGPT com acesso a apps/conectores personalizados e uso de Tunnel.
- Acesso à OpenAI Platform para criar um Secure MCP Tunnel.
- Uma Runtime API Key / API Key de projeto válida.
- `tunnel-client.exe` baixado do release oficial do `openai/tunnel-client`.

Observação sobre plano/conta: este fluxo foi validado com ChatGPT Plus pelo mantenedor do projeto. A disponibilidade de apps/conectores MCP, modo desenvolvedor e permissões de escrita pode variar por plano, workspace, permissões administrativas e rollout da OpenAI. Quando a UI diferir da documentação, siga a UI disponível na sua conta e mantenha o MCP restrito a máquinas e repositórios confiáveis.

## Instalação da versão 1.8.2

Abra um terminal na pasta do projeto 1.8.2.

```bat
install-deps.cmd
```

Depois valide:

```bat
doctor.cmd
```

O JSON deve mostrar `ok: true`, `version: 1.8.2` e `toolCount: 71`.

## Instalação a partir de ZIP em outro computador

### 1. Descompactar o projeto

Recomendado descompactar em:

```txt
C:\Users\SEU_USUARIO\Documents\MCP ChatGPT
```

O nome da pasta pode ter espaço, mas isso exige cuidado na configuração do tunnel. Este README já documenta o workaround que funcionou.

### 2. Instalar dependências

Abra CMD na pasta do projeto:

```bat
cd /d "C:\Users\SEU_USUARIO\Documents\MCP ChatGPT"
install-deps.cmd
```

Esse script roda:

```bat
npm install
npx playwright install chromium
```

### 3. Validar o servidor local

```bat
doctor.cmd
```

Resultado esperado: JSON com `ok: true` e a lista de ferramentas.
### 4. Baixar o tunnel-client

Na página de releases do projeto `openai/tunnel-client`, baixe o binário compatível com Windows.

Opção recomendada:

```txt
windows-amd64.zip
```

Se baixar o pacote `all`, o executável costuma ficar em:

```txt
bin\windows_amd64\tunnel-client.exe
```

Copie o executável para a raiz do projeto:

```txt
C:\Users\SEU_USUARIO\Documents\MCP ChatGPT\tunnel-client.exe
```

### 5. Criar um tunnel na OpenAI Platform

Acesse:

```txt
https://platform.openai.com/settings/organization/tunnels
```

Crie um tunnel e copie o ID, por exemplo:

```txt
tunnel_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```
### 6. Gerar o profile local do tunnel

Rode:

```bat
tunnel-init.cmd
```

Informe o `tunnel_id` quando solicitado.

Esse script gera o arquivo:

```txt
%APPDATA%\tunnel-client\mcp-chatgpt-full-pc-dev.yaml
```

O perfil aponta para `src/app.mjs` nesta instalação. Os perfis criados na 1.7 usam porta local automática. Para configurar um clone, passe um nome ao script e siga o [guia de perfis](TUNNEL_SETUP.md#clones-do-pc-controller).
### 7. Obter Runtime API Key

Acesse:

```txt
https://platform.openai.com/settings/organization/api-keys
```

Crie ou use uma API key ativa. No terminal ela será usada como variável de ambiente `CONTROL_PLANE_API_KEY`.

Não cole essa chave em chat, README, print público ou commit.

### 8. Validar o tunnel

Rode:

```bat
tunnel-doctor.cmd
```

Cole a API key quando o terminal pedir.

Resultado esperado:

```txt
RESULT ok
NEXT tunnel-client run --profile mcp-chatgpt-full-pc-dev
```

Alguns `SKIP` são normais para MCP via stdio:

```txt
mcp_server_reachable SKIP
oauth_metadata SKIP
codex_plugin SKIP
```
### 9. Rodar o tunnel

Rode:

```bat
tunnel-run.cmd
```

Cole a API key quando pedir.

A janela precisa ficar aberta enquanto o ChatGPT usa o conector.

Resultado esperado no log:

```txt
LOCAL_VERIFIED
```

### 10. Criar ou vincular o plugin no ChatGPT

Com o perfil pronto, siga [Conectar ao ChatGPT](TUNNEL_SETUP.md#conectar-ao-chatgpt) e informe o mesmo ID do túnel. A instalação da 1.8 anuncia 71 ferramentas. O conjunto disponível no ChatGPT depende das permissões do plugin e do workspace.

Quando alterar ferramentas depois, reinicie o servidor/tunnel e use o recurso de Scan Tools / Refresh / recriar app conforme a UI permitir. Algumas contas/workspaces podem manter um snapshot das actions aprovadas, então novas ferramentas ou mudanças de schema podem não aparecer até nova revisão/atualização do app/conector.

## Teste inicial pelo ChatGPT

Com `tunnel-run.cmd` aberto, peça no chat:

```txt
Use o PC Controller para listar a pasta C:\Users\SEU_USUARIO\Documents\MCP ChatGPT.
```

Ou:

```txt
Use o PC Controller e leia o arquivo C:\Users\SEU_USUARIO\Documents\MCP ChatGPT\README.md.
```

Se a resposta listar arquivos da máquina, o tunnel está funcional.

## Como encerrar e verificar o túnel

Feche a janela que executa `tunnel-run.cmd` (ou interrompa com Ctrl+C). Em um **novo PowerShell**, execute:

```powershell
$p = @(Get-CimInstance Win32_Process | Where-Object {
    $_.Name -eq 'tunnel-client.exe' -or
    ($_.Name -eq 'node.exe' -and $_.CommandLine -match 'src[\\/]app\.mjs')
})

if ($p.Count -eq 0) {
    Write-Host "OK - MCP e Tunnel encerrados." -ForegroundColor Green
} else {
    Write-Host "ATENCAO - Processos ainda ativos:" -ForegroundColor Red
    $p | Format-List ProcessId, Name, CommandLine
}
```

Execute antes e alguns segundos depois de fechar a janela para confirmar a detecção. O comando apenas consulta processos: não encerra nada. Se houver resultados, confira o caminho e PID da instalação correta; outras aplicações Node.js ou túneis podem aparecer. Não encerre todos os processos Node indiscriminadamente. Fechar a janela não garante que processos desacoplados ou mecanismos de reinicialização também terminaram. Ao trocar de computador, valide o encerramento no computador anterior antes de conectar o próximo.

## Pegadinha crítica que quebrou o MVP

No Windows, comandos com `\` dentro do YAML causaram problema no `tunnel-client`.

O log ruim mostrava algo parecido com:

```txt
fork/exec C:PROGRA~1nodejsnode.exe: The system cannot find the file specified
```

Ou seja, o `tunnel-client` removeu as barras invertidas.
A solução validada foi:

- Usar caminho curto 8.3 do Windows.
- Trocar `\` por `/`.
- Chamar `node.exe` direto, sem `cmd.exe /c` e sem `.cmd` no campo `command`.

Comando final funcional neste PC:

```yaml
command: "C:/PROGRA~1/nodejs/node.exe C:/Users/User/DOCUME~1/MCPCHA~1/src/app.mjs"
```

Para descobrir caminhos curtos manualmente:

```bat
for %I in ("C:\Program Files\nodejs\node.exe") do @echo %~sI
for %I in ("C:\Users\SEU_USUARIO\Documents\MCP ChatGPT\src\app.mjs") do @echo %~sI
```

Depois substitua `\` por `/` no YAML.
## Scripts do projeto

### `install-deps.cmd`

Instala dependências Node e navegador Chromium do Playwright.

### `doctor.cmd`

Valida o servidor MCP local sem tunnel.

### `run-mcp.cmd`

Sobe o servidor MCP local via stdio. Normalmente não é chamado direto pelo usuário final.

### `tunnel-init.cmd`

Gera o profile YAML do tunnel em `%APPDATA%\tunnel-client`.

### `tunnel-doctor.cmd`

Valida o profile do tunnel usando a API key informada no terminal.

### `tunnel-run.cmd`

Abre o perfil escolhido e recupera automaticamente falhas do MCP local ou do cliente de túnel.
## Troubleshooting

### Erro: `write |1: file already closed`

O cliente de túnel tentou escrever no canal local do MCP e encontrou o pipe fechado. Na 1.8.2, o supervisor registra `client-stdio-pipe-closed` e verifica a sessão. O encerramento do MCP ou do cliente de túnel, ou a falta de resposta do MCP confirmada sem chamadas em curso, aciona a recuperação. Procure `RECOVERY_CONFIRMED` na saída do perfil após a reconexão.

Causas comuns:

- Caminho do comando MCP quebrado.
- Aspas mal interpretadas.
- Barra invertida removida pelo YAML/comando.
- Node.js não encontrado.
- `src/app.mjs` não encontrado.

Verifique o YAML:

```txt
%APPDATA%\tunnel-client\mcp-chatgpt-full-pc-dev.yaml
```

### Erro: `fork/exec C:PROGRA~1nodejsnode.exe`

O comando está usando `\` e o tunnel-client removeu as barras.

Corrija para `/`:

```yaml
command: "C:/PROGRA~1/nodejs/node.exe C:/Users/User/DOCUME~1/MCPCHA~1/src/app.mjs"
```
### Conector criado, mas nenhuma ferramenta aparece

Confira se `tunnel-run.cmd` está aberto e se o log mostra:

```txt
LOCAL_VERIFIED
```

Depois confira se o app local responde:

```bat
doctor.cmd
```

### Porta 8080 em uso

O profile usa:

```yaml
health:
  listen_addr: "127.0.0.1:8080"
```

Se a porta estiver ocupada, troque para outra porta livre ou encerre o processo antigo do tunnel.

### API key

A key é usada apenas no terminal como `CONTROL_PLANE_API_KEY`.

Não grave a key no YAML, no README ou no Git.
## Publicação / ZIP do projeto

O projeto oferece um script de empacotamento com manifesto de arquivos-fonte. Para conferir sem gerar ZIP:

```powershell
powershell -NoProfile -File scripts/package-release.ps1
```

Para gerar um novo pacote, informe um caminho de destino que ainda não exista:

```powershell
powershell -NoProfile -File scripts/package-release.ps1 -Create -OutputPath "C:\Temp\MCP-ChatGPT-1.8.2.zip"
```

O pacote exclui configuração local, binário do túnel, perfis autenticados, Git, logs, screenshots e dependências instaladas. Preserve o package-lock.json para instalação reproduzível com npm ci. Obtenha o binário do túnel separadamente.

Antes de zipar manualmente para outra máquina, não incluir:

```txt
node_modules
logs
screenshots temporários
browser-profiles
config/settings.json local
Vault e cadernos pessoais
chaves de API
```

O destinatário deve rodar:

```bat
install-deps.cmd
tunnel-init.cmd
tunnel-doctor.cmd
tunnel-run.cmd
```

## Checklist rápido em outra máquina

```txt
1. Instalar Node.js LTS.
2. Descompactar o projeto.
3. Copiar tunnel-client.exe para a raiz.
4. Rodar install-deps.cmd.
5. Criar tunnel na OpenAI Platform.
6. Rodar tunnel-init.cmd e informar tunnel_id.
7. Rodar tunnel-doctor.cmd e informar API key.
8. Rodar tunnel-run.cmd e deixar aberto.
9. Criar Custom Connector no ChatGPT usando Tunnel.
10. Testar list_directory/read_file.
```

## Estado validado

- Profile local: `mcp-chatgpt-full-pc-dev`.
- Tunnel ID de exemplo: `tunnel_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx`.
- Connector/App usado no teste: `PC Controller`.
- Fluxo validado: tunnel criado na OpenAI Platform, API key usada localmente como `CONTROL_PLANE_API_KEY`, app/conector vinculado no ChatGPT e servidor MCP local exposto pelo `tunnel-client.exe`.
- O MCP não foi deployado na OpenAI; ele continuou rodando localmente.
- Ferramentas descobertas pelo ChatGPT: sim.
- Testes reais da 1.6: catálogo de 71, Batch, leitura JSON exata, streaming, edição protegida, busca paginada, recuperação de terminal/PNG e associação a caderno. Consulte o guia técnico.

## Dependências e pré-requisitos detalhados

### Dependências externas obrigatórias

Estas dependências precisam existir na máquina antes do MCP funcionar:

- Windows.
- Node.js LTS, incluindo `node` e `npm` no PATH.
- OpenAI `tunnel-client.exe` compatível com Windows.
- Conta/OpenAI workspace com acesso a Tunnels e Custom Connectors / Apps em modo desenvolvedor.
- Tunnel criado na OpenAI Platform.
- API key ativa para ser usada como `CONTROL_PLANE_API_KEY`.

### Dependências Node do projeto

Declaradas em `package.json`:

```json
"dependencies": {
  "@modelcontextprotocol/sdk": "latest",
  "playwright": "latest",
  "zod": "^3.25.76"
}
```
Descrição rápida:

- `@modelcontextprotocol/sdk`: SDK usado para criar o servidor MCP e expor as ferramentas.
- `zod`: valida os schemas de entrada das tools MCP.
- `playwright`: usado pela ferramenta `screenshot_url` para abrir páginas em navegador headless.

### Dependência de navegador headless

Além do pacote `playwright`, o projeto precisa instalar o navegador Chromium usado como fallback:

```bat
npx playwright install chromium
```

O script `install-deps.cmd` já executa isso.

### O que o `install-deps.cmd` instala

```bat
npm install
npx playwright install chromium
```

Ou seja, ele instala:

- `node_modules` com `@modelcontextprotocol/sdk`, `playwright` e `zod`.
- navegador Chromium do Playwright.
### O que o ZIP não precisa levar

Para distribuir em ZIP, não incluir:

```txt
node_modules
logs
screenshots temporários
chaves de API
```

Ao abrir em outra máquina, rode `install-deps.cmd` para reconstruir as dependências, ou `npm ci` seguido de `npx playwright install chromium` para utilizar o lockfile.

### Verificação rápida das dependências

```bat
node -v
npm -v
npm list @modelcontextprotocol/sdk playwright zod
```

E para validar sintaxe do servidor:

```bat
npm run check
```
