import { EmbedBuilder } from 'discord.js';
import { q } from '../db.js';
import { log } from '../errors.js';

export function createAudit({ db, settings, client }) {
  /** Persists an event and mirrors it to the guild's log channel. Never throws. */
  async function record(guildId, { actorId = null, action, targetId = null, details = {}, source = 'bot', staff = true }) {
    try {
      await q(db.from('audit_logs').insert({ guild_id: guildId, actor_id: actorId, action, target_id: targetId, details, source, staff }));
      const channelId = (await settings.get(guildId)).general.logChannelId;
      const channel = channelId && client.guilds.cache.get(guildId)?.channels.cache.get(channelId);
      if (!channel) return;
      const lines = Object.entries(details).map(([k, v]) => `**${k}:** ${String(typeof v === 'object' ? JSON.stringify(v) : v).slice(0, 300)}`);
      const embed = new EmbedBuilder().setColor(0x0f7a4f).setTitle(action).setTimestamp().setDescription(
        [actorId && `👤 <@${actorId}>`, targetId && `🎯 \`${targetId}\``, ...lines].filter(Boolean).join('\n').slice(0, 4000) || '—');
      await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
    } catch (err) {
      log.error('audit', err);
    }
  }
  return { record };
}
