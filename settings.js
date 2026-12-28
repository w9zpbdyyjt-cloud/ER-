import { q } from './db.js';
import { AppError } from './errors.js';

// Field types: bool, int[min,max], str[max], channel, role, roles, channels, list, enum
const S = {
  general: { language: ['enum', ['ar', 'en'], 'ar'], logChannelId: ['channel'] },
  welcome: {
    enabled: ['bool', false], channelId: ['channel'], message: ['str', 1500, 'أهلاً {user} في **{server}**! أنت العضو رقم {count}.'],
    color: ['color', '#0f7a4f'], autoRoleId: ['role'], dmMessage: ['str', 1500, ''],
  },
  leave: { enabled: ['bool', false], channelId: ['channel'], message: ['str', 1500, 'غادرنا **{username}**. أصبحنا {count} عضواً.'], color: ['color', '#7a1f1f'] },
  levels: {
    enabled: ['bool', true], xpMin: ['int', 1, 1000, 15], xpMax: ['int', 1, 1000, 25], cooldown: ['int', 0, 3600, 60],
    announce: ['bool', true], announceChannelId: ['channel'], pointsPerLevel: ['int', 0, 100000, 10],
    ignoredChannelIds: ['channels'], rewards: ['rewards'],
  },
  tickets: {
    categoryId: ['category'], closedCategoryId: ['category'], staffRoleIds: ['roles'], maxOpen: ['int', 1, 10, 1],
    categories: ['list', 25, 80, ['دعم فني', 'شكوى', 'استفسار']],
    welcomeMessage: ['str', 1500, 'شكراً لتواصلك. سيقوم فريق الدعم بالرد عليك قريباً.'],
  },
  suggestions: { enabled: ['bool', true], channelId: ['channel'] },
  moderation: {
    muteAt: ['int', 0, 100, 3], muteMinutes: ['int', 1, 40320, 60], kickAt: ['int', 0, 100, 0], banAt: ['int', 0, 100, 0],
  },
  protection: {
    enabled: ['bool', false], antiSpam: ['bool', true], spamCount: ['int', 3, 30, 6], spamSeconds: ['int', 2, 60, 5],
    antiDuplicate: ['bool', true], duplicateCount: ['int', 2, 20, 4], antiLinks: ['bool', false], antiInvites: ['bool', true],
    allowedDomains: ['list', 50, 100, []], bannedWords: ['list', 200, 60, []], maxMentions: ['int', 0, 50, 5],
    action: ['enum', ['delete', 'warn', 'timeout'], 'delete'], timeoutMinutes: ['int', 1, 40320, 10],
    exemptRoleIds: ['roles'], exemptChannelIds: ['channels'],
  },
};
export const schema = S;

const ID = /^\d{5,25}$/;
const bad = (path) => new AppError(`قيمة غير صالحة: ${path}`, `Invalid value: ${path}`);

function defaultOf([type, a, b, c]) {
  if (type === 'bool' || type === 'color') return a;
  if (type === 'int' || type === 'list') return c;
  if (type === 'str' || type === 'enum') return b;
  if (type === 'roles' || type === 'channels' || type === 'rewards') return [];
  return null;
}

export function defaults() {
  return Object.fromEntries(Object.entries(S).map(([sec, fields]) =>
    [sec, Object.fromEntries(Object.entries(fields).map(([k, spec]) => [k, structuredClone(defaultOf(spec))]))]));
}

/** Validates one value against its spec; guild is used to make sure ids belong to this server. */
function clean([type, a, b], value, guild, path) {
  const channel = (id, kinds) => {
    const ch = guild.channels.cache.get(id);
    if (!ID.test(id) || !ch || !kinds.includes(ch.type)) throw bad(path);
    return id;
  };
  const role = (id) => { if (!ID.test(id) || !guild.roles.cache.has(id) || id === guild.id) throw bad(path); return id; };
  const arr = () => { if (!Array.isArray(value)) throw bad(path); return value; };
  switch (type) {
    case 'bool': if (typeof value !== 'boolean') throw bad(path); return value;
    case 'int': { const n = Number(value); if (value === '' || value === null || !Number.isInteger(n) || n < a || n > b) throw bad(path); return n; }
    case 'str': if (typeof value !== 'string' || value.length > a) throw bad(path); return value;
    case 'color': if (!/^#[0-9a-f]{6}$/i.test(value)) throw bad(path); return value;
    case 'enum': if (!a.includes(value)) throw bad(path); return value;
    case 'channel': return value ? channel(value, [0, 5]) : null;
    case 'category': return value ? channel(value, [4]) : null;
    case 'role': return value ? role(value) : null;
    case 'roles': return arr().map(role);
    case 'channels': return arr().map((id) => channel(id, [0, 2, 4, 5]));
    case 'list': {
      const out = [...new Set(arr().map((x) => String(x).trim()).filter(Boolean))];
      if (out.length > a || out.some((x) => x.length > b)) throw bad(path);
      return out;
    }
    case 'rewards': return arr().map((r) => {
      const level = Number(r?.level);
      if (!Number.isInteger(level) || level < 1 || level > 500) throw bad(path);
      return { level, roleId: role(r.roleId) };
    });
    default: throw bad(path);
  }
}

export function createSettings(db) {
  const cache = new Map();
  async function get(guildId) {
    const hit = cache.get(guildId);
    if (hit && Date.now() - hit.at < 30_000) return hit.value;
    const row = await q(db.from('guild_settings').select('data').eq('guild_id', guildId).maybeSingle());
    const value = defaults();
    for (const [sec, vals] of Object.entries(row?.data || {})) if (value[sec]) Object.assign(value[sec], vals);
    cache.set(guildId, { at: Date.now(), value });
    return value;
  }
  async function update(guild, section, patch) {
    const fields = S[section];
    if (!Object.hasOwn(S, section) || !patch || typeof patch !== 'object') throw bad(section);
    const current = structuredClone(await get(guild.id));
    for (const [key, value] of Object.entries(patch)) {
      if (!Object.hasOwn(fields, key)) throw bad(`${section}.${key}`);
      current[section][key] = clean(fields[key], value, guild, `${section}.${key}`);
    }
    if (section === 'tickets' && !current.tickets.categories.length) throw bad('tickets.categories');
    if (section === 'levels' && current.levels.xpMin > current.levels.xpMax) throw bad('levels.xpMin > levels.xpMax');
    await q(db.from('guild_settings').upsert({ guild_id: guild.id, data: current, updated_at: new Date().toISOString() }));
    cache.set(guild.id, { at: Date.now(), value: current });
    return current;
  }
  return { get, update };
}
