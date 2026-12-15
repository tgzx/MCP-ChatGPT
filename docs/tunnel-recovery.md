# Recuperação supervisionada do Secure MCP Tunnel no Windows

O supervisor da versão 1.8 roda no terminal local e acompanha o cliente oficial e o servidor MCP ligados ao perfil escolhido. Use o Node.js LTS e `tunnel-client.exe` instalados conforme o guia. A validação desta versão usou o cliente `0.0.9+62b9b42`.

## Operação

1. Escolha um perfil já configurado em `%APPDATA%\tunnel-client`. Encerre no terminal a sessão anterior daquele perfil e preserve as demais instâncias.
2. Na pasta da 1.8, rode `tunnel-supervise.cmd <perfil>`. Para o PC Controller principal, omita o nome. Quando solicitado, informe a chave autorizada no terminal. Ela fica na sessão e permite que o supervisor inicie uma nova cópia do cliente em caso de falha.
3. Procure `LOCAL_VERIFIED`. O supervisor confirmou prontidão do túnel em loopback e recebeu do processo MCP ativo um `tools/list` por stdio. Para validar a rota completa do conector, execute uma chamada somente leitura pelo mesmo plugin e confira a resposta. `tunnel-status.cmd <perfil>` consulta somente a prontidão do cliente local.
4. Use `Ctrl+C` no terminal do supervisor para encerrar a sessão. O supervisor opera somente enquanto esse lançamento estiver ativo. Depois do limite de recuperação, o operador pode corrigir a falha antes de iniciar uma nova sessão.

O perfil principal e os clones têm identidade própria e usam o lock existente por ID de túnel. Use o nome real do YAML, por exemplo `pc-crtl-eduard`, `pc-crtl-maria` ou `pc-crtl-jonas`, se esses forem os nomes cadastrados. O launcher usa o mesmo perfil e encaminha apenas o canal stdio principal para a aplicação da instalação 1.8. O YAML, as configurações de startup e o cofre de credenciais ficam fora desse procedimento.

## Leitura dos eventos

| Estado | Conduta |
|---|---|
| `LOCAL_VERIFIED` | Cliente pronto em loopback e catálogo MCP recebido pela conexão stdio local. |
| `TRANSPORT_UNAVAILABLE` | O MCP responde localmente. O cliente oficial mantém sua própria reconexão. |
| `STDIO_EXITED` ou `STDIO_PIPE_CLOSED` | O MCP encerrou ou houve duas falhas explícitas de pipe fechado no cliente. O supervisor substitui somente a sessão que iniciou. |
| `STDIO_NO_RESPONSE` | A sonda deixou de responder por 18 segundos e a ponte ainda publica diagnóstico recente sem pedidos pendentes. A sessão pode ser substituída. |
| `STDIO_UNCONFIRMED` | Há pedidos pendentes ou evidência local insuficiente. A sessão é observada até surgir evidência adicional. |
| `ACCESS_DENIED` | O polling ou o envio de resposta recebeu uma recusa explícita do plano de controle. A sessão termina para diagnóstico. |
| `RETRY_LIMIT` | Três substituições na sessão, com espera de 5, 15 e 45 segundos. Se um processo próprio ainda existir após a espera de encerramento, o supervisor para antes de abrir outra cópia. |

O supervisor registra diagnósticos em `%LOCALAPPDATA%\MCP-ChatGPT\tunnels\recovery\<perfil>\supervisor.jsonl`, com uma cópia anterior rotativa. Os eventos incluem horário UTC, perfil, PIDs, códigos de saída disponíveis, estado do pipe, prontidão local e quantidade de solicitações em curso. O diagnóstico contabiliza bytes de stderr e usa eventos selecionados do cliente. Payloads, tokens, headers e texto bruto de stderr ficam fora dos registros. Se uma operação real tiver resultado incerto durante a queda, confira seu efeito ou recibo antes de decidir se será repetida. O supervisor faz apenas chamadas de leitura e não retransmite pedidos do plugin.

## Rollback

Encerre a sessão supervisionada no próprio terminal e confirme a parada com `tunnel-status.cmd <perfil>`. Para voltar ao modo anterior, abra `tunnel-run.cmd <perfil>` na instalação que já atende ao perfil e informe a chave quando solicitado. Se a sessão anterior estava desligada, basta deixá-la desligada. A 1.7 e seu YAML podem ser reutilizados sem migração. Evite encerrar clientes pelo nome do executável, pois cada perfil usa seu próprio processo.
