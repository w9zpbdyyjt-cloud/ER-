import 'dotenv/config';

const REQUIRED = ['DISCORD_TOKEN', 'DISCORD_CLIENT_ID', 'DISCORD_CLIENT_SECRET', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'BASE_URL'];

export function loadConfig(env = process.env) {
  const missing = REQUIRED.filter((k) => !env[k]);
  if (missing.length) throw new Error(`Missing environment variables: ${missing.join(', ')} (see .env.example)`);
  const baseUrl = env.BASE_URL.replace(/\/+$/, '');
  return {
    token: env.DISCORD_TOKEN,
    clientId: env.DISCORD_CLIENT_ID,
    clientSecret: env.DISCORD_CLIENT_SECRET,
    supabaseUrl: env.SUPABASE_URL,
    supabaseKey: env.SUPABASE_SERVICE_ROLE_KEY,
    baseUrl,
    secureCookies: baseUrl.startsWith('https://'),
    port: Number(env.PORT || 3000),
    trustProxy: env.TRUST_PROXY === '1',
    schedulerMs: Number(env.SCHEDULER_MS || 30_000),
    // Optional: register commands to a single guild for instant updates.
    devGuildId: env.DEV_GUILD_ID || null,
    // Only changed by the automated tests, which point at a local Discord simulator.
    discordApi: (env.DISCORD_API_BASE || 'https://discord.com/api').replace(/\/+$/, ''),
  };
}
