/* ==========================================================================
quizResumo.js — Resumo Geral de Quiz (todas as edições)
Integração com: Central + API /api/pagamentoMP (acao=quiz-resumo-geral)
Reaproveita as classes CSS já injetadas por quizApp.js quando disponíveis
(rs-quiz-hist-*, rs-quiz-score-circle) e injeta apenas o que falta.

MELHORIAS IMPLEMENTADAS:
- Ordenação: mais recentes primeiro (baseado na ordem de inserção do backend)
- Limite de 10 edições visíveis com scroll
- Botão "Ver todas" para expandir lista completa
- Scrollbar personalizada
- Cores ajustadas para contraste no tema dark (texto do círculo em azul escuro)
========================================================================== */
(function () {
'use strict';

const MAX_EDICOES_VISIVEIS = 10;
const _esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ────────────────────────────────────────────────────────────────────────
// PÚBLICO
// ────────────────────────────────────────────────────────────────────────
async function renderizar(containerId, uid) {
  const container = document.getElementById(containerId);
  if (!container) return;
  if (!uid) { container.innerHTML = ''; return; }
  
  container._rsQuizResumoUid = uid;  // ← NOVO: armazena uid para uso posterior
  
  injetarEstilosCSS();
  _renderizarSkeleton(container);
  
  let resumo;
  try {
    resumo = await _buscarResumoGeral(uid);
  } catch (e) {
    console.warn('[QuizResumo] Falha ao buscar resumo geral:', e);
    container.innerHTML = `<p class="rs-quiz-resumo-erro">Não foi possível carregar seu desempenho no quiz agora.</p>`;
    return;
  }
  
  container._rsQuizResumoCache = resumo;
  _renderizarResumo(container, resumo);
}

// ────────────────────────────────────────────────────────────────────────
// RENDER
// ────────────────────────────────────────────────────────────────────────
function _ordenarEdicoes(edicoes) {
    // Backend retorna ordem de inserção (mais antigo primeiro).
    // idx é usado como fallback quando não há data — sem precisar de reverse() no final,
    // o que evitava a inversão indevida da ordenação por data.
    return edicoes
        .map((e, idx) => ({ e, idx }))
        .sort((a, b) => {
            const dateA = a.e.data_publicacao_app || a.e.data_resposta || a.e.ultima_tentativa;
            const dateB = b.e.data_publicacao_app || b.e.data_resposta || b.e.ultima_tentativa;
            if (dateA && dateB) {
                return new Date(dateB) - new Date(dateA); // mais recente primeiro
            }
            return b.idx - a.idx; // sem data: inverte ordem do backend, item por item
        })
        .map(o => o.e);
}

function _renderizarSkeleton(container) {
    container.innerHTML = `<div class="rs-quiz-skeleton"> <div class="rs-quiz-sk-line w60"></div> <div class="rs-quiz-sk-line w40"></div> </div>`;
}

function _renderizarResumo(container, resumo) {
  const {
    edicoes = [],
    total_edicoes_feitas = 0,
    total_edicoes_aprovadas = 0,
    media_geral = 0
  } = resumo;
  
  if (total_edicoes_feitas === 0) {
    container.innerHTML = `
      <div class="rs-quiz-resumo-vazio">
        <div class="rs-quiz-cta-icon">🧠</div>
        <p>Você ainda não respondeu nenhum quiz. Responda aos quizzes das edições para acompanhar seu desempenho aqui.</p>
      </div>
    `;
    return;
  }
  
  const percentualAprovacao = Math.round((total_edicoes_aprovadas / total_edicoes_feitas) * 100);
  const edicoesOrdenadas = _ordenarEdicoes(edicoes);
  const haMaisEdicoes = edicoesOrdenadas.length > MAX_EDICOES_VISIVEIS;
  const edicoesVisiveis = haMaisEdicoes 
    ? edicoesOrdenadas.slice(0, MAX_EDICOES_VISIVEIS) 
    : edicoesOrdenadas;
  
  const linhas = edicoesVisiveis.map(e => {
    const dataFormatada = e.data_publicacao_app || e.data_resposta 
      ? new Date(e.data_publicacao_app || e.data_resposta).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit' })
      : '';
    return `
      <div class="rs-quiz-hist-row rs-quiz-resumo-row">
        <span class="rs-quiz-hist-status">${e.aprovado ? '✅' : '❌'}</span>
        <span class="rs-quiz-hist-score ${e.aprovado ? 'aprovado' : 'reprovado'}">${e.melhor_pontuacao}%</span>
        <span class="rs-quiz-resumo-titulo-edicao" title="${_esc(e.titulo)}">${_esc(e.titulo)}</span>
        <span class="rs-quiz-hist-data">${dataFormatada ? dataFormatada + ' · ' : ''}${e.tentativas_usadas}× tentativa${e.tentativas_usadas > 1 ? 's' : ''}</span>
        <button type="button" class="rs-quiz-resumo-ver-respostas" data-newsletter-id="${e.newsletter_id}" title="Ver respostas">👁</button>
      </div>
    `;
  }).join('');
  
  const botaoVerTodas = haMaisEdicoes ? `
    <button class="rs-quiz-ver-todas-btn" onclick="QuizResumoManager.mostrarTodas('${container.id}')">
      Ver meu desempenho em todas as ${edicoesOrdenadas.length} edições ↓
    </button>
  ` : '';
  
  container.innerHTML = `
    <div class="rs-quiz-resumo-card">
      <div class="rs-quiz-score-circle ${percentualAprovacao >= 70 ? 'aprovado' : 'reprovado'}">
        <span>${media_geral}%</span>
      </div>
      <div class="rs-quiz-resumo-stats">
        <p class="rs-quiz-resumo-media">Média geral entre as edições que você já respondeu</p>
        <p class="rs-quiz-resumo-aprovacao">
          <strong>${total_edicoes_aprovadas}</strong> de <strong>${total_edicoes_feitas}</strong> edições aprovadas
          <span class="rs-quiz-info">${percentualAprovacao}%</span>
        </p>
      </div>
    </div>
    <div class="rs-quiz-hist-lista rs-quiz-resumo-lista">
      ${linhas}
    </div>
    ${botaoVerTodas}
  `;
  
  // ✅ CORREÇÃO: bind dos botões "Ver respostas"
  const botoes = container.querySelectorAll('.rs-quiz-resumo-ver-respostas');
  botoes.forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const newsletterId = btn.dataset.newsletterId;
      const uid = container._rsQuizResumoUid;
      if (uid && newsletterId) {
        await _abrirRevisaoDaEdicao(uid, newsletterId);
      } else {
        console.error('[QuizResumo] uid ou newsletterId ausente:', { uid, newsletterId });
      }
    });
  });
}

// ────────────────────────────────────────────────────────────────────────
// EXPANDIR LISTA
// ────────────────────────────────────────────────────────────────────────
function _mostrarTodas(containerId) {
  const container = document.getElementById(containerId);
  if (!container) return;
  const resumo = container._rsQuizResumoCache;
  if (!resumo) {
    console.warn('[QuizResumo] Cache do resumo não encontrado — recarregue o componente.');
    return;
  }
  const btn = container.querySelector('.rs-quiz-ver-todas-btn');
  if (btn) btn.disabled = true;
  
  const edicoesOrdenadas = _ordenarEdicoes(resumo.edicoes || []);
  const linhas = edicoesOrdenadas.map(e => {
    const dataFormatada = e.data_publicacao_app || e.data_resposta 
      ? new Date(e.data_publicacao_app || e.data_resposta).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit' })
      : '';
    return `
      <div class="rs-quiz-hist-row rs-quiz-resumo-row">
        <span class="rs-quiz-hist-status">${e.aprovado ? '✅' : '❌'}</span>
        <span class="rs-quiz-hist-score ${e.aprovado ? 'aprovado' : 'reprovado'}">${e.melhor_pontuacao}%</span>
        <span class="rs-quiz-resumo-titulo-edicao" title="${_esc(e.titulo)}">${_esc(e.titulo)}</span>
        <span class="rs-quiz-hist-data">${dataFormatada ? dataFormatada + ' · ' : ''}${e.tentativas_usadas}× tentativa${e.tentativas_usadas > 1 ? 's' : ''}</span>
        <button type="button" class="rs-quiz-resumo-ver-respostas" data-newsletter-id="${e.newsletter_id}" title="Ver respostas">👁</button>
      </div>
    `;
  }).join('');
  
  const lista = container.querySelector('.rs-quiz-resumo-lista');
  if (lista) {
    lista.innerHTML = linhas;
    lista.classList.add('rs-quiz-lista-expandida');
  }
  
  // ✅ CORREÇÃO: bind dos botões "Ver respostas"
  const botoes = container.querySelectorAll('.rs-quiz-resumo-ver-respostas');
  botoes.forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const newsletterId = btn.dataset.newsletterId;
      const uid = container._rsQuizResumoUid;
      if (uid && newsletterId) {
        await _abrirRevisaoDaEdicao(uid, newsletterId);
      }
    });
  });
  
  const btnAtual = container.querySelector('.rs-quiz-ver-todas-btn');
  if (btnAtual) btnAtual.remove();
}

// ────────────────────────────────────────────────────────────────────────
// API
// ────────────────────────────────────────────────────────────────────────
async function _buscarResumoGeral(uid) {
  // 🔧 Adiciona timestamp para evitar cache do navegador
  const url = `/api/pagamentoMP?acao=quiz-resumo-geral&uid=${encodeURIComponent(uid)}&_t=${Date.now()}`;
  const resp = await fetch(url, { 
    method: 'GET',
    cache: 'no-store',
    headers: {
      ...window._hdrCred?.(),
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'Pragma': 'no-cache'
    }
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const data = await resp.json();
  if (!data.ok) throw new Error(data.message || 'Erro ao buscar resumo geral');
  return data;
}

// ────────────────────────────────────────────────────────────────────────
// API — Detalhes da edição (perguntas + tentativas)
// ────────────────────────────────────────────────────────────────────────
async function _buscarDetalhesEdicao(uid, newsletterId) {
  const url = `/api/pagamentoMP?acao=quiz-detalhes-edicao&uid=${encodeURIComponent(uid)}&newsletter_id=${encodeURIComponent(newsletterId)}&_t=${Date.now()}`;
  const resp = await fetch(url, {
    method: 'GET',
    cache: 'no-store',
    headers: {
      ...window._hdrCred?.(),
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'Pragma': 'no-cache'
    }
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const data = await resp.json();
  if (!data.ok) throw new Error(data.message || 'Erro ao buscar detalhes da edição');
  return data;
}

// ────────────────────────────────────────────────────────────────────────
// Abrir revisão de uma edição a partir do resumo
// ────────────────────────────────────────────────────────────────────────
// ────────────────────────────────────────────────────────────────────────
// Helpers locais
// ────────────────────────────────────────────────────────────────────────
function _formatarDataResumo(value) {
  if (!value) return '—';
  try {
    const d = value?._seconds ? new Date(value._seconds * 1000) : new Date(value);
    return d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
  } catch { return '—'; }
}

// ────────────────────────────────────────────────────────────────────────
// Abrir lista de tentativas da edição (igual ao "Seus Resultados" do quizApp)
// Depois, cada "Ver respostas" abre a revisão daquela tentativa.
// ────────────────────────────────────────────────────────────────────────
async function _abrirRevisaoDaEdicao(uid, newsletterId) {
  const btn = document.querySelector(`[data-newsletter-id="${newsletterId}"]`);
  if (btn) {
    btn.disabled = true;
    btn.textContent = '⏳';
  }

  try {
    const detalhes = await _buscarDetalhesEdicao(uid, newsletterId);

    if (!detalhes.revisao_liberada) {
      alert('🔒 As respostas ficam disponíveis após a aprovação ou ao esgotar as tentativas.');
      return;
    }

    if (!detalhes.tentativas || detalhes.tentativas.length === 0) {
      alert('Nenhuma tentativa encontrada para esta edição.');
      return;
    }

    // Mais recente primeiro (mesma ordem visual do modal de histórico do quizApp)
    const tentativas = [...detalhes.tentativas];
    const tentativas_total = tentativas.length;
    const tentativas_max = detalhes.tentativas_max || tentativas_total;
    const revisaoLiberada = detalhes.revisao_liberada === true;
    const perguntas = Array.isArray(detalhes.perguntas) ? detalhes.perguntas : [];

    const linhas = tentativas.map((t, i) => {
      // número: 3ª, 2ª, 1ª (mais recente no topo)
      const numero = tentativas.length - i;
      const data = _formatarDataResumo(t.criado_em);
      const status = t.status || 'finalizada';
      let icone, label, pontuacaoDisplay;

      if (status === 'abandonada') {
        icone = '⏸️';
        label = 'Abandonada';
        pontuacaoDisplay = '—';
      } else if (t.aprovado) {
        icone = '✅';
        label = 'Aprovado';
        pontuacaoDisplay = `${t.pontuacao ?? 0}%`;
      } else {
        icone = '❌';
        label = 'Não aprovado';
        pontuacaoDisplay = `${t.pontuacao ?? 0}%`;
      }

      const podeRever = revisaoLiberada && status === 'finalizada'
        && Array.isArray(t.detalhes) && t.detalhes.length > 0;

      return `
        <div class="rs-quiz-hist-item">
          <div class="rs-quiz-hist-row">
            <span class="rs-quiz-hist-num">${numero}ª</span>
            <span class="rs-quiz-hist-score ${t.aprovado ? 'aprovado' : 'reprovado'}">${pontuacaoDisplay}</span>
            <span class="rs-quiz-hist-status">${icone} ${label}</span>
            <span class="rs-quiz-hist-data">${data}</span>
          </div>
          ${podeRever ? `<button type="button" class="rs-quiz-hist-rever" data-idx="${i}">Ver respostas</button>` : ''}
        </div>
      `;
    }).join('');

    document.getElementById('rs-quiz-resumo-hist-overlay')?.remove();

    const overlay = document.createElement('div');
    overlay.id = 'rs-quiz-resumo-hist-overlay';
    overlay.className = 'rs-quiz-overlay';
    overlay.innerHTML = `
      <div class="rs-quiz-modal" role="dialog" aria-modal="true" aria-label="Histórico de tentativas da edição">
        <header id="rs-quiz-header">
          <div class="rs-quiz-header-left">
            <span class="rs-quiz-badge">Quiz</span>
            <span>Seus Resultados</span>
          </div>
          <button id="rs-quiz-resumo-hist-fechar" aria-label="Fechar">✕</button>
        </header>
        <div id="rs-quiz-body" style="padding: 20px;">
          <p class="rs-quiz-hist-meta">
            ${tentativas_total} de ${tentativas_max} tentativa${tentativas_max > 1 ? 's' : ''} realizada${tentativas_total > 1 ? 's' : ''}
          </p>
          <div class="rs-quiz-hist-lista">
            ${linhas}
          </div>
        </div>
        <footer id="rs-quiz-footer" style="display:flex;">
          <button id="rs-quiz-resumo-hist-ok" type="button">Fechar</button>
        </footer>
      </div>
    `;

    document.body.appendChild(overlay);
    document.body.style.overflow = 'hidden';

    const fechar = () => {
      overlay.remove();
      document.body.style.overflow = '';
    };

    document.getElementById('rs-quiz-resumo-hist-fechar').addEventListener('click', fechar);
    document.getElementById('rs-quiz-resumo-hist-ok').addEventListener('click', fechar);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) fechar(); });

    // "Ver respostas" de cada tentativa finalizada (aprovada OU reprovada)
    overlay.querySelectorAll('.rs-quiz-hist-rever').forEach(btnRever => {
      btnRever.addEventListener('click', () => {
        const i = parseInt(btnRever.dataset.idx, 10);
        const tentativa = tentativas[i];
        const numero = tentativas.length - i;

        // Lista só das finalizadas com detalhes (aprovadas e reprovadas)
        // para a navegação ← → do modal de revisão
        const finalizadasParaNav = tentativas.filter(t =>
          t.status === 'finalizada' && Array.isArray(t.detalhes) && t.detalhes.length > 0
        );

        fechar();

        if (window.QuizManager?.abrirModalRevisao) {
          window.QuizManager.abrirModalRevisao(
            tentativa,
            numero,
            perguntas,
            finalizadasParaNav
          );
        } else {
          alert('Módulo de quiz não carregado. Recarregue a página.');
        }
      });
    });
  } catch (err) {
    console.error('[QuizResumo] Erro ao abrir revisão:', err);
    alert('Erro ao carregar respostas. Tente novamente.');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = '👁';
    }
  }
}

// ────────────────────────────────────────────────────────────────────────
// CSS
// ────────────────────────────────────────────────────────────────────────
function injetarEstilosCSS() {
    if (document.getElementById('rs-quiz-resumo-style')) return;
    const style = document.createElement('style');
    style.id = 'rs-quiz-resumo-style';
    style.textContent = `
        .rs-quiz-skeleton {
            padding: 20px; margin: 24px 0;
            background: var(--rs-card2, #162032);
            border-radius: 12px;
            display: flex; flex-direction: column; gap: 10px;
        }
        .rs-quiz-sk-line {
            height: 12px; border-radius: 6px;
            background: rgba(255,255,255,0.06);
            animation: rsPulseResumo 1.4s ease-in-out infinite;
        }
        .rs-quiz-sk-line.w60 { width: 60%; }
        .rs-quiz-sk-line.w40 { width: 40%; }
        @keyframes rsPulseResumo { 0%,100% { opacity:.4 } 50% { opacity:.9 } }
        
        .rs-quiz-resumo-vazio {
            text-align: center; padding: 32px 16px;
            color: var(--rs-muted, #94a3b8);
        }
        .rs-quiz-resumo-vazio .rs-quiz-cta-icon { font-size: 36px; margin-bottom: 8px; }
        .rs-quiz-resumo-erro { color: var(--rs-muted, #94a3b8); font-size: 13px; padding: 16px 0; }
        
        .rs-quiz-resumo-card {
            display: flex; align-items: center; gap: 20px;
            background: var(--rs-card2, #162032);
            border: 1px solid rgba(255,255,255,0.08);
            border-radius: 12px; padding: 20px; margin-bottom: 20px;
        }
        .rs-quiz-resumo-stats { flex: 1; min-width: 0; }
        .rs-quiz-resumo-media { font-size: 13px; color: var(--rs-muted, #94a3b8); margin: 0 0 6px; }
        .rs-quiz-resumo-aprovacao { font-size: 15px; color: var(--rs-text, #f1f5f9); margin: 0; }
        
        .rs-quiz-resumo-row {
            display: grid;
            grid-template-columns: 24px 52px 1fr auto;
            align-items: center;
            gap: 8px;
            padding: 8px 0;
            border-bottom: 1px solid rgba(255,255,255,0.05);
        }
        .rs-quiz-resumo-titulo-edicao {
            font-size: 13px; color: var(--rs-text, #f1f5f9);
            overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
        }
        
        /* ✅ Lista com scroll limitado */
        .rs-quiz-hist-lista {
            max-height: 320px;
            overflow-y: auto;
            padding-right: 4px;
        }
        .rs-quiz-lista-expandida {
            max-height: none;
            overflow-y: visible;
        }
        
        /* Scrollbar personalizada */
        .rs-quiz-hist-lista::-webkit-scrollbar { width: 6px; }
        .rs-quiz-hist-lista::-webkit-scrollbar-track { background: rgba(255,255,255,0.05); border-radius: 3px; }
        .rs-quiz-hist-lista::-webkit-scrollbar-thumb { background: rgba(255,255,255,0.2); border-radius: 3px; }
        .rs-quiz-hist-lista::-webkit-scrollbar-thumb:hover { background: rgba(255,255,255,0.3); }
        
        /* ✅ Botão "Ver todas" */
        .rs-quiz-ver-todas-btn {
            width: 100%;
            padding: 10px;
            margin-top: 12px;
            background: rgba(255,255,255,0.08);
            border: 1px solid rgba(255,255,255,0.15);
            border-radius: 8px;
            color: #94a3b8;
            font-size: 13px;
            font-weight: 500;
            cursor: pointer;
            transition: all 0.2s;
        }
        .rs-quiz-ver-todas-btn:hover { background: rgba(255,255,255,0.12); color: #f1f5f9; }
        .rs-quiz-ver-todas-btn:disabled { opacity: 0.5; cursor: not-allowed; }
        
        /* ✅ Texto dentro do círculo de score - azul escuro para contraste */
        .rs-quiz-score-circle span {
            color: #0A3D62 !important;
            font-weight: 700;
        }
        
        /* ✅ Forçar cores claras nos elementos herdados do quizApp */
        .rs-quiz-resumo-lista .rs-quiz-hist-row { color: #f1f5f9 !important; }
        .rs-quiz-resumo-lista .rs-quiz-resumo-titulo-edicao { color: #f1f5f9 !important; font-weight: 500; }
        .rs-quiz-resumo-lista .rs-quiz-hist-data { color: #94a3b8 !important; font-size: 12px; }
        
        @media (max-width: 480px) {
            .rs-quiz-resumo-card { flex-direction: column; text-align: center; }
            .rs-quiz-resumo-row { grid-template-columns: 20px 44px 1fr; }
            .rs-quiz-resumo-row .rs-quiz-hist-data { display: none; }
            .rs-quiz-hist-lista { max-height: 280px; }
        }
        .rs-quiz-resumo-ver-respostas {
            background: transparent;
            border: 1px solid rgba(255,255,255,0.15);
            color: #94a3b8;
            width: 28px;
            height: 28px;
            border-radius: 6px;
            cursor: pointer;
            display: flex;
            align-items: center;
            justify-content: center;
            font-size: 14px;
            transition: all 0.2s;
            flex-shrink: 0;
        }
        .rs-quiz-resumo-ver-respostas:hover {
            background: rgba(255,255,255,0.1);
            color: #f1f5f9;
            border-color: rgba(255,255,255,0.3);
        }
        .rs-quiz-resumo-ver-respostas:disabled {
            opacity: 0.5;
            cursor: not-allowed;
        }
    `;
    document.head.appendChild(style);
}

// ────────────────────────────────────────────────────────────────────────
// EXPORTAÇÃO GLOBAL
// ────────────────────────────────────────────────────────────────────────
window.QuizResumoManager = {
    renderizar,
    mostrarTodas: _mostrarTodas,
    abrirRevisaoDaEdicao: _abrirRevisaoDaEdicao 
};

})();