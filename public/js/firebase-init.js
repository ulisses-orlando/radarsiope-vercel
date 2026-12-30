// 🔥 Inicializa Firebase
const firebaseConfig = {
  apiKey: "AIzaSyDcS4nneXnN8Cdb-S_cQukwaguLXJYbQ1U",
  authDomain: "radarsiope.firebaseapp.com",
  projectId: "radarsiope"
};

firebase.initializeApp(firebaseConfig);

// 🔧 Exporta instâncias globais
window.db = firebase.firestore(); // 👈 define db no escopo global
window.auth = firebase.auth();    // 👈 se precisar usar auth também

// 🔐 Ponte de identidade (sessão de assinante ou link de lead → login Firebase)
window._credApp = function () {
  if (window._leadAuth) return { ...window._leadAuth };
  try {
    const sess = JSON.parse(localStorage.getItem('rs_pwa_session') || '{}');
    const session_id = sessionStorage.getItem('rs_tab_session_id') || sess.session_id;
    if (sess.uid && session_id) return { uid: sess.uid, session_id };
  } catch (e) { }
  return null;
};

window._hdrCred = () => ({ 'x-rs-cred': encodeURIComponent(JSON.stringify(window._credApp() || {})) });

async function _autenticarApp() {
  try {
    // Aguarda o Firebase restaurar o login salvo
    const atual = await new Promise((resolve) => {
      const parar = window.auth.onAuthStateChanged((u) => { parar(); resolve(u); });
    });
    // Admin logado neste navegador: nunca substituir a sessão dele
    if (atual && (await atual.getIdTokenResult()).claims.papel === 'admin') return atual;

    const cred = window._credApp();
    if (!cred) return null;
    const esperado = cred.session_id ? String(cred.uid) : 'lead_' + cred.uid;
    const loginEm = Number(sessionStorage.getItem('rs_auth_ts')) || 0;
    if (atual?.uid === esperado && Date.now() - loginEm < 50 * 60 * 1000) return atual;

    const resp = await fetch('/api/pagamentoMP?acao=app-token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cred),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || !data.token) return null;
    const { user } = await window.auth.signInWithCustomToken(data.token);
    sessionStorage.setItem('rs_auth_ts', String(Date.now()));
    return user;
  } catch (e) {
    console.warn('[auth]', e);
    return null;
  }
}

let _authPromessa = null;
window.garantirAuth = function () {
  if (!_authPromessa) {
    _authPromessa = _autenticarApp().then(u => { if (!u) _authPromessa = null; return u; });
  }
  return _authPromessa;
};
