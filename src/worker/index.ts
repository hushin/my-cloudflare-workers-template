import { Hono } from 'hono';
import exampleTodoRoute from './routes/example-todo';

const app = new Hono<{ Bindings: Env }>()
  .basePath('/api')
  .get('/health', (c) => c.json({ status: 'ok' }))
  .route('/example-todo', exampleTodoRoute);

// runWorkerFirst: ['/api/*'] により /api/* だけが Worker に到達する
export default {
  fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      return app.fetch(request, env, ctx);
    }
    // runWorkerFirst の設定上ここには到達しないが防御的に 404 を返す
    return new Response(null, { status: 404 });
  },
} satisfies ExportedHandler<Env>;

export { app };
export type AppType = typeof app;
