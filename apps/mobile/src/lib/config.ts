/** Set in apps/mobile/.env (see .env.example). The EXPO_PUBLIC_ prefix makes Expo include them in the app. */
export const config = {
  apiUrl: (process.env.EXPO_PUBLIC_API_URL ?? '').replace(/\/$/, ''),
  supabaseUrl: process.env.EXPO_PUBLIC_SUPABASE_URL ?? '',
  supabaseAnonKey: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '',
};

export const isConfigured = Boolean(config.apiUrl && config.supabaseUrl && config.supabaseAnonKey);
