import { Client, GatewayIntentBits as I, Partials, Options } from 'discord.js';

export function createClient(config) {
  return new Client({
    // GuildMembers and MessageContent are privileged: enable both in the Developer Portal.
    intents: [I.Guilds, I.GuildMembers, I.GuildModeration, I.GuildMessages, I.MessageContent],
    partials: [Partials.GuildMember, Partials.Message, Partials.Channel],
    makeCache: Options.cacheWithLimits({ ...Options.DefaultMakeCacheSettings, MessageManager: 200 }),
    rest: { api: config.discordApi },
  });
}
