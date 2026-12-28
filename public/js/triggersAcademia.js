/* ==========================================================================
   triggersAcademia.js — Cloud Functions (Firebase Functions v1 style)
   Primeira peça real de trigger da Academia: onQuizEspecialToggle.

   Depende de um ajuste de schema em usuarios/{uid}/quiz_resultados: quando
   tipo==='especial', o documento agora também grava `nivel_alvo` (copiado
   do quizzes_especiais/{id} no momento da resposta) — sem isso, contar
   "quantos aprovados desse nível" exigiria 1 leitura extra por resultado.
   Ajustar isso em _handleSalvarResultadoQuiz (pagamentoMP.js) e no futuro
   trigger onQuizResultCreate (Seção 12.2 da spec) quando ele for escrito.
   ========================================================================== */

const functions = require('firebase-functions');
const admin = require('firebase-admin');
const db = admin.firestore();

// ─── Helper genérico: cria uma mensagem_admin do sistema ─────────────────────
// Escopo desta rodada: só usado pelo onQuizEspecialToggle. Fica pronto pra
// ser reaproveitado pelos outros gatilhos da Seção 21.9 quando tratarmos
// cada um deles, um de cada vez.
async function _criarMensagemAdmin(uid, { titulo, descricao, evento, chaveDedup = null, permiteResposta = false }) {
  await db.collection('usuarios').doc(uid).collection('solicitacoes').add({
    tipo: 'mensagem_admin',
    titulo,
    descricao,
    status: 'atendida',
    permite_resposta: permiteResposta,
    lida: false,
    enviado_por: 'Academia Radar SIOPE',
    origem_academia: true,
    evento,
    chave_dedup: chaveDedup, // usado por _jaNotificadoRecentemente para não duplicar avisos
    data_solicitacao: new Date().toISOString(),
  });
}

// ─── Helper: dedup — evita reenviar o mesmo aviso em toggles repetidos ───────
async function _jaNotificadoRecentemente(uid, evento, chave) {
  const umDiaAtras = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const snap = await db.collection('usuarios').doc(uid).collection('solicitacoes')
    .where('evento', '==', evento)
    .where('chave_dedup', '==', chave)
    .where('data_solicitacao', '>=', umDiaAtras)
    .limit(1)
    .get();
  return !snap.empty;
}

function _tituloNivel(chave) {
  const nomes = { dedicado: 'Dedicado', especialista: 'Especialista', mestre: 'Mestre' };
  return nomes[chave] || chave;
}

// ─── Ciclo de contrato: dado o início real e uma data de referência, retorna
// em qual "ano de contrato" (n) ela cai. Baseado em comparação de datas
// (não em divisão por 365), pra não errar em anos bissextos.
function _calcularCicloContrato(dataInicioContrato, dataReferencia) {
  if (dataReferencia < dataInicioContrato) return null;

  let n = 1;
  let inicioCiclo = new Date(dataInicioContrato);
  while (true) {
    const fimCiclo = new Date(inicioCiclo);
    fimCiclo.setFullYear(fimCiclo.getFullYear() + 1);
    if (dataReferencia < fimCiclo) {
      const dataFimCiclo = new Date(fimCiclo);
      dataFimCiclo.setDate(dataFimCiclo.getDate() - 1);
      return { n, dataInicioCiclo: new Date(inicioCiclo), dataFimCiclo };
    }
    inicioCiclo = fimCiclo;
    n++;
  }
}

// ─── Busca assinantes afetados pela mudança de requisito ─────────────────────
// Critério: já são membros da Academia, ainda não têm `nivelAlvo` travado em
// academia_niveis (a mudança só importa pra quem ainda está buscando esse
// nível), e já tinham aprovado >= (totalAntes - raio) especiais daquele
// nivel_alvo — ou seja, "quem já tinha batido o valor antigo ou estava perto".
//
// ATENÇÃO (escala): isto faz 2 leituras extras por membro da Academia
// (academia_niveis + contagem de quiz_resultados). Para poucas centenas/
// poucos milhares de membros é aceitável rodar dentro do próprio trigger;
// se a base crescer muito, o caminho é manter um contador denormalizado
// (ex.: usuarios/{uid}.academia.especiais_aprovados_especialista) atualizado
// incrementalmente a cada resposta, em vez de recontar aqui toda vez.
async function _buscarAssinantesProximosDoRequisito(nivelAlvo, totalAntes, raio) {
  const membrosSnap = await db.collection('usuarios')
    .where('academia.status', '==', 'membro')
    .get();

  const candidatos = [];

  for (const doc of membrosSnap.docs) {
    const uid = doc.id;

    const nivelJaConquistado = await db.collection('usuarios').doc(uid)
      .collection('academia_niveis').doc(nivelAlvo).get();
    if (nivelJaConquistado.exists) continue; // já travou — mudança não afeta mais

    const aprovadosSnap = await db.collection('usuarios').doc(uid)
      .collection('quiz_resultados')
      .where('tipo', '==', 'especial')
      .where('nivel_alvo', '==', nivelAlvo)
      .where('aprovado', '==', true)
      .get();

    if (aprovadosSnap.size >= Math.max(0, totalAntes - raio)) {
      candidatos.push(uid);
    }
  }

  return candidatos;
}

// ─── Trigger principal ────────────────────────────────────────────────────────
exports.onQuizEspecialToggle = functions.firestore
  .document('quizzes_especiais/{quizEspecialId}')
  .onUpdate(async (change, context) => {
    const antes = change.before.data();
    const depois = change.after.data();

    // Só age quando `ativo` de fato muda — edição de título/perguntas não dispara nada
    if (antes.ativo === depois.ativo) return null;

    const nivelAlvo = depois.nivel_alvo;
    if (!nivelAlvo) {
      console.warn(`[onQuizEspecialToggle] Quiz ${context.params.quizEspecialId} sem nivel_alvo — ignorado.`);
      return null;
    }

    // Contagem de ativos DEPOIS da escrita (já reflete a mudança no Firestore)
    const ativosDepoisSnap = await db.collection('quizzes_especiais')
      .where('nivel_alvo', '==', nivelAlvo)
      .where('ativo', '==', true)
      .get();
    const totalDepois = ativosDepoisSnap.size;
    const totalAntes = depois.ativo ? totalDepois - 1 : totalDepois + 1;

    if (totalAntes === totalDepois) return null; // defensivo, não deveria ocorrer

    const configSnap = await db.collection('config_academia').doc('selos').get();
    const raio = configSnap.data()?.notificacoes?.raio_alerta_mudanca_config ?? 1;

    const afetados = await _buscarAssinantesProximosDoRequisito(nivelAlvo, totalAntes, raio);
    if (afetados.length === 0) return null;

    const cresceu = totalDepois > totalAntes;
    const descricao = cresceu
      ? `O nível ${_tituloNivel(nivelAlvo)} agora exige ${totalDepois} Quizzes Especiais (antes eram ${totalAntes}). Continue respondendo para completar!`
      : `O nível ${_tituloNivel(nivelAlvo)} agora exige apenas ${totalDepois} Quizzes Especiais (antes eram ${totalAntes}). Você pode estar mais perto do que imaginava!`;

    const chaveDedup = `${nivelAlvo}_${totalAntes}_${totalDepois}`;

    await Promise.all(afetados.map(async uid => {
      const jaNotificado = await _jaNotificadoRecentemente(uid, 'config_alterada', chaveDedup);
      if (jaNotificado) return;

      await _criarMensagemAdmin(uid, {
        titulo: '🔧 Requisito de nível atualizado',
        descricao,
        evento: 'config_alterada',
        chaveDedup,
      });
    }));

    //console.log(`[onQuizEspecialToggle] ${afetados.length} assinante(s) notificado(s) — ${nivelAlvo}: ${totalAntes} → ${totalDepois}`);
    return null;
  });

// ══════════════════════════════════════════════════════════════════════════
// onQuizResultCreate — Camada 1 (núcleo): ano de contrato, contadores do
// ciclo e trava de nível. NÃO trata aqui: máquina de estados do ciclo de
// manutenção (é o cron diário, Seção 4.4/5.1) nem coringas/fidelidade.
// ══════════════════════════════════════════════════════════════════════════
const ORDEM_NIVEIS = ['iniciante', 'dedicado', 'especialista', 'mestre'];

exports.onQuizResultCreate = functions.firestore
  .document('usuarios/{uid}/quiz_resultados/{resultadoId}')
  .onCreate(async (snap, context) => {
    const uid = context.params.uid;
    const resultado = snap.data();

    // 1. Só processa para membros da Academia — quem nunca aderiu ou recusou
    // continua tendo o quiz salvo normalmente (isso já acontece em
    // pagamentoMP.js), só não gera nada de Academia.
    const usuarioDoc = await db.collection('usuarios').doc(uid).get();
    if (usuarioDoc.data()?.academia?.status !== 'membro') return null;

    // 2. Certificado precisa já existir com data_inicio_contrato — isso é
    // responsabilidade do endpoint de adesão (Seção 21.3/21.4), ainda não
    // construído. Sem isso não há como calcular o ano de contrato.
    const certificadoRef = db.collection('certificados').doc(uid);
    const certificadoDoc = await certificadoRef.get();
    if (!certificadoDoc.exists || !certificadoDoc.data()?.data_inicio_contrato) {
      console.warn(`[onQuizResultCreate] certificados/${uid} sem data_inicio_contrato (adesão pendente) — ignorando.`);
      return null;
    }
    const certificado = certificadoDoc.data();
    const dataInicioContrato = certificado.data_inicio_contrato.toDate();

    // 3. Data de referência: da newsletter (normal) ou "agora" (especial,
    // que não tem data de publicação própria — Seção 21.4/12.2)
    let dataReferencia = new Date();
    if (resultado.tipo === 'normal' && resultado.newsletter_id) {
      const newsletterDoc = await db.collection('newsletters').doc(resultado.newsletter_id).get();
      dataReferencia = newsletterDoc.data()?.data_publicacao?.toDate() || dataReferencia;
    }
    const anoCalendarioReferencia = dataReferencia.getFullYear();

    const ciclo = _calcularCicloContrato(dataInicioContrato, dataReferencia);
    if (!ciclo) {
      console.warn(`[onQuizResultCreate] Data de referência anterior ao início do contrato de ${uid} — ignorando.`);
      return null;
    }
    const anoContratoReferencia = ciclo.n;

    await snap.ref.update({
      ano_contrato_referencia: anoContratoReferencia,
      ano_calendario_referencia: anoCalendarioReferencia,
    });

    // 4. Recontagem completa do ciclo — recalcula do zero a cada resposta
    // (idempotente: tolera reprocessamento do Cloud Functions sem contar em dobro)
    const doCicloSnap = await db.collection('usuarios').doc(uid)
      .collection('quiz_resultados')
      .where('ano_contrato_referencia', '==', anoContratoReferencia)
      .get();

    const normaisUnicos = new Map();
    const especiaisPorNivel = { especialista: new Map(), mestre: new Map() };

    doCicloSnap.docs.forEach(d => {
      const r = d.data();
      if (r.tipo === 'especial' && especiaisPorNivel[r.nivel_alvo]) {
        const mapa = especiaisPorNivel[r.nivel_alvo];
        const atual = mapa.get(r.quiz_especial_id);
        if (!atual || r.pontuacao > atual.pontuacao) mapa.set(r.quiz_especial_id, r);
      } else if (r.tipo === 'normal') {
        const atual = normaisUnicos.get(r.newsletter_id);
        if (!atual || r.pontuacao > atual.pontuacao) normaisUnicos.set(r.newsletter_id, r);
      }
    });

    const normaisAprovados = [...normaisUnicos.values()].filter(r => r.aprovado).length;
    const especiaisAprovados = {
      especialista: [...especiaisPorNivel.especialista.values()].filter(r => r.aprovado).length,
      mestre: [...especiaisPorNivel.mestre.values()].filter(r => r.aprovado).length,
    };

    // 5. Verifica progressão sequencial — pode subir mais de 1 nível numa
    // única resposta (ex.: backfill futuro), por isso o while em vez de if
    const configSnap = await db.collection('config_academia').doc('selos').get();
    const configSelos = configSnap.data() || {};

    let nivelAtual = certificado.nivel_atual_global || 'iniciante';
    let subiuDeNivel = false;

    while (true) {
      const proximoNivel = ORDEM_NIVEIS[ORDEM_NIVEIS.indexOf(nivelAtual) + 1];
      if (!proximoNivel) break; // já é Mestre — não há próximo

      const cfgProximo = configSelos.niveis?.[proximoNivel];
      if (!cfgProximo) break; // config incompleta — não força progressão sem parâmetro

      const bateuNormais = normaisAprovados >= cfgProximo.quizzes_aprovados;

      let bateuEspeciais = true;
      let especiaisExigidosAgora = 0;
      if (proximoNivel === 'especialista' || proximoNivel === 'mestre') {
        // v1.7: requisito = contagem AO VIVO de ativos daquele nivel_alvo, não config
        const ativosSnap = await db.collection('quizzes_especiais')
          .where('nivel_alvo', '==', proximoNivel)
          .where('ativo', '==', true)
          .get();
        especiaisExigidosAgora = ativosSnap.size;
        bateuEspeciais = especiaisAprovados[proximoNivel] >= especiaisExigidosAgora;
      }

      if (!bateuNormais || !bateuEspeciais) break;

      // Conquistou — trava o registro imutável (Seção 11.1.3), só se ainda não existir
      const nivelRef = db.collection('usuarios').doc(uid).collection('academia_niveis').doc(proximoNivel);
      const nivelDoc = await nivelRef.get();
      if (!nivelDoc.exists) {
        await nivelRef.set({
          nivel: proximoNivel,
          data_conquista: admin.firestore.FieldValue.serverTimestamp(),
          ciclo_contrato_no_momento: anoContratoReferencia,
          quizzes_normais_exigidos_no_momento: cfgProximo.quizzes_aprovados,
          especiais_exigidos_no_momento: especiaisExigidosAgora,
        });
        subiuDeNivel = true;
      }
      nivelAtual = proximoNivel;
    }

    // 6. Atualiza certificado raiz e o histórico do ciclo corrente
    await certificadoRef.set({
      nivel_atual_global: nivelAtual,
      nome_nivel_global: configSelos.niveis?.[nivelAtual]?.nome || nivelAtual,
    }, { merge: true });

    await certificadoRef.collection('historico').doc(String(anoContratoReferencia)).set({
      n: anoContratoReferencia,
      nivel_atual: nivelAtual,
      quizzes_normais_aprovados_ciclo: normaisAprovados,
      quizzes_especiais_aprovados_especialista: especiaisAprovados.especialista,
      quizzes_especiais_aprovados_mestre: especiaisAprovados.mestre,
      atualizado_em: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });

    // 7. Notifica conquista de nível (reaproveita o mesmo helper do onQuizEspecialToggle)
    if (subiuDeNivel) {
      await _criarMensagemAdmin(uid, {
        titulo: '🎉 Novo nível conquistado!',
        descricao: `Parabéns! Você alcançou o nível ${configSelos.niveis?.[nivelAtual]?.nome || nivelAtual} na Academia Radar SIOPE.`,
        evento: 'nivel_conquistado',
      });
    }

    return null;
  });
