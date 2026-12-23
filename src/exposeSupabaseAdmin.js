// exposeSupabaseAdmin.js
import { createClient } from '@supabase/supabase-js';

// Mesma interface do supabase-js, mas cada chamada passa pelo servidor (sem chave no navegador)
async function fetchViaServidor(input, init = {}) {
  const url = new URL(input);
  return window.adminFetch('/api/pagamentoMP?acao=admin-db', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      method: (init.method || 'GET').toUpperCase(),
      path: url.pathname.slice(url.pathname.indexOf('/rest/v1/')) + url.search,
      headers: Object.fromEntries(new Headers(init.headers)),
      body: init.body ?? null,
    }),
  });
}

window.supabase = createClient(`${window.location.origin}/sb-admin`, 'via-servidor', {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: fetchViaServidor },
});
