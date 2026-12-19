# Kaimono 同期リレー

家族のリストを同期するための小さな中継サーバー（Cloudflare Worker + Durable Object）です。
ntfy.sh が2026年12月から、他サイトのページからの送信を禁止したため、自前のものに替えました。

- アプリ側（`index.html`）は暗号化した文字列だけを送ります。中継は中身を読めません。
- 受け取った文字列に連番をつけて30日・3000件まで保存し、つないでいる全員に配ります。
- 接続できるのは `wrangler.jsonc` の `ALLOWED_ORIGINS` に書いたサイトのページだけです。
  アプリの置き場所を変えたら、ここも書き換えてください。
- 公開先: `wss://kaimono-relay.takstore.workers.dev`（`index.html` の `RELAY`）

## 公開のしかた

```
cd relay
npx wrangler deploy
```
