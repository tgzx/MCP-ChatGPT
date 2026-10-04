# Testes MCP 1.4

## Contratos semânticos

```powershell
$env:MCP_TEST_SCRATCH = '<pasta-de-rascunhos>'
npm test
npm run check
```

A suíte usa cliente/servidor MCP em memória, arquivos reais e repositórios Git próprios. O executor Salesforce é simulado; as operações não acessam orgs. Há teste do servidor via stdio com descoberta das 80 ferramentas e criação de caderno de fixture. Uma verificação de cobertura exige chamada dos 47 nomes semânticos. A 1.4 também cobre RequestContext, owner de processo, estresse concorrente com 5 owners/20 processos e leases de recurso.

São exercitados: cadernos legados e novos, bootstrap autossuficiente do vault, títulos repetidos, template opcional de atividade, leitura por blocos, preservação de conteúdo, UTF-8/UTF-16/BOM/CRLF, patch exato, JSON, buscas, caminhos explícitos, junctions, Git comparativo, chamadas Salesforce simuladas, evidências, logs, erros de execução e argumentos literais no Windows.

## Ferramentas locais via stdio real

`npm run test:local` executa as 36 ferramentas semânticas não Salesforce em processos MCP reais, com arquivos, cadernos e Git em pastas próprias. A suíte verifica conteúdo no disco, backups/encoding, referências, contagem de resultados, estado Git, bootstrap do vault em fixtures isoladas e idempotência. Os testes de contratos Salesforce simulados/cobertura global ficam explicitamente pulados nesse modo; continuam em `npm test`. Nenhuma org é acessada por essa rodada local.

O contrato de exportação Vlocity também verifica YAML relativo ao diretório de execução, atualização automática de settings desabilitada e existência/conteúdo JSON de arquivos `_DataPack.json`. CLI com exit code zero sem esses artefatos retorna erro de exportação vazia.

## Regressão das ferramentas originais

```powershell
npm run test:tools -- '<pasta-de-rascunhos>' '<relatorio.json>'
```

São 39 cenários das 30 ferramentas originais. Cada cenário inicia servidor MCP próprio via stdio e usa arquivos/processos/browser de fixture. Browser headless com HTML data URL; sessões próprias são encerradas ao terminar. O campo untested dessa suíte corresponde aos novos tools, cobertos por npm test.

O runner grava resultados por cenário e retorna exit code 1 se houver falhas. Fixtures ficam disponíveis na pasta de rascunhos para inspeção. Logs e screenshots usam as pastas de runtime do projeto.

Filtro para repetir um cenário:

```powershell
$env:MCP_TEST_FILTER = 'invalid cwd'
npm run test:tools -- '<pasta-de-rascunhos>' '<relatorio.json>'
Remove-Item Env:MCP_TEST_FILTER
```

## Salesforce / orgs

Para a fatia de browser seguro da `mcp-1.3`, a org `s28-dev` não é necessária. Se uma rodada futura precisar de Salesforce, use somente fixtures próprias com nomes únicos, registre no caderno, e faça rollback/limpeza ao final.
