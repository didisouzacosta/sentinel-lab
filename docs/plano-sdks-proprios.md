# Plano: só SDKs próprios no Sentinel

O plano completo fica no repositório do SDK: [`didisouzacosta/sentinel-js` → `docs/plano-sdk-web-mobile.md`](https://github.com/didisouzacosta/sentinel-js/blob/main/docs/plano-sdk-web-mobile.md). Pedido do dono em 07/12/2026: o Sentinel fica só com SDKs que nós mantemos.

## O que muda neste repositório

- **Fase 1, remoção (feita em 07/12/2026):**
  - saem do catálogo (`lib/platforms.ts`, painel Connect, MCP `list_platforms`/`get_setup_guide` e README) PHP, Python, Android e "Outros";
  - saem as notas "prefere o SDK do Sentry?" dos guias de Node, Deno, Workers e Bun;
  - saem os testes de laboratório `lab/node-test.mjs`, `lab/php` e `lab/native-test.mjs`. O `lab/web` (`@sentry/browser`) fica até a fase 2, porque é o que verifica o guia Browser enquanto ele usa o SDK do Sentry;
  - o exemplo do template (`template/example-error-sender`) passa para o Sentinel JS;
  - a seção "Service Binding with RPC" do README deixa de usar o `@sentry/cloudflare`: o worker monta o envelope e chama o `captureEnvelope` (o Sentinel JS só envia por HTTP). Um teste novo, `test/rpc-capture-envelope.test.ts`, usa esse formato.
- **Projetos antigos:** um projeto cuja plataforma saiu do catálogo abre o guia "No SDK (envelope)".
- **Ingestão:** continua aceitando o envelope de qualquer cliente, então um app que já usa um SDK do Sentry continua enviando, sem guia. O teste `test/lab-sdk-compat.test.ts` fica.
- **Fase 2, browser (07/12/2026):**
  - o guia Browser passa para o `@didisouzacosta/sentinel/browser` (Sentinel JS 0.2.0), com CSP, source maps e consentimento;
  - o teste novo `test/sentinel-js-browser-contract.test.ts` prova que a ingestão aceita o envelope do browser como `text/plain`, com só o DSN no cabeçalho do envelope;
  - sai o `lab/web` (`@sentry/browser`), com o `lab/package.json`.
- **Fase 3, Astro (07/12/2026):**
  - o guia Astro passa para o `@didisouzacosta/sentinel/astro` (Sentinel JS 0.2.1): a integração põe o SDK nas páginas, e o `sentinelMiddleware` captura os erros das rotas de servidor, inclusive os de componentes durante o streaming, e manda pelo `waitUntil` no Cloudflare;
  - nenhum guia usa mais um SDK do Sentry (C6);
  - o piloto é o site do Tem Horário, que troca o `reportError` caseiro pelo `/astro`.
- **Fase 4, React (07/12/2026):**
  - guia novo React (`javascript-react`), com o `@didisouzacosta/sentinel/react` (Sentinel JS 0.3.0): o `rootErrorHandlers()` nas opções do `createRoot` do React 19 e o `<ErrorBoundary>` (React 18 e 19);
  - projetos `javascript-react*` abrem esse guia; `react-native` continua no "No SDK" até a fase 6;
  - a página do issue mostra a pilha de componentes (`contexts.react.componentStack`) num cartão abaixo do stack trace;
  - as fixtures de contrato do Sentinel JS passam para a 0.3.0 (só a versão muda).
- **Fase 6:** entra o guia novo de React Native.
- **Fase 5, source maps no servidor (07/12/2026):**
  - o `ProjectState` aplica os source maps na ingestão, antes do fingerprint ([`plano-source-maps-servidor.md`](plano-source-maps-servidor.md)): o evento é guardado com arquivo, linha, função e contexto originais, e o agrupamento usa o código original;
  - upload sem `sentry-cli`: `POST /api/0/projects/{org}/{slug}/sourcemaps/` (token `write`, corpo = o mapa) e as ferramentas MCP `upload_source_map` e `list_source_maps`; os guias Browser, React, Astro e Workers ganham o passo com `curl`;
  - o Workers (D18) passa a mostrar os arquivos `.ts` originais.
- **Ficam por enquanto (confirmado pelo dono em 07/12/2026):** o `sentry-cli` para dSYMs, o Symbolicator e a API `/api/0`, porque não são SDKs. O envio de mapas ProGuard fica sem guia até o SDK Android.
