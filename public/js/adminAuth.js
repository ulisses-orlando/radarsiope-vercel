// js/adminAuth.js — sessão de administrador via Firebase Auth (login com Google).
// Carregue DEPOIS de js/firebase-init.js. A página só é revelada para quem tem a claim papel === 'admin'.
(function () {
  'use strict';
  const LOGIN = 'admin-login.html';

  function _irParaLogin() { window.location.replace(LOGIN); }

  // Resolve com o usuário admin, ou null
  window.adminAuthPronto = new Promise((resolve) => {
    const unsub = firebase.auth().onAuthStateChanged(async (user) => {
      unsub();
      if (!user) return resolve(null);
      try {
        const r = await user.getIdTokenResult();
        resolve(r.claims.papel === 'admin' ? user : null);
      } catch (e) { resolve(null); }
    });
  });

  window.adminAuthPronto.then((user) => {
    if (!user) return _irParaLogin();
    // Sobrescreve qualquer valor forjado: a identidade vem do Firebase (usada só para exibição)
    localStorage.setItem('usuarioLogado', JSON.stringify({
      id: user.uid,
      nome: user.displayName || user.email,
      email: user.email,
      tipo_perfil: 'Admin',
    }));
    document.documentElement.style.visibility = '';
  });

  // fetch com o ID token do admin (renovado automaticamente quando expira)
  window.adminFetch = async function (url, opts = {}) {
    const user = firebase.auth().currentUser || await window.adminAuthPronto;
    if (!user) { _irParaLogin(); throw new Error('Sessão de administrador expirada.'); }
    const token = await user.getIdToken();
    const headers = { ...(opts.headers || {}), Authorization: 'Bearer ' + token };
    return fetch(url, { ...opts, headers });
  };
})();
