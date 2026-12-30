/* ======================
MÓDULO: LISTAGEM DE USUÁRIOS (fila de atendimento)
Arquivo: usuarios-lista.js
====================== */
(() => {
  const POR_PAGINA = 10;
  const IGNORADOS = ['cancelado', 'cancelada', 'isento', 'isenta'];

  let usuarios = [];
  let totais = { solicitacoes: 0, feedbacks: 0, vencidas: 0 };
  let pagina = 1;
  let ordem = 'prioridade';
  let direcao = 1;
  let listado = false;
  let sequencia = 0;

  const el = id => document.getElementById(id);
  const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function paraData(v) {
    if (!v) return null;
    if (v.toDate) return v.toDate();
    const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T00:00:00` : v);
    return isNaN(d) ? null : d;
  }
  const maisAntiga = (a, b) => (!a || (b && b < a)) ? b : a;

  /* ---------- Carga: 4 consultas, cruzadas em memória ---------- */
  async function carregarDados() {
    const [usuariosSnap, solSnap, pagSnap, fbSnap] = await Promise.all([
      db.collection('usuarios').get(),
      db.collectionGroup('solicitacoes').where('status', 'in', ['pendente', 'aberta']).get(),
      db.collectionGroup('pagamentos').get(),
      db.collectionGroup('feedbacks').where('respondido', '==', false).get()
    ]);

    const mapa = new Map(usuariosSnap.docs.map(doc => [doc.id, {
      id: doc.id, d: doc.data(),
      sol: 0, fb: 0, vencidas: 0, parcelas: 0, semValor: false,
      desde: null, vencDesde: null
    }]));
    const soma = { solicitacoes: 0, feedbacks: 0, vencidas: 0 };
    const hoje = new Date();
    hoje.setHours(0, 0, 0, 0);

    // usuarios/{uid}/...
    const dono = doc => {
      const [raiz, uid] = doc.ref.path.split('/');
      return raiz === 'usuarios' ? mapa.get(uid) : null;
    };

    solSnap.forEach(doc => {
      const u = dono(doc);
      if (!u) return;
      u.sol++;
      soma.solicitacoes++;
      u.desde = maisAntiga(u.desde, paraData(doc.data().data_solicitacao));
    });

    // Somente usuarios/{uid}/assinaturas/{id}/pagamentos
    pagSnap.forEach(doc => {
      const u = dono(doc);
      if (!u || doc.ref.path.split('/')[2] !== 'assinaturas') return;
      const p = doc.data();
      const status = String(p.status || '').toLowerCase();
      u.parcelas++;
      if (IGNORADOS.includes(status)) return;
      if (!p.valor) u.semValor = true;
      const venc = paraData(p.data_vencimento);
      if (status !== 'pago' && !p.data_pagamento && venc && venc < hoje) {
        u.vencidas++;
        soma.vencidas++;
        u.vencDesde = maisAntiga(u.vencDesde, venc);
      }
    });

    fbSnap.forEach(doc => {
      if (!doc.ref.path.startsWith('newsletters/')) return;
      soma.feedbacks++;
      const f = doc.data();
      const u = mapa.get(f.usuario_id);
      if (!u) return;
      u.fb++;
      u.desde = maisAntiga(u.desde, paraData(f.data));
    });

    mapa.forEach(u => { u.aGerar = u.parcelas === 0 || u.semValor; });
    return { lista: [...mapa.values()], soma };
  }

  async function atualizar() {
    const minha = ++sequencia;
    const { lista, soma } = await carregarDados();
    if (minha !== sequencia) return; // há uma carga mais nova em andamento
    usuarios = lista;
    totais = soma;
    atualizarBadge();
    atualizarContagens();
    if (listado) renderizar();
  }

  function atualizarBadge() {
    const badge = el('badge-usuarios');
    if (!badge) return;
    const total = totais.solicitacoes + totais.feedbacks + totais.vencidas;
    badge.textContent = total > 99 ? '99+' : String(total);
    badge.style.display = total > 0 ? 'inline' : 'none';
    badge.title = `📬 Solicitações: ${totais.solicitacoes}\n💬 Feedbacks: ${totais.feedbacks}\n💳 Parcelas vencidas: ${totais.vencidas}`;
  }

  /* ---------- Filtro, ordenação e render ---------- */
  const FILTROS = {
    vencidos: u => u.vencidas > 0,
    semvalor: u => u.aGerar,
    solicitacoes: u => u.sol > 0,
    feedbacks: u => u.fb > 0
  };

  function baseFiltrada() {
    const status = el('filtro-status').value;
    const termo = norm(el('busca-usuarios').value);
    return usuarios.filter(({ d }) => {
      if (status === 'ativo' && !d.ativo) return false;
      if (status === 'inativo' && d.ativo) return false;
      return !termo || norm(`${d.nome} ${d.email} ${d.nome_municipio}`).includes(termo);
    });
  }

  function atualizarContagens() {
    const base = baseFiltrada();
    Object.entries(FILTROS).forEach(([chave, teste]) => {
      const span = document.querySelector(`#usuarios [data-n="${chave}"]`);
      if (span) span.textContent = `(${base.filter(teste).length})`;
    });
  }

  const grupo = u => u.vencidas ? 0 : (u.sol || u.fb) ? 1 : u.aGerar ? 2 : 3;
  const texto = (a, b, campo) => String(a.d[campo] ?? '').localeCompare(String(b.d[campo] ?? ''), 'pt-BR');

  function comparar(a, b) {
    if (ordem === 'prioridade') {
      const g = grupo(a) - grupo(b);
      if (g) return g;
      const campo = grupo(a) === 0 ? 'vencDesde' : 'desde';
      return ((a[campo] ?? Infinity) - (b[campo] ?? Infinity)) || texto(a, b, 'nome');
    }
    return direcao * (texto(a, b, ordem) || texto(a, b, 'nome'));
  }

  function alertas(u) {
    const itens = [];
    const dias = u.desde ? Math.floor((Date.now() - u.desde) / 86400000) : null;
    const idade = dias > 0 ? `, há ${dias}d` : '';
    if (u.vencidas) itens.push(`🔴 ${u.vencidas} vencida(s)`);
    if (u.sol) itens.push(`🟠 ${u.sol} solic.`);
    if (u.fb) itens.push(`🟣 ${u.fb} feedback(s)`);
    if (u.aGerar) itens.push('🔵 a gerar');
    return itens.join('<br>') + ((u.sol || u.fb) ? `<small>${idade}</small>` : '');
  }

  function renderizar() {
    const marcados = Object.keys(FILTROS).filter(k => el(`filtro-${k}`)?.checked);
    const lista = baseFiltrada()
      .filter(u => !marcados.length || marcados.some(k => FILTROS[k](u))) // "qualquer um"
      .sort(comparar);

    const paginas = Math.max(1, Math.ceil(lista.length / POR_PAGINA));
    pagina = Math.min(Math.max(1, pagina), paginas);

    const tbody = el('lista-usuarios');
    tbody.innerHTML = '';

    lista.slice((pagina - 1) * POR_PAGINA, pagina * POR_PAGINA).forEach((u, i) => {
      const { id, d } = u;
      const tr = document.createElement('tr');
      tr.style.backgroundColor = i % 2 === 0 ? '#ffffff' : '#5facdf5d';
      const cor = u.vencidas ? 'red' : u.sol ? 'orange' : u.fb ? 'purple' : u.aGerar ? 'blue' : null;
      if (cor) tr.style.boxShadow = `inset 6px 0 0 0 ${cor}`;
      tr.innerHTML = `
        <td>${esc(d.nome)}</td>
        <td>${esc(d.email)}</td>
        <td>${esc(d.cod_uf || '-')}</td>
        <td>${esc(d.nome_municipio || '-')}</td>
        <td>${esc(d.tipo_perfil)}</td>
        <td>${d.ativo ? 'Sim' : 'Não'}</td>
        <td style="font-size:12px;white-space:nowrap">${alertas(u)}</td>
        <td style="white-space:nowrap">
          <button data-acao="abrir" style="padding:5px 12px;background:#0284c7;color:#fff;border:none;
            border-radius:6px;cursor:pointer;font-size:12px;font-weight:700;margin-right:4px">👁️ Abrir</button>
          <span class="icon-btn" data-acao="excluir" title="Excluir Usuário">🗑️</span>
          <span class="icon-btn" data-acao="logs" title="Logs de Acesso">📜</span>
        </td>`;
      tr.querySelector('[data-acao="abrir"]').onclick = () => abrirDrawerUsuario(id);
      tr.querySelector('[data-acao="excluir"]').onclick = () => confirmarExclusaoUsuario(id, d.nome || '');
      tr.querySelector('[data-acao="logs"]').onclick = () => abrirSubcolecao(id, 'logs_acesso');
      tbody.appendChild(tr);
    });

    el('status-consulta').textContent = lista.length
      ? `Página ${pagina} de ${paginas} · ${lista.length} usuário(s)`
      : '🚫 Nenhum registro encontrado.';
    el('btn-anterior').disabled = pagina === 1;
    el('btn-primeira').disabled = pagina === 1;
    el('btn-proxima').disabled = pagina === paginas;
  }

  /* ---------- Ações da tela ---------- */
  async function recarregar() {
    const status = el('status-consulta');
    status.textContent = '⏳ Carregando...';
    el('btn-listar').disabled = true;
    listado = true;
    try {
      await atualizar();
    } catch (e) {
      status.textContent = '❌ Erro ao carregar (detalhes no console).';
      console.error('[usuarios-lista]', e); // índice ausente: o erro traz o link para criar
    } finally {
      el('btn-listar').disabled = false;
    }
  }

  function refiltrar() {
    pagina = 1;
    atualizarContagens();
    if (listado) renderizar();
  }

  window.iniciarConsultaUsuarios = () => { pagina = 1; ordem = 'prioridade'; direcao = 1; return recarregar(); };
  window.carregarUsuariosComFiltro = recarregar; // usado após criar, editar e excluir
  window.atualizarPendenciasUsuarios = () => atualizar().catch(e => console.warn('[pendencias]', e));
  window.filtrarUsuarios = refiltrar;
  window.irParaProximaPagina = () => { pagina++; renderizar(); };
  window.irParaPaginaAnterior = () => { pagina--; renderizar(); };
  window.irParaPrimeiraPagina = () => { pagina = 1; renderizar(); };

  ['status', ...Object.keys(FILTROS)].forEach(k => el(`filtro-${k}`)?.addEventListener('change', refiltrar));

  document.querySelectorAll('#usuarios th[data-ordem]').forEach(th => {
    th.style.cursor = 'pointer';
    th.onclick = () => {
      direcao = ordem === th.dataset.ordem ? -direcao : 1;
      ordem = th.dataset.ordem;
      pagina = 1;
      if (listado) renderizar();
    };
  });
})();