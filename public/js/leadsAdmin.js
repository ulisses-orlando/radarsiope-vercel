/* ============================================================================
   LEADSADMIN.JS — Módulo de Leads (extraído de main.js)
   ----------------------------------------------------------------------------
   Responsável por:
     • carregarLeads() ......................... tabela da aba "Leads Capturados"
     • verificarPendenciasLeads() ............ badge de pendências (leads novos,
                                               mensagens, feedbacks)
     • Mensagens/respostas do lead:
         - abrirModalMensagensLead() (modal unificado Fale Conosco + legado)
         - enviarRespostaLeadMensagem() / enviarRespostaMensagemLead()
         - abrirModalResponderMensagem() / _carregarMensagensLead() / _renderMsgCard()
     • Feedbacks das newsletters:
         - carregarFeedbacksNewsletters() / abrirModalResponderFeedback() /
           salvarRespostaFeedback()
     • Contato/histórico (legado):
         - abrirModalContatoLead() / salvarInteracaoLead() / abrirModalHistorico()
     • Importação/exportação:
         - processarImportacaoLeads() (PapaParse) / exportarLeadsCSV()
     • Vinculação lead ↔ usuário:
         - abrirModalVincularLead() / vincularLeadUsuario() / reativarEVincularUsuario()
     • Prorrogação de acesso:
         - abrirModalProrrogarAcesso() / confirmarProrrogacao()

   DEPENDÊNCIAS (carregadas antes no admin.html):
     • firebase-init.js ...................... window.db (Firestore)
     • exposeSupabaseAdmin.js ............... window.supabase
     • admin.html (inline) .................. openModal(), closeModal()
     • js/functions.js ....................... mostrarMensagem(), abrirModalEnvioManual()
     • PapaParse (CDN) ....................... processarImportacaoLeads()
   ============================================================================ */

function formatarPreferencia(valor) {
  switch (valor) {
    case "E-mail": return "📧 E-mail";
    case "WhatsApp": return "🟢 WhatsApp";
    case "Ligação": return "📞 Ligação";
    default: return valor || "";
  }
}

let ultimoDoc = null;
let ultimaQueryKey = null;

let _leadsOffset = 0;
const _LEADS_LIMIT = 20;

async function carregarLeads(resetar = false) {
  const tabela = document.getElementById("tabela-leads");
  const resumo = document.getElementById("resumo-leads");
  if (!tabela) return;

  if (resetar) _leadsOffset = 0;

  const perfil = document.getElementById("filtro-perfil-lead")?.value || "";
  const preferencia = document.getElementById("filtro-preferencia")?.value || "";
  const status = document.getElementById("filtro-status-lead-consulta")?.value || "";
  const termoBusca = document.getElementById("busca-leads")?.value?.trim().toLowerCase() || "";

  tabela.innerHTML = "<tr><td colspan='11'>Carregando...</td></tr>";

  try {
    let query = window.supabase.from("leads").select("*", { count: "exact" });

    // Filtros
    if (termoBusca) {
      query = query.or(
        `nome_lowercase.ilike.${termoBusca}%,email.ilike.%${termoBusca}%`
      );
    }
    if (perfil) query = query.eq("perfil", perfil);
    if (preferencia) query = query.eq("preferencia_contato", preferencia);
    if (status) query = query.eq("status", status);

    // Ordenação: mensagens não respondidas primeiro, depois mais recentes
    query = query
      .order("mensagem_respondida", { ascending: true, nullsFirst: true })
      .order("data_criacao", { ascending: false })
      .range(_leadsOffset, _leadsOffset + _LEADS_LIMIT - 1);

    const { data: leads, error, count } = await query;
    if (error) throw error;

    if (!leads || leads.length === 0) {
      tabela.innerHTML = "<tr><td colspan='11'>Nenhum lead encontrado.</td></tr>";
      resumo.innerHTML = "";
      return;
    }

    const contadores = { "Novo": 0, "Em contato": 0, "Negociando": 0, "Convertido": 0, "Descartado": 0, "Trial enviado": 0, "Trial com falha": 0 };
    let linhas = "";

    for (const d of leads) {
      const statusAtual = d.status || "Novo";
      const destaque = statusAtual === "Convertido" ? "lead-convertido" : "";
      const dataFmt = d.data_criacao ? new Date(d.data_criacao).toLocaleString("pt-BR") : "";
      const interesses = Array.isArray(d.interesses) ? d.interesses.join(", ") : (d.interesses || "");
      contadores[statusAtual] = (contadores[statusAtual] || 0) + 1;

      // Mensagem — destaque se não respondida
      const temMensagem = !!d.mensagem;
      const respondida = !!d.mensagem_respondida;
      const celMensagem = temMensagem
        ? respondida
          ? `<span style="color:#22c55e;font-size:12px" title="${d.mensagem}">✅ ${d.mensagem.slice(0, 25)}…</span>`
          : `<span style="color:#e53e3e;font-weight:700;cursor:pointer;font-size:12px"
               title="${d.mensagem}" onclick="abrirModalResponderMensagem('${d.id}','${(d.mensagem || '').replace(/'/g, "\\'")}')">
               🔴 ${d.mensagem.slice(0, 25)}${d.mensagem.length > 25 ? '…' : ''}
             </span>`
        : "—";

      linhas += `
        <tr class="${destaque}${!respondida && temMensagem ? ' tr-pendente' : ''}">
          <td>${d.nome || ""}</td>
          <td>${d.email || ""}</td>
          <td>${d.telefone || ""}</td>
          <td>${d.perfil || "-"}</td>
          <td style="font-size:11px">${interesses}</td>
          <td style="font-size:11px">${dataFmt}</td>
          <td>${formatarPreferencia(d.preferencia_contato)}</td>
          <td>${celMensagem}</td>
          <td style="font-size:11px">${d.nome_municipio || ""}${d.cod_uf ? ` / ${d.cod_uf}` : ""}</td>
          <td>
            <select onchange="atualizarStatusLeadSupabase('${d.id}', this.value)">
              ${["Novo", "Em contato", "Negociando", "Convertido", "Descartado", "Trial enviado", "Trial esgotado", "Trial com falha"].map(op =>
          `<option value="${op}" ${op === statusAtual ? "selected" : ""}>${op}</option>`
      ).join("")}
            </select>
          </td>
          <td style="white-space:nowrap">
            ${temMensagem && !respondida
          ? `<span class="icon-btn" title="Responder mensagem por e-mail"
                  onclick="abrirModalResponderMensagem('${d.id}','${(d.mensagem || '').replace(/'/g, "\\'")}')">📧</span>`
          : ""}
            <span class="icon-btn" title="Mensagens"
              onclick="abrirModalMensagensLead(this)" data-lead-id="${d.id}" data-lead-nome="${(d.nome || '').replace(/"/g, '&quot;')}">💬</span>
            <span class="icon-btn" title="Prorrogar acesso"
              onclick="abrirModalProrrogarAcesso('${d.id}', '${(d.nome || '').replace(/'/g, "\\'")}')">⏰</span>
          </td>
        </tr>`;
    }

    tabela.innerHTML = linhas;

    const total = count || 0;
    const mostrando = Math.min(_leadsOffset + _LEADS_LIMIT, total);
    resumo.innerHTML = `
      <span>Mostrando ${mostrando} de ${total} leads</span> &nbsp;|&nbsp;
      <span style="color:green">🟢 ${contadores["Convertido"]} convertidos</span> |
      <span style="color:orange">🟡 ${contadores["Negociando"]} negociando</span> |
      <span style="color:blue">🔵 ${contadores["Em contato"]} em contato</span> |
      <span style="color:gray">⚪ ${contadores["Novo"]} novos</span>
      <span style="color:gray">🔍 ${contadores["Trial enviado"]} trial enviado</span>
      ${contadores["Trial com falha"] ? `| <span style="color:#e53e3e;font-weight:700">⚠️ ${contadores["Trial com falha"]} trial com falha</span>` : ""}
      ${mostrando < total
        ? `&nbsp;|&nbsp;<span style="cursor:pointer;text-decoration:underline;color:#007acc"
             onclick="_leadsOffset+=${_LEADS_LIMIT};carregarLeads()">▶ Próxima página</span>`
        : ""}
      ${_leadsOffset > 0
        ? `&nbsp;|&nbsp;<span style="cursor:pointer;text-decoration:underline;color:#007acc"
             onclick="_leadsOffset=Math.max(0,_leadsOffset-${_LEADS_LIMIT});carregarLeads()">◀ Anterior</span>`
        : ""}
    `;

  } catch (err) {
    tabela.innerHTML = `<tr><td colspan='11'>Erro ao carregar leads: ${err.message}</td></tr>`;
    console.error("[leads]", err);
  }
}

// ─── Atualizar status do lead no Supabase ─────────────────────────────────────
async function atualizarStatusLeadSupabase(leadId, novoStatus) {
  const { error } = await window.supabase
    .from("leads").update({ status: novoStatus }).eq("id", leadId);
  if (error) { mostrarMensagem("Erro ao atualizar status: " + error.message); return; }

  // Se saiu do status "Novo" → decrementa leads_novos
  if (novoStatus !== 'Novo') {
    try {
      if (window.db) {
        await window.db.collection('admin_contadores').doc('pendencias')
          .set({ leads_novos: firebase.firestore.FieldValue.increment(-1) }, { merge: true });
      }
    } catch (e) { console.warn('[leads] contador leads_novos:', e.message); }
  }
  verificarPendenciasLeads();
}

// ─── Badge: verificar pendências ─────────────────────────────────────────────
async function verificarPendenciasLeads() {
  try {
    // Lê contadores centralizados — sem varrer dados
    const snap = await window.db.collection('admin_contadores').doc('pendencias').get();
    const d = snap.exists ? snap.data() : {};

    const leadsNovos = Math.max(0, d.leads_novos || 0);
    const leadsMensagens = Math.max(0, d.leads_mensagens || 0);
    const feedbacks = Math.max(0, d.feedbacks || 0);

    const totalLeads = leadsNovos + leadsMensagens;

    const badge = document.getElementById("badge-leads");
    const badgeFb = document.getElementById("badge-feedbacks");

    if (badge) {
      badge.textContent = totalLeads > 99 ? '99+' : String(totalLeads);
      badge.style.display = totalLeads > 0 ? "inline" : "none";
      badge.title = [
        `🆕 Leads novos: ${leadsNovos}`,
        `💬 Mensagens não respondidas: ${leadsMensagens}`,
      ].join('\n');
    }
    if (badgeFb) {
      badgeFb.textContent = feedbacks > 99 ? '99+' : String(feedbacks);
      badgeFb.style.display = feedbacks > 0 ? "inline" : "none";
    }
  } catch (e) { console.warn("[pendências]", e); }
}

// ─── Responder mensagem do lead ───────────────────────────────────────────────
function abrirModalResponderMensagem(leadId, mensagem) {
  document.getElementById("modal-responder-lead-id").value = leadId;
  document.getElementById("modal-mensagem-original").textContent = mensagem;
  document.getElementById("modal-resposta-texto").value = "";
  document.getElementById("modal-responder-mensagem").style.display = "flex";
}

async function enviarRespostaMensagemLead() {
  const leadId = document.getElementById("modal-responder-lead-id").value;
  const resposta = document.getElementById("modal-resposta-texto").value.trim();
  if (!resposta) return mostrarMensagem("Digite uma resposta.");

  // Buscar dados do lead para enviar e-mail
  const { data: lead, error } = await window.supabase
    .from("leads").select("nome,email").eq("id", leadId).single();
  if (error || !lead) return mostrarMensagem("Lead não encontrado.");

  try {
    // Enviar e-mail via API SES
    await fetch("https://api.radarsiope.com.br/api/sendViaSES", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        nome: lead.nome,
        email: lead.email,
        assunto: "Resposta à sua mensagem — Radar SIOPE",
        mensagemHtml: `<p>Olá ${lead.nome},</p><p>${resposta}</p>
          <p>Atenciosamente,<br><strong>Equipe Radar SIOPE</strong></p>`
      })
    });

    // Marcar como respondida no Supabase
    await window.supabase.from("leads").update({
      mensagem_respondida: true,
      mensagem_resposta: resposta,
      mensagem_respondida_em: new Date().toISOString()
    }).eq("id", leadId);

    document.getElementById("modal-responder-mensagem").style.display = "none";
    mostrarMensagem("✅ Resposta enviada com sucesso!");

    // Decrementa contador de mensagens pendentes
    try {
      if (window.db) {
        await window.db.collection('admin_contadores').doc('pendencias')
          .set({ leads_mensagens: firebase.firestore.FieldValue.increment(-1) }, { merge: true });
      }
    } catch (e) { console.warn('[leads] contador leads_mensagens:', e.message); }

    // Dispara push ao lead (se tiver player_id)
    try {
      const { data: leadPush } = await window.supabase
        .from('leads').select('onesignal_player_id').eq('id', leadId).single();
      if (leadPush?.onesignal_player_id) {
        await fetch('/api/push', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-admin-token': window._adminToken || '' },
          body: JSON.stringify({
            acao: 'resposta-mensagem',
            playerId: leadPush.onesignal_player_id,
            titulo: '💬 Você tem uma resposta!',
            corpo: 'A equipe Radar SIOPE respondeu sua mensagem. Acesse o Fale Conosco.',
          }),
        });
      }
    } catch (e) { console.warn('[leads] push resposta:', e.message); }

    carregarLeads(true);
    verificarPendenciasLeads();

  } catch (e) {
    mostrarMensagem("Erro ao enviar resposta: " + e.message);
  }
}

// ─── Feedbacks das newsletters ────────────────────────────────────────────────
async function carregarFeedbacksNewsletters() {
  const container = document.getElementById("lista-feedbacks-newsletters");
  if (!container) return;
  container.innerHTML = "<p style='color:#999;font-size:13px'>Carregando feedbacks...</p>";

  try {
    const snap = await db.collection("newsletters")
      .where("enviada", "==", true)
      .orderBy("data_publicacao", "desc")
      .limit(20).get();

    let html = "";
    let totalAbertos = 0;

    snap.forEach(doc => {
      const nl = doc.data();
      const feedbacks = nl.feedbacks || [];
      if (!feedbacks.length) return;

      const abertos = feedbacks.filter(f => !f.respondido).length;
      totalAbertos += abertos;

      html += `
        <div style="border:1px solid #e2e8f0;border-radius:8px;margin-bottom:12px;overflow:hidden">
          <div style="background:#f8fafc;padding:10px 14px;display:flex;
            justify-content:space-between;align-items:center;border-bottom:1px solid #e2e8f0">
            <strong style="font-size:13px">📰 Edição ${nl.numero || "—"} — ${nl.titulo || ""}</strong>
            ${abertos > 0
          ? `<span style="background:#fef2f2;color:#e53e3e;border-radius:10px;
                  padding:2px 8px;font-size:11px;font-weight:700">${abertos} pendente${abertos > 1 ? "s" : ""}</span>`
          : `<span style="background:#f0fdf4;color:#22c55e;border-radius:10px;
                  padding:2px 8px;font-size:11px">✅ Todos tratados</span>`}
          </div>
          <div style="padding:10px 14px">
            ${feedbacks.map((f, idx) => `
              <div style="display:flex;align-items:flex-start;gap:10px;padding:8px 0;
                border-bottom:1px dashed #e2e8f0;${idx === feedbacks.length - 1 ? 'border:none' : ''}">
                <div style="flex:1">
                  <div style="font-size:12px;color:#555;line-height:1.5">${f.texto}</div>
                  <div style="font-size:10px;color:#aaa;margin-top:3px">
                    ${f.segmento || "—"} · ${f.plano || "—"} ·
                    ${f.ts ? new Date(f.ts).toLocaleString("pt-BR") : ""}
                  </div>
                  ${f.respondido
              ? `<div style="font-size:11px;color:#22c55e;margin-top:3px">
                        ✅ Tratado: ${f.nota_interna || ""}</div>`
              : ""}
                </div>
                ${!f.respondido
              ? `<button onclick="abrirModalResponderFeedback('${doc.id}', ${idx}, \`${(f.texto || '').replace(/`/g, "'")}\`, '${f.segmento || ''}', '${f.plano || ''}')"
                      style="padding:5px 10px;background:#f59e0b;color:#fff;border:none;
                      border-radius:6px;font-size:11px;cursor:pointer;white-space:nowrap">
                      💬 Tratar
                    </button>`
              : ""}
              </div>`).join("")}
          </div>
        </div>`;
    });

    container.innerHTML = html || "<p style='color:#999;font-size:13px'>Nenhum feedback registrado ainda.</p>";

    // Atualizar badge
    const badgeFb = document.getElementById("badge-feedbacks");
    if (badgeFb) {
      badgeFb.textContent = totalAbertos;
      badgeFb.style.display = totalAbertos > 0 ? "inline" : "none";
    }

  } catch (e) {
    container.innerHTML = `<p style='color:#e53e3e;font-size:13px'>Erro: ${e.message}</p>`;
    console.error("[feedbacks]", e);
  }
}

function abrirModalResponderFeedback(newsletterId, idx, texto, segmento, plano) {
  document.getElementById("modal-feedback-newsletter-id").value = newsletterId;
  document.getElementById("modal-feedback-index").value = idx;
  document.getElementById("modal-feedback-original").textContent = texto;
  document.getElementById("modal-feedback-meta").textContent = `${segmento} · ${plano}`;
  document.getElementById("modal-feedback-resposta").value = "";
  document.getElementById("modal-responder-feedback").style.display = "flex";
}

async function salvarRespostaFeedback() {
  const nid = document.getElementById("modal-feedback-newsletter-id").value;
  const idx = parseInt(document.getElementById("modal-feedback-index").value);
  const nota = document.getElementById("modal-feedback-resposta").value.trim();
  if (!nota) return mostrarMensagem("Digite uma observação.");

  try {
    const snap = await db.collection("newsletters").doc(nid).get();
    const feedbacks = snap.data()?.feedbacks || [];
    feedbacks[idx] = {
      ...feedbacks[idx], respondido: true, nota_interna: nota,
      respondido_em: new Date().toISOString()
    };
    await db.collection("newsletters").doc(nid).update({ feedbacks });

    document.getElementById("modal-responder-feedback").style.display = "none";
    mostrarMensagem("✅ Feedback marcado como tratado!");
    carregarFeedbacksNewsletters();
    verificarPendenciasLeads();
  } catch (e) {
    mostrarMensagem("Erro: " + e.message);
  }
}

let leadAtual = null;
let dadosLeadAtual = null;

// ─── Modal unificado de Mensagens do Lead ────────────────────────────────────
let _msgLeadAtual = null;

async function abrirModalMensagensLead(elOuId, nome) {
  // Aceita elemento DOM (via data attributes) ou ID direto
  let leadId = elOuId;
  if (elOuId && typeof elOuId === 'object') {
    leadId = elOuId.dataset.leadId;
    nome = elOuId.dataset.leadNome || leadId;
  }
  _msgLeadAtual = leadId;
  const modal = document.getElementById('modal-mensagens-lead');
  const titulo = document.getElementById('modal-mensagens-lead-titulo');
  const conteudo = document.getElementById('conteudo-mensagens-lead');
  const formResp = document.getElementById('form-resposta-lead');

  if (!modal) return;
  titulo.textContent = `💬 Mensagens — ${nome || leadId}`;
  conteudo.innerHTML = '<p style="color:#94a3b8;font-size:13px">🔄 Carregando…</p>';
  formResp.style.display = 'none';
  modal.style.display = 'flex';

  await _carregarMensagensLead(leadId);
}

async function _carregarMensagensLead(leadId) {
  const conteudo = document.getElementById('conteudo-mensagens-lead');
  try {
    // Busca dados do lead (mensagem inicial legada)
    const { data: lead } = await window.supabase
      .from('leads').select('mensagem,mensagem_resposta,mensagem_respondida,mensagem_respondida_em,data_criacao')
      .eq('id', leadId).single();

    // Busca mensagens do Fale Conosco
    const { data: msgs } = await window.supabase
      .from('leads_mensagens').select('*')
      .eq('lead_id', Number(leadId))
      .order('criado_em', { ascending: true });

    let html = '';

    // Mensagem inicial do formulário de captura
    if (lead?.mensagem) {
      const dataCaptura = lead.data_criacao
        ? new Date(lead.data_criacao).toLocaleString('pt-BR') : '—';
      html += _renderMsgCard({
        id: 'legado',
        tipo: 'Mensagem inicial (formulário)',
        texto: lead.mensagem,
        resposta: lead.mensagem_resposta,
        respondido: !!lead.mensagem_respondida,
        data: dataCaptura,
        origem: 'legado',
      });
    }

    // Mensagens do Fale Conosco
    if (msgs && msgs.length > 0) {
      msgs.forEach(m => {
        const data = m.criado_em
          ? new Date(m.criado_em).toLocaleString('pt-BR') : '—';
        html += _renderMsgCard({
          id: m.id,
          tipo: m.tipo === 'sugestao_tema' ? '💡 Sugestão de tema' : '💬 Fale Conosco',
          texto: m.texto,
          resposta: m.resposta,
          respondido: m.respondido,
          data,
          origem: 'leads_mensagens',
        });
      });
    }

    if (!html) {
      html = '<p style="color:#94a3b8;font-size:13px;text-align:center;padding:20px">Nenhuma mensagem ainda.</p>';
    }

    conteudo.innerHTML = html;
  } catch (e) {
    conteudo.innerHTML = `<p style="color:#ef4444">Erro: ${e.message}</p>`;
  }
}

function _renderMsgCard({ id, tipo, texto, resposta, respondido, data, origem }) {
  const corBorda = respondido ? '#22c55e' : '#f59e0b';
  const badgeCor = respondido ? '#dcfce7' : '#fef3c7';
  const badgeTxt = respondido ? '#16a34a' : '#b45309';
  const badgeLabel = respondido ? 'Respondida' : 'Aguardando resposta';

  const respostaHtml = resposta ? `
    <div style="background:#f0fdf4;border-left:3px solid #22c55e;border-radius:4px;
      padding:8px 10px;font-size:12px;color:#15803d;margin-top:8px;line-height:1.5">
      <div style="font-size:10px;font-weight:700;text-transform:uppercase;
        letter-spacing:.5px;margin-bottom:4px;color:#16a34a">✅ Resposta da equipe</div>
      ${resposta}
    </div>` : '';

  const btnResponder = !respondido ? `
    <button onclick="_abrirFormRespostaLead('${id}','${origem}')"
      style="margin-top:8px;padding:5px 12px;background:#0A3D62;color:#fff;
             border:none;border-radius:5px;font-size:12px;cursor:pointer">
      ✍️ Responder
    </button>` : '';

  return `
    <div style="border-left:4px solid ${corBorda};border-radius:8px;
      background:#f8fafc;padding:12px 14px">
      <div style="display:flex;justify-content:space-between;align-items:center;
        gap:8px;flex-wrap:wrap;margin-bottom:6px">
        <span style="font-size:11px;font-weight:700;color:#475569;
          text-transform:uppercase;letter-spacing:.5px">${tipo}</span>
        <div style="display:flex;gap:6px;align-items:center">
          <span style="font-size:10px;font-weight:700;padding:2px 8px;border-radius:99px;
            background:${badgeCor};color:${badgeTxt}">${badgeLabel}</span>
          <span style="font-size:11px;color:#94a3b8">${data}</span>
        </div>
      </div>
      <div style="font-size:13px;color:#334155;line-height:1.5">${texto}</div>
      ${respostaHtml}
      ${btnResponder}
    </div>`;
}

function _abrirFormRespostaLead(msgId, origem) {
  document.getElementById('resposta-lead-msg-id').value = msgId;
  document.getElementById('resposta-lead-msg-tipo').value = origem;
  document.getElementById('resposta-lead-txt').value = '';
  document.getElementById('form-resposta-lead').style.display = 'block';
  document.getElementById('resposta-lead-txt').focus();
}

async function enviarRespostaLeadMensagem() {
  const msgId = document.getElementById('resposta-lead-msg-id').value;
  const origem = document.getElementById('resposta-lead-msg-tipo').value;
  const texto = document.getElementById('resposta-lead-txt').value.trim();
  if (!texto) return mostrarMensagem('Digite uma resposta.');

  try {
    if (origem === 'legado') {
      // Responde campo legado na tabela leads
      const { error } = await window.supabase.from('leads').update({
        mensagem_respondida: true,
        mensagem_resposta: texto,
        mensagem_respondida_em: new Date().toISOString(),
      }).eq('id', _msgLeadAtual);
      if (error) throw error;
    } else {
      // Responde na tabela leads_mensagens
      const { error } = await window.supabase.from('leads_mensagens').update({
        respondido: true,
        resposta: texto,
        respondido_em: new Date().toISOString(),
      }).eq('id', Number(msgId));
      if (error) throw error;

      // Decrementa contador
      try {
        await window.db.collection('admin_contadores').doc('pendencias')
          .set({ leads_mensagens: firebase.firestore.FieldValue.increment(-1) }, { merge: true });
      } catch (e) { console.warn('[leads] contador:', e.message); }

      // Dispara push ao lead
      try {
        const { data: leadPush } = await window.supabase
          .from('leads').select('onesignal_player_id').eq('id', _msgLeadAtual).single();
        if (leadPush?.onesignal_player_id) {
          await fetch('/api/push', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-admin-token': window._adminToken || '' },
            body: JSON.stringify({
              acao: 'resposta-mensagem',
              playerId: leadPush.onesignal_player_id,
              titulo: '💬 Você tem uma resposta!',
              corpo: 'A equipe Radar SIOPE respondeu sua mensagem. Acesse o Fale Conosco.',
            }),
          });
        }
      } catch (e) { console.warn('[leads] push:', e.message); }
    }

    document.getElementById('form-resposta-lead').style.display = 'none';
    mostrarMensagem('✅ Resposta enviada!');
    await _carregarMensagensLead(_msgLeadAtual);
    verificarPendenciasLeads();

  } catch (e) {
    mostrarMensagem('Erro ao responder: ' + e.message);
  }
}

function fecharModalMensagensLead() {
  document.getElementById('modal-mensagens-lead').style.display = 'none';
  _msgLeadAtual = null;
}

// ─── Funções legadas mantidas para compatibilidade ───────────────────────────
async function abrirModalContatoLead(leadId) {
  leadAtual = leadId;

  const { data: lead, error } = await window.supabase
    .from("leads").select("*").eq("id", leadId).single();

  if (error || !lead) return mostrarMensagem("Lead não encontrado.");
  dadosLeadAtual = lead;

  const tipo = lead.preferencia_contato?.toLowerCase() || "e-mail";
  document.getElementById("tipo-contato-lead").value = formatarPreferencia(tipo);
  document.getElementById("resultado-contato-lead").value = "";
  document.getElementById("acao-email-lead").style.display = (tipo === "e-mail") ? "block" : "none";
  document.getElementById("email-contato-lead").value = lead.email || "";
  document.getElementById("campo-email-lead").style.display = (tipo === "e-mail") ? "block" : "none";
  document.getElementById("btn-enviar-email-lead").style.display = (tipo === "e-mail") ? "inline-block" : "none";

  document.getElementById("modal-contato-lead").style.display = "flex";
}

function fecharModalContatoLead() {
  document.getElementById("modal-contato-lead").style.display = "none";
}

async function abrirModalHistorico(leadId) {
  const container = document.getElementById("conteudo-historico-lead");
  if (!container) return;
  container.innerHTML = "<p>🔄 Carregando histórico...</p>";
  document.getElementById("modal-historico-lead").style.display = "flex";

  const { data: interacoes, error } = await window.supabase
    .from("leads_interacoes")
    .select("*")
    .eq("lead_id", Number(leadId))
    .order("data", { ascending: false });

  if (error) {
    container.innerHTML = `<p style="color:red">Erro: ${error.message}</p>`;
    return;
  }

  if (!interacoes || interacoes.length === 0) {
    container.innerHTML = "<p style='color:#999'>Nenhuma interação registrada.</p>";
    return;
  }

  container.innerHTML = interacoes.map(d => {
    const dataFmt = d.data
      ? new Date(d.data).toLocaleString("pt-BR")
      : "Data desconhecida";
    const destaque = (d.resultado || "").toLowerCase().includes("e-mail");
    return `
      <div style="border-bottom:1px solid #eee;padding:10px 0">
        <div style="display:flex;justify-content:space-between;align-items:center">
          <strong style="font-size:13px">${dataFmt}</strong>
          <span style="font-size:11px;color:#888">${d.responsavel || "—"}</span>
        </div>
        <div style="font-size:12px;color:#666;margin:2px 0">
          Tipo: <strong>${d.tipo || "—"}</strong>
        </div>
        <div style="
          background:${destaque ? '#e6f7ff' : '#f9f9f9'};
          border-left:3px solid ${destaque ? '#007acc' : '#ccc'};
          border-radius:4px;
          padding:8px;
          font-size:13px;
          margin-top:6px;
          line-height:1.5">
          ${d.resultado || "Sem detalhes"}
        </div>
      </div>`;
  }).join("");
}

function fecharModalHistorico() {
  document.getElementById("modal-historico-lead").style.display = "none";
}

async function salvarInteracaoLead() {
  const tipo = dadosLeadAtual.preferencia_contato?.toLowerCase() || "e-mail";
  const resultado = document.getElementById("resultado-contato-lead").value.trim();
  if (!resultado) return mostrarMensagem("Preencha o resultado do contato.");

  const adminLogado = JSON.parse(localStorage.getItem("usuarioLogado") || "{}");
  const responsavel = adminLogado.nome || adminLogado.email || "admin";

  try {
    // 1. Salvar interação
    const { error: errInter } = await window.supabase
      .from("leads_interacoes")
      .insert([{
        lead_id: Number(leadAtual),
        tipo,
        resultado,
        responsavel,
        data: new Date().toISOString()
      }]);
    if (errInter) throw errInter;

    // 2. Atualizar status do lead
    const { error: errStatus } = await window.supabase
      .from("leads")
      .update({ status: "Em contato" })
      .eq("id", leadAtual);
    if (errStatus) throw errStatus;

    mostrarMensagem("✅ Interação registrada com sucesso.");
    fecharModalContatoLead();
    carregarLeads(true);

  } catch (err) {
    console.error("[interação]", err);
    mostrarMensagem("Erro ao salvar interação: " + err.message);
  }
}

document.getElementById("btn-enviar-email-lead").onclick = () => {
  abrirModalEnvioManualLead(leadAtual, dadosLeadAtual); // abre o modal de envio
};

function abrirModalEnvioManualLead(leadId, dadosLead) {
  abrirModalEnvioManual(leadId, null, dadosLead); // reaproveita função existente
}

async function processarImportacaoLeads() {
  document.getElementById("modal-importacao-leads").style.display = "block";

  const origemInput = document.getElementById("origem-importacao");
  const arquivoInput = document.getElementById("arquivo-leads");

  if (!origemInput || !arquivoInput) return mostrarMensagem("Campos obrigatórios não encontrados.");
  const origem = origemInput.value.trim();
  const arquivo = arquivoInput.files[0];

  if (!origem) return mostrarMensagem("Informe a origem dos leads.");
  if (!arquivo) return mostrarMensagem("Selecione uma planilha.");

  Papa.parse(arquivo, {
    header: true,
    delimiter: ";",
    skipEmptyLines: true,
    complete: async function (results) {
      const linhas = results.data;
      const perfisValidos = ["secretario", "tecnico", "contador", "pesquisador", "cacs", "cidadao"];
      let importados = 0;
      let erros = [];

      const progresso = document.getElementById("progresso-importacao");
      if (progresso) progresso.textContent = `⏳ Processando: 0 / ${linhas.length}`;

      for (let i = 0; i < linhas.length; i++) {
        const linha = linhas[i];
        const {
          nome, email, telefone, perfil,
          preferencia_contato, interesses, mensagem,
          Sigla_UF, codigo_UF, Nome_Municipio, codigo_municipio
        } = linha;

        if (!nome || !email || !telefone || !perfil || !preferencia_contato || !interesses || !mensagem ||
          !Sigla_UF || !codigo_UF || !Nome_Municipio || !codigo_municipio) {
          erros.push(`Linha incompleta: ${JSON.stringify(linha)}`);
          continue;
        }

        if (!email.includes("@")) {
          erros.push(`Email inválido: ${email}`);
          continue;
        }

        if (!perfisValidos.includes(perfil.toLowerCase())) {
          erros.push(`Perfil inválido: ${perfil}`);
          continue;
        }

        try {
          const existe = await db.collection("leads").where("email", "==", email).get();
          if (!existe.empty) {
            erros.push(`Lead já cadastrado: ${email}`);
            continue;
          }

          const interessesArray = interesses.split(",").map(i => i.trim());

          await db.collection("leads").add({
            nome,
            email,
            telefone,
            perfil: perfil.toLowerCase(),
            preferencia_contato,
            interesses: interessesArray,
            mensagem,
            origem,
            Sigla_UF,
            codigo_UF,
            Nome_Municipio,
            codigo_municipio,
            status: "Novo",
            data_criacao: new Date()
          });

          importados++;
        } catch (err) {
          erros.push(`Erro ao importar ${email}: ${err.message}`);
        }

        if (progresso) progresso.textContent = `⏳ Processando: ${i + 1} / ${linhas.length}`;
      }

      if (progresso) {
        progresso.textContent = `✅ Importados: ${importados} | ❌ Erros: ${erros.length}`;
      }

      mostrarMensagem(`✅ ${importados} leads importados com sucesso.\n❌ ${erros.length} com erro.`);

      if (erros.length) {
        const conteudoCSV = "erro\n" + erros.map(e => `"${e.replace(/"/g, '""')}"`).join("\n");
        const blob = new Blob([conteudoCSV], { type: "text/csv;charset=utf-8;" });
        const url = URL.createObjectURL(blob);

        const link = document.createElement("a");
        link.setAttribute("href", url);
        link.setAttribute("download", "erros_importacao.csv");
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
      }

      fecharModalImportacaoLeads();
      carregarLeads(); // atualiza a lista
    }
  });
}

function abrirModalImportacaoLeads() {
  document.getElementById("modal-importacao-leads").style.display = "block";
}

function fecharModalImportacaoLeads() {
  document.getElementById("modal-importacao-leads").style.display = "none";
}

function exportarLeadsCSV() {
  try {
    const linhas = [
      ["Nome", "E-mail", "Telefone", "Perfil", "Interesses", "Data", "Preferência", "Mensagem", "Status"]
    ];

    const linhasVisiveis = document.querySelectorAll("#tabela-leads tr");

    linhasVisiveis.forEach(tr => {
      if (tr.style.display === "none") return;

      const tds = tr.querySelectorAll("td");
      if (tds.length < 9) return;

      const nome = tds[0].innerText.trim();
      const email = tds[1].innerText.trim();
      const telefone = tds[2].innerText.trim();
      const perfil = tds[3].innerText.trim();
      const interesses = tds[4].innerText.trim();
      const data = tds[5].innerText.trim();
      const preferencia = tds[6].innerText.trim();
      const mensagem = tds[7].innerText.replace(/\r?\n|\r/g, " ").trim();
      const status = tds[8].querySelector("select")?.value || "";

      linhas.push([
        nome,
        email,
        telefone,
        perfil,
        interesses,
        data,
        preferencia,
        mensagem,
        status
      ]);
    });

    const csv = linhas.map(l => l.map(v => `"${v}"`).join(";")).join("\n");
    const BOM = "\uFEFF";
    const blob = new Blob([BOM + csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);

    const a = document.createElement("a");
    a.href = url;
    a.download = "leads-filtrados.csv";
    a.click();
    URL.revokeObjectURL(url);
  } catch (err) {
    mostrarMensagem("Erro ao exportar leads.");
    console.error("Erro ao exportar CSV:", err);
  }
}

async function atualizarStatusLead(leadId, novoStatus) {
  if (!leadId || !novoStatus) return;

  const leadRef = db.collection("leads").doc(leadId);

  if (novoStatus === "Descartado") {
    const motivo = prompt("Informe o motivo do descarte:");

    if (!motivo || motivo.trim().length < 3) {
      mostrarMensagem("Motivo obrigatório para descartar o lead.");
      // Recarrega a tabela para restaurar o status anterior
      carregarLeads();
      return;
    }

    await leadRef.update({ status: "Descartado" });

    await leadRef.collection("descadastramentos").add({
      motivo: motivo.trim(),
      newsletter_id: null,
      data: firebase.firestore.Timestamp.now()
    });

    mostrarMensagem("Lead descartado com motivo registrado.");
  } else {
    await leadRef.update({ status: novoStatus });
  }

  carregarLeads();
}

async function abrirModalVincularLead(leadId) {
  const modal = document.getElementById("modal-vincular-lead");
  const conteudo = document.getElementById("conteudo-vincular-lead");
  conteudo.innerHTML = "<p>🔄 Verificando dados...</p>";
  modal.style.display = "flex";

  try {
    const leadDoc = await db.collection("leads").doc(leadId).get();

    if (!leadDoc.exists) {
      conteudo.innerHTML = "<p>❌ Lead não encontrado.</p>";
      return;
    }

    const lead = leadDoc.data();
    if (!lead || !lead.email) {
      conteudo.innerHTML = "<p>⚠️ Este lead não possui e-mail cadastrado.</p>";
      return;
    }

    const email = lead.email.trim().toLowerCase();
    const usuariosSnap = await db.collection("usuarios").where("email", "==", email).limit(1).get();

    if (!usuariosSnap.empty) {
      const usuario = usuariosSnap.docs[0].data();
      const usuarioId = usuariosSnap.docs[0].id;

      conteudo.innerHTML = `
        <p>🔗 Lead: <strong>${lead.nome}</strong> — ${email}</p>
        <hr>
        <p>👤 Usuário encontrado:</p>
        <ul>
          <li><strong>Nome:</strong> ${usuario.nome}</li>
          <li><strong>Perfil:</strong> ${usuario.tipo_perfil}</li>
          <li><strong>Status:</strong> ${usuario.ativo ? "✅ Ativo" : "❌ Inativo"}</li>
        </ul>
        ${usuario.ativo
          ? `<button onclick="vincularLeadUsuario('${leadId}', '${usuarioId}')">🔗 Vincular este usuário</button>`
          : `<button onclick="reativarEVincularUsuario('${leadId}', '${usuarioId}')">🔄 Reativar e vincular</button>`
        }
      `;
    } else {
      const dadosIniciais = JSON.stringify({
        nome: lead.nome,
        email: lead.email,
        tipo_perfil: lead.perfil || "contador",
        cod_uf: lead.cod_uf || "",
        cod_municipio: lead.cod_municipio || ""
      });

      conteudo.innerHTML = `
        <p>🔗 Lead: <strong>${lead.nome}</strong> — ${email}</p>
        <hr>
        <p>⚠️ Nenhum usuário encontrado com este e-mail.</p>
        <button onclick='abrirModalCriarUsuario(${dadosIniciais}, "${leadId}")'>🆕 Criar novo usuário com dados do lead</button>
      `;
    }
  } catch (err) {
    console.error("Erro ao verificar vinculação:", err);
    conteudo.innerHTML = "<p>❌ Erro ao carregar dados do lead.</p>";
  }
}



async function vincularLeadUsuario(leadId, usuarioId) {
  try {
    const usuarioDoc = await db.collection("usuarios").doc(usuarioId).get();
    const usuario = usuarioDoc.data();

    if (!usuario || !usuario.ativo) {
      mostrarMensagem("Usuário inválido ou inativo.");
      return;
    }

    const usuarioLogado = JSON.parse(localStorage.getItem("usuarioLogado"));
    const feitoPor = usuarioLogado?.nome || usuarioLogado?.email || "Desconhecido";

    await db.collection("leads").doc(leadId).update({
      usuario_vinculado: {
        id: usuarioId,
        nome: usuario.nome,
        email: usuario.email,
        data_vinculo: new Date()
      },
      status: "Convertido"
    });

    await db.collection("leads").doc(leadId).collection("interacoes").add({
      tipo: "vinculacao",
      feito_por: feitoPor,
      data: new Date(),
      usuario_vinculado: {
        id: usuarioId,
        nome: usuario.nome
      }
    });

    mostrarMensagem("✅ Lead vinculado com sucesso!");
    document.getElementById("modal-vincular-lead").style.display = "none";
    carregarLeads();
  } catch (err) {
    console.error("Erro ao vincular lead:", err);
    mostrarMensagem("❌ Erro ao vincular lead.");
  }
}

async function reativarEVincularUsuario(leadId, usuarioId) {
  try {
    // 🔄 Ativa o usuário
    await db.collection("usuarios").doc(usuarioId).update({
      ativo: true
    });

    // 🔍 Busca dados do usuário
    const usuarioDoc = await db.collection("usuarios").doc(usuarioId).get();
    const usuario = usuarioDoc.data();

    if (!usuario || !usuario.ativo) {
      mostrarMensagem("Usuário inválido ou inativo.");
      return;
    }

    // ✅ Recupera quem está logado
    const usuarioLogado = JSON.parse(localStorage.getItem("usuarioLogado"));
    const feitoPor = usuarioLogado?.nome || usuarioLogado?.email || "Desconhecido";

    // ✅ Atualiza o lead com vínculo e status
    await db.collection("leads").doc(leadId).update({
      usuario_vinculado: {
        id: usuarioId,
        nome: usuario.nome,
        email: usuario.email,
        data_vinculo: new Date()
      },
      status: "Convertido"
    });

    // ✅ Registra a interação na subcoleção
    await db.collection("leads").doc(leadId).collection("interacoes").add({
      tipo: "vinculacao",
      feito_por: feitoPor,
      data: new Date(),
      usuario_vinculado: {
        id: usuarioId,
        nome: usuario.nome
      }
    });

    mostrarMensagem("✅ Usuário reativado e lead vinculado com sucesso!");
    document.getElementById("modal-vincular-lead").style.display = "none";
    carregarLeads();
  } catch (err) {
    console.error("Erro ao reativar e vincular:", err);
    mostrarMensagem("❌ Erro ao reativar e vincular usuário.");
  }
}

// ─── Prorrogar acesso lead ────────────────────────────────────────────────────
async function abrirModalProrrogarAcesso(leadId, nomeLead) {
  let modal = document.getElementById("modal-prorrogar-acesso");
  if (!modal) {
    modal = document.createElement("div");
    modal.id = "modal-prorrogar-acesso";
    modal.style.cssText = `display:none;position:fixed;inset:0;background:rgba(0,0,0,.5);
      z-index:9999;justify-content:center;align-items:center`;
    modal.innerHTML = `
      <div style="background:#fff;padding:24px;border-radius:10px;max-width:580px;
        width:90%;position:relative;box-shadow:0 4px 30px rgba(0,0,0,.2);max-height:80vh;
        overflow-y:auto">
        <button onclick="document.getElementById('modal-prorrogar-acesso').style.display='none'"
          style="position:absolute;top:10px;right:10px;background:none;border:none;
          font-size:18px;cursor:pointer">❌</button>
        <h3>⏰ Prorrogar acesso — <span id="prorrogar-lead-nome"></span></h3>
        <div style="display:flex;gap:10px;align-items:center;margin:14px 0 10px">
          <label style="font-size:13px;font-weight:600">Adicionar dias:</label>
          <select id="prorrogar-dias" style="padding:6px 10px;border-radius:6px;
            border:1px solid #ccc;font-size:13px">
            <option value="7">7 dias</option>
            <option value="15">15 dias</option>
            <option value="30" selected>30 dias</option>
            <option value="60">60 dias</option>
            <option value="0">Personalizado</option>
          </select>
          <input type="number" id="prorrogar-dias-custom" min="1" max="365"
            placeholder="Nº dias" style="display:none;width:80px;padding:6px;
            border-radius:6px;border:1px solid #ccc;font-size:13px">
          <label style="font-size:12px;display:flex;align-items:center;gap:4px">
            <input type="checkbox" id="prorrogar-zerar-acessos" checked>
            Zerar contagem de acessos
          </label>
        </div>
        <div id="lista-envios-lead" style="margin-top:8px"></div>
        <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:16px">
          <button onclick="document.getElementById('modal-prorrogar-acesso').style.display='none'"
            style="padding:8px 16px;border-radius:6px;border:1px solid #ccc;cursor:pointer">
            Cancelar
          </button>
          <button onclick="confirmarProrrogacao()"
            style="padding:8px 16px;background:#0891b2;color:#fff;border:none;
            border-radius:6px;cursor:pointer;font-weight:700">
            ⏰ Confirmar prorrogação
          </button>
        </div>
      </div>`;
    document.body.appendChild(modal);

    // Listener para campo personalizado
    document.getElementById("prorrogar-dias").addEventListener("change", function () {
      document.getElementById("prorrogar-dias-custom").style.display =
        this.value === "0" ? "inline-block" : "none";
    });
  }

  document.getElementById("prorrogar-lead-nome").textContent = nomeLead || "";
  document.getElementById("lista-envios-lead").innerHTML =
    "<p style='color:#999;font-size:13px'>Carregando envios...</p>";
  modal.style.display = "flex";

  // Buscar envios do lead
  const { data: envios, error } = await window.supabase
    .from("leads_envios")
    .select('id, newsletter_id, data_envio, expira_em, acessos_totais, sinalizacao_compartilhamento')
    .eq("lead_id", Number(leadId))
    .order("data_envio", { ascending: false });

  if (error || !envios?.length) {
    document.getElementById("lista-envios-lead").innerHTML =
      "<p style='color:#999;font-size:13px'>Nenhum envio encontrado para este lead.</p>";
    return;
  }

  // Buscar títulos das newsletters
  const nids = [...new Set(envios.map(e => e.newsletter_id))];
  const titulosMap = {};
  await Promise.all(nids.map(async nid => {
    try {
      const snap = await db.collection("newsletters").doc(nid).get();
      titulosMap[nid] = snap.exists
        ? `Edição ${snap.data().numero || "—"} — ${snap.data().titulo || ""}`
        : nid;
    } catch { titulosMap[nid] = nid; }
  }));

  document.getElementById("lista-envios-lead").innerHTML = `
    <table style="width:100%;border-collapse:collapse;font-size:12px">
      <thead>
        <tr style="background:#f8fafc">
          <th style="padding:8px;text-align:left;border-bottom:1px solid #e2e8f0">
            <input type="checkbox" id="chk-todos-envios"
              onchange="document.querySelectorAll('.chk-envio').forEach(c=>c.checked=this.checked)">
          </th>
          <th style="padding:8px;text-align:left;border-bottom:1px solid #e2e8f0">Newsletter</th>
          <th style="padding:8px;text-align:left;border-bottom:1px solid #e2e8f0">Enviado em</th>
          <th style="padding:8px;text-align:left;border-bottom:1px solid #e2e8f0">Expira em</th>
          <th style="padding:8px;text-align:center;border-bottom:1px solid #e2e8f0">Acessos</th>
          <th style="padding:8px;text-align:center;border-bottom:1px solid #e2e8f0">Compart.</th>
          <th style="padding:8px;text-align:left;border-bottom:1px solid #e2e8f0">Situação</th>
        </tr>
      </thead>
      <tbody>
        ${envios.map(e => {
    const expira = e.expira_em ? new Date(e.expira_em) : null;
    const expirado = expira && expira < new Date();
    const expiraFmt = expira ? expira.toLocaleString("pt-BR") : "—";
    const envioFmt = e.data_envio ? new Date(e.data_envio).toLocaleDateString("pt-BR") : "—";
    const situacao = !expira ? "—"
      : expirado ? `<span style="color:#e53e3e;font-weight:700">⛔ Expirado</span>`
        : `<span style="color:#22c55e;font-weight:700">✅ Ativo</span>`;
    return `
            <tr style="border-bottom:1px solid #f1f5f9">
              <td style="padding:8px">
                <input type="checkbox" class="chk-envio" value="${e.id}" checked>
              </td>
              <td style="padding:8px">${titulosMap[e.newsletter_id] || e.newsletter_id}</td>
              <td style="padding:8px">${envioFmt}</td>
              <td style="padding:8px">${expiraFmt}</td>
              <td style="padding:8px;text-align:center">${e.acessos_totais ?? 0}</td>
              <td style="padding:8px;text-align:center">
                ${e.sinalizacao_compartilhamento
        ? `<span title="Sinalizado por acesso excessivo" style="color:#e53e3e;font-weight:700">⚠️</span>`
        : `<span style="color:#94a3b8">—</span>`}
              </td>
              <td style="padding:8px">${situacao}</td>
            </tr>`;
  }).join("")}
      </tbody>
    </table>`;
}

async function confirmarProrrogacao() {
  const selecionados = [...document.querySelectorAll(".chk-envio:checked")]
    .map(c => Number(c.value));

  if (!selecionados.length)
    return mostrarMensagem("Selecione pelo menos um envio para prorrogar.");

  const diasSelect = document.getElementById("prorrogar-dias").value;
  const dias = diasSelect === "0"
    ? parseInt(document.getElementById("prorrogar-dias-custom").value || "0")
    : parseInt(diasSelect);

  if (!dias || dias < 1)
    return mostrarMensagem("Informe um número de dias válido.");

  const zerarAcessos = document.getElementById("prorrogar-zerar-acessos").checked;
  const novaExpiracao = new Date();
  novaExpiracao.setDate(novaExpiracao.getDate() + dias);

  const update = { expira_em: novaExpiracao.toISOString() };
  if (zerarAcessos) {
    update.acessos_totais = 0;
    update.sinalizacao_compartilhamento = false; // limpa flag junto com o contador
  }

  try {
    const { error } = await window.supabase
      .from("leads_envios")
      .update(update)
      .in("id", selecionados);

    if (error) throw error;

    mostrarMensagem(
      `✅ ${selecionados.length} envio(s) prorrogado(s) por ${dias} dias.\n` +
      `Nova expiração: ${novaExpiracao.toLocaleString("pt-BR")}`
    );
    document.getElementById("modal-prorrogar-acesso").style.display = "none";

  } catch (e) {
    mostrarMensagem("Erro ao prorrogar: " + e.message);
  }
}
