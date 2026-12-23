// js/perfil.js — Perfil do assinante (somente leitura).
// Fontes: usuarios/{uid}, assinatura da sessão (rs_pwa_session) e tipo_newsletters.
(function () {
  'use strict';

  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const NAO_INFORMADO = '<span class="perfil-vazio">Não informado</span>';

  function sessao() {
    try {
      const s = JSON.parse(localStorage.getItem('rs_pwa_session') || 'null');
      return s && s.uid ? s : null;
    } catch (_) { return null; }
  }

  async function esperarDb() {
    for (let i = 0; i < 100; i++) {
      if (window.db) return window.db;
      await new Promise((r) => setTimeout(r, 50));
    }
    return null;
  }

  const cap = (s) => { s = String(s || ''); return s ? s.charAt(0).toUpperCase() + s.slice(1) : ''; };

  function mascararCpf(v) {
    const d = String(v || '').replace(/\D/g, '');
    return d.length === 11 ? `${d.slice(0, 3)}.***.***-${d.slice(9)}` : '';
  }

  function fmtData(v) {
    try {
      const d = v && v.toDate ? v.toDate() : (v ? new Date(v) : null);
      return d && !isNaN(d) ? d.toLocaleDateString('pt-BR') : '';
    } catch (_) { return ''; }
  }

  const CONTATO = { whatsapp: 'WhatsApp', email: 'E-mail', telefone: 'Telefone' };

  function linha(rotulo, valor) {
    const v = valor ? esc(valor) : NAO_INFORMADO;
    return `<div class="perfil-linha"><span class="perfil-rotulo">${esc(rotulo)}</span><span class="perfil-valor">${v}</span></div>`;
  }
  function linhaHtml(rotulo, html) {
    return `<div class="perfil-linha"><span class="perfil-rotulo">${esc(rotulo)}</span><span class="perfil-valor">${html || NAO_INFORMADO}</span></div>`;
  }
  const chips = (lista) => lista.length
    ? lista.map((t) => `<span class="perfil-chip">${esc(t)}</span>`).join('')
    : '';
  const secao = (titulo, corpo) =>
    `<div class="perfil-secao"><h3>${esc(titulo)}</h3><div class="perfil-grid">${corpo}</div></div>`;

  function injetarEstilo() {
    if (document.getElementById('perfil-estilo')) return;
    const st = document.createElement('style');
    st.id = 'perfil-estilo';
    st.textContent = `
      .perfil-secao { margin-bottom: 18px; }
      .perfil-secao h3 { margin: 0 0 8px; font-size: 13px; letter-spacing: .04em; text-transform: uppercase; color: var(--muted); }
      .perfil-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px 16px; }
      .perfil-linha { display: flex; flex-direction: column; gap: 2px; padding: 8px 10px; border: 1px solid var(--border); border-radius: 8px; }
      .perfil-rotulo { font-size: 11px; color: var(--muted); font-weight: 700; }
      .perfil-valor { font-size: 14px; word-break: break-word; }
      .perfil-vazio { color: var(--muted); }
      .perfil-chip { display: inline-block; margin: 2px 6px 2px 0; padding: 3px 10px; border: 1px solid var(--border); border-radius: 999px; font-size: 12px; }
      .perfil-nota { margin: 4px 0 0; font-size: 13px; color: var(--muted); }`;
    document.head.appendChild(st);
  }

  function render(u, a, nomesTipos) {
    const plano = Array.isArray(a.municipios_plano) ? a.municipios_plano : [];
    const principal = u.nome_municipio
      ? `${u.nome_municipio}${u.cod_uf ? ' / ' + u.cod_uf : ''}`
      : (plano[0] ? `${plano[0].nome || ''}${plano[0].uf ? ' / ' + plano[0].uf : ''}` : '');
    const extras = plano.slice(1).map((m) => `${m.nome || m.cod_municipio || ''}${m.uf ? ' / ' + m.uf : ''}`).filter(Boolean);

    let whats = u.whatsapp || '';
    if (whats) whats += u.whatsapp_optin === false ? ' (sem autorização de mensagens)' : ' (autorizado)';

    const fid = a.tem_fidelizacao && fmtData(a.data_fim_fidelizacao)
      ? `Até ${fmtData(a.data_fim_fidelizacao)}` : 'Sem fidelização';

    return [
      secao('Dados pessoais',
        linha('Nome', u.nome) + linha('E-mail', u.email) + linha('Telefone', u.telefone) +
        linha('WhatsApp', whats) + linha('CPF', mascararCpf(u.cpfNormalizado || u.cpf)) +
        linha('Perfil profissional', cap(u.tipo_perfil)) +
        linha('Preferência de contato', CONTATO[String(u.preferencia_contato || '').toLowerCase()] || cap(u.preferencia_contato))),
      secao('Localização',
        linha('Município principal', principal) +
        linhaHtml('Outros municípios do plano', chips(extras))),
      secao('Plano',
        linha('Cupom utilizado', a.cupom_utilizado || a.cupom) + linha('Fidelização', fid) +
        linha('Cliente desde', fmtData(u.data_cadastro))),
      secao('Newsletters contratadas', linhaHtml('Edições incluídas', chips(nomesTipos))),
      '<p class="perfil-nota">Para alterar algum dado, abra uma solicitação na aba Suporte (tipo "Outros").</p>',
    ].join('');
  }

  async function buscarAssinatura(uref, assinaturaId) {
    if (assinaturaId) {
      const s = await uref.collection('assinaturas').doc(assinaturaId).get();
      if (s.exists) return s;
    }
    const q = await uref.collection('assinaturas').where('status', '==', 'ativa').limit(1).get();
    return q.empty ? null : q.docs[0];
  }

  async function carregar() {
    const alvo = document.getElementById('perfil-conteudo');
    const sess = sessao();
    if (!alvo || !sess) return;
    injetarEstilo();
    const db = await esperarDb();
    if (!db) { alvo.textContent = 'Não foi possível carregar o perfil agora.'; return; }
    await window.garantirAuth?.();
    try {
      const uref = db.collection('usuarios').doc(sess.uid);
      const [uSnap, aSnap] = await Promise.all([uref.get(), buscarAssinatura(uref, sess.assinaturaId)]);
      if (!uSnap.exists) { alvo.textContent = 'Perfil não encontrado.'; return; }
      const u = uSnap.data() || {};
      const a = aSnap ? (aSnap.data() || {}) : {};
      const ids = Array.isArray(a.tipos_selecionados) ? a.tipos_selecionados : [];
      const nomes = (await Promise.all(ids.map(async (id) => {
        try {
          const d = await db.collection('tipo_newsletters').doc(String(id)).get();
          return d.exists ? (d.data().nome || null) : null;
        } catch (_) { return null; }
      }))).filter(Boolean);
      alvo.innerHTML = render(u, a, nomes);
    } catch (err) {
      console.error('perfil.js:', err);
      alvo.textContent = 'Não foi possível carregar o perfil agora.';
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', carregar);
  else carregar();
})();