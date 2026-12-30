// ─── feedbacks.js ─────────────────────────────────────────────────────────────
// Seção administrativa: feedbacks textuais de newsletters
// Estrutura: /newsletters/{nid}/feedbacks/{fbId}

// ─── Estado ───────────────────────────────────────────────────────────────────
let _fbFiltro = 'pendentes'; // 'pendentes' | 'todos' | 'notas'
let _fbNewsletters = {};          // cache nid → { titulo, edicao }
let _fbCursor = null;        // último doc para paginação
let _fbCarregando = false;

// ─── Entrypoint ───────────────────────────────────────────────────────────────
async function carregarSecaoFeedbacks() {
  const secao = document.getElementById('feedbacks');
  if (!secao) { console.error('[feedbacks] section#feedbacks não encontrada no DOM'); return; }

  secao.innerHTML = `
    <h2 style="margin:0 0 4px">💬 Feedbacks de Newsletters</h2>
    <p style="color:#64748b;font-size:13px;margin:0 0 16px">
      Feedbacks textuais enviados pelos assinantes ao ler as newsletters.
    </p>
    <!-- Toolbar -->
    <div style="display:flex;justify-content:space-between;align-items:center;
      flex-wrap:wrap;gap:10px;margin-bottom:16px">
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button id="fb-btn-pendentes" onclick="fbSetFiltro('pendentes')"
          class="fb-filtro-btn ativo">
          🟠 Não respondidos
        </button>
        <button id="fb-btn-todos" onclick="fbSetFiltro('todos')"
          class="fb-filtro-btn">
          📋 Todos
        </button>
        <button id="fb-btn-notas" onclick="fbSetFiltro('notas')"
          class="fb-filtro-btn">
          📝 Notas internas
        </button>
      </div>
      <div style="display:flex;gap:8px">
        <button onclick="fbExportarCSV()"
          style="padding:7px 14px;background:#f1f5f9;border:1px solid #e2e8f0;
          border-radius:8px;cursor:pointer;font-size:12px;font-weight:700">
          📥 Exportar CSV
        </button>
        <button onclick="carregarSecaoFeedbacks()"
          style="padding:7px 14px;background:#f1f5f9;border:1px solid #e2e8f0;
          border-radius:8px;cursor:pointer;font-size:12px">
          🔄
        </button>
      </div>
    </div>

    <!-- Lista -->
    <div id="fb-lista"></div>
    <div id="fb-status" style="text-align:center;font-size:13px;color:#94a3b8;
      padding:12px">⏳ Carregando...</div>
    <div style="text-align:center;margin-top:8px">
      <button id="fb-btn-mais" onclick="fbCarregarMais()"
        style="display:none;padding:8px 20px;background:#fff;border:1px solid #e2e8f0;
        border-radius:8px;cursor:pointer;font-size:13px">
        Carregar mais
      </button>
    </div>`;

  // CSS inline (só injetado uma vez)
  if (!document.getElementById('fb-styles')) {
    const style = document.createElement('style');
    style.id = 'fb-styles';
    style.textContent = `
      .fb-filtro-btn {
        padding:7px 14px;background:#f1f5f9;border:1px solid #e2e8f0;
        border-radius:8px;cursor:pointer;font-size:12px;font-weight:700;transition:.15s;
      }
      .fb-filtro-btn.ativo {
        background:#0284c7;color:#fff;border-color:#0284c7;
      }
      .fb-card {
        background:#fff;border:1px solid #e2e8f0;border-radius:10px;
        padding:14px 16px;margin-bottom:10px;transition:.15s;
        border-left:4px solid #e2e8f0;
      }
      .fb-card.pendente  { border-left-color:#f59e0b; }
      .fb-card.respondido { border-left-color:#22c55e; }
      .fb-nota-area {
        background:#fafafa;border:1px solid #e2e8f0;border-radius:6px;
        padding:8px 10px;margin-top:8px;font-size:12px;color:#475569;
      }
    `;
    document.head.appendChild(style);
  }

  _fbCursor = null;
  await _fbCarregar(true);
}

function fbSetFiltro(filtro) {
  _fbFiltro = filtro;
  document.getElementById('fb-btn-pendentes')?.classList.toggle('ativo', filtro === 'pendentes');
  document.getElementById('fb-btn-todos')?.classList.toggle('ativo', filtro === 'todos');
  document.getElementById('fb-btn-notas')?.classList.toggle('ativo', filtro === 'notas');
  _fbCursor = null;
  _fbCarregar(true);
}

// ─── Carregar feedbacks ───────────────────────────────────────────────────────
async function _fbCarregar(reset = false) {
  if (_fbCarregando) return;
  _fbCarregando = true;

  const lista = document.getElementById('fb-lista');
  const status = document.getElementById('fb-status');
  const btnMais = document.getElementById('fb-btn-mais');
  if (reset && lista) lista.innerHTML = '';
  if (status) status.textContent = '⏳ Carregando...';

  try {
    // Busca todas as newsletters que têm feedbacks
    // (lê até 50 newsletters; em produção use índice ou paginação própria)
    const nlSnap = await db.collection('newsletters')
      .orderBy('data_publicacao', 'desc').limit(50).get();

    // Cache de newsletters
    nlSnap.forEach(doc => {
      const d = doc.data();
      _fbNewsletters[doc.id] = {
        titulo: d.titulo || '—',
        edicao: d.edicao || d.numero || '',
      };
    });

    // Coleta todos os feedbacks das newsletters
    let todos = [];
    await Promise.all(nlSnap.docs.map(async nlDoc => {
      try {
        // Busca sem filtro e filtra em memória (evita exigir índice composto no Firestore)
        const q = db.collection('newsletters').doc(nlDoc.id)
          .collection('feedbacks').orderBy('data', 'desc').limit(100);
        const fbSnap = await q.get();
        fbSnap.forEach(fbDoc => {
          const d = fbDoc.data();
          // Filtra pendentes em memória (sem índice composto)
          if (_fbFiltro === 'pendentes' && d.respondido === true) return;
          if (_fbFiltro === 'notas' && !d.nota_interna) return;
          todos.push({ id: fbDoc.id, nid: nlDoc.id, nl: _fbNewsletters[nlDoc.id], ...d });
        });
      } catch (e) {
        console.warn('[feedbacks] newsletter', nlDoc.id, e.message);
      }
    }));

    // Ordena por data desc
    todos.sort((a, b) => {
      const da = a.data ? (a.data.toDate ? a.data.toDate() : new Date(a.data)) : new Date(0);
      const db_ = b.data ? (b.data.toDate ? b.data.toDate() : new Date(b.data)) : new Date(0);
      return db_ - da;
    });

    if (!todos.length) {
      if (status) status.textContent = _fbFiltro === 'pendentes'
        ? '✅ Nenhum feedback pendente. Tudo respondido!'
        : '📭 Nenhum feedback registrado ainda.';
      if (btnMais) btnMais.style.display = 'none';
      _fbCarregando = false;
      return;
    }

    if (status) status.textContent = `${todos.length} feedback(s) encontrado(s)`;
    if (btnMais) btnMais.style.display = 'none'; // paginação futura

    todos.forEach(fb => _fbRenderCard(fb));

    // Atualiza badge
    const pendentes = todos.filter(f => !f.respondido).length;
    _fbAtualizarBadge(pendentes);

  } catch (e) {
    if (status) status.textContent = `Erro: ${e.message}`;
    console.error('[feedbacks]', e);
  }
  _fbCarregando = false;
}

async function fbCarregarMais() {
  await _fbCarregar(false);
}

// ─── Renderizar card ──────────────────────────────────────────────────────────
function _fbEsc(v) {
  return String(v ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function _fbRenderCard(fb) {
  const lista = document.getElementById('fb-lista');
  if (!lista) return;

  const respondido = fb.respondido === true;
  const data = fb.data
    ? (fb.data.toDate ? fb.data.toDate() : new Date(fb.data))
      .toLocaleString('pt-BR', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '—';

  const nlLabel = fb.nl
    ? `${fb.nl.titulo}${fb.nl.edicao ? ` (Ed. ${fb.nl.edicao})` : ''}`
    : fb.nid;

  const respostaHtml = fb.resposta_admin
    ? `<div style="background:#f0fdf4;border-left:3px solid #22c55e;border-radius:4px;
        padding:8px 10px;margin-top:8px;font-size:12px;color:#166534">
        💬 <strong>Resposta:</strong> ${_fbEsc(fb.resposta_admin)}
        <span style="font-size:11px;color:#94a3b8;margin-left:8px">${fb.data_resposta
      ? (fb.data_resposta.toDate ? fb.data_resposta.toDate() : new Date(fb.data_resposta))
        .toLocaleDateString('pt-BR')
      : ''
    }</span>
      </div>` : '';

const notaHtml = fb.nota_interna
  ? `<div class="fb-nota-area" style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px">
      <span>🔒 Nota interna: ${_fbEsc(fb.nota_interna)}</span>
      <button onclick="fbExcluirNota('${fb.nid}','${fb.id}')"
        title="Excluir nota"
        style="background:none;border:none;cursor:pointer;color:#ef4444;font-size:13px;
          flex-shrink:0;padding:0;line-height:1">✕</button>
    </div>` : '';

  const acoesHtml = !respondido ? `
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px">
      <button onclick="fbResponder('${fb.nid}','${fb.id}')"
        style="padding:5px 12px;background:#0284c7;color:#fff;border:none;
        border-radius:6px;cursor:pointer;font-size:12px;font-weight:700">
        📧 Responder por e-mail
      </button>
      ${fb.usuario_id ? `<button onclick="fbResponderApp('${fb.nid}','${fb.id}')"
        style="padding:5px 12px;background:#7c3aed;color:#fff;border:none;
        border-radius:6px;cursor:pointer;font-size:12px;font-weight:700">
        💬 Responder no app
      </button>` : ''}
      <button onclick="fbMarcarTratado('${fb.nid}','${fb.id}')"
        style="padding:5px 12px;background:#22c55e;color:#fff;border:none;
        border-radius:6px;cursor:pointer;font-size:12px;font-weight:700">
        ✅ Marcar como tratado
      </button>
      <button onclick="fbAdicionarNota('${fb.nid}','${fb.id}')"
        style="padding:5px 12px;background:#f1f5f9;border:1px solid #e2e8f0;
        border-radius:6px;cursor:pointer;font-size:12px">
        🔒 Nota interna
      </button>
    </div>` : `
    <div style="margin-top:8px">
      <button onclick="fbAdicionarNota('${fb.nid}','${fb.id}')"
        style="padding:4px 10px;background:#f1f5f9;border:1px solid #e2e8f0;
        border-radius:6px;cursor:pointer;font-size:11px">
        🔒 Nota interna
      </button>
    </div>`;

  const card = document.createElement('div');
  card.id = `fb-card-${fb.id}`;
  card.className = `fb-card ${respondido ? 'respondido' : 'pendente'}`;
  card.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:flex-start;
      gap:8px;flex-wrap:wrap;margin-bottom:8px">
      <div>
        <div style="font-size:11px;color:#0284c7;font-weight:700;margin-bottom:2px">
          📰 ${_fbEsc(nlLabel)}
        </div>
        <div style="font-size:11px;color:#94a3b8">
          ${_fbEsc(fb.nome || fb.email || 'Anônimo')}
          ${fb.email ? `· ${_fbEsc(fb.email)}` : ''}
          ${fb.segmento ? `· ${_fbEsc(fb.segmento)}` : ''}
          ${fb.plano ? `· Plano: ${_fbEsc(fb.plano)}` : ''}
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:8px;flex-shrink:0">
        <span style="background:${respondido ? '#22c55e20' : '#f59e0b20'};
          color:${respondido ? '#22c55e' : '#f59e0b'};border:1px solid ${respondido ? '#22c55e40' : '#f59e0b40'};
          border-radius:20px;padding:2px 9px;font-size:11px;font-weight:700">
          ${respondido ? '✅ Tratado' : '🟠 Pendente'}
        </span>
        <span style="font-size:11px;color:#94a3b8">${data}</span>
      </div>
    </div>
    <div style="font-size:13px;color:#334155;line-height:1.6;
      background:#f8fafc;border-radius:6px;padding:10px 12px">
      "${_fbEsc(fb.texto || '—')}"
    </div>
    ${respostaHtml}
    ${notaHtml}
    ${acoesHtml}`;

  lista.appendChild(card);
}

// ─── Ações ────────────────────────────────────────────────────────────────────

async function fbMarcarTratado(nid, fbId) {
  try {
    await db.collection('newsletters').doc(nid)
      .collection('feedbacks').doc(fbId)
      .update({ respondido: true, data_resposta: new Date() });

    // ▼ decrementa contador central
    if (typeof _incrementarContador === 'function') {
      await _incrementarContador('feedbacks', -1);
    }

    // Atualiza card na UI sem reload completo
    const card = document.getElementById(`fb-card-${fbId}`);
    if (card) {
      card.classList.remove('pendente');
      card.classList.add('respondido');
      // Remove botões de ação
      card.querySelectorAll('button').forEach(b => {
        if (b.textContent.includes('Responder') || b.textContent.includes('Marcar')) b.remove();
      });
    }
    mostrarMensagem('✅ Feedback marcado como tratado.');
    atualizarBadgeUsuarios?.();
  } catch (e) { mostrarMensagem('Erro: ' + e.message); }
}

async function fbResponder(nid, fbId) {
  // Abre o modal de envio de e-mail existente, pré-configurado
  const fbDoc = await db.collection('newsletters').doc(nid)
    .collection('feedbacks').doc(fbId).get();
  if (!fbDoc.exists) return;
  const fb = fbDoc.data();

  // Usa o modal já existente de envio manual
  if (typeof abrirModalEnvioManual === 'function' && fb.usuario_id) {
    abrirModalEnvioManual(fb.usuario_id, null, { email: fb.email, nome: fb.nome });
  } else if (fb.email) {
    // Fallback: prompt simples
    const resposta = prompt(`Resposta para ${fb.email}:`);
    if (!resposta) return;
    try {
      const envio = await adminFetch('/api/enviarEmail', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nome: fb.nome || 'Leitor',
          email: fb.email,
          assunto: 'Resposta ao seu feedback',
          mensagemHtml: `<p>Olá ${_fbEsc(fb.nome)},</p><p>${_fbEsc(resposta)}</p>`,
        }),
      });
      if (!envio.ok) throw new Error(`Falha no envio do e-mail (HTTP ${envio.status}).`);
      await db.collection('newsletters').doc(nid)
        .collection('feedbacks').doc(fbId)
        .update({
          respondido: true,
          resposta_admin: resposta,
          data_resposta: new Date(),
        });

      if (typeof _incrementarContador === 'function') {
        await _incrementarContador('feedbacks', -1);
      }

      mostrarMensagem('✅ E-mail enviado e feedback marcado como tratado.');
      const card = document.getElementById(`fb-card-${fbId}`);
      if (card) card.classList.replace('pendente', 'respondido');
      atualizarBadgeUsuarios?.();
    } catch (e) { mostrarMensagem('Erro: ' + e.message); }
  }
}

async function fbAdicionarNota(nid, fbId) {
  const nota = prompt('Nota interna (visível apenas para o admin):');
  if (nota === null || !nota.trim()) return;
  try {
    await db.collection('newsletters').doc(nid)
      .collection('feedbacks').doc(fbId)
      .update({ nota_interna: nota.trim() });
    mostrarMensagem('🔒 Nota salva.');
    // Atualiza visualmente
    const card = document.getElementById(`fb-card-${fbId}`);
    if (card) {
      let nota_el = card.querySelector('.fb-nota-area');
      if (nota_el) { nota_el.textContent = `🔒 Nota interna: ${nota.trim()}`; }
      else {
        const div = document.createElement('div');
        div.className = 'fb-nota-area';
        div.textContent = `🔒 Nota interna: ${nota.trim()}`;
        card.appendChild(div);
      }
    }
  } catch (e) { mostrarMensagem('Erro: ' + e.message); }
}

async function fbExcluirNota(nid, fbId) {
  if (!confirm('Excluir esta nota interna?')) return;
  try {
    await db.collection('newsletters').doc(nid)
      .collection('feedbacks').doc(fbId)
      .update({ nota_interna: firebase.firestore.FieldValue.delete() });
    mostrarMensagem('🗑️ Nota excluída.');
    const card = document.getElementById(`fb-card-${fbId}`);
    if (card) {
      const notaEl = card.querySelector('.fb-nota-area');
      if (notaEl) notaEl.remove();
    }
    // Se estiver no filtro de notas, remove o card inteiro
    if (_fbFiltro === 'notas' && card) card.remove();
  } catch(e) { mostrarMensagem('Erro: ' + e.message); }
}

// ─── Responder feedback diretamente no app ───────────────────────────────────
async function fbResponderApp(nid, fbId) {
  const fbDoc = await db.collection('newsletters').doc(nid)
    .collection('feedbacks').doc(fbId).get();
  if (!fbDoc.exists) return;
  const fb = fbDoc.data();
  if (!fb.usuario_id) { mostrarMensagem('Este feedback não possui usuário vinculado.'); return; }

  const nl = _fbNewsletters[nid];
  const edicaoLabel = nl ? `${nl.titulo}${nl.edicao ? ` (Ed. ${nl.edicao})` : ''}` : '';

  document.getElementById('fb-modal-resposta')?.remove();
  const overlay = document.createElement('div');
  overlay.id = 'fb-modal-resposta';
  overlay.style.cssText = `position:fixed;inset:0;background:rgba(15,23,42,.5);
    display:flex;align-items:center;justify-content:center;z-index:9999;padding:16px`;
  overlay.innerHTML = `
    <div style="background:#fff;border-radius:12px;padding:20px;max-width:440px;width:100%;
      box-shadow:0 10px 40px rgba(0,0,0,.2)">
      <h3 style="margin:0 0 4px;font-size:15px">💬 Responder no app</h3>
      <p style="margin:0 0 14px;font-size:12px;color:#64748b">
        Para: ${_fbEsc(fb.nome || fb.email || 'Assinante')} · ${_fbEsc(edicaoLabel)}
      </p>
      <label style="font-size:12px;font-weight:700;color:#334155">Título</label>
      <input id="fb-resp-titulo" type="text" maxlength="80"
        placeholder="Ex: Sobre seu feedback"
        style="width:100%;padding:8px 10px;margin:4px 0 12px;border:1px solid #e2e8f0;
        border-radius:6px;font-size:13px;box-sizing:border-box">
      <label style="font-size:12px;font-weight:700;color:#334155">Mensagem</label>
      <textarea id="fb-resp-corpo" maxlength="500" rows="5"
        placeholder="Escreva sua resposta ao assinante..."
        style="width:100%;padding:8px 10px;margin:4px 0 4px;border:1px solid #e2e8f0;
        border-radius:6px;font-size:13px;box-sizing:border-box;resize:vertical"></textarea>
      <div id="fb-resp-chars" style="text-align:right;font-size:11px;color:#94a3b8;margin-bottom:12px">0/500</div>
      <div id="fb-resp-status" style="font-size:12px;margin-bottom:8px"></div>
      <div style="display:flex;gap:8px;justify-content:flex-end">
        <button onclick="document.getElementById('fb-modal-resposta').remove()"
          style="padding:8px 14px;background:#f1f5f9;border:1px solid #e2e8f0;
          border-radius:6px;cursor:pointer;font-size:12px">Cancelar</button>
        <button id="fb-resp-enviar" onclick="fbEnviarRespostaApp('${nid}','${fbId}')"
          style="padding:8px 16px;background:#7c3aed;color:#fff;border:none;
          border-radius:6px;cursor:pointer;font-size:12px;font-weight:700">Enviar</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);

  const textarea = document.getElementById('fb-resp-corpo');
  const chars = document.getElementById('fb-resp-chars');
  textarea.addEventListener('input', () => { chars.textContent = `${textarea.value.length}/500`; });
  document.getElementById('fb-resp-titulo').focus();
}

async function fbEnviarRespostaApp(nid, fbId) {
  const titulo = document.getElementById('fb-resp-titulo')?.value?.trim();
  const corpo  = document.getElementById('fb-resp-corpo')?.value?.trim();
  const status = document.getElementById('fb-resp-status');
  const btn    = document.getElementById('fb-resp-enviar');

  if (!titulo) { status.textContent = '⚠️ Informe um título.'; status.style.color = '#d97706'; return; }
  if (!corpo)  { status.textContent = '⚠️ Informe a mensagem.'; status.style.color = '#d97706'; return; }

  try {
    const fbDoc = await db.collection('newsletters').doc(nid)
      .collection('feedbacks').doc(fbId).get();
    if (!fbDoc.exists) throw new Error('Feedback não encontrado.');
    const fb = fbDoc.data();
    if (!fb.usuario_id) throw new Error('Feedback sem usuário vinculado.');

    const nl = _fbNewsletters[nid];
    const edicaoLabel = nl ? `${nl.titulo}${nl.edicao ? ` (Ed. ${nl.edicao})` : ''}` : '';
    const admin = JSON.parse(localStorage.getItem('usuarioLogado') || '{}');

    btn.disabled = true; btn.textContent = '⏳ Enviando...'; status.textContent = '';

    await db.collection('usuarios').doc(fb.usuario_id).collection('solicitacoes').add({
      tipo: 'resposta_feedback',
      titulo,
      descricao: corpo,
      status: 'atendida',
      permite_resposta: false,
      lida: false,
      enviado_por: admin.nome || admin.email || 'Admin',
      data_solicitacao: new Date().toISOString(),
      origem_nid: nid,
      origem_fb_id: fbId,
      origem_edicao_label: edicaoLabel,
    });

    await db.collection('newsletters').doc(nid)
      .collection('feedbacks').doc(fbId)
      .update({ respondido: true, resposta_admin: corpo, data_resposta: new Date() });

    if (typeof _incrementarContador === 'function') {
      await _incrementarContador('feedbacks', -1);
    }

    document.getElementById('fb-modal-resposta')?.remove();
    mostrarMensagem('✅ Resposta enviada no app e feedback marcado como tratado.');
    atualizarBadgeUsuarios?.();
    carregarSecaoFeedbacks(); // recarrega pra refletir resposta_admin no card
  } catch (e) {
    status.textContent = '❌ Erro: ' + e.message; status.style.color = '#dc2626';
    btn.disabled = false; btn.textContent = 'Enviar';
  }
}

// ─── Exportar CSV ─────────────────────────────────────────────────────────────
async function fbExportarCSV() {
  try {
    const nlSnap = await db.collection('newsletters').limit(50).get();
    let rows = [['Newsletter', 'Edição', 'Nome', 'E-mail', 'Segmento', 'Plano', 'Texto', 'Data', 'Respondido', 'Resposta Admin']];

    await Promise.all(nlSnap.docs.map(async nlDoc => {
      const nl = nlDoc.data();
      const fbSnap = await db.collection('newsletters').doc(nlDoc.id)
        .collection('feedbacks').get();
      fbSnap.forEach(fbDoc => {
        const f = fbDoc.data();
        const data = f.data
          ? (f.data.toDate ? f.data.toDate() : new Date(f.data)).toLocaleDateString('pt-BR')
          : '';
        rows.push([
          nl.titulo || '',
          nl.edicao || nl.numero || '',
          f.nome || '',
          f.email || '',
          f.segmento || '',
          f.plano || '',
          `"${(f.texto || '').replace(/"/g, "'")}"`,
          data,
          f.respondido ? 'Sim' : 'Não',
          `"${(f.resposta_admin || '').replace(/"/g, "'")}"`,
        ]);
      });
    }));

    const celula = c => {
      let s = String(c ?? '').replace(/^"|"$/g, '');
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // evita fórmula no Excel
      return `"${s.replace(/"/g, '""')}"`;
    };
    const csv = rows.map(r => r.map(celula).join(';')).join('\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `feedbacks_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  } catch (e) { mostrarMensagem('Erro ao exportar: ' + e.message); }
}

// ─── Badge ────────────────────────────────────────────────────────────────────
function _fbAtualizarBadge(n) {
  const badge = document.getElementById('badge-feedbacks');
  if (!badge) return;
  badge.textContent = n > 99 ? '99+' : n;
  badge.style.display = n > 0 ? 'inline' : 'none';
}

/**
 * Conta feedbacks pendentes e atualiza o badge — sem renderizar a seção.
 * Chamado na inicialização do admin junto com os outros badges.
 */
async function atualizarBadgeFeedbacks() {
  try {
    const nlSnap = await db.collection('newsletters')
      .where('enviada', '==', true).limit(50).get();

    let pendentes = 0;
    await Promise.all(nlSnap.docs.map(async nlDoc => {
      try {
        const fbSnap = await db.collection('newsletters').doc(nlDoc.id)
          .collection('feedbacks').where('respondido', '==', false).get();
        pendentes += fbSnap.size;
      } catch (e) { /* newsletter sem feedbacks */ }
    }));

    _fbAtualizarBadge(pendentes);
  } catch (e) {
    console.warn('[badge-feedbacks]', e.message);
  }
}

// ─── Exportações globais ─────────────────────────────────────────────────────
window.carregarSecaoFeedbacks = carregarSecaoFeedbacks;
window.atualizarBadgeFeedbacks = atualizarBadgeFeedbacks;
window.fbSetFiltro = fbSetFiltro;
window.fbCarregarMais = fbCarregarMais;
window.fbMarcarTratado = fbMarcarTratado;
window.fbResponder = fbResponder;
window.fbAdicionarNota = fbAdicionarNota;
window.fbExportarCSV = fbExportarCSV;
window.fbResponderApp = fbResponderApp;
window.fbEnviarRespostaApp = fbEnviarRespostaApp;