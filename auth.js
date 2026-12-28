import { randomBytes, createHash } from 'node:crypto';
import { q } from '../db.js';
import { AppError, log } from '../errors.js';

const DAY = 86400_000;
const hash = (v) => createHash('sha256').update(v).digest('hex');
export const cookies = (req) => Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((c) => c.length === 2));

export function createAuth({ db, config }) {
  const redirectUri = `${config.baseUrl}/auth/callback`;
  const cookie = (name, value, maxAge) => `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${config.secureCookies ? '; Secure' : ''}`;

  async function discord(path, options) {
    const res = await fetch(`${config.discordApi}${path}`, { ...options, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`Discord OAuth ${path} -> ${res.status}`);
    return res.json();
  }

  function login(req, res) {
    const state = randomBytes(24).toString('hex');
    const params = new URLSearchParams({ client_id: config.clientId, redirect_uri: redirectUri, response_type: 'code', scope: 'identify guilds', state });
    res.setHeader('Set-Cookie', cookie('oauth_state', state, 600));
    // The consent page lives on the website, not under /api.
    res.redirect(`${config.discordApi.replace(/\/api$/, '')}/oauth2/authorize?${params}`);
  }

  async function callback(req, res) {
    const { code, state } = req.query;
    if (!code || !state || state !== cookies(req).oauth_state) return res.redirect('/?error=login');
    try {
      const token = await discord('/oauth2/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret, grant_type: 'authorization_code', code: String(code), redirect_uri: redirectUri }),
      });
      const headers = { Authorization: `Bearer ${token.access_token}` };
      const [user, guilds] = await Promise.all([discord('/users/@me', { headers }), discord('/users/@me/guilds', { headers })]);
      const manageable = guilds.filter((g) => g.owner || (BigInt(g.permissions) & 0x28n) !== 0n) // Administrator | ManageGuild
        .map(({ id, name, icon, owner }) => ({ id, name, icon, owner }));
      const sid = randomBytes(32).toString('base64url');
      await q(db.from('sessions').delete().lt('expires_at', new Date().toISOString()));
      // The Discord access token is used once and never stored.
      await q(db.from('sessions').insert({ id: hash(sid), user_id: user.id, username: user.global_name || user.username, avatar: user.avatar, guilds: manageable, expires_at: new Date(Date.now() + 7 * DAY).toISOString() }));
      res.setHeader('Set-Cookie', [cookie('sid', sid, 7 * 86400), cookie('oauth_state', '', 0)]);
      res.redirect('/');
    } catch (e) {
      log.error('oauth', e);
      res.redirect('/?error=login');
    }
  }

  async function session(req) {
    const sid = cookies(req).sid;
    if (!sid) return null;
    return q(db.from('sessions').select('*').eq('id', hash(sid)).gt('expires_at', new Date().toISOString()).maybeSingle());
  }

  async function logout(req, res) {
    const sid = cookies(req).sid;
    if (sid) await q(db.from('sessions').delete().eq('id', hash(sid)));
    res.setHeader('Set-Cookie', cookie('sid', '', 0));
    res.json({ ok: true });
  }

  const requireLogin = async (req, _res, next) => {
    try {
      req.session = await session(req);
      if (!req.session) throw new AppError('سجّل الدخول أولاً.', 'Please sign in.', 401);
      next();
    } catch (e) { next(e); }
  };

  return { login, callback, logout, requireLogin };
}
