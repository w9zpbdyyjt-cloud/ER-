import { PermissionFlagsBits as P } from 'discord.js';
import { AppError } from '../errors.js';

export { P };
const deny = (ar, en) => new AppError(ar, en, 403);

export function requirePerm(member, flag) {
  if (!member.permissions.has(flag)) throw deny('ليست لديك الصلاحية لتنفيذ هذا الإجراء.', 'You do not have permission to do that.');
}

/** Actor must outrank the target, and so must the bot. */
export function canTarget(actor, target) {
  const guild = actor.guild;
  if (target.id === actor.id) throw deny('لا يمكنك تنفيذ الإجراء على نفسك.', 'You cannot target yourself.');
  if (target.id === guild.ownerId) throw deny('لا يمكن تنفيذ الإجراء على مالك السيرفر.', 'You cannot target the server owner.');
  if (target.id === guild.client.user.id) throw deny('لا يمكن تنفيذ الإجراء على البوت.', 'You cannot target the bot.');
  if (actor.id !== guild.ownerId && actor.roles.highest.comparePositionTo(target.roles.highest) <= 0) {
    throw deny('رتبة العضو مساوية أو أعلى من رتبتك.', 'That member has an equal or higher role than you.');
  }
  if (guild.members.me.roles.highest.comparePositionTo(target.roles.highest) <= 0) {
    throw deny('رتبة العضو أعلى من رتبة البوت.', "That member's role is above the bot's role.");
  }
}

/** A role the actor may create/edit/delete/assign. */
export function canManageRole(actor, role) {
  const guild = actor.guild;
  if (role.id === guild.id || role.managed) throw deny('لا يمكن إدارة هذه الرتبة.', 'This role cannot be managed.');
  if (actor.id !== guild.ownerId && actor.roles.highest.comparePositionTo(role) <= 0) {
    throw deny('الرتبة مساوية أو أعلى من رتبتك.', 'That role is equal to or above yours.');
  }
  if (guild.members.me.roles.highest.comparePositionTo(role) <= 0) {
    throw deny('الرتبة أعلى من رتبة البوت.', "That role is above the bot's role.");
  }
}

export async function fetchMember(guild, userId) {
  if (!/^\d{5,25}$/.test(String(userId))) throw new AppError('معرّف عضو غير صالح.', 'Invalid member id.');
  try {
    return await guild.members.fetch(String(userId));
  } catch (e) {
    if (e.code === 10007 || e.code === 10013) throw new AppError('العضو غير موجود في السيرفر.', 'Member is not in this server.', 404);
    throw e;
  }
}

/** Discord rate-limits "request all members", so only ask when the cache is incomplete. */
export async function allMembers(guild) {
  if (guild.members.cache.size >= guild.memberCount) return guild.members.cache;
  return guild.members.fetch({ time: 10_000 }).catch(() => guild.members.cache);
}

export function textInput(value, max, ar, en, { required = true } = {}) {
  const s = String(value ?? '').trim();
  if ((required && !s) || s.length > max) throw new AppError(`${ar}: مطلوب وبحد أقصى ${max} حرفاً.`, `${en}: required, max ${max} characters.`);
  return s;
}

export function intInput(value, min, max, ar, en) {
  const n = Number(value);
  if (value === '' || value === null || value === undefined || !Number.isInteger(n) || n < min || n > max) {
    throw new AppError(`${ar}: رقم بين ${min} و ${max}.`, `${en}: a number from ${min} to ${max}.`);
  }
  return n;
}
