import { log } from '../errors.js';
import { P } from './guard.js';

const INVITE = /(discord\.(gg|io|me)|discord(app)?\.com\/invite)\/\S+/i;
const URL_RE = /(?:https?:\/\/|www\.)([^\s/<>?#]+)/gi;

/** Pure rule check so it can be unit tested. `recent` is this member's message history, newest last. */
export function violation(cfg, content, mentionCount, recent, now = Date.now()) {
  if (cfg.antiInvites && INVITE.test(content)) return 'invite';
  if (cfg.antiLinks) {
    for (const [, host] of content.matchAll(URL_RE)) {
      const h = host.toLowerCase().replace(/^.*@/, '').replace(/:\d+$/, '').replace(/\.$/, '');
      if (!cfg.allowedDomains.some((d) => h === d.toLowerCase() || h.endsWith(`.${d.toLowerCase()}`))) return 'link';
    }
  }
  const lower = content.toLowerCase();
  if (cfg.bannedWords.some((w) => lower.includes(w.toLowerCase()))) return 'word';
  if (cfg.maxMentions && mentionCount > cfg.maxMentions) return 'mentions';
  if (cfg.antiSpam && recent.filter((m) => now - m.at <= cfg.spamSeconds * 1000).length >= cfg.spamCount) return 'spam';
  if (cfg.antiDuplicate && content && recent.filter((m) => m.content === content && now - m.at <= 60_000).length >= cfg.duplicateCount) return 'duplicate';
  return null;
}

export function createProtection({ settings, audit, moderation }) {
  const history = new Map();

  /** Returns true when the message was blocked. */
  async function check(message, { edited = false } = {}) {
    const all = await settings.get(message.guild.id);
    const cfg = all.protection;
    if (!cfg.enabled || cfg.exemptChannelIds.includes(message.channelId)) return false;
    const member = message.member ?? await message.guild.members.fetch(message.author.id);
    if (member.permissions.has(P.ManageMessages) || cfg.exemptRoleIds.some((r) => member.roles.cache.has(r))) return false;

    const key = `${message.guild.id}:${member.id}`;
    const now = Date.now();
    const recent = (history.get(key) ?? []).filter((m) => now - m.at <= 60_000).slice(-40);
    // An edit is not a new message, so it never counts towards spam or duplicates.
    if (!edited) recent.push({ at: now, content: message.content });
    history.set(key, recent);
    if (history.size > 5000) history.delete(history.keys().next().value);

    const mentions = message.mentions.users.size + message.mentions.roles.size + (message.mentions.everyone ? 1 : 0);
    const kind = violation(edited ? { ...cfg, antiSpam: false, antiDuplicate: false } : cfg, message.content, mentions, recent, now);
    if (!kind) return false;

    await message.delete().catch((e) => log.error('protection.delete', e));
    await audit.record(message.guild.id, { actorId: message.client.user.id, action: `protection.${kind}`, targetId: member.id, details: { content: message.content.slice(0, 200) }, staff: false });
    try {
      if (cfg.action === 'warn') {
        await moderation.warn(message.guild.members.me, member.id, { reason: `Auto protection: ${kind}`, type: kind === 'spam' || kind === 'duplicate' ? 'spam' : 'rules', system: true });
      } else if (cfg.action === 'timeout' && member.moderatable) {
        await member.timeout(cfg.timeoutMinutes * 60_000, `Auto protection: ${kind}`);
      }
      if (kind === 'spam' || kind === 'duplicate') history.delete(key);
    } catch (e) { log.error('protection.action', e); }
    const ar = { invite: 'روابط الدعوة ممنوعة', link: 'الروابط ممنوعة', word: 'كلمة ممنوعة', mentions: 'منشن مزعج', spam: 'الرسائل المتكررة ممنوعة', duplicate: 'لا تكرر نفس الرسالة' };
    const notice = await message.channel.send({ content: `🛡️ <@${member.id}> ${all.general.language === 'en' ? `Message removed (${kind}).` : `${ar[kind]}.`}`, allowedMentions: { users: [member.id] } }).catch(() => null);
    if (notice) setTimeout(() => notice.delete().catch(() => {}), 6000).unref();
    return true;
  }
  return { check };
}
