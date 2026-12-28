import { createClient } from '@supabase/supabase-js';

export function createDb({ supabaseUrl, supabaseKey }) {
  return createClient(supabaseUrl, supabaseKey, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** Unwraps a supabase-js result, throwing on database errors. */
export async function q(query) {
  const { data, error } = await query;
  if (error) {
    const e = new Error(`database: ${error.message}`);
    e.dbCode = error.code;
    throw e;
  }
  return data;
}
export const isDuplicate = (e) => e?.dbCode === '23505';
