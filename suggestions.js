import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, StringSelectMenuBuilder } from 'discord.js';
import { q } from '../db.js';
import { AppError, log } from '../errors.js';
import { P, requirePerm, textInput, intInput } from './guard.js';

export const STATUSES = ['pending', 'approved', 'rejected', 'implemented'];

export function createSuggestions({ db, settings, audit }) {
  const L = (lang, ar, en) => (lang === 'en' ? en : ar);
  const names = { pending: ['قيد المراجعة', 'Pending'], approved: ['مقبول', 'Approved'], rejected: ['مرفوض', 'Rejected'], implemented: ['تم التنفيذ', 'Implemented'] };
  const colors = { pending: 0x0f7a4f, approved: 0x22c55e, rejected: 0xb91c1c, implemented: 0x2563eb };

  async function get(guildId, id) {
    const s = await q(db.from('suggestions').select('*').eq('guild_id', guildId).eq('id', Number(id) || 0).maybeSingle());
    if (!s) throw new AppError('الاقتراح غير موجود.', 'Suggestion not found.', 404);
    return s;
  }
  function tally(votes) {
    const rated = votes.filter((v) => v.stars);
    return {
      up: votes.filter((v) => v.vote === 1).length, down: votes.filter((v) => v.vote === -1).length,
      rating: rated.length ? Math.round((rated.reduce((a, v) => a + v.stars, 0) / rated.length) * 10) / 10 : 0,
      ratings: rated.length,
    };
  }
  async function view(s, lang) {
    const t = tally(await q(db.from('suggestion_votes').select('*').eq('suggestion_id', s.id)));
    const embed = new EmbedBuilder().setColor(colors[s.status]).setTitle(`💡 #${s.id} — ${L(lang, ...names[s.status])}`)
      .setDescription(s.content).addFields(
        { name: L(lang, 'صاحب الاقتراح', 'Author'), value: `<@${s.user_id}>`, inline: true },
        { name: L(lang, 'التصويت', 'Votes'), value: `👍 ${t.up}  👎 ${t.down}`, inline: true },
        { name: L(lang, 'التقييم', 'Rating'), value: t.ratings ? `⭐ ${t.rating} (${t.ratings})` : '—', inline: true });
    if (s.staff_note) embed.addFields({ name: L(lang, 'رد الإدارة', 'Staff note'), value: s.staff_note });
    const buttons = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`sug:up:${s.id}`).setEmoji('👍').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`sug:down:${s.id}`).setEmoji('👎').setStyle(ButtonStyle.Danger));
    const stars = new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`sug:rate:${s.id}`)
      .setPlaceholder(L(lang, 'قيّم الفكرة', 'Rate this idea')).addOptions([1, 2, 3, 4, 5].map((n) => ({ label: '⭐'.repeat(n), value: String(n) }))));
    return { embeds: [embed], components: [buttons, stars], allowedMentions: { parse: [] } };
  }

  async function create(member, content) {
    const cfg = await settings.get(member.guild.id);
    if (!cfg.suggestions.enabled) throw new AppError('نظام الاقتراحات معطّل.', 'Suggestions are disabled.', 409);
    const channel = member.guild.channels.cache.get(cfg.suggestions.channelId);
    if (!channel) throw new AppError('لم تُحدد قناة الاقتراحات من لوحة التحكم.', 'No suggestions channel is configured.', 409);
    let s = await q(db.from('suggestions').insert({ guild_id: member.guild.id, user_id: member.id, content: textInput(content, 2000, 'الاقتراح', 'Suggestion'), channel_id: channel.id }).select().single());
    try {
      const msg = await channel.send(await view(s, cfg.general.language));
      s = await q(db.from('suggestions').update({ message_id: msg.id }).eq('id', s.id).select().single());
    } catch (e) {
      await q(db.from('suggestions').delete().eq('id', s.id));
      throw e;
    }
    await audit.record(member.guild.id, { actorId: member.id, action: 'suggestion.create', targetId: String(s.id), staff: false });
    return s;
  }

  /** kind: up | down | rate. Pressing the same vote again removes it. */
  async function vote(member, id, kind, stars) {
    const s = await get(member.guild.id, id);
    if (s.status !== 'pending') throw new AppError('انتهى التصويت على هذا الاقتراح.', 'Voting is closed for this suggestion.', 409);
    if (s.user_id === member.id) throw new AppError('لا يمكنك التصويت على اقتراحك.', 'You cannot vote on your own suggestion.', 403);
    const old = await q(db.from('suggestion_votes').select('*').eq('suggestion_id', s.id).eq('user_id', member.id).maybeSingle());
    const row = { suggestion_id: s.id, user_id: member.id, vote: old?.vote ?? null, stars: old?.stars ?? null };
    if (kind === 'rate') row.stars = intInput(stars, 1, 5, 'التقييم', 'Rating');
    else { const v = kind === 'up' ? 1 : -1; row.vote = old?.vote === v ? null : v; }
    await q(db.from('suggestion_votes').upsert(row));
    return view(s, (await settings.get(member.guild.id)).general.language);
  }

  async function setStatus(actor, id, status, note = '', source = 'bot') {
    requirePerm(actor, P.ManageGuild);
    if (!STATUSES.includes(status)) throw new AppError('حالة غير صالحة.', 'Invalid status.');
    await get(actor.guild.id, id);
    const s = await q(db.from('suggestions').update({ status, staff_note: textInput(note, 500, 'الرد', 'Note', { required: false }) || null }).eq('id', Number(id)).select().single());
    try {
      const msg = await actor.guild.channels.cache.get(s.channel_id)?.messages.fetch(s.message_id);
      await msg?.edit(await view(s, (await settings.get(actor.guild.id)).general.language));
    } catch (e) { log.warn('suggestion message missing', e.message); }
    await audit.record(actor.guild.id, { actorId: actor.id, action: `suggestion.${status}`, targetId: String(s.id), source });
    return s;
  }

  async function list(guildId) {
    const rows = await q(db.from('suggestions').select('*, suggestion_votes(vote,stars)').eq('guild_id', guildId).order('id', { ascending: false }).limit(100));
    return rows.map(({ suggestion_votes: votes, ...s }) => ({ ...s, ...tally(votes) }));
  }
  return { create, vote, setStatus, list };
}
