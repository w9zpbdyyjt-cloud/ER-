import { ActionRowBuilder, StringSelectMenuBuilder } from 'discord.js';
import { q, isDuplicate } from '../db.js';
import { AppError } from '../errors.js';
import { textInput, intInput } from './guard.js';

export function createRatings({ db, audit }) {
  async function requestRating(guild, ticket, lang) {
    try {
      const opener = await guild.members.fetch(ticket.opener_id);
      const menu = new StringSelectMenuBuilder().setCustomId(`rate:ticket:${ticket.id}`)
        .setPlaceholder(lang === 'en' ? 'Rate the support you got' : 'قيّم الدعم الذي حصلت عليه')
        .addOptions([5, 4, 3, 2, 1].map((n) => ({ label: '⭐'.repeat(n), value: String(n) })));
      await opener.send({ content: `${guild.name} — #${ticket.number}`, components: [new ActionRowBuilder().addComponents(menu)] });
    } catch { /* member left or DMs closed */ }
  }

  async function save(row) {
    try { await q(db.from('staff_ratings').insert(row)); }
    catch (e) {
      if (isDuplicate(e)) throw new AppError('سبق أن قيّمت.', 'You already rated.', 409);
      throw e;
    }
    await audit.record(row.guild_id, { actorId: row.rater_id, action: 'rating.add', targetId: row.staff_id, details: { stars: row.stars }, staff: false });
  }

  async function rateTicket(userId, ticketId, stars) {
    const t = await q(db.from('tickets').select('*').eq('id', Number(ticketId) || 0).maybeSingle());
    if (!t || t.opener_id !== userId || !t.claimed_by) throw new AppError('لا يمكنك تقييم هذه التذكرة.', 'You cannot rate this ticket.', 403);
    await save({ guild_id: t.guild_id, staff_id: t.claimed_by, rater_id: userId, ticket_id: t.id, stars: intInput(stars, 1, 5, 'التقييم', 'Rating') });
  }

  async function rateStaff(rater, target, stars, comment, staffRoleIds) {
    if (rater.id === target.id) throw new AppError('لا يمكنك تقييم نفسك.', 'You cannot rate yourself.');
    const isStaff = !target.user.bot && (target.permissions.has('ModerateMembers') || target.permissions.has('ManageGuild') || staffRoleIds.some((r) => target.roles.cache.has(r)));
    if (!isStaff) throw new AppError('هذا العضو ليس من فريق الإدارة.', 'That member is not staff.');
    await save({ guild_id: rater.guild.id, staff_id: target.id, rater_id: rater.id, stars: intInput(stars, 1, 5, 'التقييم', 'Rating'), comment: textInput(comment, 500, 'التعليق', 'Comment', { required: false }) });
  }

  return {
    requestRating, rateTicket, rateStaff,
    summary: (guildId) => q(db.rpc('rating_summary', { p_guild: guildId })),
    recent: (guildId) => q(db.from('staff_ratings').select('*').eq('guild_id', guildId).order('id', { ascending: false }).limit(50)),
    activity: (guildId, days) => q(db.rpc('staff_activity', { p_guild: guildId, p_since: new Date(Date.now() - days * 86400_000).toISOString() })),
  };
}
