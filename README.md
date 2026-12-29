# [プロジェクト名]

<!-- TODO: アプリのテンプレートなので書き換える -->

[このアプリの概要説明を書く]

## テンプレートから引き継いだ設定

Dependabot と外部スキル（`scripts/install-skills.sh`）はテンプレート本体の運用向けの設定です。扱いと、
アプリを作るときの置換箇所・削除対象は `.agents/skills/template-maintenance/SKILL.md` に
まとめてあります。アプリではその skill ごと削除して、この節も消してください。

## Tech Stack

| カテゴリ       | 技術                                                                                    |
| -------------- | --------------------------------------------------------------------------------------- |
| フロントエンド | React 19, TypeScript, shadcn/ui（base UI）, Tailwind CSS v4                             |
| ルーティング   | TanStack Router（file-based routing）                                                   |
| フォーム       | TanStack Form                                                                           |
| データ取得     | TanStack Query                                                                          |
| バックエンド   | Hono 5（Workers 上で動作）, zod, @hono/zod-validator                                    |
| ビルドツール   | Vite 8, @cloudflare/vite-plugin, @tanstack/router-plugin                                |
| デプロイ       | Cloudflare CLI (`cf`), Cloudflare Workers                                               |
| Lint / Format  | oxlint, oxfmt, steiger（FSD 構造）, dependency-cruiser（依存の向き）                    |
| UI カタログ    | Storybook 10（@storybook/tanstack-react）, MSW                                          |
| テスト         | Vitest, @cloudflare/vitest-plugin, @storybook/addon-vitest（browser mode / Playwright） |
| Git hooks      | lefthook                                                                                |
| パッケージ管理 | pnpm                                                                                    |
| バージョン管理 | mise（pnpm など）, `.node-version`（Node）                                              |

## オプション構成（add-on）

**データベースと認証は既定では含まれていない。** 要らないアプリがあるため main は最小構成に保ち、
必要なアプリでだけ add-on として追加する。手順と貼り付け用の実ファイルは
`.agents/skills/<name>/` にまとまっているので、エージェントに skill を適用させる。

| 追加したいもの              | skill             | 前提                    |
| --------------------------- | ----------------- | ----------------------- |
| Cloudflare D1 + Drizzle ORM | `add-d1-drizzle`  | なし                    |
| Better Auth（GitHub OAuth） | `add-better-auth` | `add-d1-drizzle` 適用済 |

これらの手順が実態とズレないよう、適用しきった状態を `example/*` ブランチで維持している
（直接 merge して使うものではない）。同期の手順は `template-maintenance` skill を参照。

## ディレクトリ構造

```
.
├── .storybook/            # Storybook 設定（main.ts / preview.tsx）
├── .agents/skills/        # skill（外部スキルは scripts/install-skills.sh で復元。.claude/skills はここへの symlink）
├── src/
│   ├── worker/            # Hono Worker（API routes）
│   │   ├── index.ts       # Workers entrypoint（cloudflare.config.ts の worker.entrypoint）
│   │   ├── routes/        # Hono route（method chain）
│   │   └── repositories/  # データアクセス（add-d1-drizzle 適用後）
│   ├── react-app/         # React SPA（Feature-Sliced Design）
│   │   ├── main.tsx
│   │   ├── app/           # provider / router 初期化、layouts
│   │   ├── routes/        # TanStack Router file-based routes（薄い route 定義）
│   │   ├── pages/         # 画面本体（URL セグメント単位のスライス）
│   │   └── shared/        # ui（shadcn/ui）, lib（cn, msw-hono）, api（hc クライアント）
│   └── shared/            # worker / react-app 共通コード
│       └── schemas/       # zod スキーマ
├── public/                # 静的アセット
├── .cloudflare/           # Build Output（output/v1）と生成型（types/index.d.ts）（gitignore）
├── docs/                  # ドキュメント
├── cloudflare.config.ts   # Cloudflare Workers 設定
├── vite.config.ts
├── vitest.config.ts       # unit / worker / storybook の 3 プロジェクト構成
├── steiger.config.ts      # FSD の構造 lint
├── .dependency-cruiser.mjs # レイヤー間の import 方向の lint
├── tsconfig.*.json
├── .node-version          # Node のバージョン（Workers Builds もこれを読む）
└── mise.toml              # ツールバージョン管理（pnpm など）
```

story（`*.stories.tsx`）と MSW モック（`*.mock.ts`）は対象ファイルの隣に置く。
`src/react-app/` のレイヤー構成の詳細は `.agents/skills/fsd/SKILL.md` を参照。

レイヤーをまたぐ import の向き（`shared` → `worker` 禁止、`react-app` → `worker` は
`import type` のみ、など）は `.dependency-cruiser.mjs` に規約（理由は `comment`）として書かれており、
`pnpm lint` で検査される。概要は `AGENTS.md` の「依存の向き」を参照。

## よく使うコマンド

```bash
# 環境セットアップ
mise install          # .node-version（Node）と mise.toml（pnpm など）の版を揃える
mise run setup        # pnpm install + 型生成 + 外部スキル復元 + Playwright + lefthook install

# 開発
pnpm dev              # 開発サーバー起動（localhost:5173）

# ビルド & デプロイ
pnpm build            # プロダクションビルド
pnpm preview          # ビルドしたものをローカルプレビュー
pnpm run deploy       # ビルドして Cloudflare Workers にデプロイ (run が必要)
pnpm check            # 型チェック + ビルド + dry-run

# Lint / Format
pnpm lint             # lint チェック（oxlint + steiger + dependency-cruiser）
pnpm lint:fix         # lint 自動修正
pnpm lint:deps        # レイヤーをまたぐ import の向きだけを検査
pnpm deps:graph       # 依存グラフを dot 形式で出力
pnpm fmt              # フォーマット
pnpm fmt:check        # フォーマットチェック

# テスト / Storybook
pnpm test             # vitest run（unit + worker テスト + storybook interaction test）
pnpm test:watch       # vitest watch
pnpm storybook        # Storybook UI（localhost:6006）
pnpm build-storybook  # Storybook の静的ビルド

# その他
pnpm cf-typegen                                         # Cloudflare の型定義（.cloudflare/types）を再生成
pnpm exec cf observability tail --worker <worker-name>  # Workers のリアルタイムログ
```

## テスト

`pnpm test` は vitest の 3 プロジェクトをまとめて実行する。テストは置き場所で振り分けられる。

| プロジェクト | 対象                                                    | 実行環境                                       |
| ------------ | ------------------------------------------------------- | ---------------------------------------------- |
| unit         | `src/react-app/**/*.test.ts`、`src/shared/**/*.test.ts` | Node（workerd を使わない）                     |
| worker       | `src/worker/**/*.test.ts`                               | `@cloudflare/vitest-plugin`（Workers runtime） |
| storybook    | `src/react-app/**/*.stories.tsx`                        | vitest browser mode（Playwright / chromium）   |

`pnpm exec vitest run --project unit|worker|storybook` で 1 つだけ流せる。

書き分けの方針:

- **UI（コンポーネント・ページ）** — 専用のテストファイルを作らず、**story の `play` 関数がそのまま
  interaction test** になる（[Storybook: Interaction testing](https://storybook.js.org/docs/writing-tests/interaction-testing)）。
  API は MSW でモックし、ハンドラは `src/react-app/shared/lib/msw-hono.ts` の `createHandler` で
  Hono の `AppType` から型付けして書く
- **util 関数・複雑な計算ロジック** — 対象の隣に `*.test.ts` を置いて直接テストする。unit プロジェクト
  （Node）で流れるので速いが、`document` / `window` は使えない（DOM が要るものは story にする）。
  `describe` / `it` / `expect` は `vitest` から import する
- **Hono route** — `src/worker/**/*.test.ts`（workerd。`cloudflare:test` の `env` が使える）

書き方の指針は `.agents/skills/storybook-testing/SKILL.md` にまとめてある。
