import { Events, AuditLogEvent } from 'discord.js';
import { safe, log } from '../errors.js';
import { commands } from './commands.js';
import { createInteractionHandler } from './interactions.js';

export function registerEvents(client, services) {
  const { config, audit, community, protection, levels, moderation } = services;

  client.on(Events.InteractionCreate, safe('interaction', createInteractionHandler(services)));

  client.on(Events.MessageCreate, safe('message', async (m) => {
    if (!m.guild || m.author.bot || m.system) return;
    if (await protection.check(m)) return;
    await Promise.all([community.autoReply(m), levels.onMessage(m)].map((p) => p.catch((e) => log.error('message', e))));
  }));

  client.on(Events.GuildMemberAdd, safe('join', async (member) => {
    await audit.record(member.guild.id, { actorId: member.id, action: 'member.join', targetId: member.id, staff: false });
    await community.greet(member, 'welcome');
  }));
  client.on(Events.GuildMemberRemove, safe('leave', async (member) => {
    await audit.record(member.guild.id, { actorId: member.id, action: 'member.leave', targetId: member.id, staff: false });
    await community.greet(member, 'leave');
  }));

  client.on(Events.MessageDelete, safe('msgDelete', async (m) => {
    if (!m.guild || m.partial || m.author.bot) return;
    await audit.record(m.guild.id, { actorId: m.author.id, action: 'message.delete', targetId: m.channelId, details: { content: m.content.slice(0, 500) }, staff: false });
  }));
  client.on(Events.MessageUpdate, safe('msgUpdate', async (before, after) => {
    if (!after.guild || before.partial || after.partial || after.author.bot || before.content === after.content) return;
    if (await protection.check(after, { edited: true })) return;
    await audit.record(after.guild.id, { actorId: after.author.id, action: 'message.edit', targetId: after.channelId, details: { before: before.content.slice(0, 400), after: after.content.slice(0, 400) }, staff: false });
  }));

  // Administrative actions performed directly inside Discord (needs View Audit Log).
  client.on(Events.GuildAuditLogEntryCreate, safe('auditEntry', async (entry, guild) => {
    if (!entry.executorId || entry.executorId === client.user.id) return; // our own actions are already logged
    await audit.record(guild.id, {
      actorId: entry.executorId, action: `${entry.action === AuditLogEvent.MemberBanAdd ? 'mod' : 'discord'}.${AuditLogEvent[entry.action] ?? entry.action}`,
      targetId: entry.targetId, details: entry.reason ? { reason: entry.reason } : {}, source: 'discord',
    });
  }));

  client.on(Events.Error, (e) => log.error('client', e));
  client.on(Events.Warn, (w) => log.warn(w));
  client.on(Events.ShardDisconnect, (e) => log.warn('gateway disconnected', e?.code));
  client.on(Events.ShardResume, () => log.info('gateway resumed'));

  client.once(Events.ClientReady, safe('ready', async () => {
    log.info(`bot online as ${client.user.tag} in ${client.guilds.cache.size} guild(s)`);
    const body = commands.map((c) => c.data.toJSON());
    const route = config.devGuildId ? { guildId: config.devGuildId } : {};
    await client.application.commands.set(body, route.guildId).then(() => log.info(`registered ${body.length} commands`)).catch((e) => log.error('commands', e));
    for (const guild of client.guilds.cache.values()) await guild.members.fetch().catch((e) => log.error('members', e));

    let busy = false;
    const tick = safe('scheduler', async () => {
      if (busy) return;
      busy = true;
      try { await moderation.expireTempBans(client); await community.sendDue(client); } finally { busy = false; }
    });
    setInterval(tick, config.schedulerMs).unref();
    await tick();
  }));
}
