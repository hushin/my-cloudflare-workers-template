# Hono RPC 型安全ガイド

## フロントエンド: Hono RPC レスポンスの型付け

Hono RPC クライアントでレスポンスを受け取る際、ローカルのインターフェースを定義して `as unknown as T` でキャストすると、`@typescript-eslint/no-unsafe-type-assertion` 違反になる。

代わりに `InferResponseType` を使い、Hono route のレスポンス型から直接型を導出する。

### レスポンスの取得: `parseResponse`

RPC 呼び出しの結果を受け取る際は、`hono/client` の `parseResponse` を使う。

```typescript
import { parseResponse } from 'hono/client';
import { client } from '@/react-app/shared/api';

// 2xx なら JSON をパースして成功時の型だけで返す。4xx / 5xx なら DetailedError を throw する
const items = await parseResponse(client.api.items.$get());
```

- `res.ok` が `false` のレスポンス（4xx / 5xx）で自動的に `DetailedError`（`statusCode` / `detail` を保持）を throw するため、TanStack Query の `queryFn` / `mutationFn` にそのまま渡せる
- 戻り値の型は成功ステータス（2xx）のペイロード型だけに自動で絞られる（404 などのエラーレスポンス型とのユニオンにならず、`as` による narrow も不要）

### 型だけ導出する: `InferResponseType`

コンポーネントの props や MSW モックなどで型だけを取り出したい場合は `InferResponseType` を使う。

```typescript
import type { InferResponseType } from 'hono/client';
import { client } from '@/react-app/shared/api';

// GET /api/items の 200 レスポンスの型を導出
type ItemsData = InferResponseType<typeof client.api.items.$get, 200>;
// 配列の要素型が必要な場合
type ItemData = ItemsData[number];
```

### 利点

- `eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion` が不要
- フロントエンドと Hono route で型定義が二重管理になるのを防ぐ
- route のレスポンス形状変更が型エラーとしてフロントエンドに伝播する
- `item.status` などの具体的なリテラル型がそのまま伝わる（ローカルI/Fで `string` に広がらない）

### 注意点

- route 内の `c.json()` が複数ある場合、`InferResponseType<T, 200>` の第2引数でステータスコードを指定して成功レスポンスだけ抽出する
- route が method chain（`.get().post()`）で定義されていても正しく動作する
- `parseResponse` を使わず `res.json()` を直接呼ぶ場合は、`if (!res.ok)` で分岐したうえでエラーレスポンスとのユニオンを絞る必要がある

## ルート mount 時のパスはリテラルで書く

`.route()` の第1引数に `string` 型の式（関数の戻り値やテンプレートリテラル）を渡すと、ルートパスの型が `${string}` になり、`client.api["items"]` のようなアクセスが**別のルートの型に解決される**ことがある。

```typescript
// NG: getApiPath の戻り値は string 型 → RPC 型解決が壊れる
.route(`/${getApiPath("items")}`, itemsRoute)

// OK: リテラルで書く
.route("/items", itemsRoute)
```

動的キー `client.api[apiPath]` でエンドポイントを切り替える代わりに、`switch` で各エンドポイントを明示的に呼び分けること。

## Worker: リクエストバリデーション

Worker のリクエストバリデーションでは、`isRecord()` による手動チェック + `as unknown as T` ではなく、`@hono/zod-validator` + zod スキーマを使う。

### 使い方

```typescript
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';

const postBodySchema = z.object({
  name: z.string(),
  status: z.string(),
  isPublic: z.boolean().optional(),
});

// zValidator をミドルウェアとして挿入
app.post('/', zValidator('json', postBodySchema), async (c) => {
  const body = c.req.valid('json');
  // body は zod スキーマから推論された型で型安全
  // typeof body = { name: string; status: string; isPublic?: boolean }
});
```

### 利点

- `as unknown as T` の unsafe アサーションが不要
- バリデーションルールと型定義が一元管理される
- zod の `.email()` / `.enum()` / `.refine()` などで詳細な検証が可能
- Hono RPC にリクエストボディの型が伝播し、フロントエンドの `hc` クライアントでも型安全に `$post()` を呼べる

### 既存パターンからの移行

#### Before

```typescript
let body: PostBody;
try {
  const raw = await c.req.json();
  if (!isRecord(raw) || typeof raw.name !== 'string') {
    return c.json({ error: '必須です' }, 400);
  }
  body = raw as unknown as PostBody;
} catch {
  return c.json({ error: 'リクエストボディが不正です' }, 400);
}
```

#### After

```typescript
const postBodySchema = z.object({
  name: z.string(),
  status: z.string(),
});

// handler に zValidator を追加し、c.req.valid("json") で受け取る
```

### 注意点

- Hono v5 では `c.req.json()` の戻り値型が `Promise<unknown>` になったため、手動パースより `zValidator` + `c.req.valid('json')` を使う方が型安全かつ簡潔
- Hono v5（`5.0.6`）+ zod v4 + `@hono/zod-validator@^0.9.1` の組み合わせで動作確認済み
- zod スキーマに `z.string().email()` などを使うと、バリデーションエラー時のレスポンスボディが自動生成される（`{ success: false, error: { issues: [...] } }` 形式）。フロントエンドでエラーメッセージを詳細に表示したい場合は対応が必要
