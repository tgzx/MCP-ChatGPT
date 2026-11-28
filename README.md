# MCP ChatGPT Full PC Dev

Servidor MCP local para ampliar a capacidade operacional de agentes de IA no Windows. O ChatGPT, por meio do PC Controller, pode consultar arquivos, executar comandos, controlar sessões dedicadas de navegador, investigar projetos e trabalhar com memória externa em Vault e cadernos de atividade.

**Versão atual desta branch: 1.5.0 — 80 ferramentas — validada no Windows e funcionalmente pelo Secure MCP Tunnel.**

O princípio do projeto é o básico que funciona: dar à IA acesso às ferramentas e informações necessárias, sem tentar substituir seu raciocínio por automações rígidas. O servidor roda localmente; o túnel é a ponte de acesso, não uma implantação do MCP na nuvem.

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
- Versão atual: [documentação técnica da 1.5](docs/mcp-1.5.md).
- Histórico: [radar da 1.3](docs/mcp-1.3-radar.md).
- Histórico da versão anterior: [radar da 1.2](docs/mcp-1.2-radar.md).
- `npm test`: testes dos novos contratos com arquivos/Git reais e Salesforce simulado.
- `npm run test:local`: contratos locais via stdio real, sem acessar org Salesforce.
- `npm run check`: sintaxe de todos os módulos de código e teste.
- `npm run doctor`: versão, configuração e lista completa das 80 ferramentas.
- `npm run test:1.5`: regressão de leitura, terminal, logs, processos, navegador e auditoria com dados fictícios.

## Fonte de verdade da documentação

- `README.md`: guia principal e atualizado para instalação, configuração e operação do MCP 1.5.
- `TUNNEL_SETUP.md`: guia complementar de configuração do túnel, escrito para a 1.2; para versão e contagem atuais, prevalece este README (1.5.0 / 80 ferramentas).
- `docs/mcp-1.5.md`: contratos, exemplos de uso e limitações da versão.
- `PLANEJAMENTO.md` e `checklist.txt`: arquivos locais/legados de apoio. Não use como fonte principal de instalação do MCP 1.5.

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

Além de listagem de arquivos, foram validados pelo túnel real os novos contratos de leitura, terminal, logs, filtros de processos, start/stop/timeout e screenshot da versão 1.5.

## Ferramentas disponíveis

A `mcp-1.5` expõe 80 ferramentas. A lista completa com contratos e limites fica em `docs/semantic-tools.md` e também pode ser conferida por `npm run doctor`.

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

## Instalação via Git na branch `mcp-1.5`

Use este caminho para instalar a versão 1.5 com as 80 ferramentas e as melhorias de recuperação, desempenho e gerenciamento de processos:

```bat
git clone -b mcp-1.5 https://github.com/tgzx/MCP-ChatGPT.git "MCP ChatGPT"
cd /d "MCP ChatGPT"
install-deps.cmd
```

Depois valide:

```bat
doctor.cmd
```

Resultado esperado: JSON com `ok: true`, `version: 1.5.0` e `toolCount: 80`.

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

O profile aponta para o servidor MCP local usando caminhos curtos do Windows e barras `/`, evitando bugs de escape em YAML/comando.

Formato esperado do comando no YAML:

```yaml
mcp:
  commands:
    - channel: main
      command: "C:/PROGRA~1/nodejs/node.exe C:/Users/User/DOCUME~1/MCPCHA~1/src/app.mjs"
```

Atenção: o caminho exato muda conforme usuário, idioma do Windows e local da pasta.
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
🟢 tunnel-client started
```

### 10. Criar ou vincular o app/conector no ChatGPT

No ChatGPT Web, use a área de Apps/Connectors disponível na sua conta. O caminho pode variar conforme idioma, plano e rollout, mas o fluxo esperado é:

```txt
Settings
→ Apps / Connectors
→ Create / Criar app ou Custom connector
→ Conexão: Tunnel
→ Informar o mesmo tunnel_id criado na OpenAI Platform
→ Autenticação do app: sem autenticação, quando o acesso já estiver protegido pelo tunnel/local machine
→ Marcar ciência do risco quando a UI pedir
→ Scan Tools / Criar
```

Se tudo estiver certo, o ChatGPT vai escanear as ferramentas e exibir as actions do MCP. Para MCP 1.5, o esperado é descobrir 80 ferramentas e os parâmetros novos de read_file, ps, read_process e list_processes.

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

Sobe o `tunnel-client` e mantém a ponte ativa para o ChatGPT.
## Troubleshooting

### Erro: `write |1: file already closed`

Significa que o ChatGPT tentou inicializar o MCP, mas o processo local já tinha fechado.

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
🟢 tunnel-client started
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

A 1.5 oferece um script de empacotamento com manifesto de arquivos-fonte. Para conferir sem gerar ZIP:

```powershell
powershell -NoProfile -File scripts/package-release.ps1
```

Para gerar um novo pacote, informe um caminho de destino que ainda não exista:

```powershell
powershell -NoProfile -File scripts/package-release.ps1 -Create -OutputPath "C:\Temp\MCP-ChatGPT-1.5.zip"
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
- Testes reais da 1.5: leitura paginada, recuperação de saída, processos, logs por caderno e PNG, conforme a seção de resultados.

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
