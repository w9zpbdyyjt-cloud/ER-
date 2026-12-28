import { EmbedBuilder } from 'discord.js';
import { q } from '../db.js';
import { AppError, log } from '../errors.js';
import { P, requirePerm, textInput, intInput } from './guard.js';

export const fill = (template, member) => template
  .replaceAll('{user}', `<@${member.id}>`).replaceAll('{username}', member.user.username)
  .replaceAll('{server}', member.guild.name).replaceAll('{count}', String(member.guild.memberCount));

/** Welcome/leave, scheduled messages and custom replies. */
export function createCommunity({ db, settings, audit }) {
  const replyCache = new Map();

  async function greet(member, kind) {
    const all = await settings.get(member.guild.id);
    const cfg = all[kind];
    if (kind === 'welcome' && cfg.autoRoleId && !member.user.bot) {
      await member.roles.add(cfg.autoRoleId, 'Auto role').catch((e) => log.error('autorole', e));
    }
    if (!cfg.enabled) return;
    const channel = member.guild.channels.cache.get(cfg.channelId);
    if (channel && cfg.message) {
      const embed = new EmbedBuilder().setColor(parseInt(cfg.color.slice(1), 16)).setDescription(fill(cfg.message, member).slice(0, 4000))
        .setThumbnail(member.user.displayAvatarURL());
      await channel.send({ content: kind === 'welcome' ? `<@${member.id}>` : undefined, embeds: [embed], allowedMentions: { users: [member.id] } });
    }
    if (kind === 'welcome' && cfg.dmMessage) await member.send(fill(cfg.dmMessage, member)).catch(() => {});
  }

  function textChannel(guild, id) {
    const ch = guild.channels.cache.get(String(id));
    if (!ch || ![0, 5].includes(ch.type)) throw new AppError('اختر قناة نصية.', 'Choose a text channel.');
    return ch;
  }
  async function owned(table, guildId, id) {
    const row = await q(db.from(table).select('*').eq('guild_id', guildId).eq('id', Number(id) || 0).maybeSingle());
    if (!row) throw new AppError('العنصر غير موجود.', 'Item not found.', 404);
    return row;
  }
  async function save(actor, table, id, row, action, source) {
    if (id) await owned(table, actor.guild.id, id);
    const saved = await q(id ? db.from(table).update(row).eq('id', Number(id)).select().single() : db.from(table).insert(row).select().single());
    replyCache.delete(actor.guild.id);
    await audit.record(actor.guild.id, { actorId: actor.id, action, targetId: String(saved.id), source });
    return saved;
  }
  async function remove(actor, table, id, action, source) {
    requirePerm(actor, P.ManageGuild);
    await owned(table, actor.guild.id, id);
    await q(db.from(table).delete().eq('id', Number(id)));
    replyCache.delete(actor.guild.id);
    await audit.record(actor.guild.id, { actorId: actor.id, action, targetId: String(id), source });
  }

  return {
    greet,
    listMessages: (guildId) => q(db.from('auto_messages').select('*').eq('guild_id', guildId).order('id')),
    listReplies: (guildId) => q(db.from('auto_replies').select('*').eq('guild_id', guildId).order('id')),
    saveMessage(actor, id, input, source = 'web') {
      requirePerm(actor, P.ManageGuild);
      return save(actor, 'auto_messages', id, {
        guild_id: actor.guild.id, channel_id: textChannel(actor.guild, input.channelId).id,
        content: textInput(input.content, 2000, 'النص', 'Content'),
        interval_minutes: intInput(input.intervalMinutes, 5, 43200, 'الفترة بالدقائق', 'Interval (minutes)'),
        enabled: input.enabled !== false,
      }, 'automessage.save', source);
    },
    saveReply(actor, id, input, source = 'web') {
      requirePerm(actor, P.ManageGuild);
      if (!['exact', 'contains', 'starts'].includes(input.match)) throw new AppError('نوع المطابقة غير صالح.', 'Invalid match type.');
      return save(actor, 'auto_replies', id, {
        guild_id: actor.guild.id, trigger: textInput(input.trigger, 200, 'الكلمة', 'Trigger'),
        response: textInput(input.response, 2000, 'الرد', 'Response'), match: input.match, enabled: input.enabled !== false,
      }, 'autoreply.save', source);
    },
    deleteMessage: (actor, id, source = 'web') => remove(actor, 'auto_messages', id, 'automessage.delete', source),
    deleteReply: (actor, id, source = 'web') => remove(actor, 'auto_replies', id, 'autoreply.delete', source),

    async autoReply(message) {
      let hit = replyCache.get(message.guild.id);
      if (!hit || Date.now() - hit.at > 30_000) {
        hit = { at: Date.now(), rows: await q(db.from('auto_replies').select('*').eq('guild_id', message.guild.id).eq('enabled', true)) };
        replyCache.set(message.guild.id, hit);
      }
      const text = message.content.trim().toLowerCase();
      const match = hit.rows.find((r) => {
        const t = r.trigger.toLowerCase();
        return r.match === 'exact' ? text === t : r.match === 'starts' ? text.startsWith(t) : text.includes(t);
      });
      if (match) await message.reply({ content: match.response, allowedMentions: { parse: [], repliedUser: false } });
    },

    async sendDue(client) {
      const rows = await q(db.from('auto_messages').select('*').eq('enabled', true));
      for (const m of rows) {
        if (m.last_sent_at && Date.now() - Date.parse(m.last_sent_at) < m.interval_minutes * 60_000) continue;
        const channel = client.guilds.cache.get(m.guild_id)?.channels.cache.get(m.channel_id);
        if (!channel) continue;
        try {
          await q(db.from('auto_messages').update({ last_sent_at: new Date().toISOString() }).eq('id', m.id));
          await channel.send({ content: m.content, allowedMentions: { parse: [] } });
        } catch (e) { log.error('automessage', e); }
      }
    },
  };
}
