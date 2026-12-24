/* ============================================================================
AVALIACOES.JS — Relatório consolidado de avaliações das edições de newsletter
Agrega as reações (decepcionou/regular/bom/muito_bom/excelente) de todas as
edições, com filtros por tipo e período, gráficos (Chart.js), tabela detalhada
e exportação para CSV/PDF.
DEPENDÊNCIAS:
  • firebase-init.js (window.db)
  • Chart.js (CDN)
  • admin.html (openModal, closeModal, mostrarMensagem)
============================================================================ */

/* ═══════════════════════════════════════════════════════════
   CONSTANTES E ESTADO
═══════════════════════════════════════════════════════════ */
const NIVEIS_REACAO = [
  { key: 'excelente',   emoji: '🤩', label: 'Excelente',   cor: '#8b5cf6', peso: 5 },
  { key: 'muito_bom',   emoji: '😀', label: 'Muito bom',   cor: '#22c55e', peso: 4 },
  { key: 'bom',         emoji: '🙂', label: 'Bom',         cor: '#3b82f6', peso: 3 },
  { key: 'regular',     emoji: '😐', label: 'Regular',     cor: '#f59e0b', peso: 2 },
  { key: 'decepcionou', emoji: '😞', label: 'Decepcionou', cor: '#ef4444', peso: 1 },
];

let _avaliacoesState = {
  tipoFiltro: 'todos',
  periodoFiltro: 'todos',
  todasEdicoes: [],      // cache das edições carregadas (somente tipo válido)
  tiposMap: {},          // id -> nome (TODOS os tipos, p/ resolver nomes)
  tiposNewsletter: [],   // [{id, nome}] somente is_newsletter == true
  graficoPizza: null,
  graficoBarras: null,
};

/* ═══════════════════════════════════════════════════════════
   INICIALIZAÇÃO / NAVEGAÇÃO
═══════════════════════════════════════════════════════════ */
function mostrarSecaoAvaliacoes() {
  document.querySelectorAll('section').forEach(s => s.style.display = 'none');
  const secao = document.getElementById('secao-avaliacoes-newsletters');
  if (secao) secao.style.display = 'block';

  document.querySelectorAll('.menu-item, nav a').forEach(m => m.classList.remove('ativo'));
  const menuItem = document.querySelector('[data-secao="avaliacoes"]');
  if (menuItem) menuItem.classList.add('ativo');

  carregarRelatorioAvaliacoes();
}

/* ═══════════════════════════════════════════════════════════
   CARREGAMENTO PRINCIPAL
═══════════════════════════════════════════════════════════ */
async function carregarRelatorioAvaliacoes() {
  const container = document.getElementById('avaliacoes-container');
  if (!container) return;
  container.innerHTML = '<p style="text-align:center;padding:30px;color:#64748b">🔄 Carregando edições e avaliações...</p>';

  try {
    // 1) Tipos de newsletter: mapa id->nome + lista dos válidos (is_newsletter == true)
    const tiposSnap = await db.collection('tipo_newsletters').get();
    _avaliacoesState.tiposMap = {};
    _avaliacoesState.tiposNewsletter = [];
    tiposSnap.forEach(doc => {
      const td = doc.data() || {};
      const nome = (td.nome || '').trim();
      if (!nome) return;
      _avaliacoesState.tiposMap[doc.id] = nome;
      if (td.is_newsletter === true) {
        _avaliacoesState.tiposNewsletter.push({ id: doc.id, nome });
      }
    });
    _avaliacoesState.tiposNewsletter.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
    const tiposValidos = new Set(_avaliacoesState.tiposNewsletter.map(t => t.id));

    // 2) Newsletters — ignora edições com tipo antigo/inexistente (lixo de testes)
    const snap = await db.collection('newsletters')
      .orderBy('data_publicacao', 'desc')
      .get();

    _avaliacoesState.todasEdicoes = snap.docs
      .map(doc => {
        const d = doc.data();
        const tipoId = d.tipo || '';
        if (!tiposValidos.has(tipoId)) return null; // ❌ campo antigo ou tipo não-newsletter

        const reactions = d.reactions || {};
        const total = NIVEIS_REACAO.reduce((s, n) => s + (Number(reactions[n.key]) || 0), 0);
        const somaPonderada = NIVEIS_REACAO.reduce((s, n) =>
          s + (Number(reactions[n.key]) || 0) * n.peso, 0);
        const media = total > 0 ? somaPonderada / total : 0;
        const dataPub = d.data_publicacao?.toDate ? d.data_publicacao.toDate() : null;

        return {
          id: doc.id,
          edicao: d.edicao || d.numero || '-',
          titulo: d.titulo || '(sem título)',
          tipoId,
          tipoNome: _avaliacoesState.tiposMap[tipoId], // ✅ sempre resolvido
          classificacao: d.classificacao || 'Básica',
          dataPublicacao: dataPub,
          reactions,
          total,
          media,
        };
      })
      .filter(Boolean);

    // 3) Preenche o combo de tipos (única vez)
    _popularComboTipos();

    // 4) Renderiza tudo aplicando filtros
    _renderizarRelatorio();
  } catch (err) {
    console.error('Erro ao carregar avaliações:', err);
    container.innerHTML = `<p style="color:#dc2626;text-align:center;padding:30px">❌ Erro ao carregar: ${err.message}</p>`;
  }
}

function _aplicarFiltros(lista) {
  let filtrada = lista.filter(e => e.total > 0);

  if (_avaliacoesState.tipoFiltro !== 'todos') {
    // 🔍 DEBUG: verificar o que está sendo comparado
    console.log('🔍 Filtro tipo:', _avaliacoesState.tipoFiltro);
    console.log('🔍 Edições carregadas:', filtrada.map(e => ({ id: e.id, tipoId: e.tipoId, tipoNome: e.tipoNome })));
    
    filtrada = filtrada.filter(e => e.tipoId === _avaliacoesState.tipoFiltro);
    
    console.log('🔍 Após filtro:', filtrada.length, 'edições');
  }

  if (_avaliacoesState.periodoFiltro !== 'todos') {
    const dias = parseInt(_avaliacoesState.periodoFiltro);
    const limite = new Date();
    limite.setDate(limite.getDate() - dias);
    filtrada = filtrada.filter(e => e.dataPublicacao && e.dataPublicacao >= limite);
  }

  return filtrada;
}
/* ═══════════════════════════════════════════════════════════
   APLICAÇÃO DE FILTROS
═══════════════════════════════════════════════════════════ */
function filtrarAvaliacoesPorTipo(tipoId) {
  _avaliacoesState.tipoFiltro = tipoId || 'todos';
  _renderizarRelatorio();
}

function filtrarAvaliacoesPorPeriodo(periodo) {
  _avaliacoesState.periodoFiltro = periodo;
  _renderizarRelatorio();
}

function _aplicarFiltros(lista) {
  let filtrada = lista.filter(e => e.total > 0); // só edições com avaliações

  if (_avaliacoesState.tipoFiltro !== 'todos') {
    // 🔑 comparação direta por ID (combo e newsletters.tipo usam o mesmo ID)
    filtrada = filtrada.filter(e => e.tipoId === _avaliacoesState.tipoFiltro);
  }

  if (_avaliacoesState.periodoFiltro !== 'todos') {
    const dias = parseInt(_avaliacoesState.periodoFiltro);
    const limite = new Date();
    limite.setDate(limite.getDate() - dias);
    filtrada = filtrada.filter(e => e.dataPublicacao && e.dataPublicacao >= limite);
  }

  return filtrada;
}

/* ═══════════════════════════════════════════════════════════
   RENDERIZAÇÃO COMPLETA
═══════════════════════════════════════════════════════════ */
function _renderizarRelatorio() {
  const container = document.getElementById('avaliacoes-container');
  if (!container) return;

  const edicoesFiltradas = _aplicarFiltros(_avaliacoesState.todasEdicoes);

  // Agregados
  const totaisPorNivel = {};
  NIVEIS_REACAO.forEach(n => totaisPorNivel[n.key] = 0);
  let totalGeral = 0;
  let somaPonderadaGeral = 0;

  edicoesFiltradas.forEach(e => {
    NIVEIS_REACAO.forEach(n => {
      const c = Number(e.reactions[n.key]) || 0;
      totaisPorNivel[n.key] += c;
      totalGeral += c;
      somaPonderadaGeral += c * n.peso;
    });
  });

  const mediaGeral = totalGeral > 0 ? (somaPonderadaGeral / totalGeral) : 0;

  // Agrupamento por tipo (para gráfico de barras)
  const porTipo = {};
  edicoesFiltradas.forEach(e => {
    if (!porTipo[e.tipoNome]) {
      porTipo[e.tipoNome] = { total: 0, soma: 0, count: 0 };
    }
    porTipo[e.tipoNome].total += e.total;
    porTipo[e.tipoNome].soma += e.media * e.total;
    porTipo[e.tipoNome].count += 1;
  });

  // Monta o HTML
  container.innerHTML = `
    ${_renderCardsMetricas(totalGeral, mediaGeral, totaisPorNivel, edicoesFiltradas.length)}
    ${_renderGraficos()}
    ${_renderTabelaEdicoes(edicoesFiltradas)}
  `;

  // Renderiza os gráficos DEPOIS do HTML existir no DOM
  _desenharGraficoPizza(totaisPorNivel, totalGeral);
  _desenharGraficoBarras(porTipo);
}

/* ---------- Cards de métricas ---------- */
function _renderCardsMetricas(totalGeral, mediaGeral, totaisPorNivel, qtdEdicoes) {
  const barrasNiveis = NIVEIS_REACAO.map(n => {
    const c = totaisPorNivel[n.key];
    const pct = totalGeral > 0 ? Math.round((c / totalGeral) * 100) : 0;
    return `
      <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px">
        <span style="font-size:18px;width:24px;text-align:center">${n.emoji}</span>
        <span style="width:90px;font-size:12px;color:#334155;font-weight:600">${n.label}</span>
        <div style="flex:1;background:#e2e8f0;border-radius:99px;height:8px;overflow:hidden">
          <div style="width:${pct}%;height:100%;background:${n.cor};border-radius:99px;transition:width .4s"></div>
        </div>
        <span style="width:30px;text-align:right;font-size:12px;font-weight:700;color:#334155">${c}</span>
        <span style="width:38px;font-size:11px;color:#94a3b8">(${pct}%)</span>
      </div>
    `;
  }).join('');

  const corMedia = mediaGeral >= 4 ? '#22c55e' : mediaGeral >= 3 ? '#3b82f6' : mediaGeral >= 2 ? '#f59e0b' : '#ef4444';

  return `
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;margin-bottom:20px">
      <div style="padding:18px;background:linear-gradient(135deg,#0A3D62,#1A5276);color:#fff;border-radius:10px;box-shadow:0 2px 8px rgba(10,61,98,.2)">
        <div style="font-size:11px;text-transform:uppercase;letter-spacing:1px;opacity:.8">Total de avaliações</div>
        <div style="font-size:32px;font-weight:800;margin-top:4px">${totalGeral}</div>
        <div style="font-size:12px;opacity:.75;margin-top:4px">em ${qtdEdicoes} edição(ões)</div>
      </div>
      <div style="padding:18px;background:#fff;border:1px solid #e2e8f0;border-radius:10px">
        <div style="font-size:11px;text-transform:uppercase;letter-spacing:1px;color:#64748b">Média geral</div>
        <div style="font-size:32px;font-weight:800;margin-top:4px;color:${corMedia}">${mediaGeral.toFixed(2)}<span style="font-size:14px;color:#94a3b8">/5.0</span></div>
        <div style="font-size:12px;color:#94a3b8;margin-top:4px">⭐ ${_classificarMedia(mediaGeral)}</div>
      </div>
      <div style="padding:18px;background:#fff;border:1px solid #e2e8f0;border-radius:10px;grid-column:span 2">
        <div style="font-size:11px;text-transform:uppercase;letter-spacing:1px;color:#64748b;margin-bottom:10px">Distribuição geral</div>
        ${barrasNiveis}
      </div>
    </div>
  `;
}

function _classificarMedia(m) {
  if (m >= 4.5) return 'Excepcional';
  if (m >= 4.0) return 'Excelente';
  if (m >= 3.5) return 'Muito bom';
  if (m >= 3.0) return 'Bom';
  if (m >= 2.0) return 'Regular';
  return 'Precisa melhorar';
}

/* ---------- Área dos gráficos ---------- */
function _renderGraficos() {
  return `
    <div style="display:grid;grid-template-columns:1fr 1.4fr;gap:16px;margin-bottom:20px">
      <div style="padding:18px;background:#fff;border:1px solid #e2e8f0;border-radius:10px">
        <h4 style="margin:0 0 10px;font-size:13px;color:#1e293b;font-weight:700">🥧 Distribuição das reações</h4>
        <div style="position:relative;height:260px">
          <canvas id="grafico-pizza-avaliacoes"></canvas>
        </div>
      </div>
      <div style="padding:18px;background:#fff;border:1px solid #e2e8f0;border-radius:10px">
        <h4 style="margin:0 0 10px;font-size:13px;color:#1e293b;font-weight:700">📊 Média por tipo de newsletter</h4>
        <div style="position:relative;height:260px">
          <canvas id="grafico-barras-avaliacoes"></canvas>
        </div>
      </div>
    </div>
  `;
}

function _desenharGraficoPizza(totaisPorNivel, totalGeral) {
  const ctx = document.getElementById('grafico-pizza-avaliacoes');
  if (!ctx) return;
  if (_avaliacoesState.graficoPizza) _avaliacoesState.graficoPizza.destroy();

  if (totalGeral === 0) {
    ctx.parentElement.innerHTML = '<p style="color:#94a3b8;text-align:center;padding:40px 0">Sem avaliações no período.</p>';
    return;
  }

  _avaliacoesState.graficoPizza = new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels: NIVEIS_REACAO.map(n => `${n.emoji} ${n.label}`),
      datasets: [{
        data: NIVEIS_REACAO.map(n => totaisPorNivel[n.key]),
        backgroundColor: NIVEIS_REACAO.map(n => n.cor),
        borderWidth: 2,
        borderColor: '#fff',
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { position: 'right', labels: { font: { size: 11 }, padding: 10 } },
        tooltip: {
          callbacks: {
            label: (item) => {
              const pct = totalGeral > 0 ? ((item.raw / totalGeral) * 100).toFixed(1) : 0;
              return ` ${item.label}: ${item.raw} (${pct}%)`;
            }
          }
        }
      }
    }
  });
}

function _desenharGraficoBarras(porTipo) {
  const ctx = document.getElementById('grafico-barras-avaliacoes');
  if (!ctx) return;
  if (_avaliacoesState.graficoBarras) _avaliacoesState.graficoBarras.destroy();

  const labels = Object.keys(porTipo);
  if (labels.length === 0) {
    ctx.parentElement.innerHTML = '<p style="color:#94a3b8;text-align:center;padding:40px 0">Sem dados no período.</p>';
    return;
  }

  const medias = labels.map(t => {
    const d = porTipo[t];
    return d.total > 0 ? d.soma / d.total : 0;
  });
  const totais = labels.map(t => porTipo[t].total);

  _avaliacoesState.graficoBarras = new Chart(ctx, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        {
          label: 'Média (0-5)',
          data: medias,
          backgroundColor: '#0A3D62',
          yAxisID: 'y',
          borderRadius: 6,
        },
        {
          label: 'Total de avaliações',
          data: totais,
          backgroundColor: '#93c5fd',
          yAxisID: 'y1',
          borderRadius: 6,
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      scales: {
        y:  { beginAtZero: true, max: 5, position: 'left',  title: { display: true, text: 'Média' } },
        y1: { beginAtZero: true, position: 'right', grid: { drawOnChartArea: false }, title: { display: true, text: 'Total' } },
      },
      plugins: {
        legend: { position: 'top', labels: { font: { size: 11 } } }
      }
    }
  });
}

/* ---------- Tabela de edições ---------- */
function _renderTabelaEdicoes(edicoes) {
  if (edicoes.length === 0) {
    return `
      <div style="padding:30px;background:#fff;border:1px solid #e2e8f0;border-radius:10px;text-align:center">
        <p style="color:#94a3b8;margin:0">Nenhuma edição com avaliações para os filtros selecionados.</p>
      </div>
    `;
  }

  const linhas = edicoes.map(e => {
    const dataStr = e.dataPublicacao
      ? e.dataPublicacao.toLocaleDateString('pt-BR')
      : '-';
    const barrasMini = NIVEIS_REACAO.map(n => {
      const c = Number(e.reactions[n.key]) || 0;
      const pct = e.total > 0 ? (c / e.total) * 100 : 0;
      return `<div title="${n.label}: ${c}" style="flex:${Math.max(pct, 0.5)};background:${n.cor};height:100%"></div>`;
    }).join('');

    return `
      <tr>
        <td style="font-family:monospace;font-weight:700">${e.edicao}</td>
        <td>${e.titulo}</td>
        <td><span style="padding:3px 8px;background:#f1f5f9;border-radius:4px;font-size:11px">${e.tipoNome}</span></td>
        <td>${dataStr}</td>
        <td style="text-align:center;font-weight:700">${e.total}</td>
        <td style="text-align:center;font-weight:700;color:${e.media >= 4 ? '#22c55e' : e.media >= 3 ? '#3b82f6' : e.media >= 2 ? '#f59e0b' : '#ef4444'}">${e.media.toFixed(2)}</td>
        <td style="min-width:140px"><div style="display:flex;height:10px;border-radius:99px;overflow:hidden;background:#e2e8f0">${barrasMini}</div></td>
        <td style="text-align:center">
          <button class="icon-btn" title="Ver detalhes" onclick="abrirDetalhesAvaliacao('${e.id}')">🔍</button>
        </td>
      </tr>
    `;
  }).join('');

  return `
    <div style="background:#fff;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden">
      <div style="padding:14px 18px;border-bottom:1px solid #e2e8f0;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px">
        <h4 style="margin:0;font-size:14px;color:#1e293b;font-weight:700">📋 Edições avaliadas (${edicoes.length})</h4>
        <div style="display:flex;gap:8px">
          <button onclick="exportarAvaliacoesCSV()" style="padding:7px 14px;background:#059669;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:12px;font-weight:600">📥 CSV</button>
          <button onclick="exportarAvaliacoesPDF()" style="padding:7px 14px;background:#dc2626;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:12px;font-weight:600">📄 PDF</button>
        </div>
      </div>
      <div style="overflow-x:auto">
        <table style="width:100%;border-collapse:collapse;font-size:13px">
          <thead>
            <tr style="background:#f8fafc;border-bottom:2px solid #e2e8f0">
              <th style="padding:10px;text-align:left;font-weight:700;color:#475569">Edição</th>
              <th style="padding:10px;text-align:left;font-weight:700;color:#475569">Título</th>
              <th style="padding:10px;text-align:left;font-weight:700;color:#475569">Tipo</th>
              <th style="padding:10px;text-align:left;font-weight:700;color:#475569">Data</th>
              <th style="padding:10px;text-align:center;font-weight:700;color:#475569">Total</th>
              <th style="padding:10px;text-align:center;font-weight:700;color:#475569">Média</th>
              <th style="padding:10px;text-align:left;font-weight:700;color:#475569">Distribuição</th>
              <th style="padding:10px;text-align:center;font-weight:700;color:#475569">Ações</th>
            </tr>
          </thead>
          <tbody>${linhas}</tbody>
        </table>
      </div>
    </div>
  `;
}

/* ═══════════════════════════════════════════════════════════
   MODAL DE DETALHES DE UMA EDIÇÃO
═══════════════════════════════════════════════════════════ */
async function abrirDetalhesAvaliacao(edicaoId) {
  const edicao = _avaliacoesState.todasEdicoes.find(e => e.id === edicaoId);
  if (!edicao) return;

  const linhas = NIVEIS_REACAO.map(n => {
    const c = Number(edicao.reactions[n.key]) || 0;
    const pct = edicao.total > 0 ? Math.round((c / edicao.total) * 100) : 0;
    return `
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:10px">
        <span style="font-size:24px;width:32px;text-align:center">${n.emoji}</span>
        <div style="flex:1">
          <div style="display:flex;justify-content:space-between;font-size:13px;margin-bottom:4px">
            <span style="font-weight:700;color:#334155">${n.label}</span>
            <span style="color:#64748b">${c} voto${c !== 1 ? 's' : ''} <span style="color:#94a3b8">· ${pct}%</span></span>
          </div>
          <div style="background:#f1f5f9;border-radius:20px;height:10px;overflow:hidden">
            <div style="width:${pct}%;background:${n.cor};height:100%;border-radius:20px"></div>
          </div>
        </div>
      </div>
    `;
  }).join('');

  const dataStr = edicao.dataPublicacao
    ? edicao.dataPublicacao.toLocaleDateString('pt-BR')
    : '-';

  document.getElementById('modal-avaliacoes-detalhe')?.remove();
  const overlay = document.createElement('div');
  overlay.id = 'modal-avaliacoes-detalhe';
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:99999;display:flex;align-items:center;justify-content:center;padding:20px';
  overlay.innerHTML = `
    <div style="background:#fff;border-radius:12px;padding:24px;max-width:520px;width:100%;box-shadow:0 8px 40px rgba(0,0,0,.25);position:relative">
      <button onclick="document.getElementById('modal-avaliacoes-detalhe').remove()" style="position:absolute;top:12px;right:14px;background:none;border:none;font-size:20px;cursor:pointer;color:#94a3b8">✕</button>
      <h3 style="margin:0 0 4px;font-size:16px;color:#0A3D62">📊 Detalhes da edição ${edicao.edicao}</h3>
      <p style="color:#64748b;font-size:13px;margin:0 0 4px">${edicao.titulo}</p>
      <p style="color:#94a3b8;font-size:12px;margin:0 0 16px">Tipo: ${edicao.tipoNome} · Data: ${dataStr}</p>
      <div style="padding:12px;background:#f8fafc;border-radius:8px;margin-bottom:16px;display:flex;justify-content:space-around;text-align:center">
        <div>
          <div style="font-size:11px;color:#64748b;text-transform:uppercase">Total</div>
          <div style="font-size:22px;font-weight:800;color:#0A3D62">${edicao.total}</div>
        </div>
        <div>
          <div style="font-size:11px;color:#64748b;text-transform:uppercase">Média</div>
          <div style="font-size:22px;font-weight:800;color:${edicao.media >= 4 ? '#22c55e' : edicao.media >= 3 ? '#3b82f6' : '#f59e0b'}">${edicao.media.toFixed(2)}</div>
        </div>
      </div>
      ${edicao.total === 0 ? '<p style="color:#94a3b8;text-align:center;padding:20px 0">Nenhuma avaliação registrada.</p>' : linhas}
    </div>
  `;
  overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
  document.body.appendChild(overlay);
}

/* ═══════════════════════════════════════════════════════════
   EXPORTAÇÃO CSV
═══════════════════════════════════════════════════════════ */
function exportarAvaliacoesCSV() {
  const edicoes = _aplicarFiltros(_avaliacoesState.todasEdicoes);
  if (edicoes.length === 0) {
    mostrarMensagem('⚠️ Não há dados para exportar com os filtros atuais.');
    return;
  }

  const cabecalho = [
    'Edição', 'Título', 'Tipo', 'Classificação', 'Data',
    'Total', 'Média',
    'Excelente', 'Muito bom', 'Bom', 'Regular', 'Decepcionou'
  ];
  const linhas = edicoes.map(e => [
    e.edicao,
    `"${(e.titulo || '').replace(/"/g, '""')}"`,
    e.tipoNome,
    e.classificacao,
    e.dataPublicacao ? e.dataPublicacao.toLocaleDateString('pt-BR') : '',
    e.total,
    e.media.toFixed(2),
    e.reactions.excelente || 0,
    e.reactions.muito_bom || 0,
    e.reactions.bom || 0,
    e.reactions.regular || 0,
    e.reactions.decepcionou || 0,
  ].join(';'));

  const csv = [cabecalho.join(';'), ...linhas].join('\n');
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `avaliacoes-newsletters_${new Date().toISOString().slice(0,10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  mostrarMensagem('✅ CSV exportado com sucesso!');
}

/* ═══════════════════════════════════════════════════════════
   EXPORTAÇÃO PDF (via impressão do navegador)
═══════════════════════════════════════════════════════════ */
function exportarAvaliacoesPDF() {
  const edicoes = _aplicarFiltros(_avaliacoesState.todasEdicoes);
  if (edicoes.length === 0) {
    mostrarMensagem('⚠️ Não há dados para exportar com os filtros atuais.');
    return;
  }

  // Totais agregados
  const totaisPorNivel = {};
  NIVEIS_REACAO.forEach(n => totaisPorNivel[n.key] = 0);
  let totalGeral = 0, somaPonderada = 0;
  edicoes.forEach(e => {
    NIVEIS_REACAO.forEach(n => {
      const c = Number(e.reactions[n.key]) || 0;
      totaisPorNivel[n.key] += c;
      totalGeral += c;
      somaPonderada += c * n.peso;
    });
  });
  const mediaGeral = totalGeral > 0 ? (somaPonderada / totalGeral) : 0;

  const linhasTabela = edicoes.map(e => `
    <tr>
      <td>${e.edicao}</td>
      <td>${e.titulo}</td>
      <td>${e.tipoNome}</td>
      <td>${e.dataPublicacao ? e.dataPublicacao.toLocaleDateString('pt-BR') : '-'}</td>
      <td style="text-align:center">${e.total}</td>
      <td style="text-align:center;font-weight:700">${e.media.toFixed(2)}</td>
      ${NIVEIS_REACAO.map(n => `<td style="text-align:center">${e.reactions[n.key] || 0}</td>`).join('')}
    </tr>
  `).join('');

  const html = `
    <!DOCTYPE html>
    <html><head><meta charset="utf-8"><title>Relatório de Avaliações</title>
    <style>
      body { font-family: Arial, sans-serif; padding: 20px; color: #1e293b; }
      h1 { color: #0A3D62; border-bottom: 2px solid #0A3D62; padding-bottom: 8px; }
      .resumo { display:flex; gap:20px; margin: 20px 0; }
      .card { flex:1; padding: 14px; border:1px solid #e2e8f0; border-radius:8px; text-align:center; }
      .card .valor { font-size: 28px; font-weight: 800; color: #0A3D62; }
      .card .label { font-size: 11px; color: #64748b; text-transform: uppercase; }
      table { width: 100%; border-collapse: collapse; font-size: 11px; margin-top: 20px; }
      th, td { border: 1px solid #cbd5e1; padding: 6px 8px; }
      th { background: #0A3D62; color: #fff; text-align: left; }
      tr:nth-child(even) td { background: #f8fafc; }
      .footer { margin-top: 30px; font-size: 10px; color: #94a3b8; text-align: right; }
      @media print { body { padding: 0; } }
    </style></head>
    <body>
      <h1>⭐ Relatório de Avaliações — Radar SIOPE</h1>
      <p style="color:#64748b;font-size:12px">
        Gerado em ${new Date().toLocaleString('pt-BR')} ·
        Filtros: tipo = ${_avaliacoesState.tipoFiltro === 'todos' ? 'Todos' : (_avaliacoesState.tiposMap[_avaliacoesState.tipoFiltro] || _avaliacoesState.tipoFiltro)} ·
        período = ${_avaliacoesState.periodoFiltro === 'todos' ? 'Todos' : 'Últimos ' + _avaliacoesState.periodoFiltro + ' dias'}
      </p>
      <div class="resumo">
        <div class="card"><div class="label">Total de avaliações</div><div class="valor">${totalGeral}</div></div>
        <div class="card"><div class="label">Média geral</div><div class="valor">${mediaGeral.toFixed(2)}</div></div>
        <div class="card"><div class="label">Edições analisadas</div><div class="valor">${edicoes.length}</div></div>
      </div>
      <h3 style="color:#0A3D62;margin-top:30px">Distribuição por nível</h3>
      <table>
        <tr><th>Nível</th><th>Quantidade</th><th>%</th></tr>
        ${NIVEIS_REACAO.map(n => {
          const c = totaisPorNivel[n.key];
          const pct = totalGeral > 0 ? ((c / totalGeral) * 100).toFixed(1) : '0.0';
          return `<tr><td>${n.emoji} ${n.label}</td><td style="text-align:center">${c}</td><td style="text-align:center">${pct}%</td></tr>`;
        }).join('')}
      </table>
      <h3 style="color:#0A3D62;margin-top:30px">Edições avaliadas</h3>
      <table>
        <thead>
          <tr>
            <th>Edição</th><th>Título</th><th>Tipo</th><th>Data</th>
            <th>Total</th><th>Média</th>
            ${NIVEIS_REACAO.map(n => `<th>${n.emoji}</th>`).join('')}
          </tr>
        </thead>
        <tbody>${linhasTabela}</tbody>
      </table>
      <div class="footer">Radar SIOPE — Relatório de Avaliações das Edições</div>
      <script>window.onload = () => window.print();</script>
    </body></html>
  `;

  const novaJanela = window.open('', '_blank');
  if (!novaJanela) {
    mostrarMensagem('⚠️ Pop-up bloqueado. Permita pop-ups para exportar PDF.');
    return;
  }
  novaJanela.document.write(html);
  novaJanela.document.close();
}

/* ═══════════════════════════════════════════════════════════
   EXPORTAÇÕES GLOBAIS
═══════════════════════════════════════════════════════════ */
window.mostrarSecaoAvaliacoes      = mostrarSecaoAvaliacoes;
window.carregarRelatorioAvaliacoes = carregarRelatorioAvaliacoes;
window.filtrarAvaliacoesPorTipo    = filtrarAvaliacoesPorTipo;
window.filtrarAvaliacoesPorPeriodo = filtrarAvaliacoesPorPeriodo;
window.abrirDetalhesAvaliacao      = abrirDetalhesAvaliacao;
window.exportarAvaliacoesCSV       = exportarAvaliacoesCSV;
window.exportarAvaliacoesPDF       = exportarAvaliacoesPDF;