import { ChannelType, PermissionsBitField } from 'discord.js';
import { AppError } from '../errors.js';
import { P, requirePerm, canTarget, canManageRole, fetchMember, textInput, intInput } from './guard.js';

/** Roles and channels management. */
export function createManage({ audit }) {
  function getRole(guild, id) {
    const role = guild.roles.cache.get(String(id));
    if (!role) throw new AppError('الرتبة غير موجودة.', 'Role not found.', 404);
    return role;
  }
  function roleData(actor, input, existing) {
    const data = {};
    if (input.name !== undefined) data.name = textInput(input.name, 100, 'اسم الرتبة', 'Role name');
    if (input.color !== undefined) {
      if (!/^#[0-9a-f]{6}$/i.test(input.color)) throw new AppError('لون غير صالح.', 'Invalid color.');
      data.colors = { primaryColor: parseInt(input.color.slice(1), 16) };
    }
    if (input.hoist !== undefined) data.hoist = Boolean(input.hoist);
    if (input.mentionable !== undefined) data.mentionable = Boolean(input.mentionable);
    if (input.permissions !== undefined) {
      if (!Array.isArray(input.permissions) || input.permissions.some((p) => !Object.hasOwn(P, p))) throw new AppError('صلاحيات غير صالحة.', 'Invalid permissions.');
      const next = new PermissionsBitField(input.permissions);
      const before = existing?.permissions ?? new PermissionsBitField(0n);
      // Nobody can hand out (or strip) a permission they do not hold themselves.
      const changed = new PermissionsBitField(next.bitfield ^ before.bitfield);
      for (const who of [actor, actor.guild.members.me]) {
        if (changed.toArray().some((p) => !who.permissions.has(P[p]))) {
          throw new AppError('لا يمكنك تعديل صلاحية لا تملكها أنت أو البوت.', 'You cannot change a permission that you or the bot do not have.', 403);
        }
      }
      data.permissions = next.bitfield;
    }
    return data;
  }

  return {
    async createRole(actor, input, source = 'bot') {
      requirePerm(actor, P.ManageRoles);
      const data = roleData(actor, { ...input, name: input.name ?? '' });
      data.permissions ??= 0n;
      const role = await actor.guild.roles.create({ ...data, reason: actor.user.tag });
      await audit.record(actor.guild.id, { actorId: actor.id, action: 'role.create', targetId: role.id, details: { name: role.name }, source });
      return role;
    },
    async editRole(actor, roleId, input, source = 'bot') {
      requirePerm(actor, P.ManageRoles);
      const role = getRole(actor.guild, roleId);
      canManageRole(actor, role);
      const updated = await role.edit({ ...roleData(actor, input, role), reason: actor.user.tag });
      await audit.record(actor.guild.id, { actorId: actor.id, action: 'role.update', targetId: role.id, details: { name: updated.name }, source });
      return updated;
    },
    async deleteRole(actor, roleId, source = 'bot') {
      requirePerm(actor, P.ManageRoles);
      const role = getRole(actor.guild, roleId);
      canManageRole(actor, role);
      const name = role.name;
      await role.delete(actor.user.tag);
      await audit.record(actor.guild.id, { actorId: actor.id, action: 'role.delete', targetId: roleId, details: { name }, source });
    },
    async setMemberRole(actor, userId, roleId, add, source = 'bot') {
      requirePerm(actor, P.ManageRoles);
      const role = getRole(actor.guild, roleId);
      canManageRole(actor, role);
      const target = await fetchMember(actor.guild, userId);
      if (target.id !== actor.id) canTarget(actor, target);
      if (add) await target.roles.add(role, actor.user.tag);
      else await target.roles.remove(role, actor.user.tag);
      await audit.record(actor.guild.id, { actorId: actor.id, action: add ? 'role.give' : 'role.take', targetId: target.id, details: { role: role.name }, source });
    },

    async createChannel(actor, { name, type = 'text', parentId, topic }, source = 'bot') {
      requirePerm(actor, P.ManageChannels);
      const types = { text: ChannelType.GuildText, voice: ChannelType.GuildVoice, category: ChannelType.GuildCategory };
      if (!Object.hasOwn(types, type)) throw new AppError('نوع قناة غير صالح.', 'Invalid channel type.');
      const options = { name: textInput(name, 100, 'اسم القناة', 'Channel name'), type: types[type], reason: actor.user.tag };
      if (parentId && type !== 'category') {
        if (actor.guild.channels.cache.get(parentId)?.type !== ChannelType.GuildCategory) throw new AppError('التصنيف غير موجود.', 'Category not found.', 404);
        options.parent = parentId;
      }
      if (topic && type === 'text') options.topic = textInput(topic, 1024, 'الوصف', 'Topic');
      const channel = await actor.guild.channels.create(options);
      await audit.record(actor.guild.id, { actorId: actor.id, action: 'channel.create', targetId: channel.id, details: { name: channel.name }, source });
      return channel;
    },
    async editChannel(actor, channelId, input, source = 'bot') {
      const channel = actor.guild.channels.cache.get(String(channelId));
      if (!channel) throw new AppError('القناة غير موجودة.', 'Channel not found.', 404);
      if (!channel.permissionsFor(actor).has([P.ViewChannel, P.ManageChannels])) requirePerm({ permissions: new PermissionsBitField(0n) }, P.ManageChannels);
      const data = {};
      if (input.name !== undefined) data.name = textInput(input.name, 100, 'اسم القناة', 'Channel name');
      if (input.topic !== undefined && channel.type === ChannelType.GuildText) data.topic = textInput(input.topic, 1024, 'الوصف', 'Topic', { required: false });
      if (input.slowmode !== undefined && channel.type === ChannelType.GuildText) data.rateLimitPerUser = intInput(input.slowmode, 0, 21600, 'الوضع البطيء', 'Slowmode');
      if (Object.keys(data).length) await channel.edit({ ...data, reason: actor.user.tag });
      if (input.locked !== undefined) {
        // Editing @everyone overwrites needs Manage Roles on top of Manage Channels.
        requirePerm(actor, P.ManageRoles);
        const lock = input.locked ? false : null;
        await channel.permissionOverwrites.edit(actor.guild.id, channel.type === ChannelType.GuildVoice ? { Connect: lock } : { SendMessages: lock }, { reason: actor.user.tag });
      }
      await audit.record(actor.guild.id, { actorId: actor.id, action: 'channel.update', targetId: channel.id, details: input, source });
    },
    async deleteChannel(actor, channelId, source = 'bot') {
      const channel = actor.guild.channels.cache.get(String(channelId));
      if (!channel) throw new AppError('القناة غير موجودة.', 'Channel not found.', 404);
      requirePerm(actor, P.ManageChannels);
      if (!channel.permissionsFor(actor).has([P.ViewChannel, P.ManageChannels])) requirePerm({ permissions: new PermissionsBitField(0n) }, P.ManageChannels);
      const name = channel.name;
      await channel.delete(actor.user.tag);
      await audit.record(actor.guild.id, { actorId: actor.id, action: 'channel.delete', targetId: channelId, details: { name }, source });
    },
  };
}
