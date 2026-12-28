import { STRINGS } from './i18n.js';
import { pages } from './pages.js';

let lang = read('lang') === 'en' ? 'en' : 'ar';
function read(k) { try { return localStorage.getItem(k); } catch { return null; } }
function write(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } }

export const t = (k) => STRINGS[k]?.[lang === 'en' ? 1 : 0] ?? k;
export const fmtDate = (d) => (d ? new Date(d).toLocaleString(lang === 'en' ? 'en-GB' : 'ar-SA-u-ca-gregory-nu-latn') : '—');

/** DOM builder. Text is always inserted as text nodes, so user content can never become HTML. */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.dataset.value = v;
    else if (k in el && typeof v === 'boolean') el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false).map((c) => (c instanceof Node ? c : document.createTextNode(String(c)))));
  if (props?.value !== undefined && props.value !== null) el.value = props.value;
  return el;
}

export function toast(text, error) {
  const el = h('div', { class: error ? 'err' : '' }, text);
  document.getElementById('toast').replaceChildren(el);
  setTimeout(() => el.remove(), 4000);
}

export async function api(path, method = 'GET', body) {
  const res = await fetch(`/api${path}`, {
    method, headers: { 'X-Requested-With': 'ma-control', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    // Re-render only when a live session expired; signed-out visitors must not loop.
    if (res.status === 401 && me) { me = null; setTimeout(render, 0); }
    throw new Error(data?.error?.[lang] ?? res.statusText);
  }
  return data;
}

/** Button that disables itself while running and reports the outcome. */
export function btn(label, fn, { cls = '', confirm = false, ok = 'done', reload = true } = {}) {
  return h('button', {
    type: 'button', class: cls,
    onclick: async (e) => {
      if (confirm && !window.confirm(t('confirm'))) return;
      const b = e.currentTarget;
      b.disabled = true;
      try {
        await fn();
        if (ok) toast(t(ok));
        if (reload) await render();
      } catch (err) { toast(err.message, true); } finally { b.disabled = false; }
    },
  }, label);
}

let me = null;
let renderSeq = 0;
let navOpen = false;

function setLang(next) {
  lang = next;
  write('lang', lang);
  render();
}
const langButton = () => h('button', { class: 'ghost sm', id: 'lang', onclick: () => setLang(lang === 'ar' ? 'en' : 'ar') }, lang === 'ar' ? 'EN' : 'ع');
const brand = () => h('a', { class: 'brand', href: '#/' }, h('b', {}, 'MA'), ' CONTROL CENTER');

async function render() {
  const seq = ++renderSeq;
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  const root = document.getElementById('app');
  if (!me) {
    try { me = await api('/me'); } catch { me = null; }
    if (seq !== renderSeq) return;
  }
  if (!me) {
    root.replaceChildren(h('div', { class: 'center' }, h('div', { class: 'card' },
      h('h1', {}, brand()), h('p', { class: 'muted' }, t('tagline')), h('br'),
      location.search.includes('error=login') && h('p', { class: 'tag bad' }, t('loginFailed')), h('br'),
      h('a', { class: 'btn', href: '/auth/login' }, t('signIn')), h('br'), h('br'), langButton())));
    return;
  }

  const [, guildId, page = 'overview'] = location.hash.match(/^#\/g\/(\d+)(?:\/(\w+))?/) ?? [];
  const top = h('header', { class: 'top' },
    guildId && h('button', { class: 'ghost sm menu', 'aria-label': 'menu', onclick: () => { navOpen = !navOpen; document.querySelector('nav').classList.toggle('open', navOpen); } }, '☰'),
    brand(), h('span', { class: 'grow' }), h('span', { class: 'muted hide-sm' }, me.user.username), langButton(),
    btn(t('logout'), async () => { await api('/logout', 'POST'); me = null; location.hash = ''; }, { cls: 'ghost sm', ok: null }));

  if (!guildId) {
    root.replaceChildren(top, h('main', {}, h('h1', {}, t('servers')),
      me.guilds.length ? h('div', { class: 'grid' }, me.guilds.map((g) => h('div', { class: 'card' },
        h('div', { class: 'guild' }, g.icon ? h('img', { src: `https://cdn.discordapp.com/icons/${g.id}/${g.icon}.png?size=64`, alt: '' }) : h('span', { class: 'icon' }, g.name.slice(0, 2)), h('b', {}, g.name)),
        h('br'), g.botPresent ? h('a', { class: 'btn', href: `#/g/${g.id}` }, t('manage')) : h('a', { class: 'btn', href: `${me.invite}&guild_id=${g.id}`, target: '_blank', rel: 'noopener' }, t('invite')))))
        : h('p', { class: 'muted' }, t('noServers'))));
    return;
  }

  const current = Object.hasOwn(pages, page) ? page : 'overview';
  const main = h('main', {}, h('h1', {}, t(current)), h('p', { class: 'muted' }, t('loading')));
  root.replaceChildren(top, h('div', { class: 'layout' },
    h('nav', { class: navOpen ? 'open' : '' }, Object.keys(pages).map((p) => h('a', { href: `#/g/${guildId}/${p}`, class: p === current ? 'on' : '' }, t(p)))),
    main));
  const base = `/guilds/${guildId}`;
  const call = (path, method, body) => api(base + path, method, body);
  try {
    const meta = await call('/meta');
    const content = await pages[current]({ call, meta });
    if (seq !== renderSeq) return;
    main.replaceChildren(h('h1', {}, `${t(current)} — ${meta.name}`), ...[content].flat());
    main.dataset.ready = current;
  } catch (e) {
    if (seq !== renderSeq) return;
    main.replaceChildren(h('h1', {}, t(current)), h('div', { class: 'card' }, h('p', { class: 'tag bad' }, e.message)));
    main.dataset.ready = 'error';
  }
}

window.addEventListener('hashchange', () => { navOpen = false; render(); });
render();
