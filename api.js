import express from 'express';
import { ChannelType, PermissionFlagsBits as P, PermissionsBitField } from 'discord.js';
import { q } from '../db.js';
import { AppError } from '../errors.js';
import { allMembers } from '../services/guard.js';

const BOT_PERMISSIONS = ['ViewChannel', 'SendMessages', 'ManageMessages', 'ReadMessageHistory', 'EmbedLinks', 'AttachFiles', 'ManageRoles', 'ManageChannels', 'KickMembers', 'BanMembers', 'ModerateMembers', 'ViewAuditLog', 'Connect'];
const INVITE_PERMISSIONS = new PermissionsBitField(BOT_PERMISSIONS).bitfield.toString();

export function createApi(services, auth) {
  const { client, config, db, settings, audit, moderation, manage, tickets, applications, suggestions, levels, ratings, community } = services;
  const api = express.Router();

  // CSRF: browsers cannot send a custom header cross-origin without a preflight we never allow.
  api.use((req, _res, next) => {
    if (req.method !== 'GET' && (req.get('x-requested-with') !== 'ma-control' || (req.get('origin') && req.get('origin') !== new URL(config.baseUrl).origin))) {
      return next(new AppError('طلب مرفوض.', 'Request rejected.', 403));
    }
    next();
  });
  api.use(express.json({ limit: '100kb' }));
  api.use(auth.requireLogin);
  api.post('/logout', (req, res) => auth.logout(req, res));

  api.get('/me', (req, res) => {
    const { user_id: id, username, avatar, guilds } = req.session;
    res.json({
      user: { id, username, avatar },
      guilds: guilds.map((g) => ({ ...g, botPresent: client.guilds.cache.has(g.id) })),
      invite: `https://discord.com/oauth2/authorize?client_id=${config.clientId}&scope=bot+applications.commands&permissions=${INVITE_PERMISSIONS}`,
    });
  });

  const g = express.Router({ mergeParams: true });
  api.use('/guilds/:guildId', async (req, _res, next) => {
    try {
      if (!client.isReady()) throw new AppError('البوت غير متصل حالياً.', 'The bot is not connected.', 503);
      const guild = client.guilds.cache.get(req.params.guildId);
      if (!guild) throw new AppError('السيرفر غير موجود أو البوت ليس فيه.', 'Server not found, or the bot is not in it.', 404);
      // Always check the member's live permissions, never just what was true at login.
      const member = await guild.members.fetch(req.session.user_id).catch(() => null);
      if (!member?.permissions.has(P.ManageGuild)) throw new AppError('ليست لديك صلاحية إدارة هذا السيرفر.', 'You cannot manage this server.', 403);
      req.guild = guild;
      req.member = member;
      next();
    } catch (e) { next(e); }
  }, g);

  const route = (method, path, fn) => g[method](path, async (req, res, next) => {
    try { res.json((await fn(req)) ?? { ok: true }); } catch (e) { next(e); }
  });
  const need = (req, flag) => { if (!req.member.permissions.has(flag)) throw new AppError('ليست لديك الصلاحية.', 'Missing permission.', 403); };

  /** Resolve user ids to names for tables. */
  async function names(guild, ids) {
    const out = {};
    for (const id of new Set(ids.filter(Boolean))) {
      const m = guild.members.cache.get(id);
      const u = m?.user ?? client.users.cache.get(id);
      if (u) out[id] = m?.displayName ?? u.username;
    }
    return out;
  }
  const withNames = async (req, rows, keys, extra = {}) => ({ rows, names: await names(req.guild, rows.flatMap((r) => keys.map((k) => r[k]))), ...extra });

  route('get', '/meta', (req) => {
    const guild = req.guild;
    return {
      id: guild.id, name: guild.name, icon: guild.iconURL(),
      channels: [...guild.channels.cache.values()].filter((c) => !c.isThread()).sort((a, b) => a.rawPosition - b.rawPosition)
        .map((c) => ({ id: c.id, name: c.name, type: c.type, parentId: c.parentId, topic: c.topic ?? '', slowmode: c.rateLimitPerUser ?? 0, locked: Boolean(c.permissionOverwrites?.cache.get(guild.id)?.deny.has(c.type === ChannelType.GuildVoice ? P.Connect : P.SendMessages)) })),
      roles: [...guild.roles.cache.values()].sort((a, b) => b.comparePositionTo(a))
        .map((r) => ({ id: r.id, name: r.name, color: r.hexColor, hoist: r.hoist, mentionable: r.mentionable, managed: r.managed, everyone: r.id === guild.id, members: r.members.size, permissions: r.permissions.toArray() })),
      permissionNames: Object.keys(PermissionsBitField.Flags),
    };
  });

  route('get', '/stats', async (req) => {
    const guild = req.guild;
    const members = await allMembers(guild);
    const bots = members.filter((m) => m.user.bot).size;
    const channels = guild.channels.cache.filter((c) => !c.isThread());
    const count = async (table, filter) => {
      const { count: n, error } = await filter(db.from(table).select('*', { count: 'exact', head: true }).eq('guild_id', guild.id));
      if (error) throw new Error(error.message);
      return n;
    };
    const [openTickets, pendingApps, warnings, pendingSuggestions] = await Promise.all([
      count('tickets', (x) => x.in('status', ['open', 'claimed'])), count('applications', (x) => x.eq('status', 'pending')),
      count('warnings', (x) => x.eq('active', true)), count('suggestions', (x) => x.eq('status', 'pending')),
    ]);
    return {
      members: guild.memberCount - bots, bots, total: guild.memberCount,
      channels: channels.size, text: channels.filter((c) => c.type === ChannelType.GuildText).size, voice: channels.filter((c) => c.type === ChannelType.GuildVoice).size,
      categories: channels.filter((c) => c.type === ChannelType.GuildCategory).size, roles: guild.roles.cache.size - 1,
      openTickets, pendingApps, warnings, pendingSuggestions,
    };
  });

  route('get', '/status', async (req) => {
    const guild = req.guild;
    const started = Date.now();
    let database = { ok: true };
    try { await q(db.from('guild_settings').select('guild_id').limit(1)); } catch { database = { ok: false }; }
    database.ms = Date.now() - started;
    const me = guild.members.me;
    return {
      online: client.isReady(), tag: client.user.tag, ping: Math.round(client.ws.ping), uptime: Math.round(client.uptime / 1000),
      guildAvailable: guild.available, joinedAt: me.joinedAt, highestRole: me.roles.highest.name, database,
      memory: Math.round(process.memoryUsage().rss / 1048576),
      permissions: BOT_PERMISSIONS.map((name) => ({ name, ok: me.permissions.has(P[name]) })),
    };
  });

  route('get', '/members', async (req) => {
    const search = String(req.query.q || '').trim().toLowerCase();
    const all = await allMembers(req.guild);
    return [...all.values()]
      .filter((m) => !search || m.id === search || m.user.username.toLowerCase().includes(search) || m.displayName.toLowerCase().includes(search))
      .slice(0, 50)
      .map((m) => ({ id: m.id, name: m.displayName, username: m.user.username, bot: m.user.bot, roles: [...m.roles.cache.keys()].filter((r) => r !== req.guild.id), mutedUntil: m.communicationDisabledUntilTimestamp > Date.now() ? m.communicationDisabledUntil : null }));
  });
  route('get', '/bans', async (req) => {
    need(req, P.BanMembers);
    return [...(await req.guild.bans.fetch({ limit: 100 })).values()].map((b) => ({ id: b.user.id, name: b.user.username, reason: b.reason }));
  });

  route('get', '/settings', (req) => settings.get(req.guild.id));
  route('put', '/settings/:section', async (req) => {
    const { section } = req.params;
    // Settings that make the bot hand out roles need Manage Roles and respect hierarchy.
    const ids = section === 'welcome' ? [req.body.autoRoleId] : section === 'levels' ? (Array.isArray(req.body.rewards) ? req.body.rewards : []).map((r) => r?.roleId) : [];
    const before = await settings.get(req.guild.id);
    const existing = new Set([before.welcome.autoRoleId, ...before.levels.rewards.map((r) => r.roleId)]);
    for (const id of ids.filter((x) => x && !existing.has(x))) {
      need(req, P.ManageRoles);
      const role = req.guild.roles.cache.get(id);
      if (!role || role.managed || (req.member.id !== req.guild.ownerId && req.member.roles.highest.comparePositionTo(role) <= 0) || req.guild.members.me.roles.highest.comparePositionTo(role) <= 0) {
        throw new AppError('لا يمكن منح هذه الرتبة تلقائياً.', 'That role cannot be granted automatically.', 403);
      }
    }
    // Automatic punishments need the same permission as doing them by hand.
    const changed = (key) => req.body?.[key] !== undefined && String(req.body[key]) !== String(before[section]?.[key]);
    if (section === 'moderation') {
      if (changed('muteAt') || changed('muteMinutes')) need(req, P.ModerateMembers);
      if (changed('kickAt')) need(req, P.KickMembers);
      if (changed('banAt')) need(req, P.BanMembers);
    }
    if (section === 'protection' && (changed('action') || changed('timeoutMinutes'))) need(req, P.ModerateMembers);
    const saved = await settings.update(req.guild, section, req.body);
    await audit.record(req.guild.id, { actorId: req.member.id, action: `settings.${section}`, details: req.body, source: 'web' });
    return saved;
  });

  route('post', '/roles', async (req) => ({ id: (await manage.createRole(req.member, req.body, 'web')).id }));
  route('patch', '/roles/:id', async (req) => { await manage.editRole(req.member, req.params.id, req.body, 'web'); });
  route('delete', '/roles/:id', (req) => manage.deleteRole(req.member, req.params.id, 'web'));
  route('post', '/members/:userId/roles/:roleId', (req) => manage.setMemberRole(req.member, req.params.userId, req.params.roleId, true, 'web'));
  route('delete', '/members/:userId/roles/:roleId', (req) => manage.setMemberRole(req.member, req.params.userId, req.params.roleId, false, 'web'));
  route('post', '/channels', async (req) => ({ id: (await manage.createChannel(req.member, req.body, 'web')).id }));
  route('patch', '/channels/:id', (req) => manage.editChannel(req.member, req.params.id, req.body, 'web'));
  route('delete', '/channels/:id', (req) => manage.deleteChannel(req.member, req.params.id, 'web'));

  route('get', '/warnings', async (req) => { need(req, P.ModerateMembers); return withNames(req, await moderation.listWarnings(req.guild.id), ['user_id', 'moderator_id']); });
  route('post', '/warnings', async (req) => { const r = await moderation.warn(req.member, req.body.userId, { ...req.body, system: false, source: 'web' }); return { total: r.total, escalation: r.escalation }; });
  route('delete', '/warnings/:id', async (req) => { await moderation.removeWarning(req.member, req.params.id, { source: 'web' }); });
  route('post', '/moderation/:action', (req) => moderation.act(req.member, req.params.action, req.body.userId, { ...req.body, source: 'web' }));

  route('get', '/tickets', async (req) => withNames(req, await tickets.list(req.guild.id), ['opener_id', 'claimed_by', 'closed_by']));
  route('get', '/tickets/:id/transcript', (req) => tickets.transcript(req.guild.id, req.params.id));
  route('post', '/tickets/panel', (req) => tickets.sendPanel(req.member, req.body.channelId, 'web'));
  route('post', '/tickets/:id/:action', async (req) => {
    const { id, action } = req.params;
    if (action === 'claim') await tickets.claim(req.member, id, 'web');
    else if (action === 'close') await tickets.close(req.member, id, { reason: req.body.reason, source: 'web' });
    else if (action === 'reopen') await tickets.reopen(req.member, id, 'web');
    else if (action === 'delete') await tickets.remove(req.member, id, 'web');
    else throw new AppError('إجراء غير معروف.', 'Unknown action.', 404);
  });

  route('get', '/forms', (req) => applications.listForms(req.guild.id));
  route('post', '/forms', (req) => applications.saveForm(req.member, null, req.body));
  route('put', '/forms/:id', (req) => applications.saveForm(req.member, req.params.id, req.body));
  route('delete', '/forms/:id', (req) => applications.deleteForm(req.member, req.params.id));
  route('post', '/forms/:id/panel', (req) => applications.sendPanel(req.member, req.params.id, req.body.channelId, 'web'));
  route('get', '/applications', async (req) => withNames(req, await applications.list(req.guild.id), ['user_id', 'reviewer_id']));
  route('post', '/applications/:id/review', async (req) => { await applications.review(req.member, req.params.id, req.body.decision, req.body.note, 'web'); });

  route('get', '/suggestions', async (req) => withNames(req, await suggestions.list(req.guild.id), ['user_id']));
  route('post', '/suggestions/:id/status', async (req) => { await suggestions.setStatus(req.member, req.params.id, req.body.status, req.body.note, 'web'); });

  route('get', '/levels', async (req) => withNames(req, await levels.leaderboard(req.guild.id, 100), ['user_id']));
  route('post', '/points', async (req) => ({ points: await levels.givePoints(req.member, req.body.userId, req.body.amount, 'web') }));

  route('get', '/logs', async (req) => {
    need(req, P.ViewAuditLog);
    let query = db.from('audit_logs').select('*').eq('guild_id', req.guild.id).order('id', { ascending: false }).limit(100);
    const before = Number(req.query.before);
    if (before > 0) query = query.lt('id', before);
    const prefix = String(req.query.type || '');
    if (/^[a-z]+$/.test(prefix)) query = query.like('action', `${prefix}.%`);
    return withNames(req, await q(query), ['actor_id', 'target_id']);
  });
  route('get', '/staff', async (req) => {
    const days = Math.min(Math.max(Number(req.query.days) || 30, 1), 365);
    const [activity, summary, recent] = await Promise.all([ratings.activity(req.guild.id, days), ratings.summary(req.guild.id), ratings.recent(req.guild.id)]);
    return { activity, summary, recent, names: await names(req.guild, [...activity.map((r) => r.actor_id), ...summary.map((r) => r.staff_id), ...recent.flatMap((r) => [r.staff_id, r.rater_id])]) };
  });

  route('get', '/automessages', (req) => community.listMessages(req.guild.id));
  route('post', '/automessages', (req) => community.saveMessage(req.member, null, req.body));
  route('put', '/automessages/:id', (req) => community.saveMessage(req.member, req.params.id, req.body));
  route('delete', '/automessages/:id', (req) => community.deleteMessage(req.member, req.params.id));
  route('get', '/autoreplies', (req) => community.listReplies(req.guild.id));
  route('post', '/autoreplies', (req) => community.saveReply(req.member, null, req.body));
  route('put', '/autoreplies/:id', (req) => community.saveReply(req.member, req.params.id, req.body));
  route('delete', '/autoreplies/:id', (req) => community.deleteReply(req.member, req.params.id));

  api.use((_req, _res, next) => next(new AppError('غير موجود.', 'Not found.', 404)));
  return api;
}
