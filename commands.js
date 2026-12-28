import { SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits as P, ChannelType } from 'discord.js';
import { VIOLATION_TYPES } from '../services/moderation.js';
import { STATUSES } from '../services/suggestions.js';
import { AppError } from '../errors.js';

// Discord has no Arabic command localization, so descriptions carry both languages.
const help = new Map(); // name -> [ar, en], used by /help
const cmd = (name, en, ar) => {
  help.set(name, [ar, en]);
  return new SlashCommandBuilder().setName(name).setDescription(`${en} — ${ar}`.slice(0, 100)).setContexts(0);
};
const member = (o, required = true) => o.setName('member').setDescription('Member / العضو').setRequired(required);
const reason = (o) => o.setName('reason').setDescription('Reason / السبب').setMaxLength(400);
const green = (title, description) => new EmbedBuilder().setColor(0x0f7a4f).setTitle(title).setDescription(description || '—');

/** Each entry: data (slash definition) + run(interaction, services, L) returning a reply payload or string. */
export const commands = [
  { data: cmd('ping', 'Bot latency', 'سرعة استجابة البوت'),
    run: (i) => `🏓 ${Math.max(0, Math.round(i.client.ws.ping))}ms` },

  { data: cmd('help', 'List commands', 'قائمة الأوامر'),
    run: (i, s, L) => ({ embeds: [green('MA CONTROL CENTER', commands.map((c) => `\`/${c.data.name}\` — ${L(...help.get(c.data.name))}`).join('\n') + `\n\n🌐 ${s.config.baseUrl}`)] }) },

  { data: cmd('warn', 'Warn a member', 'تحذير عضو').setDefaultMemberPermissions(P.ModerateMembers)
      .addUserOption(member).addStringOption((o) => reason(o).setRequired(true))
      .addStringOption((o) => o.setName('type').setDescription('Violation type / النوع').addChoices(...VIOLATION_TYPES.map((v) => ({ name: v, value: v }))))
      .addIntegerOption((o) => o.setName('points').setDescription('Points / النقاط').setMinValue(1).setMaxValue(10)),
    async run(i, s, L) {
      const r = await s.moderation.warn(i.member, i.options.getUser('member').id, {
        reason: i.options.getString('reason'), type: i.options.getString('type') ?? 'warning', points: i.options.getInteger('points') ?? 1,
      });
      return L(`⚠️ تم التحذير (#${r.warning.id}). مجموع النقاط: ${r.total}${r.escalation ? ` — عقوبة تلقائية: ${r.escalation}` : ''}`,
        `⚠️ Warned (#${r.warning.id}). Total points: ${r.total}${r.escalation ? ` — auto action: ${r.escalation}` : ''}`);
    } },

  { data: cmd('warnings', 'Show a member’s warnings', 'عرض مخالفات عضو').setDefaultMemberPermissions(P.ModerateMembers).addUserOption(member),
    async run(i, s, L) {
      if (!i.member.permissions.has(P.ModerateMembers)) throw new AppError('ليست لديك الصلاحية.', 'Missing permission.', 403);
      const user = i.options.getUser('member');
      const rows = (await s.moderation.listWarnings(i.guildId, user.id)).filter((w) => w.active).slice(0, 15);
      return { embeds: [green(`⚠️ ${user.username}`, rows.map((w) => `**#${w.id}** [${w.type}] ${w.reason.slice(0, 150)} (+${w.points}) — <@${w.moderator_id}>`).join('\n') || L('لا توجد مخالفات.', 'No warnings.'))] };
    } },

  { data: cmd('unwarn', 'Remove a warning', 'إزالة مخالفة').setDefaultMemberPermissions(P.ModerateMembers)
      .addIntegerOption((o) => o.setName('id').setDescription('Warning id / رقم المخالفة').setRequired(true).setMinValue(1)),
    async run(i, s, L) { await s.moderation.removeWarning(i.member, i.options.getInteger('id')); return L('✅ أزيلت المخالفة.', '✅ Warning removed.'); } },

  ...[
    ['ban', 'Ban a member', 'حظر عضو', P.BanMembers],
    ['unban', 'Unban a user', 'فك الحظر', P.BanMembers],
    ['kick', 'Kick a member', 'طرد عضو', P.KickMembers],
    ['mute', 'Timeout a member', 'إسكات عضو', P.ModerateMembers],
    ['unmute', 'Remove timeout', 'فك الإسكات', P.ModerateMembers],
  ].map(([name, en, ar, perm]) => {
    const data = cmd(name, en, ar).setDefaultMemberPermissions(perm).addUserOption(member);
    if (name === 'mute') data.addIntegerOption((o) => o.setName('minutes').setDescription('Minutes / الدقائق').setRequired(true).setMinValue(1).setMaxValue(40320));
    data.addStringOption(reason);
    if (name === 'ban') {
      data.addIntegerOption((o) => o.setName('minutes').setDescription('Temporary ban minutes / حظر مؤقت').setMinValue(1).setMaxValue(525600));
      data.addIntegerOption((o) => o.setName('delete_days').setDescription('Delete messages (days) / حذف الرسائل').setMinValue(0).setMaxValue(7));
    }
    return { data, async run(i, s, L) {
      await s.moderation.act(i.member, name, i.options.getUser('member').id, {
        reason: i.options.getString('reason'), minutes: i.options.getInteger('minutes') ?? 0, deleteDays: i.options.getInteger('delete_days') ?? 0,
      });
      return L(`✅ تم تنفيذ: ${ar}`, `✅ Done: ${name}`);
    } };
  }),

  { data: cmd('role', 'Manage roles', 'إدارة الرتب').setDefaultMemberPermissions(P.ManageRoles)
      .addSubcommand((c) => c.setName('give').setDescription('Give a role').addUserOption(member).addRoleOption((o) => o.setName('role').setDescription('Role').setRequired(true)))
      .addSubcommand((c) => c.setName('take').setDescription('Remove a role').addUserOption(member).addRoleOption((o) => o.setName('role').setDescription('Role').setRequired(true)))
      .addSubcommand((c) => c.setName('create').setDescription('Create a role').addStringOption((o) => o.setName('name').setDescription('Name').setRequired(true).setMaxLength(100)).addStringOption((o) => o.setName('color').setDescription('#RRGGBB')))
      .addSubcommand((c) => c.setName('delete').setDescription('Delete a role').addRoleOption((o) => o.setName('role').setDescription('Role').setRequired(true))),
    async run(i, s, L) {
      const sub = i.options.getSubcommand();
      if (sub === 'create') await s.manage.createRole(i.member, { name: i.options.getString('name'), color: i.options.getString('color') ?? undefined });
      else if (sub === 'delete') await s.manage.deleteRole(i.member, i.options.getRole('role').id);
      else await s.manage.setMemberRole(i.member, i.options.getUser('member').id, i.options.getRole('role').id, sub === 'give');
      return L('✅ تم.', '✅ Done.');
    } },

  { data: cmd('channel', 'Manage channels', 'إدارة القنوات').setDefaultMemberPermissions(P.ManageChannels)
      .addSubcommand((c) => c.setName('create').setDescription('Create a channel').addStringOption((o) => o.setName('name').setDescription('Name').setRequired(true).setMaxLength(100))
        .addStringOption((o) => o.setName('type').setDescription('Type').addChoices({ name: 'text', value: 'text' }, { name: 'voice', value: 'voice' }, { name: 'category', value: 'category' })))
      .addSubcommand((c) => c.setName('lock').setDescription('Lock this channel'))
      .addSubcommand((c) => c.setName('unlock').setDescription('Unlock this channel'))
      .addSubcommand((c) => c.setName('slowmode').setDescription('Set slowmode').addIntegerOption((o) => o.setName('seconds').setDescription('Seconds').setRequired(true).setMinValue(0).setMaxValue(21600))),
    async run(i, s, L) {
      const sub = i.options.getSubcommand();
      if (sub === 'create') {
        const ch = await s.manage.createChannel(i.member, { name: i.options.getString('name'), type: i.options.getString('type') ?? 'text' });
        return `✅ <#${ch.id}>`;
      }
      await s.manage.editChannel(i.member, i.channelId, sub === 'slowmode' ? { slowmode: i.options.getInteger('seconds') } : { locked: sub === 'lock' });
      return L('✅ تم.', '✅ Done.');
    } },

  { data: cmd('ticket', 'Support tickets', 'تذاكر الدعم')
      .addSubcommand((c) => c.setName('panel').setDescription('Post the ticket panel here'))
      .addSubcommand((c) => c.setName('claim').setDescription('Claim this ticket'))
      .addSubcommand((c) => c.setName('close').setDescription('Close this ticket').addStringOption(reason))
      .addSubcommand((c) => c.setName('reopen').setDescription('Reopen this ticket')),
    async run(i, s, L) {
      const sub = i.options.getSubcommand();
      if (sub === 'panel') await s.tickets.sendPanel(i.member, i.channelId);
      else {
        const t = await s.tickets.byChannel(i.channelId);
        if (!t) throw new AppError('استخدم الأمر داخل قناة تذكرة.', 'Use this inside a ticket channel.');
        if (sub === 'claim') await s.tickets.claim(i.member, t.id);
        else if (sub === 'close') await s.tickets.close(i.member, t.id, { reason: i.options.getString('reason') ?? '' });
        else await s.tickets.reopen(i.member, t.id);
      }
      return L('✅ تم.', '✅ Done.');
    } },

  { data: cmd('apply', 'Staff application panel', 'لوحة التقديم للإدارة').setDefaultMemberPermissions(P.ManageGuild)
      .addIntegerOption((o) => o.setName('form').setDescription('Form id / رقم النموذج').setRequired(true).setMinValue(1)),
    async run(i, s, L) { await s.applications.sendPanel(i.member, i.options.getInteger('form'), i.channelId); return L('✅ نُشرت لوحة التقديم.', '✅ Panel posted.'); } },

  { data: cmd('suggest', 'Send a suggestion', 'أرسل اقتراحاً')
      .addStringOption((o) => o.setName('idea').setDescription('Your idea / فكرتك').setRequired(true).setMaxLength(2000)),
    async run(i, s, L) { const x = await s.suggestions.create(i.member, i.options.getString('idea')); return L(`✅ أُرسل اقتراحك #${x.id}`, `✅ Suggestion #${x.id} sent`); } },

  { data: cmd('suggestion', 'Decide on a suggestion', 'الرد على اقتراح').setDefaultMemberPermissions(P.ManageGuild)
      .addIntegerOption((o) => o.setName('id').setDescription('Id').setRequired(true).setMinValue(1))
      .addStringOption((o) => o.setName('status').setDescription('Status').setRequired(true).addChoices(...STATUSES.map((v) => ({ name: v, value: v }))))
      .addStringOption((o) => o.setName('note').setDescription('Note').setMaxLength(500)),
    async run(i, s, L) { await s.suggestions.setStatus(i.member, i.options.getInteger('id'), i.options.getString('status'), i.options.getString('note') ?? ''); return L('✅ تم التحديث.', '✅ Updated.'); } },

  { data: cmd('rank', 'Your level and points', 'مستواك ونقاطك').addUserOption((o) => member(o, false)),
    async run(i, s, L) {
      const user = i.options.getUser('member') ?? i.user;
      const p = await s.levels.profile(i.guildId, user.id);
      return { embeds: [green(`🏅 ${user.username}`, L(`المستوى: **${p.level}**\nXP: ${p.xp} / ${p.next}\nالنقاط: ${p.points}`, `Level: **${p.level}**\nXP: ${p.xp} / ${p.next}\nPoints: ${p.points}`))] };
    } },

  { data: cmd('leaderboard', 'Top members', 'المتصدرون'),
    async run(i, s, L) {
      const rows = await s.levels.leaderboard(i.guildId);
      return { embeds: [green('🏆 Leaderboard', rows.map((r, n) => `**${n + 1}.** <@${r.user_id}> — Lv ${r.level} • ${r.xp} XP • ${r.points} pts`).join('\n') || L('لا بيانات بعد.', 'No data yet.'))] };
    } },

  { data: cmd('points', 'Add or remove points', 'إضافة أو خصم نقاط').setDefaultMemberPermissions(P.ManageGuild).addUserOption(member)
      .addIntegerOption((o) => o.setName('amount').setDescription('Negative to remove / سالب للخصم').setRequired(true).setMinValue(-1000000).setMaxValue(1000000)),
    async run(i, s, L) { const n = await s.levels.givePoints(i.member, i.options.getUser('member').id, i.options.getInteger('amount')); return L(`✅ الرصيد: ${n}`, `✅ Balance: ${n}`); } },

  { data: cmd('rate', 'Rate a staff member', 'قيّم أحد الإداريين').addUserOption(member)
      .addIntegerOption((o) => o.setName('stars').setDescription('1-5').setRequired(true).setMinValue(1).setMaxValue(5))
      .addStringOption((o) => o.setName('comment').setDescription('Comment / تعليق').setMaxLength(500)),
    async run(i, s, L) {
      const target = await i.guild.members.fetch(i.options.getUser('member').id);
      const cfg = await s.settings.get(i.guildId);
      await s.ratings.rateStaff(i.member, target, i.options.getInteger('stars'), i.options.getString('comment') ?? '', cfg.tickets.staffRoleIds);
      return L('✅ شكراً لتقييمك.', '✅ Thanks for rating.');
    } },

  { data: cmd('setlog', 'Set the log channel', 'تحديد قناة السجلات').setDefaultMemberPermissions(P.ManageGuild)
      .addChannelOption((o) => o.setName('channel').setDescription('Channel').setRequired(true).addChannelTypes(ChannelType.GuildText)),
    async run(i, s, L) {
      if (!i.member.permissions.has(P.ManageGuild)) throw new AppError('ليست لديك الصلاحية.', 'Missing permission.', 403);
      const id = i.options.getChannel('channel').id;
      await s.settings.update(i.guild, 'general', { logChannelId: id });
      await s.audit.record(i.guildId, { actorId: i.user.id, action: 'settings.general', details: { logChannelId: id } });
      return L('✅ تم.', '✅ Done.');
    } },
];
