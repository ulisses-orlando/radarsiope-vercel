/* ==========================================================================
   trilhaApp.js — Módulo de Trilha de Edições (Jornada do Assinante)
   v4 — Liberação por NÍVEL (3 meses por nível, calendário de 1 ano):
   - Cada nível libera INTEIRO: assinante vê e lê todas as edições do nível
     em que está. Nível 2 abre no 1º dia do 4º mês, nível 3 no 7º, etc.
   - Quantidade de edições por nível é variável (campo `nivel` na newsletter).
   - Fallback: newsletters sem `nivel` são agrupadas por faixa de 12 na
     numeração (legado).
   - Barra de progresso = TEMPO decorrido no nível (não mais por edição).
   - Card de edição com botão "Ver resumo" (expansão inline, funciona em
     desktop e mobile). Campo `resumo` na newsletter.
   - Extras: sempre visíveis, também com resumo.
   - 1 única query (enviada + data_publicacao DESC) e quiz-resumo inalterados.
   ========================================================================== */
(function () {
  'use strict';

  const DURACAO_NIVEL_MESES = 3;   // cada nível dura 3 meses de assinatura
  const DURACAO_NIVEL_DIAS  = 90;  // duração fixa de cada nível em dias
  const EDICOES_POR_MODULO_FALLBACK = 12; // só para newsletters legado sem `nivel`

  const ICONE_POR_TIPO = {
    'Fundeb': '⚖️',
    'Siope': '📊',
    'Salario-educação': '💰',
    'Cacs': '👥',
    'Conselho': '👥',
    'Parecer': '📄',
  };

  function _iconeDoTipo(tipo) {
    if (tipo && tipo.icone && tipo.icone !== '📰') return tipo.icone;
    const nome = (tipo && tipo.nome ? tipo.nome : '').toLowerCase().trim();
    const id = (tipo && tipo.id ? tipo.id : '').toLowerCase().trim();
    return ICONE_POR_TIPO[id] || ICONE_POR_TIPO[nome] || '📚';
  }

  let _painel = null;
  let _quizResumo = null;
  let _todasEdicoesCache = null;
  let _todasEdicoesCacheTs = 0;
  const CACHE_TTL_MS = 60 * 1000;

  // Estado da Trilha 2.0 (modo duplo + filtros)
  const _trilhaState = {
    modo: 'trilha',          // 'trilha' | 'lista'
    filtroLidas: 'todas',    // 'todas' | 'nao_lidas' | 'lidas' | 'favoritas'
    termoBusca: '',
    tiposAbertos: {},        // { [tipoId]: boolean } — colapsáveis por tipo
    niveisAbertos: {},       // { [tipoId_nivel]: boolean } — colapsáveis por tipo+nível
  };

  function init() {
    _injetarCSS();
    window.addEventListener('rs:abrirTrilha', _abrir);
  }

  function _injetarCSS() {
    if (document.getElementById('rs-trilha-style')) return;
    const style = document.createElement('style');
    style.id = 'rs-trilha-style';
    style.textContent = `
      #rs-trilha-fullscreen {
        position: fixed; inset: 0; z-index: 800;
        background: var(--rs-bg, #0f172a);
        color: var(--rs-text, #f1f5f9);
        overflow-y: auto;
        animation: rsFadeIn .2s ease;
        display: flex; flex-direction: column;
      }
      .rs-trilha-header {
        position: sticky; top: 0; z-index: 10;
        background: var(--rs-bg, #0f172a);
        border-bottom: 1px solid var(--rs-borda, rgba(255,255,255,0.08));
        padding: 14px 16px;
        display: flex; align-items: center; gap: 12px;
        flex-wrap: nowrap; overflow: hidden;
      }
      .rs-trilha-btn-voltar {
        background: none; border: none; color: var(--rs-muted, #94a3b8);
        font-size: 13px; font-weight: 700; cursor: pointer; padding: 0;
        font-family: inherit; display: flex; align-items: center; gap: 6px;
        white-space: nowrap; flex-shrink: 0;
      }
      .rs-trilha-btn-voltar:hover { color: var(--rs-text, #f1f5f9); }
      .rs-trilha-titulo {
        font-size: 15px; font-weight: 800; color: var(--rs-text, #f1f5f9);
        margin: 0; flex: 1; min-width: 0;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      }
      .rs-trilha-btn-radarTeca {
        background: var(--azul, #0A3D62);
        border: 1px solid var(--azul, #0A3D62);
        color: #ffffff; font-size: 12px; font-weight: 700;
        padding: 7px 13px; border-radius: 8px; cursor: pointer;
        transition: all .15s; letter-spacing: 0.02em;
        white-space: nowrap; flex-shrink: 0;
      }
      .rs-trilha-btn-radarTeca:hover {
        background: var(--azul-hover, #0d4f7c);
        border-color: var(--azul-hover, #0d4f7c);
      }
      #rs-trilha-container {
        flex: 1; padding: 20px 16px 40px;
        max-width: 800px; margin: 0 auto; width: 100%;
      }
      .rs-trilha-tipo-section { margin-bottom: 32px; }
      .rs-trilha-tipo-header {
        display: flex; align-items: center; gap: 10px;
        margin-bottom: 16px; padding-bottom: 10px;
        border-bottom: 1px solid var(--rs-borda, rgba(255,255,255,0.08));
      }
      .rs-trilha-tipo-icone { font-size: 24px; flex-shrink: 0; }
      .rs-trilha-tipo-nome {
        font-size: 16px; font-weight: 700; color: var(--rs-text, #f1f5f9); margin: 0;
      }
      .rs-trilha-modulo {
        background: var(--rs-card, #1e293b);
        border: 1px solid var(--rs-borda, rgba(255,255,255,0.08));
        border-radius: 12px; padding: 16px; margin-bottom: 16px;
      }
      .rs-trilha-modulo.bloqueado { opacity: 0.75; }
      .rs-trilha-modulo-header {
        display: flex; justify-content: space-between; align-items: center;
        margin-bottom: 12px; flex-wrap: wrap; gap: 8px;
      }
      .rs-trilha-modulo-titulo {
        font-size: 14px; font-weight: 700; color: var(--rs-text, #f1f5f9); margin: 0;
      }
      .rs-trilha-modulo-sub {
        font-size: 11px; color: var(--rs-muted, #94a3b8); margin-top: 3px;
      }
      .rs-trilha-modulo-status {
        font-size: 11px; font-weight: 600; padding: 3px 8px;
        border-radius: 12px; text-transform: uppercase; letter-spacing: 0.05em;
      }
      .rs-trilha-modulo-status.aguardando { background: rgba(100,116,139,0.18); color: var(--rs-muted, #94a3b8); }
      .rs-trilha-modulo-status.andamento { background: rgba(59,130,246,0.18); color: #3b82f6; }
      .rs-trilha-modulo-status.completo { background: rgba(34,197,94,0.18); color: #22c55e; }
      .rs-trilha-barra-wrap { margin-bottom: 12px; }
      .rs-trilha-barra-label {
        display: flex; justify-content: space-between;
        font-size: 11px; color: var(--rs-muted, #94a3b8); margin-bottom: 6px;
      }
      .rs-trilha-barra {
        height: 6px; background: var(--rs-borda, rgba(255,255,255,0.08));
        border-radius: 3px; overflow: hidden;
      }
      .rs-trilha-barra-fill {
        height: 100%; border-radius: 3px; transition: width .3s ease;
      }
      .rs-trilha-barra-fill.tempo { background: linear-gradient(90deg, #3b82f6, #60a5fa); }
      .rs-trilha-barra-fill.quiz { background: linear-gradient(90deg, #22c55e, #4ade80); }
      .rs-trilha-barra-fill.quiz.completo { background: linear-gradient(90deg, #22c55e, #16a34a); }
      .rs-trilha-edicoes-grid {
        display: grid; grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)); gap: 10px;
      }
      .rs-trilha-edicao-card {
        background: var(--rs-card2, rgba(255,255,255,0.04));
        border: 1px solid var(--rs-borda, rgba(255,255,255,0.08));
        border-radius: 8px; padding: 10px;
        cursor: pointer; transition: all .15s; position: relative;
        display: flex; flex-direction: column;
      }
      .rs-trilha-edicao-card:hover:not(.bloqueado) {
        border-color: var(--azul, #0A3D62); transform: translateY(-2px);
      }
      .rs-trilha-edicao-card.bloqueado { opacity: 0.4; cursor: not-allowed; }
      .rs-trilha-edicao-numero {
        font-size: 11px; font-weight: 700; color: var(--azul, #0A3D62); margin-bottom: 4px;
      }
      .rs-trilha-edicao-titulo {
        font-size: 12px; color: var(--rs-text, #f1f5f9); line-height: 1.4;
        display: -webkit-box; -webkit-line-clamp: 2;
        -webkit-box-orient: vertical; overflow: hidden;
      }
      .rs-trilha-edicao-badge { position: absolute; top: 6px; right: 6px; font-size: 14px; }
      .rs-trilha-btn-resumo {
        margin-top: 8px; align-self: flex-start;
        background: none; border: none; padding: 0;
        font-family: inherit; font-size: 11px; font-weight: 600;
        color: var(--azul, #3b82f6); cursor: pointer;
        display: flex; align-items: center; gap: 4px;
      }
      .rs-trilha-btn-resumo:hover { color: var(--azul-hover, #60a5fa); }
      .rs-trilha-btn-resumo .seta { transition: transform .15s ease; font-size: 9px; }
      .rs-trilha-btn-resumo.aberto .seta { transform: rotate(180deg); }
      .rs-trilha-resumo-box {
        display: none; margin-top: 8px;
        border-top: 1px dashed var(--rs-borda, rgba(255,255,255,0.15));
        padding-top: 8px;
        font-size: 12px; line-height: 1.55;
        color: var(--rs-muted, #cbd5e1);
      }
      .rs-trilha-resumo-box.aberto { display: block; animation: rsFadeIn .15s ease; }
      .rs-trilha-extras-section {
        margin-top: 40px; padding-top: 24px;
        border-top: 1px solid var(--rs-borda, rgba(255,255,255,0.08));
      }
      .rs-trilha-extras-header { display: flex; align-items: center; gap: 10px; margin-bottom: 16px; }
      .rs-trilha-extras-titulo { font-size: 14px; font-weight: 700; color: var(--rs-text, #f1f5f9); margin: 0; }
      .rs-trilha-extras-badge {
        font-size: 10px; font-weight: 600; padding: 2px 6px;
        background: rgba(245,158,11,0.18); color: #d97706;
        border-radius: 8px; text-transform: uppercase; letter-spacing: 0.05em;
      }
      .rs-trilha-loading { padding: 60px 20px; text-align: center; color: var(--rs-muted, #94a3b8); }
      .rs-trilha-loading-icon { font-size: 40px; margin-bottom: 16px; }
      .rs-trilha-erro { padding: 40px 20px; text-align: center; color: #ef4444; }
      .rs-trilha-vazio { padding: 20px; text-align: center; color: var(--rs-muted, #94a3b8); font-size: 13px; }
      .trilha-edicao-item.bloqueado { opacity: 0.5 !important; cursor: not-allowed !important; }
      .trilha-edicao-item.bloqueado:hover { border-color: var(--rs-borda,#334155) !important; transform: none !important; }
      @media (max-width: 640px) {
        .rs-trilha-edicoes-grid { grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); }
        .rs-trilha-titulo { font-size: 14px; }
        .rs-trilha-btn-radarTeca { font-size: 11px; padding: 6px 10px; }
      }
    `;
    document.head.appendChild(style);
  }

  async function _abrir() {
    let sessao;
    try { sessao = JSON.parse(localStorage.getItem('rs_pwa_session') || '{}'); } catch (e) { sessao = {}; }
    // Lead / visitante: trilha em modo vitrine (tudo travado + convite para assinar)
    if (!sessao.uid || sessao.segmento !== 'assinante') {
      _renderizarPainel({ vitrine: true });
      return;
    }
    if (typeof window._checarSessaoCritica === 'function') {
      if (!(await window._checarSessaoCritica())) return;
    }
    try { _quizResumo = await _buscarQuizResumo(sessao.uid); }
    catch (e) { console.warn('[Trilha] Falha ao buscar quiz-resumo-geral:', e); _quizResumo = null; }
    // Invalida cache para sempre refletir liberações recém-feitas pelo admin
    _todasEdicoesCache = null;
    _renderizarPainel(sessao);
  }

  async function _buscarQuizResumo(uid) {
    const resp = await fetch('/api/pagamentoMP?acao=quiz-resumo-geral&uid=' + encodeURIComponent(uid), { headers: window._hdrCred?.() });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const data = await resp.json();
    return data.ok ? data : null;
  }

  function _renderizarPainel(sessao) {
    if (!_painel) {
      _painel = document.createElement('div');
      _painel.id = 'rs-trilha-fullscreen';
      const header = document.createElement('div');
      header.className = 'rs-trilha-header';
      header.innerHTML =
        '<button class="rs-trilha-btn-voltar" type="button"><span>←</span><span>Voltar</span></button>' +
        '<h1 class="rs-trilha-titulo">Minha Trilha</h1>' +
        '<div style="display:flex;gap:6px">' +
          '<button class="rs-trilha-modo-btn rs-trilha-modo-ativo" data-modo="trilha" type="button" ' +
            'style="padding:6px 12px;background:var(--azul,#0A3D62);color:#fff;border:none;border-radius:6px;font-size:11px;font-weight:700;cursor:pointer">🗺️ Trilha</button>' +
          '<button class="rs-trilha-modo-btn" data-modo="lista" type="button" ' +
            'style="padding:6px 12px;background:transparent;color:var(--rs-muted,#94a3b8);border:1px solid var(--rs-borda,#334155);border-radius:6px;font-size:11px;font-weight:700;cursor:pointer">📋 Lista</button>' +
        '</div>';
      const container = document.createElement('div');
      container.id = 'rs-trilha-container';
      _painel.appendChild(header);
      _painel.appendChild(container);
      document.body.appendChild(_painel);
      header.querySelector('.rs-trilha-btn-voltar').addEventListener('click', _fechar);
      // Toggle de modo (Trilha ↔ Lista)
      header.querySelectorAll('.rs-trilha-modo-btn').forEach(function (btn) {
        btn.addEventListener('click', function () {
          _trilhaState.modo = this.dataset.modo;
          header.querySelectorAll('.rs-trilha-modo-btn').forEach(function (b) {
            b.classList.remove('rs-trilha-modo-ativo');
            b.style.background = 'transparent';
            b.style.color = 'var(--rs-muted,#94a3b8)';
            b.style.border = '1px solid var(--rs-borda,#334155)';
          });
          this.classList.add('rs-trilha-modo-ativo');
          this.style.background = 'var(--azul,#0A3D62)';
          this.style.color = '#fff';
          this.style.border = '1px solid var(--azul,#0A3D62)';
          _renderizarConteudo(sessao);
        });
      });
    } else {
      _painel.style.display = 'flex';
    }
    _renderizarConteudo(sessao);
  }

  async function _renderizarConteudo(sessao) {
    const container = document.getElementById('rs-trilha-container');
    if (!container) return;
    // Vitrine (lead/visitante): sem alternância Trilha/Lista e sem nenhuma ação
    document.querySelectorAll('#rs-trilha-fullscreen .rs-trilha-modo-btn').forEach(function (b) {
      b.parentElement.style.display = sessao.vitrine ? 'none' : 'flex';
    });
    if (sessao.vitrine) { await _renderizarVitrine(container); return; }
    container.innerHTML = '<div class="rs-trilha-loading"><div class="rs-trilha-loading-icon">🗺️</div><div>Carregando sua trilha...</div></div>';
    try {
      const dataAtivacao = sessao.data_ativacao ? new Date(sessao.data_ativacao) : null;
      const tiposInclusos = sessao.tiposInclusos || [];
      if (!tiposInclusos.length) {
        container.innerHTML = '<div class="rs-trilha-erro"><div style="font-size:40px;margin-bottom:16px">📭</div><div>Nenhum tipo de newsletter encontrado no seu plano.</div></div>';
        return;
      }
      const todas = await _buscarTodasEdicoes();

      if (_trilhaState.modo === 'trilha') {
        // ═══════ MODO TRILHA (atual) ═══════
        let html = '';
        for (const tipo of tiposInclusos) {
          const edicoes = _filtrarPorTipo(todas, tipo.id);
          html += _renderizarTipo(tipo, edicoes, dataAtivacao);
        }
        const extras = _filtrarExtras(todas);
        if (extras.length) html += _renderizarExtras(extras);
        container.innerHTML = html;
        _bindTrilhaListeners(container, sessao.uid);

      } else {
        // ═══════ MODO LISTA (novo) ═══════
        container.innerHTML = _renderizarLista(todas, tiposInclusos, dataAtivacao, sessao.uid);
        _bindListaListeners(container, sessao.uid);
      }
    } catch (err) {
      console.error('[Trilha] Erro ao renderizar:', err);
      container.innerHTML = '<div class="rs-trilha-erro"><div style="font-size:40px;margin-bottom:16px">❌</div><div>Erro ao carregar a trilha.</div><div style="font-size:12px;margin-top:8px;opacity:0.7">' + _esc(err.message) + '</div></div>';
    }
  }

  // ═══════ MODO VITRINE (lead / visitante): tudo travado + convite para assinar ═══════
  async function _renderizarVitrine(container) {
    container.innerHTML = '<div class="rs-trilha-loading"><div class="rs-trilha-loading-icon">🗺️</div><div>Carregando a trilha...</div></div>';
    try {
      const resp = await fetch('/api/pagamentoMP?acao=app-vitrine', { method: 'POST' });
      const data = await resp.json();
      if (!resp.ok || !data.ok) throw new Error(data.message || 'HTTP ' + resp.status);
      const todas = data.edicoes;
      let tipos = [];
      if (window.db) {
        const snap = await window.db.collection('tipo_newsletters').where('is_newsletter', '==', true).get();
        tipos = snap.docs.map(function (d) {
          return { id: d.id, nome: d.data().nome || d.id, icone: d.data().icone || '📰' };
        });
      }
      const cta = function (margem) {
        return '<div class="rs-cta rs-cta-lead" style="margin:' + margem + '">' +
          '<h3>🔒 Conteúdo exclusivo para assinantes</h3>' +
          '<p>Assine para liberar toda a trilha: todas as edições, com acesso permanente.</p>' +
          '<a href="/assinatura.html" class="rs-cta-btn">Assinar agora →</a></div>';
      };
      let html = cta('0 0 24px');
      tipos.forEach(function (tipo) {
        const edicoes = _filtrarPorTipo(todas, tipo.id);
        if (!edicoes.length) return;
        html += '<div class="rs-trilha-tipo-section">' +
          '<div class="rs-trilha-tipo-header">' +
          '<span class="rs-trilha-tipo-icone">' + _esc(_iconeDoTipo(tipo)) + '</span>' +
          '<span class="rs-trilha-tipo-nome">' + _esc(tipo.nome) + '</span>' +
          '<span style="margin-left:auto;font-size:12px;opacity:.7">🔒 ' + edicoes.length + ' edições</span></div>';
        edicoes.slice(0, 3).forEach(function (ed) {
          html += '<div style="padding:10px 12px;margin:6px 0;border:1px solid var(--rs-borda,#334155);border-radius:8px;opacity:.65;font-size:13px">🔒 ' +
            _esc(ed.titulo || ('Edição ' + (ed.edicao || ''))) + '</div>';
        });
        if (edicoes.length > 3) {
          html += '<div style="font-size:12px;opacity:.6;padding:2px 4px">+ ' + (edicoes.length - 3) + ' edições na trilha</div>';
        }
        html += '</div>';
      });
      html += cta('24px 0 0');
      container.innerHTML = html;
    } catch (err) {
      console.error('[Trilha] Erro na vitrine:', err);
      container.innerHTML = '<div class="rs-trilha-erro"><div>Erro ao carregar a trilha.</div></div>';
    }
  }

  async function _buscarTodasEdicoes() {
    if (_todasEdicoesCache && (Date.now() - _todasEdicoesCacheTs) < CACHE_TTL_MS) {
      return _todasEdicoesCache;
    }
    if (!window.db) { console.warn('[Trilha] window.db não está disponível'); return []; }
    await window.garantirAuth?.();
    try {
      const snap = await window.db.collection('newsletters')
        .where('enviada', '==', true)
        .orderBy('data_publicacao', 'desc')
        .limit(500)
        .get();
      _todasEdicoesCache = snap.docs.map(function (d) { return { id: d.id, ...d.data() }; });
      _todasEdicoesCacheTs = Date.now();
      return _todasEdicoesCache;
    } catch (e) {
      console.error('[Trilha] Falha ao buscar edições:', e);
      return [];
    }
  }

  function _filtrarPorTipo(todas, tipoId) {
    return todas.filter(function (ed) {
      return String(ed.tipo) === String(tipoId) && String(ed.formato).toLowerCase() !== 'extra';
    });
  }

  function _filtrarExtras(todas) {
    return todas.filter(function (ed) {
      return String(ed.formato).toLowerCase() === 'extra';
    });
  }

  /* ---------- Helpers de data (base: data de ativação da assinatura) ---------- */

  function _dataBase(dataAtivacao) {
    if (!dataAtivacao) return null;
    if (dataAtivacao instanceof Date) return dataAtivacao;
    if (dataAtivacao.toDate) return dataAtivacao.toDate(); // Timestamp do Firestore
    const n = Number(dataAtivacao);
    return isNaN(n) ? null : new Date(n);
  }

  // Meses COMPLETOS de assinatura. Regra de aniversário de mês:
  // ativou em 10/dez → mês 0 até 09/jan, mês 1 a partir de 10/jan.
  // Nível 2 abre quando meses >= 3 (1º dia do 4º mês de assinatura).
  function _mesesDeAssinatura(dataAtivacao) {
    const base = _dataBase(dataAtivacao);
    if (!base || isNaN(base.getTime())) return 0;
    const agora = new Date();
    let meses = (agora.getFullYear() - base.getFullYear()) * 12 + (agora.getMonth() - base.getMonth());
    if (agora.getDate() < base.getDate()) meses -= 1;
    return Math.max(0, meses);
  }

  // Dias totais de assinatura (fração considerada)
  function _diasDeAssinatura(dataAtivacao) {
    const base = _dataBase(dataAtivacao);
    if (!base || isNaN(base.getTime())) return 0;
    const agora = new Date();
    const diffMs = agora.getTime() - base.getTime();
    return Math.max(0, Math.floor(diffMs / (1000 * 60 * 60 * 24)));
  }

  // Dias totais de assinatura (fração considerada)
  function _diasDeAssinatura(dataAtivacao) {
    const base = _dataBase(dataAtivacao);
    if (!base || isNaN(base.getTime())) return 0;
    const agora = new Date();
    const diffMs = agora.getTime() - base.getTime();
    return Math.max(0, Math.floor(diffMs / (1000 * 60 * 60 * 24)));
  }

  // Dias decorridos no nível atual (travado entre 0 e DURACAO_NIVEL_DIAS)
  function _diasNoNivel(nivel, dataAtivacao) {
    const diasTotais = _diasDeAssinatura(dataAtivacao);
    const diasNoNivelAtual = diasTotais - (nivel - 1) * DURACAO_NIVEL_DIAS;
    return Math.max(0, Math.min(DURACAO_NIVEL_DIAS, diasNoNivelAtual));
  }

  // Dias decorridos no nível atual (travado entre 0 e DURACAO_NIVEL_DIAS)
  function _diasNoNivel(nivel, dataAtivacao) {
    const diasTotais = _diasDeAssinatura(dataAtivacao);
    const diasNoNivelAtual = diasTotais - (nivel - 1) * DURACAO_NIVEL_DIAS;
    return Math.max(0, Math.min(DURACAO_NIVEL_DIAS, diasNoNivelAtual));
  }

  // Nível de uma edição: campo `nivel` se existir; senão, faixa legada por numeração.
  function _nivelDaEdicao(ed) {
    const nv = parseInt(ed.nivel, 10);
    if (nv && nv > 0) return nv;
    const numero = parseInt(ed.numero, 10);
    if (numero && !isNaN(numero)) {
      return Math.floor((numero - 1) / EDICOES_POR_MODULO_FALLBACK) + 1;
    }
    return 1;
  }

  function _nivelLiberado(nivel, dataAtivacao) {
    if (!dataAtivacao) return true;
    // Nível 1 libera no dia 0. Nível 2 libera no dia 91, Nível 3 no 181, etc.
    const diasNecessarios = (nivel - 1) * DURACAO_NIVEL_DIAS + (nivel > 1 ? 1 : 0);
    return _diasDeAssinatura(dataAtivacao) >= diasNecessarios;
  }

  function _dataAberturaNivel(nivel, dataAtivacao) {
    const base = _dataBase(dataAtivacao);
    if (!base) return null;
    const d = new Date(base);
    // Nível 1 não tem data de abertura (já está aberto). Nível 2 abre 91 dias após a ativação, etc.
    const diasParaAdicionar = (nivel - 1) * DURACAO_NIVEL_DIAS + (nivel > 1 ? 1 : 0);
    d.setDate(d.getDate() + diasParaAdicionar);
    return d;
  }

  /* ---------- Agrupamento e renderização ---------- */

  function _renderizarTipo(tipo, edicoes, dataAtivacao) {
    const modulos = _agruparPorNivel(edicoes);
    const icone = _iconeDoTipo(tipo);
    let html = '<div class="rs-trilha-tipo-section"><div class="rs-trilha-tipo-header"><span class="rs-trilha-tipo-icone">' + _esc(icone) + '</span><h2 class="rs-trilha-tipo-nome">' + _esc(tipo.nome) + '</h2></div>';
    if (modulos.length === 0) {
      html += '<div class="rs-trilha-vazio">Nenhum conteúdo encontrado para este tipo.</div>';
    } else {
      modulos.forEach(function (mod) {
        html += _renderizarModulo(mod.nivel, mod.edicoes, dataAtivacao);
      });
    }
    html += '</div>';
    return html;
  }

  // Agrupa por campo `nivel` (fallback: faixa de 12 na numeração).
  // Retorna [{ nivel, edicoes }] ordenado pelo número da edição dentro de cada nível.
  function _agruparPorNivel(edicoes) {
    const mapa = {};
    edicoes.forEach(function (ed) {
      const nv = _nivelDaEdicao(ed);
      if (!mapa[nv]) mapa[nv] = [];
      mapa[nv].push(ed);
    });
    return Object.keys(mapa).map(Number).sort(function (a, b) { return a - b; }).map(function (nv) {
      const eds = mapa[nv].sort(function (a, b) {
        return (parseInt(a.numero, 10) || 0) - (parseInt(b.numero, 10) || 0);
      });
      return { nivel: nv, edicoes: eds };
    });
  }

  function _renderizarModulo(nivel, edicoes, dataAtivacao) {
    const aberto = _nivelLiberado(nivel, dataAtivacao);
    const diasNoNivel = _diasNoNivel(nivel, dataAtivacao);
    const pctTempo = (diasNoNivel / DURACAO_NIVEL_DIAS) * 100;

    // Status: futuro → Aguardando (com data de abertura) | corrente → Em andamento | passado → Completo
    let classeStatus = 'andamento', labelStatus = 'Em andamento';
    if (!aberto) {
      classeStatus = 'aguardando';
      const dataAbertura = _dataAberturaNivel(nivel, dataAtivacao);
      labelStatus = dataAbertura
        ? 'Abre em ' + dataAbertura.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' })
        : 'Aguardando';
    } else if (diasNoNivel >= DURACAO_NIVEL_DIAS) {
      classeStatus = 'completo';
      labelStatus = 'Completo';
    }

    const primeira = edicoes[0];
    const ultima = edicoes[edicoes.length - 1];
    const nEdicoes = edicoes.length;
    const numeros = (primeira.numero && ultima.numero)
      ? ' · Conteúdos ' + String(primeira.numero).padStart(3, '0') + '–' + String(ultima.numero).padStart(3, '0')
      : '';

    let html = '<div class="rs-trilha-modulo' + (aberto ? '' : ' bloqueado') + '">';
    html += '<div class="rs-trilha-modulo-header"><div><h3 class="rs-trilha-modulo-titulo">Nível ' + nivel + '</h3>' +
      '<div class="rs-trilha-modulo-sub">' + nEdicoes + ' conteúdo' + (nEdicoes > 1 ? 's' : '') + numeros + '</div></div>' +
      '<span class="rs-trilha-modulo-status ' + _esc(classeStatus) + '">' + _esc(labelStatus) + '</span></div>';

    // Barra 1: TEMPO no nível (90 dias) — aplica-se ao nível corrente e aos passados
    const diasRestantes = Math.max(0, DURACAO_NIVEL_DIAS - diasNoNivel);
    const labelTempo = aberto
      ? (classeStatus === 'completo'
          ? DURACAO_NIVEL_DIAS + '/' + DURACAO_NIVEL_DIAS + ' dias ✅'
          : diasNoNivel + '/' + DURACAO_NIVEL_DIAS + ' dias (faltam ' + diasRestantes + ')')
      : '0/' + DURACAO_NIVEL_DIAS + ' dias';

    html += '<div class="rs-trilha-barra-wrap"><div class="rs-trilha-barra-label"><span>⏳ Tempo no nível</span><span>' +
      labelTempo + '</span></div>' +
      '<div class="rs-trilha-barra"><div class="rs-trilha-barra-fill tempo" style="width:' + pctTempo + '%"></div></div></div>';

    // Barra 2: quizzes aprovados no nível (só ed. do nível já acessíveis e com quiz ativo)
    const quizzesInfo = _calcularQuizzesModulo(nivel, edicoes, dataAtivacao);
    if (quizzesInfo.total > 0) {
      const pctQuizzes = (quizzesInfo.aprovados / quizzesInfo.total) * 100;
      const classeQ = quizzesInfo.aprovados === quizzesInfo.total ? 'completo' : '';
      html += '<div class="rs-trilha-barra-wrap"><div class="rs-trilha-barra-label"><span>🧠 Quizzes</span><span>' +
        quizzesInfo.aprovados + '/' + quizzesInfo.total + ' aprovados</span></div>' +
        '<div class="rs-trilha-barra"><div class="rs-trilha-barra-fill quiz ' + classeQ + '" style="width:' + pctQuizzes + '%"></div></div></div>';
    }

    html += '<div class="rs-trilha-edicoes-grid">';
    edicoes.forEach(function (ed) {
      const liberada = aberto; // nível aberto → todas as edições dele acessíveis
      const numero = ed.numero || '';
      const titulo = ed.titulo || ('Conteúdo ' + numero);
      let badge = '';
      if (!liberada) {
        badge = '<span class="rs-trilha-edicao-badge">🔒</span>';
      } else if (_quizAprovado(ed.id)) {
        badge = '<span class="rs-trilha-edicao-badge">✅</span>';
      }
      html += '<div class="rs-trilha-edicao-card ' + (liberada ? '' : 'bloqueado') + '" data-nid="' + _esc(ed.id) + '">' +
        badge +
        '<div class="rs-trilha-edicao-numero">Conteúdo ' + _esc(numero) + '</div>' +
        '<div class="rs-trilha-edicao-titulo">' + _esc(titulo) + '</div>' +
        _renderizarBotaoResumo(ed) +
        '</div>';
    });
    html += '</div></div>';
    return html;
  }

  function _renderizarBotaoResumo(ed) {
    const resumo = (ed.resumo || '').toString().trim();
    if (!resumo) return '';
    return '<button class="rs-trilha-btn-resumo" type="button"><span class="txt">Ver resumo</span><span class="seta">▼</span></button>' +
      '<div class="rs-trilha-resumo-box">' + _esc(resumo) + '</div>';
  }

  // Quizzes do nível: só conta edições acessíveis (nível aberto) com quiz ativo
  function _calcularQuizzesModulo(nivel, edicoes, dataAtivacao) {
    const aberto = _nivelLiberado(nivel, dataAtivacao);
    const candidatas = aberto
      ? edicoes.filter(function (ed) { return ed.quiz && ed.quiz.ativo === true; })
      : [];
    return {
      total: candidatas.length,
      aprovados: candidatas.filter(function (ed) { return _quizAprovado(ed.id); }).length
    };
  }

  function _quizAprovado(nid) {
    if (!_quizResumo || !_quizResumo.edicoes) return false;
    const edicao = _quizResumo.edicoes.find(function (e) { return String(e.newsletter_id) === String(nid); });
    return edicao && edicao.aprovado === true;
  }

  function _renderizarExtras(extras) {
    let html = '<div class="rs-trilha-extras-section"><div class="rs-trilha-extras-header"><span style="font-size:20px">⚡</span><h2 class="rs-trilha-extras-titulo">Extras</h2><span class="rs-trilha-extras-badge">Sempre abertos</span></div><div class="rs-trilha-edicoes-grid">';
    extras.forEach(function (ed) {
      const titulo = ed.titulo || 'Extra';
      html += '<div class="rs-trilha-edicao-card" data-nid="' + _esc(ed.id) + '">' +
        (_quizAprovado(ed.id) ? '<span class="rs-trilha-edicao-badge">✅</span>' : '') +
        '<div class="rs-trilha-edicao-numero">⚡ Extra</div>' +
        '<div class="rs-trilha-edicao-titulo">' + _esc(titulo) + '</div>' +
        _renderizarBotaoResumo(ed) +
        '</div>';
    });
    html += '</div></div>';
    return html;
  }

  function _fechar() {
    if (_painel) {
      _painel.style.opacity = '0';
      _painel.style.transition = 'opacity .2s';
      setTimeout(function () {
        _painel.style.opacity = '';
        _painel.style.transition = '';
        _painel.style.display = 'none';
      }, 200);
    }
  }

  function _esc(s) {
    return String(s || '').replace(/[&<>"']/g, function (m) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m];
    });
  }

  // ═══════════════════════════════════════════════════════════════
  // TRILHA 2.0 — MODO LISTA (Biblioteca)
  // ═══════════════════════════════════════════════════════════════

  // Bind de listeners para o modo Trilha (atual)
  function _bindTrilhaListeners(container, uid) {
    container.querySelectorAll('.rs-trilha-edicao-card:not(.bloqueado)').forEach(function (card) {
      card.addEventListener('click', function () {
        const nid = card.dataset.nid;
        if (nid && typeof window.navegarParaEdicao === 'function') {
          _fechar();
          window.navegarParaEdicao(nid);
        }
      });
    });
    container.querySelectorAll('.rs-trilha-btn-resumo').forEach(function (btn) {
      btn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        const box = btn.parentElement.querySelector('.rs-trilha-resumo-box');
        if (!box) return;
        const aberto = box.classList.toggle('aberto');
        btn.classList.toggle('aberto', aberto);
        btn.querySelector('.txt').textContent = aberto ? 'Fechar resumo' : 'Ver resumo';
      });
    });
  }

  // Helpers de favoritos e lidas (mesmas chaves do drawer)
  function _getLidasKey(uid) { return 'rs_lidas_' + (uid || 'anon'); }
  function _getLidas(uid) {
    try { return JSON.parse(localStorage.getItem(_getLidasKey(uid)) || '{}'); }
    catch { return {}; }
  }
  function _getFavoritasKey(uid) { return 'rs_favs_' + (uid || 'anon'); }
  function _getFavoritas(uid) {
    try { return JSON.parse(localStorage.getItem(_getFavoritasKey(uid)) || '{}'); }
    catch { return {}; }
  }
  function _toggleFavorito(uid, nid) {
    const favs = _getFavoritas(uid);
    if (favs[nid]) delete favs[nid];
    else favs[nid] = { ts: Date.now() };
    try { localStorage.setItem(_getFavoritasKey(uid), JSON.stringify(favs)); } catch {}
  }
  function _toggleLida(uid, nid) {
    const lidas = _getLidas(uid);
    if (lidas[nid]) delete lidas[nid];
    else lidas[nid] = { ts: Date.now(), manual: true };
    try { localStorage.setItem(_getLidasKey(uid), JSON.stringify(lidas)); } catch {}
  }

  // Renderização do modo Lista (novo) — agrupamento por Tipo → Nível → Edições
  function _renderizarLista(todas, tiposInclusos, dataAtivacao, uid) {
    const lidas = _getLidas(uid);
    const favoritas = _getFavoritas(uid);
    const termoBusca = (_trilhaState.termoBusca || '').trim().toLowerCase();
    const filtroLidas = _trilhaState.filtroLidas || 'todas';

    let html = '<div style="padding:16px">';

    // ── Busca ──
    html += '<div style="margin-bottom:16px">' +
      '<input type="text" id="trilha-busca" placeholder="🔍 Buscar por título..." value="' + _esc(termoBusca) + '" ' +
      'style="width:100%;padding:10px 14px;background:var(--rs-card2,#162032);border:1px solid var(--rs-borda,#334155);' +
      'border-radius:8px;color:var(--rs-text,#f1f5f9);font-size:13px;outline:none" />' +
    '</div>';

    // ── Filtros ──
    const filtros = [
      { key: 'todas', label: 'Todas' },
      { key: 'nao_lidas', label: 'Não lidas' },
      { key: 'lidas', label: 'Lidas' },
      { key: 'favoritas', label: 'Favoritas' },
    ];
    html += '<div style="display:flex;gap:6px;margin-bottom:20px;flex-wrap:wrap">';
    filtros.forEach(function (f) {
      const ativo = filtroLidas === f.key;
      html += '<button class="trilha-filtro-btn" data-filtro="' + f.key + '" type="button" ' +
        'style="flex:1;min-width:80px;padding:8px;background:' + (ativo ? 'var(--azul,#0A3D62)' : 'var(--rs-card2,#162032)') + ';' +
        'color:' + (ativo ? '#fff' : 'var(--rs-muted,#94a3b8)') + ';border:1px solid ' + (ativo ? 'var(--azul,#0A3D62)' : 'var(--rs-borda,#334155)') + ';' +
        'border-radius:6px;font-size:11px;font-weight:700;cursor:pointer">' + f.label + '</button>';
    });
    html += '</div>';

    // ── Agrupamento por Tipo → Nível → Edições ──
    const buscaAtiva = termoBusca.length > 0;

    tiposInclusos.forEach(function (tipo) {
      const edicoesTipo = _filtrarPorTipo(todas, tipo.id);
      
      // Agrupa por nível dentro deste tipo
      const edicoesPorNivel = {};
      edicoesTipo.forEach(function (ed) {
        const nv = _nivelDaEdicao(ed);
        if (!edicoesPorNivel[nv]) edicoesPorNivel[nv] = [];
        edicoesPorNivel[nv].push(ed);
      });

      const niveisOrdenados = Object.keys(edicoesPorNivel).map(Number).sort(function (a, b) { return a - b; });

      // Aplica filtros e busca em cada nível
      let totalEdicoesTipo = 0;
      const niveisFiltrados = {};
      
      niveisOrdenados.forEach(function (nv) {
        const eds = edicoesPorNivel[nv].filter(function (ed) {
          // Filtro de busca
          if (termoBusca) {
            const titulo = (ed.titulo || '').toLowerCase();
            const numero = String(ed.numero || '');
            if (!titulo.includes(termoBusca) && !numero.includes(termoBusca)) return false;
          }
          // Filtro de lidas
          if (filtroLidas === 'lidas' && !lidas[ed.id]) return false;
          if (filtroLidas === 'nao_lidas' && lidas[ed.id]) return false;
          if (filtroLidas === 'favoritas' && !favoritas[ed.id]) return false;
          return true;
        });
        
        if (eds.length > 0) {
          niveisFiltrados[nv] = eds;
          totalEdicoesTipo += eds.length;
        }
      });

      // Se não há edições após filtros, pula este tipo
      if (totalEdicoesTipo === 0) return;

      // Cabeçalho do tipo (colapsável)
      const tipoAberto = _trilhaState.tiposAbertos[tipo.id] !== false || buscaAtiva; // padrão: aberto, ou sempre aberto se busca ativa
      html += '<div style="margin-bottom:20px">';
      html += '<div class="trilha-tipo-header" data-tipo-id="' + _esc(tipo.id) + '" style="display:flex;align-items:center;gap:10px;padding:14px 16px;' +
        'background:var(--rs-card,#1e293b);border:1px solid var(--rs-borda,#334155);border-radius:10px;cursor:pointer;margin-bottom:12px">' +
        '<span style="font-size:16px">' + (tipoAberto ? '▾' : '▸') + '</span>' +
        '<span style="font-size:20px">' + _esc(_iconeDoTipo(tipo)) + '</span>' +
        '<span style="flex:1;font-size:14px;font-weight:700;color:var(--rs-text,#f1f5f9)">' + _esc(tipo.nome) + '</span>' +
        '<span style="font-size:12px;color:var(--rs-muted,#94a3b8);font-weight:600">' + totalEdicoesTipo + ' edição' + (totalEdicoesTipo > 1 ? 's' : '') + '</span>' +
      '</div>';

      if (tipoAberto) {
        // Renderiza níveis dentro deste tipo
        niveisOrdenados.forEach(function (nv) {
          const eds = niveisFiltrados[nv];
          if (!eds || eds.length === 0) return;

          const aberto = _nivelLiberado(nv, dataAtivacao);
          const nivelKey = tipo.id + '_' + nv;
          const nivelAberto = _trilhaState.niveisAbertos[nivelKey] !== false || buscaAtiva;

          html += '<div style="margin-bottom:12px;margin-left:8px">';
          html += '<div class="trilha-nivel-header" data-nivel-key="' + _esc(nivelKey) + '" style="display:flex;align-items:center;gap:8px;padding:10px 12px;' +
            'background:var(--rs-card2,#162032);border:1px solid var(--rs-borda,#334155);border-radius:8px;cursor:pointer;margin-bottom:8px">' +
            '<span style="font-size:13px">' + (nivelAberto ? '▾' : '▸') + '</span>' +
            '<span style="flex:1;font-size:13px;font-weight:700;color:var(--rs-text,#f1f5f9)">Nível ' + nv + '</span>' +
            '<span style="font-size:11px;color:var(--rs-muted,#94a3b8)">' + eds.length + ' edição' + (eds.length > 1 ? 's' : '') + '</span>' +
            (!aberto ? '<span style="font-size:10px;padding:2px 6px;background:rgba(100,116,139,0.18);color:var(--rs-muted,#94a3b8);border-radius:4px;margin-left:6px">🔒 Bloqueado</span>' : '') +
          '</div>';

          if (nivelAberto) {
            html += '<div style="margin-left:16px">';
            eds.forEach(function (ed) {
              const lida = !!lidas[ed.id];
              const favorita = !!favoritas[ed.id];
              const numero = ed.numero || '';
              const titulo = ed.titulo || ('Conteúdo ' + numero);
              const data = ed.data_publicacao ? new Date(ed.data_publicacao.toDate ? ed.data_publicacao.toDate() : ed.data_publicacao).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric' }) : '';
              const extra = String(ed.formato).toLowerCase() === 'extra';

              // Verifica se o nível está liberado
              const nivelLiberado = aberto; // 'aberto' já foi calculado acima com _nivelLiberado(nv, dataAtivacao)

              html += '<div class="trilha-edicao-item' + (nivelLiberado ? '' : ' bloqueado') + '" data-nid="' + _esc(ed.id) + '" style="display:flex;align-items:center;gap:8px;padding:14px 16px;' +
                'background:var(--rs-card2,#162032);border:1px solid var(--rs-borda,#334155);border-radius:10px;margin-bottom:8px;' +
                'cursor:' + (nivelLiberado ? 'pointer' : 'not-allowed') + ';opacity:' + (nivelLiberado ? '1' : '0.5') + ';transition:all .15s">' +
                // Marcador lida/não lida (só renderiza se liberado)
                (nivelLiberado
                  ? '<span class="trilha-lida-dot" data-nid="' + _esc(ed.id) + '" title="' + (lida ? 'Marcar como não lida' : 'Marcar como lida') + '" style="display:inline-flex;align-items:center;justify-content:center;width:44px;height:44px;flex-shrink:0;cursor:pointer;margin:-10px 0 -10px -10px;padding:10px">' +
                      '<span style="width:14px;height:14px;border-radius:50%;background:' + (lida ? 'transparent' : 'var(--azul,#3b82f6)') + ';border:2px solid var(--azul,#3b82f6);display:block"></span>' +
                    '</span>'
                  : '') +
                '<div style="flex:1;min-width:0">' +
                  '<div style="font-size:14px;font-weight:600;color:var(--rs-text,#f1f5f9);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + _esc(titulo) + '</div>' +
                  '<div style="font-size:12px;color:var(--rs-muted,#94a3b8);margin-top:3px">' + data + ' · Ed. ' + _esc(String(numero).padStart(3, '0')) + (extra ? ' <span style="font-size:10px;font-weight:700;color:#d97706;background:rgba(245,158,11,0.15);padding:2px 6px;border-radius:4px;margin-left:4px">⚡ EXTRA</span>' : '') + '</div>' +
                '</div>' +
                // Badge de bloqueio OU botão de favoritar
                (!nivelLiberado
                  ? '<span style="font-size:18px;padding:12px;color:var(--rs-muted,#94a3b8)">🔒</span>'
                  : '<button class="trilha-fav-btn" data-nid="' + _esc(ed.id) + '" type="button" style="background:none;border:none;font-size:20px;cursor:pointer;color:' + (favorita ? '#facc15' : 'var(--rs-muted,#94a3b8)') + ';padding:12px;margin:-12px;display:flex;align-items:center;justify-content:center;min-width:44px;min-height:44px" title="' + (favorita ? 'Remover dos favoritos' : 'Favoritar edição') + '">' + (favorita ? '★' : '☆') + '</button>'
                ) +
              '</div>';                // 🔵 Marcador lida/não lida — wrapper invisível 44×44px (área de toque mobile) + círculo visual 14px
                '<span class="trilha-lida-dot" data-nid="' + _esc(ed.id) + '" title="' + (lida ? 'Marcar como não lida' : 'Marcar como lida') + '" style="display:inline-flex;align-items:center;justify-content:center;width:44px;height:44px;flex-shrink:0;cursor:pointer;margin:-10px 0 -10px -10px;padding:10px">' +
                  '<span style="width:14px;height:14px;border-radius:50%;background:' + (lida ? 'transparent' : 'var(--azul,#3b82f6)') + ';border:2px solid var(--azul,#3b82f6);display:block"></span>' +
                '</span>' +
                '<div style="flex:1;min-width:0">' +
                  '<div style="font-size:14px;font-weight:600;color:var(--rs-text,#f1f5f9);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + _esc(titulo) + '</div>' +
                  '<div style="font-size:12px;color:var(--rs-muted,#94a3b8);margin-top:3px">' + data + ' · Ed. ' + _esc(String(numero).padStart(3, '0')) + (extra ? ' <span style="font-size:10px;font-weight:700;color:#d97706;background:rgba(245,158,11,0.15);padding:2px 6px;border-radius:4px;margin-left:4px">⚡ EXTRA</span>' : '') + '</div>' +
                '</div>' +
                // ⭐ Favoritar (área de toque 44x44px)
                '<button class="trilha-fav-btn" data-nid="' + _esc(ed.id) + '" type="button" style="background:none;border:none;font-size:20px;cursor:pointer;color:' + (favorita ? '#facc15' : 'var(--rs-muted,#94a3b8)') + ';padding:12px;margin:-12px;display:flex;align-items:center;justify-content:center;min-width:44px;min-height:44px" title="' + (favorita ? 'Remover dos favoritos' : 'Favoritar edição') + '">' + (favorita ? '★' : '☆') + '</button>' +
              '</div>';
            });
            html += '</div>';
          }
          html += '</div>';
        });
      }
      html += '</div>';
    });

    html += '</div>';
    return html;
  }

  // Bind de listeners para o modo Lista
  function _bindListaListeners(container, uid) {
    // Busca
    const buscaInput = document.getElementById('trilha-busca');
    if (buscaInput) {
      buscaInput.addEventListener('input', function () {
        _trilhaState.termoBusca = this.value;
        const sessao = JSON.parse(localStorage.getItem('rs_pwa_session') || '{}');
        _renderizarConteudo(sessao);
        // Restaura foco após re-render
        requestAnimationFrame(function () {
          const novo = document.getElementById('trilha-busca');
          if (novo) { novo.focus(); novo.setSelectionRange(novo.value.length, novo.value.length); }
        });
      });
    }

    // Filtros
    container.querySelectorAll('.trilha-filtro-btn').forEach(function (btn) {
      btn.addEventListener('click', function () {
        _trilhaState.filtroLidas = this.dataset.filtro;
        const sessao = JSON.parse(localStorage.getItem('rs_pwa_session') || '{}');
        _renderizarConteudo(sessao);
      });
    });

    // Colapsar TIPOS
    container.querySelectorAll('.trilha-tipo-header').forEach(function (header) {
      header.addEventListener('click', function () {
        const tipoId = this.dataset.tipoId;
        _trilhaState.tiposAbertos[tipoId] = !_trilhaState.tiposAbertos[tipoId];
        const sessao = JSON.parse(localStorage.getItem('rs_pwa_session') || '{}');
        _renderizarConteudo(sessao);
      });
    });

    // Colapsar NÍVEIS (dentro de cada tipo)
    container.querySelectorAll('.trilha-nivel-header').forEach(function (header) {
      header.addEventListener('click', function () {
        const nivelKey = this.dataset.nivelKey;
        _trilhaState.niveisAbertos[nivelKey] = !_trilhaState.niveisAbertos[nivelKey];
        const sessao = JSON.parse(localStorage.getItem('rs_pwa_session') || '{}');
        _renderizarConteudo(sessao);
      });
    });

    // Clique na edição (navega)
    container.querySelectorAll('.trilha-edicao-item').forEach(function (item) {
      item.addEventListener('click', function (e) {
        if (e.target.classList.contains('trilha-fav-btn') || e.target.classList.contains('trilha-lida-dot')) return;
        // Impede navegação se estiver bloqueado
        if (item.classList.contains('bloqueado')) return;
        const nid = this.dataset.nid;
        if (nid && typeof window.navegarParaEdicao === 'function') {
          _fechar();
          window.navegarParaEdicao(nid);
        }
      });
    });
    // Favoritar
    container.querySelectorAll('.trilha-fav-btn').forEach(function (btn) {
      btn.addEventListener('click', function (e) {
        e.stopPropagation();
        _toggleFavorito(uid, this.dataset.nid);
        const sessao = JSON.parse(localStorage.getItem('rs_pwa_session') || '{}');
        _renderizarConteudo(sessao);
      });
    });

    // Marcar/desmarcar lida
    container.querySelectorAll('.trilha-lida-dot').forEach(function (dot) {
      dot.addEventListener('click', function (e) {
        e.stopPropagation();
        _toggleLida(uid, this.dataset.nid);
        const sessao = JSON.parse(localStorage.getItem('rs_pwa_session') || '{}');
        _renderizarConteudo(sessao);
      });
    });
  }


  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();