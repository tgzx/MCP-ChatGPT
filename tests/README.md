# Testes MCP 1.6

Consulte [guia técnico](../docs/mcp-1.6.md). A cobertura final foi executada em fixtures reais e mock Salesforce: 98 pass/0 fail/1 skip na regressão principal, 23 pass/0 fail/5 skips via STDIO e 47/47 casos isolados. Os skips são de cobertura alternativa e mock. Não use orgs reais, Vault pessoal ou perfis autenticados como fixtures.

## Regressão da 1.6

Execute `npm run check`, `npm test`, `npm run test:1.5`, `npm run test:1.6` e `npm run test:local`. A suíte 1.6 cobre Batch, concorrência, revisão, busca agrupada, streaming, catálogo único, fidelidade JSON e recuperação após crash/falha de journal. Para reprodução sequencial da regressão principal:

```powershell
node --test --test-concurrency=1 tests/semantic-tools.test.mjs tests/mcp-1.5.test.mjs tests/batch-1.6.test.mjs tests/file-coordination-1.6.test.mjs tests/search-many-1.6.test.mjs tests/stream-read-1.6.test.mjs tests/consolidation-1.6.test.mjs tests/f6-hardening-1.6.test.mjs tests/f7-catalog-1.6.test.mjs tests/f8-read-format-1.6.test.mjs
```

`npm run doctor` deve retornar 71 ferramentas. Para homologação de conector, confirme o catálogo atualizado e use arquivos/cadernos descartáveis; não interrompa um túnel ativo para simular crash. Evals de escolha espontânea de ferramentas são separados dos testes de contrato; o replay F7 depende de fixtures e catálogos históricos externos (não distribui Vault nem cadernos pessoais).

## Contratos semânticos

```powershell
$env:MCP_TEST_SCRATCH = '<pasta-de-rascunhos>'
npm test
npm run check
```

A suíte usa cliente/servidor MCP em memória, arquivos reais e repositórios Git próprios. O executor Salesforce é simulado; as operações não acessam orgs. Há teste do servidor via stdio com descoberta das 71 ferramentas e criação de caderno de fixture. Uma verificação de cobertura exige chamada dos 37 nomes semânticos públicos.

São exercitados: cadernos legados e novos, bootstrap autossuficiente do vault, títulos repetidos, template opcional de atividade, leitura por blocos, preservação de conteúdo, UTF-8/UTF-16/BOM/CRLF, patch exato, JSON, buscas, caminhos explícitos, junctions, Git comparativo, chamadas Salesforce simuladas, evidências, logs, erros de execução e argumentos literais no Windows.

## Ferramentas locais via stdio real

`npm run test:local` executa as 27 ferramentas semânticas não Salesforce em processos MCP reais, com arquivos, cadernos e Git em pastas próprias. A suíte verifica conteúdo no disco, backups/encoding, referências, contagem de resultados, estado Git, bootstrap do vault em fixtures isoladas e idempotência. Os testes de contratos Salesforce simulados/cobertura global ficam explicitamente pulados nesse modo; continuam em `npm test`. Nenhuma org é acessada por essa rodada local.

O contrato de exportação Vlocity também verifica YAML relativo ao diretório de execução, atualização automática de settings desabilitada e existência/conteúdo JSON de arquivos `_DataPack.json`. CLI com exit code zero sem esses artefatos retorna erro de exportação vazia.

## Regressão das ferramentas originais

```powershell
npm run test:tools -- '<pasta-de-rascunhos>' '<relatorio.json>'
```

São 47 cenários de terminal, arquivos e browser. Cada cenário inicia servidor MCP próprio via stdio e usa arquivos/processos/browser de fixture. Browser headless com HTML data URL; sessões próprias são encerradas ao terminar. O campo untested lista nomes não exercitados por esse runner; as demais famílias são cobertas pelas suítes semântica e 1.6.

O runner grava resultados por cenário e retorna exit code 1 se houver falhas. Fixtures ficam disponíveis na pasta de rascunhos para inspeção. Logs e screenshots usam as pastas de runtime do projeto.

Filtro para repetir um cenário:

```powershell
$env:MCP_TEST_FILTER = 'invalid cwd'
npm run test:tools -- '<pasta-de-rascunhos>' '<relatorio.json>'
Remove-Item Env:MCP_TEST_FILTER
```

## Salesforce / orgs

A regressão desta branch não necessita de org Salesforce. Se uma rodada futura precisar de Salesforce, use somente fixtures próprias com nomes únicos, registre no caderno, e faça rollback/limpeza ao final.
