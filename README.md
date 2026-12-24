# Leilão de Natal

Mini leilão com dinheiro de mentirinha, feito para funcionar com internet ruim.

## Modos

- **Lance pelo celular:** cada um dá o lance no próprio celular.
- **Narrador marca:** o pessoal fala o lance e o narrador marca no site. Continua funcionando se a internet dele cair.
- **Envelope fechado:** cada um manda um valor secreto, o narrador abre todos e o maior leva. Empate vai a sorteio.

## Como funciona

- `public/`: o site, em JavaScript puro e sem etapa de build. O `sw.js` guarda tudo no aparelho.
- `public/core.js`: as regras do leilão, usadas pelo servidor e pelo narrador sem internet.
- `src/worker.js`: servidor (Cloudflare Workers + Durable Objects, plano gratuito). Leilões parados são apagados em cerca de 14 dias.

```
npm install
npm run dev      # testar no computador
npm test         # testar as regras
npm run deploy   # publicar
```
