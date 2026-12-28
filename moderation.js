import { q } from '../db.js';
import { AppError, log } from '../errors.js';
import { P, requirePerm, canTarget, fetchMember, textInput, intInput } from './guard.js';

export const VIOLATION_TYPES = ['warning', 'spam', 'insult', 'advertising', 'rules', 'other'];

export function createModeration({ db, settings, audit }) {
  const reasonOf = (r) => textInput(r || '—', 400, 'السبب', 'Reason');

  async function notify(member, text) { try { await member.send(text); } catch { /* DMs closed */ } }

  /** system=true is used by the protection filter; it skips actor permission checks. */
  async function warn(actor, userId, { reason, type = 'warning', points = 1, source = 'bot', system = false }) {
    if (!system) requirePerm(actor, P.ModerateMembers);
    const guild = actor.guild;
    const target = await fetchMember(guild, userId);
    if (!system) canTarget(actor, target);
    if (!VIOLATION_TYPES.includes(type)) throw new AppError('نوع مخالفة غير معروف.', 'Unknown violation type.');
    reason = reasonOf(reason);
    points = intInput(points, 1, 10, 'النقاط', 'Points');
    const row = await q(db.from('warnings').insert({ guild_id: guild.id, user_id: target.id, moderator_id: actor.id, type, points, reason }).select().single());
    const active = await q(db.from('warnings').select('points').eq('guild_id', guild.id).eq('user_id', target.id).eq('active', true));
    const total = active.reduce((s, w) => s + w.points, 0);
    await audit.record(guild.id, { actorId: actor.id, action: 'warn.add', targetId: target.id, details: { reason, type, points, total }, source, staff: !system });
    await notify(target, `⚠️ ${guild.name}: ${reason} (${total})`);

    // Escalation: fire only when this warning crosses a threshold.
    const m = (await settings.get(guild.id)).moderation;
    const crossed = (at) => at > 0 && total >= at && total - points < at;
    let escalation = null;
    try {
      if (crossed(m.banAt) && target.bannable) { await target.ban({ reason: 'Warning threshold' }); escalation = 'ban'; }
      else if (crossed(m.kickAt) && target.kickable) { await target.kick('Warning threshold'); escalation = 'kick'; }
      else if (crossed(m.muteAt) && target.moderatable) { await target.timeout(m.muteMinutes * 60_000, 'Warning threshold'); escalation = 'mute'; }
    } catch (e) { log.error('escalation', e); }
    if (escalation) await audit.record(guild.id, { actorId: guild.client.user.id, action: `mod.${escalation}`, targetId: target.id, details: { reason: 'auto escalation', total }, staff: false });
    return { warning: row, total, escalation };
  }

  async function removeWarning(actor, id, { source = 'bot' } = {}) {
    requirePerm(actor, P.ModerateMembers);
    const rows = await q(db.from('warnings').update({ active: false }).eq('id', intInput(id, 1, 1e12, 'رقم المخالفة', 'Warning id'))
      .eq('guild_id', actor.guild.id).eq('active', true).select());
    if (!rows.length) throw new AppError('المخالفة غير موجودة.', 'Warning not found.', 404);
    await audit.record(actor.guild.id, { actorId: actor.id, action: 'warn.remove', targetId: rows[0].user_id, details: { id: rows[0].id }, source });
    return rows[0];
  }

  function listWarnings(guildId, userId) {
    let query = db.from('warnings').select('*').eq('guild_id', guildId).order('id', { ascending: false }).limit(200);
    if (userId) query = query.eq('user_id', userId);
    return q(query);
  }

  /** action: ban | unban | kick | mute | unmute. minutes: mute length, or temporary ban length (0 = permanent). */
  async function act(actor, action, userId, { reason, minutes = 0, deleteDays = 0, source = 'bot' } = {}) {
    const need = { ban: P.BanMembers, unban: P.BanMembers, kick: P.KickMembers, mute: P.ModerateMembers, unmute: P.ModerateMembers };
    if (!Object.hasOwn(need, action)) throw new AppError('إجراء غير معروف.', 'Unknown action.');
    requirePerm(actor, need[action]);
    const guild = actor.guild;
    userId = String(userId);
    if (!/^\d{5,25}$/.test(userId)) throw new AppError('معرّف عضو غير صالح.', 'Invalid member id.');
    reason = reasonOf(reason);
    minutes = intInput(minutes || 0, 0, action === 'mute' ? 40320 : 525600, 'المدة', 'Duration');
    const auditReason = `${actor.user.tag}: ${reason}`.slice(0, 500);

    if (action === 'unban') {
      try { await guild.bans.remove(userId, auditReason); } catch (e) {
        if (e.code === 10026) throw new AppError('هذا المستخدم ليس محظوراً.', 'That user is not banned.', 404);
        throw e;
      }
      await q(db.from('temp_bans').delete().eq('guild_id', guild.id).eq('user_id', userId));
    } else {
      const target = await guild.members.fetch(userId).catch((e) => { if (e.code === 10007 || e.code === 10013) return null; throw e; });
      if (target) canTarget(actor, target);
      else if (action !== 'ban') throw new AppError('العضو غير موجود في السيرفر.', 'Member is not in this server.', 404);

      if (action === 'ban') {
        const days = intInput(deleteDays || 0, 0, 7, 'أيام حذف الرسائل', 'Delete days');
        if (target) await notify(target, `🔨 ${guild.name}: ${reason}`);
        await guild.bans.create(userId, { reason: auditReason, deleteMessageSeconds: days * 86400 });
        if (minutes) await q(db.from('temp_bans').upsert({ guild_id: guild.id, user_id: userId, expires_at: new Date(Date.now() + minutes * 60_000).toISOString() }));
        else await q(db.from('temp_bans').delete().eq('guild_id', guild.id).eq('user_id', userId));
      } else if (action === 'kick') {
        await notify(target, `👢 ${guild.name}: ${reason}`);
        await target.kick(auditReason);
      } else if (action === 'mute') {
        if (!minutes) throw new AppError('حدد مدة الإسكات بالدقائق.', 'Provide a mute duration in minutes.');
        if (target.permissions.has(P.Administrator)) throw new AppError('لا يسمح Discord بإسكات الإداريين.', 'Discord does not allow timing out administrators.', 403);
        await target.timeout(minutes * 60_000, auditReason);
      } else {
        await target.timeout(null, auditReason);
      }
    }
    await audit.record(guild.id, { actorId: actor.id, action: `mod.${action}`, targetId: userId, details: { reason, ...(minutes ? { minutes } : {}) }, source });
    return { ok: true };
  }

  async function expireTempBans(client) {
    const due = await q(db.from('temp_bans').select('*').lte('expires_at', new Date().toISOString()).limit(50));
    for (const b of due) {
      const guild = client.guilds.cache.get(b.guild_id);
      if (!guild) continue;
      try { await guild.bans.remove(b.user_id, 'Temporary ban expired'); }
      catch (e) { if (e.code !== 10026) { log.error('tempban', e); continue; } }
      await q(db.from('temp_bans').delete().eq('guild_id', b.guild_id).eq('user_id', b.user_id));
      await audit.record(b.guild_id, { actorId: client.user.id, action: 'mod.unban', targetId: b.user_id, details: { reason: 'expired' }, staff: false });
    }
  }

  return { warn, removeWarning, listWarnings, act, expireTempBans };
}
