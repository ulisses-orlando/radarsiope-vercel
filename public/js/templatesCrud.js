/* ============================================================================
   TEMPLATESCRUD.JS — CRUD de Templates de Newsletter (extraído de main.js)
   ----------------------------------------------------------------------------
   Responsável por:
     • carregarTemplatesNewsletter() ......... lista da aba "Templates de Newsletters"
     • abrirModalTemplateNewsletter() ........ criar/editar/duplicar template
     • Blocos do template (coletarBlocosNewsletter + função legada comentada)
     • previewSegmentado() ................... preview como Lead / Assinante / puro
     • validarTemplate() ..................... validação específica de template
     • duplicar / excluir / filtrar templates

   DEPENDÊNCIAS (carregadas antes no admin.html):
     • firebase-init.js ...................... window.db
     • admin.html (inline) ................... openModal(), closeModal()
     • js/functions.js ......................... mostrarMensagem(), validarPlaceholders(),
                                               sanitizeHtml(), validarPlaceholdersNoTemplate(),
                                               converterTextoParaHtml(), generateUUID()
     • js/newsletterCrud.js .................. validarHtmlEmail() (usada em validarTemplate)
     • js/TemplatesNewsletter.js ............. initBlocosDragAndDrop()
     • main.js ............................... generateTextField(), generateTextAreaField(),
                                               generateSelectField(), generateCheckboxField()
   ============================================================================ */

async function carregarTemplatesNewsletter() {
  const tbody = document.getElementById('lista-templates-newsletter');
  if (!tbody) return;
  tbody.innerHTML = '';

  const snap = await db.collection('templates_newsletter').orderBy('nome').get();
  snap.forEach(doc => {
    const d = doc.data() || {};
    const tr = document.createElement('tr');

    const criadoEm = d.criado_em?.toDate ? d.criado_em.toDate().toLocaleDateString() : '-';

    tr.innerHTML = `
      <td>${d.nome || ''}</td>
      <td>${d.descricao || '-'}</td>
      <td>${d.tipo || '-'}</td>
      <td>${d.classificacao || '-'}</td>
      <td>${d.ativo ? '✅' : '❌'}</td>
      <td>${criadoEm}</td>
      <td>
        <span class="icon-btn" title="Editar" onclick="abrirModalTemplateNewsletter('${doc.id}', true)">✏️</span>
        <span class="icon-btn" title="Excluir" onclick="confirmarExclusaoTemplateNewsletter('${doc.id}','${(d.nome || '').replace(/'/g, "\\'")}')">🗑️</span>
        <span class="icon-btn" title="Duplicar" onclick="duplicarTemplateNewsletter('${doc.id}')">📄</span>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

async function duplicarTemplateNewsletter(templateId) {
  const snap = await db.collection('templates_newsletter').doc(templateId).get();
  if (!snap.exists) {
    mostrarMensagem("Template original não encontrado.");
    return;
  }

  const original = snap.data();
  const copia = {
    ...original,
    nome: `${original.nome || 'Template'} (cópia)`,
    criado_em: new Date()
  };

  abrirModalTemplateNewsletter(null, false, copia);
}

function filtrarTemplatesNewsletter() {
  const filtro = document.getElementById('busca-templates-newsletter').value.toLowerCase();
  document.querySelectorAll('#lista-templates-newsletter tr').forEach(tr => {
    tr.style.display = Array.from(tr.children).some(td => td.innerText.toLowerCase().includes(filtro)) ? '' : 'none';
  });
}

function confirmarExclusaoTemplateNewsletter(id, nome) {
  abrirConfirmacao(`Deseja excluir o template "${nome}"?`, async () => {
    await db.collection('templates_newsletter').doc(id).delete();
    carregarTemplatesNewsletter();
  });
}



async function abrirModalTemplateNewsletter(docId = null, isEdit = false, dadosPrePreenchidos = {}) {

  let data = dadosPrePreenchidos || {};
  if (isEdit && docId) {
    const snap = await db.collection('templates_newsletter').doc(docId).get();
    data = snap.exists ? snap.data() : {};
  }

  const title = document.getElementById('modal-edit-title');
  const body = document.getElementById('modal-edit-body');
  document.getElementById("modal-edit-save").style.display = "inline-block";
  title.innerText = isEdit ? 'Editar Template de Newsletter' : 'Novo Template de Newsletter';
  body.innerHTML = '';

  // Campos principais
  // body.appendChild(generateTextField('nome', data.nome || ''));
  const nomeField = generateTextField('nome', data.nome || '');
  nomeField.style.marginTop = isEdit ? '160px' : '10px';
  body.appendChild(nomeField);
  body.appendChild(generateTextAreaField('descricao', data.descricao || '', 'Descrição do template'));

  const tiposSnap = await db.collection('tipo_newsletters').orderBy('nome').get();
  const tipos = tiposSnap.docs.map(doc => doc.data().nome);
  body.appendChild(generateSelectField('tipo', tipos, data.tipo || '', 'Tipo de newsletter'));

  body.appendChild(generateSelectField('classificacao', ['Básica', 'Premium'], data.classificacao || '', 'Classificação'));
  body.appendChild(generateCheckboxField('ativo', 'Template ativo?', data.ativo ?? true));

  // Seletor de lead para visualização
  const seletorLead = document.createElement('select');
  seletorLead.id = 'seletor-lead-preview';
  seletorLead.style.width = '100%';
  seletorLead.style.marginTop = '10px';
  seletorLead.innerHTML = `<option value="">Selecione um usuário para visualizar</option>`;
  const leadsSnap = await db.collection('leads').orderBy('nome').limit(50).get();
  leadsSnap.forEach(doc => {
    const d = doc.data();
    seletorLead.innerHTML += `<option value="${doc.id}">${d.nome} (${d.email})</option>`;
  });
  body.appendChild(seletorLead);

  // Explicação dos placeholders
  const explicacao = document.createElement('div');
  explicacao.innerHTML = gerarHtmlPlaceholdersExpandivel();
  body.appendChild(explicacao);

  const lbl = document.createElement('label');
  lbl.innerText = 'Conteudo do HTML';
  lbl.style.marginTop = "15px";
  body.appendChild(lbl);

  // Campo HTML base (compatibilidade com o que já existe)
  const ta = document.createElement('textarea');
  ta.rows = 10;
  ta.style.width = '100%';
  ta.dataset.fieldName = 'html_base';
  ta.id = 'campo-html-template';
  ta.value = data.html_base || '';
  body.appendChild(ta);

  const btnGerarHtml = document.createElement('button');
  btnGerarHtml.type = 'button';
  btnGerarHtml.innerText = '🛠️ Gerar HTML';
  btnGerarHtml.style.marginLeft = '8px';
  btnGerarHtml.onclick = () => {
    try {
      const campo = document.getElementById('campo-html-template');
      if (!campo) return mostrarMensagem('Campo de HTML não encontrado.');
      const convertido = converterTextoParaHtml(campo.value);
      campo.value = convertido;
      mostrarMensagem('HTML gerado e sanitizado.');
    } catch (e) {
      console.error('Erro ao gerar HTML:', e);
      mostrarMensagem('Erro ao gerar HTML. Veja console.');
    }
  };
  body.appendChild(btnGerarHtml);

  // 🔹 Seção NOVA: blocos de conteúdo
  const tituloBlocos = document.createElement('h4');
  tituloBlocos.innerText = "Blocos de conteúdo (opcional)";
  tituloBlocos.style.marginTop = "15px";
  body.appendChild(tituloBlocos);

  const descBlocos = document.createElement('p');
  descBlocos.style.fontSize = "13px";
  descBlocos.style.color = "#555";
  descBlocos.innerHTML = `
    Você pode dividir o conteúdo em blocos e definir quem pode ver cada um:
    <strong>Todos</strong>, <strong>Leads</strong> ou <strong>Assinantes</strong>.<br>
    Se nenhum bloco for cadastrado, será usado o HTML base acima.
  `;
  body.appendChild(descBlocos);

  const btnAddBloco = document.createElement('button');
  btnAddBloco.type = "button";
  btnAddBloco.innerText = "➕ Adicionar bloco";
  btnAddBloco.style.marginBottom = "10px";
  btnAddBloco.onclick = () => adicionarBlocoNewsletter();
  body.appendChild(btnAddBloco);

  const containerBlocos = document.createElement('div');
  containerBlocos.id = "container-blocos-newsletter";
  containerBlocos.style.border = "1px solid #ddd";
  containerBlocos.style.padding = "10px";
  containerBlocos.style.borderRadius = "4px";
  containerBlocos.style.maxHeight = "300px";
  containerBlocos.style.overflowY = "auto";
  body.appendChild(containerBlocos);

  // inicializa drag & drop (garante que o listener seja registrado apenas uma vez)
  if (typeof initBlocosDragAndDrop === 'function') {
    initBlocosDragAndDrop();
  }

  // Se já existirem blocos no template, renderiza
  if (Array.isArray(data.blocos) && data.blocos.length > 0) {
    data.blocos.forEach((b, idx) => {
      adicionarBlocoNewsletter(b, idx);
    });
  }

  // ✅ BOTÃO DE PREVIEW COMPLETO
  const btnPreview = document.createElement('button');
  btnPreview.innerText = '👁️ Visualizar HTML (com blocos)';
  btnPreview.style.marginTop = '10px';
  btnPreview.type = "button";

  btnPreview.onclick = async () => {
    const leadId = document.getElementById('seletor-lead-preview')?.value;
    if (!leadId) return mostrarMensagem("Selecione um usuário para visualizar.");

    const leadSnap = await db.collection('leads').doc(leadId).get();
    if (!leadSnap.exists) return mostrarMensagem("Usuário não encontrado.");

    const dados = leadSnap.data();
    dados.edicao = "001";
    dados.tipo = document.querySelector('[data-field-name="tipo"]')?.value || "Institucional";
    dados.titulo = "Pré-visualização do Template";
    dados.data_publicacao = new Date();

    // ✅ Coleta blocos do template
    const blocos = coletarBlocosNewsletter();

    let htmlFinal = "";

    let htmlBase = document.getElementById('campo-html-template').value || "";
    let htmlBlocos = "";

    // ✅ Monta blocos com bordas e numeração
    blocos.forEach((b, i) => {
      const cor =
        b.acesso === "assinantes" ? "#2e7d32" :
          b.acesso === "leads" ? "#ff9800" :
            "#1976d2";

      htmlBlocos += `
        <div style="border:2px dashed ${cor}; padding:10px; margin:15px 0; border-radius:6px;">
          <div style="font-size:12px; color:${cor}; margin-bottom:5px;">
            <strong>Bloco ${i + 1}</strong> — acesso: ${b.acesso}
          </div>
          ${b.html || ""}
        </div>
      `;
    });

    // ✅ Se o template tiver {{blocos}}, substitui
    if (htmlBase.includes("{{blocos}}")) {
      htmlFinal = htmlBase.replace("{{blocos}}", htmlBlocos);
    } else {
      // ✅ Caso contrário, adiciona no final
      htmlFinal = htmlBase + "\n" + htmlBlocos;
    }

    if (!validarPlaceholders(htmlFinal)) {
      // interrompe o processo se houver placeholders inválidos
      return;
    }

    // ✅ Aplica placeholders
    htmlFinal = aplicarPlaceholders(htmlFinal, dados);

    // ✅ Exibe no modal
    const iframe = document.getElementById('iframe-html-preview');
    iframe.srcdoc = htmlFinal;

    openModal('modal-html-preview');
  };

  body.appendChild(btnPreview);

  // ✅ Preview como Lead
  const btnPreviewLead = document.createElement('button');
  btnPreviewLead.innerText = '👤 Visualizar como Lead';
  btnPreviewLead.style.marginLeft = '10px';
  btnPreviewLead.onclick = () => previewSegmentado("leads");
  body.appendChild(btnPreviewLead);

  // ✅ Preview como Assinante
  const btnPreviewAssinante = document.createElement('button');
  btnPreviewAssinante.innerText = '⭐ Visualizar como Assinante';
  btnPreviewAssinante.style.marginLeft = '10px';
  btnPreviewAssinante.onclick = () => previewSegmentado("assinantes");
  body.appendChild(btnPreviewAssinante);

  // ✅ Preview HTML puro
  const btnPreviewPuro = document.createElement('button');
  btnPreviewPuro.innerText = '🧪 Visualizar HTML puro';
  btnPreviewPuro.style.marginLeft = '10px';
  btnPreviewPuro.onclick = () => previewSegmentado("puro");
  body.appendChild(btnPreviewPuro);

  // Botão de salvar
  document.getElementById('modal-edit-save').onclick = async () => {
    try {
      // coleta campos do modal (ignora explicitamente 'versoes' se existir)
      const payload = {};
      const body = document.getElementById('modal-edit-body');

      body.querySelectorAll('[data-field-name]').forEach(el => {
        const name = el.dataset.fieldName;
        if (name === 'versoes') return; // NÃO incluir versoes no payload
        payload[name] = el.type === 'checkbox' ? el.checked : el.value;
      });

      // coleta blocos já normalizados
      const blocosBrutos = coletarBlocosNewsletter() || [];

      // sanitiza html_base
      payload.html_base = sanitizeHtml(payload.html_base || "");

      // valida placeholders no html_base
      if (!validarPlaceholders(payload.html_base)) return;

      const placeholdersPermitidos = null;
      if (!validarPlaceholdersNoTemplate(payload.html_base, placeholdersPermitidos)) return;

      // normaliza e sanitiza blocos
      payload.blocos = blocosBrutos.map((b, i) => {
        const id = b.id || generateUUID();
        const ordem = Number.isFinite(b.ordem) ? b.ordem : i;
        const titulo = (b.titulo || "").toString().trim();
        const acesso = ['todos', 'leads', 'assinantes'].includes(b.acesso) ? b.acesso : 'todos';
        const htmlSanitizado = sanitizeHtml(b.html || "");

        if (!validarPlaceholders(htmlSanitizado)) {
          throw new Error(`Placeholders inválidos no bloco "${titulo || id}"`);
        }
        if (!validarPlaceholdersNoTemplate(htmlSanitizado, placeholdersPermitidos)) {
          throw new Error(`Placeholders não permitidos no bloco "${titulo || id}"`);
        }

        return { id, ordem, titulo, acesso, html: htmlSanitizado };
      });

      // metadados
      const agora = firebase && firebase.firestore && firebase.firestore.Timestamp
        ? firebase.firestore.Timestamp.now()
        : new Date();

      if (!payload.criado_em) payload.criado_em = agora;
      payload.atualizado_em = agora;

      const usuarioLogado = JSON.parse(localStorage.getItem("usuarioLogado") || "null");
      if (usuarioLogado?.email) payload.atualizado_por = usuarioLogado.email;

      const ref = db.collection('templates_newsletter');
      if (isEdit && docId) {
        await ref.doc(docId).set(payload, { merge: true });
      } else {
        await ref.add(payload);
      }

      mostrarMensagem('✅ Template salvo com sucesso.');
      closeModal('modal-edit-overlay');
      carregarTemplatesNewsletter();
    } catch (err) {
      console.error('Erro ao salvar template:', err);
      mostrarMensagem('❌ Erro ao salvar template. Veja console para detalhes.');
    }
  };
  openModal('modal-edit-overlay');
}

function validarTemplate(html, blocos) {
  let erros = validarHtmlEmail(html, blocos);

  // Templates NÃO podem ter pixel
  erros = erros.filter(e => !e.includes("pixel"));

  // Templates NÃO podem ter click
  erros = erros.filter(e => !e.includes("clique"));

  // Templates NÃO podem ter descadastramento
  erros = erros.filter(e => !e.includes("descadastramento"));

  if (erros.length > 0) {
    mostrarMensagem("⚠️ Problemas encontrados no template:\n\n" + erros.map(e => "• " + e).join("\n"));
    return false;
  }

  return true;
}

function previewSegmentado(tipo) {
  const blocos = coletarBlocosNewsletter();
  let htmlBase = document.getElementById('campo-html-template').value || "";
  let htmlBlocos = "";

  blocos.forEach(b => {
    if (tipo === "puro" || b.acesso === "todos" || b.acesso === tipo) {
      htmlBlocos += b.html || "";
    }
  });

  let htmlFinal = "";

  if (htmlBase.includes("{{blocos}}")) {
    htmlFinal = htmlBase.replace("{{blocos}}", htmlBlocos);
  } else {
    htmlFinal = htmlBase + "\n" + htmlBlocos;
  }

  if (!validarPlaceholders(htmlFinal)) {
    // interrompe o processo se houver placeholders inválidos
    return;
  }
  const iframe = document.getElementById('iframe-html-preview');
  iframe.srcdoc = htmlFinal;

  openModal('modal-html-preview');
}

/*
function adicionarBlocoNewsletter(bloco = {}, index = null) {
  const container = document.getElementById("container-blocos-newsletter");
  if (!container) return;

  const wrapper = document.createElement("div");
  wrapper.className = "bloco-newsletter";
  wrapper.style.border = "1px solid #ccc";
  wrapper.style.padding = "8px";
  wrapper.style.marginBottom = "8px";
  wrapper.style.borderRadius = "4px";
  wrapper.style.background = "#fafafa";

  const idx = index ?? Date.now(); // identificador simples

  // Título do bloco
  const inputTitulo = document.createElement("input");
  inputTitulo.type = "text";
  inputTitulo.placeholder = "Título do bloco (opcional)";
  inputTitulo.style.width = "100%";
  inputTitulo.style.marginBottom = "5px";
  inputTitulo.value = bloco.titulo || "";
  inputTitulo.dataset.blocoField = "titulo";
  wrapper.appendChild(inputTitulo);

  // Select de acesso
  const selectAcesso = document.createElement("select");
  selectAcesso.style.width = "100%";
  selectAcesso.style.marginBottom = "5px";
  selectAcesso.dataset.blocoField = "acesso";

  const opcoes = [
    { value: "todos", label: "Todos" },
    { value: "leads", label: "Somente leads" },
    { value: "assinantes", label: "Somente assinantes" }
  ];

  selectAcesso.innerHTML = opcoes
    .map(opt => `<option value="${opt.value}">${opt.label}</option>`)
    .join("");

  selectAcesso.value = bloco.acesso || "todos";
  wrapper.appendChild(selectAcesso);

  // Área HTML do bloco
  const taBloco = document.createElement("textarea");
  taBloco.rows = 5;
  taBloco.style.width = "100%";
  taBloco.placeholder = "HTML do bloco...";
  taBloco.value = bloco.html || "";
  taBloco.dataset.blocoField = "html";
  wrapper.appendChild(taBloco);

  // Botão remover
  const btnRemover = document.createElement("button");
  btnRemover.type = "button";
  btnRemover.innerText = "Remover bloco";
  btnRemover.style.marginTop = "5px";
  btnRemover.style.background = "#bbb";
  btnRemover.onclick = () => {
    container.removeChild(wrapper);
  };
  wrapper.appendChild(btnRemover);

  container.appendChild(wrapper);
}
*/
function coletarBlocosNewsletter() {
  const container = document.getElementById("container-blocos-newsletter");
  if (!container) return [];

  const blocos = [];
  const wrappers = container.querySelectorAll(".bloco-newsletter");

  wrappers.forEach(w => {
    const bloco = {};
    w.querySelectorAll("[data-bloco-field]").forEach(el => {
      const field = el.dataset.blocoField;
      bloco[field] = el.value;
    });

    // Ignora blocos totalmente vazios
    const isVazio =
      (!bloco.titulo || bloco.titulo.trim() === "") &&
      (!bloco.html || bloco.html.trim() === "");

    if (!isVazio) {
      bloco.acesso = bloco.acesso || "todos";
      blocos.push(bloco);
    }
  });

  return blocos;
}
