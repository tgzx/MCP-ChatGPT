# Secure MCP Tunnel — configuração do MCP 1.8

Os perfis criados na 1.7 continuam disponíveis. A 1.8 acrescenta `tunnel-supervise.cmd` para iniciar um perfil com recuperação local. Consulte [operação e rollback](docs/tunnel-recovery.md).

Este arquivo é o guia focado no Secure MCP Tunnel. Para instalação completa do projeto, use primeiro o `README.md`.

## Conceito correto

O MCP não é deployado na OpenAI. Ele roda localmente no computador autorizado. O que fica configurado na OpenAI/ChatGPT é o caminho de acesso:

```txt
ChatGPT
→ app/conector personalizado
→ Secure MCP Tunnel
→ tunnel-client.exe rodando no PC
→ servidor MCP local em Node.js via stdio
→ 71 ferramentas do MCP 1.8
```

## Ferramentas da versão 1.8

O servidor MCP local em Node.js via stdio, versão `1.8.0`, expõe 71 ferramentas.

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

O JSON deve mostrar `ok: true`, `version: 1.8.0` e `toolCount: 71`.

## Arquivos principais

- `install-deps.cmd`: instala dependências Node e Chromium do Playwright.
- `doctor.cmd`: valida o servidor MCP local sem tunnel.
- `run-mcp.cmd`: sobe o servidor MCP local via stdio; normalmente é chamado pelo tunnel.
- `tunnel-init.cmd`: gera o profile local do tunnel-client.
- `tunnel-doctor.cmd`: valida o profile do tunnel-client usando a API key informada no terminal.
- `tunnel-run.cmd`: mantém o tunnel rodando para o ChatGPT usar.
- `tunnel-supervise.cmd`: inicia um perfil com supervisor local e recuperação limitada da sessão.
- `tunnel-status.cmd` consulta a prontidão do perfil e mostra o endereço local do painel.
- `tunnel-menu.cmd` abre o assistente PowerShell para cadastrar, abrir e consultar os perfis.
- `README.md`: guia principal de instalação e troubleshooting.

## Pré-requisitos

- Windows.
- Node.js LTS instalado, com `node` e `npm` no PATH.
- `tunnel-client.exe` compatível com Windows copiado para a raiz do projeto.
- Secure MCP Tunnel criado na [OpenAI Platform](https://platform.openai.com/settings/organization/tunnels) para cada perfil que você quer vincular.
- Chave de runtime com permissão de uso no túnel escolhido.
- Conta ChatGPT com acesso à criação/vínculo de app/conector por Tunnel.

Confira as permissões e a disponibilidade na sua conta ou workspace. [Guia oficial de servidores MCP no ChatGPT](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)

## Preparar a instalação

Abra a pasta da versão 1.7 no Explorador do Windows e escolha **Abrir no Terminal**. Os exemplos abaixo usam PowerShell. Em uma instalação nova, rode uma vez:

```powershell
.\install-deps.cmd
.\doctor.cmd
```

Confira `version: 1.8.0` e `toolCount: 71` no resultado. Use essa pasta para todos os perfis.

## Clones do PC Controller

Cada clone combina **nome local**, **ID de túnel** e **nome do plugin no ChatGPT**. O nome local vai depois do comando. Use letras, números e hifens para esse nome.

| Nome do plugin | Nome local | Túnel |
| --- | --- | --- |
| PC Controller | `mcp-chatgpt-full-pc-dev`, padrão ao omitir o nome | ID do principal |
| PC CTRL Eduard | `eduard` | ID próprio do Eduard |
| PC Controller Maria | `maria` | ID próprio da Maria |

### Usar o menu PowerShell

Abra **`tunnel-menu.cmd`** com dois cliques na pasta da 1.7.

1. Selecione **1. Cadastrar um clone**. Digite um nome curto, como `eduard`, e cole o ID criado na OpenAI Platform. Se o perfil já existe, escolha a opção 2.
2. Selecione **2. Abrir um perfil** e escolha o número do Eduard. Uma janela separada mostra a saída do túnel e recebe a chave de runtime quando solicitada. Mantenha essa janela aberta enquanto usar o plugin.
3. No menu, selecione **3. Consultar status** e escolha o Eduard. Quando aparecer `Pronto`, use o mesmo ID em [Conectar ao ChatGPT](#conectar-ao-chatgpt).

Nos próximos usos, escolha o perfil já cadastrado pela opção 2. Para consultar ou abrir a Maria, selecione o número dela na mesma lista.

### Cadastrar pelo terminal

1. Crie o túnel na OpenAI Platform e copie o `tunnel_id`. Se você já criou o túnel do Eduard, use esse mesmo ID.
2. Na pasta da 1.7, execute `.\tunnel-init.cmd eduard` e informe o ID. O comando grava `%APPDATA%\tunnel-client\eduard.yaml` e preserva perfis existentes. O ID e os caminhos ficam no YAML. A chave de runtime é solicitada no terminal.
3. Para diagnosticar a configuração, use `.\tunnel-doctor.cmd eduard`. Para abrir o clone, use `.\tunnel-run.cmd eduard`, informe a chave quando solicitada e mantenha essa aba aberta.
4. Em outra aba na mesma pasta, execute `.\tunnel-status.cmd eduard`. Com `Pronto`, siga [Conectar ao ChatGPT](#conectar-ao-chatgpt) e use o ID copiado no passo 1.
5. Para cadastrar Maria, use `maria` nos comandos e selecione o ID do túnel da Maria ao criar **PC Controller Maria**.

### Abrir perfis já cadastrados

Abra uma aba de terminal na pasta do MCP para cada perfil que quiser usar. Por exemplo, execute uma linha por aba:

```powershell
.\tunnel-run.cmd
.\tunnel-run.cmd eduard
.\tunnel-run.cmd maria
```

O comando sem nome abre o principal. Para Eduard ou Maria, execute o arquivo pelo terminal com o nome do perfil. Consulte a prontidão de cada perfil com `tunnel-status.cmd` usando esse mesmo nome. Para encerrar um perfil, pressione `Ctrl+C` na aba dele. Na próxima sessão, use `run` e selecione o plugin já instalado no ChatGPT.

### Abrir com um atalho do Windows

Se quiser abrir o Eduard com um clique depois do cadastro, crie um atalho do Windows com o destino `cmd.exe /k tunnel-run.cmd eduard`. Nas propriedades do atalho, preencha **Iniciar em** com a pasta da versão 1.7 e dê a ele o nome **PC CTRL Eduard**. Para Maria, use `cmd.exe /k tunnel-run.cmd maria` com a mesma pasta em **Iniciar em**.

O comando de cada YAML aponta para uma pasta do MCP por caminho absoluto. Se você atualizou a 1.7 na pasta que o perfil já usava, reutilize esse perfil. Para levar o principal a outra pasta, encerre o perfil, faça uma cópia do YAML `mcp-chatgpt-full-pc-dev.yaml` e troque no campo `command` o caminho de `src/app.mjs` pelo caminho da 1.7. Use barras `/` e aspas em caminhos com espaços, como no exemplo abaixo. Preserve o ID do túnel para continuar usando o plugin existente. O `doctor.cmd` valida a pasta aberta. O `tunnel-doctor.cmd <nome>` valida o perfil do túnel.

Cada perfil novo tem uma porta de saúde escolhida pelo Windows. A URL do painel fica em `%LOCALAPPDATA%\MCP-ChatGPT\tunnels\<nome>.url` enquanto o perfil está aberto. O estado padrão do clone fica em `%LOCALAPPDATA%\MCP-ChatGPT\<identidade-da-instância>`. Se você usar `MCP_SETTINGS_PATH`, a configuração personalizada é aplicada ao processo daquele terminal. Caminhos de perfil de navegador e de logs personalizados recebem uma subpasta por clone. Em outro PowerShell, use `$env:MCP_INSTANCE = 'eduard'` e `npm run logs:dry-run` para inventariar os logs do Eduard.

Em desenvolvimento paralelo por opt-in, use um worktree por frente que edita o mesmo repositório. A pasta compartilhada do MCP contém o código do servidor. Cada worktree contém o projeto da frente correspondente. Os plugins operam com as permissões da mesma conta do Windows.

## Formato do perfil do túnel

O profile fica em:

```txt
%APPDATA%\tunnel-client\mcp-chatgpt-full-pc-dev.yaml
```

O inicializador usa o cliente oficial para gravar o YAML. O comando aponta para o Node.js e para `src/app.mjs` com caminhos absolutos, barras `/` e aspas para caminhos com espaços.

Exemplo genérico:

```yaml
config_version: 1
control_plane:
  base_url: "https://api.openai.com"
  tunnel_id: "tunnel_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
  api_key: "env:CONTROL_PLANE_API_KEY"
health:
  listen_addr: "127.0.0.1:0"
admin_ui:
  open_browser: false
log:
  level: info
  format: json
mcp:
  commands:
    - channel: main
      command: '"C:/Program Files/nodejs/node.exe" "C:/MCP ChatGPT/src/app.mjs" --instance=eduard'
```

## Conectar ao ChatGPT

1. Com o perfil pronto, abra **Plugins** no ChatGPT Web, clique em **+** e escolha **Adicionar servidor MCP personalizado**.
2. Dê ao plugin o nome **PC CTRL Eduard**. Em **Conexão**, selecione **Túnel** e informe o mesmo ID cadastrado no perfil `eduard`.
3. Na configuração padrão deste MCP, selecione **Sem autenticação** no campo de autenticação do servidor. A chave de runtime já é usada pelo cliente no PC para conectar ao serviço do túnel.
4. Revise a tela, clique em **Criar como plugin** e instale o plugin. Se o workspace usa a interface legada, a criação fica na área **Apps**. [Passo a passo oficial do ChatGPT](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)

## Usar o clone em um chat ou Workspace Agent

- **Chat.** Abra um chat novo, digite `@` e selecione **PC CTRL Eduard** na lista. Faça um teste de leitura pedindo a listagem de uma pasta de teste. Em outro chat, selecione **PC Controller Maria** para a outra frente. Se precisar do plugin em uma mensagem seguinte, selecione-o nela também.
- **Workspace Agent.** Se **Agents** estiver disponível no seu workspace, abra o agente no construtor e use **Browse apps** para conectar o MCP do Eduard. Defina nas instruções o objetivo e o worktree daquele agente. Use **Preview** para testar uma leitura. O agente usa o túnel do clone selecionado. [Guia oficial do Workspace Agent](https://help.openai.com/en/articles/20001143-chatgpt-workspace-agents-for-enterprise-and-business)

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

- Ao criar **PC CTRL Eduard**, confira primeiro `.\tunnel-status.cmd eduard`. Se o perfil estiver parado ou indisponível, veja a saída de `.\tunnel-run.cmd eduard` e valide a configuração com `.\tunnel-doctor.cmd eduard`.
- Se o status mostrar `Pronto`, confira se o `tunnel_id` do plugin é o mesmo do perfil `eduard.yaml` e se o túnel está disponível no workspace atual.
- Se o formulário mostrar limite de solicitações durante o cadastro e o perfil já estiver pronto, aguarde um momento antes de tentar novamente.
- Use a atualização de ferramentas do plugin se o catálogo mudou. O `doctor.cmd` mostra as 71 ferramentas que a instalação local oferece.

### Erro `write |1: file already closed`

Geralmente o processo MCP local fechou ao iniciar. Verifique:

- Node.js instalado.
- Caminho para `src/app.mjs` no YAML.
- Aspas nos caminhos com espaços e barras `/` no comando.
- Resultado de `doctor.cmd`.

### Erro parecido com `fork/exec C:PROGRA~1nodejsnode.exe`

O comando provavelmente usou `\` e o tunnel-client interpretou as barras como escape. Corrija para `/`:

```yaml
command: "C:/PROGRA~1/nodejs/node.exe C:/Users/User/DOCUME~1/MCPCHA~1/src/app.mjs"
```

### Porta 8080 em uso

O principal pode ter sido criado em uma versão anterior com porta fixa:

```yaml
health:
  listen_addr: "127.0.0.1:8080"
```

Se outra aplicação já estiver usando 8080, ajuste `listen_addr` para `127.0.0.1:0` no YAML do principal. Os perfis criados na 1.7 já usam essa configuração.

## Arquivos locais/legados

`PLANEJAMENTO.md` e `checklist.txt` podem existir como material local de versões anteriores. A instalação e configuração da versão atual estão em `README.md` e neste guia.
