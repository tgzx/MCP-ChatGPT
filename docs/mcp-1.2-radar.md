# Radar MCP 1.2

## Objetivo da versão

A branch `mcp-1.2` parte da `mcp-1.1` e adiciona a primeira fatia de bootstrap autossuficiente do vault, mantendo compatibilidade com as ferramentas existentes.

## Escopo entregue

- `vault_doctor`: diagnóstico somente leitura da estrutura mínima do vault/cadernos.
- `vault_bootstrap_plan`: plano dry-run de criação/reparo, sem escrita.
- `vault_ensure_structure`: reparo idempotente, criando somente itens ausentes.
- `vault_bootstrap_apply`: aplicação explícita do bootstrap com aprovação textual e sem sobrescrita.
- `vault_create_activity` e `vault_create_subactivity`: parâmetro opcional `template: "standard" | "full"`.
- `template: "full"`: adiciona `06_VALIDACOES.md` e `07_BACKLOG.md` ao caderno vivo.

## Decisão de design

Não foi criada uma ferramenta separada `vault_create_activity_from_template`, porque isso duplicaria a responsabilidade de `vault_create_activity` e `vault_create_subactivity`. O template virou parâmetro opcional das ferramentas existentes.

## Contagem esperada

```text
version: 1.2.0
toolCount: 77
ferramentas semânticas: 47
ferramentas originais terminal/arquivos/browser: 30
```

## Validações executadas

```text
npm run check
OK — Sintaxe válida: 27 módulos
```

```text
npm test
OK — 28 tests
27 pass
1 skip esperado
0 fail
```

```text
npm run test:local
OK — 28 tests
23 pass
5 skips esperados
0 fail
```

```text
npm run test:tools
OK — 39/39
0 fail
```

```text
npm run doctor
OK
version: 1.2.0
toolCount: 77
```

## Uso de Salesforce

A org `s28-dev` não foi usada nesta implementação.

Motivo: a melhoria é local, focada em vault/bootstrap. Os testes foram cobertos com fixtures temporárias próprias, sem criar registros, metadata ou código em org Salesforce. Portanto, não houve rollback Salesforce a executar.

## Cuidados de segurança

- Testes automatizados não devem escrever no vault real do usuário.
- Bootstrap deve criar somente arquivos/pastas ausentes.
- Nenhuma ferramenta deve importar histórico do ChatGPT como memória local.
- Nenhuma ferramenta deve sincronizar PCs automaticamente.
- Escrita deve preservar UTF-8 e evitar mojibake.
- `vault_bootstrap_apply` exige `approval: "APPLY_VAULT_BOOTSTRAP"`.

## Observação sobre tunnel/conector

Depois de atualizar a branch local, reinicie o servidor/tunnel e faça Scan Tools / Refresh / recriação do app/conector conforme a UI permitir. A contagem esperada da `mcp-1.2` é 77 ferramentas.
