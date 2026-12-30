/* ======================
MÓDULO: CRUD DE USUÁRIOS
Arquivo: usuario-crud.js
====================== */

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
    data.email = email;
    data.nome_lowercase = data.nome ? data.nome.toLowerCase() : "";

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
    if (data.email) data.email = data.email.trim().toLowerCase();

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



/* ======================
EXPORTAR GLOBAL
====================== */
window.abrirModalCriarUsuario = abrirModalCriarUsuario;
window.abrirModalEditarUsuario = abrirModalEditarUsuario;
window.confirmarExclusaoUsuario = confirmarExclusaoUsuario;