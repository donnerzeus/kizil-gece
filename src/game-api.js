import { createClient } from '@supabase/supabase-js';

const project = import.meta.env.VITE_SUPABASE_URL;
const publicKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
export const configured = Boolean(project && publicKey);
const client = configured ? createClient(project, publicKey) : null;
let pendingSession;

export function ensureSession() {
  if (!client) throw new Error('Canlı oyun sunucusu henüz bağlanmadı.');
  pendingSession ??= (async () => {
    const { data, error } = await client.auth.getSession();
    if (error) throw error;
    if (data.session) return;
    const signedIn = await client.auth.signInAnonymously();
    if (signedIn.error) throw signedIn.error;
  })().finally(() => { pendingSession = undefined; });
  return pendingSession;
}

export async function play(action, code = '', value = '', stage = null) {
  const { data, error } = await client.rpc('kg_play', {
    action, room_code: code, value, expected_stage: stage,
  }).abortSignal(AbortSignal.timeout(10000));
  if (error) {
    if (error.code === 'P0001') {
      const businessError = new Error(error.message);
      businessError.business = true;
      throw businessError;
    }
    throw new Error('Oyun sunucusuna ulaşılamadı. Bağlantını kontrol edip tekrar dene.');
  }
  return data;
}

export function watchRoom(code, onChange, onStatus) {
  const channel = client.channel(`kizil-gece-${code}`, {
    config: { postgres_changes_options: { wait: true } },
  })
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'kg_signal', filter: `code=eq.${code}` }, onChange)
    .subscribe(onStatus);
  return () => { void client.removeChannel(channel); };
}
