# Plano: source maps aplicados no servidor (WM5)

Fase 5 do [`plano-sdk-web-mobile.md`](https://github.com/didisouzacosta/sentinel-js/blob/main/docs/plano-sdk-web-mobile.md) (decisão W8, critério C5; D18 do plano do SDK JS). Kaneo: SMS-20 (WM5).

> **Estado:** decisões técnicas tomadas pelo agente em 07/12/2026, dentro da autonomia dada pelo dono ("me chame apenas caso exista algum ponto crítico"). Nenhuma muda dados já guardados nem custo. Etapas 1–4 feitas (a 4 contra um Sentinel local: o exemplo React em build de produção e um Worker do wrangler); falta conferir o Workers em produção.

## Problema

O Sentinel guarda source maps por release (`source_maps` no SQLite do `ProjectState`, até 5 MB cada, 200 por projeto), mas só o painel os aplica (`packages/dashboard/src/lib/sourcemap-resolver.ts`, no navegador de quem abre o issue). Por isso:

- o **agrupamento** usa os quadros minificados: o mesmo erro vira issues diferentes a cada build, porque linha e coluna mudam;
- o **MCP**, o **Slack**, o **Kaneo**, o **webhook** e a **exportação** mostram `index-3f9a.js:1:48213`;
- no **Workers**, a pilha chega como `index.js:linha` (D18), e o painel só resolve se alguém abrir o issue.

## Decisões

| # | Decisão |
|---|---|
| S1 | **Na ingestão, dentro do `ProjectState`, antes do fingerprint.** Os mapas já moram no SQLite do mesmo objeto, então não há rede nem fila: o evento é guardado já resolvido, e o agrupamento usa o código original. O caminho nativo (fila + Symbolicator) continua só para dSYM/ProGuard. |
| S2 | **Biblioteca:** `@jridgewell/trace-mapping`, a mesma do painel (sem dependências, roda no Workers). Os mapas analisados ficam num cache em memória do objeto (LRU por tamanho, até 32 MB de texto), porque cada análise custa CPU; um upload ou delete limpa a entrada. |
| S3 | **Como um quadro acha o mapa** (`release` do evento + arquivo do quadro, sem query e fragmento), na ordem: o `file_url` exato; `~/` + o caminho da URL (convenção do Sentry, vale para qualquer host); para quadros que não são URL, o nome com e sem barra e, por último, só o nome do arquivo (Workers: `index.js` em produção, `~/app/dist/index.js` no `wrangler dev`). Sem `release`, nada é aplicado. |
| S4 | **O que muda no quadro:** `filename`/`abs_path` = fonte original, `lineno`/`colno` originais, `function` = nome do mapa quando houver, `in_app = false` para fontes em `node_modules`, e `pre_context`/`context_line`/`post_context` a partir do `sourcesContent` (linhas cortadas em 200 caracteres). A pilha recebida fica em `raw_stacktrace`, como no nativo; o painel já mostra "Symbolicated / Raw". |
| S5 | **Tag `sourcemaps`:** `applied` (todos os quadros com mapa resolvidos), `partial` (alguns), `missing` (nenhum resolvido, ou um quadro cujo nome de arquivo bate com um mapa guardado sob outra URL: em geral um `fileUrl` errado). Sem tag quando o release não tem mapas ou quando nenhum arquivo da pilha tem a ver com eles (um erro de servidor num release que também tem mapas do browser), para não marcar todo evento de Node. |
| S6 | **Reprocessar no upload:** um mapa novo (ou substituído) reaplica, no mesmo pedido e numa transação, até 100 eventos recentes daquele release, no lugar, sem trocar de issue (igual ao reprocessamento nativo), e atualiza as tags e o culprit do issue. Como o fingerprint resolvido difere do minificado, entra um redirecionamento (`fingerprint_redirects`) do fingerprint resolvido para o issue existente quando nenhum issue o tem ainda: os eventos novos do mesmo erro continuam caindo nesse issue. |
| S7 | **Envio sem `sentry-cli`:** `/api/projects/*` fica atrás do Cloudflare Access num deploy protegido, então o CI usa uma rota nova no namespace `/api/0` (que só pede o token): `POST /api/0/projects/{org}/{slug}/sourcemaps/` com token `wst_` de escopo `write`, corpo = o próprio mapa e `release`/`fileUrl` na query (`curl --data-binary @app.js.map`), ou o corpo JSON da rota do painel; `GET` lista. O MCP ganha `upload_source_map` e `list_source_maps`. Os guias Browser, React, Astro e Workers ganham o passo com `curl` e `$SENTINEL_AUTH_TOKEN`. |
| S8 | **Painel:** um evento já resolvido no servidor não passa pelo resolvedor do navegador (ele continua para os eventos antigos). |
| S9 | **Limites:** 5 MB por mapa (a rota do CI lê no máximo 12 MiB do corpo) e 200 por projeto; como o CI envia a cada release, o upload de um dono ou admin numa cota cheia apaga os releases mais antigos inteiros (um release pela metade é pior que nenhum), e o de um membro recebe `quota_exceeded`, porque membros não apagam mapas. Até 250 quadros por evento; o cache conta a memória estimada (texto × 7, até 48 MB, medido num mapa do Vite), porque o objeto tem 128 MB; o reprocessamento lê no máximo 20 M caracteres de eventos e só os que citam o arquivo enviado. Um mapa que não analisa fica marcado como inválido no cache e o evento segue sem ele. Nada disso pode recusar um evento: na dúvida, ele é guardado como chegou. O SQLite do Durable Object recusa qualquer valor acima de 2 MB, então cada mapa fica em pedaços de 500 mil unidades UTF-16 (`source_map_chunks`, sem partir um par substituto; WM6, ao enviar um mapa do Hermes de 4 MB); linhas antigas continuam lidas da coluna `content`. |

## Fora desta fase

- **Debug IDs** (`//# debugId=` e `debug_meta` do tipo `sourcemap`): exigem mudança no SDK; ficam para depois, se o casamento por URL der problema.
- **Hermes** (WM6): o React Native gera um mapa composto (Metro + Hermes) no formato padrão, que passa pelo mesmo caminho. O formato da pilha do Hermes entra na WM6.
- **Alertas já enviados:** Slack, Kaneo e webhook de eventos que chegaram antes do mapa ficam com os quadros minificados; o evento e o issue são corrigidos no lugar.
- **Reagrupar issues antigos:** os eventos reprocessados ficam no issue onde estavam (S6), e dois issues minificados do mesmo erro, de builds diferentes, não são unidos sozinhos (o merge do painel faz isso).

## Critério (C5 completo)

1. Um evento de um bundle minificado, com o mapa enviado, é guardado com arquivo, linha, função e contexto originais, e com a pilha recebida em `raw_stacktrace`.
2. Dois builds com posições minificadas diferentes, mesmo código original, caem no mesmo issue.
3. `get_event` do MCP, o Slack e a exportação mostram o arquivo original.
4. Enviar o mapa depois do erro resolve os eventos recentes do release.
5. Workers: um erro do `examples/worker` (bundle do wrangler) com o mapa enviado mostra o arquivo `.ts` original.
6. Um mapa inválido, enorme ou ausente nunca derruba nem recusa a ingestão.

## Etapas

1. `lib/sourcemap-apply.ts` (casamento, resolução, contexto, tag) com testes de unidade sobre um bundle de fixture gerado com esbuild.
2. `ProjectState`: aplicar antes do fingerprint, cache, reprocessar no upload; testes de ingestão e agrupamento.
3. MCP `upload_source_map`; painel (S8); guias e README.
4. Verificação ponta a ponta: o exemplo do browser e o do Workers contra um Sentinel local, e depois produção.
5. Revisões (Manager, `/code-review`, segurança), PR, deploy.
