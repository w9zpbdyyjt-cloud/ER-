import { q } from '../db.js';
import { log } from '../errors.js';
import { P, requirePerm, fetchMember, intInput } from './guard.js';

export const xpForLevel = (n) => { let total = 0; for (let i = 0; i < n; i++) total += 5 * i * i + 50 * i + 100; return total; };
export const levelFor = (xp) => { let n = 0; while (xp >= xpForLevel(n + 1)) n++; return n; };

export function createLevels({ db, settings, audit }) {
  async function onMessage(message) {
    const cfg = (await settings.get(message.guild.id)).levels;
    if (!cfg.enabled || cfg.ignoredChannelIds.includes(message.channelId)) return;
    const amount = cfg.xpMin + Math.floor(Math.random() * (cfg.xpMax - cfg.xpMin + 1));
    const xp = await q(db.rpc('add_xp', { p_guild: message.guild.id, p_user: message.author.id, p_amount: amount, p_cooldown: cfg.cooldown }));
    if (xp === null) return;
    const before = levelFor(xp - amount), after = levelFor(xp);
    if (after <= before) return;
    if (cfg.pointsPerLevel) await q(db.rpc('add_points', { p_guild: message.guild.id, p_user: message.author.id, p_amount: cfg.pointsPerLevel * (after - before) }));
    const member = message.member ?? await message.guild.members.fetch(message.author.id);
    for (const r of cfg.rewards.filter((r) => r.level <= after)) {
      if (!member.roles.cache.has(r.roleId)) await member.roles.add(r.roleId, `Level ${after}`).catch((e) => log.error('level reward', e));
    }
    if (cfg.announce) {
      const channel = message.guild.channels.cache.get(cfg.announceChannelId) ?? message.channel;
      await channel.send({ content: `🎉 <@${member.id}> → Level **${after}**`, allowedMentions: { users: [member.id] } });
    }
  }

  const decorate = (r) => ({ ...r, level: levelFor(r.xp), next: xpForLevel(levelFor(r.xp) + 1) });
  async function profile(guildId, userId) {
    const row = await q(db.from('member_levels').select('*').eq('guild_id', guildId).eq('user_id', userId).maybeSingle())
      ?? { guild_id: guildId, user_id: userId, xp: 0, points: 0, messages: 0 };
    return decorate(row);
  }
  const leaderboard = async (guildId, limit = 10) =>
    (await q(db.from('member_levels').select('*').eq('guild_id', guildId).order('xp', { ascending: false }).limit(limit))).map(decorate);

  async function givePoints(actor, userId, amount, source = 'bot') {
    requirePerm(actor, P.ManageGuild);
    amount = intInput(amount, -1_000_000, 1_000_000, 'النقاط', 'Points');
    const target = await fetchMember(actor.guild, userId);
    const points = await q(db.rpc('add_points', { p_guild: actor.guild.id, p_user: target.id, p_amount: amount }));
    await audit.record(actor.guild.id, { actorId: actor.id, action: 'points.change', targetId: target.id, details: { amount, points }, source });
    return points;
  }
  return { onMessage, profile, leaderboard, givePoints };
}
