# Tunnel OpenAI — setup local MCP 1.6

Este arquivo é o guia focado no Secure MCP Tunnel. Para instalação completa do projeto, use primeiro o `README.md`.

## Conceito correto

O MCP não é deployado na OpenAI. Ele roda localmente no computador autorizado. O que fica configurado na OpenAI/ChatGPT é o caminho de acesso:

```txt
ChatGPT
→ app/conector personalizado
→ Secure MCP Tunnel
→ tunnel-client.exe rodando no PC
→ servidor MCP local em Node.js via stdio
→ 71 ferramentas do MCP 1.6
```

## O que este projeto expõe na branch `mcp-1.6`

Servidor MCP local em Node.js via stdio, versão `1.6.0-dev.0`, com 71 ferramentas:

- terminal/processos;
- arquivos e pastas;
- browser Playwright com sessões dedicadas efêmeras, persistentes e CDP;
- execução agrupada, recuperação de resultados, leitura JSON/streaming e revisão de arquivos;
- vault/cadernos vivos;
- bootstrap autossuficiente do vault (`vault_doctor`, `vault_bootstrap_plan`, `vault_ensure_structure`, `vault_bootstrap_apply`);
- busca/patch/diff/JSON/encoding/mojibake;
- projeto/Git;
- Salesforce/OmniStudio;
- evidências e logs.

Valide a contagem com:

```bat
doctor.cmd
```

Resultado esperado: `ok: true`, `version: 1.6.0-dev.0` e `toolCount: 71`.

## Arquivos principais

- `install-deps.cmd`: instala dependências Node e Chromium do Playwright.
- `doctor.cmd`: valida o servidor MCP local sem tunnel.
- `run-mcp.cmd`: sobe o servidor MCP local via stdio; normalmente é chamado pelo tunnel.
- `tunnel-init.cmd`: gera o profile local do tunnel-client.
- `tunnel-doctor.cmd`: valida o profile do tunnel-client usando a API key informada no terminal.
- `tunnel-run.cmd`: mantém o tunnel rodando para o ChatGPT usar.
- `README.md`: guia principal de instalação e troubleshooting.

## Pré-requisitos

- Windows.
- Node.js LTS instalado, com `node` e `npm` no PATH.
- `tunnel-client.exe` compatível com Windows copiado para a raiz do projeto.
- Tunnel criado na OpenAI Platform.
- Runtime API Key / API key de projeto válida.
- Conta ChatGPT com acesso à criação/vínculo de app/conector por Tunnel.

Observação sobre plano/conta: este fluxo foi validado com ChatGPT Plus pelo mantenedor do projeto. A disponibilidade pode variar por plano, workspace, permissões administrativas e rollout da OpenAI.

## Ordem de uso

1. Instale as dependências:

```bat
install-deps.cmd
```

2. Valide o servidor local:

```bat
doctor.cmd
```

3. Crie um Secure MCP Tunnel na OpenAI Platform e copie o `tunnel_id`.

4. Gere o profile do tunnel:

```bat
tunnel-init.cmd
```

Informe o `tunnel_id` quando solicitado.

5. Valide o profile:

```bat
tunnel-doctor.cmd
```

Cole a Runtime API Key quando o terminal pedir. A key é usada como variável de ambiente `CONTROL_PLANE_API_KEY` somente naquele processo.

6. Rode o tunnel:

```bat
tunnel-run.cmd
```

Cole a Runtime API Key quando o terminal pedir e deixe a janela aberta enquanto usa o conector no ChatGPT.

7. No ChatGPT Web, crie ou vincule um app/conector usando conexão por Tunnel e informe o mesmo `tunnel_id`.

8. Faça Scan Tools / Refresh / Criar conforme a UI disponível na sua conta.

9. Teste pelo ChatGPT com `list_directory`, `read_file` ou `vault_resolve`.

## Formato do profile gerado

O profile fica em:

```txt
%APPDATA%\tunnel-client\mcp-chatgpt-full-pc-dev.yaml
```

O comando MCP gerado usa caminhos curtos do Windows com `/`, porque o tunnel-client pode interpretar `\` como escape no YAML/comando.

Exemplo genérico:

```yaml
config_version: 1
control_plane:
  base_url: "https://api.openai.com"
  tunnel_id: "tunnel_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
  api_key: "env:CONTROL_PLANE_API_KEY"
health:
  listen_addr: "127.0.0.1:8080"
admin_ui:
  open_browser: false
log:
  level: info
  format: json
mcp:
  commands:
    - channel: main
      command: "C:/PROGRA~1/nodejs/node.exe C:/Users/User/DOCUME~1/MCPCHA~1/src/app.mjs"
```

## Configuração no ChatGPT

O nome dos menus pode variar, mas o fluxo esperado é:

```txt
Settings
→ Apps / Connectors
→ Create / Criar app ou Custom connector
→ Conexão: Tunnel
→ Informar o tunnel_id
→ Autenticação do app: sem autenticação, se o acesso estiver protegido pelo tunnel/local machine
→ Marcar ciência do risco, se a UI pedir
→ Scan Tools / Criar
```

Depois de criar/vincular, abra um chat novo, selecione o app/conector ou mencione o conector no prompt e teste uma ferramenta.

Exemplo:

```txt
Use o PC Controller para listar a pasta C:\Users\SEU_USUARIO\Documents\MCP ChatGPT.
```

## Atualização de ferramentas

Quando mudar tools, schemas ou descrições:

1. Reinicie o servidor/tunnel.
2. Use Scan Tools / Refresh / recriar app conforme a UI permitir.
3. Confirme 71 ferramentas e o parâmetro returnFormat de read_file; o catálogo antigo de 83 ferramentas não é mais oferecido. Veja [guia de migração e operação](docs/mcp-1.6.md).

Algumas contas/workspaces podem manter snapshot das actions aprovadas. Nesse caso, uma mudança no MCP local pode não aparecer automaticamente no ChatGPT até atualizar/revisar o app/conector.

## Segurança

Nunca commitar ou colar em chat público:

- API keys.
- Arquivos `.env`.
- Secrets em geral.
- Profiles com credenciais reais.
- Logs com dados sensíveis.

A Runtime API Key deve ser colada apenas no terminal quando `tunnel-doctor.cmd` ou `tunnel-run.cmd` pedir. O profile usa:

```yaml
api_key: "env:CONTROL_PLANE_API_KEY"
```

## Troubleshooting rápido

### Nenhuma ferramenta aparece no ChatGPT

- Confirme que `tunnel-run.cmd` está aberto.
- Confirme que `doctor.cmd` retorna `toolCount: 71`.
- Faça Scan Tools / Refresh / recrie o app, conforme a UI permitir.
- Confirme se o `tunnel_id` do app é o mesmo do profile YAML.

### Erro `write |1: file already closed`

Geralmente o processo MCP local fechou ao iniciar. Verifique:

- Node.js instalado.
- Caminho para `src/app.mjs` no YAML.
- Uso de caminhos curtos e `/` no comando.
- Resultado de `doctor.cmd`.

### Erro parecido com `fork/exec C:PROGRA~1nodejsnode.exe`

O comando provavelmente usou `\` e o tunnel-client interpretou as barras como escape. Corrija para `/`:

```yaml
command: "C:/PROGRA~1/nodejs/node.exe C:/Users/User/DOCUME~1/MCPCHA~1/src/app.mjs"
```

### Porta 8080 em uso

O profile usa:

```yaml
health:
  listen_addr: "127.0.0.1:8080"
```

Troque para uma porta livre ou encerre o processo antigo do tunnel.

## Arquivos locais/legados

`PLANEJAMENTO.md` e `checklist.txt` podem existir na pasta local como material de apoio ou rascunho antigo. Para instalar e configurar o MCP 1.6, use `README.md` e este `TUNNEL_SETUP.md`.
