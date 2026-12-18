import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { missingConfig, publicConfig } from './config';

let client: SupabaseClient | null = null;

/** Browser Supabase client (auth only; business data goes through the AgroOS API). */
export function getSupabase(): SupabaseClient {
  if (missingConfig().length > 0) throw new Error('Supabase is not configured');
  client ??= createClient(publicConfig.supabaseUrl, publicConfig.supabaseAnonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'pkce' },
  });
  return client;
}
