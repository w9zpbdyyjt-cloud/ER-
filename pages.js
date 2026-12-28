import { h, t, btn, toast, fmtDate } from './app.js';

const card = (title, ...body) => h('section', { class: 'card' }, title && h('h2', {}, title), ...body);
const stat = (label, value) => h('div', { class: 'card stat' }, h('b', {}, value), h('span', {}, label));
const table = (heads, rows) => (rows.length
  ? h('div', { class: 'table' }, h('table', {}, h('thead', {}, h('tr', {}, heads.map((x) => h('th', {}, x)))), h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c) => h('td', {}, c)))))))
  : h('p', { class: 'muted' }, t('empty')));
const tag = (text, bad) => h('span', { class: bad ? 'tag bad' : 'tag' }, text);
const who = (names, id) => (id ? h('span', { title: id }, names[id] ?? id) : '—');

const textChannels = (meta) => meta.channels.filter((c) => c.type === 0 || c.type === 5).map((c) => [c.id, `#${c.name}`]);
const categories = (meta) => meta.channels.filter((c) => c.type === 4).map((c) => [c.id, c.name]);
const roleOptions = (meta) => meta.roles.filter((r) => !r.everyone && !r.managed).map((r) => [r.id, r.name]);

function select(name, options, value, { empty = false, multiple = false } = {}) {
  const el = h('select', { name, multiple }, empty && h('option', { value: '' }, '—'), options.map(([v, l]) => h('option', { value: v }, l)));
  if (multiple) for (const o of el.options) o.selected = (value ?? []).includes(o.value);
  else if (value !== undefined && value !== null) el.value = value;
  return el;
}

/** fields: [name, kind, value, options]. Returns the form and a getter for its values. */
function form(fields, submitLabel, onSubmit, opts = {}) {
  const getters = {};
  const rows = fields.map(([name, kind, value, options, label = t(name)]) => {
    let input;
    if (kind === 'bool') {
      input = h('input', { type: 'checkbox', name, checked: Boolean(value) });
      getters[name] = () => input.checked;
      return h('label', { class: 'check' }, input, label);
    }
    if (kind === 'select') { input = select(name, options, value, { empty: options.empty }); getters[name] = () => input.value; }
    else if (kind === 'multi') { input = select(name, options, value, { multiple: true }); getters[name] = () => [...input.selectedOptions].map((o) => o.value); label = `${label} ${t('multiHint')}`; }
    else if (kind === 'lines' || kind === 'area') {
      input = h('textarea', { name, value: kind === 'lines' ? (value ?? []).join('\n') : value ?? '' });
      getters[name] = () => (kind === 'lines' ? input.value.split('\n').map((s) => s.trim()).filter(Boolean) : input.value);
    } else {
      input = h('input', { name, type: kind, value: value ?? '' });
      getters[name] = () => (kind === 'number' && input.value !== '' ? Number(input.value) : input.value);
    }
    return h('label', { class: kind === 'lines' || kind === 'area' ? 'wide' : '' }, label, input);
  });
  const values = () => Object.fromEntries(Object.entries(getters).map(([k, g]) => [k, g()]));
  return h('form', { class: 'form', onsubmit: (e) => e.preventDefault() }, rows,
    h('div', { class: 'wide row' }, btn(submitLabel, () => onSubmit(values()), opts)));
}
const opt = (list) => Object.assign([...list], { empty: true });

/** Settings form for one section; field kinds come from the list below. */
function settingsCard(call, title, section, data, fields, extra) {
  return card(title, form(fields.map(([name, kind, options, label]) => [name, kind, data[section][name], options, label ?? t(name)]), t('save'),
    (v) => call(`/settings/${section}`, 'PUT', extra ? extra(v) : v), { ok: 'saved' }));
}

function modal(title, ...body) {
  const d = h('dialog', {}, h('h2', {}, title), ...body, h('br'), h('button', { class: 'ghost', onclick: () => d.close() }, t('close')));
  d.addEventListener('close', () => d.remove());
  document.body.append(d);
  d.showModal();
}

export const pages = {
  async overview({ call }) {
    const s = await call('/stats');
    return [
      h('div', { class: 'grid' }, stat(t('total'), s.total), stat(t('humans'), s.members), stat(t('bots'), s.bots), stat(t('channelsCount'), s.channels), stat(t('rolesCount'), s.roles),
        stat(t('text'), s.text), stat(t('voice'), s.voice), stat(t('category'), s.categories)),
      h('div', { class: 'grid' }, stat(t('openTickets'), s.openTickets), stat(t('pendingApps'), s.pendingApps), stat(t('activeWarnings'), s.warnings), stat(t('pendingSuggestions'), s.pendingSuggestions)),
    ];
  },

  async status({ call }) {
    const s = await call('/status');
    return [
      h('div', { class: 'grid' },
        stat(s.tag, s.online && s.guildAvailable ? `🟢 ${t('online')}` : `🔴 ${t('offline')}`), stat(t('ping'), s.ping < 0 ? '—' : `${s.ping} ms`),
        stat(t('uptime'), `${Math.floor(s.uptime / 3600)}h ${Math.floor((s.uptime % 3600) / 60)}m`), stat(t('database'), s.database.ok ? `${s.database.ms} ms` : `🔴 ${t('offline')}`),
        stat(t('memory'), `${s.memory} MB`), stat(t('highestRole'), s.highestRole)),
      card(t('permissions'), h('div', { class: 'row' }, s.permissions.map((p) => tag(`${p.ok ? '✓' : '✗'} ${p.name}`, !p.ok))), h('p', { class: 'muted' }, `${t('joined')}: ${fmtDate(s.joinedAt)}`)),
    ];
  },

  async members({ call, meta }) {
    const results = h('div', {});
    const search = h('input', { placeholder: t('search'), name: 'search' });
    const target = h('input', { name: 'userId', placeholder: t('memberId'), inputmode: 'numeric' });
    const reason = h('input', { name: 'reason' });
    const minutes = h('input', { name: 'minutes', type: 'number', min: 0 });
    const days = h('input', { name: 'deleteDays', type: 'number', min: 0, max: 7, value: 0 });
    const role = select('role', roleOptions(meta));
    const type = select('type', ['warning', 'spam', 'insult', 'advertising', 'rules', 'other'].map((v) => [v, t(`t_${v}`)]), 'warning');
    const points = h('input', { name: 'points', type: 'number', min: 1, max: 10, value: 1 });

    async function load() {
      const list = await call(`/members?q=${encodeURIComponent(search.value)}`);
      results.replaceChildren(table([t('name'), t('memberId'), t('roles'), ''], list.map((m) => [
        h('span', {}, m.name, m.bot && ' 🤖', m.mutedUntil && ' 🔇'), m.id,
        h('div', { class: 'row' }, m.roles.map((id) => tag(meta.roles.find((r) => r.id === id)?.name ?? id))),
        h('button', { class: 'sm ghost', onclick: () => { target.value = m.id; target.scrollIntoView({ behavior: 'smooth', block: 'center' }); } }, '⚙'),
      ])));
    }
    await load();
    const act = (action) => btn(t(action), () => call(`/moderation/${action}`, 'POST', { userId: target.value, reason: reason.value, minutes: Number(minutes.value || 0), deleteDays: Number(days.value || 0) }),
      { cls: ['ban', 'kick'].includes(action) ? 'danger' : '', confirm: ['ban', 'kick'].includes(action) });
    const field = (label, input) => h('label', {}, label, input);
    const bansBox = h('div', {});
    return [
      card(t('members'), h('div', { class: 'row' }, search, btn(t('search').split(' ')[0], load, { ok: null, reload: false })), results),
      card(t('actions'), h('div', { class: 'form' }, field(t('memberId'), target), field(t('reason'), reason), field(t('minutes'), minutes), field(t('deleteDays'), days),
        field(t('type'), type), field(t('points'), points), field(t('role'), role),
        h('div', { class: 'wide row' },
          btn(t('warn'), () => call('/warnings', 'POST', { userId: target.value, reason: reason.value, type: type.value, points: Number(points.value) })),
          ['mute', 'unmute', 'kick', 'ban', 'unban'].map(act),
          btn(t('giveRole'), () => call(`/members/${target.value || 0}/roles/${role.value}`, 'POST'), { cls: 'ghost' }),
          btn(t('takeRole'), () => call(`/members/${target.value || 0}/roles/${role.value}`, 'DELETE'), { cls: 'ghost' })))),
      card(t('bans'), btn(t('bans'), async () => {
        const list = await call('/bans');
        bansBox.replaceChildren(table([t('name'), t('memberId'), t('reason'), ''], list.map((b) => [b.name, b.id, b.reason ?? '—', btn(t('unban'), () => call('/moderation/unban', 'POST', { userId: b.id }), { cls: 'sm' })])));
      }, { cls: 'ghost', ok: null, reload: false }), bansBox),
    ];
  },

  async warnings({ call }) {
    const [{ rows, names }, settings] = await Promise.all([call('/warnings'), call('/settings')]);
    return [
      settingsCard(call, t('escalation'), 'moderation', settings, [['muteAt', 'number'], ['muteMinutes', 'number'], ['kickAt', 'number'], ['banAt', 'number']]),
      card(t('warnings'), table(['#', t('member'), t('type'), t('points'), t('reason'), t('by'), t('date'), t('state')], rows.map((w) => [
        w.id, who(names, w.user_id), t(`t_${w.type}`), w.points, w.reason, who(names, w.moderator_id), fmtDate(w.created_at),
        w.active ? btn(t('del'), () => call(`/warnings/${w.id}`, 'DELETE'), { cls: 'sm danger', confirm: true }) : tag(t('removed'), true),
      ]))),
    ];
  },

  async roles({ call, meta }) {
    const editor = (role) => {
      const data = role ?? { name: '', color: '#000000', hoist: false, mentionable: false, permissions: [] };
      const boxes = meta.permissionNames.map((p) => h('input', { type: 'checkbox', value: p, checked: data.permissions.includes(p) }));
      const name = h('input', { name: 'name', value: data.name });
      const color = h('input', { name: 'color', type: 'color', value: data.color });
      const hoist = h('input', { type: 'checkbox', checked: data.hoist });
      const mention = h('input', { type: 'checkbox', checked: data.mentionable });
      const body = () => ({ name: name.value, color: color.value, hoist: hoist.checked, mentionable: mention.checked, permissions: boxes.filter((b) => b.checked).map((b) => b.dataset.value) });
      return h('div', { class: 'form' },
        h('label', {}, t('name'), name), h('label', {}, t('color'), color), h('label', { class: 'check' }, hoist, t('hoist')), h('label', { class: 'check' }, mention, t('mentionable')),
        h('div', { class: 'wide' }, h('p', { class: 'muted' }, t('permissions')), h('div', { class: 'perms' }, meta.permissionNames.map((p, i) => h('label', {}, boxes[i], p)))),
        h('div', { class: 'wide row' }, btn(t('save'), async () => {
          await call(role ? `/roles/${role.id}` : '/roles', role ? 'PATCH' : 'POST', body());
          document.querySelector('dialog')?.close();
        }, { ok: 'saved' })));
    };
    return [
      card(t('newRole'), editor(null)),
      card(t('roles'), table([t('name'), t('count'), t('permissions'), ''], meta.roles.filter((r) => !r.everyone).map((r) => {
        const dot = h('b', {}, `● ${r.name}`);
        if (r.color !== '#000000') dot.style.color = r.color;
        return [dot, r.members, r.permissions.length, r.managed ? tag('managed') : h('div', { class: 'row' },
          h('button', { class: 'sm', onclick: () => modal(r.name, editor(r)) }, t('edit')),
          btn(t('del'), () => call(`/roles/${r.id}`, 'DELETE'), { cls: 'sm danger', confirm: true }))];
      }))),
    ];
  },

  async channels({ call, meta }) {
    const types = { 0: t('text'), 2: t('voice'), 4: t('category'), 5: t('text') };
    const edit = (c) => modal(c.name, form([['name', 'text', c.name], ...(c.type === 0 ? [['topic', 'area', c.topic], ['slowmode', 'number', c.slowmode]] : []), ...(c.type !== 4 ? [['locked', 'bool', c.locked]] : [])], t('save'),
      async (v) => {
        if (v.locked === c.locked) delete v.locked;
        await call(`/channels/${c.id}`, 'PATCH', v);
        document.querySelector('dialog')?.close();
      }, { ok: 'saved' }));
    return [
      card(t('newChannel'), form([['name', 'text'], ['type', 'select', 'text', [['text', t('text')], ['voice', t('voice')], ['category', t('category')]]], ['parentId', 'select', '', opt(categories(meta)), t('parent')], ['topic', 'text']], t('add'),
        (v) => call('/channels', 'POST', v))),
      card(t('channels'), table([t('name'), t('type'), t('parent'), ''], meta.channels.map((c) => [
        h('span', {}, c.name, c.locked && ' 🔒'), types[c.type] ?? c.type, meta.channels.find((p) => p.id === c.parentId)?.name ?? '—',
        h('div', { class: 'row' }, h('button', { class: 'sm', onclick: () => edit(c) }, t('edit')), btn(t('del'), () => call(`/channels/${c.id}`, 'DELETE'), { cls: 'sm danger', confirm: true })),
      ]))),
    ];
  },

  async tickets({ call, meta }) {
    const [{ rows, names }, settings] = await Promise.all([call('/tickets'), call('/settings')]);
    const panel = select('panelChannel', textChannels(meta));
    const action = (x, a, cls = '') => btn(t(a === 'delete' ? 'del' : a), () => call(`/tickets/${x.id}/${a}`, 'POST', {}), { cls: `sm ${cls}`, confirm: a === 'delete' });
    const transcript = async (x) => {
      const list = await call(`/tickets/${x.id}/transcript`);
      modal(`#${x.number}`, table([t('member'), t('content'), t('date')], list.map((m) => [m.author, m.content, fmtDate(m.at)])));
    };
    return [
      card(t('postPanel'), h('div', { class: 'row' }, panel, btn(t('publish'), () => call('/tickets/panel', 'POST', { channelId: panel.value })))),
      card(t('tickets'), table([t('number'), t('type'), t('opener'), t('claimedBy'), t('state'), ''], rows.map((x) => [
        x.number, x.category, who(names, x.opener_id), who(names, x.claimed_by), x.status === 'deleted' ? tag(t('del'), true) : tag(t(x.status)),
        h('div', { class: 'row' },
          x.status === 'open' && action(x, 'claim'), ['open', 'claimed'].includes(x.status) && action(x, 'close', 'danger'),
          x.status === 'closed' && [action(x, 'reopen'), action(x, 'delete', 'danger')],
          ['closed', 'deleted'].includes(x.status) && btn(t('transcript'), () => transcript(x), { cls: 'sm ghost', ok: null, reload: false })),
      ]))),
      settingsCard(call, t('settings'), 'tickets', settings, [
        ['categoryId', 'select', opt(categories(meta))], ['closedCategoryId', 'select', opt(categories(meta))], ['staffRoleIds', 'multi', roleOptions(meta)],
        ['maxOpen', 'number'], ['categories', 'lines'], ['welcomeMessage', 'area']]),
    ];
  },

  async applications({ call, meta }) {
    const [forms, { rows, names }] = await Promise.all([call('/forms'), call('/applications')]);
    const editor = (f) => form([
      ['title', 'text', f?.title], ['questions', 'lines', f?.questions], ['open', 'bool', f?.open ?? true, null, t('isOpen')],
      ['acceptRoleId', 'select', f?.accept_role_id, opt(roleOptions(meta)), t('acceptRole')], ['reviewChannelId', 'select', f?.review_channel_id, opt(textChannels(meta)), t('reviewChannel')],
    ], t('save'), async (v) => { await call(f ? `/forms/${f.id}` : '/forms', f ? 'PUT' : 'POST', v); document.querySelector('dialog')?.close(); }, { ok: 'saved' });
    const publish = select('publishChannel', textChannels(meta));
    const note = h('input', { placeholder: t('note') });
    return [
      card(t('forms'), h('label', {}, t('channel'), publish), table(['#', t('title'), t('count'), t('state'), ''], forms.map((f) => [
        f.id, f.title, f.questions.length, tag(t(f.open ? 'open' : 'closed'), !f.open),
        h('div', { class: 'row' }, btn(t('publish'), () => call(`/forms/${f.id}/panel`, 'POST', { channelId: publish.value }), { cls: 'sm' }),
          h('button', { class: 'sm ghost', onclick: () => modal(f.title, editor(f)) }, t('edit')), btn(t('del'), () => call(`/forms/${f.id}`, 'DELETE'), { cls: 'sm danger', confirm: true })),
      ]))),
      card(`${t('add')} — ${t('forms')}`, editor(null)),
      card(t('submissions'), note, table(['#', t('member'), t('answers'), t('state'), ''], rows.map((a) => [
        a.id, who(names, a.user_id),
        h('details', {}, h('summary', {}, t('answers')), a.answers.map((x) => h('p', {}, h('b', {}, x.question), h('br'), x.answer))),
        tag(t(a.status), a.status === 'rejected'),
        a.status === 'pending' && h('div', { class: 'row' },
          btn(t('accept'), () => call(`/applications/${a.id}/review`, 'POST', { decision: 'accepted', note: note.value }), { cls: 'sm' }),
          btn(t('reject'), () => call(`/applications/${a.id}/review`, 'POST', { decision: 'rejected', note: note.value }), { cls: 'sm danger' })),
      ]))),
    ];
  },

  async suggestions({ call, meta }) {
    const [{ rows, names }, settings] = await Promise.all([call('/suggestions'), call('/settings')]);
    return [
      settingsCard(call, t('settings'), 'suggestions', settings, [['enabled', 'bool'], ['channelId', 'select', opt(textChannels(meta))]]),
      card(t('suggestions'), table(['#', t('member'), t('content'), t('votes'), t('rating'), t('state'), ''], rows.map((s) => {
        const status = select('status', ['pending', 'approved', 'rejected', 'implemented'].map((v) => [v, t(v)]), s.status);
        const note = h('input', { placeholder: t('note'), value: s.staff_note ?? '' });
        return [s.id, who(names, s.user_id), s.content, `👍 ${s.up} 👎 ${s.down}`, s.ratings ? `⭐ ${s.rating} (${s.ratings})` : '—', tag(t(s.status), s.status === 'rejected'),
          h('div', { class: 'row' }, status, note, btn(t('save'), () => call(`/suggestions/${s.id}/status`, 'POST', { status: status.value, note: note.value }), { cls: 'sm', ok: 'saved' }))];
      }))),
    ];
  },

  async welcome({ call, meta }) {
    const settings = await call('/settings');
    const base = [['enabled', 'bool'], ['channelId', 'select', opt(textChannels(meta))], ['message', 'area'], ['color', 'color']];
    return [
      settingsCard(call, t('welcomeTitle'), 'welcome', settings, [...base, ['autoRoleId', 'select', opt(roleOptions(meta))], ['dmMessage', 'area']]),
      settingsCard(call, t('leaveTitle'), 'leave', settings, base),
    ];
  },

  async levels({ call, meta }) {
    const [{ rows, names }, settings] = await Promise.all([call('/levels'), call('/settings')]);
    const roleName = (id) => meta.roles.find((r) => r.id === id)?.name ?? id;
    let rewards = settings.levels.rewards;
    const level = h('input', { type: 'number', min: 1, placeholder: t('level'), name: 'rewardLevel' });
    const role = select('rewardRole', roleOptions(meta));
    const saveRewards = (next) => call('/settings/levels', 'PUT', { rewards: next });
    return [
      settingsCard(call, t('settings'), 'levels', settings, [['enabled', 'bool'], ['xpMin', 'number'], ['xpMax', 'number'], ['cooldown', 'number'], ['announce', 'bool'],
        ['announceChannelId', 'select', opt(textChannels(meta))], ['pointsPerLevel', 'number'], ['ignoredChannelIds', 'multi', textChannels(meta)]]),
      card(t('rewards'), h('div', { class: 'row' }, rewards.map((r, i) => btn(`${r.level} → ${roleName(r.roleId)} ✕`, () => saveRewards(rewards.filter((_, j) => j !== i)), { cls: 'ghost sm' }))),
        h('div', { class: 'row' }, level, role, btn(t('add'), () => saveRewards([...rewards, { level: Number(level.value), roleId: role.value }])))),
      card(t('givePoints'), form([['userId', 'text', '', null, t('memberId')], ['amount', 'number', '', null, t('points')]], t('save'), (v) => call('/points', 'POST', v), { ok: 'saved' })),
      card(t('levels'), table(['#', t('member'), t('level'), 'XP', t('points'), t('messages')], rows.map((r, i) => [i + 1, who(names, r.user_id), r.level, `${r.xp} / ${r.next}`, r.points, r.messages]))),
    ];
  },

  async protection({ call, meta }) {
    const settings = await call('/settings');
    return settingsCard(call, t('protection'), 'protection', settings, [
      ['enabled', 'bool'], ['antiSpam', 'bool'], ['spamCount', 'number'], ['spamSeconds', 'number'], ['antiDuplicate', 'bool'], ['duplicateCount', 'number'],
      ['antiInvites', 'bool'], ['antiLinks', 'bool'], ['allowedDomains', 'lines'], ['bannedWords', 'lines'], ['maxMentions', 'number'],
      ['action', 'select', [['delete', t('delete')], ['warn', t('warn')], ['timeout', t('timeout')]], t('punishment')], ['timeoutMinutes', 'number'],
      ['exemptRoleIds', 'multi', roleOptions(meta)], ['exemptChannelIds', 'multi', textChannels(meta)]]);
  },

  async automation({ call, meta }) {
    const [messages, replies] = await Promise.all([call('/automessages'), call('/autoreplies')]);
    const channelName = (id) => `#${meta.channels.find((c) => c.id === id)?.name ?? id}`;
    const msgForm = (m) => form([['channelId', 'select', m?.channel_id, textChannels(meta)], ['intervalMinutes', 'number', m?.interval_minutes ?? 60, null, t('interval')], ['content', 'area', m?.content], ['enabled', 'bool', m?.enabled ?? true]], t('save'),
      async (v) => { await call(m ? `/automessages/${m.id}` : '/automessages', m ? 'PUT' : 'POST', v); document.querySelector('dialog')?.close(); }, { ok: 'saved' });
    const replyForm = (r) => form([['trigger', 'text', r?.trigger], ['match', 'select', r?.match ?? 'contains', ['exact', 'contains', 'starts'].map((v) => [v, t(v)])], ['response', 'area', r?.response], ['enabled', 'bool', r?.enabled ?? true]], t('save'),
      async (v) => { await call(r ? `/autoreplies/${r.id}` : '/autoreplies', r ? 'PUT' : 'POST', v); document.querySelector('dialog')?.close(); }, { ok: 'saved' });
    const controls = (item, path, editor) => h('div', { class: 'row' }, h('button', { class: 'sm ghost', onclick: () => modal(t('edit'), editor(item)) }, t('edit')),
      btn(t('del'), () => call(`${path}/${item.id}`, 'DELETE'), { cls: 'sm danger', confirm: true }));
    return [
      card(t('autoMessages'), msgForm(null), table([t('channel'), t('content'), t('interval'), t('state'), ''], messages.map((m) => [channelName(m.channel_id), m.content, m.interval_minutes, tag(m.enabled ? '✓' : '✗', !m.enabled), controls(m, '/automessages', msgForm)]))),
      card(t('autoReplies'), replyForm(null), table([t('trigger'), t('match'), t('response'), t('state'), ''], replies.map((r) => [r.trigger, t(r.match), r.response, tag(r.enabled ? '✓' : '✗', !r.enabled), controls(r, '/autoreplies', replyForm)]))),
    ];
  },

  async logs({ call }) {
    const box = h('div', {});
    const filter = select('type', [['', t('all')], ...['mod', 'warn', 'ticket', 'application', 'suggestion', 'role', 'channel', 'settings', 'member', 'message', 'protection', 'discord'].map((v) => [v, v])], '');
    let rows = [], names = {};
    async function load(reset) {
      if (reset) rows = [];
      const before = rows.at(-1)?.id ?? '';
      const data = await call(`/logs?type=${filter.value}&before=${before}`);
      rows.push(...data.rows);
      Object.assign(names, data.names);
      box.replaceChildren(table([t('date'), t('action'), t('actor'), t('target'), t('details'), t('source')], rows.map((l) => [
        fmtDate(l.created_at), tag(l.action), who(names, l.actor_id), who(names, l.target_id), Object.entries(l.details).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · '), l.source])));
    }
    await load(true);
    filter.addEventListener('change', () => load(true).catch((e) => toast(e.message, true)));
    return card(t('logs'), filter, box, btn(t('more'), () => load(false), { cls: 'ghost', ok: null, reload: false }));
  },

  async staff({ call }) {
    const box = h('div', {});
    const range = select('days', [7, 30, 90, 365].map((d) => [String(d), `${d} ${t('days')}`]), '30');
    async function load() {
      const d = await call(`/staff?days=${range.value}`);
      box.replaceChildren(
        card(t('activity'), table([t('member'), t('actions'), t('moderation'), t('tickets'), t('reviews'), t('last')], d.activity.map((a) => [who(d.names, a.actor_id), a.total, a.moderation, a.tickets, a.reviews, fmtDate(a.last_at)]))),
        card(t('ratings'), table([t('member'), t('average'), t('count')], d.summary.map((s) => [who(d.names, s.staff_id), `⭐ ${s.average}`, s.total]))),
        card(t('recent'), table([t('member'), t('by'), t('rating'), t('comment'), t('date')], d.recent.map((r) => [who(d.names, r.staff_id), who(d.names, r.rater_id), '⭐'.repeat(r.stars), r.comment ?? '', fmtDate(r.created_at)]))));
    }
    await load();
    range.addEventListener('change', () => load().catch((e) => toast(e.message, true)));
    return [range, box];
  },

  async general({ call, meta }) {
    const settings = await call('/settings');
    return settingsCard(call, t('general'), 'general', settings, [['language', 'select', [['ar', t('ar')], ['en', t('en')]]], ['logChannelId', 'select', opt(textChannels(meta))]]);
  },
};
