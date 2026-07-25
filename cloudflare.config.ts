import { bindings, defineConfig } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'my-cloudflare-workers-template',
    // `with { type: 'cf-worker' }` で import すると `Env`（.cloudflare/types）経由で
    // `src/worker/index.ts` と循環参照になり Hono の型推論（AppType）が壊れるため文字列パスで指定する。
    // 文字列パスでも `worker.env` からの `Env` 型推論は効く。
    entrypoint: './src/worker/index.ts',
    compatibilityDate: '2026-08-04',
    compatibilityFlags: ['nodejs_compat'],
    observability: {
      enabled: true,
    },
    assets: {
      notFoundHandling: 'single-page-application',
      runWorkerFirst: ['/api/*'],
    },
    env: {
      DB: bindings.d1({
        name: 'my-cloudflare-workers-template-db',
        id: '00000000-0000-0000-0000-000000000000',
      }),
      // 秘密ではないので bindings.text() で置く。実際のデプロイ先のドメインに書き換える
      BETTER_AUTH_URL: bindings.text('https://my-cloudflare-workers-template.workers.dev'),
      BETTER_AUTH_SECRET: bindings.secret(),
      GITHUB_CLIENT_ID: bindings.secret(),
      GITHUB_CLIENT_SECRET: bindings.secret(),
    },
  },
});
