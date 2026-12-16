/* ======================
   CONFIG FIREBASE
   ====================== */
const db = window.db;

let filtroAvaliacao = "todos";
let filtroTipoSolicitacao = "todos";
let filtroPeriodoAvaliacoes = "todos";
let filtroPerfilAvaliacoes = "todos";
let paginaAtual = 1;
let historicoDocs = [];
let totalUsuarios = 0;
let totalPaginas = 0;
let termoBuscaUsuario = "";
const limitePorPagina = 10;

const momentosEnvio = [
  // ——— Entrada e fluxo inicial ———
  { valor: "primeiro_contato", descricao: "📩 Primeiro contato via formulário de captura" },
  { valor: "pos_cadastro_assinante", descricao: "🎉 Após cadastro e ativação da assinatura" },
  { valor: "pos_envio_newsletter_1", descricao: "📰 Após envio da 1ª edição da newsletter" },
  { valor: "pos_envio_newsletter_2", descricao: "📰 Após envio da 2ª edição da newsletter" },
  { valor: "pos_envio_primeira_newsletter_regular", descricao: "📰 Primeira newsletter recebida junto com os demais assinantes" },

  // ——— Reengajamento ———
  { valor: "sem_interacao_7_dias", descricao: "⏳ Sem interação por 7 dias" },
  { valor: "sem_interacao_14_dias", descricao: "⏳ Sem interação por 14 dias" },

  // ——— Ciclo financeiro/contratual ———
  { valor: "renovacao_assinatura", descricao: "🔄 Renovação da assinatura confirmada" },
  { valor: "parcela_em_atraso", descricao: "💳 Parcela em atraso detectada" },
  { valor: "assinatura_cancelada", descricao: "❌ Assinatura cancelada" },

  // ——— Inclusões novas ———
  { valor: "aniversario_assinatura", descricao: "🎂 Aniversário da assinatura (1 ano ou mais)" },
  { valor: "upgrade_plano", descricao: "🚀 Upgrade de plano realizado" },
  { valor: "suporte_resolvido", descricao: "✅ Solicitação de suporte resolvida" },

  // ——— Interesses ———
  { valor: "interesse_capacitacao", descricao: "🎓 Interesse marcado: Capacitação" },
  { valor: "interesse_consultoria", descricao: "🧭 Interesse marcado: Consultoria" },
  { valor: "interesse_siope", descricao: "📊 Interesse marcado: SIOPE" },
  { valor: "interesse_fundeb", descricao: "📊 Interesse marcado: FUNDEB" },
  { valor: "interesse_cacs", descricao: "📊 Interesse marcado: CACS" },
  { valor: "interesse_salario-educacao", descricao: "📊 Interesse marcado: SALÁRIO-EDUCAÇÃO" },

  // ——— Uso manual/padrão ———
  { valor: "resposta_personalizada_manual", descricao: "✍️ Resposta manual personalizada" },
  { valor: "padrao", descricao: "📌 Resposta padrão para envio manual" },

  // ——— Solicitação de acesso trial ———
  { valor: "acesso_trial", descricao: "✍️ Solicitação de acesso trial" },
  { valor: "limite_acesso_trial", descricao: "✍️ Solicitação de acesso trial excedido" },
  { valor: "acesso_trial_recorrente", descricao: "✍️ Solicitação de acesso trial recorrente" }
];

function filtrarPerfilAvaliacoes(perfil) {
  filtroPerfilAvaliacoes = perfil;
  carregarRelatorioAvaliacoes();
}

function filtrarPeriodoAvaliacoes(dias) {
  filtroPeriodoAvaliacoes = dias;
  carregarRelatorioAvaliacoes();
}

function filtrarAvaliacoes(tipo) {
  filtroAvaliacao = tipo;
  carregarRelatorioAvaliacoes();
}

function filtrarTipoSolicitacao(tipo) {
  filtroTipoSolicitacao = tipo;
  carregarRelatorioAvaliacoes();
}

function formatarData(dataStr) {
  if (!dataStr) return "-";
  const d = new Date(dataStr);
  if (isNaN(d)) return dataStr;
  return d.toLocaleString("pt-BR", {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

/* ======================
   CRUD USUÁRIOS
   ====================== */

async function abrirModalCriarUsuario(dadosIniciais = {}, leadId = null) {
  const body = document.getElementById('modal-edit-body');
  body.innerHTML = '';
  document.getElementById('modal-edit-title').innerText = 'Novo Usuário';

  body.appendChild(generateTextField('nome', dadosIniciais.nome || ''));
  body.appendChild(generateTextField('email', dadosIniciais.email || ''));
  body.appendChild(generateDomainSelect('tipo_perfil', ['secretario', 'tecnico', 'cidadao', 'contador', 'CACS'], dadosIniciais.tipo_perfil || 'contador'));

  // ✅ Insere os campos UF e Município e guarda a função de validação
  const validarLocalizacao = await inserirCamposUfMunicipio(body, dadosIniciais.cod_uf, dadosIniciais.cod_municipio);

  body.appendChild(generateBooleanSelect('ativo', true));

  openModal('modal-edit-overlay');

  document.getElementById('modal-edit-save').onclick = async () => {
    const fields = body.querySelectorAll('[data-field-name]');
    let data = {};
    fields.forEach(f => {
      let val = f.value;
      if (f.tagName === 'SELECT' && (val === 'true' || val === 'false')) val = (val === 'true');
      data[f.dataset.fieldName] = val;
    });

    // Captura UF e Município
    const cod_uf = document.getElementById("uf").value;
    const municipioSelect = document.getElementById("municipio");
    const cod_municipio = municipioSelect.value;
    const nome_municipio = municipioSelect.options[municipioSelect.selectedIndex]?.textContent || null;

    // ✅ Valida e coleta UF e Município
    const localizacao = validarLocalizacao();
    if (!localizacao) return;

    data.cod_uf = cod_uf;
    data.cod_municipio = cod_municipio;
    data.nome_municipio = nome_municipio;

    document.getElementById("uf").style.border = "1px solid #ccc";
    document.getElementById("municipio").style.border = "1px solid #ccc";

    // Verifica duplicidade de e-mail
    const email = data.email?.trim().toLowerCase();
    if (!email) {
      mostrarMensagem("E-mail é obrigatório.");
      return;
    }

    const snap = await db.collection("usuarios").where("email", "==", email).limit(1).get();
    if (!snap.empty) {
      mostrarMensagem("Já existe um usuário cadastrado com este e-mail.");
      return;
    }

    data.data_cadastro = new Date();
    data.nome_lowercase = dadosIniciais.nome ? dadosIniciais.nome.toLowerCase() : "";

    const novoUsuarioRef = await db.collection('usuarios').add(data);
    const usuarioId = novoUsuarioRef.id;

    if (leadId) {
      await db.collection("leads").doc(leadId).update({
        usuario_vinculado: {
          id: usuarioId,
          nome: data.nome,
          email: data.email,
          data_vinculo: new Date()
        },
        status: "Convertido"
      });

      const usuarioLogado = JSON.parse(localStorage.getItem("usuarioLogado"));
      const feitoPor = usuarioLogado?.nome || usuarioLogado?.email || "Desconhecido";

      await db.collection("leads").doc(leadId).collection("interacoes").add({
        tipo: "vinculacao",
        feito_por: feitoPor,
        data: new Date(),
        usuario_vinculado: {
          id: usuarioId,
          nome: data.nome
        }
      });

      document.getElementById("modal-vincular-lead").style.display = "none";
      carregarLeads();
      mostrarMensagem("✅ Usuário criado e lead vinculado com sucesso!");
    } else {
      carregarUsuariosComFiltro();
      mostrarMensagem("✅ Usuário criado com sucesso!");
    }

    closeModal('modal-edit-overlay');
  };
}

async function abrirModalEditarUsuario(id) {
  document.getElementById("modal-edit-save").style.display = "inline-block";

  const doc = await db.collection('usuarios').doc(id).get();
  const d = doc.data();
  const body = document.getElementById('modal-edit-body');
  body.innerHTML = '';
  document.getElementById('modal-edit-title').innerText = 'Editar Usuário';

  body.appendChild(generateTextField('nome', d.nome));
  body.appendChild(generateTextField('email', d.email));
  body.appendChild(generateDomainSelect('tipo_perfil', ['secretario', 'tecnico', 'contador', 'pesquisador', 'cacs', 'cidadao'], d.tipo_perfil));
  const validarLocalizacao = await inserirCamposUfMunicipio(body, d.cod_uf, d.cod_municipio);
  body.appendChild(generateBooleanSelect('ativo', d.ativo));

  openModal('modal-edit-overlay');
  document.getElementById("modal-edit-save").style.display = "inline-block";

  document.getElementById('modal-edit-save').onclick = async () => {
    const fields = body.querySelectorAll('[data-field-name]');
    let data = {};
    fields.forEach(f => {
      let val = f.value;
      if (f.tagName === 'SELECT' && (val === 'true' || val === 'false')) val = (val === 'true');
      data[f.dataset.fieldName] = val;
    });
    // 🔍 Verifica se o e-mail já está em uso por outro usuário
    const email = data.email?.trim().toLowerCase();
    if (!email) {
      mostrarMensagem("E-mail é obrigatório.");
      return;
    }

    const snap = await db.collection("usuarios").where("email", "==", email).limit(1).get();
    if (!snap.empty) {
      const usuarioEncontrado = snap.docs[0];
      if (usuarioEncontrado.id !== id) {
        mostrarMensagem("Já existe outro usuário cadastrado com este e-mail.");
        return;
      }
    }

    const localizacao = validarLocalizacao();
    if (!localizacao) return;

    data.cod_uf = localizacao.cod_uf;
    data.cod_municipio = localizacao.cod_municipio;
    data.nome_municipio = localizacao.nome_municipio;
    data.nome_lowercase = data.nome ? data.nome.toLowerCase() : "";

    await db.collection('usuarios').doc(id).update(data);
    closeModal('modal-edit-overlay');
    carregarUsuariosComFiltro();
  };
}

function confirmarExclusaoUsuario(id, nome) {
  abrirConfirmacao(`Deseja excluir o usuário "${nome}"?`, async () => {
    await db.collection('usuarios').doc(id).delete();
    carregarUsuariosComFiltro();
  });
}

// Funções auxiliares de validação e modal
function mostrarErros(erros) {
  const modal = document.getElementById("alert-modal");
  const lista = document.getElementById("alert-list");

  // Limpa lista
  lista.innerHTML = "";

  // Adiciona cada erro
  erros.forEach(err => {
    const li = document.createElement("li");
    li.textContent = err;
    lista.appendChild(li);
  });

  // Mostra modal
  modal.style.display = "flex";
}

function fecharModal() {
  document.getElementById("alert-modal").style.display = "none";
}

async function gerarRelatorioPreferencias() {
  const select = document.getElementById("filtro-cad-tipo-newsletter");
  const filtroSelecionado = select.value;

  // 🔄 Recria o combo se necessário
  if (select && select.options.length <= 1) {
    select.innerHTML = '<option value="">Todos</option>';

    const tiposSnap = await db.collection("tipo_newsletters").get();
    const nomesUnicos = new Set();

    tiposSnap.forEach(doc => {
      const data = doc.data();
      const nome = (data.nome || "").trim();
      if (nome && !nomesUnicos.has(nome.toLowerCase())) {
        nomesUnicos.add(nome.toLowerCase());

        const opt = document.createElement("option");
        opt.value = nome.toLowerCase();
        opt.innerText = nome;
        select.appendChild(opt);
      }
    });
  }

  // ✅ Lista de tipos únicos
  const tipos = Array.from(new Set(
    Array.from(select.options)
      .map(opt => opt.value)
      .filter(v => v && v !== "")
  ));

  const mapa = {};
  tipos.forEach(tipo => mapa[tipo] = []);

  const usuariosSnap = await db.collection("usuarios").get();
  const totalUsuarios = usuariosSnap.size;

  // 🔄 Cria barra de progresso
  let progressBar = document.getElementById("progress-relatorio");
  if (!progressBar) {
    progressBar = document.createElement("progress");
    progressBar.id = "progress-relatorio";
    progressBar.max = totalUsuarios;
    progressBar.value = 0;
    progressBar.style.width = "100%";
    progressBar.style.margin = "10px 0";
    select.parentNode.insertBefore(progressBar, select.nextSibling);
  }

  let processados = 0;

  for (const usuarioDoc of usuariosSnap.docs) {
    const usuarioId = usuarioDoc.id;
    const usuarioNome = usuarioDoc.data().nome || usuarioId;

    // 🔄 Executa consultas em paralelo
    const [prefsSnap, assinaturaSnap] = await Promise.all([
      db.collection("usuarios").doc(usuarioId).collection("preferencias_newsletter").get(),
      db.collection("usuarios").doc(usuarioId).collection("assinaturas").get()
    ]);

    const assinaturas = assinaturaSnap.docs.map(doc => doc.data());

    for (const doc of prefsSnap.docs) {
      const tipo = doc.id.toLowerCase();
      if (mapa[tipo]) {
        const assinaturaDoTipo = assinaturas.find(a => a.tipo_newsletter?.toLowerCase() === tipo);

        let planoNome = "(sem plano)";
        let status = "-";
        let dataInicio = "-";

        if (assinaturaDoTipo) {
          status = assinaturaDoTipo.status || "-";
          dataInicio = assinaturaDoTipo.data_inicio
            ? formatDateBR(assinaturaDoTipo.data_inicio)
            : "-";

          if (assinaturaDoTipo.plano_id) {
            const planoDoc = await db.collection("planos").doc(assinaturaDoTipo.plano_id).get();
            if (planoDoc.exists) planoNome = planoDoc.data().nome;
          }
        }

        mapa[tipo].push({
          nome: usuarioNome,
          plano: planoNome,
          status,
          dataInicio,
        });
      }
    }

    // 🔄 Atualiza progresso
    processados++;
    progressBar.value = processados;
  }

  // ✅ Renderiza o relatório
  const tbody = document.getElementById("tabela-relatorio-por-tipo");
  tbody.innerHTML = "";

  for (const tipo of tipos) {
    if (filtroSelecionado && tipo !== filtroSelecionado) continue;

    const tr = document.createElement("tr");

    const tdTipo = document.createElement("td");
    tdTipo.innerText = tipo;
    tr.appendChild(tdTipo);

    const tdUsuarios = document.createElement("td");

    const resumo = document.createElement("div");
    resumo.innerHTML = `<strong>${mapa[tipo].length}</strong> usuário(s)`;

    const lista = document.createElement("div");
    lista.style.marginTop = "6px";
    lista.style.padding = "6px";
    lista.style.background = "#f9f9f9";
    lista.style.border = "1px solid #ddd";
    lista.style.borderRadius = "6px";
    lista.style.display = "none";

    mapa[tipo].forEach((u) => {
      const item = document.createElement("div");
      item.innerHTML = `
        <div><strong>${u.nome}</strong></div>
        <div style="font-size:0.9em;color:#555">
          Plano: ${u.plano} | Status: ${u.status} | Início: ${u.dataInicio}
        </div>
        <hr style="margin:6px 0">
      `;
      lista.appendChild(item);
    });

    const toggleBtn = document.createElement("button");
    toggleBtn.innerText = "👁️ Ver usuários";
    toggleBtn.style.marginTop = "6px";
    toggleBtn.onclick = () => {
      lista.style.display = lista.style.display === "none" ? "block" : "none";
      toggleBtn.innerText = lista.style.display === "none" ? "👁️ Ver usuários" : "🔽 Ocultar";
    };

    tdUsuarios.appendChild(resumo);
    if (mapa[tipo].length > 0) {
      tdUsuarios.appendChild(toggleBtn);
      tdUsuarios.appendChild(lista);
    }

    tr.appendChild(tdUsuarios);
    tbody.appendChild(tr);
  }

  // 🔄 Remove barra ao final
  progressBar.remove();
}

async function gerarRelatorioPorUsuario() {
  const tbody = document.getElementById("tabela-relatorio-usuarios");
  tbody.innerHTML = "";

  try {
    const usuariosSnap = await db.collection("usuarios").get();

    usuariosSnap.forEach((doc) => {
      const usuarioId = doc.id;
      const data = doc.data();
      const nome = data.nome || usuarioId;
      const email = data.email || "-";

      const tr = document.createElement("tr");

      const tdNome = document.createElement("td");
      tdNome.innerText = nome;
      tr.appendChild(tdNome);

      const tdEmail = document.createElement("td");
      tdEmail.innerText = email;
      tr.appendChild(tdEmail);

      const tdAcoes = document.createElement("td");
      const btn = document.createElement("button");
      btn.innerText = "👁️ Ver detalhes";
      btn.onclick = () => mostrarRelatorioUsuario(usuarioId, nome);
      tdAcoes.appendChild(btn);
      tr.appendChild(tdAcoes);

      tbody.appendChild(tr);
    });
  } catch (e) {
    console.error("Erro ao carregar usuários:", e);
    tbody.innerHTML = "<tr><td colspan='3'>Erro ao carregar usuários.</td></tr>";
  }
}

async function mostrarRelatorioUsuario(usuarioId, nomeExibido) {
  const container = document.getElementById("detalhes-relatorio-usuario");
  container.style.display = "block"; // 🔑 torna visível somente após clique
  container.innerHTML = "<p>🔄 Carregando...</p>";

  const prefsSnap = await db
    .collection("usuarios")
    .doc(usuarioId)
    .collection("preferencias_newsletter")
    .get();

  const assinaturaSnap = await db
    .collection("usuarios")
    .doc(usuarioId)
    .collection("assinaturas")
    .get();

  const assinaturas = assinaturaSnap.docs.map(doc => ({
    ...doc.data(),
    id: doc.id
  }));

  const tipos = prefsSnap.docs.map(doc => doc.id);

  let html = `
    <div style="display:flex; justify-content:space-between; align-items:center;">
      <h4 style="margin:0">${nomeExibido}</h4>
      <button onclick="fecharDetalhesUsuario()" style="background:#eee; border:1px solid #ccc; border-radius:4px; padding:4px 8px; cursor:pointer;">✖ Fechar</button>
    </div>
    <p><strong>Preferências:</strong> ${tipos.length > 0 ? tipos.join(", ") : "(nenhuma)"}</p>
  `;

  for (const tipo of tipos) {
    html += `<div style="margin-top:12px"><strong>${tipo}</strong>`;

    const relacionadas = assinaturas.filter(a => a.tipo_newsletter?.toLowerCase() === tipo.toLowerCase());

    if (relacionadas.length === 0) {
      html += `<p style="color:#888;font-style:italic">Nenhuma assinatura encontrada para esta preferência.</p>`;
    } else {
      for (const a of relacionadas) {
        let planoNome = "(sem plano)";
        if (a.plano_id) {
          const planoDoc = await db.collection("planos").doc(a.plano_id).get();
          if (planoDoc.exists) planoNome = planoDoc.data().nome;
        }

        const status = a.status || "-";
        const dataInicio = a.data_inicio ? formatDateBR(a.data_inicio) : "-";

        html += `
          <div style="margin-left:12px;padding:6px;border-left:3px solid #ccc;margin-bottom:8px">
            <p><strong>Status:</strong> ${status} <strong> Plano:</strong> ${planoNome} <strong> Início:</strong> ${dataInicio}</p>
          </div>
        `;
      }
    }

    html += `</div>`;
  }

  container.innerHTML = html;
}

// 🔹 Função para fechar painel
function fecharDetalhesUsuario() {
  const container = document.getElementById("detalhes-relatorio-usuario");
  container.style.display = "none";
  container.innerHTML = ""; // limpa conteúdo
}

function filtrarRelatorioUsuarios() {
  const termo = document.getElementById("busca-relatorio-usuario").value.toLowerCase();
  const linhas = document.querySelectorAll("#tabela-relatorio-usuarios tr");

  linhas.forEach((tr) => {
    const nome = tr.children[0].innerText.toLowerCase();
    const email = tr.children[1].innerText.toLowerCase();
    const match = nome.includes(termo) || email.includes(termo);
    tr.style.display = match ? "" : "none";
  });
}

async function montarComboTiposNewsletter() {
  const select = document.getElementById("filtro-cad-tipo-newsletter");

  // ✅ Evita recriar se já tem mais de 1 opção
  if (select.options.length > 1) return;

  select.innerHTML = '<option value="">Todos</option>';

  const tiposSnap = await db.collection("tipo_newsletters").get();
  const nomesUnicos = new Set();

  tiposSnap.forEach(doc => {
    const data = doc.data();
    const nome = (data.nome || "").trim();
    if (nome && !nomesUnicos.has(nome.toLowerCase())) {
      nomesUnicos.add(nome.toLowerCase());

      const opt = document.createElement("option");
      opt.value = nome.toLowerCase();
      opt.innerText = nome;
      select.appendChild(opt);
    }
  });
}

async function carregarRelatorioAvaliacoes() {
  const tbody = document.getElementById("tabela-avaliacoes");
  tbody.innerHTML = "";

  const snapshot = await db.collection("usuarios").get();

  snapshot.forEach(async doc => {
    const usuario = doc.data();
    const perfil = usuario.tipo_perfil?.toLowerCase() || "indefinido";

    if (filtroPerfilAvaliacoes !== "todos" && perfil !== filtroPerfilAvaliacoes) return;

    const solicitacoes = await db.collection("usuarios")
      .doc(doc.id)
      .collection("solicitacoes")
      .where("avaliacao", "in", filtroAvaliacao === "todos" ? ["positivo", "negativo"] : [filtroAvaliacao])
      .orderBy("data_solicitacao", "desc")
      .get();

    solicitacoes.forEach(solicitacao => {
      const s = solicitacao.data();
      const tipoSolicitacao = s.tipo?.toLowerCase() || "outros";
      const dataSolicitacao = new Date(s.data_solicitacao);

      if (filtroTipoSolicitacao !== "todos" && tipoSolicitacao !== filtroTipoSolicitacao) return;

      if (filtroPeriodoAvaliacoes !== "todos") {
        const diasLimite = parseInt(filtroPeriodoAvaliacoes);
        const hoje = new Date();
        const limite = new Date(hoje.getTime() - diasLimite * 24 * 60 * 60 * 1000);
        if (dataSolicitacao < limite) return;
      }

      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${usuario.nome || doc.id}</td>
        <td>${usuario.tipo_perfil || "-"}</td>
        <td>${s.tipo}</td>
        <td>${s.status}</td>
        <td>${s.avaliacao === "positivo" ? "👍 Positiva" : "👎 Negativa"}</td>
        <td>${formatarData(s.data_solicitacao)}</td>
      `;
      tbody.appendChild(tr);
    });
  });
}

async function carregarInteracoesAuditoria() {
  const container = document.getElementById("tabela-interacoes");
  container.innerHTML = "<p>🔄 Carregando interações...</p>";

  const tipoFiltro = document.getElementById("filtro-tipo")?.value?.trim().toLowerCase();
  const feitoPorFiltro = document.getElementById("filtro-feito-por")?.value?.trim().toLowerCase();
  const leadFiltro = document.getElementById("filtro-lead")?.value?.trim().toLowerCase();

  try {
    let query = db.collectionGroup("interacoes").orderBy("data", "desc").limit(200);

    if (tipoFiltro) query = query.where("tipo_lower", "==", tipoFiltro);
    if (feitoPorFiltro) query = query.where("feito_por_lower", "==", feitoPorFiltro);
    // ⚠️ Para leadFiltro, como não temos o nome do lead dentro da interação,
    // seria interessante salvar `leadNome` também dentro do documento de interação.

    const snap = await query.get();
    let interacoes = snap.docs.map(doc => {
      const interacao = doc.data();
      return {
        tipo: interacao.tipo,
        feito_por: interacao.feito_por,
        data: interacao.data?.toDate(),
        leadId: doc.ref.parent.parent.id, // pega o ID do lead pai
        usuario_vinculado: interacao.usuario_vinculado || null
      };
    });

    // Filtro por nome do lead (se armazenado dentro da interação)
    if (leadFiltro) {
      interacoes = interacoes.filter(i => i.leadNome?.toLowerCase().includes(leadFiltro));
    }

    let html = `
      <table>
        <thead>
          <tr>
            <th>Data</th>
            <th>Tipo</th>
            <th>Feito por</th>
            <th>Lead</th>
            <th>Usuário vinculado</th>
          </tr>
        </thead>
        <tbody>
    `;

    for (const item of interacoes) {
      html += `
        <tr>
          <td>${item.data?.toLocaleString() || "-"}</td>
          <td>${item.tipo || "-"}</td>
          <td>${item.feito_por || "-"}</td>
          <td>${item.leadId}</td>
          <td>${item.usuario_vinculado?.nome || "-"}</td>
        </tr>
      `;
    }

    html += "</tbody></table>";
    container.innerHTML = html;
  } catch (err) {
    console.error("Erro ao carregar interações:", err);
    container.innerHTML = "<p>❌ Erro ao carregar interações.</p>";
  }
}

/* ======================
   FILTROS DE BUSCA
   ====================== */
function filtrarUsuarios() {
  const filtro = document.getElementById('busca-usuarios').value.toLowerCase();
  document.querySelectorAll('#lista-usuarios tr').forEach(tr => {
    tr.style.display = tr.innerText.toLowerCase().includes(filtro) ? '' : 'none';
  });
}

async function carregarTemas_noticias() {
  const snap = await db.collection("temas_noticias").orderBy("prioridade").get();
  const temas = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));

  const tabela = document.getElementById("tabela-temas");
  tabela.innerHTML = `

    <tbody>
      ${temas.map(t => `
        <tr>
          <td>${t.nome}</td>
          <td>${t.palavras_chave.join(", ")}</td>
          <td>${t.prioridade}</td>
          <td>
            <div style="display:flex;align-items:center;gap:6px;">
              <div style="width:16px;height:16px;border-radius:4px;background:${t.cor};border:1px solid #ccc  ;"></div>
              <span>${t.cor}</span>
            </div>
          </td>
          <td>${t.ativo ? "✅" : "❌"}</td>
          <td>
            <button onclick="editarTema('${t.id}')">✏️</button>
            <button onclick="confirmarexcluirTema('${t.id}','${t.nome}')">🗑️</button>
          </td>
        </tr>
      `).join("")}
    </tbody>
  `;
}

async function editarTema(id) {
  const modal = document.getElementById("modal-tema");
  const body = document.getElementById("modal-tema-body");

  if (id) {
    const doc = await db.collection("temas_noticias").doc(id).get();
    if (!doc.exists) {
      mostrarMensagem("Tema não encontrado.");
      return;
    }

    const dados = doc.data();

    body.innerHTML = `
      <label for="nome">Nome do tema:</label>
      <input id="nome" type="text" value="${dados.nome}" required style="width:100%;margin-bottom:10px">

      <label for="palavras_chave">Palavras-chave (separadas por vírgula):</label>
      <input id="palavras_chave" type="text" value="${dados.palavras_chave.join(", ")}" required style="width:100%;margin-bottom:10px">

      <label for="prioridade">Prioridade:</label>
      <input id="prioridade" type="number" value="${dados.prioridade}" style="width:100%;margin-bottom:10px">
  
      <label for="cor">Cor do tema:</label>
      <input type="color" id="cor" value="${dados.cor || "#cccccc"}">

      <label for="ativo" style="display:block;margin-top:10px;">Ativo:</label>
      <select id="ativo" style="width:100%;margin-bottom:10px">
        <option value="true" ${dados.ativo ? "selected" : ""}>Sim</option>
        <option value="false" ${!dados.ativo ? "selected" : ""}>Não</option>
      </select>

      <button onclick="salvarTema('${id}')">💾 Salvar</button>
    `;
  } else {
    // Novo tema
    body.innerHTML = `
      <label for="nome">Nome do tema:</label>
      <input id="nome" type="text" required style="width:100%;margin-bottom:10px">

      <label for="palavras_chave">Palavras-chave (separadas por vírgula):</label>
      <input id="palavras_chave" type="text" required style="width:100%;margin-bottom:10px">

      <label for="prioridade">Prioridade:</label>
      <input id="prioridade" type="number" value="1" style="width:100%;margin-bottom:10px">

      <label for="ativo" style="display:block;margin-top:10px;">Ativo:</label>
      <select id="ativo" style="width:100%;margin-bottom:10px">
        <option value="true">Sim</option>
        <option value="false">Não</option>
      </select>

      <button onclick="salvarTema()">💾 Salvar</button>
    `;
  }

  modal.style.display = "flex";
}

async function salvarTema(id) {
  const nome = document.getElementById("nome").value;
  const palavras_chave = document.getElementById("palavras_chave").value;
  const prioridade = document.getElementById("prioridade").value;
  const ativo = document.getElementById("ativo").value;
  const cor = document.getElementById("cor").value;

  const idFinal = id || Date.now().toString();

  await db.collection("temas_noticias").doc(idFinal).set({
    nome,
    palavras_chave: palavras_chave.split(",").map(p => p.trim()).filter(Boolean),
    prioridade: parseInt(prioridade),
    ativo: ativo === "true",
    cor
  });

  fecharModalTema();
  carregarTemas_noticias();
}

function confirmarexcluirTema(id, nome) {
  abrirConfirmacao(`Deseja excluir o tema "${nome}"?`, async () => {
    await db.collection('temas_noticias').doc(id).delete();
    carregarTemas_noticias();
  });
}

function fecharModalTema() {
  document.getElementById("modal-tema").style.display = "none";
}

async function carregarrespostas_automaticas() {
  const container = document.getElementById("respostas_automaticas");
  container.innerHTML = ""; // limpa

  // Cabeçalho
  const header = document.createElement("div");
  header.style.display = "flex";
  header.style.justifyContent = "space-between";
  header.style.alignItems = "center";

  const titulo = document.createElement("h2");
  titulo.innerText = "✉️ Respostas Automáticas";

  const novoBtn = document.createElement("button");
  novoBtn.innerText = "➕ Nova Resposta";
  novoBtn.onclick = () => editarResposta(null);

  header.appendChild(titulo);
  header.appendChild(novoBtn);
  container.appendChild(header);

  // Lista e form
  const lista = document.createElement("div");
  lista.id = "lista-respostas";
  container.appendChild(lista);

  const formContainer = document.createElement("div");
  formContainer.id = "form-resposta-container";
  formContainer.style.marginTop = "30px";
  container.appendChild(formContainer);

  const snap = await db.collection("respostas_automaticas").get();
  const respostas = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));

  const duplicadas = respostas.filter((r, i, arr) =>
    arr.findIndex(x =>
      x.tipo === r.tipo &&
      x.momento_envio === r.momento_envio &&
      x.titulo === r.titulo
    ) !== i
  );

  // Tabela de listagem
  const tabela = document.createElement("table");
  tabela.style.width = "100%";
  tabela.innerHTML = `
    <thead>
      <tr>
        <th>Tipo</th>
        <th>Título</th>
        <th>Ativo</th>
        <th>Automático</th>
        <th>Momento</th>
        <th>Ação</th>
      </tr>
    </thead>
    <tbody>
      ${respostas.map(r => `
        <tr>
          <td>${r.tipo || "—"}</td>
          <td>${r.titulo}</td>
          <td>${r.ativo ? "✅" : "❌"}</td>
          <td>${r.enviar_automaticamente ? "✅" : "❌"}</td>
          <td>${momentosEnvio.find(m => m.valor === r.momento_envio)?.descricao || "—"}</td>
          <td>
            <button onclick="editarResposta('${r.id}')">✏️</button>
            <button onclick="confirmarexcluirResposta('${r.id}','${r.titulo}')">🗑️</button>
          </td>
        </tr>
      `).join("")}
    </tbody>
  `;
  document.getElementById("lista-respostas").appendChild(tabela);
}

async function editarResposta(id) {
  const modal = document.getElementById("modalrespostaauto");
  const body = document.getElementById("modalrespostaauto-body");

  modal.style.display = "flex";
  body.innerHTML = "<h3>" + (id ? "Editar Resposta" : "Nova Resposta") + "</h3>";

  let dados = { id: "", titulo: "", mensagem_html: "", ativo: true, enviar_automaticamente: true };
  if (id) {
    const doc = await db.collection("respostas_automaticas").doc(id).get();
    if (doc.exists) dados = { id: doc.id, ...doc.data() };
  }

  body.innerHTML += `
    <form id="form-resposta-automatica">
      <label for="tipo">Tipo de Resposta:</label>
      <select id="tipo" required style="width:100%;margin-bottom:10px">
        <option value="">Selecione...</option>
      </select>

      <label for="titulo">Título:</label>
      <input type="text" id="titulo" required style="width:100%;margin-bottom:10px" value="${dados.titulo || ""}">
      <br>
      <label for="momento_envio">Momento de envio:</label>
      
      <select id="momento_envio" required style="width:100%;margin-bottom:10px">
        <option value="">Selecione o momento...</option>
      </select>

      <label for="mensagem_html">Mensagem (HTML):</label>
      <textarea id="mensagem_html" rows="8" required style="width:100%;margin-bottom:10px">${dados.mensagem_html || ""}</textarea>

      <label for="ativo">Ativo:</label>
      <select id="ativo" style="width:100%;margin-bottom:10px">
        <option value="true" ${dados.ativo ? "selected" : ""}>Sim</option>
        <option value="false" ${!dados.ativo ? "selected" : ""}>Não</option>
      </select>

      <label for="enviar_automaticamente">Enviar automaticamente?</label>
      <select id="enviar_automaticamente" style="width:100%;margin-bottom:10px">
        <option value="true" ${dados.enviar_automaticamente ? "selected" : ""}>Sim</option>
        <option value="false" ${!dados.enviar_automaticamente ? "selected" : ""}>Não</option>
      </select>

      <button type="submit">💾 Salvar</button>
      <button type="button" onclick="visualizarHTML()">👁️ Visualizar HTML</button>
      <p id="status-resposta" style="margin-top:10px;font-weight:bold"></p>
    </form>
    <div id="preview-html" style="margin-top:20px;border:1px solid #ccc;padding:10px;display:none"></div>
  `;

  // Preencher tipos de newsletter
  const select = document.getElementById("tipo");
  const snap = await db.collection("tipo_newsletters").get();
  const tipos = snap.docs.map(doc => doc.data().nome).filter(Boolean);
  tipos.forEach(tipo => {
    const opt = document.createElement("option");
    opt.value = tipo;
    opt.textContent = tipo;
    if (dados.tipo === tipo) opt.selected = true;
    select.appendChild(opt);
  });

  const selectMomento = document.getElementById("momento_envio");
  momentosEnvio.forEach(m => {
    const opt = document.createElement("option");
    opt.value = m.valor;
    opt.textContent = m.descricao;
    if (dados.momento_envio === m.valor) opt.selected = true;
    selectMomento.appendChild(opt);
  });

  document.getElementById("form-resposta-automatica").addEventListener("submit", async (e) => {
    e.preventDefault();
    const tipo = document.getElementById("tipo").value.trim();
    const titulo = document.getElementById("titulo").value.trim();
    const mensagem_html = document.getElementById("mensagem_html").value.trim();
    const ativo = document.getElementById("ativo").value === "true";
    const enviar_automaticamente = document.getElementById("enviar_automaticamente").value === "true";
    const momento_envio = document.getElementById("momento_envio").value;

    const existe = await db.collection("respostas_automaticas")
      .where("tipo", "==", tipo)
      .where("momento_envio", "==", momento_envio)
      .where("titulo", "==", titulo)
      .get();

    if (!id && !existe.empty) {
      document.getElementById("status-resposta").innerText = "⚠️ Já existe uma resposta com esse tipo, momento e título.";
      return;
    }

    try {
      if (dados.id) {
        // Atualização
        await db.collection("respostas_automaticas").doc(dados.id).update({
          tipo,
          titulo,
          mensagem_html,
          ativo,
          enviar_automaticamente,
          momento_envio
        });
      } else {
        // Novo cadastro
        await db.collection("respostas_automaticas").add({
          tipo,
          titulo,
          mensagem_html,
          ativo,
          enviar_automaticamente,
          momento_envio
        });
      }

      document.getElementById("status-resposta").innerText = "✅ Resposta salva com sucesso!";
      fecharModalRespostaAuto();
      carregarrespostas_automaticas();
    } catch (error) {
      console.error("Erro ao salvar resposta:", error);
      document.getElementById("status-resposta").innerText = "❌ Erro ao salvar resposta.";
    }
  });
}

function visualizarHTML() {
  const html = document.getElementById("mensagem_html").value;
  const modal = document.getElementById("modal-preview-html");
  const content = document.getElementById("preview-html-content");
  content.innerHTML = html;
  modal.style.display = "flex";
}

function fecharModalPreview() {
  document.getElementById("modal-preview-html").style.display = "none";
}

function fecharModalRespostaAuto() {
  const modal = document.getElementById("modalrespostaauto");
  if (modal) modal.style.display = "none";
}

function confirmarexcluirResposta(id, nome) {
  abrirConfirmacao(`Deseja excluir a resposta automática "${nome}"?`, async () => {
    await db.collection('respostas_automaticas').doc(id).delete();
    carregarrespostas_automaticas();
  });
}

document.getElementById('usuarios').addEventListener('click', () => {
  // Limpa apenas a seção de usuários
  const usuariosSection = document.getElementById('usuarios');
  if (usuariosSection) {
    //usuariosSection.querySelector('#lista-usuarios').innerHTML = '';
    usuariosSection.querySelector('#status-consulta').textContent = '';
    usuariosSection.querySelector('#btn-listar').disabled = false;
    usuariosSection.querySelector('#btn-anterior').disabled = true;
    usuariosSection.querySelector('#btn-proxima').disabled = true;
    usuariosSection.querySelector('#btn-primeira').disabled = true;
  }
});

// paginaAtual, historicoDocs, totalUsuarios, totalPaginas declarados no topo do arquivo

async function carregarUsuariosComFiltro() {
  const tbody = document.getElementById('lista-usuarios');
  const status = document.getElementById('status-consulta');

  tbody.innerHTML = '';
  status.textContent = `Consultando página ${paginaAtual}...`;

  const statusFiltro = document.getElementById('filtro-status').value;
  const filtrarVencidos = document.getElementById('filtro-vencidos').checked;
  const filtrarSemValor = document.getElementById('filtro-semvalor').checked;
  const filtrarSolicitacoes = document.getElementById('filtro-solicitacoes').checked;

  let query = db.collection('usuarios').orderBy('nome');

  if (termoBuscaUsuario) {
    query = db.collection('usuarios')
      .orderBy('nome_lowercase')
      .startAt(termoBuscaUsuario.toLowerCase())
      .endAt(termoBuscaUsuario.toLowerCase() + '\uf8ff');
  } else {
    query = query.limit(limitePorPagina);
    if (historicoDocs[paginaAtual - 1]) {
      query = query.startAfter(historicoDocs[paginaAtual - 1]);
    }
  }

  const snap = await query.get();
  const docs = snap.docs;

  if (docs.length === 0) {
    status.textContent = "🚫 Nenhum registro encontrado.";
    return;
  }

  if (!termoBuscaUsuario) {
    historicoDocs[paginaAtual] = docs[docs.length - 1];
    paginaAtual++;
  }

  const hoje = new Date();

  // 🔁 Processar usuários em paralelo
  const usuariosProcessados = await Promise.all(docs.map(async (doc, index) => {
    const d = doc.data();

    if (statusFiltro === "ativo" && !d.ativo) return null;
    if (statusFiltro === "inativo" && d.ativo) return null;

    const ref = db.collection("usuarios").doc(doc.id);

    const [solicitacoesSnap, pagamentosSnap] = await Promise.all([
      ref.collection("solicitacoes").where("status", "in", ["pendente", "aberta"]).get(),
      ref.collection("pagamentos").get()
    ]);

    const temSolicitacoesPendentes = !solicitacoesSnap.empty;

    let temParcelasVencidas = false;
    let temParcelasAGerar = pagamentosSnap.empty;

    pagamentosSnap.forEach(p => {
      const pd = p.data();
      if (pd.status !== "pago" && pd.data_pagamento?.toDate() < hoje) {
        temParcelasVencidas = true;
      }
      if (!pd.valor) {
        temParcelasAGerar = true;
      }
    });

    if (filtrarVencidos && !temParcelasVencidas) return null;
    if (filtrarSemValor && !temParcelasAGerar) return null;
    if (filtrarSolicitacoes && !temSolicitacoesPendentes) return null;

    return {
      doc,
      index,
      d,
      temParcelasVencidas,
      temParcelasAGerar,
      temSolicitacoesPendentes
    };
  }));

  // 🔁 Renderizar usuários válidos
  usuariosProcessados.forEach((usuario, i) => {
    if (!usuario) return;

    const { doc, index, d, temParcelasVencidas, temParcelasAGerar, temSolicitacoesPendentes } = usuario;

    const tr = document.createElement('tr');
    tr.style.backgroundColor = index % 2 === 0 ? '#ffffff' : '#5facdf5d';

    let corFaixa = null;
    if (temParcelasVencidas) corFaixa = "red";
    else if (temSolicitacoesPendentes) corFaixa = "orange";
    else if (temParcelasAGerar) corFaixa = "blue";

    if (corFaixa) {
      tr.style.boxShadow = `inset 6px 0 0 0 ${corFaixa}`;
    }

    tr.innerHTML = `
      <td>${d.nome || ''}</td>
      <td>${d.email || ''}</td>
      <td>${d.cod_uf || '-'}</td> 
      <td>${d.nome_municipio || '-'}</td> 
      <td>${d.tipo_perfil || ''}</td>
      <td>${d.ativo ? 'Sim' : 'Não'}</td>
      <td>
        ${temParcelasVencidas ? '<span style="color:red" title="Parcelas vencidas">🔴</span>' : ''}
        ${temSolicitacoesPendentes ? '<span style="color:orange" title="Solicitações pendentes">🟠</span>' : ''}
        ${temParcelasAGerar ? '<span style="color:blue" title="Parcelas a gerar">🔵</span>' : ''}
      </td>
      <td style="white-space:nowrap">
        <button onclick="abrirDrawerUsuario('${doc.id}')"
          style="padding:5px 12px;background:#0284c7;color:#fff;border:none;
          border-radius:6px;cursor:pointer;font-size:12px;font-weight:700;margin-right:4px">
          👁️ Abrir
        </button>
        <span class="icon-btn" title="Excluir Usuário" onclick="confirmarExclusaoUsuario('${doc.id}','${(d.nome || '').replace(/'/g, "\\'")}')">🗑️</span>
        <span class="icon-btn" title="Logs de Acesso" onclick="abrirSubcolecao('${doc.id}','logs_acesso')">📜</span>
      </td>`;

    tbody.appendChild(tr);
  });

  status.textContent = termoBuscaUsuario
    ? `🔎 ${docs.length} resultado(s) para "${termoBuscaUsuario}"`
    : `Página ${paginaAtual - 1} de ${totalPaginas}`;

  document.getElementById('btn-proxima').disabled = false;
  document.getElementById('btn-anterior').disabled = false;
  document.getElementById('btn-primeira').disabled = false;
  document.getElementById('btn-listar').disabled = false;
}

async function iniciarConsultaUsuarios() {
  paginaAtual = 1;
  historicoDocs = [];
  document.getElementById('lista-usuarios').innerHTML = '';
  document.getElementById('status-consulta').textContent = "⏳ Contando registros...";
  document.getElementById('btn-proxima').disabled = true;
  document.getElementById('btn-anterior').disabled = true;
  document.getElementById('btn-primeira').disabled = true;
  document.getElementById('btn-listar').disabled = true;

  termoBuscaUsuario = document.getElementById("busca-usuarios").value.trim();

  await contarUsuariosComFiltro();
  carregarUsuariosComFiltro();
}

async function contarUsuariosComFiltro() {
  const statusFiltro = document.getElementById('filtro-status').value;
  const filtrarVencidos = document.getElementById('filtro-vencidos').checked;
  const filtrarSemValor = document.getElementById('filtro-semvalor').checked;
  const filtrarSolicitacoes = document.getElementById('filtro-solicitacoes').checked;
  const termoBusca = document.getElementById('busca-usuarios').value.trim().toLowerCase();
  const barra = document.getElementById('barra-progresso');

  barra.style.display = 'block';
  barra.value = 0;

  let query = db.collection('usuarios');

  if (termoBusca) {
    query = query
      .orderBy('nome_lowercase')
      .startAt(termoBusca)
      .endAt(termoBusca + '\uf8ff');
  }

  if (statusFiltro === "ativo") query = query.where("ativo", "==", true);
  if (statusFiltro === "inativo") query = query.where("ativo", "==", false);

  const snap = await query.get();
  const docs = snap.docs;
  const totalDocs = docs.length;
  let contador = 0;

  for (let i = 0; i < totalDocs; i++) {
    const doc = docs[i];
    const d = doc.data();
    const ref = doc.ref;

    let temSolicitacoesPendentes = false;
    let temParcelasVencidas = false;
    let temParcelasAGerar = false;

    // 🔍 Só consulta subcoleções se necessário
    const promises = [];

    if (filtrarSolicitacoes) {
      promises.push(
        ref.collection("solicitacoes")
          .where("status", "in", ["pendente", "aberta"])
          .limit(1)
          .get()
          .then(snap => {
            temSolicitacoesPendentes = !snap.empty;
          })
      );
    }

    if (filtrarVencidos || filtrarSemValor) {
      promises.push(
        ref.collection("pagamentos")
          .get()
          .then(snap => {
            const hoje = new Date();
            if (snap.empty) {
              temParcelasAGerar = true;
            } else {
              snap.forEach(p => {
                const pd = p.data();
                if (pd.status !== "pago" && pd.data_pagamento?.toDate() < hoje) {
                  temParcelasVencidas = true;
                }
                if (!pd.valor) {
                  temParcelasAGerar = true;
                }
              });
            }
          })
      );
    }

    await Promise.all(promises);

    // Aplicar filtros complexos
    if (filtrarVencidos && !temParcelasVencidas) continue;
    if (filtrarSemValor && !temParcelasAGerar) continue;
    if (filtrarSolicitacoes && !temSolicitacoesPendentes) continue;

    contador++;
    barra.value = Math.round((i / totalDocs) * 100);
  }

  barra.style.display = 'none';
  totalUsuarios = contador;
  totalPaginas = Math.ceil(contador / limitePorPagina);
}

function abrirPainelGestao() {
  // Oculta outras seções, se necessário
  document.querySelectorAll('section').forEach(sec => sec.style.display = 'none');

  // Exibe o painel
  document.getElementById('painel-gestao').style.display = 'block';
  atualizarGraficosPorPeriodo();
}

async function carregarResumoUsuarios(periodoDias = 30) {
  const dataMinima = getDataMinima(periodoDias);
  const usuariosRef = db.collection('usuarios');

  let ativos = 0;
  let inativos = 0;

  const snap = await usuariosRef.get();
  snap.forEach(doc => {
    const d = doc.data();
    const dataCadastro = d.data_cadastro?.toDate?.() || new Date(d.data_cadastro);
    if (!dataCadastro || dataCadastro < dataMinima) return;

    if (d.ativo) {
      ativos++;
    } else {
      inativos++;
    }
  });

  if (window.graficoUsuarios) {
    graficoUsuarios.data.datasets[0].data = [ativos, inativos];
    graficoUsuarios.update();
  }
}

async function carregarResumoLeads(periodoDias = 30) {
  const dataMinima = getDataMinima(periodoDias);
  const leadsSnap = await db.collection("leads")
    .where("data_criacao", ">=", dataMinima)
    .get();

  const contagem = {
    "Novo": 0,
    "Em contato": 0,
    "Negociando": 0,
    "Convertido": 0,
    "Descartado": 0,
    "Trial enviado": 0
  };

  leadsSnap.forEach(doc => {
    const status = doc.data().status;
    if (contagem.hasOwnProperty(status)) {
      contagem[status]++;
    }
  });

  if (window.graficoLeads) {
    graficoLeads.data.datasets[0].data = [
      contagem["Novo"],
      contagem["Em contato"],
      contagem["Negociando"],
      contagem["Convertido"],
      contagem["Descartado"],
      contagem["Trial enviado"]
    ];
    graficoLeads.update();
  }

}

async function carregarResumoPagamentos(periodoDias = 30) {
  const dataMinima = getDataMinima(periodoDias);
  const usuariosSnap = await db.collection("usuarios").get();

  const contagem = {
    pago: 0,
    pendente: 0,
    cancelado: 0
  };

  await Promise.all(usuariosSnap.docs.map(async usuarioDoc => {
    const pagamentosSnap = await usuarioDoc.ref
      .collection("pagamentos")
      .where("data_pagamento", ">=", dataMinima)
      .get();

    pagamentosSnap.forEach(doc => {
      const status = doc.data().status?.toLowerCase();
      if (contagem.hasOwnProperty(status)) {
        contagem[status]++;
      }
    });
  }));

  if (window.graficoPagamentos) {
    graficoPagamentos.data.labels = Object.keys(contagem);
    graficoPagamentos.data.datasets[0].data = Object.values(contagem);
    graficoPagamentos.data.datasets[0].backgroundColor = ['#4caf50', '#ff9800', '#9e9e9e'];
    graficoPagamentos.update();
  }
}

async function carregarResumoAssinaturas(periodoDias = 30) {
  const dataMinima = getDataMinima(periodoDias);
  const usuariosSnap = await db.collection("usuarios").get();

  const contagemPorTipo = {};

  await Promise.all(usuariosSnap.docs.map(async usuarioDoc => {
    const assinaturasSnap = await usuarioDoc.ref
      .collection("assinaturas")
      .where("data_inicio", ">=", dataMinima)
      .get();

    assinaturasSnap.forEach(doc => {
      const tipo = doc.data().tipo_newsletter?.trim();
      if (tipo) {
        const tipoFormatado = tipo.charAt(0).toUpperCase() + tipo.slice(1).toLowerCase();
        contagemPorTipo[tipoFormatado] = (contagemPorTipo[tipoFormatado] || 0) + 1;
      }
    });
  }));

  const labels = Object.keys(contagemPorTipo);
  const valores = Object.values(contagemPorTipo);
  const cores = ['#3f51b5', '#009688', '#ff9800', '#e91e63', '#4caf50', '#795548', '#9c27b0'];

  if (window.graficoAssinaturas) {
    graficoAssinaturas.data.labels = labels;
    graficoAssinaturas.data.datasets[0].data = valores;
    graficoAssinaturas.data.datasets[0].backgroundColor = labels.map((_, i) => cores[i % cores.length]);
    graficoAssinaturas.update();
  }
}

async function carregarComparativoPreferenciasAssinaturas(periodoDias = 30) {
  const dataMinima = getDataMinima(periodoDias);
  const tiposSnap = await db.collection("tipo_newsletters").get();
  const tipos = tiposSnap.docs.map(doc => (doc.data().nome || "").trim().toLowerCase());

  const mapaPreferencias = Object.fromEntries(tipos.map(t => [t, 0]));
  const mapaAssinaturas = Object.fromEntries(tipos.map(t => [t, 0]));

  const usuariosSnap = await db.collection("usuarios").get();

  await Promise.all(usuariosSnap.docs.map(async usuarioDoc => {
    const usuarioId = usuarioDoc.id;

    const prefsSnap = await db.collection("usuarios")
      .doc(usuarioId)
      .collection("preferencias_newsletter")
      .get();

    prefsSnap.forEach(doc => {
      const tipo = doc.id.toLowerCase();
      if (mapaPreferencias.hasOwnProperty(tipo)) {
        mapaPreferencias[tipo]++;
      }
    });

    const assinaturasSnap = await db.collection("usuarios")
      .doc(usuarioId)
      .collection("assinaturas")
      .where("data_inicio", ">=", dataMinima)
      .get();

    assinaturasSnap.forEach(doc => {
      const tipo = doc.data().tipo_newsletter?.toLowerCase();
      if (tipo && mapaAssinaturas.hasOwnProperty(tipo)) {
        mapaAssinaturas[tipo]++;
      }
    });
  }));

  const labels = tipos.map(t => t.charAt(0).toUpperCase() + t.slice(1));
  const preferencias = tipos.map(t => mapaPreferencias[t]);
  const assinaturas = tipos.map(t => mapaAssinaturas[t]);

  if (window.graficoComparativo) {
    graficoComparativo.data.labels = labels;
    graficoComparativo.data.datasets[0].data = preferencias;
    graficoComparativo.data.datasets[1].data = assinaturas;
    graficoComparativo.update();
  }

  // Alertas e sugestões
  const alertas = [];
  tipos.forEach(tipo => {
    const pref = mapaPreferencias[tipo];
    const ass = mapaAssinaturas[tipo];
    const taxa = pref > 0 ? (ass / pref) : 0;
    if (pref >= 10 && taxa < 0.3) {
      alertas.push({ tipo, pref, ass, taxa });
    }
  });

  const container = document.getElementById("alertas-baixa-conversao");
  container.innerHTML = alertas.length
    ? `<h4>⚠️ Tipos com baixa conversão</h4><ul>${alertas.map(a =>
      `<li><strong>${a.tipo}</strong>: ${a.pref} preferências, ${a.ass} assinaturas (${Math.round(a.taxa * 100)}%)</li>`).join("")}</ul>`
    : "<p>✅ Nenhum tipo com baixa conversão no período selecionado.</p>";

  const sugestoes = alertas.map(a => {
    if (a.pref >= 40) return `Criar campanha de adesão para o tipo “${a.tipo}”.`;
    if (a.pref >= 20) return `Oferecer plano básico ou teste gratuito para o tipo “${a.tipo}”.`;
    return `Revisar estratégia de divulgação para o tipo “${a.tipo}”.`;
  });

  const sugestoesContainer = document.getElementById("sugestoes-acoes");
  sugestoesContainer.innerHTML = sugestoes.length
    ? `<h4>📌 Sugestões de ação</h4><ul>${sugestoes.map(s => `<li>${s}</li>`).join("")}</ul>`
    : "<p>✅ Nenhuma sugestão necessária no período selecionado.</p>";
}

function atualizarGraficosPorPeriodo() {
  const dias = parseInt(document.getElementById("filtro-periodo").value);
  carregarResumoUsuarios(dias);
  carregarResumoLeads(dias);
  carregarResumoPagamentos(dias);
  carregarResumoAssinaturas(dias);
  carregarComparativoPreferenciasAssinaturas(dias);
}

function generateTextField(fieldName, value = '', label = '') {
  const wrapper = document.createElement('div');
  wrapper.style.marginTop = '10px';

  const lbl = document.createElement('label');
  lbl.innerText = label || fieldName;
  wrapper.appendChild(lbl);

  const input = document.createElement('input');
  input.type = 'text';
  input.style.width = '100%';
  input.dataset.fieldName = fieldName;
  input.value = value;
  wrapper.appendChild(input);

  return wrapper;
}

function generateTextAreaField(fieldName, value = '', label = '') {
  const wrapper = document.createElement('div');
  wrapper.style.marginTop = '10px';

  const lbl = document.createElement('label');
  lbl.innerText = label || fieldName;
  wrapper.appendChild(lbl);

  const ta = document.createElement('textarea');
  ta.rows = 6;
  ta.style.width = '100%';
  ta.dataset.fieldName = fieldName;
  ta.value = value;
  wrapper.appendChild(ta);

  return wrapper;
}

function generateSelectField(fieldName, options = [], selectedValue = '', label = '') {
  const wrapper = document.createElement('div');
  wrapper.style.marginTop = '10px';

  const lbl = document.createElement('label');
  lbl.innerText = label || fieldName;
  wrapper.appendChild(lbl);

  const select = document.createElement('select');
  select.style.width = '100%';
  select.dataset.fieldName = fieldName;

  options.forEach(opt => {
    const option = document.createElement('option');
    option.value = opt;
    option.innerText = opt;
    if (opt === selectedValue) option.selected = true;
    select.appendChild(option);
  });

  wrapper.appendChild(select);
  return wrapper;
}

function generateCheckboxField(fieldName, label = '', checked = false) {
  const wrapper = document.createElement('div');
  wrapper.style.marginTop = '10px';

  const input = document.createElement('input');
  input.type = 'checkbox';
  input.dataset.fieldName = fieldName;
  input.checked = checked;

  const lbl = document.createElement('label');
  lbl.innerText = label || fieldName;
  lbl.style.marginLeft = '5px';

  wrapper.appendChild(input);
  wrapper.appendChild(lbl);

  return wrapper;
}

// ─── Navegação: Vitrine de Indicadores ──────────────────────────────────────
function mostrarSecaoVitrine() {
  // Esconde todas as seções
  document.querySelectorAll('section').forEach(s => s.style.display = 'none');
  
  // Mostra a seção da vitrine
  const secao = document.getElementById('secao-vitrine');
  if (secao) {
    secao.style.display = 'block';
    // Inicializa a vitrine (lazy load)
    if (typeof window.inicializarVitrineAdmin === 'function') {
      window.inicializarVitrineAdmin();
    }
  }
  
  // Atualiza menu ativo (se houver lógica de highlight)
  document.querySelectorAll('.menu-item').forEach(m => m.classList.remove('ativo'));
  const menuVitrine = document.querySelector('[data-secao="vitrine"]');
  if (menuVitrine) menuVitrine.classList.add('ativo');
}

// Expõe globalmente para o onclick do menu
window.mostrarSecaoVitrine = mostrarSecaoVitrine;

/* ======================
   EXPORTAR GLOBAL
   ====================== */
window.carregarUsuariosComFiltro = carregarUsuariosComFiltro;
window.abrirModalCriarUsuario = abrirModalCriarUsuario;
window.abrirModalEditarUsuario = abrirModalEditarUsuario;
window.confirmarExclusaoUsuario = confirmarExclusaoUsuario;
window.abrirModalPlano = abrirModalPlano;
window.filtrarUsuarios = filtrarUsuarios;
window.filtrarPlanos = filtrarPlanos;
