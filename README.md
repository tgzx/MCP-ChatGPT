# MCP ChatGPT Full PC Dev

## MCP 1.4 — ownership multi-chat (em validação)

A branch `mcp-1.4` evolui a 1.3 para impedir que sessões stateful de um chat sejam vistas, manipuladas ou fechadas por outro chat no mesmo processo MCP. Servidor e pacote anunciam `1.4.0`.

O servidor resolve o owner exclusivamente a partir de um digest de `_meta.openai/session`, que foi observado estável dentro de cada chat e distinto entre dois chats reais neste tunnel. Esse valor bruto não é logado nem retornado. Se essa identidade não existir ou for inválida, as operações stateful falham fechadas — nunca caem em um store global compartilhado.

O que já está validado:

- `RequestContext` com `AsyncLocalStorage`, `requestTraceId`, request ID MCP e logs sanitizados de begin/end/error;
- isolamento explícito por owner para processos e sessões de browser, incluindo listagem, leitura, encerramento e operações de browser;
- lease com TTL para profiles persistentes/compatibility de browser; o mesmo profile não pode ser usado simultaneamente por owners distintos;
- estresse local real com 5 owners, 20 processos simultâneos, nonces corretos e negativas cross-owner;
- smoke real A/B após reinício do tunnel: A criou e releu o próprio processo; B não leu a sessão de A e listou zero sessões próprias.

Limite importante: **não declarar ainda a 1.4 como “multi-chat safe” end-to-end.** O Secure MCP Tunnel observado serializa as chamadas longas enviadas pelos dois chats; por isso ainda falta R3, a prova de que respostas não são trocadas durante sobreposição real de requests. Não é necessário um tunnel por chat para o isolamento stateful já validado, desde que o tunnel continue entregando `_meta.openai/session`; se esse campo desaparecer, as operações stateful falharão fechadas até existir um token/owner explícito ou isolamento por instância.

| Recurso | Política 1.4 |
| --- | --- |
| Processos iniciados por `start_ps` | Paralelizáveis, mas visíveis e manipuláveis somente pelo owner criador. |
| Browsers efêmeros | Paralelizáveis, mas visíveis e manipuláveis somente pelo owner criador. |
| Browser persistent/compatibility com o mesmo profile | Exclusivo por lease; outro owner recebe recurso ocupado até close/TTL. |
| Desktop físico / mouse / teclado | Não paralelizável; não liberar dois owners simultâneos. |

### Migração 1.3 → 1.4

1. Atualize para a branch `mcp-1.4`, execute `npm install`, `npm run check` e `npm test`.
2. Reinicie o servidor e o Secure MCP Tunnel para carregar a versão e renovar a descoberta de ferramentas do conector.
3. Não reutilize em outro chat IDs de processos ou browsers criados antes da atualização: na 1.4 eles são deliberadamente tratados como inexistentes fora do owner.
4. Para diagnosticar uma nova instalação, habilite temporariamente `observability.requestContextProbe`, faça chamadas apenas com fixtures/nonces e confirme hashes estáveis/distintos. Desabilite o probe depois do diagnóstico.

## MCP 1.3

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

## MCP 1.2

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
- Pendências e validações da versão atual: [radar da 1.3](docs/mcp-1.3-radar.md).
- Histórico da versão anterior: [radar da 1.2](docs/mcp-1.2-radar.md).
- `npm test`: testes dos novos contratos com arquivos/Git reais e Salesforce simulado.
- `npm run test:local`: contratos locais via stdio real, sem acessar org Salesforce.
- `npm run check`: sintaxe de todos os módulos de código e teste.
- `npm run doctor`: versão, configuração e lista completa das 80 ferramentas.

## Fonte de verdade da documentação

- `README.md`: guia principal e atualizado para instalação, configuração e operação do MCP 1.4.
- `TUNNEL_SETUP.md`: guia focado no Secure MCP Tunnel, API key e vínculo do app/conector no ChatGPT.
- `PLANEJAMENTO.md` e `checklist.txt`: arquivos locais/legados de apoio. Não use como fonte principal de instalação do MCP 1.4.

O MCP não é deployado na OpenAI. Ele roda localmente no computador autorizado e é exposto ao ChatGPT pelo `tunnel-client.exe` usando um Secure MCP Tunnel.

## Diagnóstico multi-chat da 1.4

Antes de usar a branch `mcp-1.4` com vários chats, valide o tunnel com dois chats e apenas fixtures/nonces. A configuração desta branch ativa `observability.requestContextProbe`: cada chamada recebe `requestTraceId`, `mcpRequestId`, `ownerHash`/`ownerSource` e eventos `tool_begin`/`tool_end`/`tool_error` em `logs/activity.jsonl`.

O probe registra somente a presença e o hash de `extra.sessionId`, os nomes de campos de `_meta`/`requestInfo` e, quando existir, o hash de `openai/session` como candidato de owner. Ele não registra valores de session ID, headers, cookies, tokens ou metadata. Nesta instalação, após o teste real, somente `_meta.openai/session` é aceito pelo `OwnerResolver`; `extra.sessionId` continua ausente e request ID não é owner. Desative `observability.requestContextProbe` quando o diagnóstico for concluído.

Para carregar as novas ferramentas em uma conexão existente, reinicie o servidor/túnel MCP e atualize a descoberta de ferramentas do conector.

MVP de servidor MCP local para permitir que o ChatGPT use um computador Windows por meio do OpenAI Secure MCP Tunnel.

Este projeto nasceu para funcionar como um "PC Controller" simples: o ChatGPT descobre ferramentas MCP, chama essas ferramentas pelo tunnel e o servidor local executa ações no PC autorizado.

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

Teste real validado: o ChatGPT conseguiu listar a pasta do projeto usando a ferramenta `list_directory`.

## Ferramentas disponíveis

A `mcp-1.3` expõe 80 ferramentas. A lista completa com contratos e limites fica em `docs/semantic-tools.md` e também pode ser conferida por `npm run doctor`.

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
├─ config/settings.json
├─ src/app.mjs
├─ src/core
├─ src/tools
├─ install-deps.cmd
├─ doctor.cmd
├─ run-mcp.cmd
├─ tunnel-init.cmd
├─ tunnel-doctor.cmd
├─ tunnel-run.cmd
├─ tunnel-client.exe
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

## Instalação via Git na branch `mcp-1.4`

Use este caminho quando quiser a versão com ownership multi-chat, browser seguro, 80 ferramentas e documentação atualizada:

```bat
git clone -b mcp-1.4 https://github.com/tgzx/MCP-ChatGPT.git "MCP ChatGPT"
cd /d "MCP ChatGPT"
install-deps.cmd
```

Depois valide:

```bat
doctor.cmd
```

Resultado esperado: JSON com `ok: true`, `version: 1.4.0` e `toolCount: 80`.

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

Se tudo estiver certo, o ChatGPT vai escanear as ferramentas e exibir as actions do MCP. Para MCP 1.3, o esperado é descobrir 80 ferramentas.

Quando alterar ferramentas depois, reinicie o servidor/tunnel e use o recurso de Scan Tools / Refresh / recriar app conforme a UI permitir. Algumas contas/workspaces podem manter um snapshot das actions aprovadas, então novas ferramentas ou mudanças de schema podem não aparecer até nova revisão/atualização do app/conector.

## Teste inicial pelo ChatGPT

Com `tunnel-run.cmd` aberto, peça no chat:

```txt
Use o PC Controller para listar a pasta C:\Users\SEU_USUARIO\Documents\MCP ChatGPT.
```

Ou:

```txt
Use o PC Controller e leia o arquivo C:\Users\SEU_USUARIO\Documents\MCP ChatGPT\checklist.txt.
```

Se a resposta listar arquivos da máquina, o tunnel está funcional.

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
## Publicação / ZIP do MVP

Antes de zipar para outra máquina, recomenda-se não incluir:

```txt
node_modules
logs
screenshots temporários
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
- Teste real: `list_directory` funcionou.

## Dependências e pré-requisitos detalhados

### Dependências externas obrigatórias

Estas dependências precisam existir na máquina antes do MVP funcionar:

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

Para distribuir o MVP em ZIP, normalmente não é necessário incluir:

```txt
node_modules
package-lock.json, se quiser reinstalação limpa
logs
screenshots temporários
chaves de API
```

Ao abrir em outra máquina, rode `install-deps.cmd` para reconstruir as dependências.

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
