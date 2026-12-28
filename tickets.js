import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, EmbedBuilder, StringSelectMenuBuilder } from 'discord.js';
import { q } from '../db.js';
import { AppError, log } from '../errors.js';
import { P, textInput } from './guard.js';

const button = (id, label, style = ButtonStyle.Secondary) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style);

export function createTickets({ db, settings, audit, ratings }) {
  const locks = new Set();
  const L = (lang, ar, en) => (lang === 'en' ? en : ar);

  const isStaff = (member, cfg) => member.permissions.has(P.ManageGuild) || cfg.tickets.staffRoleIds.some((r) => member.roles.cache.has(r));
  function requireStaff(member, cfg) {
    if (!isStaff(member, cfg)) throw new AppError('هذا الإجراء لفريق الدعم فقط.', 'Support staff only.', 403);
  }

  async function load(guildId, id) {
    const t = await q(db.from('tickets').select('*').eq('guild_id', guildId).eq('id', Number(id) || 0).maybeSingle());
    if (!t || t.status === 'deleted') throw new AppError('التذكرة غير موجودة.', 'Ticket not found.', 404);
    return t;
  }
  const byChannel = (channelId) => q(db.from('tickets').select('*').eq('channel_id', channelId).neq('status', 'deleted').maybeSingle());

  const openRow = (t, lang) => new ActionRowBuilder().addComponents(
    button(`ticket:claim:${t.id}`, L(lang, 'استلام', 'Claim'), ButtonStyle.Success),
    button(`ticket:close:${t.id}`, L(lang, 'إغلاق', 'Close'), ButtonStyle.Danger));
  const closedRow = (t, lang) => new ActionRowBuilder().addComponents(
    button(`ticket:reopen:${t.id}`, L(lang, 'إعادة فتح', 'Reopen'), ButtonStyle.Primary),
    button(`ticket:delete:${t.id}`, L(lang, 'حذف القناة', 'Delete channel'), ButtonStyle.Danger));

  async function sendPanel(actor, channelId, source = 'bot') {
    if (!actor.permissions.has(P.ManageGuild)) throw new AppError('تحتاج صلاحية إدارة السيرفر.', 'Manage Server permission required.', 403);
    const cfg = await settings.get(actor.guild.id);
    const channel = actor.guild.channels.cache.get(channelId);
    if (!channel?.isTextBased()) throw new AppError('اختر قناة نصية.', 'Choose a text channel.');
    const lang = cfg.general.language;
    const menu = new StringSelectMenuBuilder().setCustomId('ticket:open').setPlaceholder(L(lang, 'اختر نوع التذكرة', 'Choose a ticket type'))
      .addOptions(cfg.tickets.categories.map((c) => ({ label: c, value: c })));
    await channel.send({
      embeds: [new EmbedBuilder().setColor(0x0f7a4f).setTitle(L(lang, '🎫 الدعم الفني', '🎫 Support')).setDescription(L(lang, 'اختر نوع التذكرة من القائمة لفتح تذكرة خاصة.', 'Pick a type below to open a private ticket.'))],
      components: [new ActionRowBuilder().addComponents(menu)],
    });
    await audit.record(actor.guild.id, { actorId: actor.id, action: 'ticket.panel', targetId: channelId, source });
  }

  async function open(member, category) {
    const guild = member.guild;
    const key = `${guild.id}:${member.id}`;
    if (locks.has(key)) throw new AppError('طلبك قيد التنفيذ.', 'Your request is already being processed.', 429);
    locks.add(key);
    try {
      const cfg = await settings.get(guild.id);
      const lang = cfg.general.language;
      if (!cfg.tickets.categories.includes(category)) throw new AppError('نوع تذكرة غير معروف.', 'Unknown ticket type.');
      const mine = await q(db.from('tickets').select('id,channel_id').eq('guild_id', guild.id).eq('opener_id', member.id).in('status', ['open', 'claimed']));
      // A channel deleted by hand must not block the member forever.
      const live = mine.filter((t) => guild.channels.cache.has(t.channel_id));
      if (live.length >= cfg.tickets.maxOpen) throw new AppError(`لديك تذكرة مفتوحة: <#${live[0].channel_id}>`, `You already have an open ticket: <#${live[0].channel_id}>`);

      const number = await q(db.rpc('next_counter', { p_guild: guild.id, p_name: 'ticket' }));
      const allow = [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles];
      const parent = guild.channels.cache.get(cfg.tickets.categoryId);
      const channel = await guild.channels.create({
        name: `ticket-${String(number).padStart(4, '0')}`,
        type: ChannelType.GuildText,
        parent: parent?.id,
        permissionOverwrites: [
          { id: guild.id, deny: [P.ViewChannel] },
          { id: member.id, allow },
          { id: guild.client.user.id, allow: [...allow, P.ManageChannels] },
          ...cfg.tickets.staffRoleIds.filter((r) => guild.roles.cache.has(r)).map((id) => ({ id, allow })),
        ],
      });
      const ticket = await q(db.from('tickets').insert({ guild_id: guild.id, number, channel_id: channel.id, opener_id: member.id, category }).select().single())
        .catch(async (e) => { await channel.delete().catch(() => {}); throw e; });
      await channel.send({
        content: `<@${member.id}>`,
        embeds: [new EmbedBuilder().setColor(0x0f7a4f).setTitle(`#${number} — ${category}`).setDescription(cfg.tickets.welcomeMessage || '—')],
        components: [openRow(ticket, lang)],
        allowedMentions: { users: [member.id] },
      });
      await audit.record(guild.id, { actorId: member.id, action: 'ticket.open', targetId: String(number), details: { category }, staff: false });
      return ticket;
    } finally { locks.delete(key); }
  }

  async function claim(actor, id, source = 'bot') {
    const cfg = await settings.get(actor.guild.id);
    requireStaff(actor, cfg);
    const t = await load(actor.guild.id, id);
    if (t.opener_id === actor.id) throw new AppError('لا يمكنك استلام تذكرتك.', 'You cannot claim your own ticket.', 403);
    // Conditional update so two staff members cannot both claim it.
    const rows = await q(db.from('tickets').update({ status: 'claimed', claimed_by: actor.id }).eq('id', t.id).eq('status', 'open').select());
    if (!rows.length) throw new AppError('التذكرة مستلمة أو مغلقة بالفعل.', 'Ticket is already claimed or closed.', 409);
    const channel = actor.guild.channels.cache.get(t.channel_id);
    await channel?.send({ content: `🙋 ${L(cfg.general.language, 'استلم التذكرة', 'Claimed by')} <@${actor.id}>`, allowedMentions: { parse: [] } });
    await audit.record(actor.guild.id, { actorId: actor.id, action: 'ticket.claim', targetId: String(t.number), source });
    return rows[0];
  }

  async function transcriptOf(channel) {
    const out = [];
    let before;
    for (let page = 0; page < 5; page++) {
      const batch = await channel.messages.fetch({ limit: 100, before });
      if (!batch.size) break;
      for (const m of batch.values()) {
        out.push({ author: m.author.username, authorId: m.author.id, at: new Date(m.createdTimestamp).toISOString(), content: m.content || (m.embeds[0]?.title ?? ''), files: [...m.attachments.values()].map((a) => a.url) });
      }
      before = batch.last().id;
      if (batch.size < 100) break;
    }
    return out.reverse();
  }

  async function close(actor, id, { reason = '', source = 'bot' } = {}) {
    const guild = actor.guild;
    const cfg = await settings.get(guild.id);
    const lang = cfg.general.language;
    const t = await load(guild.id, id);
    if (actor.id !== t.opener_id) requireStaff(actor, cfg);
    reason = textInput(reason, 400, 'السبب', 'Reason', { required: false });
    const rows = await q(db.from('tickets').update({ status: 'closed', closed_by: actor.id, close_reason: reason, closed_at: new Date().toISOString() })
      .eq('id', t.id).in('status', ['open', 'claimed']).select());
    if (!rows.length) throw new AppError('التذكرة مغلقة بالفعل.', 'Ticket is already closed.', 409);
    const channel = guild.channels.cache.get(t.channel_id);
    if (channel) {
      try {
        await q(db.from('tickets').update({ transcript: await transcriptOf(channel) }).eq('id', t.id));
        await channel.permissionOverwrites.edit(t.opener_id, { SendMessages: false }, { type: 1 });
        const closedParent = guild.channels.cache.get(cfg.tickets.closedCategoryId);
        if (closedParent) await channel.setParent(closedParent.id, { lockPermissions: false });
        await channel.send({
          content: `🔒 ${L(lang, 'أُغلقت التذكرة بواسطة', 'Closed by')} <@${actor.id}>${reason ? ` — ${reason}` : ''}`,
          components: [closedRow(t, lang)], allowedMentions: { parse: [] },
        });
      } catch (e) { log.error('ticket.close', e); }
    }
    if (t.claimed_by && t.claimed_by !== t.opener_id) await ratings.requestRating(guild, t, lang);
    await audit.record(guild.id, { actorId: actor.id, action: 'ticket.close', targetId: String(t.number), details: { reason }, source, staff: actor.id !== t.opener_id });
    return rows[0];
  }

  async function reopen(actor, id, source = 'bot') {
    const guild = actor.guild;
    const cfg = await settings.get(guild.id);
    const lang = cfg.general.language;
    const t = await load(guild.id, id);
    if (actor.id !== t.opener_id) requireStaff(actor, cfg);
    const channel = guild.channels.cache.get(t.channel_id);
    if (!channel) throw new AppError('قناة التذكرة محذوفة، لا يمكن إعادة فتحها.', 'The ticket channel was deleted and cannot be reopened.', 409);
    const rows = await q(db.from('tickets').update({ status: t.claimed_by ? 'claimed' : 'open', closed_by: null, closed_at: null }).eq('id', t.id).eq('status', 'closed').select());
    if (!rows.length) throw new AppError('التذكرة ليست مغلقة.', 'Ticket is not closed.', 409);
    await channel.permissionOverwrites.edit(t.opener_id, { ViewChannel: true, SendMessages: true }, { type: 1 });
    const parent = guild.channels.cache.get(cfg.tickets.categoryId);
    if (parent) await channel.setParent(parent.id, { lockPermissions: false });
    await channel.send({ content: `🔓 ${L(lang, 'أعاد فتح التذكرة', 'Reopened by')} <@${actor.id}>`, components: [openRow(t, lang)], allowedMentions: { parse: [] } });
    await audit.record(guild.id, { actorId: actor.id, action: 'ticket.reopen', targetId: String(t.number), source, staff: actor.id !== t.opener_id });
    return rows[0];
  }

  async function remove(actor, id, source = 'bot') {
    const cfg = await settings.get(actor.guild.id);
    requireStaff(actor, cfg);
    const t = await load(actor.guild.id, id);
    if (t.status !== 'closed') throw new AppError('أغلق التذكرة أولاً.', 'Close the ticket first.', 409);
    await q(db.from('tickets').update({ status: 'deleted' }).eq('id', t.id));
    await actor.guild.channels.cache.get(t.channel_id)?.delete().catch((e) => log.error('ticket.delete', e));
    await audit.record(actor.guild.id, { actorId: actor.id, action: 'ticket.delete', targetId: String(t.number), source });
  }

  const list = (guildId) => q(db.from('tickets').select('id,number,channel_id,opener_id,category,status,claimed_by,closed_by,close_reason,created_at,closed_at')
    .eq('guild_id', guildId).order('id', { ascending: false }).limit(200));
  const transcript = async (guildId, id) => (await q(db.from('tickets').select('transcript').eq('guild_id', guildId).eq('id', Number(id) || 0).maybeSingle()))?.transcript ?? [];

  return { sendPanel, open, claim, close, reopen, remove, list, byChannel, transcript, isStaff };
}
