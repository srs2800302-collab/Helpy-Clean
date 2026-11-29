import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'HELPY_');
  const target = env.HELPY_BACKEND_URL || 'http://127.0.0.1:3000';
  if (!/^https?:\/\//.test(target)) throw new Error('Invalid HELPY_BACKEND_URL');
  const proxy = { '/api': { target, changeOrigin: true } };
  const previewHeaders = (server: { middlewares: { use: (handler: (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, next: () => void) => void) => void } }): void => { server.middlewares.use((req, res, next) => {
    if (req.url?.startsWith('/preview/')) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
      res.setHeader('Cache-Control', /^\/preview\/[a-f0-9]{16}\//.test(req.url) ? 'public, max-age=31536000, immutable' : 'no-store');
      const origin = `http://${req.headers.host}`;
      const version = /^\/preview\/([a-f0-9]{16})\//.exec(req.url)?.[1];
      if (version) res.setHeader('Content-Security-Policy', `default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' ${origin}/preview/${version}/; style-src 'unsafe-inline'; connect-src ${origin}/preview/${version}/; font-src ${origin}/preview/${version}/ data:; img-src ${origin}/preview/${version}/ data: blob:; worker-src blob:; frame-ancestors 'self'; base-uri ${origin}/preview/${version}/`);
    }
    next();
  }); };
  return { server: { proxy }, preview: { proxy }, plugins: [{ name: 'isolated-flutter-preview-headers', configureServer: previewHeaders, configurePreviewServer: previewHeaders }] };
});
