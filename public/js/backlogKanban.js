/* ============================================================================
   BACKLOGKANBAN.JS — Backlog do Projeto / Kanban (extraído de main.js)
   ----------------------------------------------------------------------------
   Responsável por:
     • adicionarItemBacklog() / editarItem() / moverItem() / excluirItem()
     • carregarBacklog() / renderizarKanban() (3 colunas: a fazer, em andamento,
       concluído)
     • abrirAbaBacklog() ..................... acionado pelo menu "📋 Backlog"

   NOTA: 'backlog' era uma variável global implícita (modo sloppy); agora
   declarada explicitamente com 'let' no topo deste arquivo.

   DEPENDÊNCIAS (carregadas antes no admin.html):
     • firebase-init.js ...................... window.db (Firestore)
     • admin.html (inline) .................. mostrarSecaoPrincipal()
   ============================================================================ */

let backlog = [];

try {
  const backlogRef = db.collection("backlog");
} catch (error) {
  console.error("Erro ao inicializar referência do backlog:", error);
}

// Adicionar novo item
async function adicionarItemBacklog() {
  const titulo = prompt("Título do item:");
  const descricao = prompt("Descrição:");
  if (!titulo) return;

  await backlogRef.add({
    titulo,
    descricao,
    status: "afazer",
    dataCriacao: firebase.firestore.Timestamp.now()
  });

  carregarBacklog();
}

// Mover item para outro status
async function moverItem(id, novoStatus) {
  await backlogRef.doc(id).update({ status: novoStatus });
  carregarBacklog();
}

// Excluir item
async function excluirItem(id) {
  await backlogRef.doc(id).delete();
  carregarBacklog();
}

async function editarItem(id, tituloAtual, descricaoAtual) {
  const novoTitulo = prompt("Novo título:", tituloAtual);
  if (!novoTitulo) return;

  const novaDescricao = prompt("Nova descrição:", descricaoAtual);

  await backlogRef.doc(id).update({
    titulo: novoTitulo,
    descricao: novaDescricao
  });

  carregarBacklog();
}

// 🔑 Inicializa ao abrir a aba Kanban
function abrirAbaBacklog() {
  mostrarSecaoPrincipal("secao-backlog");
  carregarBacklog();
}

async function carregarBacklog() {
  const snapshot = await backlogRef.orderBy("dataCriacao").get();
  backlog = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
  renderizarKanban();
}

function renderizarKanban() {
  document.getElementById("kanban-afazer").innerHTML = "";
  document.getElementById("kanban-andamento").innerHTML = "";
  document.getElementById("kanban-concluido").innerHTML = "";

  backlog.forEach(item => {
    const destino = document.getElementById(`kanban-${item.status}`);
    if (!destino) return;

    const card = document.createElement("div");
    card.style = "background:#fff; margin:5px 0; padding:10px; border:1px solid #999;";
    card.innerHTML = `
      <strong>${item.titulo}</strong><br>
      <small>${item.descricao || ""}</small><br>
      <small>Status: ${item.status}</small>
      <div style="margin-top:5px;">
        ${item.status !== "afazer" ? `<button onclick="moverItem('${item.id}', 'afazer')">⬅️ A Fazer</button>` : ""}
        ${item.status !== "andamento" ? `<button onclick="moverItem('${item.id}', 'andamento')">⚙️ Em andamento</button>` : ""}
        ${item.status !== "concluido" ? `<button onclick="moverItem('${item.id}', 'concluido')">✅ Concluir</button>` : ""}
        <button onclick="editarItem('${item.id}', '${item.titulo}', '${item.descricao || ""}')">✏️ Editar</button>
        <button onclick="excluirItem('${item.id}')">🗑️ Excluir</button>
      </div>
    `;
    destino.appendChild(card);
  });
}
