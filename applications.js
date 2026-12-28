import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, ModalBuilder, TextInputBuilder, TextInputStyle } from 'discord.js';
import { q, isDuplicate } from '../db.js';
import { AppError, log } from '../errors.js';
import { P, requirePerm, canManageRole, textInput } from './guard.js';

export const PAGE = 5; // Discord allows 5 inputs per modal.

export function createApplications({ db, settings, audit }) {
  const drafts = new Map(); // `${formId}:${userId}` -> { answers, at }
  const L = (lang, ar, en) => (lang === 'en' ? en : ar);

  async function getForm(guildId, id) {
    const f = await q(db.from('application_forms').select('*').eq('guild_id', guildId).eq('id', Number(id) || 0).maybeSingle());
    if (!f) throw new AppError('نموذج التقديم غير موجود.', 'Application form not found.', 404);
    return f;
  }
  const listForms = (guildId) => q(db.from('application_forms').select('*').eq('guild_id', guildId).order('id'));
  const list = (guildId) => q(db.from('applications').select('*').eq('guild_id', guildId).order('id', { ascending: false }).limit(200));

  async function saveForm(actor, id, input, source = 'web') {
    requirePerm(actor, P.ManageGuild);
    const guild = actor.guild;
    const questions = (Array.isArray(input.questions) ? input.questions : []).map((x) => String(x).trim()).filter(Boolean);
    if (!questions.length || questions.length > 20 || questions.some((x) => x.length > 300)) {
      throw new AppError('أضف من سؤال إلى 20 سؤالاً (300 حرف كحد أقصى للسؤال).', 'Provide 1–20 questions (max 300 characters each).');
    }
    if (input.acceptRoleId) {
      const role = guild.roles.cache.get(input.acceptRoleId);
      if (!role) throw new AppError('الرتبة غير موجودة.', 'Role not found.', 404);
      requirePerm(actor, P.ManageRoles);
      canManageRole(actor, role);
    }
    if (input.reviewChannelId && !guild.channels.cache.get(input.reviewChannelId)?.isTextBased()) throw new AppError('قناة المراجعة غير صالحة.', 'Invalid review channel.');
    const row = {
      guild_id: guild.id, title: textInput(input.title, 45, 'العنوان', 'Title'), questions, open: input.open !== false,
      accept_role_id: input.acceptRoleId || null, review_channel_id: input.reviewChannelId || null,
    };
    let saved;
    if (id) {
      await getForm(guild.id, id);
      saved = await q(db.from('application_forms').update(row).eq('id', Number(id)).eq('guild_id', guild.id).select().single());
    } else saved = await q(db.from('application_forms').insert(row).select().single());
    await audit.record(guild.id, { actorId: actor.id, action: 'application.form', targetId: String(saved.id), details: { title: saved.title }, source });
    return saved;
  }

  async function deleteForm(actor, id, source = 'web') {
    requirePerm(actor, P.ManageGuild);
    await getForm(actor.guild.id, id);
    await q(db.from('application_forms').delete().eq('id', Number(id)).eq('guild_id', actor.guild.id));
    await audit.record(actor.guild.id, { actorId: actor.id, action: 'application.form_delete', targetId: String(id), source });
  }

  async function sendPanel(actor, formId, channelId, source = 'bot') {
    requirePerm(actor, P.ManageGuild);
    const form = await getForm(actor.guild.id, formId);
    const lang = (await settings.get(actor.guild.id)).general.language;
    const channel = actor.guild.channels.cache.get(channelId);
    if (!channel?.isTextBased()) throw new AppError('اختر قناة نصية.', 'Choose a text channel.');
    await channel.send({
      embeds: [new EmbedBuilder().setColor(0x0f7a4f).setTitle(`📝 ${form.title}`).setDescription(L(lang, 'اضغط الزر للتقديم.', 'Press the button to apply.'))],
      components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`apply:start:${form.id}`).setLabel(L(lang, 'قدّم الآن', 'Apply')).setStyle(ButtonStyle.Success))],
    });
    await audit.record(actor.guild.id, { actorId: actor.id, action: 'application.panel', targetId: String(form.id), source });
  }

  async function modal(member, formId, page) {
    const form = await getForm(member.guild.id, formId);
    if (!form.open) throw new AppError('التقديم مغلق حالياً.', 'Applications are closed.', 409);
    const pending = await q(db.from('applications').select('id').eq('form_id', form.id).eq('user_id', member.id).eq('status', 'pending'));
    if (pending.length) throw new AppError('لديك طلب قيد المراجعة.', 'You already have a pending application.', 409);
    const questions = form.questions.slice(page * PAGE, (page + 1) * PAGE);
    if (!questions.length) throw new AppError('انتهت صلاحية الطلب، ابدأ من جديد.', 'This step expired, please start again.', 409);
    const m = new ModalBuilder().setCustomId(`apply:submit:${form.id}:${page}`).setTitle(form.title.slice(0, 45));
    questions.forEach((text, i) => {
      // Labels are limited to 45 characters; the full question goes in the placeholder when longer.
      const input = new TextInputBuilder().setCustomId(`q${i}`).setStyle(TextInputStyle.Paragraph).setMaxLength(700).setRequired(true)
        .setLabel(text.length > 45 ? `${text.slice(0, 44)}…` : text);
      if (text.length > 45) input.setPlaceholder(text.slice(0, 100));
      m.addComponents(new ActionRowBuilder().addComponents(input));
    });
    return m;
  }

  /** Returns { done:false, next } when more pages remain. */
  async function submitPage(member, formId, page, values) {
    const form = await getForm(member.guild.id, formId);
    const key = `${form.id}:${member.id}`;
    for (const [k, d] of drafts) if (Date.now() - d.at > 3600_000) drafts.delete(k);
    const draft = page === 0 ? { answers: [], at: Date.now() } : drafts.get(key);
    if (!draft || draft.answers.length < page * PAGE) throw new AppError('انتهت صلاحية الطلب، ابدأ من جديد.', 'This step expired, please start again.', 409);
    const questions = form.questions.slice(page * PAGE, (page + 1) * PAGE);
    draft.answers.splice(page * PAGE, PAGE, ...questions.map((question, i) => ({ question, answer: values[i] ?? '' })));
    drafts.set(key, draft);
    if ((page + 1) * PAGE < form.questions.length) return { done: false, next: page + 1 };

    let row;
    try {
      row = await q(db.from('applications').insert({ form_id: form.id, guild_id: member.guild.id, user_id: member.id, answers: draft.answers }).select().single());
    } catch (e) {
      if (isDuplicate(e)) throw new AppError('لديك طلب قيد المراجعة.', 'You already have a pending application.', 409);
      throw e;
    }
    drafts.delete(key);
    const lang = (await settings.get(member.guild.id)).general.language;
    const channel = member.guild.channels.cache.get(form.review_channel_id);
    if (channel) {
      const body = row.answers.map((a, i) => `**${i + 1}. ${a.question}**\n${a.answer}`).join('\n\n');
      // One embed holds 4096 characters; long applications are completed in the dashboard.
      const more = L(lang, '\n\n… الإجابات كاملة في لوحة التحكم.', '\n\n… full answers in the dashboard.');
      const embeds = [new EmbedBuilder().setColor(0x0f7a4f).setTitle(`${form.title} — #${row.id}`)
        .setDescription(body.length > 4000 ? body.slice(0, 4000 - more.length) + more : body)];
      await channel.send({
        content: `<@${member.id}>`, embeds, allowedMentions: { parse: [] },
        components: [new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId(`apply:accept:${row.id}`).setLabel(L(lang, 'قبول', 'Accept')).setStyle(ButtonStyle.Success),
          new ButtonBuilder().setCustomId(`apply:reject:${row.id}`).setLabel(L(lang, 'رفض', 'Reject')).setStyle(ButtonStyle.Danger))],
      }).catch((e) => log.error('application.review', e));
    }
    await audit.record(member.guild.id, { actorId: member.id, action: 'application.submit', targetId: String(row.id), staff: false });
    return { done: true, application: row };
  }

  async function review(actor, id, decision, note = '', source = 'bot') {
    requirePerm(actor, P.ManageGuild);
    if (!['accepted', 'rejected'].includes(decision)) throw new AppError('قرار غير صالح.', 'Invalid decision.');
    const guild = actor.guild;
    const app = await q(db.from('applications').select('*').eq('guild_id', guild.id).eq('id', Number(id) || 0).maybeSingle());
    if (!app) throw new AppError('الطلب غير موجود.', 'Application not found.', 404);
    if (app.user_id === actor.id) throw new AppError('لا يمكنك مراجعة طلبك.', 'You cannot review your own application.', 403);
    const form = await getForm(guild.id, app.form_id);
    const applicant = await guild.members.fetch(app.user_id).catch(() => null);
    const role = decision === 'accepted' && form.accept_role_id ? guild.roles.cache.get(form.accept_role_id) : null;
    if (role) { requirePerm(actor, P.ManageRoles); canManageRole(actor, role); }
    note = textInput(note, 400, 'الملاحظة', 'Note', { required: false });
    const rows = await q(db.from('applications').update({ status: decision, reviewer_id: actor.id, note, reviewed_at: new Date().toISOString() })
      .eq('id', app.id).eq('status', 'pending').select());
    if (!rows.length) throw new AppError('تمت مراجعة الطلب مسبقاً.', 'This application was already reviewed.', 409);
    let roleGiven = false;
    if (role && applicant) {
      try { await applicant.roles.add(role, `Application #${app.id}`); roleGiven = true; }
      catch (e) {
        await q(db.from('applications').update({ status: 'pending', reviewer_id: null, reviewed_at: null }).eq('id', app.id));
        throw e;
      }
    }
    const lang = (await settings.get(guild.id)).general.language;
    await applicant?.send(`${guild.name} — ${form.title}: ${decision === 'accepted' ? L(lang, '✅ تم قبولك', '✅ Accepted') : L(lang, '❌ تم الرفض', '❌ Rejected')}${note ? `\n${note}` : ''}`).catch(() => {});
    await audit.record(guild.id, { actorId: actor.id, action: `application.${decision}`, targetId: app.user_id, details: { id: app.id, roleGiven }, source });
    return rows[0];
  }

  return { getForm, listForms, list, saveForm, deleteForm, sendPanel, modal, submitPage, review };
}
