# Plano: source maps aplicados no servidor (WM5)

Fase 5 do [`plano-sdk-web-mobile.md`](https://github.com/didisouzacosta/sentinel-js/blob/main/docs/plano-sdk-web-mobile.md) (decisão W8, critério C5; D18 do plano do SDK JS). Kaneo: SMS-20 (WM5).

> **Estado:** decisões técnicas tomadas pelo agente em 07/12/2026, dentro da autonomia dada pelo dono ("me chame apenas caso exista algum ponto crítico"). Nenhuma muda dados já guardados nem custo.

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
| S3 | **Como um quadro acha o mapa** (`release` do evento + arquivo do quadro, sem query e fragmento), na ordem: o `file_url` exato; `~/` + o caminho da URL (convenção do Sentry, vale para qualquer host); o nome do arquivo sozinho quando o quadro não é URL (Workers: `index.js`). Sem `release`, nada é aplicado. |
| S4 | **O que muda no quadro:** `filename`/`abs_path` = fonte original, `lineno`/`colno` originais, `function` = nome do mapa quando houver, `in_app = false` para fontes em `node_modules`, e `pre_context`/`context_line`/`post_context` a partir do `sourcesContent` (linhas cortadas em 200 caracteres). A pilha recebida fica em `raw_stacktrace`, como no nativo; o painel já mostra "Symbolicated / Raw". |
| S5 | **Tag `sourcemaps`:** `applied` (todos os quadros com mapa resolvidos), `partial` (alguns), `missing` (o release tem mapas, mas nenhum para os arquivos da pilha: em geral um `fileUrl` errado). Sem mapas no release, sem tag, para não marcar todo evento de Node. |
| S6 | **Reprocessar no upload:** um mapa novo (ou substituído) reaplica, no mesmo pedido, até 100 eventos recentes daquele release que tenham quadros desse arquivo, no lugar, sem trocar de issue (igual ao reprocessamento nativo). Os eventos novos já agrupam pelo código original, então o issue minificado antigo para de crescer e um novo, estável, aparece. |
| S7 | **Envio sem `sentry-cli`:** a API que já existe (`POST /api/projects/{slug}/sourcemaps`, token `wst_` com escopo `write`) e uma ferramenta MCP nova, `upload_source_map`. Os guias Browser, React, Astro e Workers ganham o passo com `curl` e `$SENTINEL_AUTH_TOKEN`. |
| S8 | **Painel:** um evento já resolvido no servidor não passa pelo resolvedor do navegador (ele continua para os eventos antigos). |
| S9 | **Limites:** os de hoje (5 MB por mapa, 200 por projeto); até 250 quadros por evento; um mapa que não analisa fica marcado como inválido no cache e o evento segue sem ele. Nada disso pode recusar um evento: na dúvida, ele é guardado como chegou. |

## Fora desta fase

- **Debug IDs** (`//# debugId=` e `debug_meta` do tipo `sourcemap`): exigem mudança no SDK; ficam para depois, se o casamento por URL der problema.
- **Hermes** (WM6): o React Native gera um mapa composto (Metro + Hermes) no formato padrão, que passa pelo mesmo caminho. O formato da pilha do Hermes entra na WM6.
- **Reagrupar issues antigos:** os eventos reprocessados ficam no issue onde estavam.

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
