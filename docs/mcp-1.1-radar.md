# Radar MCP 1.1

## Implementado e testado localmente

- Correções de ps/start_ps, delete_path, browser_snapshot e browser_scroll.
- 43 ferramentas semânticas e 30 originais: 73 ferramentas.
- Cadernos/subatividades/referências, arquivos/encoding, projeto/Git, Salesforce/OmniStudio e evidências/logs.
- Argumentos literais no launcher Windows das CLIs.
- Pacote, servidor e doctor na versão 1.1.0.
- Contratos e exemplos em docs/semantic-tools.md.

## Validação de ambiente

- Salesforce real na s28-dev validado via MCP stdio em 2026-09-05: deploy, validação com teste Apex CRUD exclusivo, retrieve, SOQL/Tooling, Apex anônimo e erros esperados. Componentes próprios removidos nas três rodadas. Consultar jobs assíncronos longos continua pendente.
- Inserção persistente na s28-dev limitada por STORAGE_LIMIT_EXCEEDED. CRUD passou dentro de teste Apex com rollback automático. Campos novos precisaram de Permission Set temporário próprio, removido com sua atribuição.
- Investigar saída vazia pontual de ps durante limpeza Salesforce; não reproduzida nas sondagens posteriores. Limpezas seguintes com resposta CLI e ausência dos componentes confirmadas.
- Vlocity Build 1.17.24 instalado globalmente e autenticado na s28-dev. Export real limitado pela ausência de objetos OmniStudio/Vlocity (`OmniInteractionConfig` não suportado). Nenhum DataPack gerado; falta validar export positivo em ambiente com pacote/runtime disponível. Corrigido caminho absoluto de job no Windows e retorno de sucesso sem artefatos.
- Identificar objeto/campos do runtime OmniStudio utilizado. Consulta real de versões foi validada apenas com resultado vazio de objeto próprio; comparação local usou JSON sintético.
- Exercitar descoberta e chamadas pelo túnel/conector ChatGPT.
- Repetir testes em outro computador.

Rodada local ampliada: `npm run test:local` cobre as 32 ferramentas semânticas não Salesforce por MCP stdio real, com 21 testes aprovados e 5 testes de contratos Salesforce/cobertura global pulados explicitamente. `npm test`: 25 aprovados, com 1 verificação exclusiva do modo stdio pulada. Arquivos, textos, encoding, cadernos/referências e Git conferidos em fixtures próprias.

## Recursos futuros

- Computer use de desktop, OCR e Designer por coordenadas.
- Funções LWC/CDP específicas da branch v3.
- Conversão de outros encodings e comparação textual mais detalhada.

O resolvedor nativo desta máquina encontrou OneDrive/Documentos. A implementação está na branch mcp-1.1.
