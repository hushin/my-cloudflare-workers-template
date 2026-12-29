# [プロジェクト名]

<!-- TODO: アプリのテンプレートなので書き換える -->

[このアプリの概要説明]

Cloudflare Workers / Hono 5 / React 19 + Vite 8 / TanStack Router・Form・Query /
shadcn/ui（base UI）+ Tailwind v4 / zod / Vitest + Storybook 11 / oxlint + oxfmt

## 作業のルール

- パッケージマネージャは pnpm（Node 26 は `.node-version`、pnpm 12 は mise で固定）
- Node の版は `.node-version` にだけ書く（mise は `mise.toml` の `[settings]` で `.node-version` を読む。Cloudflare Workers Builds は `mise.toml` を読まないため）
- 変更が一区切りしたら `pnpm check` と `pnpm test` を通す。型チェックは oxlint が兼ねるので `pnpm check` で型エラーまで見える
- `.cloudflare/types/index.d.ts` は `cf` / Vite plugin の生成物（`.gitignore` 済み）。手で編集しない。型生成だけ走らせるなら `pnpm cf-typegen`
- GitHub Actions の action は `uses:` にタグで書き、実行される commit は `.github/workflows/actions.lock` で固定する。action を足したり変えたりしたら `gh actions-lock`（`gh extension install github/gh-actions-lock`）で lockfile を更新する。手で編集しない。Dependabot の更新 PR は lockfile も一緒に更新する
- コミットメッセージは Conventional Commits
- シークレットは `.dev.vars` / `pnpm exec cf workers secrets update`（コミットしない）。公開してよい設定は `cloudflare.config.ts` の `worker.env`（`bindings.text()` / `bindings.json()`）、シークレット宣言は `bindings.secret()`。ローカル開発だけで値を変えたい非秘匿設定は `defineConfig(({ mode }) => ...)` の `mode === 'development'` で切り替える
- 整形は oxfmt、lint の自動修正は `pnpm lint:fix` が行う（pre-commit の lefthook も同じものを走らせる）

## コマンド

```bash
pnpm check       # 検証: cf-typegen + lint（型チェック込み）+ fmt:check + cf build + deploy --prebuilt --dry-run
pnpm test        # 検証: vitest run（unit + worker + storybook）
pnpm lint        # lint だけ（oxlint + steiger + dependency-cruiser）
pnpm fmt         # 整形（oxfmt）。lint の自動修正は pnpm lint:fix
pnpm dev         # 開発サーバー（localhost:5173）
pnpm storybook   # Storybook（localhost:6006）
pnpm cf-typegen  # .cloudflare/types/index.d.ts を再生成
```

## 構造

```
src/
├── worker/            # Hono。entrypoint は index.ts（cloudflare.config.ts の worker.entrypoint）
│   └── routes/        # 機能ごとの route。index.ts に .route() でマウント
├── react-app/         # React SPA（Feature-Sliced Design。構造は steiger が検査）
│   ├── app/           # provider / router の初期化、layouts
│   ├── routes/        # TanStack Router の file-based route（薄い定義だけ）
│   ├── pages/         # 画面本体（URL セグメント単位のスライス）
│   └── shared/        # ui（shadcn/ui）/ lib / api（hc クライアント）
└── shared/            # worker と react-app の共通コード（zod スキーマなど）
```

- 新規 API route → `src/worker/routes/` に追加し、`src/worker/index.ts` に `.route()` でマウントする
- 新規ページ → `src/react-app/pages/<name>/ui/` に本体を書いて `src/react-app/routes/` に薄い route 定義を足す（詳細は `fsd` skill）
- `src/shared/` と `src/react-app/shared/` は別物。前者は worker と react-app が共有するスキーマ・型、後者は FSD の shared レイヤー

## 依存の向き

依存の向きは `.dependency-cruiser.mjs` が規約を持ち、`pnpm lint` が検査する。

- `src/react-app` から `src/worker` を import してよいのは `import type` だけ（Hono RPC の型）。値を import すると worker の実装がクライアントのバンドルに入る
- `src/shared` は worker / react-app の両方から読まれる土台なので、DTO と定数だけに保つ
- `src/worker/repositories` から `src/worker/routes` を参照しない（データアクセスが HTTP 層を知ってはいけない）

## テスト

`vitest.config.ts` は 3 つの project を持ち、テストの置き場所で振り分ける。`pnpm test` は 3 つをまとめて流す。

| project     | 何を流すか                                                                                  | どこで動くか                         |
| ----------- | ------------------------------------------------------------------------------------------- | ------------------------------------ |
| `unit`      | `src/react-app/**/*.test.ts`、`src/shared/**/*.test.ts`、`PURE_WORKER_TESTS` に列挙したもの | Node（workerd なしで速い）           |
| `worker`    | `src/worker/**/*.test.ts`（`PURE_WORKER_TESTS` を除く）                                     | workerd + migration 適用済みの D1    |
| `storybook` | `*.stories.tsx` の `play`                                                                   | Chromium（Playwright，browser mode） |

- UI（描画・操作・状態分岐）は `*.stories.tsx` の `play` で書く。UI のために `render()` する専用テストは作らない
- DOM に触らないロジックは対象の隣に `*.test.ts`。`src/worker/**` は中身が純粋でも既定では `worker`（workerd）で流す（worker のバンドル解決を実 runtime で確かめられるようにするため）。bindings も workerd も要らないと分かっているものだけ `vitest.config.ts` の `PURE_WORKER_TESTS` に列挙して `unit` に移す
- `unit` は Node なので `document` / `window` は無い（DOM が要るものは story にする）。`cloudflare:test`（`env` や D1）が使えるのは `worker` project だけ
- `unit` 側の `*.test.ts` は `import { describe, expect, it } from 'vitest'` を明示する（`tsconfig.app.json` に `vitest/globals` を入れていないため）。`worker` 側は globals でよい
- worker のテストは migration 適用済みの D1 を使う。テーブルを足したら `beforeEach` に `DELETE FROM <table>` を足す（詳細は `testing` skill）
- D1 はテストファイルごとに隔離されるので、ファイルは並列に流してよい。`maxWorkers` は 4 に固定してある（既定値は CPU 数依存で、2 vCPU の CI ランナーでは 1 = 完全に直列になるため）
- project を絞るなら `pnpm exec vitest run --project unit` / `--project worker` / `--project storybook`
- Storybook テストには Playwright の chromium が要る。無ければ `pnpm exec playwright install chromium`

## ハマりどころ

- Hono の method chain を切ると RPC の型が失われる。route 定義も `.route()` でのマウントも繋げたまま書く
- `src/react-app` 配下の `*.test.ts` は Node（`unit` project）で動く（`document` / `window` なし）。DOM が要るものは story にする
- `routeTree.gen.ts` は自動生成だがコミット対象。手で編集しない
- `cloudflare.config.ts` の `worker.entrypoint` は文字列パスで指定する（`with { type: 'cf-worker' }` で import すると `.cloudflare/types` 経由で `src/worker/index.ts` と循環参照になり、Hono の `AppType` 推論が壊れる）
- `cf`（`cloudflare.config.ts`）では `.dev.vars`（および `.env`）から Worker に読まれるのは `bindings.secret()` で宣言したキーだけ。`bindings.text()` / `bindings.json()` は `.dev.vars` で上書きされないため、ローカル専用の URL や開発用フラグは `defineConfig(({ mode }) => ...)` の `mode === 'development'` で切り替える（テストや `mode` 分岐で値を差し替える文字列 var はリテラル型に絞られないよう `bindings.text<string>(...)` を使う）

## DB・認証（add-on）

main は DB なし・認証なしの最小構成。必要になったら手で作らず skill を適用する。

- Cloudflare D1 + Drizzle ORM → `add-d1-drizzle` skill（`src/worker/db/` と `src/worker/repositories/` が増える）
- Better Auth（GitHub OAuth）→ `add-better-auth` skill（`add-d1-drizzle` の適用が前提）
- 適用済みかは `src/worker/db/` と `cloudflare.config.ts` の `bindings.d1(...)` の有無で分かる

## 外部スキル

外部リポジトリ由来の skill（`cloudflare`, `cf-cli`, `hono` など）は `scripts/install-skills.sh` に commit SHA で固定し、`gh skill` で `.agents/skills/` に復元する（`mise run setup` に含まれる。GitHub CLI v2.90.0 以上が必要）。

- 復元 / 更新 → `mise run skills:install` / `mise run skills:update`（更新後の SHA 差分を確認して commit する）
- 追加 / 削除 → `scripts/install-skills.sh` の配列を編集して `mise run skills:install`（削除時は `.agents/skills/<name>` も消す）。追加前に `gh skill preview <owner>/<repo> <name>` で中身を確認できる
- リポジトリが保守する skill を足したら、`.gitignore` の許可リストに `!/.agents/skills/<name>/` も足す

## 参照

- Hono RPC の型付け（`InferResponseType` / `zValidator`）→ `docs/hono-rpc-types.md`
- skill（`fsd` / `testing` / `storybook-testing` / `shadcn-ui` / `add-*` / `cloudflare` など）は description を見て、必要になったら読む
- テンプレート本体のメンテ（参照実装ブランチ、`skills:check`、Dependabot、アプリへの展開）→ `template-maintenance` skill
