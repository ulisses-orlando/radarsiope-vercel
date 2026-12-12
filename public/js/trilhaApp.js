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
      @media (max-width: 640px) {
        .rs-trilha-edicoes-grid { grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); }
        .rs-trilha-titulo { font-size: 14px; }
        .rs-trilha-btn-radarTeca { font-size: 11px; padding: 6px 10px; }
      }
    `;
    document.head.appendChild(style);
  }

  async function _abrir() {
    if (typeof window._checarSessaoCritica === 'function') {
      if (!(await window._checarSessaoCritica())) return;
    }
    let sessao;
    try { sessao = JSON.parse(localStorage.getItem('rs_pwa_session') || '{}'); } catch (e) { sessao = {}; }
    if (!sessao.uid || sessao.segmento !== 'assinante') {
      console.warn('[Trilha] Usuário não é assinante');
      return;
    }
    try { _quizResumo = await _buscarQuizResumo(sessao.uid); }
    catch (e) { console.warn('[Trilha] Falha ao buscar quiz-resumo-geral:', e); _quizResumo = null; }
    // Invalida cache para sempre refletir liberações recém-feitas pelo admin
    _todasEdicoesCache = null;
    _renderizarPainel(sessao);
  }

  async function _buscarQuizResumo(uid) {
    const resp = await fetch('/api/pagamentoMP?acao=quiz-resumo-geral&uid=' + encodeURIComponent(uid));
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
        '<button class="rs-trilha-btn-radarTeca" type="button">📚 Ver por tipo</button>';
      const container = document.createElement('div');
      container.id = 'rs-trilha-container';
      _painel.appendChild(header);
      _painel.appendChild(container);
      document.body.appendChild(_painel);
      header.querySelector('.rs-trilha-btn-voltar').addEventListener('click', _fechar);
      header.querySelector('.rs-trilha-btn-radarTeca').addEventListener('click', function () {
        _fechar();
        window.dispatchEvent(new CustomEvent('rs:abrirEdicoes'));
      });
    } else {
      _painel.style.display = 'flex';
    }
    _renderizarConteudo(sessao);
  }

  async function _renderizarConteudo(sessao) {
    const container = document.getElementById('rs-trilha-container');
    if (!container) return;
    container.innerHTML = '<div class="rs-trilha-loading"><div class="rs-trilha-loading-icon">🗺️</div><div>Carregando sua trilha...</div></div>';
    try {
      const dataAtivacao = sessao.data_ativacao ? new Date(sessao.data_ativacao) : null;
      const tiposInclusos = sessao.tiposInclusos || [];
      if (!tiposInclusos.length) {
        container.innerHTML = '<div class="rs-trilha-erro"><div style="font-size:40px;margin-bottom:16px">📭</div><div>Nenhum tipo de newsletter encontrado no seu plano.</div></div>';
        return;
      }
      const todas = await _buscarTodasEdicoes();
      let html = '';
      for (const tipo of tiposInclusos) {
        const edicoes = _filtrarPorTipo(todas, tipo.id);
        html += _renderizarTipo(tipo, edicoes, dataAtivacao);
      }
      const extras = _filtrarExtras(todas);
      if (extras.length) html += _renderizarExtras(extras);
      container.innerHTML = html;
      // Clique no card → abre a edição (cards bloqueados não clicam)
      container.querySelectorAll('.rs-trilha-edicao-card:not(.bloqueado)').forEach(function (card) {
        card.addEventListener('click', function () {
          const nid = card.dataset.nid;
          if (nid && typeof window.navegarParaEdicao === 'function') {
            _fechar();
            window.navegarParaEdicao(nid);
          }
        });
      });
      // Botão "Ver resumo" → expansão inline (navegação não dispara)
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
    } catch (err) {
      console.error('[Trilha] Erro ao renderizar:', err);
      container.innerHTML = '<div class="rs-trilha-erro"><div style="font-size:40px;margin-bottom:16px">❌</div><div>Erro ao carregar a trilha.</div><div style="font-size:12px;margin-top:8px;opacity:0.7">' + _esc(err.message) + '</div></div>';
    }
  }

  async function _buscarTodasEdicoes() {
    if (_todasEdicoesCache && (Date.now() - _todasEdicoesCacheTs) < CACHE_TTL_MS) {
      return _todasEdicoesCache;
    }
    if (!window.db) { console.warn('[Trilha] window.db não está disponível'); return []; }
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

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();