import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export const supabaseUrl =
  (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim() || '';
export const supabaseAnonKey =
  (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim() || '';

export const isSupabaseConfigured = Boolean(
  supabaseUrl &&
    supabaseAnonKey &&
    !supabaseUrl.includes('your-project.supabase.co') &&
    !supabaseAnonKey.includes('your-supabase-anon-key')
);

let clientInstance: SupabaseClient | null = null;

export function getSupabaseClient(): SupabaseClient {
  if (!isSupabaseConfigured) {
    throw new Error(
      'Faltan las variables de entorno VITE_SUPABASE_URL o VITE_SUPABASE_ANON_KEY.'
    );
  }
  if (!clientInstance) {
    clientInstance = createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
  }
  return clientInstance;
}

export const DEFAULT_QUERY_TIMEOUT_MS = 10000;

export async function withTimeout<T>(
  promise: PromiseLike<T>,
  timeoutMs: number = DEFAULT_QUERY_TIMEOUT_MS,
  operationLabel: string = 'Operación en base de datos'
): Promise<T> {
  let timerId: ReturnType<typeof setTimeout> | undefined;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timerId = setTimeout(() => {
      reject(
        new Error(
          `Tiempo de espera agotado (${Math.round(timeoutMs / 1000)}s) en: ${operationLabel}. Verifica tu conexión o las políticas RLS de Supabase.`
        )
      );
    }, timeoutMs);
  });

  try {
    return await Promise.race([Promise.resolve(promise), timeoutPromise]);
  } finally {
    if (timerId !== undefined) {
      clearTimeout(timerId);
    }
  }
}
