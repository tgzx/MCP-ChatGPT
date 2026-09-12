# Radar MCP 1.3

## Escopo

A branch `mcp-1.3` parte da `mcp-1.2` e evolui as ferramentas de browser por upsert, evitando duplicar braços já existentes.

## Mudanças principais

- `browser_start` ganhou `mode: "ephemeral" | "persistent" | "compatibility"` e `actionPace: "normal" | "slow"`.
- `mode: "ephemeral"` preserva o comportamento antigo.
- `mode: "persistent"` usa perfil dedicado em `browser-profiles/<profileName>`.
- `mode: "compatibility"` abre Edge/Chrome dedicado via CDP em `127.0.0.1`.
- `browser_click`, `browser_fill` e `browser_hover` movem o cursor visual antes da ação quando habilitado, mas ficam documentados como ação avulsa/fallback.
- `browser_screenshot` pode esconder cursor com `includeCursor: false` e esconde por padrão no `visualMode: "ux"`.
- `browser_run_actions` executa uma sequência planejada em lote, para o padrão snapshot/entendimento da tela/execução rápida.
- `browser_open_url` aplica allowlist por sessão quando configurada.
- `browser_list_sessions` expõe modo, perfil, cursor, porta CDP e processo próprio.
- `browser_close` fecha o processo dedicado no modo compatibility.
- Novos braços justificados:
  - `browser_cursor`
  - `browser_kill_owned`
  - `browser_run_actions`

## Decisões

- Não criar `browser_start_persistent` nem `browser_start_cdp_dedicated`; o upsert fica em `browser_start`.
- Cursor visual é overlay dentro da página, não mouse real do Windows.
- Modo operação usa cursor por padrão em sessão visível/headed.
- Modo demonstração/gravação e modo validação UX devem ser pedidos explicitamente.
- Em validação UX, cursor fica escondido/desligado por padrão para não contaminar análise visual.
- QA visual é responsabilidade da IA: usar `visualMode: "ux"` para capturas/análise limpas, sem exigir operação manual do usuário.
- QA funcional/UX também é responsabilidade da IA: `browser_run_actions` pode preparar estado ou executar trechos repetitivos, mas não deve ser usado como única evidência de comportamento.
- Em QA funcional/UX, intercalar ações e checkpoints: `browser_snapshot` para estado estruturado, `browser_screenshot` para evidência visual limpa, `browser_console` para erros/warnings e ações avulsas (`browser_click`, `browser_fill`, `browser_key`, `browser_hover`, `browser_wait`) para observar estados intermediários.
- Operação normal/padrão para formulários e fluxos multi-ação: `browser_snapshot` -> mapa da tela/intenção -> `browser_run_actions` com `pace: "normal"`.
- Operação lenta/apresentação: manter `browser_run_actions`, mas usar `pace: "slow"`.
- `browser_click`, `browser_fill` e `browser_hover` são ações avulsas ou fallback, não o caminho preferencial para muitos campos.
- Não criar camada genérica de confirmação para ações sensíveis; a IA deve obedecer às instruções do usuário.

## Validação local

Executado em 2026-09-12:

```text
npm run check
npm run test:tools -- work\mcp-1.3-isolated work\mcp-1.3-isolated-report.json
npm test
npm run test:local
npm run doctor
```

Resultado:

- `npm run check`: passou; 28 módulos com sintaxe válida.
- `npm run test:tools`: passou; 46/46 cenários; 80 ferramentas descobertas.
- `npm test`: passou; 27 aprovados, 1 skip esperado, 0 falhas.
- `npm run test:local`: passou; 23 aprovados, 5 skips esperados, 0 falhas.
- `npm run doctor`: passou; `version: 1.3.0`, `toolCount: 80`.

## Observações

- `npm install --package-lock-only` relatou 5 vulnerabilidades na árvore de dependências: 3 moderadas e 2 altas. Não foi aplicado `npm audit fix` nesta fatia para evitar mudanças fora do escopo.
- Perfis em `browser-profiles/` são estado runtime local e ficam ignorados pelo Git.

## Validação contrato QA funcional/UX

Executado em 2026-09-12 após reforço das descrições:

```text
npm run check
npm test
npm run test:tools -- work\mcp-1.3-qa-contract work\mcp-1.3-qa-contract-report.json
npm run test:local
npm run doctor
```

Resultado:

- `npm run check`: passou; 28 módulos com sintaxe válida.
- `npm test`: passou; 27 aprovados, 1 skip esperado; inclui teste das descrições expostas por `tools/list`.
- `npm run test:tools`: passou; 46/46 cenários; 80 ferramentas descobertas.
- `npm run test:local`: passou; 23 aprovados, 5 skips esperados.
- `npm run doctor`: passou; `version: 1.3.0`, `toolCount: 80`.
