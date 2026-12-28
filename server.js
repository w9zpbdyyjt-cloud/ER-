import express from 'express';
import { fileURLToPath } from 'node:url';
import { createAuth } from './auth.js';
import { createApi } from './api.js';
import { toAppError, AppError } from '../errors.js';

export function createServer(services) {
  const app = express();
  app.disable('x-powered-by');
  // Behind a reverse proxy, this makes rate limiting see the real client address.
  if (services.config.trustProxy) app.set('trust proxy', 1);
  app.use((_req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; img-src 'self' https://cdn.discordapp.com data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY',
    });
    next();
  });

  // Small per-IP rate limit for login and API.
  const hits = new Map();
  setInterval(() => hits.clear(), 60_000).unref();
  app.use(['/api', '/auth'], (req, _res, next) => {
    const n = (hits.get(req.ip) || 0) + 1;
    hits.set(req.ip, n);
    next(n > 600 ? new AppError('طلبات كثيرة، انتظر قليلاً.', 'Too many requests.', 429) : undefined);
  });

  const auth = createAuth(services);
  app.get('/auth/login', auth.login);
  app.get('/auth/callback', auth.callback);
  app.get('/health', (_req, res) => res.json({ ok: true, bot: services.client.isReady() }));
  app.use('/api', createApi(services, auth));
  app.use(express.static(fileURLToPath(new URL('../../public', import.meta.url))));

  app.use((err, req, res, _next) => {
    const e = err.type === 'entity.parse.failed' ? new AppError('بيانات غير صالحة.', 'Invalid JSON.', 400) : toAppError(err);
    res.status(e.status).json({ error: { ar: e.ar, en: e.en } });
  });
  return app;
}
