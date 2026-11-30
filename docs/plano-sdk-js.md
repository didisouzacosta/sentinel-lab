# Plano: SDK JavaScript próprio (resumo)

O plano completo, com decisões, requisitos, critérios de aceite e fases, fica no repositório do SDK: [`didisouzacosta/sentinel-js` → `docs/plano-sdk-js.md`](https://github.com/didisouzacosta/sentinel-js/blob/main/docs/plano-sdk-js.md). Decidido com o dono em 30/11/2026.

## O que é

- **SDK próprio** para Node 22+, Deno 2+ e Cloudflare Workers, com um middleware para Hono. Não usa nenhum `@sentry/*` e tem zero dependências.
- **Pacote** `@didisouzacosta/sentinel`, com API no estilo do SentinelKit (`Sentinel.start`, `capture`, breadcrumbs, tags, `setUser({ id })`, `flush`).
- **Protocolo:** fala o formato envelope que este servidor já entende. **O servidor não muda.**
- **Fora da v1:** tracing, sessões, profiling e source maps. Browser e Expo terão planos próprios.

## O que muda neste repositório

- **Fase 1:** teste de contrato `test/sentinel-js-contract.test.ts`, com uma cópia byte a byte da fixture gerada pelo SDK, no mesmo modelo de `test/sentinelkit-contract.test.ts`.
- **Fase 4:** os guias de Node, Deno, Bun e Cloudflare Workers (`lib/platforms.ts`, README e MCP) passam a recomendar o SDK depois de verificado em produção. O SDK do Sentry fica como alternativa.
- **Fase 4:** o guia "No SDK" passa a enviar `timestamp` como string ISO. O valor numérico é trocado pela hora de recebimento.
- **Feito em 30/11/2026 (fases 1–4):** o contrato do SDK está aceito pelo servidor. Os guias de Node, Workers (com Hono) e Deno recomendam o SDK como testado, e o de Bun como "não testado"; o SDK do Sentry fica como alternativa nas notas. O guia "No SDK" manda `timestamp` em ISO, coberto por `test/ingestion-envelope-dsn.test.ts`. O SDK é publicado no npm e no JSR pelo dono.
- **Depois do piloto:** se as stacks do Workers vierem só como `index.js:linha`, o próximo trabalho é a resolução de source maps no servidor. É o mesmo trabalho de que o Expo precisa (roadmap do lab, item 1).

## Piloto e adoção

- **Piloto:** a API do Tem Horário (Worker com Hono). O SDK entra no lugar do `EnvelopeErrorReporter`.
- **Fase opcional:** o fork Cloudflare do Kaneo, no lugar do stub vazio do `@sentry/node`.
