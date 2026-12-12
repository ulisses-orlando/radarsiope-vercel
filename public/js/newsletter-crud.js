/* ============================================================================
NEWSLETTERCRUD.JS — CRUD de Newsletters (extraído de main.js)
Responsável por TODA a lógica do modal de Newsletter:
• abrirModalNewsletter() (criar/editar edição — modal de 3 colunas)
• Índice de busca para o roteador do chat (Supabase) — _rsGerarIndiceBusca
• Quiz da edição (montarQuizTravado)
• Conteúdo semântico p/ "Pergunte ao Radar" (extrairTextoDosBlocos)
• Preview do HTML (montarHtmlNewsletterPreview)
• Validação de HTML de e-mail/app (validarNewsletter / validarHtmlEmail)
• Blocos da edição (adicionar/coletar/carregar blocos)
• Painel de avaliações da edição
• Controle manual de status (publicada / enviada e-mail / rascunho)
DEPENDÊNCIAS (carregadas antes deste arquivo no admin.html):
• firebase-init.js ................. expõe window.db (Firestore)
• exposeSupabaseAdmin.js ........... expõe window.supabase
• admin.html (inline) .............. openModal(), closeModal()
• js/functions.js .................. mostrarMensagem(), validarPlaceholders(),
                                     aplicarPlaceholders(), dateStringToLocalTimestamp(),
                                     gerarHtmlPlaceholdersExpandivel(), carregarNewsletters()
• js/subcollections.js ..............carregarNewsletters()
• main.js ........................ validarTemplate() usa validarHtmlEmail() deste arquivo
============================================================================ */

// ═══════════════════════════════════════════════════════════════════════
// HELPERS DE LAYOUT (cortinas + textareas expansíveis)
// ═══════════════════════════════════════════════════════════════════════

// Cria uma seção tipo "cortina" (colapsável) usando <details> nativo
function _criarSecaoCortina({ titulo, icone, corBorda = '#cbd5e1', corBg = '#f8fafc', corTexto = '#1e293b', aberto = false, children = [] }) {
  const details = document.createElement('details');
  details.open = !!aberto;
  details.style.cssText = `margin-top:14px;border:1.5px solid ${corBorda};border-radius:8px;background:${corBg};overflow:hidden`;

  const summary = document.createElement('summary');
  summary.style.cssText = `padding:10px 14px;cursor:pointer;font-weight:700;font-size:13px;color:${corTexto};display:flex;align-items:center;gap:6px;list-style:none;user-select:none`;
  summary.innerHTML = `<span style="font-size:15px">${icone}</span><span style="flex:1">${titulo}</span><span class="seta-cortina" style="font-size:11px;color:#94a3b8;transition:transform .2s">▼</span>`;
  details.appendChild(summary);

  details.addEventListener('toggle', () => {
    const seta = summary.querySelector('.seta-cortina');
    if (seta) seta.style.transform = details.open ? 'rotate(180deg)' : 'rotate(0)';
  });

  const corpo = document.createElement('div');
  corpo.style.cssText = 'padding:12px 14px;border-top:1px dashed ' + corBorda;
  children.forEach(c => corpo.appendChild(c));
  details.appendChild(corpo);

  return details;
}

// Cria textarea com altura inicial pequena e botão para ampliar/recolher
function _criarTextareaExpansivel({ id, fieldName, valor = '', placeholder = '' }) {
  const wrap = document.createElement('div');
  wrap.style.cssText = 'position:relative;margin-top:10px';

  const ta = document.createElement('textarea');
  ta.id = id;
  ta.dataset.fieldName = fieldName;
  ta.rows = 10;
  ta.value = valor;
  ta.placeholder = placeholder;
  ta.style.cssText = 'width:100%;min-height:220px;max-height:220px;font-family:monospace;font-size:13px;padding:10px;border:1.5px solid #e2e8f0;border-radius:6px;resize:none;transition:max-height .25s ease, min-height .25s ease;box-sizing:border-box';

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.innerHTML = '⤢ Ampliar';
  btn.style.cssText = 'position:absolute;top:6px;right:6px;padding:4px 10px;background:#0A3D62;color:#fff;border:none;border-radius:5px;font-size:11px;font-weight:700;cursor:pointer;box-shadow:0 2px 6px rgba(0,0,0,.15);z-index:2';

  let ampliado = false;
  btn.onclick = () => {
    ampliado = !ampliado;
    if (ampliado) {
      ta.style.maxHeight = '80vh';
      ta.style.minHeight = '70vh';
      btn.innerHTML = '⤡ Recolher';
    } else {
      ta.style.maxHeight = '220px';
      ta.style.minHeight = '220px';
      btn.innerHTML = '⤢ Ampliar';
    }
  };

  wrap.appendChild(ta);
  wrap.appendChild(btn);
  return wrap;
}

// ═══════════════════════════════════════════════════════════════════════
// ÍNDICE DE BUSCA PARA O ROTEADOR DO CHAT (Supabase)
// ═══════════════════════════════════════════════════════════════════════
function _rsExtrairTemas(texto) {
  const t = texto.toUpperCase();
  const temasConhecidos = [
    'FUNDEB', 'SIOPE', 'CAUC', 'CACS', 'SALÁRIO-EDUCAÇÃO', 'SALARIO-EDUCACAO',
    'MDE', 'PRECATÓRIO', 'RPC', 'VALOR ALUNO/ANO', '70%', '30%', '15%','IEI', '10%', '4%', 'VAAT', 'VAAF', 'VAAR',
    'FPM', 'ICMS', 'IPVA', 'ISS', 'TRANSFERÊNCIAS CONSTITUCIONAIS', 'TRANSFERENCIAS CONSTITUCIONAIS',
    'CERTIDÃO', 'PRESTAÇÃO DE CONTAS', 'TRANSPARÊNCIA', 'PNE', 'IDEB',
    'PROFESSOR', 'MAGISTÉRIO', 'AVALIAÇÃO', 'CONSELHO', 'CENSO ESCOLAR'
  ];
  return temasConhecidos.filter(tema => t.includes(tema));
}

function _rsExtrairMunicipios(texto) {
  const municipios = [];
  const regex = /(?:município|municípios|cidade|prefeitura)\s+(?:de|do|da)\s+([A-ZÁÉÍÓÚÂÊÎÔÛÃÕÇ][a-záéíóúâêîôûãõç\s]+?)(?=[.,;]|\s+de\s|\s+para\s|\s+e\s)/gi;
  let match;
  while ((match = regex.exec(texto)) !== null) {
    municipios.push(match[1].trim());
  }
  return [...new Set(municipios)].slice(0, 10);
}

function _rsGerarIndiceBusca(payload) {
  const div = document.createElement('div');
  const textoBlocos = (payload.blocos || [])
    .filter(b => b.destino !== 'email')
    .map(b => {
      div.innerHTML = b.html || '';
      div.querySelectorAll('style,script').forEach(el => el.remove());
      const txt = (div.textContent || '').replace(/\s{2,}/g, ' ').trim();
      return b.titulo ? `[${b.titulo}] ${txt}` : txt;
    })
    .join('\n')
    .toUpperCase();

  const bullets = Array.isArray(payload.resumo_bullets) ? payload.resumo_bullets.join(' ') : '';
  const faqPerguntas = (payload.faq || []).map(f => f.pergunta || '').join(' ');
  const keywords = [
    payload.titulo || '',
    bullets,
    faqPerguntas,
  ].join(' ').toLowerCase().slice(0, 2000);

  const textoCombinado = textoBlocos + '\n' + keywords.toUpperCase();

  const resumoCurto = [
    `Edição ${payload.numero || payload.edicao || '?'}: ${payload.titulo || 'Sem título'}.`,
    `Temas: ${_rsExtrairTemas(textoCombinado).join(', ') || 'não identificados'}.`,
    `Destaques: ${(payload.resumo_bullets || []).slice(0, 3).join('; ')}`,
  ].join(' ').slice(0, 800);

  return {
    newsletter_id: null,
    numero: String(payload.numero || payload.edicao || ''),
    edicao: String(payload.edicao || ''),
    titulo: payload.titulo || '',
    tipo: payload.tipo || '',
    enviada: !!payload.enviada,
    formato: payload.formato || 'regular',
    data_publicacao: payload.data_publicacao?.toDate?.()?.toISOString() || null,
    temas: _rsExtrairTemas(textoCombinado),
    municipios_citados: _rsExtrairMunicipios(textoCombinado),
    keywords,
    resumo_curto: resumoCurto,
    atualizado_em: new Date().toISOString(),
  };
}

// Quiz já respondido: estrutura, gabarito, ordem, nº de alternativas, nota mínima
// e tentativas vêm do BANCO. Da tela só entram: explicação, correções de texto
// (enunciado/alternativas) e "visível p/ leads".
function montarQuizTravado(quizBanco, container) {
  const itensTela = new Map();
  container?.querySelectorAll(':scope > div').forEach(item => {
    if (item.dataset.qid) itensTela.set(item.dataset.qid, item);
  });

  const perguntas = quizBanco.perguntas.map(q => {
    const item = itensTela.get(q.id);
    if (!item) return q;
    const texto = item.querySelector('.quiz-pergunta-texto')?.value?.trim();
    const alts = Array.from(item.querySelectorAll('.quiz-alternativa')).map(i => i.value.trim());
    const expl = item.querySelector('.quiz-explicacao')?.value?.trim();
    return {
      ...q,
      pergunta: texto || q.pergunta,
      alternativas: (q.alternativas || []).map((a, i) => alts[i] || a),
      explicacao: expl ?? q.explicacao ?? ''
    };
  });

  return {
    ...quizBanco,
    visivel_leads: document.getElementById('quiz-visivel-leads')?.checked || false,
    perguntas
  };
}

// ═══════════════════════════════════════════════════════════════════════
// GERAÇÃO DE CONTEÚDO SEMÂNTICO (para o "Pergunte ao Radar")
// ═══════════════════════════════════════════════════════════════════════
function extrairTextoDosBlocos(blocos) {
  const div = document.createElement('div');
  return (blocos || [])
    .filter(b => b.destino !== 'email')
    .map(b => {
      div.innerHTML = b.html || '';
      const texto = div.textContent.trim();
      return b.titulo ? `[${b.titulo}]\n${texto}` : texto;
    })
    .filter(t => t.length > 20)
    .join('\n\n')
    .slice(0, 30000);
}

/* ======================
   MODAL NEWSLETTERS
====================== */
async function abrirModalNewsletter(docId = null, isEdit = false) {
  const title = document.getElementById('modal-newsletter-title');
  title.innerText = isEdit ? 'Editar Newsletter' : 'Nova Newsletter';

  // ✅ Esconde o botão "Salvar" original do footer (agora ele vive no topo da col3)
  const saveBtnOriginal = document.getElementById("modal-newsletter-save");
  if (saveBtnOriginal) saveBtnOriginal.style.display = "none";

  const body = document.getElementById('modal-newsletter-body');
  body.innerHTML = '';

  let data = {};
  if (isEdit && docId) {
    const snap = await db.collection('newsletters').doc(docId).get();
    data = snap.exists ? snap.data() : {};
  }

  // -----------------------------
  // GRID PRINCIPAL (3 colunas)
  // -----------------------------
  const grid = document.createElement('div');
  grid.className = "newsletter-grid";
  grid.style.cssText = 'display:grid;grid-template-columns:1fr 1fr 1fr;gap:16px;align-items:start';
  body.appendChild(grid);

  const col1 = document.createElement('div');
  const col2 = document.createElement('div');
  const col3 = document.createElement('div');
  col3.style.cssText = 'position:relative';

  grid.appendChild(col1);
  grid.appendChild(col2);
  grid.appendChild(col3);

  // ═══════════════════════════════════════════════════════════
  // COLUNA 1 — CAMPOS INICIAIS (FAQ e Quiz em cortinas)
  // ═══════════════════════════════════════════════════════════

  const dateWrap = document.createElement('div');
  dateWrap.style.marginTop = '10px';
  const dateLabel = document.createElement('label');
  dateLabel.innerText = 'Data de Publicação';
  const dateInput = document.createElement('input');
  dateInput.type = 'date';
  dateInput.id = 'data_publicacao';
  dateInput.style.width = '100%';
  dateInput.dataset.fieldName = 'data_publicacao';
  dateInput.value = data.data_publicacao ? data.data_publicacao.toDate().toISOString().split('T')[0] : '';
  dateWrap.appendChild(dateLabel);
  dateWrap.appendChild(dateInput);
  col1.appendChild(dateWrap);

  col1.appendChild(generateTextField('edicao', data.edicao));
  col1.appendChild(generateTextField('titulo', data.titulo));

  const resumoLabel = document.createElement('label');
  resumoLabel.innerText = 'Resumo';
  resumoLabel.style.display = 'block';
  resumoLabel.style.fontWeight = '600';
  resumoLabel.style.marginBottom = '0.25em';
  col1.appendChild(resumoLabel);

  const resumoField = document.createElement('textarea');
  resumoField.rows = 3;
  resumoField.style.width = "100%";
  resumoField.style.marginTop = "10px";
  resumoField.dataset.fieldName = "resumo";
  resumoField.placeholder = "Resumo curto (máx. 200 caracteres)";
  resumoField.value = data.resumo || "";
  col1.appendChild(resumoField);

  const imagemField = generateTextField(
    'URL da imagem',
    data.imagem_url || '',
    'URL da imagem destacada (para carrossel)'
  );
  col1.appendChild(imagemField);

  const previewImg = document.createElement('img');
  previewImg.id = "preview-imagem-newsletter";
  previewImg.src = data.imagem_url || '';
  previewImg.style.maxWidth = "100%";
  previewImg.style.marginTop = "10px";
  previewImg.style.border = "1px solid #ccc";
  previewImg.style.borderRadius = "4px";
  previewImg.style.display = data.imagem_url ? "block" : "none";
  col1.appendChild(previewImg);

  imagemField.oninput = () => {
    const url = imagemField.value.trim();
    if (url) {
      previewImg.src = url;
      previewImg.style.display = "block";
    } else {
      previewImg.style.display = "none";
    }
  };

  const sepWebApp = document.createElement('div');
  sepWebApp.style.cssText = `margin: 20px 0 12px; padding: 10px 12px; background: #EBF5FB; border-left: 4px solid #0A3D62; border-radius: 0 6px 6px 0; font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: .5px; color: #0A3D62;`;
  sepWebApp.textContent = '📡 Campos do Web App (verNewsletterComToken)';
  col1.appendChild(sepWebApp);

  // Container flex para Número + Nível na mesma linha
  const numeroNivelWrap = document.createElement('div');
  numeroNivelWrap.className = 'field';
  numeroNivelWrap.style.cssText = 'margin-top:10px;display:flex;gap:12px;align-items:flex-start';

  // Coluna do Número
  const colNumero = document.createElement('div');
  colNumero.style.cssText = 'flex:2';
  colNumero.innerHTML = `
    <label style="font-weight:600;display:block;margin-bottom:4px">
      Número da edição
      <span style="font-weight:400;color:#888;font-size:11px"> — usado na URL /edicao/001</span>
    </label>
    <input type="text" data-field-name="numero" value="${data.numero || ''}"
          placeholder="Ex: 001"
          style="width:100%;font-family:monospace;letter-spacing:1px;padding:6px 8px;border:1.5px solid #e2e8f0;border-radius:6px;box-sizing:border-box">
  `;

  // Coluna do Nível (1 a 10)
  const colNivel = document.createElement('div');
  colNivel.style.cssText = 'flex:1';
  colNivel.innerHTML = `
    <label style="font-weight:600;display:block;margin-bottom:4px">
      Nível
      <span style="font-weight:400;color:#888;font-size:11px"> — 1 a 10</span>
    </label>
    <input type="number" data-field-name="nivel" min="1" max="10" step="1"
          value="${data.nivel ?? ''}" placeholder="1-10"
          style="width:100%;font-family:monospace;font-size:14px;padding:6px 8px;
                  border:1.5px solid #e2e8f0;border-radius:6px;box-sizing:border-box;
                  text-align:center;letter-spacing:1px">
  `;

  numeroNivelWrap.appendChild(colNumero);
  numeroNivelWrap.appendChild(colNivel);
  col1.appendChild(numeroNivelWrap);

  const formatoWrap = document.createElement('div');
  formatoWrap.className = 'field';
  formatoWrap.style.marginTop = '10px';
  formatoWrap.innerHTML = `<label style="font-weight:600">Formato da edição <span style="font-weight:400;color:#888;font-size:11px"> — Regular: entra no drip semanal · Extra: liberada imediatamente para todos </span> </label> <select data-field-name="formato" style="width:100%;margin-top:4px"> <option value="regular" ${(data.formato || 'regular') === 'regular' ? 'selected' : ''}>📅 Regular — drip semanal</option> <option value="extra" ${data.formato === 'extra' ? 'selected' : ''}>⚡ Extra — liberação imediata</option> </select>`;
  col1.appendChild(formatoWrap);

  const bulletsWrap = document.createElement('div');
  bulletsWrap.className = 'field';
  bulletsWrap.style.marginTop = '14px';
  const bulletsLabel = document.createElement('label');
  bulletsLabel.style.fontWeight = '600';
  bulletsLabel.innerHTML = `Pontos-chave (Modo Rápido) <span style="font-weight:400;color:#888;font-size:11px"> — um por linha</span>`;
  bulletsWrap.appendChild(bulletsLabel);
  const bulletsHelp = document.createElement('p');
  bulletsHelp.style.cssText = 'font-size:11px;color:#888;margin:3px 0 5px';
  bulletsHelp.textContent = 'Leads veem apenas os 2 primeiros. Assinantes veem todos.';
  bulletsWrap.appendChild(bulletsHelp);
  const bulletsTA = document.createElement('textarea');
  bulletsTA.rows = 6;
  bulletsTA.style.width = '100%';
  bulletsTA.style.fontFamily = 'system-ui, sans-serif';
  bulletsTA.style.fontSize = '13px';
  bulletsTA.id = 'campo-resumo-bullets';
  bulletsTA.placeholder = 'Ponto 1: ...\nPonto 2: ...\nPonto 3: ...';
  bulletsTA.value = Array.isArray(data.resumo_bullets) ? data.resumo_bullets.join('\n') : (data.resumo_bullets || '');
  bulletsWrap.appendChild(bulletsTA);
  const bulletsCount = document.createElement('div');
  bulletsCount.style.cssText = 'font-size:11px;color:#888;margin-top:3px;text-align:right';
  const atualizarContadorBullets = () => {
    const linhas = bulletsTA.value.split('\n').filter(l => l.trim());
    bulletsCount.textContent = `${linhas.length} ponto(s)`;
  };
  bulletsTA.addEventListener('input', atualizarContadorBullets);
  atualizarContadorBullets();
  bulletsWrap.appendChild(bulletsCount);
  col1.appendChild(bulletsWrap);

  const midiaLabel = document.createElement('div');
  midiaLabel.style.cssText = 'font-weight:600;margin:16px 0 8px;font-size:13px';
  midiaLabel.textContent = '🎧 URLs de Mídia';
  col1.appendChild(midiaLabel);

  const audioWrap = document.createElement('div');
  audioWrap.className = 'field';
  audioWrap.innerHTML = `<label>URL do Podcast (áudio) <span style="font-weight:400;color:#888;font-size:11px"> — Essence+</span> </label> <div style="display:flex;gap:6px;align-items:center"> <input type="url" data-field-name="audio_url" value="${data.audio_url || ''}" placeholder="https://app.radarsiope.com.br/media/podcasts/edicao-XXX.mp3" style="flex:1"> <button type="button" title="Gerar URL padrão" style="padding:6px 10px;border-radius:6px;border:1px solid #ccc;background:#f5f5f5;cursor:pointer;font-size:12px;white-space:nowrap" onclick="(function(){ const num = document.querySelector('[data-field-name=numero]')?.value || 'XXX'; const n = String(num).padStart(3,'0'); const el = this.closest('.field').querySelector('input'); el.value = 'https://app.radarsiope.com.br/media/podcasts/edicao-' + n + '.mp3'; el.dispatchEvent(new Event('input')); }).call(this)">📎 Gerar</button> </div>`;
  col1.appendChild(audioWrap);

  const videoWrap = document.createElement('div');
  videoWrap.className = 'field';
  videoWrap.innerHTML = `<label>URL do Vídeo <span style="font-weight:400;color:#888;font-size:11px"> — Profissional+</span> </label> <input type="url" data-field-name="video_url" value="${data.video_url || ''}" placeholder="https://youtube.com/watch?v=... ou https://youtu.be/...">`;
  col1.appendChild(videoWrap);

  const infoWrap = document.createElement('div');
  infoWrap.className = 'field';
  infoWrap.innerHTML = `<label>URL do Infográfico <span style="font-weight:400;color:#888;font-size:11px"> — Profissional+</span> </label> <div style="display:flex;gap:6px;align-items:center"> <input type="url" data-field-name="infografico_url" value="${data.infografico_url || ''}" placeholder="https://app.radarsiope.com.br/media/infograficos/edicao-XXX.png" style="flex:1"> <button type="button" title="Gerar URL padrão" style="padding:6px 10px;border-radius:6px;border:1px solid #ccc;background:#f5f5f5;cursor:pointer;font-size:12px;white-space:nowrap" onclick="(function(){ const num = document.querySelector('[data-field-name=numero]')?.value || 'XXX'; const n = String(num).padStart(3,'0'); const el = this.closest('.field').querySelector('input'); el.value = 'https://app.radarsiope.com.br/media/infograficos/edicao-' + n + '.png'; el.dispatchEvent(new Event('input')); }).call(this)">📎 Gerar</button> </div>`;
  col1.appendChild(infoWrap);

  // ── FAQ (em cortina) ────────────────────────────────────────────────
  const faqSection = document.createElement('div');
  const faqLabel = document.createElement('div');
  faqLabel.style.cssText = 'font-weight:600;font-size:13px;margin-bottom:6px';
  faqLabel.innerHTML = `❓ FAQ <span style="font-weight:400;color:#888;font-size:11px"> — Leads veem apenas a 1ª pergunta</span>`;
  faqSection.appendChild(faqLabel);

  const faqContainer = document.createElement('div');
  faqContainer.id = 'faq-editor-container';
  faqContainer.style.cssText = 'display:flex;flex-direction:column;gap:8px';
  faqSection.appendChild(faqContainer);

  const btnAddFaq = document.createElement('button');
  btnAddFaq.type = 'button';
  btnAddFaq.innerText = '➕ Adicionar pergunta';
  btnAddFaq.style.cssText = 'margin-top:8px;padding:6px 12px;background:#0A3D62;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:12px';
  faqSection.appendChild(btnAddFaq);

  const faqInicial = Array.isArray(data.faq) ? data.faq : [];
  function renderFaqItem(pergunta = '', resposta = '') {
    const item = document.createElement('div');
    item.className = 'faq-editor-item';
    item.style.cssText = `border:1px solid #dde1e9;border-radius:8px;padding:10px; background:#f9fafb;position:relative`;
    item.innerHTML = `<button type="button" title="Remover" style="position:absolute;top:6px;right:8px;background:none;border:none; color:#dc2626;cursor:pointer;font-size:16px;line-height:1" onclick="this.closest('.faq-editor-item').remove()">×</button> <div style="margin-bottom:6px"> <label style="font-size:11px;font-weight:600;color:#666;display:block;margin-bottom:3px">PERGUNTA</label> <input type="text" class="faq-pergunta" style="width:100%;padding:7px 10px;border:1.5px solid #dde1e9;border-radius:6px;font-size:13px" value="${pergunta.replace(/"/g, '&quot;')}" placeholder="Qual é a pergunta?"> </div> <div> <label style="font-size:11px;font-weight:600;color:#666;display:block;margin-bottom:3px">RESPOSTA</label> <textarea class="faq-resposta" rows="2" style="width:100%;padding:7px 10px;border:1.5px solid #dde1e9;border-radius:6px;font-size:13px;resize:vertical" placeholder="Resposta...">${resposta}</textarea> </div>`;
    faqContainer.appendChild(item);
  }
  faqInicial.forEach(item => renderFaqItem(item.pergunta, item.resposta));
  btnAddFaq.onclick = () => renderFaqItem();

  const cortinaFaq = _criarSecaoCortina({
    titulo: 'FAQ da edição',
    icone: '❓',
    corBorda: '#cbd5e1',
    corBg: '#f8fafc',
    children: [faqSection]
  });
  col1.appendChild(cortinaFaq);

  // ── QUIZ (em cortina) ───────────────────────────────────────────────
  const quizTravado = data.quiz?.tem_respostas === true;
  const quizSection = document.createElement('div');

  quizSection.innerHTML = `
    <div style="font-size:12px;color:#6b7280;margin-bottom:10px;line-height:1.5">
      Adicione perguntas para testar o conhecimento dos assinantes sobre esta edição.
    </div>
    <div style="display:flex;gap:8px;margin-bottom:8px;flex-wrap:wrap">
      <label style="font-size:12px;display:flex;align-items:center;gap:4px">
        <input type="number" id="quiz-tentativas-max" min="1" max="10" value="${data.quiz?.tentativas_max || 3}" ${quizTravado ? 'disabled' : ''} style="width:50px;padding:4px;border:1px solid #ddd;border-radius:4px;font-size:12px"> Tentativas máx.
      </label>
      <label style="font-size:12px;display:flex;align-items:center;gap:4px">
        <input type="number" id="quiz-pontuacao-minima" min="0" max="100" value="${data.quiz?.pontuacao_minima || 70}" ${quizTravado ? 'disabled' : ''} style="width:50px;padding:4px;border:1px solid #ddd;border-radius:4px;font-size:12px"> % Aprovação
      </label>
      <label style="font-size:12px;display:flex;align-items:center;gap:4px;margin-left:auto">
        <input type="checkbox" id="quiz-visivel-leads" ${data.quiz?.visivel_leads ? 'checked' : ''} style="width:14px;height:14px"> Visível p/ leads
      </label>
    </div>
    ${quizTravado ? `
      <div style="margin-bottom:10px;padding:10px 12px;background:#fef3c7;border:1px solid #f59e0b;border-radius:6px;font-size:12px;color:#92400e;line-height:1.5">
        🔒 <strong>Este quiz já foi respondido por assinantes.</strong> Gabarito, ordem e quantidade de perguntas, nota mínima e tentativas estão travados. Você pode corrigir erros de digitação, editar as explicações e alterar "Visível p/ leads".
      </div>
    ` : ''}
    <div id="quiz-perguntas-container" style="display:flex;flex-direction:column;gap:8px"></div>
    <div style="display:flex;gap:8px;margin-top:10px">
      <button type="button" id="quiz-add-pergunta" ${quizTravado ? 'disabled' : ''} style="flex:1;padding:6px 12px;background:#8b5cf6;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:12px"> ➕ Adicionar Pergunta </button>
      <button type="button" id="quiz-import-json" ${quizTravado ? 'disabled' : ''} style="flex:1;padding:6px 12px;background:#059669;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:12px"> 📥 Importar JSON </button>
    </div>
  `;

  function escAttrQuiz(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function renderQuizPergunta(pergunta = {}) {
    const container = document.getElementById('quiz-perguntas-container');
    if (!container) {
      console.warn('[Quiz] Container #quiz-perguntas-container não encontrado!');
      return;
    }
    const texto = pergunta.pergunta || pergunta.enunciado || pergunta.question || '';
    const item = document.createElement('div');
    item.style.cssText = 'border:1px solid #ddd;border-radius:6px;padding:10px;background:#fff;position:relative';
    item.dataset.qid = pergunta.id || '';
    const grupoCorreta = `quiz-correta-${Date.now()}-${Math.random()}`;

    item.innerHTML = `
      <button type="button" title="Remover" style="position:absolute;top:6px;right:8px;background:none;border:none;color:#dc2626;cursor:pointer;font-size:16px"
              onclick="this.closest('div[style]').remove()">×</button>
      <div style="margin-bottom:6px">
        <label style="font-size:11px;font-weight:600;color:#666;display:block;margin-bottom:3px">PERGUNTA</label>
        <input type="text" class="quiz-pergunta-texto" value="${escAttrQuiz(texto)}" 
              style="width:100%;padding:6px;border:1px solid #ddd;border-radius:4px;font-size:13px" 
              placeholder="Digite a pergunta...">
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:6px">
        ${['A', 'B', 'C', 'D'].map((letra, idx) => `
          <div>
            <label style="font-size:10px;color:#888">${letra}</label>
            <input type="text" class="quiz-alternativa" data-idx="${idx}" value="${escAttrQuiz(pergunta.alternativas?.[idx])}" 
                  style="width:100%;padding:5px;border:1px solid #ddd;border-radius:4px;font-size:12px" 
                  placeholder="Alternativa ${letra}">
          </div>
        `).join('')}
      </div>
      <div style="display:flex;gap:8px;align-items:center">
        ${[0, 1, 2, 3].map(idx => `
          <label style="font-size:11px;display:flex;align-items:center;gap:4px">
            <input type="radio" name="${grupoCorreta}" class="quiz-correta" value="${idx}"
                  ${(pergunta.correta ?? -1) === idx ? 'checked' : ''}>
            ${['A', 'B', 'C', 'D'][idx]}
          </label>
        `).join('')}
      </div>
      <div style="margin-top:6px">
        <label style="font-size:11px;font-weight:600;color:#666;display:block;margin-bottom:3px">EXPLICAÇÃO (feedback)</label>
        <textarea class="quiz-explicacao" rows="2" style="width:100%;padding:6px;border:1px solid #ddd;border-radius:4px;font-size:12px;resize:vertical"
                  placeholder="Por que a alternativa correta está certa?">${escAttrQuiz(pergunta.explicacao)}</textarea>
      </div>
    `;

    if (quizTravado) {
      item.querySelector('button[title="Remover"]')?.remove();
      item.querySelectorAll('.quiz-correta').forEach(r => { r.disabled = true; });
    }
    container.appendChild(item);
  }

  const cortinaQuiz = _criarSecaoCortina({
    titulo: 'Quiz da edição',
    icone: '🧩',
    corBorda: '#a78bfa',
    corBg: '#faf5ff',
    children: [quizSection]
  });
  col1.appendChild(cortinaQuiz);

  // Listeners do quiz (precisam ser registrados APÓS o cortinaQuiz estar no DOM)
  setTimeout(() => {
    document.getElementById('quiz-add-pergunta')?.addEventListener('click', () => {
      renderQuizPergunta({});
    });
    document.getElementById('quiz-import-json')?.addEventListener('click', async () => {
      const jsonStr = prompt('Cole aqui o JSON do Quiz gerado pelo NotebookLM.');
      if (!jsonStr) return;
      try {
        const quizData = JSON.parse(jsonStr);
        if (quizData.tentativas_max !== undefined) document.getElementById('quiz-tentativas-max').value = quizData.tentativas_max;
        if (quizData.pontuacao_minima !== undefined) document.getElementById('quiz-pontuacao-minima').value = quizData.pontuacao_minima;
        if (quizData.visivel_leads !== undefined) document.getElementById('quiz-visivel-leads').checked = !!quizData.visivel_leads;
        const container = document.getElementById('quiz-perguntas-container');
        if (container) container.innerHTML = '';
        if (Array.isArray(quizData.perguntas)) {
          quizData.perguntas.forEach(p => renderQuizPergunta(p));
          alert('✅ Quiz importado com sucesso!');
        }
      } catch (e) {
        alert('❌ Erro ao processar JSON: ' + e.message);
      }
    });
    const perguntasSalvas = data.quiz?.perguntas || [];
    if (Array.isArray(perguntasSalvas) && perguntasSalvas.length > 0) {
      perguntasSalvas.forEach(p => renderQuizPergunta(p));
    }
  }, 0);

  // ── MAPA MENTAL ─────────────────────────────────────────────────────
  const mapaMentalSection = document.createElement('div');
  mapaMentalSection.style.cssText = 'margin-top:18px;padding:14px;border:1.5px solid #0d9488;border-radius:8px;background:#f0fdfa';
  mapaMentalSection.innerHTML = `<div style="font-weight:600;font-size:13px;color:#0f766e;margin-bottom:8px;display:flex;align-items:center;gap:6px"> 🗺️ Mapa Mental da Edição <span style="font-size:11px;color:#888;font-weight:400">— Gerado via NotebookLM</span> </div> <div style="font-size:12px;color:#6b7280;margin-bottom:10px;line-height:1.5"> Cole o JSON gerado pelo NotebookLM. Use o botão "Validar" antes de salvar. </div> <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px"> <label style="display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer"> <input type="checkbox" id="mm-ativo" ${data.mapa_mental?.ativo ? 'checked' : ''} style="width:14px;height:14px"> Ativo (visível no app) </label> </div> <textarea id="mm-json-input" rows="8" style="width:100%;padding:8px;border:1.5px solid #99f6e4;border-radius:6px; font-family:monospace;font-size:11px;resize:vertical;background:#fff; color:#134e4a;line-height:1.5" placeholder='{"titulo":"...","raiz":{"id":"root","texto":"...","filhos":[...]}}' spellcheck="false">${data.mapa_mental?.raiz ? JSON.stringify(data.mapa_mental, null, 2) : ''}</textarea> <div style="display:flex;gap:8px;margin-top:8px"> <button type="button" id="mm-btn-validar" style="flex:1;padding:7px 12px;background:#0d9488;color:#fff;border:none; border-radius:6px;cursor:pointer;font-size:12px;font-weight:600"> ✅ Validar JSON </button> <button type="button" id="mm-btn-limpar" style="padding:7px 12px;background:#f1f5f9;color:#64748b;border:1px solid #e2e8f0; border-radius:6px;cursor:pointer;font-size:12px"> 🗑️ Limpar </button> </div> <div id="mm-status" style="margin-top:8px;font-size:12px;min-height:18px"></div>`;
  col1.appendChild(mapaMentalSection);

  //-----------------------------------------------------------------
  function _rsTemplateEmailFallback() {
    return [
      '<!DOCTYPE html>',
      '<html lang="pt-BR" xmlns="http://www.w3.org/1999/xhtml">',
      '<head>',
      '  <meta charset="UTF-8">',
      '  <meta name="viewport" content="width=device-width, initial-scale=1.0">',
      '  <meta http-equiv="X-UA-Compatible" content="IE=edge">',
      '  <meta name="x-apple-disable-message-reformatting">',
      '  <meta name="format-detection" content="telephone=no,address=no,email=no,date=no,url=no">',
      '  <title>Radar SIOPE</title>',
      '  <!--[if mso]>',
      '  <noscript>',
      '    <xml>',
      '      <o:OfficeDocumentSettings>',
      '        <o:PixelsPerInch>96</o:PixelsPerInch>',
      '      </o:OfficeDocumentSettings>',
      '    </xml>',
      '  </noscript>',
      '  <![endif]-->',
      '  <style>',
      '    /* Reset básico — necessário para alguns clientes */',
      '    body, table, td, a { -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }',
      '    table, td { mso-table-lspace: 0pt; mso-table-rspace: 0pt; }',
      '    img { -ms-interpolation-mode: bicubic; border: 0; height: auto; line-height: 100%; outline: none; text-decoration: none; }',
      '    body { margin: 0 !important; padding: 0 !important; width: 100% !important; }',
      '    /* Links */',
      '    a { color: #0284c7; text-decoration: none; }',
      '    a:hover { text-decoration: underline; }',
      '    /* Responsivo */',
      '    @media only screen and (max-width: 600px) {',
      '      .email-container { width: 100% !important; }',
      '      .fluid { width: 100% !important; max-width: 100% !important; }',
      '      .stack-column, .stack-column-center { display: block !important; width: 100% !important; }',
      '      .centro-mobile { text-align: center !important; }',
      '      .padding-mobile { padding: 20px 16px !important; }',
      '      .btn-mobile { width: 90% !important; }',
      '      .logo-mobile { height: 36px !important; }',
      '      .titulo-mobile { font-size: 20px !important; line-height: 1.4 !important; }',
      '      .bloco-detalhe-mobile { padding: 16px !important; }',
      '    }',
      '  </style>',
      '</head>',
      '<body style="margin:0;padding:0;background-color:#e8edf2;word-break:break-word;">',
      '  <!-- Texto de pré-header (aparece no preview do inbox) -->',
      '  <div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;color:#e8edf2;line-height:1px;">',
      '    Olá, {{nome}} — sua edição do Radar SIOPE está disponível. Acesse agora a análise completa.',
      '    &nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;',
      '  </div>',
      '  <!-- ══════════════════════════════════════════════════════',
      '       WRAPPER EXTERNO',
      '  ══════════════════════════════════════════════════════ -->',
      '  <table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%"',
      '         style="background-color:#e8edf2;">',
      '    <tr>',
      '      <td align="center" style="padding: 28px 12px;">',
      '        <!-- ── Contêiner principal 600px ── -->',
      '        <table role="presentation" class="email-container" cellspacing="0" cellpadding="0" border="0"',
      '               width="600" style="margin:0 auto;">',
      '          <!-- ════════════════════════════════════════',
      '               HEADER — fundo azul com logo',
      '          ════════════════════════════════════════ -->',
      '          <tr>',
      '            <td style="background: linear-gradient(135deg, #0A3D62 0%, #1A5276 60%, #0e4d7a 100%);',
      '                        border-radius: 12px 12px 0 0;',
      '                        padding: 0;">',
      '              <!-- Faixa superior com logo e nome -->',
      '              <table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%">',
      '                <tr>',
      '                  <td style="padding: 28px 32px 20px;" class="padding-mobile">',
      '                    <table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%">',
      '                      <tr>',
      '                        <!-- Logo -->',
      '                        <td width="52" valign="middle" style="padding-right: 14px;">',
      '                          <img src="https://app.radarsiope.com.br/icons/icon-192x192.png"',
      '                               width="48" height="48"',
      '                               alt="Radar SIOPE"',
      '                               class="logo-mobile"',
      '                               style="display:block;border-radius:10px;border:2px solid rgba(255,255,255,0.15);">',
      '                        </td>',
      '                        <!-- Nome e tagline -->',
      '                        <td valign="middle">',
      '                          <div style="font-family:\'Helvetica Neue\',Helvetica,Arial,sans-serif;',
      '                                      font-size:20px;font-weight:800;color:#ffffff;',
      '                                      letter-spacing:-0.3px;line-height:1.2;">',
      '                            Radar SIOPE',
      '                          </div>',
      '                          <div style="font-family:\'Helvetica Neue\',Helvetica,Arial,sans-serif;',
      '                                      font-size:11px;color:rgba(255,255,255,0.6);',
      '                                      letter-spacing:1px;text-transform:uppercase;margin-top:2px;">',
      '                            Guia Digital — FUNDEB e SIOPE',
      '                          </div>',
      '                        </td>',
      '                        <!-- Badge "Nova edição" -->',
      '                        <td align="right" valign="middle">',
      '                          <span style="display:inline-block;background:rgba(255,255,255,0.15);',
      '                                       color:#93c5fd;font-family:\'Helvetica Neue\',Helvetica,Arial,sans-serif;',
      '                                       font-size:10px;font-weight:700;letter-spacing:1.2px;',
      '                                       text-transform:uppercase;padding:5px 12px;',
      '                                       border-radius:20px;border:1px solid rgba(147,197,253,0.3);">',
      '                            📡 Nova edição',
      '                          </span>',
      '                        </td>',
      '                      </tr>',
      '                    </table>',
      '                  </td>',
      '                </tr>',
      '                <!-- Divisor decorativo -->',
      '                <tr>',
      '                  <td style="padding: 0 32px;" class="padding-mobile">',
      '                    <div style="height:1px;background:linear-gradient(to right,',
      '                                rgba(255,255,255,0),rgba(255,255,255,0.2),rgba(255,255,255,0));"></div>',
      '                  </td>',
      '                </tr>',
      '                <!-- Saudação + título da edição -->',
      '                <tr>',
      '                  <td style="padding: 20px 32px 32px;" class="padding-mobile">',
      '                    <p style="font-family:\'Helvetica Neue\',Helvetica,Arial,sans-serif;',
      '                               font-size:14px;color:rgba(255,255,255,0.75);margin:0 0 10px;">',
      '                      Olá, <strong style="color:#ffffff;">{{nome}}</strong> 👋',
      '                    </p>',
      '                    <h1 class="titulo-mobile"',
      '                        style="font-family:\'Helvetica Neue\',Helvetica,Arial,sans-serif;',
      '                               font-size:24px;font-weight:800;color:#ffffff;',
      '                               margin:0 0 10px;line-height:1.35;letter-spacing:-0.3px;">',
      '                      {{titulo}}',
      '                    </h1>',
      '                    <p style="font-family:\'Helvetica Neue\',Helvetica,Arial,sans-serif;',
      '                               font-size:13px;color:rgba(255,255,255,0.55);margin:0;">',
      '                      Edição {{edicao}} &nbsp;·&nbsp; {{data_publicacao}}',
      '                    </p>',
      '                  </td>',
      '                </tr>',
      '              </table>',
      '            </td>',
      '          </tr>',
      '          <!-- ════════════════════════════════════════',
      '               CORPO — fundo branco',
      '          ════════════════════════════════════════ -->',
      '          <tr>',
      '            <td style="background-color:#ffffff;padding:0;">',
      '              <!-- ── BLOCOS DE CONTEÚDO ── -->',
      '              <table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%">',
      '                <tr>',
      '                  <td style="padding: 32px 32px 8px;" class="padding-mobile">',
      '                    {{blocos}}',
      '                  </td>',
      '                </tr>',
      '              </table>',
      '            </td>',
      '          </tr>',
      '          <!-- ════════════════════════════════════════',
      '               CTA — botão de acesso ao app',
      '          ════════════════════════════════════════ -->',
      '          <tr>',
      '            <td style="background-color:#ffffff;padding:0;">',
      '              <table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%">',
      '                <tr>',
      '                  <td style="padding: 8px 32px 36px;" class="padding-mobile" align="center">',
      '                    <!-- Texto introdutório do CTA -->',
      '                    <p style="font-family:\'Helvetica Neue\',Helvetica,Arial,sans-serif;',
      '                               font-size:14px;color:#64748b;margin:0 0 20px;text-align:center;',
      '                               line-height:1.6;">',
      '                      Acesse a análise completa com todos os dados,<br>',
      '                      gráficos e indicadores do seu município:',
      '                    </p>',
      '                    <!-- Botão principal -->',
      '                    <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center">',
      '                      <tr>',
      '                        <td style="border-radius:10px;background:linear-gradient(135deg,#0A3D62,#1A5276);">',
      '                          <a href="https://www.radarsiope.com.br/verNewsletterComToken.html?d=ENCODED"',
      '                             class="btn-mobile"',
      '                             style="display:inline-block;padding:14px 36px;',
      '                                    font-family:\'Helvetica Neue\',Helvetica,Arial,sans-serif;',
      '                                    font-size:15px;font-weight:800;color:#ffffff;',
      '                                    text-decoration:none;border-radius:10px;',
      '                                    letter-spacing:0.2px;">',
      '                            📖 Ler edição completa →',
      '                          </a>',
      '                        </td>',
      '                      </tr>',
      '                    </table>',
      '                    <!-- Aviso de acesso temporário (para leads) -->',
      '                    <p style="font-family:\'Helvetica Neue\',Helvetica,Arial,sans-serif;',
      '                               font-size:11px;color:#94a3b8;margin:14px 0 0;text-align:center;">',
      '                      🔒 Link exclusivo e intransferível gerado para você',
      '                    </p>',
      '                  </td>',
      '                </tr>',
      '              </table>',
      '            </td>',
      '          </tr>',
      '          <!-- ════════════════════════════════════════',
      '               SEPARADOR',
      '          ════════════════════════════════════════ -->',
      '          <tr>',
      '            <td style="background-color:#ffffff;padding:0 32px;" class="padding-mobile">',
      '              <div style="height:1px;background:#e2e8f0;"></div>',
      '            </td>',
      '          </tr>',
      '          <!-- ════════════════════════════════════════',
      '               BLOCO INFORMATIVO — Por que você recebe',
      '          ════════════════════════════════════════ -->',
      '          <tr>',
      '            <td style="background-color:#ffffff;padding:0;">',
      '              <table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%">',
      '                <tr>',
      '                  <td style="padding: 24px 32px;" class="padding-mobile">',
      '                    <table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%">',
      '                      <tr>',
      '                        <!-- Ícone -->',
      '                        <td width="40" valign="top" style="padding-right:12px;padding-top:2px;">',
      '                          <div style="width:36px;height:36px;border-radius:8px;',
      '                                      background:#f0f7ff;text-align:center;line-height:36px;',
      '                                      font-size:18px;">📡</div>',
      '                        </td>',
      '                        <!-- Texto -->',
      '                        <td valign="top">',
      '                          <p style="font-family:\'Helvetica Neue\',Helvetica,Arial,sans-serif;',
      '                                     font-size:13px;font-weight:700;color:#0f172a;',
      '                                     margin:0 0 4px;">Sobre o Radar SIOPE</p>',
      '                          <p style="font-family:\'Helvetica Neue\',Helvetica,Arial,sans-serif;',
      '                                     font-size:12px;color:#64748b;margin:0;line-height:1.6;">',
      '                            Monitoramento inteligente de FUNDEB, SIOPE e',
      '                            Salário-Educação com dados personalizados por município.',
      '                            Inteligência para gestores e profissionais da educação.',
      '                          </p>',
      '                        </td>',
      '                      </tr>',
      '                    </table>',
      '                  </td>',
      '                </tr>',
      '              </table>',
      '            </td>',
      '          </tr>',
      '          <!-- ════════════════════════════════════════',
      '               FOOTER',
      '          ════════════════════════════════════════ -->',
      '          <tr>',
      '            <td style="background: linear-gradient(135deg, #0f172a 0%, #1e293b 100%);',
      '                        border-radius: 0 0 12px 12px;padding:0;">',
      '              <table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%">',
      '                <!-- Links úteis -->',
      '                <tr>',
      '                  <td style="padding:24px 32px 16px;text-align:center;" class="padding-mobile">',
      '                    <p style="font-family:\'Helvetica Neue\',Helvetica,Arial,sans-serif;',
      '                               font-size:12px;color:rgba(255,255,255,0.4);',
      '                               margin:0 0 10px;letter-spacing:0.5px;text-transform:uppercase;">',
      '                      Links úteis',
      '                    </p>',
      '                    <table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center">',
      '                      <tr>',
      '                        <td style="padding: 0 10px;">',
      '                          <a href="https://app.radarsiope.com.br/verNewsletterComToken.html"',
      '                             style="font-family:\'Helvetica Neue\',Helvetica,Arial,sans-serif;',
      '                                    font-size:12px;color:#93c5fd;text-decoration:none;">',
      '                            Minha Área',
      '                          </a>',
      '                        </td>',
      '                        <td style="color:rgba(255,255,255,0.2);font-size:12px;">|</td>',
      '                        <td style="padding: 0 10px;">',
      '                          <a href="https://www.radarsiope.com.br"',
      '                             style="font-family:\'Helvetica Neue\',Helvetica,Arial,sans-serif;',
      '                                    font-size:12px;color:#93c5fd;text-decoration:none;">',
      '                            RadarSiope.com.br',
      '                          </a>',
      '                        </td>',
      '                      </tr>',
      '                    </table>',
      '                  </td>',
      '                </tr>',
      '                <!-- Divisor -->',
      '                <tr>',
      '                  <td style="padding:0 32px;">',
      '                    <div style="height:1px;background:rgba(255,255,255,0.07);"></div>',
      '                  </td>',
      '                </tr>',
      '                <!-- Info legal + descadastro -->',
      '                <tr>',
      '                  <td style="padding:16px 32px 24px;text-align:center;" class="padding-mobile">',
      '                    <p style="font-family:\'Helvetica Neue\',Helvetica,Arial,sans-serif;',
      '                               font-size:11px;color:rgba(255,255,255,0.3);',
      '                               margin:0 0 6px;line-height:1.7;">',
      '                      Você recebe este e-mail porque se cadastrou no Radar SIOPE.<br>',
      '                      <strong style="color:rgba(255,255,255,0.5);">{{nome}}</strong>',
      '                      &nbsp;·&nbsp; radarsiope.com.br',
      '                    </p>',
      '                    <p style="font-family:\'Helvetica Neue\',Helvetica,Arial,sans-serif;',
      '                               font-size:11px;color:rgba(255,255,255,0.25);margin:0;">',
      '                      Não quer mais receber?',
      '                      <a href="https://api.radarsiope.com.br/descadastramento.html?email={{email}}&newsletter={{newsletterId}}&titulo={{titulo}}"',
      '                         style="color:rgba(147,197,253,0.6);text-decoration:underline;">',
      '                        Descadastrar',
      '                      </a>',
      '                    </p>',
      '                  </td>',
      '                </tr>',
      '              </table>',
      '            </td>',
      '          </tr>',
      '          <!-- Espaço abaixo do card -->',
      '          <tr>',
      '            <td style="height:24px;"></td>',
      '          </tr>',
      '        </table>',
      '        <!-- /Contêiner 600px -->',
      '      </td>',
      '    </tr>',
      '  </table>',
      '</body>',
      '</html>'
    ].join('\n');
  }

  function _rsExtrairJsonBruto(texto) {
    if (!texto) return null;
    let t = String(texto).trim();
    t = t.replace(/```(?:json)?/gi, '');
    const ini = t.indexOf('{');
    const fim = t.lastIndexOf('}');
    if (ini === -1 || fim === -1 || fim <= ini) return null;
    return t.slice(ini, fim + 1);
  }

  function _rsReparoAspasAtributos(txt) {
    return txt.replace(
      /(\s(?:class|href|target|rel|id)=)"([^"<>\']*)"(?=[\s>/])/g,
      "$1'$2'"
    );
  }

  function _rsNormalizarHtml(html) {
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    return tpl.innerHTML.trim();
  }

  async function _rsImportarEdicaoJSON(bruto) {
    const avisos = [];
    const jsonBruto = _rsExtrairJsonBruto(bruto);
    if (!jsonBruto) {
      mostrarMensagem('❌ Não encontrei um JSON na área colada.\nCole a resposta completa do NotebookLM.');
      return false;
    }
    let pacote;
    try {
      pacote = JSON.parse(jsonBruto);
    } catch (e1) {
      const reparado = _rsReparoAspasAtributos(jsonBruto);
      try {
        pacote = JSON.parse(reparado);
        avisos.push('JSON veio com aspas duplas nos atributos HTML; corrigi automaticamente. Ajuste o prompt se isso se repetir.');
      } catch (e2) {
        const alvo = (reparado !== jsonBruto) ? reparado : jsonBruto;
        const mpos = /position (\d+)/.exec(e2.message);
        let trecho = '';
        if (mpos) {
          const p = parseInt(mpos[1], 10);
          trecho = '\n\nTrecho próximo ao erro:\n…' +
            alvo.slice(Math.max(0, p - 60), p + 60).replace(/\s+/g, ' ') + '…';
        }
        mostrarMensagem('❌ JSON com erro de sintaxe: ' + e2.message + trecho +
          '\n\nDica: peça ao NotebookLM para reenviar apenas o JSON, sem aspas duplas dentro dos textos (use aspas simples nos atributos HTML e « » nas citações).');
        return false;
      }
    }

    const m = pacote.metadados || {};
    const setField = (name, val) => {
      const el = body.querySelector(`[data-field-name="${name}"]`);
      if (el && val !== undefined && val !== null && String(val).trim() !== '') {
        el.value = String(val).trim();
        el.dispatchEvent(new Event('input'));
      }
    };
    setField('titulo', m.titulo);
    setField('edicao', m.edicao);
    setField('resumo', m.resumo);
    if (m.numero) setField('numero', String(m.numero).padStart(3, '0'));

    if (m.nivel !== undefined && m.nivel !== null) {
      const nivelNum = parseInt(m.nivel, 10);
      if (!isNaN(nivelNum) && nivelNum >= 1 && nivelNum <= 10) {
        setField('nivel', nivelNum);
      } else {
        avisos.push(`Nível inválido no JSON (${m.nivel}) — deve ser entre 1 e 10.`);
      }
    }

    if (m.titulo && String(m.titulo).length > 80)
      avisos.push('Título com ' + String(m.titulo).length + ' caracteres (máx. 80).');
    if (m.resumo && String(m.resumo).length > 200)
      avisos.push('Resumo com ' + String(m.resumo).length + ' caracteres (máx. 200).');
    const dt = document.getElementById('data_publicacao');
    if (dt && !dt.value) {
      const h = new Date();
      dt.value = h.getFullYear() + '-' + String(h.getMonth() + 1).padStart(2, '0') + '-' + String(h.getDate()).padStart(2, '0');
    }

    if (Array.isArray(m.resumo_bullets) && m.resumo_bullets.length) {
      const ta = document.getElementById('campo-resumo-bullets');
      if (ta) {
        ta.value = m.resumo_bullets.join('\n');
        ta.dispatchEvent(new Event('input'));
      }
      if (m.resumo_bullets.length < 4 || m.resumo_bullets.length > 6)
        avisos.push('Bullets: ' + m.resumo_bullets.length + ' pontos (o padrão é 4 a 6).');
    }

    const numEl = body.querySelector('[data-field-name="numero"]');
    if (numEl && !numEl.value.trim()) {
      try {
        const snap = await db.collection('newsletters').orderBy('numero', 'desc').limit(1).get();
        let prox = 1;
        if (!snap.empty) {
          const ult = parseInt(snap.docs[0].data().numero, 10);
          if (!isNaN(ult)) prox = ult + 1;
        }
        numEl.value = String(prox).padStart(3, '0');
      } catch (e) {
        avisos.push('Não consegui calcular o próximo número automaticamente.');
      }
    }

    const containerBlocos = document.getElementById('container-blocos-edicao');
    if (Array.isArray(pacote.blocos) && pacote.blocos.length && containerBlocos) {
      containerBlocos.innerHTML = '';
      pacote.blocos.forEach((b, i) => {
        const html = _rsNormalizarHtml((b.html || '').toString());
        if (!html.trim()) {
          avisos.push('Bloco ' + (i + 1) + ' sem HTML — ignorado.');
          return;
        }
        adicionarBlocoEdicao({
          titulo: (b.titulo || '').toString().trim(),
          tipo: ['chamada', 'destaque', 'analise', 'dados', 'cta'].includes(b.tipo) ? b.tipo : '',
          acesso: ['todos', 'leads', 'assinantes'].includes(b.acesso) ? b.acesso : 'todos',
          destino: ['email+app', 'app', 'email'].includes(b.destino) ? b.destino : 'email+app',
          html: html
        });
      });
      if (!pacote.blocos.some(b => b.tipo === 'chamada'))
        avisos.push('⚠️ Nenhum bloco-chamada encontrado.');
      if (!pacote.blocos.some(b => b.tipo === 'destaque'))
        avisos.push('⚠️ Nenhum bloco-destaque encontrado.');
      const cta = pacote.blocos.find(b => b.tipo === 'cta');
      if (cta && cta.html && !String(cta.html).includes('radarsiope.com.br/assinatura.html'))
        avisos.push('⚠️ O bloco-cta não usa o link fixo de assinatura.');
    } else if (pacote.blocos !== undefined) {
      avisos.push('Pacote sem blocos — os blocos atuais foram mantidos.');
    }

    const taHtml = document.getElementById('campo-html-newsletter');
    const taHtmlComp = document.getElementById('campo-html-completo-newsletter');
    if (taHtml && !taHtml.value.trim()) {
      let tpl = '';
      try {
        const cfg = await db.collection('config').doc('email_template_padrao').get();
        tpl = cfg.exists ? (cfg.data().html || '') : '';
      } catch (e) { tpl = ''; }
      if (!tpl) tpl = _rsTemplateEmailFallback();
      taHtml.value = tpl;
      if (!tpl.includes('verNewsletterComToken.html'))
        avisos.push('⚠️ Template de e-mail sem link de token (verNewsletterComToken.html).');
      if (!tpl.includes('descadastramento'))
        avisos.push('⚠️ Template de e-mail sem link de descadastramento.');
    }
    if (taHtmlComp && !taHtmlComp.value.trim()) {
      taHtmlComp.value = '<table>  <div id="rs-newsletter-content"> {{blocos}} </div> </table>';
    }

    const faqContainerEl = document.getElementById('faq-editor-container');
    if (Array.isArray(pacote.faq) && pacote.faq.length && faqContainerEl) {
      faqContainerEl.innerHTML = '';
      pacote.faq.slice(0, 5).forEach(item => {
        if (item && (item.pergunta || '').toString().trim()) {
          renderFaqItem(item.pergunta, item.resposta || '');
        }
      });
    }

    if (pacote.quiz && Array.isArray(pacote.quiz.perguntas) && pacote.quiz.perguntas.length) {
      const q = pacote.quiz;
      const tEl = document.getElementById('quiz-tentativas-max');
      const pEl = document.getElementById('quiz-pontuacao-minima');
      const vEl = document.getElementById('quiz-visivel-leads');
      if (tEl && q.tentativas_max) tEl.value = q.tentativas_max;
      if (pEl && q.pontuacao_minima !== undefined) pEl.value = q.pontuacao_minima;
      if (vEl) vEl.checked = !!q.visivel_leads;
      const qContainer = document.getElementById('quiz-perguntas-container');
      if (qContainer) {
        qContainer.innerHTML = '';
        q.perguntas.forEach(p => {
          renderQuizPergunta({
            pergunta: p.enunciado || p.pergunta || '',
            alternativas: Array.isArray(p.alternativas) ? p.alternativas : [],
            correta: (typeof p.correta === 'number') ? p.correta : -1,
            explicacao: p.explicacao || ''
          });
        });
        if (q.perguntas.length !== 5)
          avisos.push('Quiz com ' + q.perguntas.length + ' perguntas (o padrão é 5).');
        q.perguntas.forEach((p, i) => {
          if (!Array.isArray(p.alternativas) || p.alternativas.length !== 4)
            avisos.push('Quiz: pergunta ' + (i + 1) + ' não tem 4 alternativas.');
          if (typeof p.correta !== 'number' || p.correta < 0 || p.correta > 3)
            avisos.push('Quiz: pergunta ' + (i + 1) + ' sem índice de correta válida.');
        });
        const dist = new Set(q.perguntas.map(p => p.correta));
        if (dist.size < 3)
          avisos.push('Quiz: respostas corretas muito concentradas em poucos índices.');
      }
    }

    if (pacote.mapa_mental && pacote.mapa_mental.raiz) {
      const mm = document.getElementById('mm-json-input');
      const mmAtivo = document.getElementById('mm-ativo');
      if (mm) {
        mm.value = JSON.stringify(pacote.mapa_mental, null, 2);
        if (mmAtivo) mmAtivo.checked = pacote.mapa_mental.ativo !== false;
        document.getElementById('mm-btn-validar')?.click();
      }
    }

    let msg = '✅ Edição importada!\n\nRevise os campos e clique em Salvar.';
    if (avisos.length) {
      msg += '\n\n⚠️ Avisos (' + avisos.length + '):\n' + avisos.map(a => '• ' + a).join('\n');
    }
    mostrarMensagem(msg);
    return true;
  }

  function _rsAbrirModalImport() {
    document.getElementById('rs-modal-import-edicao')?.remove();
    const overlay = document.createElement('div');
    overlay.id = 'rs-modal-import-edicao';
    overlay.style.cssText =
      'position:fixed;inset:0;background:rgba(0,0,0,.55);z-index:99999;' +
      'display:flex;align-items:center;justify-content:center;padding:20px';
    overlay.innerHTML = `
      <div style="background:#fff;border-radius:12px;width:100%;max-width:720px;
                  max-height:90vh;display:flex;flex-direction:column;
                  box-shadow:0 8px 40px rgba(0,0,0,.3);overflow:hidden">
        <div style="padding:16px 20px;background:#059669;color:#fff;
                    display:flex;justify-content:space-between;align-items:center">
          <div>
            <div style="font-size:15px;font-weight:700">📥 Importar Conteúdo completo</div>
            <div style="font-size:11px;opacity:.85;margin-top:2px">
              Cole a resposta completa do Prompt Mestre — o JSON é extraído automaticamente.
            </div>
          </div>
          <button data-act="cancelar"
                  style="background:rgba(255,255,255,.25);border:none;color:#fff;
                        padding:5px 12px;border-radius:6px;cursor:pointer;
                        font-size:13px;font-weight:700">✕</button>
        </div>
        <div style="padding:16px 20px;flex:1;overflow:auto">
          <textarea data-role="json" rows="14" spellcheck="false"
            placeholder="Cole aqui a saída completa do NotebookLM (pode incluir crases, markdown e texto em volta — o parser encontra o JSON)."
            style="width:100%;padding:10px;border:1.5px solid #d1d5db;border-radius:8px;
                  font-family:monospace;font-size:12px;resize:vertical;
                  box-sizing:border-box"></textarea>
          <div style="font-size:11px;color:#94a3b8;margin-top:8px;line-height:1.5">
            ⚠️ A importação substitui blocos, FAQ, quiz e mapa mental atuais do formulário.
            Metadados vazios não são sobrescritos. O número da edição é incrementado
            automaticamente se não vier no pacote.
          </div>
        </div>
        <div style="padding:14px 20px;border-top:1px solid #e2e8f0;
                    display:flex;justify-content:flex-end;gap:10px">
          <button data-act="cancelar"
                  style="padding:9px 18px;border-radius:8px;border:1px solid #cbd5e1;
                        background:#fff;cursor:pointer;font-size:13px">Cancelar</button>
          <button data-act="importar"
                  style="padding:9px 22px;border-radius:8px;border:none;
                        background:#059669;color:#fff;cursor:pointer;
                        font-size:13px;font-weight:700">📥 Importar</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    overlay.querySelectorAll('[data-act="cancelar"]').forEach(b => {
      b.onclick = () => overlay.remove();
    });
    overlay.addEventListener('click', e => { if (e.target === overlay) overlay.remove(); });
    const btnImportar = overlay.querySelector('[data-act="importar"]');
    const textarea = overlay.querySelector('[data-role="json"]');
    btnImportar.onclick = async () => {
      btnImportar.disabled = true;
      btnImportar.textContent = '⏳ Importando...';
      const ok = await _rsImportarEdicaoJSON(textarea.value);
      if (ok) overlay.remove();
      else { btnImportar.disabled = false; btnImportar.textContent = '📥 Importar'; }
    };
    textarea.focus();
  }

  // Listener do Mapa Mental
  setTimeout(() => {
    document.getElementById('mm-btn-validar')?.addEventListener('click', () => {
      const status = document.getElementById('mm-status');
      const raw = document.getElementById('mm-json-input').value.trim();
      if (!raw) {
        status.innerHTML = '<span style="color:#94a3b8">— Nenhum JSON informado.</span>';
        return;
      }
      try {
        const obj = JSON.parse(raw);
        const erros = [];
        if (!obj.titulo) erros.push('campo "titulo" ausente');
        if (!obj.raiz?.id) erros.push('campo "raiz.id" ausente');
        if (!obj.raiz?.texto) erros.push('campo "raiz.texto" ausente');
        if (!Array.isArray(obj.raiz?.filhos)) erros.push('"raiz.filhos" deve ser um array');
        if (erros.length) {
          status.innerHTML = `<span style="color:#dc2626">❌ JSON inválido: ${erros.join('; ')}.</span>`;
          return;
        }
        const nTopicos = obj.raiz.filhos.length;
        const nSubtopicos = obj.raiz.filhos.reduce((s, n) => s + (n.filhos?.length || 0), 0);
        status.innerHTML =
          `<span style="color:#0d9488">✅ JSON válido — ${nTopicos} tópico(s), ${nSubtopicos} subtópico(s).</span>`;
        document.getElementById('mm-json-input').value = JSON.stringify(obj, null, 2);
      } catch (e) {
        status.innerHTML = `<span style="color:#dc2626">❌ Erro de sintaxe: ${e.message}</span>`;
      }
    });
    document.getElementById('mm-btn-limpar')?.addEventListener('click', () => {
      document.getElementById('mm-json-input').value = '';
      document.getElementById('mm-status').innerHTML = '';
    });
  }, 0);

  // ── Acesso pro temporário para leads ──────────────────────────────
  const proTempSection = document.createElement('div');
  proTempSection.style.cssText = `margin-top:18px;padding:12px;border:1.5px solid #fbbf24; border-radius:8px;background:#fffbeb`;
  proTempSection.innerHTML = `<div style="font-weight:600;font-size:13px;color:#92400e;margin-bottom:8px"> ⏳ Acesso Pro Temporário para Leads </div> <div style="font-size:12px;color:#78350f;margin-bottom:10px;line-height:1.5"> Quando ativo, leads verão esta edição sem blur e sem truncamento pelo período definido — estratégia de conversão. </div> <div style="display:flex;align-items:center;gap:12px;margin-bottom:8px"> <label style="display:flex;align-items:center;gap:6px;font-size:13px;cursor:pointer"> <input type="checkbox" id="chk-acesso-pro-temp" data-field-name="acesso_pro_temporario" ${data.acesso_pro_temporario ? 'checked' : ''} style="width:16px;height:16px"> Ativar acesso pro temporário </label> </div> <div style="display:flex;align-items:center;gap:8px;font-size:13px"> <label style="white-space:nowrap">Duração (horas):</label> <input type="number" data-field-name="acesso_pro_horas" min="1" max="168" value="${data.acesso_pro_horas || 24}" style="width:70px;padding:5px 8px;border:1.5px solid #fbbf24;border-radius:6px;font-size:13px"> </div> <div style="margin-top:8px"> <label style="display:flex;align-items:center;gap:6px;font-size:13px;cursor:pointer"> <input type="checkbox" data-field-name="acesso_audio_leads" ${data.acesso_audio_leads ? 'checked' : ''} style="width:16px;height:16px"> Liberar áudio para leads nesta edição </label> </div>`;
  col1.appendChild(proTempSection);

  // ── Vitrine do app para Leads ──────────────────────────────────
  const vitrineSection = document.createElement('div');
  vitrineSection.style.cssText = `margin-top:18px;padding:12px;border:1.5px solid #8b5cf6; border-radius:8px;background:#faf5ff`;
  vitrineSection.innerHTML = `<div style="font-weight:600;font-size:13px;color:#5b21b6;margin-bottom:8px"> 🏆 Vitrine do app (Leads) </div> <div style="font-size:12px;color:#6b21a8;margin-bottom:10px;line-height:1.5"> Quando ativa, esta edição será exibida como demonstração no app para leads que solicitarem acesso trial. <strong>Apenas uma edição pode ter este campo ativo por vez.</strong> </div> <label style="display:flex;align-items:center;gap:6px;font-size:13px;cursor:pointer"> <input type="checkbox" data-field-name="vitrine_leads" ${data.vitrine_leads ? 'checked' : ''} style="width:16px;height:16px"> Ativar como vitrine para leads </label>`;
  col1.appendChild(vitrineSection);

  const tiposSnap = await db.collection("tipo_newsletters").get();
  const tiposDocs = tiposSnap.docs.map(doc => ({ id: doc.id, nome: doc.data().nome })).filter(t => t.nome);
  const tiposArr = tiposDocs.map(t => t.nome);

  const tipoWrap = document.createElement('div');
  tipoWrap.className = 'field';
  const tipoLabel = document.createElement('label');
  tipoLabel.innerText = 'Tipo';
  const tipoSelect = document.createElement('select');
  tipoSelect.dataset.fieldName = 'tipo';
  tipoSelect.style.width = '100%';
  tipoSelect.innerHTML = '<option value="">Selecione...</option>';
  tiposDocs.forEach(t => {
    const opt = document.createElement('option');
    opt.value = t.id;
    opt.textContent = t.nome;
    if (t.id === data.tipo) opt.selected = true;
    tipoSelect.appendChild(opt);
  });
  tipoWrap.appendChild(tipoLabel);
  tipoWrap.appendChild(tipoSelect);
  col1.appendChild(tipoWrap);

  const selectClassificacao = generateDomainSelect('classificacao', ['Básica', 'Premium'], data.classificacao || 'Básica');
  col1.appendChild(selectClassificacao);

  // ── Controle manual de status ─────────────────────────────────────
  const statusWrap = document.createElement('div');
  statusWrap.className = 'field';
  statusWrap.style.cssText = 'margin-top:14px;padding:12px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px';
  statusWrap.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
      <label style="font-weight:600;font-size:13px;color:#1e293b">📤 Status da edição</label>
      <span id="status-badge-news" style="font-size:11px;padding:3px 10px;border-radius:99px;font-weight:700"></span>
    </div>
    <div id="status-botoes-news" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">
      <button type="button" id="btn-marcar-publicada"
        style="padding:6px 12px;background:#22c55e;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:12px;font-weight:600">
        ✅ Marcar como Publicada
      </button>
      <button type="button" id="btn-marcar-enviada-email"
        style="padding:6px 12px;background:#0A3D62;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:12px;font-weight:600">
        📧 Marcar como Enviada (e-mail)
      </button>
      <button type="button" id="btn-reverter-rascunho"
        style="padding:6px 12px;background:#f1f5f9;color:#64748b;border:1px solid #e2e8f0;border-radius:6px;cursor:pointer;font-size:12px">
        🚫 Reverter p/ Rascunho
      </button>
    </div>
    <details style="font-size:11px;color:#64748b">
      <summary style="cursor:pointer;font-weight:600">📜 Histórico de alterações</summary>
      <div id="status-historico-news" style="margin-top:6px;padding:8px;background:#fff;border:1px solid #e2e8f0;border-radius:6px;max-height:140px;overflow-y:auto"></div>
    </details>
  `;
  col1.appendChild(statusWrap);

  // ═══════════════════════════════════════════════════════════
  // COLUNA 2 — EDITOR HTML (Importar no topo, textareas compactas)
  // ═══════════════════════════════════════════════════════════

  // ✅ Botão "Importar conteúdo completo" no TOPO da coluna 2
  const btnImportEdicao = document.createElement('button');
  btnImportEdicao.type = 'button';
  btnImportEdicao.innerText = '📥 Importar conteúdo completo';
  btnImportEdicao.style.cssText = 'width:100%;padding:11px;background:#059669;color:#fff;border:none;border-radius:8px;cursor:pointer;font-size:13px;font-weight:700;box-shadow:0 2px 6px rgba(5,150,105,.25)';
  btnImportEdicao.onclick = () => _rsAbrirModalImport();
  col2.appendChild(btnImportEdicao);

  const htmlWrap = document.createElement('div');
  htmlWrap.className = 'field';
  const explicacao = document.createElement('div');
  explicacao.innerHTML = gerarHtmlPlaceholdersExpandivel();
  htmlWrap.appendChild(explicacao);

  const filtroWrap = document.createElement('div');
  filtroWrap.style.marginTop = '10px';
  filtroWrap.style.display = 'flex';
  filtroWrap.style.gap = '10px';
  const filtroTipo = document.createElement('select');
  filtroTipo.id = 'filtro-tipo-template';
  filtroTipo.style.flex = '1';
  filtroTipo.innerHTML = `<option value="">Filtrar por tipo</option>`;
  tiposArr.forEach(tipo => {
    filtroTipo.innerHTML += `<option value="${tipo}">${tipo}</option>`;
  });
  filtroWrap.appendChild(filtroTipo);
  const filtroClassificacao = document.createElement('select');
  filtroClassificacao.id = 'filtro-classificacao-template';
  filtroClassificacao.style.flex = '1';
  filtroClassificacao.innerHTML = `<option value="">Filtrar por classificação</option> <option value="Básica">Básica</option> <option value="Premium">Premium</option>`;
  filtroWrap.appendChild(filtroClassificacao);
  htmlWrap.appendChild(filtroWrap);

  const seletorTemplate = document.createElement('select');
  seletorTemplate.id = 'seletor-template-newsletter';
  seletorTemplate.style.width = '100%';
  seletorTemplate.style.marginTop = '10px';
  htmlWrap.appendChild(seletorTemplate);

  const todosTemplates = [];
  const templatesSnap = await db.collection('templates_newsletter').orderBy('nome').get();
  templatesSnap.forEach(doc => {
    const d = doc.data();
    todosTemplates.push({ id: doc.id, ...d });
  });

  function atualizarListaTemplates() {
    const tipoSelecionado = filtroTipo.value;
    const classifSelecionada = filtroClassificacao.value;
    seletorTemplate.innerHTML = `<option value="">Selecione um template para carregar HTML</option>`;
    todosTemplates.forEach(t => {
      const matchTipo = !tipoSelecionado || t.tipo === tipoSelecionado;
      const matchClassif = !classifSelecionada || t.classificacao === classifSelecionada;
      if (matchTipo && matchClassif) {
        seletorTemplate.innerHTML += `<option value="${t.id}">${t.nome}</option>`;
      }
    });
  }
  filtroTipo.onchange = atualizarListaTemplates;
  filtroClassificacao.onchange = atualizarListaTemplates;
  atualizarListaTemplates();

  const btnCarregarTemplate = document.createElement('button');
  btnCarregarTemplate.innerText = '📥 Carregar HTML do Template';
  btnCarregarTemplate.style.marginTop = '10px';
  btnCarregarTemplate.onclick = async () => {
    const templateId = seletorTemplate.value;
    if (!templateId) return mostrarMensagem("Selecione um template.");
    const snap = await db.collection('templates_newsletter').doc(templateId).get();
    if (!snap.exists) return mostrarMensagem("Template não encontrado.");
    const template = snap.data();
    const taHtmlEl = document.getElementById('campo-html-newsletter');
    if (taHtmlEl) taHtmlEl.value = template.html_base || '';
    if (template.blocos) {
      carregarBlocosDoTemplateNaEdicao(templateId);
    }
  };
  htmlWrap.appendChild(btnCarregarTemplate);

  // ✅ Textarea "Conteúdo do HTML" com altura reduzida + botão ampliar
  const lbl = document.createElement('label');
  lbl.innerText = 'Conteúdo do HTML (e-mail)';
  lbl.style.marginTop = "15px";
  lbl.style.fontWeight = '600';
  lbl.style.fontSize = '13px';
  lbl.style.display = 'block';
  htmlWrap.appendChild(lbl);
  const taHtmlWrap = _criarTextareaExpansivel({
    id: 'campo-html-newsletter',
    fieldName: 'html_conteudo',
    valor: data.html_conteudo || '',
    placeholder: '<table>...</table>'
  });
  htmlWrap.appendChild(taHtmlWrap);

  // ✅ Textarea "Conteúdo HTML Completo" com altura reduzida
  const lblCompleto = document.createElement('label');
  lblCompleto.innerText = 'Conteúdo HTML Completo (app)';
  lblCompleto.style.marginTop = "15px";
  lblCompleto.style.fontWeight = '600';
  lblCompleto.style.fontSize = '13px';
  lblCompleto.style.display = 'block';
  htmlWrap.appendChild(lblCompleto);
  const taHtmlCompWrap = _criarTextareaExpansivel({
    id: 'campo-html-completo-newsletter',
    fieldName: 'conteudo_html_completo',
    valor: data.conteudo_html_completo || '',
    placeholder: '<div id="rs-newsletter-content">{{blocos}}</div>'
  });
  htmlWrap.appendChild(taHtmlCompWrap);

  const botoesExtrasWrap = document.createElement('div');
  botoesExtrasWrap.style.marginTop = "10px";
  botoesExtrasWrap.style.display = "flex";
  botoesExtrasWrap.style.flexWrap = "wrap";
  botoesExtrasWrap.style.gap = "10px";

  const btnCopiar = document.createElement('button');
  btnCopiar.innerText = '📋 Copiar HTML';
  btnCopiar.onclick = () => {
    const html = document.getElementById('campo-html-newsletter')?.value || '';
    if (!html) {
      mostrarMensagem("O campo HTML está vazio.");
      return;
    }
    navigator.clipboard.writeText(html)
      .then(() => mostrarMensagem("HTML copiado para a área de transferência!"))
      .catch(err => {
        console.error("Erro ao copiar:", err);
        mostrarMensagem("Não foi possível copiar o HTML.");
      });
  };
  botoesExtrasWrap.appendChild(btnCopiar);

  const btnDescadastramento = document.createElement('button');
  btnDescadastramento.innerText = '➕ Descadastramento';
  btnDescadastramento.onclick = () => {
    const ta = document.getElementById('campo-html-newsletter');
    if (!ta) return;
    const texto = `
<p style="font-size:12px; color:#888; margin-top:30px">
Não deseja mais receber nossas newsletters?
<a href="https://api.radarsiope.com.br/descadastramento.html?email={{email}}&newsletter={{newsletterId}}&titulo={{titulo}}&seg={{segmento}}">
Clique aqui para se descadastrar
</a>.
</p>
`;
    if (!ta.value.includes("Clique aqui para se descadastrar")) {
      ta.value += "\n" + texto;
    } else {
      mostrarMensagem("O link de descadastramento já está incluído.");
    }
  };
  botoesExtrasWrap.appendChild(btnDescadastramento);

  const btnToken = document.createElement('button');
  btnToken.innerText = '➕ Token/click';
  btnToken.onclick = () => {
    const ta = document.getElementById('campo-html-newsletter');
    if (!ta) return;
    const texto = `<p style="font-size:12px; color:#888; margin-top:30px"> 👉 <a href="https://www.radarsiope.com.br/verNewsletterComToken.html?d=ENCODED"> Acessar edição completa </a> </p>`;
    if (!ta.value.includes("https://www.radarsiope.com.br/verNewsletterComToken.html")) {
      ta.value += "\n" + texto;
    } else {
      mostrarMensagem("O link de click/token já está incluído.");
    }
  };
  botoesExtrasWrap.appendChild(btnToken);
  htmlWrap.appendChild(botoesExtrasWrap);

  const previewWrap = document.createElement('div');
  previewWrap.style.marginTop = "10px";
  previewWrap.style.display = "flex";
  previewWrap.style.flexWrap = "wrap";
  previewWrap.style.gap = "10px";

  function addPreviewButton(label, modo, segmento, bordas) {
    const btn = document.createElement('button');
    btn.innerText = label;
    btn.onclick = () => {
      const iframe = document.getElementById('iframe-html-preview');
      iframe.srcdoc = montarHtmlNewsletterPreview(modo, segmento, bordas);
      openModal('modal-html-preview');
    };
    previewWrap.appendChild(btn);
  }
  addPreviewButton('👁️ Visualizar HTML (com blocos)', "completo", null, true);
  addPreviewButton('👤 Visualizar como Lead', "segmentado", "leads", false);
  addPreviewButton('⭐ Visualizar como Assinante', "segmentado", "assinantes", false);
  addPreviewButton('🧪 Visualizar HTML puro', "puro", null, false);
  addPreviewButton('📖 Visualizar HTML Completo', "completo_html", null, true);

  if (isEdit && docId) {
    const btnSim = document.createElement('button');
    btnSim.type = 'button';
    btnSim.innerText = '📱 Simular no App';
    btnSim.style.cssText = `background: linear-gradient(135deg,#667eea,#764ba2); color:#fff;border:none;border-radius:6px; padding:8px 16px;cursor:pointer;font-size:13px;font-weight:600`;
    btnSim.onclick = () => {
      const cod = prompt(
        '📍 Informe o código IBGE do município para simulação:\n(ex: 3550308 = São Paulo / 2704302 = Maceió)',
        ''
      );
      if (!cod?.trim()) return;
      const codMun = cod.trim();
      const dadosSim = {
        nome: 'Admin (Preview)',
        email: 'preview@radarsiope.com.br',
        municipio: codMun,
        nome_municipio: codMun,
        edicao: document.querySelector('[data-field-name="edicao"]')?.value || '',
        titulo: document.querySelector('[data-field-name="titulo"]')?.value || '',
        newsletterId: docId,
        envioId: 'preview',
        destinatarioId: 'preview',
        assinaturaId: 'preview',
        token: 'preview',
      };
      const htmlEmailBase = data.html_conteudo || '';
      const blocos = coletarBlocosEdicao();
      let htmlBlocos = '';
      blocos.forEach(b => {
        if (b.destino === 'app') return;
        if (b.acesso === 'todos' || b.acesso === 'assinantes') {
          htmlBlocos += b.html || '';
        }
      });
      const htmlEmailComBlocos = htmlEmailBase.includes('{{blocos}}')
        ? htmlEmailBase.replace('{{blocos}}', htmlBlocos)
        : htmlEmailBase + '\n' + htmlBlocos;
      const htmlEmail = aplicarPlaceholders(htmlEmailComBlocos, dadosSim);

      document.getElementById('modal-simular-app')?.remove();
      const overlay = document.createElement('div');
      overlay.id = 'modal-simular-app';
      overlay.style.cssText = `
        position:fixed;inset:0;background:rgba(0,0,0,.6);
        z-index:99999;display:flex;align-items:center;justify-content:center`;
      overlay.innerHTML = `
        <div style="
          background:#fff;border-radius:12px;
          width:94%;max-width:720px;max-height:90vh;
          display:flex;flex-direction:column;
          box-shadow:0 8px 40px rgba(0,0,0,.3);overflow:hidden">
          <div style="
            padding:14px 18px;
            background:linear-gradient(135deg,#667eea,#764ba2);
            color:#fff;display:flex;align-items:center;
            justify-content:space-between;flex-shrink:0">
            <div>
              <div style="font-size:14px;font-weight:700">
                🔍 Preview da Edição
              </div>
              <div style="font-size:11px;opacity:.85;margin-top:2px">
                Município: ${codMun} · Visualizando como assinante
              </div>
            </div>
            <button onclick="document.getElementById('modal-simular-app').remove()"
                    style="background:rgba(255,255,255,.25);border:none;color:#fff;
                           padding:5px 12px;border-radius:6px;cursor:pointer;
                           font-size:13px;font-weight:700">✕</button>
          </div>
          <div style="
            display:flex;border-bottom:1px solid #e2e8f0;
            background:#f8fafc;flex-shrink:0">
            <button id="sim-tab-email"
                    onclick="
                      document.getElementById('sim-pane-email').style.display='block';
                      document.getElementById('sim-pane-app').style.display='none';
                      this.style.borderBottom='2px solid #667eea';
                      this.style.color='#667eea';
                      document.getElementById('sim-tab-app').style.borderBottom='none';
                      document.getElementById('sim-tab-app').style.color='#64748b';"
                    style="
                      padding:10px 20px;border:none;background:none;
                      cursor:pointer;font-size:13px;font-weight:600;
                      color:#667eea;border-bottom:2px solid #667eea">
              📧 E-mail
            </button>
            <button id="sim-tab-app"
                    onclick="
                      document.getElementById('sim-pane-email').style.display='none';
                      document.getElementById('sim-pane-app').style.display='flex';
                      this.style.borderBottom='2px solid #667eea';
                      this.style.color='#667eea';
                      document.getElementById('sim-tab-email').style.borderBottom='none';
                      document.getElementById('sim-tab-email').style.color='#64748b';"
                    style="
                      padding:10px 20px;border:none;background:none;
                      cursor:pointer;font-size:13px;font-weight:600;color:#64748b">
              📱 Web App
            </button>
          </div>
          <div id="sim-pane-email" style="flex:1;overflow:auto;min-height:0">
            <iframe
              id="sim-iframe-email"
              style="width:100%;height:100%;min-height:500px;border:none"
              sandbox="allow-same-origin"></iframe>
          </div>
          <div id="sim-pane-app"
               style="display:none;flex:1;flex-direction:column;align-items:center;
                      justify-content:center;gap:16px;padding:32px;text-align:center">
            <div style="font-size:40px">📱</div>
            <div style="font-size:14px;font-weight:700;color:#1e293b">
              Abrir simulação no Web App
            </div>
            <div style="font-size:13px;color:#64748b;max-width:400px;line-height:1.6">
              Abre em nova aba renderizando a edição completa com os dados do município
              <strong>${codMun}</strong>.
            </div>
            <a href="/verNewsletterComToken.html?preview=1&nid=${docId}&mun=${codMun}"
               target="_blank"
               style="
                 display:inline-block;padding:12px 28px;
                 background:linear-gradient(135deg,#667eea,#764ba2);
                 color:#fff;border-radius:8px;font-size:14px;font-weight:700;
                 text-decoration:none;box-shadow:0 4px 14px rgba(102,126,234,.4)">
              Abrir no App →
            </a>
          </div>
        </div>`;
      overlay.addEventListener('click', e => {
        if (e.target === overlay) overlay.remove();
      });
      document.body.appendChild(overlay);
      const iframe = document.getElementById('sim-iframe-email');
      iframe.srcdoc = htmlEmail;
    };
    previewWrap.appendChild(btnSim);
  }
  htmlWrap.appendChild(previewWrap);
  col2.appendChild(htmlWrap);

  // ═══════════════════════════════════════════════════════════
  // COLUNA 3 — BLOCOS (com header sticky Cancelar + Salvar)
  // ═══════════════════════════════════════════════════════════

  // ✅ Header sticky com Cancelar e Salvar
  const headerCol3 = document.createElement('div');
  headerCol3.style.cssText = `
    position:sticky;top:0;z-index:10;
    background:linear-gradient(180deg,#fff 80%,rgba(255,255,255,0));
    padding:10px 0 14px;margin-bottom:8px;
    display:flex;gap:8px;justify-content:flex-end;
    border-bottom:1px solid #e2e8f0;
  `;

  const btnCancel = document.createElement('button');
  btnCancel.type = 'button';
  btnCancel.innerText = '✕ Cancelar';
  btnCancel.style.cssText = 'padding:9px 18px;background:#f1f5f9;color:#475569;border:1px solid #cbd5e1;border-radius:8px;cursor:pointer;font-size:13px;font-weight:600';
  btnCancel.onclick = () => closeModal('modal-newsletter-overlay');

  const btnSave = document.createElement('button');
  btnSave.type = 'button';
  btnSave.id = 'modal-newsletter-save-col3';
  btnSave.innerText = '💾 Salvar edição';
  btnSave.style.cssText = 'padding:9px 22px;background:linear-gradient(135deg,#0A3D62,#1A5276);color:#fff;border:none;border-radius:8px;cursor:pointer;font-size:13px;font-weight:700;box-shadow:0 2px 8px rgba(10,61,98,.3)';

  headerCol3.appendChild(btnCancel);
  headerCol3.appendChild(btnSave);
  col3.appendChild(headerCol3);

  const tituloBlocos = document.createElement('h3');
  tituloBlocos.innerText = "Blocos da Newsletter";
  tituloBlocos.style.margin = "0 0 6px 0";
  col3.appendChild(tituloBlocos);

  const descBlocos = document.createElement('p');
  descBlocos.style.fontSize = "12px";
  descBlocos.style.color = "#64748b";
  descBlocos.style.margin = "0 0 10px 0";
  descBlocos.innerHTML = `Se você usar blocos, o HTML acima será ignorado no envio.<br>Cada bloco pode ser exibido para: <strong>Todos</strong>, <strong>Leads</strong> ou <strong>Assinantes</strong>.`;
  col3.appendChild(descBlocos);

  const btnAddBloco = document.createElement('button');
  btnAddBloco.type = "button";
  btnAddBloco.innerText = "➕ Adicionar bloco";
  btnAddBloco.style.cssText = 'margin-bottom:10px;padding:8px 14px;background:#0A3D62;color:#fff;border:none;border-radius:6px;cursor:pointer;font-size:12px;font-weight:600';
  btnAddBloco.onclick = () => adicionarBlocoEdicao();
  col3.appendChild(btnAddBloco);

  const containerBlocos = document.createElement('div');
  containerBlocos.id = "container-blocos-edicao";
  containerBlocos.style.cssText = 'border:1px solid #ddd;padding:10px;border-radius:6px;background:#fdfdfd;max-height:650px;overflow-y:auto';
  col3.appendChild(containerBlocos);

  // -----------------------------
  // HANDLER DO BOTÃO SALVAR (novo botão da col3)
  // -----------------------------
  btnSave.onclick = async () => {
    const payload = {};
    body.querySelectorAll('[data-field-name]').forEach(el => {
      const field = el.dataset.fieldName;
      if (el.type === 'checkbox') {
        payload[field] = el.checked;
      } else if (el.type === 'date') {
        payload[field] = el.value
          ? firebase.firestore.Timestamp.fromDate(new Date(el.value + 'T00:00:00'))
          : null;
      } else if (el.type === 'number') {
        const n = parseInt(el.value, 10);
        payload[field] = isNaN(n) ? null : n;
      } else {
        payload[field] = el.value;
      }
    });

    const bulletsEl = document.getElementById('campo-resumo-bullets');
    if (bulletsEl) {
      payload.resumo_bullets = bulletsEl.value
        .split('\n')
        .map(l => l.trim())
        .filter(l => l.length > 0);
      delete payload['campo-resumo-bullets'];
    }

    const faqItems = document.querySelectorAll('#faq-editor-container .faq-editor-item');
    payload.faq = Array.from(faqItems).map(item => ({
      pergunta: item.querySelector('.faq-pergunta')?.value?.trim() || '',
      resposta: item.querySelector('.faq-resposta')?.value?.trim() || '',
    })).filter(i => i.pergunta);

    const semGabarito = [];
    const coletarQuiz = () => {
      const container = document.getElementById('quiz-perguntas-container');
      if (!container) return {};
      const perguntas = [];
      container.querySelectorAll(':scope > div').forEach(item => {
        const perguntaTexto = item.querySelector('.quiz-pergunta-texto')?.value?.trim() || '';
        const alternativas = Array.from(item.querySelectorAll('.quiz-alternativa')).map(i => i.value.trim());
        const marcada = item.querySelector('.quiz-correta:checked');
        const correta = marcada ? parseInt(marcada.value) : 0;
        if (perguntaTexto && !marcada) semGabarito.push(perguntas.length + 1);
        const explicacao = item.querySelector('.quiz-explicacao')?.value?.trim() || '';
        if (perguntaTexto) {
          perguntas.push({
            id: item.dataset.qid || crypto.randomUUID?.() || `q_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`,
            pergunta: perguntaTexto,
            alternativas,
            correta,
            explicacao
          });
        }
      });
      return perguntas.length > 0
        ? {
          ativo: true,
          tentativas_max: parseInt(document.getElementById('quiz-tentativas-max')?.value) || 3,
          pontuacao_minima: parseInt(document.getElementById('quiz-pontuacao-minima')?.value) || 70,
          visivel_leads: document.getElementById('quiz-visivel-leads')?.checked || false,
          perguntas
        }
        : {};
    };
    payload.quiz = coletarQuiz();

    const indiceBusca = _rsGerarIndiceBusca(payload);
    if (semGabarito.length) {
      alert(`❌ Marque a resposta correta nas perguntas: ${semGabarito.join(', ')}.`);
      return;
    }

    const coletarMapaMental = () => {
      const raw = document.getElementById('mm-json-input')?.value?.trim();
      if (!raw) return null;
      try {
        const obj = JSON.parse(raw);
        if (!obj.raiz?.filhos) return null;
        return {
          ...obj,
          ativo: document.getElementById('mm-ativo')?.checked || false
        };
      } catch { return null; }
    };
    payload.mapa_mental = coletarMapaMental();

    payload.blocos = coletarBlocosEdicao();

    payload.conteudo_semantico = {
      texto_completo: extrairTextoDosBlocos(payload.blocos),
      gerado_em: new Date().toISOString(),
    };

    if (payload.vitrine_leads) {
      const vitrineSnap = await db.collection('newsletters')
        .where('vitrine_leads', '==', true)
        .limit(5)
        .get();
      const outraVitrine = vitrineSnap.docs.find(d => d.id !== (docId || null));
      if (outraVitrine) {
        const dv = outraVitrine.data() || {};
        const numVitrine = dv.numero || dv.edicao || '—';
        const titVitrine = dv.titulo || '(sem título)';
        mostrarMensagem(
          `⚠️ Já existe outra edição configurada como vitrine para leads:\n\n` +
          `📰 Edição ${numVitrine} — ${titVitrine}\n\n` +
          `Desative o campo "Vitrine do app (Leads)" nessa edição antes de ativar esta como vitrine.`
        );
        return;
      }
    }

    const htmlNewsletter = payload['html_conteudo'] || "";
    const htmlCompleto = payload['conteudo_html_completo'] || "";
    const blocos = payload.blocos || [];
    if (!validarNewsletter(htmlNewsletter, blocos, 'email')) return;
    if (!validarPlaceholders(htmlNewsletter)) return;
    if (!validarNewsletter(htmlCompleto, blocos, 'app')) return;
    if (!validarPlaceholders(htmlCompleto)) return;

    const inputData = document.getElementById("data_publicacao");
    payload.data_publicacao = dateStringToLocalTimestamp(inputData?.value);

    if (isEdit && docId) {
      const frescoSnap = await db.collection('newsletters').doc(docId).get();
      const quizBanco = frescoSnap.exists ? frescoSnap.data().quiz : null;
      if (quizBanco?.tem_respostas === true && Array.isArray(quizBanco.perguntas)) {
        payload.quiz = montarQuizTravado(quizBanco, document.getElementById('quiz-perguntas-container'));
        if (!quizTravado) {
          alert('ℹ️ Este quiz recebeu respostas enquanto você editava. A estrutura e o gabarito foram mantidos; só explicações, correções de texto e "Visível p/ leads" foram aplicados.');
        }
      }
    }

    const ref = db.collection('newsletters');
    let newsletterIdFinal = docId;
    if (isEdit && docId) {
      await ref.doc(docId).set(payload, { merge: true });
    } else {
      const novoDoc = await ref.add(payload);
      newsletterIdFinal = novoDoc.id;
    }

    try {
      indiceBusca.newsletter_id = newsletterIdFinal;
      indiceBusca.enviada = isEdit ? !!data.enviada : false;
      indiceBusca.data_publicacao = payload.data_publicacao?.toDate?.()?.toISOString() || null;
      await window.supabase
        .from('chat_edicoes_indices')
        .upsert(indiceBusca, { onConflict: 'newsletter_id' });
    } catch (e) {
      console.warn('[chat] Falha ao sincronizar índice no Supabase:', e.message);
    }

    try {
      const eraVitrine = isEdit && data.vitrine_leads === true;
      const ehVitrine  = payload.vitrine_leads === true;
      if (ehVitrine && newsletterIdFinal) {
        await window.supabase
          .from('newsletter_vitrine_app')
          .upsert({ id: 1, newsletter_id: newsletterIdFinal }, { onConflict: 'id' });
      } else if (eraVitrine && !ehVitrine && newsletterIdFinal) {
        const { data: cfg } = await window.supabase
          .from('newsletter_vitrine_app')
          .select('newsletter_id')
          .eq('id', 1)
          .maybeSingle();
        if (cfg?.newsletter_id === newsletterIdFinal) {
          await window.supabase.from('newsletter_vitrine_app').delete().eq('id', 1);
        }
      }
    } catch (e) {
      console.warn('[vitrine] falha ao sincronizar newsletter_vitrine_app no Supabase:', e);
      mostrarMensagem('⚠️ Edição salva, mas houve falha ao sincronizar a vitrine no Supabase. Verifique manualmente.');
    }

    mostrarMensagem('✅ Newsletter salva com sucesso!');
    closeModal('modal-newsletter-overlay');
    carregarNewsletters();
  };

  // -----------------------------
  // ABRE O MODAL
  // -----------------------------
  openModal('modal-newsletter-overlay');

  // -----------------------------
  // CONTROLE DE STATUS
  // -----------------------------
  if (isEdit && docId) {
    _atualizarBadgeStatus(data);
    _renderHistoricoStatus(data);

    document.getElementById('btn-marcar-publicada').onclick = async () => {
      if (data.enviada) return mostrarMensagem('Esta edição já está publicada.');
      const motivo = prompt('Motivo (opcional):', 'Publicação manual no app') || '';
      await db.collection('newsletters').doc(docId).update({
        enviada: true,
        data_publicacao_app: firebase.firestore.Timestamp.now(),
        data_publicacao: firebase.firestore.Timestamp.now()
      });
      try {
        await window.supabase
          .from('chat_edicoes_indices')
          .update({ enviada: true, data_publicacao: new Date().toISOString(), atualizado_em: new Date().toISOString() })
          .eq('newsletter_id', docId);
      } catch (e) { console.warn('[chat] sync publicada:', e.message); }
      await _registrarAlteracaoStatus(docId, 'Marcada como Publicada', motivo);
      mostrarMensagem('✅ Edição marcada como publicada no app.');
      data.enviada = true;
      _atualizarBadgeStatus(data);
      _renderHistoricoStatus({ ...data, status_historico: [...(data.status_historico || []), { acao: 'Marcada como Publicada', feito_por: 'você', em: new Date().toISOString(), motivo }] });
    };

    document.getElementById('btn-marcar-enviada-email').onclick = async () => {
      const motivo = prompt('Motivo (opcional):', 'Envio de e-mail realizado') || '';
      await db.collection('newsletters').doc(docId).update({
        enviada: true,
        enviada_email: true,
        data_envio_email: firebase.firestore.Timestamp.now()
      });
      try {
        await window.supabase
          .from('chat_edicoes_indices')
          .update({ enviada: true, atualizado_em: new Date().toISOString() })
          .eq('newsletter_id', docId);
      } catch (e) { console.warn('[chat] sync enviada e-mail:', e.message); }
      await _registrarAlteracaoStatus(docId, 'Marcada como Enviada (e-mail)', motivo);
      mostrarMensagem('📧 Edição marcada como enviada por e-mail.');
      data.enviada = true;
      data.enviada_email = true;
      _atualizarBadgeStatus(data);
    };

    document.getElementById('btn-reverter-rascunho').onclick = async () => {
      if (!data.enviada && !data.enviada_email) {
        return mostrarMensagem('Esta edição já está como rascunho.');
      }
      if (!confirm('Tem certeza? A edição deixará de aparecer no app imediatamente.')) return;
      const motivo = prompt('Motivo da reversão:', 'Ajustes de conteúdo') || '';
      await db.collection('newsletters').doc(docId).update({
        enviada: false,
        enviada_email: false
      });
      try {
        await window.supabase
          .from('chat_edicoes_indices')
          .update({ enviada: false, atualizado_em: new Date().toISOString() })
          .eq('newsletter_id', docId);
      } catch (e) { console.warn('[chat] sync rascunho:', e.message); }
      await _registrarAlteracaoStatus(docId, 'Revertida para Rascunho', motivo);
      mostrarMensagem('🚫 Edição revertida para rascunho.');
      data.enviada = false;
      data.enviada_email = false;
      _atualizarBadgeStatus(data);
    };
  }

  // -----------------------------
  // CARREGA OS BLOCOS
  // -----------------------------
  if (isEdit && data.blocos) {
    setTimeout(() => carregarBlocosDaEdicao(data), 50);
  }

  // -----------------------------
  // PAINEL DE AVALIAÇÕES
  // -----------------------------
  if (isEdit && docId) {
    _renderPainelAvaliacoes(body, data);
  }
}

// ─── Painel de Avaliações da Newsletter ──────────────────────────────────────
function _renderPainelAvaliacoes(body, data) {
  const reactions = data.reactions || {};
  const niveis = [
    { key: 'excelente', emoji: '😍', label: 'Excelente' },
    { key: 'muito_bom', emoji: '👍', label: 'Muito bom' },
    { key: 'bom', emoji: '😊', label: 'Bom' },
    { key: 'regular', emoji: '😐', label: 'Regular' },
    { key: 'decepcionou', emoji: '😞', label: 'Decepcionou' },
  ];
  const total = niveis.reduce((s, n) => s + (Number(reactions[n.key]) || 0), 0);
  const painel = document.createElement('div');
  painel.style.cssText = `margin-top: 24px; padding: 18px 20px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px;`;
  let barrasHtml = niveis.map(n => {
    const count = Number(reactions[n.key]) || 0;
    const pct = total > 0 ? Math.round((count / total) * 100) : 0;
    const pctBar = total > 0 ? Math.round((count / total) * 100) : 0;
    return `
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px">
        <span style="font-size:18px;width:24px;text-align:center">${n.emoji}</span>
        <span style="width:90px;font-size:13px;color:#334155;font-weight:600">${n.label}</span>
        <div style="flex:1;background:#e2e8f0;border-radius:99px;height:10px;overflow:hidden">
          <div style="
            width:${pctBar}%;
            height:100%;
            background:${_reactionCor(n.key)};
            border-radius:99px;
            transition:width .4s ease;
          "></div>
        </div>
        <span style="width:28px;text-align:right;font-size:13px;font-weight:700;color:#334155">${count}</span>
        <span style="width:38px;font-size:11px;color:#94a3b8">(${pct}%)</span>
      </div>`;
  }).join('');
  painel.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px">
      <h3 style="margin:0;font-size:14px;font-weight:700;color:#1e293b">⭐ Avaliações desta edição</h3>
      <span style="font-size:12px;color:#64748b;font-weight:600">
        ${total > 0 ? ` ${total} avaliação${total > 1 ? 'ões' : ''} ` : 'Sem avaliações ainda'}
      </span>
    </div>
    ${total > 0 ? barrasHtml : '<p style="color:#94a3b8;font-size:13px;text-align:center;padding:12px 0">Nenhuma avaliação registrada para esta edição.</p>'}
    ${total > 0 ? `
      <div style="border-top:1px solid #e2e8f0;margin-top:10px;padding-top:10px;
        font-size:11px;color:#94a3b8;text-align:right">
        Média ponderada:
        <strong style="color:#334155;font-size:13px">${_calcularMedia(reactions, niveis).toFixed(1)} / 5.0</strong>
      </div>
    ` : ''}
  `;
  body.appendChild(painel);
}

function _reactionCor(key) {
  const cores = {
    excelente: '#22c55e',
    muito_bom: '#84cc16',
    bom: '#facc15',
    regular: '#fb923c',
    decepcionou: '#ef4444',
  };
  return cores[key] || '#94a3b8';
}

function _calcularMedia(reactions, niveis) {
  const pesos = { excelente: 5, muito_bom: 4, bom: 3, regular: 2, decepcionou: 1 };
  let soma = 0, total = 0;
  niveis.forEach(n => {
    const c = Number(reactions[n.key]) || 0;
    soma += c * (pesos[n.key] || 0);
    total += c;
  });
  return total > 0 ? soma / total : 0;
}

function montarHtmlNewsletterPreview(modo, segmento = null, bordas = false) {
  const campoHTML = document.getElementById('campo-html-newsletter');
  const campoHTMLCompleto = document.getElementById('campo-html-completo-newsletter');
  const htmlBase = campoHTML ? campoHTML.value : "";
  const htmlCompleto = campoHTMLCompleto ? campoHTMLCompleto.value : "";
  const blocos = coletarBlocosEdicao();

  let htmlBlocos = "";
  blocos.forEach(b => {
    const acesso = b.acesso || "todos";
    let conteudo = b.html || "";
    if (bordas) {
      conteudo = `
        <div style="border:2px dashed #999; padding:10px; margin:10px 0;">
          ${conteudo}
        </div>
      `;
    }
    if (modo === "puro") {
      htmlBlocos += conteudo + "\n";
      return;
    }
    if (modo === "completo") {
      htmlBlocos += conteudo + "\n";
      return;
    }
    const deveExibir =
      acesso === "todos" ||
      (acesso === "leads" && segmento === "leads") ||
      (acesso === "assinantes" && segmento === "assinantes");
    if (deveExibir) {
      htmlBlocos += conteudo + "\n";
    }
  });

  if (modo === "completo_html") {
    if (htmlCompleto.includes("{{blocos}}")) {
      return htmlCompleto.replace("{{blocos}}", htmlBlocos);
    }
    return htmlCompleto + "\n" + htmlBlocos;
  }

  if (htmlBase.includes("{{blocos}}")) {
    return htmlBase.replace("{{blocos}}", htmlBlocos);
  }

  return htmlBase + "\n" + htmlBlocos;
}

function validarNewsletter(html, blocos, tipo = 'email') {
  const erros = validarHtmlEmail(html, blocos, tipo);
  if (erros.length > 0) {
    mostrarMensagem("⚠️ Problemas encontrados no HTML:\n\n" + erros.map(e => "• " + e).join("\n"));
    return false;
  }
  return true;
}

function validarHtmlEmail(html, blocos = [], tipo = 'email') {
  const erros = [];
  const htmlLower = html.toLowerCase().trim();

  if (!htmlLower) {
    erros.push("O HTML está vazio.");
    return erros;
  }

  if (blocos.length > 0 && !html.includes("{{blocos}}")) {
    erros.push("Existem blocos cadastrados, mas o HTML não contém o marcador {{blocos}}.");
  }

  if (tipo === 'email') {
    const idxTableOpen = htmlLower.indexOf("<table");
    const idxTableClose = htmlLower.lastIndexOf("</table>");
    if (idxTableOpen === -1 || idxTableClose === -1) {
      erros.push("O HTML precisa conter uma tabela principal (<table>...</table>).");
    }

    if (idxTableClose !== -1) {
      const afterTable = htmlLower
        .substring(idxTableClose + 8)
        .replace(/<\/body>/g, '')
        .replace(/<\/html>/g, '')
        .trim();
      if (afterTable.length > 0) {
        erros.push("Há conteúdo fora da tabela principal. Todo o HTML deve estar dentro de <table>...</table>.");
      }
    }

    if (!html.includes("verNewsletterComToken.html")) {
      erros.push("O HTML não contém o link de rastreamento de clique/token.");
    } else if (htmlLower.lastIndexOf("</table>") !== -1) {
      const idxTableCloseFinal = htmlLower.lastIndexOf("</table>");
      const clickPos = html.indexOf("verNewsletterComToken.html");
      if (clickPos > idxTableCloseFinal) {
        erros.push("O link de rastreamento de clique/token está fora da tabela principal.");
      }
    }

    if (!html.includes("descadastramento")) {
      erros.push("O HTML não contém o link de descadastramento.");
    } else if (htmlLower.lastIndexOf("</table>") !== -1) {
      const idxTableCloseFinal = htmlLower.lastIndexOf("</table>");
      const descPos = html.indexOf("descadastramento");
      if (descPos > idxTableCloseFinal) {
        erros.push("O link de descadastramento está fora da tabela principal.");
      }
    }

    const qtdTrAbertas = (htmlLower.match(/<tr/g) || []).length;
    const qtdTrFechadas = (htmlLower.match(/<\/tr>/g) || []).length;
    if (qtdTrAbertas !== qtdTrFechadas) {
      erros.push(`Quantidade de <tr> abertas (${qtdTrAbertas}) e fechadas (${qtdTrFechadas}) não confere.`);
    }

    const qtdTdAbertas = (htmlLower.match(/<td/g) || []).length;
    const qtdTdFechadas = (htmlLower.match(/<\/td>/g) || []).length;
    if (qtdTdAbertas !== qtdTdFechadas) {
      erros.push(`Quantidade de <td> abertas (${qtdTdAbertas}) e fechadas (${qtdTdFechadas}) não confere.`);
    }
  }
  return erros;
}

function adicionarBlocoEdicao(bloco = {}) {
  const container = document.getElementById("container-blocos-edicao");
  if (!container) return;
  const wrapper = document.createElement("div");
  wrapper.className = "bloco-edicao";
  wrapper.style.border = "1px solid #ccc";
  wrapper.style.padding = "8px";
  wrapper.style.marginBottom = "8px";
  wrapper.style.borderRadius = "4px";
  wrapper.style.background = "#fafafa";

  const inputTitulo = document.createElement("input");
  inputTitulo.type = "text";
  inputTitulo.placeholder = "Título do bloco (opcional)";
  inputTitulo.style.width = "100%";
  inputTitulo.style.marginBottom = "5px";
  inputTitulo.value = bloco.titulo || "";
  inputTitulo.dataset.blocoField = "titulo";
  wrapper.appendChild(inputTitulo);

  const rowSelects = document.createElement("div");
  rowSelects.style.cssText = "display:flex;gap:6px;margin-bottom:5px";

  const selectTipo = document.createElement("select");
  selectTipo.style.cssText = "flex:1;font-size:12px;padding:3px";
  selectTipo.dataset.blocoField = "tipo";
  selectTipo.title = "Tipo do bloco";
  selectTipo.innerHTML = `<option value="">— Tipo —</option> <option value="chamada">📢 Chamada</option> <option value="destaque">⭐ Destaque</option> <option value="analise">📊 Análise</option> <option value="dados">📋 Dados</option> <option value="cta">🎯 CTA</option>`;
  selectTipo.value = bloco.tipo || "";
  rowSelects.appendChild(selectTipo);

  const selectAcesso = document.createElement("select");
  selectAcesso.style.cssText = "flex:1;font-size:12px;padding:3px";
  selectAcesso.dataset.blocoField = "acesso";
  selectAcesso.title = "Quem pode ver";
  selectAcesso.innerHTML = `<option value="todos">👥 Todos</option> <option value="leads">🔓 Leads</option> <option value="assinantes">🔒 Assinantes</option>`;
  selectAcesso.value = bloco.acesso || "todos";
  rowSelects.appendChild(selectAcesso);

  const selectDestino = document.createElement("select");
  selectDestino.style.cssText = "flex:1;font-size:12px;padding:3px";
  selectDestino.dataset.blocoField = "destino";
  selectDestino.title = "Onde aparece";
  selectDestino.innerHTML = `<option value="email+app">📧+📱 E-mail e App</option> <option value="app">📱 Só App</option> <option value="email">📧 Só E-mail</option>`;
  selectDestino.value = bloco.destino || "email+app";
  rowSelects.appendChild(selectDestino);

  wrapper.appendChild(rowSelects);

  const taBloco = document.createElement("textarea");
  taBloco.rows = 5;
  taBloco.style.width = "100%";
  taBloco.placeholder = "HTML do bloco...";
  taBloco.value = bloco.html || "";
  taBloco.dataset.blocoField = "html";
  wrapper.appendChild(taBloco);

  const btnRemover = document.createElement("button");
  btnRemover.type = "button";
  btnRemover.innerText = "Remover bloco";
  btnRemover.style.marginTop = "5px";
  btnRemover.style.background = "#bbb";
  btnRemover.onclick = () => container.removeChild(wrapper);
  wrapper.appendChild(btnRemover);

  container.appendChild(wrapper);
}

function coletarBlocosEdicao() {
  const container = document.getElementById("container-blocos-edicao");
  if (!container) return [];
  const blocos = [];
  const wrappers = container.querySelectorAll(".bloco-edicao");
  wrappers.forEach(w => {
    const bloco = {};
    w.querySelectorAll("[data-bloco-field]").forEach(el => {
      bloco[el.dataset.blocoField] = el.value;
    });
    const vazio =
      (!bloco.titulo || bloco.titulo.trim() === "") &&
      (!bloco.html || bloco.html.trim() === "");
    if (!vazio) {
      bloco.acesso = bloco.acesso || "todos";
      blocos.push(bloco);
    }
  });
  return blocos;
}

async function carregarBlocosDoTemplateNaEdicao(templateId) {
  const snap = await db.collection('templates_newsletter').doc(templateId).get();
  if (!snap.exists) return;
  const template = snap.data();
  const container = document.getElementById("container-blocos-edicao");
  container.innerHTML = "";
  if (Array.isArray(template.blocos)) {
    template.blocos.forEach(b => adicionarBlocoEdicao(b));
  }
}

function carregarBlocosDaEdicao(data) {
  const container = document.getElementById("container-blocos-edicao");
  container.innerHTML = "";
  if (Array.isArray(data.blocos)) {
    data.blocos.forEach(b => adicionarBlocoEdicao(b));
  }
}

function _atualizarBadgeStatus(data) {
  const badge = document.getElementById('status-badge-news');
  if (!badge) return;
  if (data.enviada_email) {
    badge.textContent = '📧 Enviada por e-mail';
    badge.style.background = '#dbeafe';
    badge.style.color = '#1e40af';
  } else if (data.enviada) {
    badge.textContent = '✅ Publicada no app';
    badge.style.background = '#dcfce7';
    badge.style.color = '#166534';
  } else {
    badge.textContent = '📝 Rascunho';
    badge.style.background = '#fef3c7';
    badge.style.color = '#92400e';
  }
}

function _renderHistoricoStatus(data) {
  const el = document.getElementById('status-historico-news');
  if (!el) return;
  const hist = Array.isArray(data.status_historico) ? data.status_historico : [];
  if (!hist.length) {
    el.innerHTML = '<em style="color:#94a3b8">Nenhuma alteração registrada.</em>';
    return;
  }
  el.innerHTML = hist.slice().reverse().map(h =>
    `<div style="padding:4px 0;border-bottom:1px dashed #e2e8f0;font-size:11px">
      <strong>${h.acao}</strong> por ${h.feito_por}
      <span style="color:#94a3b8">· ${new Date(h.em).toLocaleString('pt-BR')}</span>
      ${h.motivo ? `<div style="color:#64748b;margin-top:2px">↳ ${h.motivo}</div>` : ''}
    </div>`
  ).join('');
}

async function _registrarAlteracaoStatus(docId, acao, motivo = '') {
  const usuario = JSON.parse(localStorage.getItem('usuarioLogado') || '{}');
  const feitoPor = usuario.nome || usuario.email || 'Desconhecido';
  const registro = {
    acao,
    feito_por: feitoPor,
    em: new Date().toISOString(),
    motivo: motivo.trim()
  };
  const snap = await db.collection('newsletters').doc(docId).get();
  const atual = snap.data() || {};
  const hist = Array.isArray(atual.status_historico) ? atual.status_historico : [];
  hist.push(registro);
  await db.collection('newsletters').doc(docId).update({
    status_historico: hist
  });
}