// pages/api/pagamentoMP.js
// Runtime Node para garantir compatibilidade com firebase-admin e crypto
// desabilitar bodyParser para permitir validação HMAC
export const config = { runtime: 'nodejs', api: { bodyParser: false } };

import crypto from 'crypto';
import admin from 'firebase-admin';
import { processarResultadoQuiz } from '../lib/academiaCore.js';
import { exigirAdmin } from '../lib/authAdmin.js';
import { enviarEmail } from '../lib/email.js';
import { calcularPrecoAssinatura } from '../lib/precoAssinatura.js';
import { createClient } from '@supabase/supabase-js';

// Inicializa Firebase (atenção ao formato da PRIVATE_KEY no Vercel: use \\n)
if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert({
      projectId: process.env.FIREBASE_PROJECT_ID,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
      privateKey: process.env.FIREBASE_PRIVATE_KEY.replace(/\\\\n/g, '\n')
    })
  });
}
const db = admin.firestore();


// ─── Acesso do app: link pessoal persistente + sessão por dispositivo ─────────
// Regras (etapa 1):
//  • O link de acesso é derivado por HMAC(uid, versão): não é gravado no banco,
//    não vence e pode ser reenviado igual. Só muda ao "revogar" (versão + 1).
//  • Sessão por dispositivo; vence após SESSAO_INATIVIDADE_DIAS sem uso.
//  • Excedeu o limite de dispositivos → substitui a sessão menos usada.
//  • Uma única definição de "assinatura ativa".
const SESSAO_INATIVIDADE_DIAS = 45;
const LIMITE_DISPOSITIVOS_PADRAO = 3;
const LINK_REENVIO_INTERVALO_MIN = 20;
const LINK_REENVIO_MAX_DIA = 3;
const STATUS_ASSINATURA_ATIVA = ['ativa'];

function _assinaturaAtiva(status) {
  return STATUS_ASSINATURA_ATIVA.includes(status);
}

async function _temAssinaturaAtiva(uid) {
  const q = await db.collection('usuarios').doc(uid).collection('assinaturas')
    .where('status', 'in', STATUS_ASSINATURA_ATIVA).limit(1).get();
  return !q.empty;
}

// Corrige o quiz pelo gabarito do banco; acertos e nota enviados pelo navegador são ignorados
function _corrigirQuiz(perguntas, respostas) {
  const dadas = new Map((Array.isArray(respostas) ? respostas : [])
    .map((r) => [String(r?.pergunta_id), r?.resposta_selecionada]));
  const detalhes = [];
  perguntas.forEach((p, i) => {
    const id = p.id || i;
    if (!dadas.has(String(id))) return;
    const selecionada = parseInt(dadas.get(String(id)), 10);
    const correta = parseInt(p.correta, 10);
    detalhes.push({ pergunta_id: id, resposta_selecionada: selecionada, resposta_correta: correta, acertou: selecionada === correta });
  });
  const acertos = detalhes.filter((d) => d.acertou).length;
  return { detalhes, pontuacao: perguntas.length ? Math.round((acertos / perguntas.length) * 100) : 0 };
}

function _msDe(ts) {
  return ts?.toMillis?.() || 0;
}

function _versaoLink(usuarioData) {
  const v = usuarioData?.link_acesso_versao;
  return Number.isInteger(v) && v > 0 ? v : 1;
}

function _tokenAcesso(uid, versao) {
  const secret = process.env.LINK_ACESSO_SECRET;
  if (!secret) throw new Error('LINK_ACESSO_SECRET não configurado.');
  return crypto.createHmac('sha256', secret).update(`${uid}:${versao}`).digest('hex');
}

function _tokenAcessoValido(uid, usuarioData, tokenRecebido) {
  if (typeof tokenRecebido !== 'string' || tokenRecebido.length !== 64) return false;
  const esperado = Buffer.from(_tokenAcesso(uid, _versaoLink(usuarioData)));
  const recebido = Buffer.from(tokenRecebido);
  return esperado.length === recebido.length && crypto.timingSafeEqual(esperado, recebido);
}

function _montarLinkAcesso(uid, usuarioData) {
  const base = process.env.NEXT_PUBLIC_BASE_URL || 'https://app.radarsiope.com.br';
  return `${base}/verNewsletterComToken.html?ativar=${_tokenAcesso(uid, _versaoLink(usuarioData))}&uid=${uid}`;
}

function _mascararEmail(email) {
  const [u, d] = String(email || '').split('@');
  return d ? `${u.slice(0, 1)}***@${d}` : '';
}

function _escHtml(t) {
  return String(t || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

// Abre uma sessão para um novo dispositivo respeitando o limite de dispositivos:
//  1. sessões sem uso há mais de SESSAO_INATIVIDADE_DIAS são encerradas e não contam;
//  2. se ainda não houver vaga, encerra a(s) sessão(ões) menos usada(s) recentemente.
async function _abrirSessaoNoLimite(usuarioRef, { limiteUsuarios, assinaturaId, uaHash, origem }) {
  const sessionId = crypto.randomUUID();
  const limiteInativ = SESSAO_INATIVIDADE_DIAS * 24 * 60 * 60 * 1000;
  let avisoLimite = false;

  await db.runTransaction(async (tx) => {
    const snap = await tx.get(usuarioRef.collection('sessoes').where('ativo', '==', true));
    const agora = Date.now();
    const vivas = [];

    for (const d of snap.docs) {
      const s = d.data();
      const ultimo = _msDe(s.ultimo_acesso) || _msDe(s.criado_em);
      if (ultimo && agora - ultimo > limiteInativ) {
        tx.update(d.ref, {
          ativo: false,
          desativado_motivo: 'inatividade',
          desativado_em: admin.firestore.FieldValue.serverTimestamp(),
        });
      } else {
        vivas.push({ ref: d.ref, ultimo });
      }
    }

    vivas.sort((a, b) => a.ultimo - b.ultimo); // menos usada primeiro
    const excedentes = vivas.length - limiteUsuarios + 1; // +1 = vaga para a nova sessão
    for (let i = 0; i < excedentes; i++) {
      tx.update(vivas[i].ref, {
        ativo: false,
        desativado_motivo: 'limite_dispositivos',
        desativado_em: admin.firestore.FieldValue.serverTimestamp(),
      });
      avisoLimite = true;
    }

    tx.set(usuarioRef.collection('sessoes').doc(sessionId), {
      criado_em: admin.firestore.FieldValue.serverTimestamp(),
      ultimo_acesso: admin.firestore.FieldValue.serverTimestamp(),
      ua_hash: uaHash,
      ativo: true,
      assinaturaId,
      acessos_ua_distintos: 0,
      compartilhamento_suspeito: false,
      origem,
    });
  });

  return { sessionId, avisoLimite };
}

// E-mail com o link de acesso (usado pelo pedido do assinante e pelo admin)
async function _enviarEmailLinkAcesso({ nome, email, link }) {
  const assunto = 'Radar SIOPE — Seu link de acesso';
  const mensagemHtml = `
      <div style="font-family:sans-serif;max-width:600px;margin:0 auto">
        <h2 style="color:#0A3D62">Olá, ${_escHtml(nome || 'Assinante')}!</h2>
        <p>Segue seu link de acesso ao <strong>Radar SIOPE</strong>:</p>
        <div style="margin:24px 0;text-align:center">
          <a href="${link}"
             style="background:#0A3D62;color:#fff;padding:14px 28px;border-radius:8px;
                    text-decoration:none;font-weight:700;font-size:16px;display:inline-block">
            🔗 Acessar o Radar SIOPE
          </a>
        </div>
        <p style="color:#64748b;font-size:13px">
          Este link é pessoal e vale enquanto sua assinatura estiver ativa.
          Abra-o uma vez em cada aparelho e o app ficará disponível normalmente.
          Não encaminhe este e-mail a outras pessoas.
        </p>
        <p style="color:#64748b;font-size:13px">
          Se você não solicitou este link, ignore este e-mail com segurança.
        </p>
        <hr style="border:none;border-top:1px solid #e2e8f0;margin:24px 0">
        <p style="color:#94a3b8;font-size:11px;text-align:center">
          Radar SIOPE · Guia Digital FUNDEB e SIOPE
        </p>
      </div>`;
  try {
    await enviarEmail({ para: email, assunto, html: mensagemHtml });
    return true;
  } catch (e) {
    console.error('[link-acesso] Falha no envio de e-mail:', e.message);
    return false;
  }
}

// Reenvia o link pessoal por e-mail, com intervalo mínimo e teto diário por usuário.
// ignorarLimite = true somente para o admin.
async function _enviarLinkAcessoComLimite(usuarioRef, { ignorarLimite = false } = {}) {
  const hoje = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });

  const r = await db.runTransaction(async (tx) => {
    const snap = await tx.get(usuarioRef);
    const data = snap.exists ? snap.data() : {};
    const e = data.link_acesso_envios || {};
    const agora = Date.now();

    if (!ignorarLimite) {
      const espera = LINK_REENVIO_INTERVALO_MIN * 60 * 1000 - (agora - (e.ultimo_em || 0));
      if (espera > 0) return { ok: false, motivo: 'intervalo', aguardar_min: Math.ceil(espera / 60000) };
      if (e.dia === hoje && (e.qtd_dia || 0) >= LINK_REENVIO_MAX_DIA) return { ok: false, motivo: 'limite_dia' };
    }

    tx.update(usuarioRef, {
      link_acesso_envios: {
        ultimo_em: agora,
        dia: hoje,
        qtd_dia: e.dia === hoje ? (e.qtd_dia || 0) + 1 : 1,
      },
    });
    return { ok: true, data };
  });

  if (!r.ok) return { enviado: false, motivo: r.motivo, aguardar_min: r.aguardar_min };

  const email = r.data.email;
  if (!email) return { enviado: false, motivo: 'sem_email' };

  const link = _montarLinkAcesso(usuarioRef.id, r.data);
  const enviado = await _enviarEmailLinkAcesso({ nome: r.data.nome, email, link });
  return { enviado, email_mascarado: _mascararEmail(email), link };
}

// ─── Utilitários ──────────────────────────────────────────────────────────────

function json(res, status, payload) {
  res.status(status).setHeader('Content-Type', 'application/json').end(JSON.stringify(payload));
}

function logCompleto() {
  return process.env.MP_LOG_COMPLETO === 'true';
}

// Resolve tipos_selecionados (array de IDs) → tiposInclusos (array de {id, nome, icone})
// Usado em ativar-sessao, criar-sessao e validar-sessao para manter rs_pwa_session
// sincronizado sem exigir query extra no client a cada abertura do drawer.
async function _resolverTiposInclusos(tiposSelecionados) {
  const tiposIds = Array.isArray(tiposSelecionados) ? tiposSelecionados.map(String) : [];
  if (!tiposIds.length) return [];
  try {
    // Firestore limita 'in' a 10 itens — ok por ora (4 tipos existentes)
    const tiposSnap = await db.collection('tipo_newsletters')
      .where(admin.firestore.FieldPath.documentId(), 'in', tiposIds.slice(0, 10))
      .get();
    return tiposSnap.docs.map(t => ({
      id: t.id,
      nome: t.data().nome || t.id,
      icone: t.data().icone || '📰',
    }));
  } catch (e) {
    console.warn('[tiposInclusos] Não foi possível resolver tipos:', e.message);
    return [];
  }
}

// fetch com timeout — usado tanto para MP quanto para e-mail (fix #7)
async function fetchWithTimeout(url, opts = {}, ms = 10000) {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), ms);
  try {
    const resp = await fetch(url, { ...opts, signal: controller.signal });
    clearTimeout(id);
    return resp;
  } catch (err) {
    clearTimeout(id);
    throw err;
  }
}

// ─── Seleção de token MP ──────────────────────────────────────────────────────
/*
  - MP_FORCE_SANDBOX === 'true' => usar MP_ACCESS_TOKEN_TEST
  - caso contrário, preferir MP_ACCESS_TOKEN_PROD
  - fallback para MP_ACCESS_TOKEN_TEST se PROD não estiver presente
*/
function getMpAccessToken() {
  const forceSandbox = process.env.MP_FORCE_SANDBOX === 'true';
  const testToken = process.env.MP_ACCESS_TOKEN_TEST || null;
  const prodToken = process.env.MP_ACCESS_TOKEN_PROD || null;

  if (forceSandbox) {
    if (!testToken) throw new Error('MP_FORCE_SANDBOX=true mas MP_ACCESS_TOKEN_TEST não está configurado.');
    return testToken;
  }
  if (prodToken) return prodToken;
  if (testToken) return testToken;
  throw new Error('Nenhum token MP configurado. Configure MP_ACCESS_TOKEN_PROD ou MP_ACCESS_TOKEN_TEST.');
}

function getMpTokenType() {
  if (process.env.MP_FORCE_SANDBOX === 'true') return 'TEST';
  if (process.env.MP_ACCESS_TOKEN_PROD) return 'PROD';
  if (process.env.MP_ACCESS_TOKEN_TEST) return 'TEST';
  return 'UNKNOWN';
}

// ─── Chamada à API do Mercado Pago ────────────────────────────────────────────

async function mpFetch(pathOrUrl, method = 'GET', body = null) {
  const token = getMpAccessToken();
  let url = String(pathOrUrl);
  if (!url.startsWith('http')) url = `https://api.mercadopago.com${pathOrUrl}`;

  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const opts = { method, headers };
  if (body) opts.body = JSON.stringify(body);

  let resp;
  try {
    resp = await fetchWithTimeout(url, opts, 10000);
  } catch (err) {
    const e = new Error(`Erro de rede ao chamar MP ${method} ${url}: ${err.message}`);
    e.cause = err;
    throw e;
  }

  const text = await resp.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (e) { data = text; }

  if (!resp.ok) {
    const err = new Error(`MP API ${resp.status} ${resp.statusText}`);
    err.status = resp.status;
    err.body = data;
    throw err;
  }
  return data;
}

// ─── external_reference ───────────────────────────────────────────────────────

function montarExternalReference(userId, assinaturaId, pedidoId) {
  return `${String(userId)}|${String(assinaturaId)}|${String(pedidoId)}`;
}

function parseExternalReference(externalRef) {
  if (!externalRef) return null;
  const parts = String(externalRef).split('|');
  if (parts.length !== 3) return null;
  return { userId: parts[0], assinaturaId: parts[1], pedidoId: parts[2] };
}

// ─── Mapeamento de métodos permitidos → excluded_payment_types (MP) ──────────
const _TODOS_TIPOS_MP = ['credit_card', 'debit_card', 'ticket', 'bank_transfer', 'atm', 'prepaid_card'];

function buildExcludedPaymentTypes(metodosPermitidos) {
  if (!Array.isArray(metodosPermitidos) || !metodosPermitidos.length) {
    // Sem configuração: exclui apenas boleto (comportamento anterior)
    return [{ id: 'ticket' }];
  }
  return _TODOS_TIPOS_MP
    .filter(tipo => !metodosPermitidos.includes(tipo))
    .map(tipo => ({ id: tipo }));
}

// ─── Registro de pagamento (doc único) ───────────────────────────────────────

async function registrarPagamentoPendente(userId, assinaturaId, amountCentavos, numParcelas = 1, metodoPagamento = null, pedidoId) {
  if (!userId || !assinaturaId || !pedidoId) throw new Error('userId, assinaturaId e pedidoId são obrigatórios');
  const parcelas = Math.max(1, parseInt(numParcelas, 10) || 1);
  const total = Math.max(0, parseInt(amountCentavos, 10) || 0);
  const valorParcela = Math.floor(total / parcelas);

  await db.collection('usuarios').doc(userId)
    .collection('assinaturas').doc(assinaturaId)
    .collection('pagamentos').doc(pedidoId)
    .set({
      valor_total_centavos: total,
      valor_parcela_centavos: valorParcela,
      num_parcelas: parcelas,
      metodo_pagamento: metodoPagamento || null,
      data_pagamento: null,
      status: 'pendente',
      criadoEm: admin.firestore.FieldValue.serverTimestamp()
    });
}

// ─── Validação Atômica de Cupom (Backend Seguro) ──────────────────────────────
async function validarECustomizarCupomAtomico(codigo, userId, email, cpf, assinaturaId, planId = null, cicloMeses = null) {
  return db.runTransaction(async (tx) => {
    const q = db.collection('cupons').where('codigo', '==', codigo).limit(1);
    const snap = await tx.get(q);
    if (snap.empty) throw new Error('Cupom não encontrado.');

    const cupomRef = snap.docs[0].ref;
    const data = snap.docs[0].data();

    if (data.status !== 'ativo') throw new Error('Cupom inativo.');

    // Validação de validade (Horário de Brasília UTC-3 fixo)
    if (data.expira_em) {
      const now = new Date();
      const utc = now.getTime() + (now.getTimezoneOffset() * 60000);
      const nowSP = new Date(utc - (3 * 3600000)); // UTC-3
      if (nowSP > data.expira_em.toDate()) throw new Error('Cupom expirado.');
    }

    const maxUsos = data.max_usos || 0; // 0 ou null = ilimitado
    const usosAtuais = data.usos_atuais || 0;
    if (maxUsos > 0 && usosAtuais >= maxUsos) throw new Error('Limite de usos do cupom atingido.');

    // Validação de plano vinculado (barreira de segurança backend)
    if (data.plano_id && planId && data.plano_id !== planId) {
      throw new Error(`Este cupom é válido apenas para o plano "${data.plano_id}".`);
    }

    // Validação de ciclo vinculado (barreira de segurança backend)
    if (data.ciclo_cupom && cicloMeses && String(data.ciclo_cupom) !== String(cicloMeses)) {
      const _cicloNomes = { '1': 'Mensal', '3': 'Trimestral', '6': 'Semestral', '12': 'Anual' };
      const nomeCiclo = _cicloNomes[String(data.ciclo_cupom)] || `${data.ciclo_cupom} meses`;
      throw new Error(`Este cupom é válido apenas para o ciclo ${nomeCiclo}.`);
    }

    // Atualização atômica
    const novosUsos = usosAtuais + 1;
    const updates = {
      usos_atuais: novosUsos,
      historico_usos: admin.firestore.FieldValue.arrayUnion({
        userId, email: email || null, cpf: cpf || null, assinaturaId, dataUso: new Date().toISOString()
      })
    };

    // Desativa automaticamente se atingiu o limite
    if (maxUsos > 0 && novosUsos >= maxUsos) updates.status = 'inativo';

    tx.update(cupomRef, updates);
    return { sucesso: true, usosRestantes: maxUsos > 0 ? maxUsos - novosUsos : null };
  });
}

// ─── Resolver recurso MP (payment | merchant_order | search) ──────────────────

async function resolverRecursoMP(id, topic) {
  if (topic === 'payment') {
    try {
      const p = await mpFetch(`/v1/payments/${encodeURIComponent(id)}`, 'GET');
      return { tipo: 'payment', data: p };
    } catch (err) {
      if (!(err && err.status === 404)) throw err;
    }
  }

  if (topic === 'merchant_order') {
    try {
      const mo = await mpFetch(`/merchant_orders/${encodeURIComponent(id)}`, 'GET');
      if (mo && !mo.external_reference && mo.order && mo.order.external_reference) {
        mo.external_reference = mo.order.external_reference;
      }
      return { tipo: 'merchant_order', data: mo };
    } catch (err) {
      if (!(err && err.status === 404)) throw err;
    }
  }

  try {
    const p = await mpFetch(`/v1/payments/${encodeURIComponent(id)}`, 'GET');
    return { tipo: 'payment', data: p };
  } catch (err) {
    if (!(err && err.status === 404)) throw err;
  }

  try {
    const mo = await mpFetch(`/merchant_orders/${encodeURIComponent(id)}`, 'GET');
    if (mo && !mo.external_reference && mo.order && mo.order.external_reference) {
      mo.external_reference = mo.order.external_reference;
    }
    return { tipo: 'merchant_order', data: mo };
  } catch (err) {
    if (!(err && err.status === 404)) throw err;
  }

  const idStr = String(id || '');
  if (idStr.includes(';') || idStr.toLowerCase().includes('utc')) return null;

  try {
    const searchOrder = await mpFetch(`/v1/payments/search?order.id=${encodeURIComponent(id)}`, 'GET');
    if (searchOrder && Array.isArray(searchOrder.results) && searchOrder.results.length) {
      return { tipo: 'payment_search', data: searchOrder.results[0] };
    }
  } catch (err) {
    if (!(err && err.status === 404)) console.warn('Erro search order.id:', err.message || err);
  }

  try {
    const searchExt = await mpFetch(`/v1/payments/search?external_reference=${encodeURIComponent(id)}`, 'GET');
    if (searchExt && Array.isArray(searchExt.results) && searchExt.results.length) {
      return { tipo: 'payment_search_ext', data: searchExt.results[0] };
    }
  } catch (err) {
    if (!(err && err.status === 404)) console.warn('Erro search external_reference:', err.message || err);
  }

  return null;
}

// ─── Validação de assinatura do webhook (HMAC-SHA256) ─────────────────────────
/*
  fix #2: rawBody é string — parsear para JSON antes de acessar propriedades.
  Suporta header "t=...,v1=..." ou hash direto (hex/base64).
  Só executa quando MP_VALIDATE_WEBHOOK === 'true'.
*/
function validateMpWebhookSignature(rawBody, req) {
  if (process.env.MP_VALIDATE_WEBHOOK !== 'true') {
    return { ok: true, reason: 'validation disabled by MP_VALIDATE_WEBHOOK' };
  }

  const forceSandbox = process.env.MP_FORCE_SANDBOX === 'true';
  const secret = forceSandbox
    ? process.env.MP_WEBHOOK_SECRET_TEST
    : process.env.MP_WEBHOOK_SECRET;

  if (!secret) {
    console.error('❌ Segredo webhook não configurado para ambiente:', forceSandbox ? 'SANDBOX' : 'PROD');
    return { ok: false, reason: 'webhook secret not configured' };
  }

  const sigHeaderRaw = String(
    req.headers['x-signature'] ||
    req.headers['x-meli-signature'] ||
    req.headers['x-hub-signature-256'] ||
    req.headers['x-hub-signature'] ||
    req.headers['x-signature-256'] ||
    ''
  );

  let ts = null;
  let sigV1 = null;
  if (sigHeaderRaw.includes('=')) {
    sigHeaderRaw.split(',').forEach(p => {
      const [k, v] = p.trim().split('=');
      if (!k || !v) return;
      if (k === 'ts') ts = v;
      if (k === 'v1') sigV1 = v;
    });
  } else {
    if (sigHeaderRaw) sigV1 = sigHeaderRaw.trim();
  }

  if (!sigV1) {
    console.error('❌ Nenhuma assinatura presente no header');
    return { ok: false, reason: 'no signature header present', ts };
  }

  // fix #2: parsear rawBody (string) para acessar propriedades
  let parsedBody = null;
  try { parsedBody = rawBody ? JSON.parse(rawBody) : null; } catch (e) { /* ignora */ }

  let dataId = '';
  if (req.query && req.query['data.id']) {
    dataId = String(req.query['data.id']);
  } else if (parsedBody && parsedBody.data && parsedBody.data.id) {
    dataId = String(parsedBody.data.id);
  } else if (parsedBody && parsedBody.id) {
    dataId = String(parsedBody.id);
  }

  const requestId = req.headers['x-request-id'] || '';
  const baseString = `id:${dataId};request-id:${requestId};ts:${ts || ''};`;

  let expected;
  try {
    const h = crypto.createHmac('sha256', secret);
    h.update(baseString, 'utf8');
    expected = h.digest();
  } catch (e) {
    console.error('❌ Falha ao calcular HMAC:', e);
    return { ok: false, reason: 'hmac computation failed' };
  }

  const candidates = [];
  try { candidates.push(Buffer.from(sigV1, 'hex')); } catch (e) { }
  try { candidates.push(Buffer.from(sigV1, 'base64')); } catch (e) { }

  for (const cand of candidates) {
    if (!cand || cand.length !== expected.length) continue;
    try {
      if (crypto.timingSafeEqual(expected, cand)) {
        if (ts) {
          const tsNum = parseInt(ts, 10);
          const now = Math.floor(Date.now() / 1000);
          if (Math.abs(now - tsNum) > 300) {
            console.error('⚠️ Timestamp fora da tolerância');
            return { ok: false, reason: 'timestamp out of tolerance', ts };
          }
        }
        return { ok: true, ts, id: dataId };
      }
    } catch (e) {
      console.error('❌ Erro ao comparar assinaturas:', e);
    }
  }

  console.error('❌ Assinatura inválida.');
  return { ok: false, reason: 'signature mismatch', ts, id: dataId };
}

// ─── Disparo de mensagem automática ──────────────────────────────────────────
// fix #7: fetchWithTimeout com 8s para não travar o handler do webhook
// fix #11: código morto (loop comentado) removido
// fix #13: esta é a versão autoritativa backend de aplicarPlaceholders

async function dispararMensagemAutomatica(momento, dados) {
  try {
    const snapshot = await db.collection('respostas_automaticas')
      .where('momento_envio', '==', momento)
      .where('ativo', '==', true)
      .where('enviar_automaticamente', '==', true)
      .get();

    if (snapshot.empty) return;

    const doc = snapshot.docs[0];
    if (!doc) return;
    const msg = doc.data();

    const mensagemHtml = aplicarPlaceholders(msg.mensagem_html, dados);

    await enviarEmail({ para: dados.email, assunto: msg.titulo, html: mensagemHtml });
  } catch (error) {
    console.error('❌ Erro no disparo automático:', error);
  }
}

// ─── Ativação de sessão pelo link de acesso (e-mail de confirmação da assinatura) ──
// POST ?acao=ativar-sessao  { uid, session_token }
// O link é pessoal e persistente (HMAC) e abre uma sessão para este dispositivo.
async function _handleAtivarSessao(req, res) {
  if (req.method !== 'POST') return json(res, 405, { ok: false, message: 'Método não permitido.' });

  const { uid, session_token } = req.body || {};
  if (!uid || !session_token) {
    return json(res, 400, { ok: false, message: 'uid e session_token obrigatórios.' });
  }

  const ua = req.headers['user-agent'] || '';
  const uaHash = crypto.createHash('md5').update(ua.slice(0, 80)).digest('hex').slice(0, 8);

  try {
    const usuarioRef = db.collection('usuarios').doc(uid);
    const usuarioSnap = await usuarioRef.get();
    const usuarioData = usuarioSnap.exists ? usuarioSnap.data() : null;

    // Resposta única para usuário inexistente ou token errado (não revela qual)
    if (!usuarioData || !_tokenAcessoValido(uid, usuarioData, session_token)) {
      return json(res, 400, { ok: false, codigo: 'token_invalido', message: 'Link de acesso inválido.' });
    }

    // Assinatura: a ativa mais recente (senão a mais recente, só para informar o status)
    const todas = await usuarioRef.collection('assinaturas').get();
    const chave = (d) => _msDe(d.data().ativadoEm) || _msDe(d.data().criadoEm) || _msDe(d.data().data_inicio) || 0;
    const docs = todas.docs.sort((a, b) => chave(b) - chave(a));
    const assinaturaDoc = docs.find(d => _assinaturaAtiva(d.data().status)) || docs[0] || null;
    if (!assinaturaDoc) return json(res, 404, { ok: false, message: 'Assinatura não encontrada.' });

    const assinaturaData = assinaturaDoc.data();
    const assinaturaId = assinaturaDoc.id;

    if (!_assinaturaAtiva(assinaturaData.status)) {
      const _msgPorStatus = {
        pendente_pagamento: 'Seu pagamento está sendo processado. Assim que confirmado, você terá acesso completo.',
        cancelado: 'Sua assinatura foi cancelada. Entre em contato para reativá-la.',
        suspenso: 'Sua assinatura está suspensa. Entre em contato com o suporte.',
        inativo: 'Sua assinatura está inativa. Entre em contato para reativá-la.',
      };
      return json(res, 403, {
        ok: false,
        codigo: 'assinatura_inativa',
        status: assinaturaData.status,
        message: _msgPorStatus[assinaturaData.status] || 'Assinatura inativa.',
      });
    }

    // max_usuarios: snapshot da assinatura → features do usuário → padrão
    const limiteUsuarios =
      assinaturaData.features_snapshot?.max_usuarios ||
      usuarioData.features?.max_usuarios ||
      LIMITE_DISPOSITIVOS_PADRAO;

    const { sessionId, avisoLimite } = await _abrirSessaoNoLimite(usuarioRef, {
      limiteUsuarios,
      assinaturaId,
      uaHash,
      origem: 'link_acesso',
    });

    const tiposInclusos = await _resolverTiposInclusos(assinaturaData.tipos_selecionados);

    return json(res, 200, {
      ok: true,
      session_id: sessionId,
      aviso_limite_sessoes: avisoLimite,
      uid,
      assinaturaId,
      segmento: 'assinante',
      plano_slug: assinaturaData.plano_slug || null,
      features: usuarioData.features || assinaturaData.features_snapshot || {},
      tiposInclusos,
      nome: usuarioData.nome || '',
      email: usuarioData.email || '',
      cod_uf: usuarioData.cod_uf || '',
      cod_municipio: usuarioData.cod_municipio || '',
      nome_municipio: usuarioData.nome_municipio || '',
      perfil: usuarioData.tipo_perfil || '',
      municipios_plano: assinaturaData.municipios_plano || [],
      data_ativacao: assinaturaData.data_inicio?.toDate?.()?.toISOString?.()
        || new Date().toISOString(),
      validado_em: Date.now(),
    });

  } catch (err) {
    console.error('[ativar-sessao] Erro:', err.message);
    return json(res, 500, { ok: false, message: 'Erro interno ao ativar sessão.' });
  }
}

// ─── Pedido público de novo link (tela "receber link por e-mail") ─────────────
// POST ?acao=solicitar-link-acesso  { email }
// Resposta sempre neutra: não revela se o e-mail existe nem se houve envio.
async function _handleSolicitarLinkAcesso(req, res) {
  if (req.method !== 'POST') return json(res, 405, { ok: false, message: 'Método não permitido.' });

  const neutra = {
    ok: true,
    message: 'Se existir uma assinatura ativa para este e-mail, enviamos o link de acesso. '
      + 'Confira também o spam. Novos pedidos só são atendidos após '
      + `${LINK_REENVIO_INTERVALO_MIN} minutos (máximo de ${LINK_REENVIO_MAX_DIA} por dia).`,
  };

  const bruto = String((req.body || {}).email || '').trim();
  if (!bruto || bruto.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(bruto)) {
    return json(res, 400, { ok: false, message: 'Informe um e-mail válido.' });
  }

  try {
    const candidatos = [...new Set([bruto.toLowerCase(), bruto])];
    for (const e of candidatos) {
      const snap = await db.collection('usuarios').where('email', '==', e).limit(5).get();
      for (const doc of snap.docs) {
        const ativa = await doc.ref.collection('assinaturas')
          .where('status', 'in', STATUS_ASSINATURA_ATIVA).limit(1).get();
        if (ativa.empty) continue;
        await _enviarLinkAcessoComLimite(doc.ref);
        return json(res, 200, neutra);
      }
    }
  } catch (err) {
    console.error('[solicitar-link-acesso]', err.message);
  }
  return json(res, 200, neutra);
}

// ─── Compatibilidade: painel do assinante (agora reenvia por e-mail) ──────────
// POST ?acao=regenerar-token-ativacao  { uid, assinaturaId }
// Não devolve mais o link na resposta: ele só chega pelo e-mail cadastrado.
async function _handleRegenerarTokenAtivacao(req, res) {
  const sess = await _exigirSessaoAssinante(req, res);
  if (!sess) return;
  const uid = sess.uid;
  const { assinaturaId } = req.body || {};
  if (!assinaturaId) {
    return json(res, 400, { ok: false, message: 'assinaturaId é obrigatório.' });
  }

  try {
    const usuarioRef = db.collection('usuarios').doc(uid);
    const [usuarioSnap, assinaturaSnap] = await Promise.all([
      usuarioRef.get(),
      usuarioRef.collection('assinaturas').doc(assinaturaId).get(),
    ]);
    if (!usuarioSnap.exists) return json(res, 404, { ok: false, message: 'Usuário não encontrado.' });
    if (!assinaturaSnap.exists) return json(res, 404, { ok: false, message: 'Assinatura não encontrada.' });
    if (!_assinaturaAtiva(assinaturaSnap.data().status)) {
      return json(res, 403, { ok: false, codigo: 'assinatura_inativa', message: 'A assinatura não está ativa.' });
    }

    const r = await _enviarLinkAcessoComLimite(usuarioRef);
    if (!r.enviado) {
      const msg = r.motivo === 'intervalo'
        ? `Aguarde ${r.aguardar_min} min para pedir um novo envio.`
        : r.motivo === 'limite_dia'
          ? `Limite de ${LINK_REENVIO_MAX_DIA} envios por dia atingido. Tente amanhã ou fale com o suporte.`
          : 'Não foi possível enviar o e-mail agora. Tente novamente em instantes.';
      return json(res, 429, { ok: false, codigo: r.motivo || 'falha_envio', message: msg, aguardar_min: r.aguardar_min || null });
    }

    return json(res, 200, { ok: true, enviado: true, email_mascarado: r.email_mascarado });

  } catch (err) {
    console.error('[regenerar-token]', err);
    return json(res, 500, { ok: false, message: 'Erro interno. Tente novamente.' });
  }
}

// ─── Admin: reenvia o link de acesso (ou revoga e gera um novo) ───────────────
// POST ?acao=admin-enviar-link-acesso  { uid, assinaturaId?, revogar? }
// Sem limite de reenvio. "revogar" troca a versão do link: o link antigo deixa de valer.
// ATENÇÃO: esta rota ainda não autentica o admin (tratado na trilha do admin).
async function _handleAdminEnviarLinkAcesso(req, res) {
  const { uid, assinaturaId: assinaturaIdParam, revogar } = req.body || {};
  if (!uid) return json(res, 400, { ok: false, message: 'uid é obrigatório.' });

  try {
    const usuarioRef = db.collection('usuarios').doc(uid);
    const usuarioSnap = await usuarioRef.get();
    if (!usuarioSnap.exists) return json(res, 404, { ok: false, message: 'Usuário não encontrado.' });
    let usuarioData = usuarioSnap.data();
    if (!usuarioData.email) return json(res, 400, { ok: false, message: 'Usuário sem e-mail cadastrado.' });

    // Assinatura: a informada ou a ativa
    let assinaturaId = assinaturaIdParam;
    if (!assinaturaId) {
      const assSnap = await usuarioRef.collection('assinaturas')
        .where('status', 'in', STATUS_ASSINATURA_ATIVA).limit(1).get();
      if (assSnap.empty) return json(res, 403, { ok: false, message: 'Nenhuma assinatura ativa encontrada.' });
      assinaturaId = assSnap.docs[0].id;
    }
    const assinaturaSnap = await usuarioRef.collection('assinaturas').doc(assinaturaId).get();
    if (!assinaturaSnap.exists) return json(res, 404, { ok: false, message: 'Assinatura não encontrada.' });
    if (!_assinaturaAtiva(assinaturaSnap.data().status)) {
      return json(res, 403, { ok: false, message: 'Assinatura não está ativa.' });
    }

    if (revogar) {
      const novaVersao = _versaoLink(usuarioData) + 1;
      await usuarioRef.update({
        link_acesso_versao: novaVersao,
        link_acesso_revogado_em: admin.firestore.FieldValue.serverTimestamp(),
      });
      usuarioData = { ...usuarioData, link_acesso_versao: novaVersao };
    }

    const link = _montarLinkAcesso(uid, usuarioData);
    const enviado = await _enviarEmailLinkAcesso({ nome: usuarioData.nome, email: usuarioData.email, link });

    // O link NÃO é devolvido na resposta: ele só chega pelo e-mail cadastrado do assinante.
    return json(res, 200, { ok: true, enviado, revogado: !!revogar });

  } catch (err) {
    console.error('[admin-enviar-link-acesso]', err);
    return json(res, 500, { ok: false, message: 'Erro interno: ' + err.message });
  }
}

// ─── Validação periódica de sessão (chamado a cada 24h pelo app) ───────────
async function _handleValidarSessao(req, res) {
  if (req.method !== 'POST') return json(res, 405, { ok: false, message: 'Método não permitido.' });

  let municipiosPlano = [];

  const { uid, session_id } = req.body || {};
  if (!uid || !session_id) {
    return json(res, 400, { ok: false, message: 'uid e session_id obrigatórios.' });
  }

  const ua = req.headers['user-agent'] || '';
  const uaHash = crypto.createHash('md5').update(ua.slice(0, 80)).digest('hex').slice(0, 8);

  try {


    const sessaoRef = db.collection('usuarios').doc(uid).collection('sessoes').doc(session_id);
    const sessaoSnap = await sessaoRef.get();

    if (!sessaoSnap.exists) {
      console.warn(`[validar-sessao] Sessão NÃO encontrada para uid=${uid}, session_id=${session_id}`);
      return json(res, 200, {
        valido: false,
        motivo: 'sessao_nao_encontrada',
      });
    }

    const sessaoData = sessaoSnap.data();

        if (!sessaoData.ativo) {
      // Devolve o motivo real (limite_dispositivos, logout_usuario, revogado_admin,
      // cancelamento_admin, inatividade, assinatura_inativa) para o app explicar ao usuário
      return json(res, 200, {
        valido: false,
        motivo: sessaoData.desativado_motivo || 'sessao_invalida',
      });
    }

    const agora = Date.now();

    // Inatividade: sem uso há mais de SESSAO_INATIVIDADE_DIAS → encerra
    const ultimoMs = _msDe(sessaoData.ultimo_acesso) || _msDe(sessaoData.criado_em);
    if (ultimoMs && agora - ultimoMs > SESSAO_INATIVIDADE_DIAS * 24 * 60 * 60 * 1000) {
      await sessaoRef.update({
        ativo: false,
        desativado_motivo: 'inatividade',
        desativado_em: admin.firestore.FieldValue.serverTimestamp(),
      });
      return json(res, 200, { valido: false, motivo: 'inatividade' });
    }

    const updates = { ultimo_acesso: admin.firestore.FieldValue.serverTimestamp() };

    // Detecção de compartilhamento: UA diferente em menos de 1h
    if (sessaoData.ua_hash && sessaoData.ua_hash !== uaHash) {
      const ultimoAcessoMs = sessaoData.ultimo_acesso?.toMillis?.() || 0;
      if (agora - ultimoAcessoMs < 60 * 60 * 1000) {
        const distintos = (sessaoData.acessos_ua_distintos || 0) + 1;
        updates.acessos_ua_distintos = distintos;
        updates.ua_hash = uaHash;
        if (distintos >= 3) updates.compartilhamento_suspeito = true;
      } else {
        updates.ua_hash = uaHash;
      }
    }

    await sessaoRef.update(updates);

    // Verifica status atual da assinatura
    const assinaturaId = sessaoData.assinaturaId;
    let plano_slug = null;
    let features = {};
    let tiposInclusos = [];
    let statusAss = null;
    let assinaturaLida = false;     // true só se a leitura da assinatura funcionou
    let assinaturaExiste = false;

    if (assinaturaId) {
      try {
        const [usuarioSnap, assnSnap] = await Promise.all([
          db.collection('usuarios').doc(uid).get(),
          db.collection('usuarios').doc(uid).collection('assinaturas').doc(assinaturaId).get()
        ]);
        assinaturaLida = true;
        assinaturaExiste = assnSnap.exists;
        const userData = usuarioSnap.exists ? usuarioSnap.data() : {};

        if (assnSnap.exists) {
          const d = assnSnap.data();
          plano_slug = d.plano_slug || null;
          features = userData.features || d.features_snapshot || {}; // ← USUÁRIO PRIMEIRO
          statusAss = d.status || null;
          municipiosPlano = d.municipios_plano || [];
          tiposInclusos = await _resolverTiposInclusos(d.tipos_selecionados);
        }
      } catch (e) { /* não fatal */ }
    }

    // Assinatura inexistente ou inativa → invalida sessão
    // (falha de leitura NÃO invalida: mantém o benefício da dúvida)
    if (assinaturaLida && (!assinaturaExiste || !_assinaturaAtiva(statusAss))) {
        await sessaoRef.update({ ativo: false, desativado_motivo: 'assinatura_inativa' });
        return json(res, 200, {
        valido: false,
        motivo: 'assinatura_inativa',
      });
    }

    // ✅ Sucesso: retorna session_id para conferência no frontend
    return json(res, 200, {
      valido: true,
      plano_slug,
      features,
      tiposInclusos,
      assinaturaId,
      municipios_plano: municipiosPlano,
    });

  } catch (err) {
    console.error('[validar-sessao] Erro:', err.message);
    return json(res, 500, { ok: false, message: 'Erro interno ao validar sessão.' });
  }
}

// ─── Encerramento de sessão (logout do assinante) ─────────────────────────
async function _handleEncerrarSessao(req, res) {
  if (req.method !== 'POST') return json(res, 405, { ok: false, message: 'Método não permitido.' });

  const { uid, session_id } = req.body || {};
  if (!uid || !session_id) {
    return json(res, 400, { ok: false, message: 'uid e session_id obrigatórios.' });
  }

  try {
    const sessaoRef = db.collection('usuarios').doc(uid)
      .collection('sessoes').doc(session_id);
    const sessaoSnap = await sessaoRef.get();

    if (!sessaoSnap.exists) {
      return json(res, 404, { ok: false, message: 'Sessão não encontrada.' });
    }

    await sessaoRef.update({
      ativo: false,
      desativado_motivo: 'logout_usuario',
      desativado_em: admin.firestore.FieldValue.serverTimestamp(),
    });

    return json(res, 200, { ok: true });

  } catch (err) {
    console.error('[encerrar-sessao] Erro:', err.message);
    return json(res, 500, { ok: false, message: 'Erro interno ao encerrar sessão.' });
  }
}

// ─── Cadastro de assinatura: o SERVIDOR decide preço e campos ─────────────────
// Substitui as gravações feitas pelo navegador (upsertUsuario/registrarAssinatura) e
// o cálculo de preço do assinatura.js. O navegador envia só o formulário.
const _CICLOS_VALIDOS = [1, 3, 6, 12];
const _cod6 = (c) => String(c || '').replace(/\D/g, '').slice(0, 6);
const _txt = (v, max) => String(v ?? '').trim().slice(0, max);

function _cpfValido(cpf) {
  const d = String(cpf || '').replace(/\D/g, '');
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  for (const t of [9, 10]) {
    let soma = 0;
    for (let i = 0; i < t; i++) soma += Number(d[i]) * (t + 1 - i);
    const dv = ((soma * 10) % 11) % 10;
    if (dv !== Number(d[t])) return false;
  }
  return true;
}

// Limite simples de tentativas por chave (IP / e-mail), guardado no Firestore
async function _limiteTaxa(chave, max, janelaMs) {
  const ref = db.collection('rate_limits').doc(chave);
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const agora = Date.now();
    const d = snap.exists ? snap.data() : null;
    if (!d || d.ate <= agora) { tx.set(ref, { count: 1, ate: agora + janelaMs }); return true; }
    if (d.count >= max) return false;
    tx.update(ref, { count: d.count + 1 });
    return true;
  });
}

// Mesmas regras do validarECustomizarCupomAtomico, mas SÓ LEITURA (o uso é consumido no criar-pedido)
async function _lerCupomValido(codigo, planId, cicloMeses) {
  const cs = await db.collection('cupons').where('codigo', '==', codigo).limit(1).get();
  if (cs.empty) throw new Error('Cupom não encontrado.');
  const c = cs.docs[0].data();
  if (c.status !== 'ativo') throw new Error('Cupom inativo.');
  if (c.expira_em) {
    const now = new Date();
    const nowSP = new Date(now.getTime() + now.getTimezoneOffset() * 60000 - 3 * 3600000);
    if (nowSP > c.expira_em.toDate()) throw new Error('Cupom expirado.');
  }
  const maxUsos = c.max_usos || 0;
  if (maxUsos > 0 && (c.usos_atuais || 0) >= maxUsos) throw new Error('Limite de usos do cupom atingido.');
  if (c.plano_id && planId && c.plano_id !== planId) {
    const p = await db.collection('planos').doc(c.plano_id).get();
    throw new Error(`Este cupom é válido apenas para o plano ${p.data()?.nome || c.plano_id}.`);
  }
  if (c.ciclo_cupom && cicloMeses && String(c.ciclo_cupom) !== String(cicloMeses)) {
    throw new Error(`Este cupom é válido apenas para o ciclo de ${c.ciclo_cupom} mês(es).`);
  }
  return {
    codigo: c.codigo || codigo, tipo: c.tipo, valor: c.valor,
    restam: maxUsos > 0 ? maxUsos - (c.usos_atuais || 0) : null,
  };
}

async function _handleValidarCupom(req, res) {
  try {
    const b = req.body || {};
    const codigo = _txt(b.codigo, 40);
    if (!codigo) return json(res, 400, { ok: false, message: 'Digite um código de cupom.' });
    const ip = String(req.headers?.['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
    const chave = 'cp_ip_' + crypto.createHash('sha256').update(ip).digest('hex').slice(0, 24);
    if (!(await _limiteTaxa(chave, 20, 10 * 60 * 1000))) {
      return json(res, 429, { ok: false, message: 'Muitas tentativas. Aguarde alguns minutos.' });
    }
    const cupom = await _lerCupomValido(codigo, _txt(b.planId, 80), Number(b.cicloMeses));
    return json(res, 200, { ok: true, cupom });
  } catch (err) {
    return json(res, 400, { ok: false, message: err.message });
  }
}

async function _handleCriarAssinatura(req, res) {
  try {
    const b = req.body || {};
    const nome = _txt(b.nome, 120);
    const email = _txt(b.email, 160).toLowerCase();
    const cpf = String(b.cpf || '').replace(/\D/g, '');
    const planId = _txt(b.planId, 80);
    const ciclo = Number(b.cicloMeses);
    const codUf = _txt(b.codUf, 2).toUpperCase();
    const codMun = _cod6(b.codMunicipio);
    const cupomCodigo = _txt(b.cupomCodigo, 40);
    const origem = _txt(b.origem, 40) || 'direto';
    const tiposIds = [...new Set((Array.isArray(b.tiposSelecionados) ? b.tiposSelecionados : []).map((x) => String(x).slice(0, 60)))].slice(0, 30);

    if (nome.length < 3) return json(res, 400, { ok: false, message: 'Informe o nome completo.' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(res, 400, { ok: false, message: 'E-mail inválido.' });
    if (!_cpfValido(cpf)) return json(res, 400, { ok: false, message: 'CPF inválido.' });
    if (!planId) return json(res, 400, { ok: false, message: 'Plano não informado.' });
    if (!_CICLOS_VALIDOS.includes(ciclo)) return json(res, 400, { ok: false, message: 'Ciclo inválido.' });
    if (!/^[A-Z]{2}$/.test(codUf) || codMun.length !== 6) return json(res, 400, { ok: false, message: 'Informe o estado e o município.' });
    if (!tiposIds.length) return json(res, 400, { ok: false, message: 'Selecione ao menos uma newsletter.' });

    const ip = String(req.headers?.['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
    const h = (s) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 24);
    const okIp = await _limiteTaxa('ca_ip_' + h(ip), 20, 10 * 60 * 1000);
    const okEmail = await _limiteTaxa('ca_em_' + h(email), 8, 10 * 60 * 1000);
    if (!okIp || !okEmail) return json(res, 429, { ok: false, message: 'Muitas tentativas. Aguarde alguns minutos e tente novamente.' });

    const planoSnap = await db.collection('planos').doc(planId).get();
    if (!planoSnap.exists || planoSnap.data().ativo === false) return json(res, 404, { ok: false, message: 'Plano não encontrado.' });
    const plano = { id: planoSnap.id, ...planoSnap.data() };

    const tipoSnaps = await Promise.all(tiposIds.map((id) => db.collection('tipo_newsletters').doc(id).get()));
    if (tipoSnaps.some((s) => !s.exists || s.data().is_newsletter !== true)) {
      return json(res, 400, { ok: false, message: 'Newsletter selecionada inválida.' });
    }

    const maxExtras = Math.max(0, (Number(plano.features?.max_municipios) || 1) - 1);
    const vistos = new Set([codMun]);
    const extras = [];
    for (const e of (Array.isArray(b.municipiosExtras) ? b.municipiosExtras : [])) {
      const cod = _cod6(e?.cod_municipio);
      if (cod.length !== 6 || vistos.has(cod)) continue;
      vistos.add(cod);
      extras.push({ cod_municipio: cod, nome: _txt(e?.nome, 120) || cod, uf: _txt(e?.uf, 2).toUpperCase() });
    }
    if (extras.length > maxExtras) {
      return json(res, 400, { ok: false, message: `O plano permite ${maxExtras} município(s) adicional(is).` });
    }

    let cupom = null;
    if (cupomCodigo) {
      try { cupom = await _lerCupomValido(cupomCodigo, plano.id, ciclo); }
      catch (e) { return json(res, 400, { ok: false, message: e.message }); }
    }

    const preco = calcularPrecoAssinatura(plano, tiposIds, cupom, ciclo);
    if (preco.amountCentavos === 0 && !cupom) {
      return json(res, 400, { ok: false, message: 'Plano sem preço configurado. Entre em contato com o suporte.' });
    }
    if (preco.amountCentavos > 0 && preco.amountCentavos < 50) {
      return json(res, 400, { ok: false, message: 'Valor mínimo de cobrança não atingido.' });
    }

    const FV = admin.firestore.FieldValue;
    const TS = admin.firestore.Timestamp;
    const waNumber = b.whatsapp ? String(b.whatsapp).replace(/\D/g, '') : '';
    const perfilCampos = {
      nome, nome_busca: nome.toLowerCase(), cpfNormalizado: cpf,
      telefone: _txt(b.telefone, 30) || null,
      whatsapp: _txt(b.whatsapp, 30) || null, whatsapp_number: waNumber,
      tipo_perfil: _txt(b.perfil, 40) || null, preferencia_contato: _txt(b.preferencia, 20) || null,
      cod_uf: codUf, cod_municipio: codMun, nome_municipio: _txt(b.nomeMunicipio, 120) || null,
    };

    const usersCol = db.collection('usuarios');
    const uq = await usersCol.where('email', '==', email).limit(1).get();
    let userId;
    if (!uq.empty) {
      const uDoc = uq.docs[0];
      userId = uDoc.id;
      const ativa = await uDoc.ref.collection('assinaturas').where('status', 'in', ['ativa', 'aprovada']).limit(1).get();
      if (!ativa.empty) {
        return json(res, 409, { ok: false, code: 'ja_assinante', message: 'Este e-mail já possui uma assinatura ativa. Acesse pelo app ou peça um novo link de acesso.' });
      }
      // Não sobrescreve dados já preenchidos (nome, CPF...): só completa o que está vazio
      const u = uDoc.data() || {};
      const completar = {};
      for (const [k, v] of Object.entries(perfilCampos)) {
        if (v && (u[k] === undefined || u[k] === null || u[k] === '')) completar[k] = v;
      }
      if (b.whatsapp && u.whatsapp_optin === undefined) {
        completar.whatsapp_optin = b.whatsappOptin ?? true;
        completar.whatsapp_optin_em = FV.serverTimestamp();
      }
      completar.updatedAt = FV.serverTimestamp();
      await uDoc.ref.update(completar);
    } else {
      const novo = await usersCol.add({
        ...perfilCampos, email, ativo: false, plano_status: 'pendente_pagamento',
        whatsapp_optin: b.whatsapp ? (b.whatsappOptin ?? true) : false,
        whatsapp_optin_em: b.whatsapp ? FV.serverTimestamp() : null,
        plano_slug: plano.plano_slug || null, plano_ciclo: String(ciclo), features: plano.features || null,
        origem, data_cadastro: FV.serverTimestamp(), updatedAt: FV.serverTimestamp(),
      });
      userId = novo.id;
    }

    const agora = new Date();
    const renovacao = new Date(agora);
    renovacao.setMonth(renovacao.getMonth() + ciclo);
    const dadosAssinatura = {
      planId: plano.id, plano_slug: plano.plano_slug || null, plano_nome: plano.nome || null,
      ciclo: String(ciclo), ciclo_meses: ciclo, tipos_selecionados: tiposIds,
      valor_original: preco.totalBruto, valor_desconto: preco.desconto, valor_final: preco.total,
      amountCentavos: preco.amountCentavos, valor_base_mensal: preco.baseMensal,
      valor_mensal_contratado: preco.valor_mensal_contratado, desconto_mensal: preco.desconto_mensal,
      desconto_pct: preco.desconto_pct, tem_fidelizacao: preco.tem_fidelizacao,
      data_fim_fidelizacao: preco.tem_fidelizacao ? TS.fromDate(preco.data_fim_fidelizacao) : null,
      cupom: cupom ? cupomCodigo : null, cupom_utilizado: cupom ? cupom.codigo : null,
      features_snapshot: plano.features || null,
      municipios_plano: [{ cod_municipio: codMun, nome: _txt(b.nomeMunicipio, 120) || codMun, uf: codUf }, ...extras],
      data_inicio: TS.fromDate(agora), data_proxima_renovacao: TS.fromDate(renovacao),
      status: 'pendente_pagamento', paymentProvider: 'mercadopago', orderId: null, pedidoId: null, origem,
      email, cpfNormalizado: cpf, cod_uf: codUf, cod_municipio: codMun,
      preco_calculado_servidor: true, gratuidade_elegivel: preco.amountCentavos === 0,
      updatedAt: FV.serverTimestamp(),
    };

    const assCol = usersCol.doc(userId).collection('assinaturas');
    const pend = await assCol.where('status', '==', 'pendente_pagamento').get();
    const reuso = pend.docs
      .filter((d) => d.data().planId === plano.id && Number(d.data().ciclo_meses) === ciclo)
      .sort((x, y) => (y.data().data_cadastro?.toMillis?.() || 0) - (x.data().data_cadastro?.toMillis?.() || 0))[0];
    let assinaturaId;
    if (reuso) {
      await reuso.ref.update(dadosAssinatura);
      assinaturaId = reuso.id;
    } else {
      assinaturaId = (await assCol.add({ ...dadosAssinatura, data_cadastro: FV.serverTimestamp() })).id;
    }

    return json(res, 200, {
      ok: true, userId, assinaturaId, gratuito: preco.amountCentavos === 0,
      amountCentavos: preco.amountCentavos, total: preco.total, planoNome: plano.nome || null,
      planoSlug: plano.plano_slug || null, cicloMeses: ciclo, tiposSelecionados: tiposIds,
      cupomCodigo: cupom ? cupom.codigo : null, email,
    });
  } catch (err) {
    console.error('[criar-assinatura]', err);
    return json(res, 500, { ok: false, message: 'Não foi possível concluir o cadastro. Tente novamente.' });
  }
}

// ─── Painel do assinante: solicitações de suporte gravadas pelo SERVIDOR ───────
// O navegador envia uid + session_id; o servidor valida a sessão (mesmas regras do
// validar-sessao) e usa o assinaturaId da SESSÃO, nunca o enviado na requisição.
const _TIPOS_SOLICITACAO = ['treinamento', 'consultoria', 'newsletters', 'outros'];
const _MAX_ABERTAS = 5;
const _MAX_DESC = 2000;

async function _exigirSessaoAssinante(req, res) {
  const { uid, session_id } = req.body || {};
  if (!uid || !session_id) { json(res, 401, { ok: false, motivo: 'sessao_ausente', message: 'Sessão ausente.' }); return null; }
  const snap = await db.collection('usuarios').doc(String(uid)).collection('sessoes').doc(String(session_id)).get();
  if (!snap.exists) { json(res, 401, { ok: false, motivo: 'sessao_nao_encontrada', message: 'Sessão inválida.' }); return null; }
  const s = snap.data();
  if (!s.ativo) { json(res, 401, { ok: false, motivo: s.desativado_motivo || 'sessao_invalida', message: 'Sessão encerrada.' }); return null; }
  const ultimoMs = _msDe(s.ultimo_acesso) || _msDe(s.criado_em);
  if (ultimoMs && Date.now() - ultimoMs > SESSAO_INATIVIDADE_DIAS * 24 * 60 * 60 * 1000) {
    json(res, 401, { ok: false, motivo: 'inatividade', message: 'Sessão expirada por inatividade.' }); return null;
  }
  return { uid: String(uid), assinaturaId: s.assinaturaId || null };
}

const _contadorPendencias = () => db.collection('admin_contadores').doc('pendencias');

async function _handlePainelSolicitacao(req, res, acao) {
  try {
    const sess = await _exigirSessaoAssinante(req, res);
    if (!sess) return;
    const b = req.body || {};
    const col = db.collection('usuarios').doc(sess.uid).collection('solicitacoes');
    const FV = admin.firestore.FieldValue;

    if (acao === 'painel-solicitacao-criar') {
      const tipo = String(b.tipo || '').trim().toLowerCase();
      const descricao = String(b.descricao || '').trim();
      if (!_TIPOS_SOLICITACAO.includes(tipo)) return json(res, 400, { ok: false, message: 'Tipo de solicitação inválido.' });
      if (descricao.length < 3) return json(res, 400, { ok: false, message: 'Descreva sua solicitação.' });
      if (descricao.length > _MAX_DESC) return json(res, 400, { ok: false, message: `A descrição pode ter até ${_MAX_DESC} caracteres.` });
      if (!(await _limiteTaxa('pn_' + sess.uid, 10, 60 * 60 * 1000))) {
        return json(res, 429, { ok: false, message: 'Muitas solicitações em pouco tempo. Tente novamente mais tarde.' });
      }
      const abertas = await col.where('status', '==', 'aberta').get();
      if (abertas.docs.length >= _MAX_ABERTAS) {
        return json(res, 429, { ok: false, message: `Você já tem ${_MAX_ABERTAS} solicitações abertas. Aguarde o retorno ou cancele alguma.` });
      }
      const ref = col.doc();
      const batch = db.batch();
      batch.set(ref, { tipo, descricao, status: 'aberta', data_solicitacao: new Date().toISOString(), assinaturaId: sess.assinaturaId });
      batch.set(_contadorPendencias(), { solicitacoes: FV.increment(1) }, { merge: true });
      await batch.commit();
      return json(res, 200, { ok: true, solicitacaoId: ref.id });
    }

    const id = String(b.solicitacaoId || '').trim();
    if (!id) return json(res, 400, { ok: false, message: 'Solicitação não informada.' });
    const ref = col.doc(id);

    if (acao === 'painel-solicitacao-editar') {
      const descricao = String(b.descricao || '').trim();
      if (descricao.length < 3 || descricao.length > _MAX_DESC) return json(res, 400, { ok: false, message: `A descrição deve ter de 3 a ${_MAX_DESC} caracteres.` });
      const r = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return 404;
        if (snap.data().status !== 'aberta') return 409;
        tx.update(ref, { descricao, editada_em: new Date().toISOString() });
        return 200;
      });
      if (r === 404) return json(res, 404, { ok: false, message: 'Solicitação não encontrada.' });
      if (r === 409) return json(res, 409, { ok: false, message: 'Só é possível editar solicitações abertas.' });
      return json(res, 200, { ok: true });
    }

    if (acao === 'painel-solicitacao-cancelar') {
      const r = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return 404;
        if (snap.data().status !== 'aberta') return 409;
        tx.update(ref, { status: 'cancelada', cancelada_em: new Date().toISOString() });
        tx.set(_contadorPendencias(), { solicitacoes: FV.increment(-1) }, { merge: true });
        return 200;
      });
      if (r === 404) return json(res, 404, { ok: false, message: 'Solicitação não encontrada.' });
      if (r === 409) return json(res, 409, { ok: false, message: 'Só é possível cancelar solicitações abertas.' });
      return json(res, 200, { ok: true });
    }

    return json(res, 400, { ok: false, message: 'Ação inválida.' });
  } catch (err) {
    console.error('[painel-solicitacao]', err);
    return json(res, 500, { ok: false, message: 'Não foi possível concluir. Tente novamente.' });
  }
}

// ─── Cancelamento pelo painel: a multa é calculada pelo SERVIDOR ──────────────
// Mesma fórmula que o painel usava no navegador (meses usados × desconto mensal dentro da fidelização).
function _calcularMultaFidelizacao(assin, agora = new Date()) {
  let inicio = assin.data_inicio?.toDate?.() || (assin.data_inicio ? new Date(assin.data_inicio) : null);
  if (!inicio || isNaN(inicio)) inicio = agora;
  const fim = assin.data_fim_fidelizacao?.toDate?.() || null;
  const temFid = !!assin.tem_fidelizacao && !!fim;
  const dentroFid = temFid && agora < fim;
  const mesesUsados = Math.max(1, Math.ceil((agora - inicio) / (30 * 24 * 60 * 60 * 1000)));
  const descontoMensal = Number(assin.desconto_mensal) || 0;
  const valorMulta = dentroFid ? Math.round(descontoMensal * mesesUsados * 100) / 100 : 0;
  return { inicio, fim, temFid, dentroFid, mesesUsados, descontoMensal, valorMulta };
}

async function _handlePainelCancelamento(req, res, acao) {
  try {
    const sess = await _exigirSessaoAssinante(req, res);
    if (!sess) return;
    const userRef = db.collection('usuarios').doc(sess.uid);

    // Assinatura da SESSÃO (ou, se a sessão não tiver, a primeira ativa)
    let assinDoc = null;
    if (sess.assinaturaId) {
      const s = await userRef.collection('assinaturas').doc(sess.assinaturaId).get();
      if (s.exists && ['ativa', 'aprovada'].includes(s.data().status)) assinDoc = { id: s.id, data: s.data() };
    }
    if (!assinDoc) {
      const q = await userRef.collection('assinaturas').where('status', '==', 'ativa').limit(1).get();
      if (!q.empty) assinDoc = { id: q.docs[0].id, data: q.docs[0].data() };
    }
    if (!assinDoc) return json(res, 409, { ok: false, message: 'Nenhuma assinatura ativa encontrada para solicitar cancelamento.' });

    const solCol = userRef.collection('solicitacoes');
    const abertas = await solCol.where('status', '==', 'aberta').get();
    const jaTemCancelamento = abertas.docs.some((d) => d.data().tipo === 'cancelamento');
    const m = _calcularMultaFidelizacao(assinDoc.data);

    if (acao === 'painel-cancelamento-simular') {
      return json(res, 200, {
        ok: true, assinaturaId: assinDoc.id, jaTemCancelamento,
        plano: assinDoc.data.plano_nome || assinDoc.data.plano_slug || 'Plano',
        ciclo: assinDoc.data.ciclo_meses || assinDoc.data.ciclo || null,
        inicio: m.inicio.toISOString(), fimFid: m.fim ? m.fim.toISOString() : null,
        mesesUsados: m.mesesUsados, valorMulta: m.valorMulta, descontoMensal: m.descontoMensal, temFid: m.temFid, dentroFid: m.dentroFid,
      });
    }

    if (acao === 'painel-cancelamento-solicitar') {
      if (jaTemCancelamento) return json(res, 409, { ok: false, message: 'Você já tem uma solicitação de cancelamento em análise.' });
      if (!(await _limiteTaxa('pc_' + sess.uid, 5, 60 * 60 * 1000))) {
        return json(res, 429, { ok: false, message: 'Muitas tentativas. Tente novamente mais tarde.' });
      }
      const descricao = String(req.body?.descricao || '').trim().slice(0, _MAX_DESC) || 'Solicitação de cancelamento via painel do assinante';
      const ref = solCol.doc();
      const batch = db.batch();
      batch.set(ref, {
        tipo: 'cancelamento', descricao, status: 'aberta', data_solicitacao: new Date().toISOString(), assinaturaId: assinDoc.id,
        calculo_multa: {
          tem_fidelizacao: m.temFid, meses_usados: m.mesesUsados, desconto_mensal: m.descontoMensal,
          valor_ajuste: m.valorMulta, dentro_periodo: m.dentroFid, data_fim_fidelizacao: m.fim ? m.fim.toISOString() : null,
        },
      });
      batch.set(_contadorPendencias(), { solicitacoes: admin.firestore.FieldValue.increment(1) }, { merge: true });
      await batch.commit();
      return json(res, 200, { ok: true, solicitacaoId: ref.id, valorMulta: m.valorMulta });
    }
    return json(res, 400, { ok: false, message: 'Ação inválida.' });
  } catch (err) {
    console.error('[painel-cancelamento]', err);
    return json(res, 500, { ok: false, message: 'Não foi possível concluir. Tente novamente.' });
  }
}

// ─── Captura de lead: o SERVIDOR decide (token, validade, limite de trial, e-mail) ───
const _LIMITE_TRIAL = 3;
const _PERFIS_LEAD = ['prefeito', 'secretario', 'tecnico', 'contador', 'pesquisador', 'cacs', 'cidadao'];
const _PREFS_LEAD = ['E-mail', 'WhatsApp', 'Ligação'];
let _sbAdmin = null;
function _supabase() {
  if (!_sbAdmin) {
    const url = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
    const key = process.env.VITE_SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_KEY;
    if (!url || !key) throw new Error('Supabase não configurado no servidor.');
    _sbAdmin = createClient(url, key, { auth: { persistSession: false } });
  }
  return _sbAdmin;
}

// ─── Proxy do admin para o Supabase (lista branca de tabela + método) ────────
const _ADMIN_DB = {
  leads: ['GET', 'HEAD', 'PATCH'],
  leads_envios: ['GET', 'POST', 'PATCH'],
  leads_mensagens: ['GET', 'POST'],
  leads_interacoes: ['GET', 'POST'],
  chat_edicoes_indices: ['POST', 'PATCH'],
  newsletter_vitrine_app: ['GET', 'POST', 'DELETE'],
  indicadores: ['GET'],
  config_vitrine: ['PATCH'],
  config_vitrine_indicadores: ['GET', 'POST', 'DELETE'],
  log_envio_automatico: ['POST'],
};

async function _handleAdminDb(req, res) {
  const { method, path, headers = {}, body } = req.body || {};
  const alvo = new URL(String(path || ''), 'http://local');
  const tabela = alvo.pathname.match(/^\/rest\/v1\/([a-z0-9_]+)$/)?.[1];
  if (!tabela || !Object.hasOwn(_ADMIN_DB, tabela) || !_ADMIN_DB[tabela].includes(method)) {
    return json(res, 403, { message: `Operação não permitida: ${method} ${tabela || path}` });
  }

  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_KEY || process.env.VITE_SUPABASE_SERVICE_KEY;
  const h = { apikey: key, Authorization: `Bearer ${key}` };
  for (const nome of ['accept', 'content-type', 'prefer', 'range', 'range-unit']) {
    if (headers[nome]) h[nome] = headers[nome];
  }

  const r = await fetch(`${url}${alvo.pathname}${alvo.search}`, {
    method,
    headers: h,
    body: ['GET', 'HEAD'].includes(method) ? undefined : body,
  });
  for (const nome of ['content-type', 'content-range']) {
    const v = r.headers.get(nome);
    if (v) res.setHeader(nome, v);
  }
  res.statusCode = r.status;
  res.end(await r.text());
}
//const _escHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function _aplicarPlaceholdersLead(tpl, d) {
  const v = {
    nome: _escHtml(d.nome), email: _escHtml(d.email), tipo: _escHtml(d.interesses.join(', ')), interesse: _escHtml(d.interesses.join(', ')),
    uf: _escHtml(d.cod_uf), municipio: _escHtml(d.nome_municipio), cargo: _escHtml(d.perfil), preferencia_contato: _escHtml(d.preferencia_contato),
    link_ativacao: d.link_ativacao || '',
  };
  return String(tpl || '').replace(/{{\s*(\w+)\s*}}/gi, (m, k) => (v[k.toLowerCase()] !== undefined ? v[k.toLowerCase()] : m));
}

async function _enviarRespostaAutomaticaLead(momento, dados) {
  try {
    const snap = await db.collection('respostas_automaticas').where('momento_envio', '==', momento)
      .where('ativo', '==', true).where('enviar_automaticamente', '==', true).get();
    for (const doc of snap.docs) {
      const msg = doc.data();
      try { await enviarEmail({ para: dados.email, assunto: String(msg.titulo || 'Radar SIOPE'), html: _aplicarPlaceholdersLead(msg.mensagem_html, dados) }); }
      catch (e) { console.error('[captura-lead] falha ao enviar e-mail automático:', e.message); }
    }
  } catch (e) { console.error('[captura-lead] respostas automáticas:', e.message); }
}

async function _gerarLinkAcessoTrial(sb, leadId) {
  const v = await db.collection('newsletters').where('vitrine_leads', '==', true).where('enviada', '==', true).limit(1).get();
  if (v.empty) throw new Error('Nenhuma edição configurada como vitrine para leads.');
  const newsletterId = v.docs[0].id;
  const token = crypto.randomBytes(16).toString('hex');
  const { data, error } = await sb.from('leads_envios').insert({
    lead_id: leadId, newsletter_id: newsletterId, data_envio: new Date().toISOString(), status: 'enviado',
    token_acesso: token, expira_em: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString(), origem: 'trial',
  }).select('id').single();
  if (error) throw new Error(`Erro ao inserir em leads_envios: ${error.message}`);
  const b64 = Buffer.from(`nid=${newsletterId}&env=${data.id}&uid=${leadId}&token=${token}`).toString('base64');
  const base = (process.env.NEXT_PUBLIC_BASE_URL || 'https://app.radarsiope.com.br').replace(/\/$/, '');
  return `${base}/verNewsletterComToken.html?d=${encodeURIComponent(b64)}`;
}

async function _handleCapturaLead(req, res) {
  try {
    const b = req.body || {};
    const nome = String(b.nome || '').replace(/[<>]/g, '').trim().slice(0, 120);
    const email = String(b.email || '').trim().toLowerCase().slice(0, 160);
    const telefone = String(b.telefone || '').trim().slice(0, 20);
    const perfil = String(b.perfil || '');
    const preferencia = String(b.preferencia || '');
    const mensagem = String(b.mensagem || '').trim().slice(0, 2000);
    const interesses = [...new Set((Array.isArray(b.interesses) ? b.interesses : []).map((x) => String(x).trim().slice(0, 60)).filter(Boolean))].slice(0, 20);
    const codUf = String(b.codUf || '').trim().toUpperCase().slice(0, 2);
    const codMun = String(b.codMunicipio || '').replace(/\D/g, '').slice(0, 6);
    const nomeMun = String(b.nomeMunicipio || '').trim().slice(0, 120);
    const origemBruta = String(b.origem || '').trim();
    const origem = /^[a-z0-9_-]{1,40}$/i.test(origemBruta) ? origemBruta : 'origem_nao_informada';
    const telDig = telefone.replace(/\D/g, '');

    const erro = (m) => json(res, 400, { ok: false, message: m });
    if (nome.length < 3) return erro('Nome deve ter pelo menos 3 caracteres.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return erro('E-mail inválido.');
    if (telDig.length < 10 || telDig.length > 11) return erro('Telefone inválido.');
    if (!_PERFIS_LEAD.includes(perfil)) return erro('Selecione o perfil.');
    if (!_PREFS_LEAD.includes(preferencia)) return erro('Selecione uma preferência de contato.');
    if (!interesses.length) return erro('Selecione pelo menos um interesse.');
    if (!/^[A-Z]{2}$/.test(codUf) || codMun.length !== 6) return erro('Informe o estado e o município.');

    const ip = String(req.headers?.['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
    const h = (s) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 24);
    if (!(await _limiteTaxa('cl_ip_' + h(ip), 15, 10 * 60 * 1000)) || !(await _limiteTaxa('cl_em_' + h(email), 5, 10 * 60 * 1000))) {
      return json(res, 429, { ok: false, message: 'Muitas tentativas. Aguarde alguns minutos e tente novamente.' });
    }

    const sb = _supabase();
    const dadosLead = { nome, nome_lowercase: nome.toLowerCase(), email, telefone, perfil, mensagem: mensagem || null, interesses,
      preferencia_contato: preferencia, origem, cod_uf: codUf, cod_municipio: codMun, nome_municipio: nomeMun };
    const rpc = async (nomeRpc, args) => { const { error } = await sb.rpc(nomeRpc, args); if (error) throw new Error(`${nomeRpc}: ${error.message}`); };
    const pDados = { p_email: email, p_nome: nome, p_telefone: telefone, p_perfil: perfil, p_interesses: interesses, p_preferencia_contato: preferencia,
      p_origem: origem, p_cod_uf: codUf, p_cod_municipio: codMun, p_nome_municipio: nomeMun };
    const atualizarDados = () => rpc('lead_atualizar_dados', { ...pDados, p_mensagem: mensagem || null });
    const atualizarStatus = (status, respondida, resposta) => rpc('lead_atualizar_status', { p_email: email, p_status: status,
      p_mensagem_respondida: respondida, p_mensagem_respondida_em: respondida ? new Date().toISOString() : null, p_mensagem_resposta: resposta });
    const atualizarCompleto = (status, msgOverride) => rpc('lead_atualizar', { ...pDados, p_mensagem: msgOverride !== undefined ? msgOverride : (mensagem || null),
      p_status: status, p_mensagem_respondida: false, p_mensagem_respondida_em: null, p_mensagem_resposta: null });
    const inserirNovo = async () => {
      const { data, error } = await sb.from('leads').insert([{ ...dadosLead, status: 'Novo', data_criacao: new Date().toISOString() }]).select();
      if (error) throw error;
      return data[0].id;
    };
    const registrarFalha = async (err) => {
      try { await atualizarStatus('Trial com falha', false, `⚠️ Falha ao gerar acesso trial: ${String(err?.message || err).slice(0, 300)}`); } catch (e) { console.error('[captura-lead] falha ao registrar falha:', e.message); }
    };

    const { data: existenteId, error: errBusca } = await sb.rpc('lead_buscar_por_email', { p_email: email });
    if (errBusca) throw new Error('lead_buscar_por_email: ' + errBusca.message);

    let leadId, tipoMensagem = 'primeiro_contato', linkAcesso = null, mensagemModal = null, enviarAuto = true, mensagemParaContagem = mensagem || null;
    const MSG_TRIAL = 'Acesso de demonstração (72h) enviado automaticamente por e-mail.';

    if (origem === 'trial') {
      if (!existenteId) {
        leadId = await inserirNovo();
        try { linkAcesso = await _gerarLinkAcessoTrial(sb, leadId); tipoMensagem = 'acesso_trial'; await atualizarStatus('Trial enviado', true, MSG_TRIAL); }
        catch (err) { console.error('[captura-lead] trial:', err.message); if (!linkAcesso) await registrarFalha(err); }
      } else {
        leadId = existenteId;
        const { data: cont, error: errCont } = await sb.rpc('contar_acessos_trial', { p_lead_id: leadId });
        if (errCont) throw new Error('contar_acessos_trial: ' + errCont.message);
        const anterior = cont || 0;
        if (anterior < _LIMITE_TRIAL) {
          await atualizarDados();
          try {
            linkAcesso = await _gerarLinkAcessoTrial(sb, leadId); tipoMensagem = 'acesso_trial_recorrente';
            await atualizarStatus('Trial enviado', true, MSG_TRIAL);
            mensagemModal = `Prontinho! Enviamos o link de acesso de demonstração para o seu e-mail. Esta foi a solicitação nº ${anterior + 1} de ${_LIMITE_TRIAL} disponíveis.`;
          } catch (err) { console.error('[captura-lead] trial:', err.message); if (!linkAcesso) await registrarFalha(err); }
        } else {
          const contagem = `${anterior + 1}ª solicitação de acesso trial`;
          await atualizarCompleto('Trial esgotado', (mensagem ? mensagem + ' ' : '') + '(' + contagem + ')');
          tipoMensagem = 'limite_acesso_trial'; enviarAuto = false; mensagemParaContagem = contagem;
          mensagemModal = 'Você já utilizou todas as suas solicitações de acesso de demonstração. Nossa equipe vai entrar em contato em breve para apresentar o plano ideal para você.';
        }
      }
    } else if (!existenteId) { leadId = await inserirNovo(); }
    else { leadId = existenteId; await atualizarCompleto('Novo'); }

    if (enviarAuto) {
      await _enviarRespostaAutomaticaLead(tipoMensagem, { nome, email, interesses, perfil, preferencia_contato: preferencia, cod_uf: codUf, nome_municipio: nomeMun, link_ativacao: linkAcesso });
    }
    try {
      const inc = {};
      if (!['acesso_trial', 'acesso_trial_recorrente'].includes(tipoMensagem)) inc.leads_novos = admin.firestore.FieldValue.increment(1);
      if (mensagemParaContagem) inc.leads_mensagens = admin.firestore.FieldValue.increment(1);
      if (Object.keys(inc).length) await db.collection('admin_contadores').doc('pendencias').set(inc, { merge: true });
    } catch (e) { console.warn('[captura-lead] contador:', e.message); }

    return json(res, 200, { ok: true, mensagemModal });
  } catch (err) {
    console.error('[captura-lead]', err);
    return json(res, 500, { ok: false, message: 'Não foi possível enviar agora. Tente novamente em instantes.' });
  }
}

// ─── App (verNewsletterComToken): ações gravadas pelo SERVIDOR ─────────────────
// Identifica o chamador: assinante (uid + session_id, validados no Firestore) ou
// lead (uid + env + token, validados no Supabase com a chave de servidor).
const _LIMITE_COMPARTILHAMENTO_LEAD = 5;
const _REACOES_VALIDAS = ['decepcionou', 'regular', 'bom', 'muito_bom', 'excelente'];
const _FEEDBACK_MAX = 500;

const _igualSeguro = (a, b) => {
  const x = Buffer.from(String(a ?? '')), y = Buffer.from(String(b ?? ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

// Autoridade do token, da validade e da contagem de acessos do lead.
// contar=true (só app-registrar-acesso) incrementa acessos_totais e sinaliza compartilhamento.
async function _validarEnvioLead(b, { contar = false } = {}) {
  const env = String(b.env ?? ''), leadId = String(b.uid ?? ''), token = String(b.token ?? '');
  const falha = (status, motivo, message) => ({ erro: { status, motivo, message } });
  if (!/^\d+$/.test(env) || !/^\d+$/.test(leadId) || !token) return falha(401, 'link_invalido', 'Link inválido.');

  const sb = _supabase();
  const { data: row, error } = await sb.from('leads_envios').select('*').eq('id', env).eq('lead_id', leadId).maybeSingle();
  if (error) throw new Error('leads_envios: ' + error.message);
  if (!row) return falha(404, 'envio_nao_encontrado', 'Envio não encontrado.');
  if (!row.token_acesso || !_igualSeguro(row.token_acesso, token)) return falha(401, 'token_invalido', 'Token inválido.');
  if (row.expira_em && Date.now() > new Date(row.expira_em).getTime()) return falha(410, 'expirado', 'Este link expirou.');

  let total = row.acessos_totais || 0;
  if (contar) {
    total += 1;
    const { error: eUp } = await sb.from('leads_envios')
      .update({ ultimo_acesso: new Date().toISOString(), acessos_totais: total }).eq('id', env);
    if (eUp) console.warn('[app] contagem de acessos:', eUp.message);
  }
  if (row.origem !== 'trial' && total > _LIMITE_COMPARTILHAMENTO_LEAD) {
    if (contar) {
      const { error: eSin } = await sb.from('leads_envios').update({ sinalizacao_compartilhamento: true }).eq('id', env);
      if (eSin) console.warn('[app] sinalização:', eSin.message);
    }
    return falha(403, 'compartilhamento', 'Identificamos múltiplos acessos.');
  }
  return {
    lead: {
      leadId, envioId: env, newsletterId: row.newsletter_id || null, origem: row.origem || null,
      expiraEm: row.expira_em || null, acessosTotais: total, criadoEm: row.criado_em || row.data_envio || null,
    },
  };
}

// Retorna { tipo:'assinante', uid, assinaturaId } | { tipo:'lead', leadId, ... } | null (resposta de erro já enviada).
async function _identificarChamador(req, res, { contar = false, soAssinante = false } = {}) {
  const b = req.body || {};
  if (b.session_id) {
    const sess = await _exigirSessaoAssinante(req, res);
    return sess ? { tipo: 'assinante', ...sess } : null;
  }
  if (!soAssinante && b.env && b.token) {
    const r = await _validarEnvioLead(b, { contar });
    if (r.erro) { json(res, r.erro.status, { ok: false, motivo: r.erro.motivo, message: r.erro.message }); return null; }
    return { tipo: 'lead', ...r.lead };
  }
  json(res, 401, { ok: false, motivo: 'identificacao_ausente', message: 'Identificação ausente.' });
  return null;
}

const _idVotante = (c) => (c.tipo === 'assinante' ? 'a_' + c.uid : 'l_' + c.leadId);

// Lead só interage com a edição vinculada ao seu envio.
const _leadForaDaEdicao = (c, nid) => c.tipo === 'lead' && c.newsletterId && c.newsletterId !== nid;

async function _handleAppRegistrarAcesso(req, res) {
  const c = await _identificarChamador(req, res, { contar: true });
  if (!c) return;
  if (c.tipo !== 'lead') return json(res, 400, { ok: false, message: 'Ação exclusiva de leads.' });
  return json(res, 200, {
    ok: true, newsletterId: c.newsletterId, origem: c.origem, expiraEm: c.expiraEm,
    acessosTotais: c.acessosTotais, criadoEm: c.criadoEm,
  });
}

async function _handleAppReagir(req, res) {
  const c = await _identificarChamador(req, res);
  if (!c) return;
  const b = req.body || {};
  const nid = String(b.newsletterId || '').trim();
  const chave = String(b.chave || '');
  if (!nid || !_REACOES_VALIDAS.includes(chave)) return json(res, 400, { ok: false, message: 'Dados inválidos.' });
  if (c.tipo === 'assinante' && !(await _temAssinaturaAtiva(c.uid))) {
    return json(res, 403, { ok: false, message: 'Assinatura inativa.' });
  }
  if (_leadForaDaEdicao(c, nid)) return json(res, 403, { ok: false, message: 'Este link não dá acesso a esta edição.' });

  const votante = _idVotante(c);
  if (!(await _limiteTaxa('rx_' + votante, 60, 60 * 60 * 1000))) {
    return json(res, 429, { ok: false, message: 'Muitas reações em pouco tempo.' });
  }
  const FV = admin.firestore.FieldValue;
  const nlRef = db.collection('newsletters').doc(nid);
  const votoRef = nlRef.collection('reacoes').doc(votante);
  // O voto anterior vem do servidor (reacoes/{votante}), não do navegador: impede inflar/deflar contadores.
  const minha = await db.runTransaction(async (tx) => {
    const [nl, voto] = await Promise.all([tx.get(nlRef), tx.get(votoRef)]);
    if (!nl.exists) return undefined;
    const anterior = voto.exists ? voto.data().chave : null;
    if (anterior === chave) {
      tx.update(nlRef, { [`reactions.${chave}`]: FV.increment(-1) });
      tx.delete(votoRef);
      return null;
    }
    const upd = { [`reactions.${chave}`]: FV.increment(1) };
    if (anterior) upd[`reactions.${anterior}`] = FV.increment(-1);
    tx.update(nlRef, upd);
    tx.set(votoRef, { chave, atualizado_em: new Date() });
    return chave;
  });
  if (minha === undefined) return json(res, 404, { ok: false, message: 'Edição não encontrada.' });
  return json(res, 200, { ok: true, minha });
}

async function _handleAppFeedback(req, res) {
  const c = await _identificarChamador(req, res);
  if (!c) return;
  const b = req.body || {};
  const nid = String(b.newsletterId || '').trim();
  const texto = String(b.texto || '').trim();
  if (!nid || !texto) return json(res, 400, { ok: false, message: 'Escreva seu feedback.' });
  if (texto.length > _FEEDBACK_MAX) return json(res, 400, { ok: false, message: `O feedback pode ter até ${_FEEDBACK_MAX} caracteres.` });
  if (c.tipo === 'assinante' && !(await _temAssinaturaAtiva(c.uid))) {
    return json(res, 403, { ok: false, message: 'Assinatura inativa.' });
  }
  if (_leadForaDaEdicao(c, nid)) return json(res, 403, { ok: false, message: 'Este link não dá acesso a esta edição.' });

  const votante = _idVotante(c);
  if (!(await _limiteTaxa('fb_' + votante, 5, 60 * 60 * 1000))) {
    return json(res, 429, { ok: false, message: 'Muitos envios em pouco tempo. Tente novamente mais tarde.' });
  }
  const nlRef = db.collection('newsletters').doc(nid);
  if (!(await nlRef.get()).exists) return json(res, 404, { ok: false, message: 'Edição não encontrada.' });

  // Identidade vem do servidor, nunca do corpo da requisição.
  let quem;
  if (c.tipo === 'assinante') {
    const uRef = db.collection('usuarios').doc(c.uid);
    const [uSnap, aSnap] = await Promise.all([
      uRef.get(),
      c.assinaturaId ? uRef.collection('assinaturas').doc(c.assinaturaId).get() : Promise.resolve(null),
    ]);
    const u = uSnap.exists ? uSnap.data() : {};
    const a = aSnap && aSnap.exists ? aSnap.data() : {};
    quem = { segmento: 'assinante', plano: a.plano_slug || a.plano || null, email: u.email || null, usuario_id: c.uid, nome: u.nome || null };
  } else {
    const { data: l } = await _supabase().from('leads').select('nome,email').eq('id', c.leadId).maybeSingle();
    quem = { segmento: 'lead', plano: null, email: l?.email || null, usuario_id: c.leadId, nome: l?.nome || null };
  }
  const batch = db.batch();
  batch.set(nlRef.collection('feedbacks').doc(), {
    texto, ...quem, data: admin.firestore.Timestamp.now(), respondido: false,
  });
  batch.set(_contadorPendencias(), { feedbacks: admin.firestore.FieldValue.increment(1) }, { merge: true });
  await batch.commit();
  return json(res, 200, { ok: true });
}

async function _handleAppGruposAtivos(req, res) {
  const c = await _identificarChamador(req, res, { soAssinante: true });
  if (!c) return;
  if (!c.assinaturaId) return json(res, 400, { ok: false, message: 'Assinatura não encontrada na sessão.' });
  // assinaturaId vem da SESSÃO, nunca do corpo da requisição.
  await db.collection('usuarios').doc(c.uid).collection('assinaturas').doc(c.assinaturaId)
    .update({ links_grupos_ativos: true });
  return json(res, 200, { ok: true });
}

// Ponte de identidade: troca sessão de assinante / link de lead por um custom token do Firebase.
async function _handleAppToken(req, res) {
  const c = await _identificarChamador(req, res);
  if (!c) return;
  if (!(await _limiteTaxa('tk_' + _idVotante(c), 120, 60 * 60 * 1000))) {
    return json(res, 429, { ok: false, message: 'Muitas tentativas. Tente mais tarde.' });
  }
  let uidFirebase, claims;
  if (c.tipo === 'assinante') {
    uidFirebase = c.uid;
    claims = { t: 'assinante', at: await _temAssinaturaAtiva(c.uid), ...(c.assinaturaId ? { aid: c.assinaturaId } : {}) };
  } else {
    // "ate" (epoch em segundos) permite às regras cortar o acesso quando o link vence.
    const fimMs = c.expiraEm ? new Date(c.expiraEm).getTime() : Date.now() + 24 * 60 * 60 * 1000;
    uidFirebase = 'lead_' + c.leadId;
    claims = { t: 'lead', nid: c.newsletterId || '', ate: Math.floor(fimMs / 1000) };
  }
  const token = await admin.auth().createCustomToken(uidFirebase, claims);
  return json(res, 200, { ok: true, token });
}

// Vitrine da Trilha (lead/visitante): só metadados, nunca o conteúdo das edições.
let _vitrineCache = { ts: 0, edicoes: null };

async function _handleAppVitrine(req, res) {
  if (!_vitrineCache.edicoes || Date.now() - _vitrineCache.ts > 5 * 60 * 1000) {
    const snap = await db.collection('newsletters')
      .where('enviada', '==', true)
      .orderBy('data_publicacao', 'desc')
      .limit(500)
      .select('titulo', 'tipo', 'edicao', 'formato')
      .get();
    _vitrineCache = { ts: Date.now(), edicoes: snap.docs.map((d) => ({ id: d.id, ...d.data() })) };
  }
  return json(res, 200, { ok: true, edicoes: _vitrineCache.edicoes });
}

async function _handleAppAcademiaConvite(req, res) {
  const c = await _identificarChamador(req, res, { soAssinante: true });
  if (!c) return;
  const escolha = req.body?.escolha;
  const ref = db.collection('usuarios').doc(c.uid);
  const agora = new Date().toISOString();
  if (escolha === 'adiar') {
    await ref.update({ 'academia.convite_ultima_exibicao': agora });
  } else if (escolha === 'recusar') {
    if ((await ref.get()).data()?.academia?.status === 'membro') {
      return json(res, 409, { ok: false, message: 'Você já é membro da Academia.' });
    }
    await ref.update({ 'academia.status': 'recusado', 'academia.data_recusa': agora });
  } else {
    return json(res, 400, { ok: false, message: 'Dados inválidos.' });
  }
  return json(res, 200, { ok: true });
}

async function _handleAppPush(req, res) {
  const c = await _identificarChamador(req, res, { soAssinante: true });
  if (!c) return;
  const b = req.body || {};
  const FV = admin.firestore.FieldValue;
  const dados = {};
  if (typeof b.consentimento === 'boolean') {
    Object.assign(dados, { push_consentimento: b.consentimento, push_consentimento_em: FV.serverTimestamp() });
  }
  const playerId = _txt(b.playerId, 80);
  if (playerId) {
    Object.assign(dados, {
      onesignal_player_id: playerId,
      onesignal_id: _txt(b.onesignalId, 80) || null,
      push_opt_in: true,
      push_opt_in_em: FV.serverTimestamp(),
      push_plataforma: _txt(b.plataforma, 20) || null,
    });
  }
  if (!Object.keys(dados).length) return json(res, 400, { ok: false, message: 'Dados inválidos.' });
  await db.collection('usuarios').doc(c.uid).update(dados);
  return json(res, 200, { ok: true });
}

// Dados do próprio lead (o token do link é validado no servidor)
async function _handleAppLead(req, res) {
  const c = await _identificarChamador(req, res);
  if (!c) return;
  if (c.tipo !== 'lead') return json(res, 400, { ok: false, message: 'Ação exclusiva de leads.' });
  const sb = _supabase();
  const [lead, msgs] = await Promise.all([
    sb.from('leads').select('*').eq('id', c.leadId).maybeSingle(),
    sb.from('leads_mensagens').select('id, texto, criado_em')
      .eq('lead_id', c.leadId).eq('tipo', 'mensagem_admin')
      .order('criado_em', { ascending: false }).limit(20),
  ]);
  if (lead.error) throw new Error('leads: ' + lead.error.message);
  if (!lead.data) return json(res, 404, { ok: false, message: 'Destinatário não encontrado.' });
  if (msgs.error) console.warn('[app-lead] mensagens:', msgs.error.message);
  const { mensagem, mensagem_resposta, motivo_descadastro, ...dados } = lead.data;
  return json(res, 200, { ok: true, lead: dados, mensagens: msgs.data || [] });
}

async function _handleApp(req, res, acao) {
  try {
    if (acao === 'app-lead') return await _handleAppLead(req, res);
    if (acao === 'app-academia-convite') return await _handleAppAcademiaConvite(req, res);
    if (acao === 'app-push') return await _handleAppPush(req, res);
    if (acao === 'app-vitrine') return await _handleAppVitrine(req, res);
    if (acao === 'app-token') return await _handleAppToken(req, res);
    if (acao === 'app-registrar-acesso') return await _handleAppRegistrarAcesso(req, res);
    if (acao === 'app-reagir') return await _handleAppReagir(req, res);
    if (acao === 'app-feedback') return await _handleAppFeedback(req, res);
    if (acao === 'app-grupos-ativos') return await _handleAppGruposAtivos(req, res);
  } catch (err) {
    console.error('[' + acao + ']', err);
    return json(res, 500, { ok: false, message: 'Não foi possível concluir agora. Tente novamente em instantes.' });
  }
}

// ─── Fale Conosco do app: mensagens, sugestões e votos gravados pelo SERVIDOR ───
const _FC_MAX_CHARS = 250;
const _FC_TIPOS_ADMIN = ['mensagem_admin', 'resposta_feedback'];
const _tsMsSrv = (ts) => {
  if (!ts) return null;
  if (typeof ts.toMillis === 'function') return ts.toMillis();
  if (ts.seconds !== undefined) return ts.seconds * 1000;
  if (ts._seconds !== undefined) return ts._seconds * 1000;
  return new Date(ts).getTime();
};
// Mesmas regras de janela do faleConosco.js (_validarJanelaCiclo)
function _validarJanelaCicloSrv(ciclo, acao) {
  if (!ciclo) return { valido: false, erro: 'Nenhum ciclo configurado.' };
  if (ciclo.status === 'inativo' || ciclo.status === 'encerrado') return { valido: false, erro: 'Ciclo encerrado ou inativo.' };
  const agora = Date.now();
  const ini = _tsMsSrv(ciclo[acao === 'votacao' ? 'inicio_votacao' : 'inicio_indicacao']);
  const fim = _tsMsSrv(ciclo[acao === 'votacao' ? 'fim_votacao' : 'fim_indicacao']);
  const rotulo = acao === 'votacao' ? 'de votação' : 'de sugestão de tema';
  if (!ini || agora < ini) return { valido: false, erro: `O período ${rotulo} ainda não abriu.` };
  if (fim && agora > fim) return { valido: false, erro: `O período ${rotulo} já encerrou.` };
  return { valido: true };
}
// Início do mês no horário de Brasília (UTC-3)
function _inicioMesBrasilia(agora = new Date()) {
  const sp = new Date(agora.getTime() - 3 * 3600000);
  return new Date(Date.UTC(sp.getUTCFullYear(), sp.getUTCMonth(), 1) + 3 * 3600000);
}

async function _handleFaleConosco(req, res, acao) {
  try {
    const sess = await _exigirSessaoAssinante(req, res);
    if (!sess) return;
    const b = req.body || {};
    const userRef = db.collection('usuarios').doc(sess.uid);
    const solCol = userRef.collection('solicitacoes');
    const FV = admin.firestore.FieldValue;

    if (acao === 'fc-solicitacao-criar') {
      const tipo = String(b.tipo || '');
      const texto = String(b.texto || '').trim();
      if (!['mensagem', 'sugestao_tema'].includes(tipo)) return json(res, 400, { ok: false, message: 'Tipo inválido.' });
      if (!texto) return json(res, 400, { ok: false, message: 'Escreva sua mensagem.' });
      if (texto.length > _FC_MAX_CHARS) return json(res, 400, { ok: false, message: `A mensagem pode ter até ${_FC_MAX_CHARS} caracteres.` });
      if (!(await _limiteTaxa('fc_' + sess.uid, 20, 60 * 60 * 1000))) return json(res, 429, { ok: false, message: 'Muitos envios em pouco tempo. Tente novamente mais tarde.' });

      let ciclo = null;
      if (tipo === 'sugestao_tema') {
        const uSnap = await userRef.get();
        const quota = Number((uSnap.data() || {}).features?.sugestao_tema_quota) || 0;
        if (quota === 0) return json(res, 403, { ok: false, message: 'Seu plano não permite sugestões de tema.' });
        const inicioMes = _inicioMesBrasilia().toISOString();
        const doMes = await solCol.where('tipo', '==', 'sugestao_tema').get();
        const uso = doMes.docs.filter((d) => d.data().data_solicitacao && d.data().data_solicitacao >= inicioMes).length;
        if (uso >= quota) return json(res, 409, { ok: false, message: 'Cota mensal de sugestões esgotada.' });
        const ciclos = await db.collection('ciclos_votacao').orderBy('inicio_indicacao', 'desc').limit(5).get();
        for (const d of ciclos.docs) {
          const c = { id: d.id, ...d.data() };
          if (_validarJanelaCicloSrv(c, 'indicacao').valido) { ciclo = c; break; }
        }
        if (!ciclo) return json(res, 409, { ok: false, message: 'Não há ciclo de indicação aberto no momento.' });
      }

      const ref = solCol.doc();
      const batch = db.batch();
      batch.set(ref, { tipo, descricao: texto, status: 'aberta', data_solicitacao: new Date().toISOString() });
      if (ciclo) {
        batch.set(db.collection('sugestoes_publicas').doc(`sugestao_${ref.id}`), {
          solicitacao_ref: ref.path, texto_preview: texto.substring(0, 100) + (texto.length > 100 ? '...' : ''),
          autor_uid: sess.uid, votos: 0, votantes: [], status: 'ativa', ciclo_id: ciclo.id,
          periodo: new Date(_tsMsSrv(ciclo.inicio_indicacao)).toISOString().slice(0, 7), criado_em: new Date(), atualizado_em: new Date(),
        });
      }
      batch.set(_contadorPendencias(), { solicitacoes: FV.increment(1) }, { merge: true });
      await batch.commit();
      return json(res, 200, { ok: true, solicitacaoId: ref.id });
    }

    if (acao === 'fc-responder' || acao === 'fc-marcar-lida') {
      const id = String(b.solicitacaoId || '').trim();
      if (!id) return json(res, 400, { ok: false, message: 'Mensagem não informada.' });
      const ref = solCol.doc(id);
      const snap = await ref.get();
      if (!snap.exists) return json(res, 404, { ok: false, message: 'Mensagem não encontrada.' });
      const doc = snap.data();
      if (acao === 'fc-marcar-lida') {
        if (!_FC_TIPOS_ADMIN.includes(doc.tipo) && !doc.resposta) return json(res, 409, { ok: false, message: 'Mensagem não pode ser marcada como lida.' });
        await ref.update({ lida: true });
        return json(res, 200, { ok: true });
      }
      const texto = String(b.texto || '').trim();
      if (!_FC_TIPOS_ADMIN.includes(doc.tipo)) return json(res, 409, { ok: false, message: 'Só é possível responder mensagens enviadas pela equipe.' });
      if (!texto || texto.length > 1000) return json(res, 400, { ok: false, message: 'A resposta deve ter de 1 a 1000 caracteres.' });
      await ref.update({ resposta_assinante: texto, lida: true });
      return json(res, 200, { ok: true });
    }

    if (acao === 'fc-votar') {
      const sugId = String(b.sugestaoId || '').trim();
      if (!sugId) return json(res, 400, { ok: false, message: 'Sugestão não informada.' });
      const ref = db.collection('sugestoes_publicas').doc(sugId);
      const r = await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) return { st: 404, message: 'Sugestão não encontrada.' };
        const s = snap.data();
        if (s.status !== 'ativa') return { st: 409, message: 'Esta sugestão não está aberta para votos.' };
        const cSnap = await tx.get(db.collection('ciclos_votacao').doc(String(s.ciclo_id || '_')));
        if (!cSnap.exists) return { st: 409, message: 'Ciclo não encontrado.' };
        const val = _validarJanelaCicloSrv({ id: cSnap.id, ...cSnap.data() }, 'votacao');
        if (!val.valido) return { st: 409, message: val.erro };
        const votantes = Array.isArray(s.votantes) ? s.votantes : [];
        const jaVotou = votantes.includes(sess.uid);
        const novos = jaVotou ? votantes.filter((u) => u !== sess.uid) : [...votantes, sess.uid];
        tx.update(ref, { votantes: novos, votos: novos.length, atualizado_em: new Date() });
        return { st: 200, votou: !jaVotou, votos: novos.length };
      });
      if (r.st !== 200) return json(res, r.st, { ok: false, message: r.message });
      return json(res, 200, { ok: true, votou: r.votou, votos: r.votos });
    }
    return json(res, 400, { ok: false, message: 'Ação inválida.' });
  } catch (err) {
    console.error('[fale-conosco]', err);
    return json(res, 500, { ok: false, message: 'Não foi possível concluir. Tente novamente.' });
  }
}

// ─── Helpers de formatação e placeholders ─────────────────────────────────────
function formatDateBR(date) {
  if (!date) return '';
  const d = new Date(date.seconds ? date.seconds * 1000 : date);
  return d.toLocaleDateString('pt-BR');
}

// fix #13: versão autoritativa backend — manter sincronizado com functions.js
function aplicarPlaceholders(template, dados) {
  if (!template) return '';
  const nome = dados.nome || '(nome não informado)';
  const email = dados.email || '(email não informado)';
  const edicao = dados.edicao || '(sem edição)';
  let tipo = '(sem tipo)';
  if (Array.isArray(dados.interesses) && dados.interesses.length > 0) {
    tipo = dados.interesses.join(', ');
  } else if (dados.tipo) {
    tipo = dados.tipo;
  }
  const titulo = dados.titulo || '(sem título)';
  const newsletterId = dados.newsletterId || '(sem newsletterId)';
  const envioId = dados.envioId || '(sem envioId)';
  const destinatarioId = dados.destinatarioId || '(sem destinatarioId)';
  const cod_uf = dados.cod_uf || '(sem UFId)';
  const nome_municipio = dados.nome_municipio || '(sem municipioId)';
  const cargo = dados.tipo_perfil || dados.perfil || '(sem cargoId)';
  const interesse = dados.interesse || '(sem interesse)';
  const interesseId = dados.interesseId || '(sem interesseId)';
  const token = dados.token_acesso || '(sem token)';
  const link_ativacao = dados.link_ativacao || '(sem link de ativação)';
  const plano = dados.plano || '(sem plano)';
  const data_assinatura = dados.data_assinatura
    ? (dados.data_assinatura instanceof Date
      ? dados.data_assinatura.toLocaleDateString('pt-BR')
      : String(dados.data_assinatura))
    : '(sem data de assinatura)';

  let dataFormatada = '';
  if (dados.data_publicacao) {
    const dataObj = dados.data_publicacao.toDate?.() || dados.data_publicacao;
    dataFormatada = formatDateBR(dataObj);
  }

  return template
    .replace(/{{nome}}/gi, nome)
    .replace(/{{email}}/gi, email)
    .replace(/{{edicao}}/gi, edicao)
    .replace(/{{tipo}}/gi, tipo)
    .replace(/{{titulo}}/gi, titulo)
    .replace(/{{data_publicacao}}/gi, dataFormatada)
    .replace(/{{newsletterId}}/gi, newsletterId)
    .replace(/{{envioId}}/gi, envioId)
    .replace(/{{destinatarioId}}/gi, destinatarioId)
    .replace(/{{uf}}/gi, cod_uf)
    .replace(/{{municipio}}/gi, nome_municipio)
    .replace(/{{cargo}}/gi, cargo)
    .replace(/{{interesse}}/gi, interesse)
    .replace(/{{interesseId}}/gi, interesseId)
    .replace(/{{token}}/gi, token)
    .replace(/{{plano}}/gi, plano)
    .replace(/{{link_ativacao}}/gi, dados.link_ativacao || '')
    .replace(/{{data_assinatura}}/gi, data_assinatura);
}

// ─── Gerar cobrança de multa de cancelamento (MP) ──────────────────────────
async function _handleGerarCobrancaCancelamento(req, res) {
  if (req.method !== 'POST') return json(res, 405, { ok: false, message: 'Método não permitido.' });
  const { uid, assinaturaId, solicitacaoId, valorReais } = req.body || {};
  if (!uid || !assinaturaId || !solicitacaoId || !valorReais) {
    return json(res, 400, { ok: false, message: 'Parâmetros obrigatórios ausentes.' });
  }

  try {
    const assinRef = db.collection('usuarios').doc(uid).collection('assinaturas').doc(assinaturaId);
    const solRef = db.collection('usuarios').doc(uid).collection('solicitacoes').doc(solicitacaoId);

    const [assinSnap, solSnap] = await Promise.all([assinRef.get(), solRef.get()]);
    if (!assinSnap.exists || !solSnap.exists) {
      return json(res, 404, { ok: false, message: 'Assinatura ou solicitação não encontrada.' });
    }

    const usuarioSnap = await db.collection('usuarios').doc(uid).get();
    const usuario = usuarioSnap.data() || {};

    const extRef = `cancelamento_${uid}_${assinaturaId}_${solicitacaoId}`;
    const preferencePayload = {
      items: [{
        id: solicitacaoId,
        title: `Multa Cancelamento - ${assinSnap.data().plano_nome || 'Assinatura'}`,
        quantity: 1,
        currency_id: 'BRL',
        unit_price: Number(valorReais)
      }],
      payer: {
        name: usuario.nome?.split(' ')[0] || 'Cliente',
        surname: usuario.nome?.split(' ').slice(1).join(' ') || '',
        email: usuario.email
      },
      external_reference: extRef,
      back_urls: {
        success: process.env.MP_BACK_URL_SUCCESS || `${process.env.NEXT_PUBLIC_BASE_URL}/painel.html`,
        failure: process.env.MP_BACK_URL_FAILURE || `${process.env.NEXT_PUBLIC_BASE_URL}/painel.html`,
        pending: process.env.MP_BACK_URL_PENDING || `${process.env.NEXT_PUBLIC_BASE_URL}/painel.html`
      },
      notification_url: process.env.MP_WEBHOOK_URL,
      auto_return: 'approved',
      payment_methods: { excluded_payment_types: [{ id: 'ticket' }, { id: 'bank_transfer' }] } // Só cartão
    };

    const mpResp = await mpFetch('/checkout/preferences', 'POST', preferencePayload);
    const initPoint = mpResp.init_point || mpResp.sandbox_init_point;

    // Salva link e referência
    await Promise.all([
      assinRef.set({ mp_link_multa: initPoint, mp_preference_multa: mpResp.id, atualizadoEm: admin.firestore.FieldValue.serverTimestamp() }, { merge: true }),
      solRef.set({ status: 'cancelamento_pendente_multa', mp_link_multa: initPoint, atualizadoEm: admin.firestore.FieldValue.serverTimestamp() }, { merge: true })
    ]);

    return json(res, 200, { ok: true, link: initPoint, preferenceId: mpResp.id });
  } catch (err) {
    console.error('[gerar-cobranca-cancelamento] Erro:', err);
    return json(res, 500, { ok: false, message: 'Erro ao gerar link MP.' });
  }
}

// Marca a fonte do quiz (newsletter ou quiz especial) como "já respondida".
// O admin usa esse flag para travar a estrutura do quiz.
async function _marcarQuizRespondido(fonteRef, tipo, fonteData) {
  const jaMarcado = tipo === 'especial'
    ? fonteData.tem_respostas === true
    : fonteData.quiz?.tem_respostas === true;
  if (jaMarcado) return;
  const campo = tipo === 'especial' ? 'tem_respostas' : 'quiz.tem_respostas';
  await fonteRef.update({ [campo]: true });
}

// ─── Iniciar tentativa de quiz (cria doc com status 'em_andamento') ─────────
// Garante que abrir o quiz já consome uma tentativa, impedindo burla por
// repetição de abertura. Se houver tentativa 'em_andamento' com mais de 30 min,
// considera abandonada automaticamente (proteção contra crash do navegador).
const _ACOES_QUIZ = ['quiz-iniciar', 'quiz-abandonar', 'salvar-quiz', 'quiz-historico', 'quiz-resumo-geral', 'quiz-detalhes-edicao'];

// O uid do quiz vem da sessão (ou do link do lead), nunca do que o navegador informa
async function _autorizarQuiz(req, res) {
  let cred = {};
  try { cred = JSON.parse(decodeURIComponent(req.headers['x-rs-cred'] || '')) || {}; } catch { }
  const c = await _identificarChamador({ body: cred, headers: req.headers }, res);
  if (!c) return false;
  const dados = (req.method === 'GET' ? req.query : req.body) || {};
  if (c.tipo === 'assinante') {
    if (!(await _temAssinaturaAtiva(c.uid))) {
      json(res, 403, { ok: false, message: 'Assinatura inativa.' });
      return false;
    }
    dados.uid = c.uid;
    return true;
  }
  if (dados.quizzes_especiais_id || (dados.newsletter_id && dados.newsletter_id !== c.newsletterId)) {
    json(res, 403, { ok: false, message: 'Este link não dá acesso a este quiz.' });
    return false;
  }
  dados.uid = String(c.leadId);
  return true;
}

async function _handleQuizIniciar(req, res) {
  if (req.method !== 'POST') return json(res, 405, { ok: false, message: 'Método não permitido.' });
  const { uid, newsletter_id, quizzes_especiais_id } = req.body || {};
  if (!uid || (!newsletter_id && !quizzes_especiais_id) || (newsletter_id && quizzes_especiais_id)) {
    return json(res, 400, { ok: false, message: 'uid e exatamente um de newsletter_id/quizzes_especiais_id são obrigatórios.' });
  }

  const tipo = quizzes_especiais_id ? 'especial' : 'normal';  
  const idField = tipo === 'especial' ? 'quizzes_especiais' : 'newsletters';
  const idValue = String(tipo === 'especial' ? quizzes_especiais_id : newsletter_id);
  const resultField = tipo === 'especial' ? 'quizzes_especiais_id' : 'newsletter_id';

  try {
    // 1. Busca tentativas_max da fonte
    const fonteDoc = await db.collection(idField).doc(idValue).get();
    if (!fonteDoc.exists) return json(res, 404, { ok: false, message: 'Fonte do quiz não encontrada.' });
    const fonteData = fonteDoc.data();
    if (tipo === 'especial' && fonteData.ativo === false) {
      return json(res, 403, { ok: false, message: 'Este Quiz Especial não está mais ativo.' });
    }
    const tentativas_max = fonteData.tentativas_max ?? fonteData.quiz?.tentativas_max ?? 3;

    const resultadosRef = db.collection('usuarios').doc(uid).collection('quiz_resultados');

    // 2. Limpa tentativas 'em_andamento' antigas (> 30 min) — trata crash do navegador
    const JANELA_MS = 30 * 60 * 1000;
    const agora = Date.now();
    const emAndamentoSnap = await resultadosRef
      .where(resultField, '==', idValue)
      .where('status', '==', 'em_andamento')
      .get();

    for (const doc of emAndamentoSnap.docs) {
      const criadoMs = doc.data().criado_em?.toMillis?.() || 0;
      if (agora - criadoMs > JANELA_MS) {
        await doc.ref.update({
          status: 'abandonada',
          pontuacao: 0,
          aprovado: false,
          finalizado_em: admin.firestore.FieldValue.serverTimestamp(),
          abandono_motivo: 'timeout_automatico'
        });
      }
    }

    // 3. Conta tentativas já consolidadas (finalizada + abandonada + em_andamento válida)
    const todasSnap = await resultadosRef.where(resultField, '==', idValue).get();
    if (todasSnap.size >= tentativas_max) {
      return json(res, 403, {
        ok: false,
        codigo: 'limite_atingido',
        message: `Limite de ${tentativas_max} tentativa(s) atingido.`
      });
    }

    // 4. Verifica se já existe tentativa em andamento válida (< 30 min)
    const emAndamentoAtual = emAndamentoSnap.docs.find(doc => {
      const criadoMs = doc.data().criado_em?.toMillis?.() || 0;
      return (agora - criadoMs) <= JANELA_MS;
    });

    if (emAndamentoAtual) {
      // Retorna o tentativa_id existente para o frontend poder continuar
      return json(res, 200, {
        ok: true,
        tentativa_id: emAndamentoAtual.id,
        continuando: true,
        tentativas_restantes: tentativas_max - todasSnap.size
      });
    }

    // 5. Cria nova tentativa
    const novoDoc = {
      [resultField]: idValue,
      tipo,
      status: 'em_andamento',
      pontuacao: null,
      aprovado: false,
      detalhes: [],
      criado_em: admin.firestore.FieldValue.serverTimestamp(),
      finalizado_em: null
    };
    if (tipo === 'especial') novoDoc.nivel_alvo = fonteData.nivel_alvo || null;

        // Marca antes de criar a tentativa: se falhar, o pior caso é travar a mais
    await _marcarQuizRespondido(fonteDoc.ref, tipo, fonteData)
      .catch(e => console.warn('[quiz-iniciar] Falha ao marcar tem_respostas:', e.message));

    const ref = await resultadosRef.add(novoDoc);

    return json(res, 200, {
      ok: true,
      tentativa_id: ref.id,
      continuando: false,
      tentativas_restantes: tentativas_max - (todasSnap.size + 1)
    });
  } catch (err) {
    console.error('[quiz-iniciar] Erro:', err.message);
    return json(res, 500, { ok: false, message: 'Erro interno ao iniciar quiz.' });
  }
}

// ─── Abandonar tentativa de quiz (fechou o modal = gastou a tentativa) ───────
async function _handleQuizAbandonar(req, res) {
  if (req.method !== 'POST') return json(res, 405, { ok: false, message: 'Método não permitido.' });
  const { uid, tentativa_id, pontuacao_parcial, respostas_parciais } = req.body || {};
  if (!uid || !tentativa_id) {
    return json(res, 400, { ok: false, message: 'uid e tentativa_id são obrigatórios.' });
  }

  try {
    const ref = db.collection('usuarios').doc(uid)
      .collection('quiz_resultados').doc(tentativa_id);
    const snap = await ref.get();
    if (!snap.exists) {
      return json(res, 404, { ok: false, message: 'Tentativa não encontrada.' });
    }
    const data = snap.data();
    // Só abandona se ainda estiver em_andamento (evita dupla finalização)
    if (data.status !== 'em_andamento') {
      return json(res, 200, { ok: true, message: 'Tentativa já finalizada.', ja_finalizada: true });
    }

    const especial = !!data.quizzes_especiais_id;
    const fonte = await db.collection(especial ? 'quizzes_especiais' : 'newsletters')
      .doc(String(especial ? data.quizzes_especiais_id : data.newsletter_id)).get();
    const cfg = especial ? fonte.data() : fonte.data()?.quiz;
    const parcial = _corrigirQuiz(cfg?.perguntas || [], respostas_parciais);
    await ref.update({
      status: 'abandonada',
      pontuacao: parcial.pontuacao,
      aprovado: false,
      detalhes: parcial.detalhes,
      finalizado_em: admin.firestore.FieldValue.serverTimestamp(),
      abandono_motivo: 'usuario_fechou'
    });

    // Atualiza resumo geral (best-effort) se for quiz normal
    if (data.tipo === 'normal') {
      await _atualizarResumoQuiz(uid).catch(e => console.warn('[abandonar] resumo:', e.message));
    }

    return json(res, 200, { ok: true, message: 'Tentativa registrada como abandonada.' });
  } catch (err) {
    console.error('[quiz-abandonar] Erro:', err.message);
    return json(res, 500, { ok: false, message: 'Erro interno ao abandonar quiz.' });
  }
}

// ─── Persistir resultado do quiz ──────────────────────────────────────────
async function _handleSalvarResultadoQuiz(req, res) {
  if (req.method !== 'POST') return json(res, 405, { ok: false, message: 'Método não permitido.' });
  const { uid, newsletter_id, quizzes_especiais_id, tentativa_id } = req.body || {};
  if (!uid || (!newsletter_id && !quizzes_especiais_id) || (newsletter_id && quizzes_especiais_id)) {
    return json(res, 400, { ok: false, message: 'uid e exatamente um de newsletter_id/quizzes_especiais_id são obrigatórios.' });
  }

  const tipo = quizzes_especiais_id ? 'especial' : 'normal';
  const idField = tipo === 'especial' ? 'quizzes_especiais' : 'newsletters';
  const idValue = String(tipo === 'especial' ? quizzes_especiais_id : newsletter_id);
  const resultField = tipo === 'especial' ? 'quizzes_especiais_id' : 'newsletter_id';

  try {
    let tentativas_max, nivel_alvo;
    const fonteDoc = await db.collection(idField).doc(idValue).get();
    if (!fonteDoc.exists) return json(res, 404, { ok: false, message: 'Fonte do quiz não encontrada.' });
    const fonteData = fonteDoc.data();
    if (tipo === 'especial') {
      if (fonteData.ativo === false) return json(res, 403, { ok: false, message: 'Quiz Especial inativo.' });
      tentativas_max = fonteData.tentativas_max ?? 3;
      nivel_alvo = fonteData.nivel_alvo || null;
    } else {
      tentativas_max = fonteData.quiz?.tentativas_max ?? 3;
    }

    const quizCfg = (tipo === 'especial' ? fonteData : fonteData.quiz) || {};
    if (!quizCfg.perguntas?.length) return json(res, 400, { ok: false, message: 'Quiz sem perguntas.' });
    const { detalhes, pontuacao } = _corrigirQuiz(quizCfg.perguntas, req.body.detalhes);
    const aprovado = pontuacao >= (quizCfg.pontuacao_minima || 70);

    const resultadosRef = db.collection('usuarios').doc(uid).collection('quiz_resultados');

    // ── NOVO: se veio tentativa_id, atualiza o doc existente (criado em quiz-iniciar)
    let ref;
    if (tentativa_id) {
      ref = resultadosRef.doc(tentativa_id);
      const snap = await ref.get();
      if (!snap.exists) {
        return json(res, 404, { ok: false, message: 'Tentativa não encontrada.' });
      }
      const data = snap.data();
      // Garante que a tentativa pertence a este quiz (segurança)
      if (data[resultField] !== idValue) {
        return json(res, 403, { ok: false, message: 'Tentativa não pertence a este quiz.' });
      }
      if (data.status !== 'em_andamento') {
        return json(res, 409, { ok: false, message: 'Esta tentativa já foi encerrada.' });
      }
      await ref.update({
        status: 'finalizada',
        pontuacao,
        aprovado: aprovado || false,
        detalhes: detalhes || [],
        finalizado_em: admin.firestore.FieldValue.serverTimestamp()
      });
    } else {
      // ── FALLBACK retrocompat: cria novo doc (para chamadas antigas)
      const existentes = await resultadosRef.where(resultField, '==', idValue).get();
      if (existentes.size >= tentativas_max) {
        return json(res, 403, { ok: false, message: `Limite de ${tentativas_max} tentativa(s) atingido.` });
      }
      const novoDoc = {
        [resultField]: idValue,
        tipo,
        status: 'finalizada',
        pontuacao,
        aprovado: aprovado || false,
        detalhes: detalhes || [],
        criado_em: admin.firestore.FieldValue.serverTimestamp(),
        finalizado_em: admin.firestore.FieldValue.serverTimestamp()
      };
      if (tipo === 'especial') novoDoc.nivel_alvo = nivel_alvo;
      await _marcarQuizRespondido(fonteDoc.ref, tipo, fonteData)
        .catch(e => console.warn('[salvar-quiz] Falha ao marcar tem_respostas:', e.message));
      ref = await resultadosRef.add(novoDoc);
    }
    
    // Academia: processa nível/certificado em segundo plano — não bloqueia a resposta
    // ao assinante (mesmo padrão de _atualizarResumoQuiz logo abaixo)
    const dadosFinais = (await ref.get()).data();
    processarResultadoQuiz(db, uid, ref, dadosFinais).catch(e =>
      console.warn('[salvar-quiz] Falha ao processar Academia:', e.message)
    );

    // Ordenação em memória (sem .orderBy)
    const atualizados = await resultadosRef.where(resultField, '==', idValue).get();
    const historico = _montarHistoricoQuiz(atualizados.docs, tentativas_max);

    if (tipo === 'normal') {
     await _atualizarResumoQuiz(uid).catch(() => {});
    }

    return json(res, 200, {
      ok: true,
      message: 'Resultado salvo com sucesso.',
      historico
    });
  } catch (err) {
    console.error('[salvar-quiz] Erro:', err.message);
    return json(res, 500, { ok: false, message: 'Erro interno ao salvar resultado.' });
  }
}

// Monta o histórico + flag de liberação da revisão de respostas.
// Liberada se: há tentativa finalizada aprovada OU as tentativas se esgotaram.
// "Esgotadas" segue o critério do quiz-iniciar (todas as tentativas contam),
// exceto se houver uma em andamento ainda válida (< 30 min): o assinante está
// na última tentativa e a revisão só libera quando ela for finalizada.
function _montarHistoricoQuiz(docs, tentativas_max) {
  const JANELA_MS = 30 * 60 * 1000;
  const agora = Date.now();

  const itens = docs
    .map(d => {
      const x = d.data();
      return {
        pontuacao: x.pontuacao ?? 0,
        aprovado: x.aprovado || false,
        status: x.status || 'finalizada',
        criado_em: x.criado_em?.toDate?.()?.toISOString() ?? null,
        _criadoMs: x.criado_em?.toMillis?.() || 0,
        _detalhes: Array.isArray(x.detalhes) ? x.detalhes : []
      };
    })
    .sort((a, b) => (b.criado_em || '').localeCompare(a.criado_em || ''));

  const emAndamentoValida  = itens.some(t => t.status === 'em_andamento' && (agora - t._criadoMs) <= JANELA_MS);
  const aprovadoFinalizado = itens.some(t => t.status === 'finalizada' && t.aprovado);
  const esgotou            = itens.length >= tentativas_max && !emAndamentoValida;
  const revisao_liberada   = aprovadoFinalizado || esgotou;

  // detalhes só saem do servidor quando a revisão está liberada, e só de tentativas finalizadas
  const tentativas = itens.map(({ _criadoMs, _detalhes, ...t }) => {
    if (revisao_liberada && t.status === 'finalizada') t.detalhes = _detalhes;
    return t;
  });

  return { tentativas, tentativas_total: tentativas.length, tentativas_max, revisao_liberada };
}

// ─── GET: buscar histórico de tentativas ─────────────────────────────────────
async function _handleQuizHistorico(req, res) {
  if (req.method !== 'GET') return json(res, 405, { ok: false, message: 'Método não permitido.' });
  const { uid, newsletter_id, quizzes_especiais_id } = req.query || {};
  if (!uid || (!newsletter_id && !quizzes_especiais_id)) {
    return json(res, 400, { ok: false, message: 'uid e um de newsletter_id/quizzes_especiais_id são obrigatórios.' });
  }

  const tipo = quizzes_especiais_id ? 'especial' : 'normal';
  const idField = tipo === 'especial' ? 'quizzes_especiais_id' : 'newsletter_id';
  const idValue = String(tipo === 'especial' ? quizzes_especiais_id : newsletter_id);

  try {
    const fonteDoc = tipo === 'especial'
      ? await db.collection('quizzes_especiais').doc(idValue).get()
      : await db.collection('newsletters').doc(idValue).get();
    const tentativas_max = fonteDoc.exists ? (fonteDoc.data()?.tentativas_max ?? fonteDoc.data()?.quiz?.tentativas_max ?? 3) : 3;

    // 🔧 CORREÇÃO: Removido .orderBy() + garantido tipo String para o id
    const snap = await db
      .collection('usuarios').doc(uid)
      .collection('quiz_resultados')
      .where(idField, '==', idValue)
      .get();

    const historico = _montarHistoricoQuiz(snap.docs, tentativas_max);

    return json(res, 200, { ok: true, ...historico });
  } catch (err) {
    console.error('[quiz-historico] Erro:', err.message);
    return json(res, 500, { ok: false, message: 'Erro interno ao buscar histórico.' });
  }
}

// ─── Resumo geral de quiz (todas as edições de um uid) ───────────────────────
// Recalcula do zero a partir de quiz_resultados (fonte de verdade) — mesmo
// padrão de "recompute em memória" já usado em _handleSalvarResultadoQuiz.
// Evita drift entre um contador incremental e os documentos reais.
async function _computarResumoQuiz(uid) {
  const snap = await db.collection('usuarios').doc(uid).collection('quiz_resultados').get();
  const porEdicao = {};
  snap.docs.forEach(d => {
    const data = d.data();
    const nid = String(data.newsletter_id);
    const atual = porEdicao[nid] || { melhor_pontuacao: 0, aprovado: false, tentativas_usadas: 0 };
    atual.tentativas_usadas += 1; // TODAS contam (finalizadas + abandonadas)
    const status = data.status || 'finalizada'; // legado sem status = finalizada
    // Só considera pontuação de tentativas finalizadas (abandonadas não competem)
    if (status === 'finalizada' && typeof data.pontuacao === 'number') {
      if (data.pontuacao > atual.melhor_pontuacao) atual.melhor_pontuacao = data.pontuacao;
      if (data.aprovado) atual.aprovado = true;
    }
    porEdicao[nid] = atual;
  });
  const nids = Object.keys(porEdicao);
  const total_edicoes_feitas = nids.length;
  const total_edicoes_aprovadas = nids.filter(nid => porEdicao[nid].aprovado).length;
  const media_geral = total_edicoes_feitas
    ? Math.round(nids.reduce((s, nid) => s + porEdicao[nid].melhor_pontuacao, 0) / total_edicoes_feitas)
    : 0;
  return { edicoes: porEdicao, total_edicoes_feitas, total_edicoes_aprovadas, media_geral };
}
 
// Persiste o resumo denormalizado em usuarios/{uid}.resumo_quiz — melhor esforço,
// nunca deve derrubar a resposta principal de salvar-quiz se falhar.
async function _atualizarResumoQuiz(uid) {
  try {
    const resumo = await _computarResumoQuiz(uid);
    await db.collection('usuarios').doc(uid).set({
      resumo_quiz: { ...resumo, atualizado_em: admin.firestore.FieldValue.serverTimestamp() }
    }, { merge: true });
  } catch (e) {
    console.warn('[resumo_quiz] Falha ao atualizar resumo geral:', e.message);
  }
}
 
// ─── GET: resumo geral de quiz (todas as edições) ────────────────────────────
async function _handleQuizResumoGeral(req, res) {
  if (req.method !== 'GET') return json(res, 405, { ok: false, message: 'Método não permitido.' });
  const { uid } = req.query || {};
  if (!uid) return json(res, 400, { ok: false, message: 'uid é obrigatório.' });
  
  try {
    // 🔧 SEMPRE recalcular do zero - não usar cache denormalizado
    const resumo = await _computarResumoQuiz(uid);
    
    // Atualizar o denormalizado (best-effort)
    db.collection('usuarios').doc(uid)
      .set({ 
        resumo_quiz: { ...resumo, atualizado_em: admin.firestore.FieldValue.serverTimestamp() } 
      }, { merge: true })
      .catch(e => console.warn('[resumo-geral] Falha ao persistir:', e.message));
    
    const nids = Object.keys(resumo.edicoes || {});
    const titulos = {};
    if (nids.length) {
      const lotes = [];
      for (let i = 0; i < nids.length; i += 10) lotes.push(nids.slice(i, i + 10));
      const snaps = await Promise.all(lotes.map(lote =>
        db.collection('newsletters')
          .where(admin.firestore.FieldPath.documentId(), 'in', lote)
          .get()
      ));
      snaps.forEach(snap => snap.docs.forEach(d => { titulos[d.id] = d.data().titulo || d.id; }));
    }
    const edicoes = nids.map(nid => ({
      newsletter_id: nid,
      titulo: titulos[nid] || nid,
      ...resumo.edicoes[nid]
    }));
    return json(res, 200, {
      ok: true,
      edicoes,
      total_edicoes_feitas: resumo.total_edicoes_feitas || 0,
      total_edicoes_aprovadas: resumo.total_edicoes_aprovadas || 0,
      media_geral: resumo.media_geral || 0
    });
  } catch (err) {
    console.error('[quiz-resumo-geral] Erro:', err.message);
    return json(res, 500, { ok: false, message: 'Erro interno ao buscar resumo geral.' });
  }
}

// ─── GET: detalhes de uma edição (perguntas + tentativas) ────────────────────
// Usado pelo quizResumo.js para abrir a revisão sem precisar carregar a edição.
// Reaproveita _montarHistoricoQuiz (que já calcula revisao_liberada) e busca
// as perguntas completas da newsletter.
async function _handleQuizDetalhesEdicao(req, res) {
  if (req.method !== 'GET') return json(res, 405, { ok: false, message: 'Método não permitido.' });
  const { uid, newsletter_id } = req.query || {};
  if (!uid || !newsletter_id) {
    return json(res, 400, { ok: false, message: 'uid e newsletter_id são obrigatórios.' });
  }

  try {
    // 1. Buscar a newsletter para extrair as perguntas
    const newsSnap = await db.collection('newsletters').doc(newsletter_id).get();
    if (!newsSnap.exists) {
      return json(res, 404, { ok: false, message: 'Edição não encontrada.' });
    }
    const newsData = newsSnap.data();
    const perguntas = newsData?.quiz?.perguntas || [];

    // 2. Buscar as tentativas do usuário (mesma lógica do quiz-historico)
    const tentativas_max = newsData?.quiz?.tentativas_max ?? 3;
    const snap = await db
      .collection('usuarios').doc(uid)
      .collection('quiz_resultados')
      .where('newsletter_id', '==', newsletter_id)
      .get();

    const historico = _montarHistoricoQuiz(snap.docs, tentativas_max);

    return json(res, 200, {
      ok: true,
      perguntas,
      tentativas: historico.tentativas,
      tentativas_total: historico.tentativas_total,
      tentativas_max: historico.tentativas_max,
      revisao_liberada: historico.revisao_liberada
    });
  } catch (err) {
    console.error('[quiz-detalhes-edicao] Erro:', err.message);
    return json(res, 500, { ok: false, message: 'Erro interno ao buscar detalhes da edição.' });
  }
}

// ─── Handler principal ────────────────────────────────────────────────────────
export default async function handler(req, res) {
  try {
    if (process.env.MP_DEBUG === 'true') {
      //console.info('DEBUG MP token type:', getMpTokenType());
    }

    // Ler raw body como string (necessário para HMAC e para webhooks)
    const rawBody = await new Promise((resolve, reject) => {
      let data = '';
      req.on('data', chunk => { data += chunk; });
      req.on('end', () => resolve(data));
      req.on('error', err => reject(err));
    });

    // Validar assinatura apenas para webhooks (não para criar-pedido / status-pedido)
    const acao = (req.query && req.query.acao) ? String(req.query.acao) : null;
    const acoesPublicas = [
      'criar-assinatura', 'fc-solicitacao-criar', 'fc-responder', 'fc-marcar-lida', 'fc-votar','captura-lead', 'painel-solicitacao-criar', 
      'painel-solicitacao-editar', 'painel-solicitacao-cancelar', 
      'painel-cancelamento-simular', 'painel-cancelamento-solicitar', 'criar-pedido',
      'status-pedido', 'ativar-sessao', 'validar-sessao',
      'encerrar-sessao', 'gerar-cobranca-cancelamento', 'salvar-quiz', 
      'quiz-historico', 'quiz-resumo-geral','quiz-detalhes-edicao', 'regenerar-token-ativacao', 'admin-enviar-link-acesso', 'solicitar-link-acesso',
      'quiz-iniciar', 'quiz-abandonar',
      'app-registrar-acesso', 'app-reagir', 'app-feedback', 'app-grupos-ativos', 'app-token',
      'app-vitrine', 'app-academia-convite', 'app-push', 'app-lead', 'validar-cupom', 'admin-db'
    ];

    if (!acao || !acoesPublicas.includes(acao)) {
      const sigCheck = validateMpWebhookSignature(rawBody, req);
      if (!sigCheck.ok) {
        console.warn('Webhook assinatura inválida:', sigCheck.reason, 'ts:', sigCheck.ts || null);
        return json(res, 200, { ok: true, message: 'signature invalid (ignored)' });
      }
    }

    // Parsear body JSON para rotas que recebem JSON
    try {
      if (rawBody && rawBody.length > 0 &&
        req.headers['content-type']?.includes('application/json')) {
        req.body = JSON.parse(rawBody);
      }
    } catch (e) { /* ok — manter rawBody para auditoria */ }

    // ── GET ?acao=status-pedido ── fix #10 ────────────────────────────────────
    if (req.method === 'GET' && acao === 'status-pedido') {
      const { userId, assinaturaId, pedidoId } = req.query;
      if (!userId || !assinaturaId || !pedidoId) {
        return json(res, 400, { ok: false, message: 'userId, assinaturaId e pedidoId são obrigatórios.' });
      }
      const pedidoSnap = await db.collection('usuarios').doc(userId)
        .collection('assinaturas').doc(assinaturaId)
        .collection('pedidos_mp').doc(pedidoId).get();

      if (!pedidoSnap.exists) {
        return json(res, 404, { ok: false, message: 'Pedido não encontrado.' });
      }
      const pd = pedidoSnap.data();
      return json(res, 200, {
        ok: true,
        pedidoId,
        status: pd.status,
        mpStatus: pd.mpStatus || null,
        mpPaymentMethod: pd.mpPaymentMethod || null,
        mpInstallments: pd.mpInstallments || null,
        atualizadoEm: pd.atualizadoEm || null
      });
    }

    if (acao === 'regenerar-token-ativacao') return _handleRegenerarTokenAtivacao(req, res);

    if (acao === 'solicitar-link-acesso') return _handleSolicitarLinkAcesso(req, res);

    if (req.method === 'POST' && acao === 'admin-db') {
      if (!(await exigirAdmin(req, res))) return;
      return await _handleAdminDb(req, res);
    }

    if (acao === 'admin-enviar-link-acesso') {
      const adm = await exigirAdmin(req, res);
      if (!adm) return;
      return _handleAdminEnviarLinkAcesso(req, res);
    }

    if (_ACOES_QUIZ.includes(acao) && !(await _autorizarQuiz(req, res))) return;

    if (req.method === 'GET' && acao === 'quiz-historico') {
      return _handleQuizHistorico(req, res);
    }

    // ── GET ?acao=quiz-resumo-geral ───────────────────────────────────────
    if (req.method === 'GET' && acao === 'quiz-resumo-geral') {
      return _handleQuizResumoGeral(req, res);
    }

    // ── GET ?acao=quiz-detalhes-edicao ─────────────────────────────────────
    if (req.method === 'GET' && acao === 'quiz-detalhes-edicao') {
      return _handleQuizDetalhesEdicao(req, res);
    }

    // ── POST ?acao=salvar-quiz ────────────────────────────────────────────
    if (req.method === 'POST' && acao === 'salvar-quiz') {
      return _handleSalvarResultadoQuiz(req, res);
    }

    if (req.method === 'POST' && acao === 'quiz-iniciar')   return _handleQuizIniciar(req, res);

    if (req.method === 'POST' && acao === 'quiz-abandonar') return _handleQuizAbandonar(req, res);

    // ── POST ?acao=ativar-sessao ──────────────────────────────────────────
    if (req.method === 'POST' && acao === 'ativar-sessao') {
      return _handleAtivarSessao(req, res);
    }

    // ── POST ?acao=validar-sessao ─────────────────────────────────────────
    if (req.method === 'POST' && acao === 'validar-sessao') {
      return _handleValidarSessao(req, res);
    }

    // ── POST ?acao=encerrar-sessao ────────────────────────────────────────────
    if (req.method === 'POST' && acao === 'encerrar-sessao') {
      return _handleEncerrarSessao(req, res);
    }

    if (req.method === 'POST' && acao === 'gerar-cobranca-cancelamento') {
      return _handleGerarCobrancaCancelamento(req, res);
    }

    if (req.method === 'POST' && acao === 'validar-cupom') return _handleValidarCupom(req, res);

    // ── POST ?acao=criar-assinatura ────────────────────────────────────────────
    if (req.method === 'POST' && acao === 'criar-assinatura') {
      return _handleCriarAssinatura(req, res);
    }

    // ── POST ?acao=painel-solicitacao-* ───────────────────────────────────────
    if (req.method === 'POST' && ['painel-solicitacao-criar', 'painel-solicitacao-editar', 'painel-solicitacao-cancelar'].includes(acao)) {
      return _handlePainelSolicitacao(req, res, acao);
    }

    // ── POST ?acao=painel-cancelamento-* ──────────────────────────────────────
    if (req.method === 'POST' && ['painel-cancelamento-simular', 'painel-cancelamento-solicitar'].includes(acao)) {
      return _handlePainelCancelamento(req, res, acao);
    }

    // ── POST ?acao=captura-lead ───────────────────────────────────────────────
    if (req.method === 'POST' && acao === 'captura-lead') {
      return _handleCapturaLead(req, res);
    }

    // ── POST ?acao=app-* ──────────────────────────────────────────────────────
    if (req.method === 'POST' && ['app-registrar-acesso', 'app-reagir', 'app-feedback', 'app-grupos-ativos', 'app-token', 'app-vitrine', 'app-academia-convite', 'app-push', 'app-lead'].includes(acao)) {
      return _handleApp(req, res, acao);
    }

    // ── POST ?acao=fc-* ───────────────────────────────────────────────────────
    if (req.method === 'POST' && ['fc-solicitacao-criar', 'fc-responder', 'fc-marcar-lida', 'fc-votar'].includes(acao)) {
      return _handleFaleConosco(req, res, acao);
    }
    
    // ── POST ?acao=criar-pedido
    if (req.method === 'POST' && acao === 'criar-pedido') {
      const body = req.body || {};
      const { userId, assinaturaId } = body;
      let amountCentavos = 0; // definido pelo servidor (ver "PREÇO DO SERVIDOR" abaixo)
      let descricao = 'Assinatura';
      const installmentsMax = body.installmentsMax ? Math.max(1, parseInt(body.installmentsMax, 10)) : 1;
      const dataPrimeiroVencimento = body.dataPrimeiroVencimento || null;
      let nome = '';  
      let email = '';
      let cpf = '';
      const metodosPagamento = Array.isArray(body.metodosPagamento) ? body.metodosPagamento : null;

      // fix #14: validar parâmetros incluindo valor mínimo de R$ 0,50
      if (!userId || !assinaturaId) {
        return json(res, 400, { ok: false, message: 'userId e assinaturaId são obrigatórios.' });
      }

      // 🔒 PREÇO DO SERVIDOR: valor, cupom e tipo de assinatura NÃO vêm do navegador.
      // Recalcula a partir do plano e das escolhas gravadas na assinatura (validadas em criar-assinatura).
      const assinRefCP = db.collection('usuarios').doc(userId).collection('assinaturas').doc(assinaturaId);
      const [assinSnapCP, usuarioSnapCP] = await Promise.all([assinRefCP.get(), db.collection('usuarios').doc(userId).get()]);
      if (!assinSnapCP.exists || !usuarioSnapCP.exists) {
        return json(res, 404, { ok: false, message: 'Assinatura não encontrada.' });
      }
      const assinCP = assinSnapCP.data();
      const usuarioCP = usuarioSnapCP.data() || {};
      if (!['pendente_pagamento', 'pagamento_recusado'].includes(assinCP.status)) {
        return json(res, 409, { ok: false, message: 'Assinatura não está pendente de pagamento.' });
      }
      const planoSnapCP = await db.collection('planos').doc(String(assinCP.planId || '_')).get();
      if (!planoSnapCP.exists) return json(res, 400, { ok: false, message: 'Plano da assinatura não encontrado.' });
      const planoCP = { id: planoSnapCP.id, ...planoSnapCP.data() };
      const cicloCP = Number(assinCP.ciclo_meses) || 3;
      const tiposCP = Array.isArray(assinCP.tipos_selecionados) ? assinCP.tipos_selecionados : [];
      if (!tiposCP.length) return json(res, 400, { ok: false, message: 'Assinatura sem newsletters selecionadas.' });
      const maxMunCP = Math.max(1, Number(planoCP.features?.max_municipios) || 1);
      if (Array.isArray(assinCP.municipios_plano) && assinCP.municipios_plano.length > maxMunCP) {
        return json(res, 400, { ok: false, message: 'Municípios acima do limite do plano.' });
      }
      let cupomCP = null;
      if (assinCP.cupom_utilizado) {
        try { cupomCP = await _lerCupomValido(assinCP.cupom_utilizado, planoCP.id, cicloCP); }
        catch (e) { return json(res, 400, { ok: false, message: `Cupom inválido: ${e.message}` }); }
      }
      const inicioCP = assinCP.data_inicio?.toDate?.() || new Date();
      const precoCP = calcularPrecoAssinatura(planoCP, tiposCP, cupomCP, cicloCP, inicioCP);
      if (precoCP.amountCentavos === 0 && !cupomCP) {
        return json(res, 400, { ok: false, message: 'Plano sem preço configurado. Entre em contato com o suporte.' });
      }
      if (precoCP.amountCentavos > 0 && precoCP.amountCentavos < 50) {
        return json(res, 400, { ok: false, message: 'Valor mínimo de cobrança não atingido.' });
      }
      amountCentavos = precoCP.amountCentavos;
      descricao = `Assinatura ${planoCP.nome || 'Radar SIOPE'}`.slice(0, 120);
      nome = usuarioCP.nome || '';
      email = assinCP.email || usuarioCP.email || '';
      cpf = assinCP.cpfNormalizado || usuarioCP.cpfNormalizado || '';
      body.cupomCodigo = cupomCP ? cupomCP.codigo : null;
      body.tipoAssinatura = amountCentavos === 0 ? 'gratuidade' : 'padrao';
      body.planId = planoCP.id;
      body.ciclo_meses = cicloCP;
      // O documento da assinatura é gravável pelo navegador até a Etapa 4: regrava o que deriva do preço
      await assinRefCP.update({
        amountCentavos, valor_original: precoCP.totalBruto, valor_desconto: precoCP.desconto, valor_final: precoCP.total,
        valor_base_mensal: precoCP.baseMensal, valor_mensal_contratado: precoCP.valor_mensal_contratado,
        desconto_mensal: precoCP.desconto_mensal, desconto_pct: precoCP.desconto_pct, tem_fidelizacao: precoCP.tem_fidelizacao,
        data_fim_fidelizacao: precoCP.tem_fidelizacao ? admin.firestore.Timestamp.fromDate(precoCP.data_fim_fidelizacao) : null,
        features_snapshot: planoCP.features || null, plano_slug: planoCP.plano_slug || null, plano_nome: planoCP.nome || null,
        cupom_utilizado: cupomCP ? cupomCP.codigo : null, preco_calculado_servidor: true,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      });

      // fix #9: validar back_urls antes de chamar o MP
      const backUrlSuccess = process.env.MP_BACK_URL_SUCCESS;
      const backUrlFailure = process.env.MP_BACK_URL_FAILURE;
      const backUrlPending = process.env.MP_BACK_URL_PENDING || '';
      const notifUrl = process.env.MP_WEBHOOK_URL;

      if (!backUrlSuccess || !backUrlFailure || !notifUrl) {
        console.error('Variáveis MP_BACK_URL_SUCCESS, MP_BACK_URL_FAILURE ou MP_WEBHOOK_URL não configuradas.');
        return json(res, 500, { ok: false, message: 'Configuração de URLs do Mercado Pago incompleta no servidor.' });
      }

      // fix #5: verificar no backend se já existe assinatura ativa (proteção server-side)
      try {
        const assSnap = await db.collection('usuarios').doc(userId)
          .collection('assinaturas')
          .where('status', 'in', ['ativa', 'aprovada'])
          .limit(1).get();
        if (!assSnap.empty) {
          return json(res, 409, { ok: false, message: 'Usuário já possui assinatura ativa.' });
        }
      } catch (err) {
        console.warn('[criar-pedido] Verificação de assinatura ativa falhou (não bloqueante):', err.message);
      }

      const pedidosRef = db.collection('usuarios').doc(userId)
        .collection('assinaturas').doc(assinaturaId)
        .collection('pedidos_mp');

      const novoPedidoRef = pedidosRef.doc();
      await novoPedidoRef.set({
        userId,
        assinaturaId,
        amountCentavos,
        descricao,
        installmentsMax,
        status: 'pendente',
        criadoEm: admin.firestore.FieldValue.serverTimestamp()
      });

      const external_reference = montarExternalReference(userId, assinaturaId, novoPedidoRef.id);
      const cpfNormalizado = (cpf || '').replace(/\D/g, '');

      // 🔐 VALIDAÇÃO ATÔMICA DO CUPOM (ANTES DE QUALQUER FLUXO)
      if (body.cupomCodigo) {
        try {
          await validarECustomizarCupomAtomico(body.cupomCodigo, userId, email, cpf, assinaturaId, body.planId || null, body.ciclo_meses || null);
        } catch (cupomErr) {
          return json(res, 400, { ok: false, message: `Cupom inválido: ${cupomErr.message}` });
        }
      }

      // 🔹 Fluxo de Gratuidade (Total Zero)
      if (amountCentavos === 0 && body.tipoAssinatura === 'gratuidade') {
        await registrarPagamentoPendente(userId, assinaturaId, 0, 1, 'cupom_gratuito', novoPedidoRef.id);
        // Gratuidade não fica "pendente": registra como gratuito, com a data de ativação
        await db.collection('usuarios').doc(userId).collection('assinaturas').doc(assinaturaId)
          .collection('pagamentos').doc(novoPedidoRef.id)
          .set({
            status: 'gratuito',
            valor_centavos: 0,
            data_pagamento: admin.firestore.FieldValue.serverTimestamp(),
          }, { merge: true });
        await db.collection('usuarios').doc(userId).set({ plano_status: 'gratuito' }, { merge: true });
        await novoPedidoRef.set({ status: 'pago', mpStatus: 'approved', mpPaymentMethod: 'cupom_gratuito', atualizadoEm: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
        const assinRef = db.collection('usuarios').doc(userId).collection('assinaturas').doc(assinaturaId);
        await assinRef.set({
          status: 'ativa',
          paymentProvider: 'cupom_gratuito',
          orderId: `GRAT-${novoPedidoRef.id.slice(0, 8)}`,
          pedidoId: novoPedidoRef.id,
          // Grava código do cupom para permitir collectionGroup query no admin ("Ver assinantes")
          cupom_utilizado: body.cupomCodigo || null,
          ativadoEm: admin.firestore.FieldValue.serverTimestamp(),
          atualizadoEm: admin.firestore.FieldValue.serverTimestamp()
        }, { merge: true });

        await db.collection('usuarios').doc(userId).update({ ativo: true });

        const usuarioData = (await db.collection('usuarios').doc(userId).get()).data() || {};
        const assinaturaData = (await assinRef.get()).data() || {};
        let nomePlano = '(plano não informado)';

        if (assinaturaData.planId) { try { const pd = await db.collection('planos').doc(assinaturaData.planId).get(); if (pd.exists) nomePlano = pd.data().nome || nomePlano; } catch (e) { } }

        const linkAtivacao = _montarLinkAcesso(userId, usuarioData);
        await dispararMensagemAutomatica('pos_cadastro_assinante', { userId, assinaturaId, nome: usuarioData.nome || nome, email: usuarioData.email || email, plano: nomePlano, data_assinatura: new Date(), link_ativacao: linkAtivacao });

        return json(res, 200, { ok: true, redirectUrl: null, pedidoId: novoPedidoRef.id, ativadoDireto: true, redirectSucesso: backUrlSuccess });
      }

      if (amountCentavos < 50) {
        return json(res, 400, { ok: false, message: 'amountCentavos deve ser um número ≥ 50 (mínimo R$ 0,50).' });
      }

      // fix #12: extrair primeiro nome e sobrenome do nome completo
      const nomePartes = nome.trim().split(' ');
      const primeiroNome = nomePartes[0] || nome;
      const sobrenome = nomePartes.length > 1 ? nomePartes.slice(1).join(' ') : '';

      const preferencePayload = {
        items: [{
          id: novoPedidoRef.id,
          title: descricao,
          quantity: 1,
          currency_id: 'BRL',
          unit_price: amountCentavos / 100
        }],
        payer: {
          name: primeiroNome,
          surname: sobrenome,       // fix #12: sobrenome extraído do nome completo
          email,
          identification: { type: 'CPF', number: cpfNormalizado }
        },
        external_reference,
        binary_mode: true,
        auto_return: 'approved',
        back_urls: {
          success: backUrlSuccess,
          failure: backUrlFailure,
          pending: backUrlPending
        },
        notification_url: notifUrl,
        // fix #1: installments e excluded_payment_types dentro de payment_methods
        payment_methods: {
          installments: installmentsMax,
          excluded_payment_types: buildExcludedPaymentTypes(metodosPagamento)
        }
      };

      let mpResp;
      try {
        mpResp = await mpFetch('/checkout/preferences', 'POST', preferencePayload);
      } catch (err) {
        console.error('Erro ao criar preference no Mercado Pago:', err.message || err);
        await novoPedidoRef.set({
          status: 'erro_mp',
          atualizadoEm: admin.firestore.FieldValue.serverTimestamp(),
          mpError: err.body || String(err)
        }, { merge: true });
        return json(res, 500, { ok: false, message: 'Erro ao criar preferência no Mercado Pago', detail: err.body || String(err) });
      }

      const initPoint = mpResp.init_point || mpResp.sandbox_init_point || null;

      await novoPedidoRef.set({
        mpPreferenceId: mpResp.id,
        mpInitPoint: initPoint,
        mpSandboxInitPoint: mpResp.sandbox_init_point || null,
        external_reference,
        atualizadoEm: admin.firestore.FieldValue.serverTimestamp()
      }, { merge: true });

      // Gerar registro de pagamento — doc único com valor total e número de parcelas
      try {
        await registrarPagamentoPendente(
          userId, assinaturaId, amountCentavos,
          installmentsMax, null, novoPedidoRef.id
        );
      } catch (err) {
        console.warn('Falha ao registrar pagamento pendente:', err.message || err);
      }

      return json(res, 200, { ok: true, redirectUrl: initPoint, pedidoId: novoPedidoRef.id });
    }

    // ── POST webhook (MP notificação) ─────────────────────────────────────────
    if (req.method === 'POST' && !acao) {
      const topic = req.query.topic || req.query.type ||
        (req.body && (req.body.topic || req.body.type)) || null;
      const id = req.query.id || req.query.notification_id ||
        (req.body && (req.body.id || (req.body.data && req.body.data.id))) || null;

      if (!topic || !id) {
        return json(res, 200, { ok: true, message: 'notificação recebida (sem topic/id)' });
      }

      const notifId = `${topic}_${id}`;

      // fix #6: idempotência antecipada via transação na coleção global,
      // antes de qualquer chamada à API do MP
      const globalNotifRef = db.collection('notificacoes_mp_global').doc(notifId);
      let outroProcessoJaIniciou = false;
      try {
        outroProcessoJaIniciou = await db.runTransaction(async (tx) => {
          const snap = await tx.get(globalNotifRef);
          if (snap.exists) return true; // outro processo já registrou esta notificação
          tx.set(globalNotifRef, {
            topic,
            id,
            recebidoEm: admin.firestore.FieldValue.serverTimestamp(),
            processado: false
          });
          return false;
        });
      } catch (e) {
        // falha na transação não deve bloquear o processamento — apenas logar
        console.warn('[webhook] Falha na idempotência global antecipada:', e.message);
      }
      if (outroProcessoJaIniciou) {
        return json(res, 200, { ok: true, message: 'já processado' });
      }

      // Resolver recurso no MP
      let resolved = null;
      try {
        resolved = await resolverRecursoMP(id, topic);
      } catch (err) {
        console.warn('Falha ao buscar recurso no Mercado Pago:', err.message || err);
        return json(res, 200, { ok: true, message: 'notificação recebida (erro ao buscar MP)' });
      }

      if (!resolved) {
        await globalNotifRef.set({ resolved: false }, { merge: true });
        return json(res, 200, { ok: true, message: 'mp resource not found (simulação ou id inválido)' });
      }

      let effectiveId = String(id);
      let mpData = resolved.data;

      // Se merchant_order com payment interno: buscar o payment real
      if (resolved.tipo === 'merchant_order') {
        const mo = mpData;
        if (!mo.external_reference && mo.order && mo.order.external_reference) {
          mo.external_reference = mo.order.external_reference;
        }
        const payId = mo.payments && mo.payments[0] && mo.payments[0].id;
        if (payId) {
          try {
            const payment = await mpFetch(`/v1/payments/${encodeURIComponent(payId)}`, 'GET');
            mpData = payment;
            resolved.tipo = 'payment';
            effectiveId = String(payment.id);
          } catch (err) {
            console.warn('Falha ao buscar payment dentro do merchant_order:', err && err.message ? err.message : err);
          }
        }
      }

      const externalRef = mpData.external_reference ||
        (mpData.order && mpData.order.external_reference) || null;

      if (!externalRef) {
        await globalNotifRef.set({ resolved: false, motivo: 'sem external_reference' }, { merge: true });
        return json(res, 200, { ok: true, message: 'sem external_reference' });
      }

      const parsed = parseExternalReference(externalRef);
      if (!parsed) {
        await globalNotifRef.set({ resolved: false, motivo: 'external_reference inválido' }, { merge: true });
        return json(res, 200, { ok: true, message: 'external_reference inválido' });
      }

      // 🔹 IMPORTANTE: mpStatus deve ser definido ANTES do bloco de cancelamento
      const mpStatus = mpData.status || mpData.payment_status || null;

      // 🔹 TRATAMENTO DE MULTA DE CANCELAMENTO
      if (externalRef && externalRef.startsWith('cancelamento_')) {
        const parts = externalRef.replace('cancelamento_', '').split('_');
        const [cUid, cAssinId, cSolId] = parts;

        if (mpStatus === 'approved' || mpStatus === 'paid') {
          await Promise.all([
            db.collection('usuarios').doc(cUid).collection('assinaturas').doc(cAssinId).set({
              ajuste_status: 'pago',
              multa_pago_em: admin.firestore.FieldValue.serverTimestamp(),
              atualizadoEm: admin.firestore.FieldValue.serverTimestamp()
            }, { merge: true }),
            db.collection('usuarios').doc(cUid).collection('solicitacoes').doc(cSolId).set({
              status: 'multa_pago',
              atualizadoEm: admin.firestore.FieldValue.serverTimestamp()
            }, { merge: true })
          ]);
        }
        return json(res, 200, { ok: true, message: 'multa processada' });
      }

      // ── Fluxo normal (assinatura) ──
      const { userId, assinaturaId, pedidoId } = parsed;

      // fix #8: salvar notificação SEMPRE em notificacoes_mp
      const notifRef = db.collection('usuarios').doc(userId)
        .collection('assinaturas').doc(assinaturaId)
        .collection('notificacoes_mp').doc(notifId);

      const notifSnap = await notifRef.get();
      if (notifSnap.exists) {
        return json(res, 200, { ok: true, message: 'já processado' });
      }

      await notifRef.set(logCompleto()
        ? { topic, id, mpData, recebidoEm: admin.firestore.FieldValue.serverTimestamp(), resolvedTipo: resolved.tipo }
        : { topic, id, mpStatus, recebidoEm: admin.firestore.FieldValue.serverTimestamp() }
      );

      // Atualizar pedido
      const pedidoRef = db.collection('usuarios').doc(userId)
        .collection('assinaturas').doc(assinaturaId)
        .collection('pedidos_mp').doc(pedidoId);

      const pedidoSnap = await pedidoRef.get();
      if (!pedidoSnap.exists) {
        await globalNotifRef.set({ processado: true, motivo: 'pedido não encontrado' }, { merge: true });
        return json(res, 200, { ok: true, message: 'processado' });
      }

      let novoStatusPedido = 'pendente';

      if (['payment', 'payment_search', 'payment_search_ext'].includes(resolved.tipo)) {
        if (mpStatus === 'approved' || mpStatus === 'paid') novoStatusPedido = 'pago';
        else if (mpStatus === 'pending') novoStatusPedido = 'pendente';
        else if (['cancelled', 'rejected', 'refunded'].includes(mpStatus)) novoStatusPedido = 'falha';
      }
      if (resolved.tipo === 'merchant_order') novoStatusPedido = 'pendente';

      const updateObj = {
        status: novoStatusPedido,
        mpStatus,
        mpPaymentMethod: mpData.payment_method_id || null,
        mpInstallments: (mpData.installments && Number(mpData.installments)) ? Number(mpData.installments) : 1,
        atualizadoEm: admin.firestore.FieldValue.serverTimestamp()
      };
      if (resolved.tipo === 'payment') updateObj.mpPaymentId = effectiveId;
      else if (resolved.tipo === 'merchant_order') updateObj.mpMerchantOrderId = id;

      await pedidoRef.set(updateObj, { merge: true });

      // Atualizar registro de pagamento — update direto no doc do pedido
      const pagamentosRef = db.collection('usuarios').doc(userId)
        .collection('assinaturas').doc(assinaturaId)
        .collection('pagamentos');

      const installments = (mpData.installments && Number(mpData.installments)) ? Number(mpData.installments) : 1;

      await pagamentosRef.doc(pedidoId).set({
        status: novoStatusPedido,
        num_parcelas: installments,
        data_pagamento: novoStatusPedido === 'pago' ? admin.firestore.FieldValue.serverTimestamp() : null,
        mpPaymentId: effectiveId,
        mpPaymentMethod: mpData.payment_method_id || null,
        tipoNotificacao: resolved.tipo,
        atualizadoEm: admin.firestore.FieldValue.serverTimestamp()
      }, { merge: true });

      // fix #3: usar assinRef como única referência ao doc da assinatura
      // fix #4: 'falha' → 'pagamento_recusado' (não confundir com cancelamento intencional)
      const assinRef = db.collection('usuarios').doc(userId)
        .collection('assinaturas').doc(assinaturaId);

      if (novoStatusPedido === 'pago') {
        await assinRef.set({
          status: 'ativa',
          paymentProvider: 'mercadopago',
          orderId: pedidoId,
          ativadoEm: admin.firestore.FieldValue.serverTimestamp(),
          atualizadoEm: admin.firestore.FieldValue.serverTimestamp()
        }, { merge: true });

        // Ativar o campo "ativo" no documento principal do usuário
        await db.collection('usuarios').doc(userId).update({ ativo: true });

        // O link de acesso é derivado (HMAC) e não é gravado: reentregas do webhook
        // não trocam o link já enviado por e-mail.

        // Buscar dados para e-mail de confirmação
        const assinaturaDoc = await assinRef.get();
        const assinaturaData = assinaturaDoc.exists ? assinaturaDoc.data() : {};
        const usuarioDoc = await db.collection('usuarios').doc(userId).get();
        const usuarioData = usuarioDoc.exists ? usuarioDoc.data() : {};

        let nomePlano = '(plano não informado)';
        if (assinaturaData.planId) {
          try {
            const planoDoc = await db.collection('planos').doc(assinaturaData.planId).get();
            if (planoDoc.exists) nomePlano = planoDoc.data().nome || nomePlano;
          } catch (e) { /* não fatal */ }
        }

        // fix #3: controle de idempotência de envio usando apenas assinRef
        const logKey = `enviosAutomaticos.${String(pedidoId)}`;
        let devoEnviar = false;
        try {
          devoEnviar = await db.runTransaction(async (tx) => {
            const snap = await tx.get(assinRef);
            const data = snap.exists ? snap.data() : {};
            if (data?.enviosAutomaticos?.[String(pedidoId)]) return false;
            const payload = {};
            payload[logKey] = {
              momento: 'pos_cadastro_assinante',
              email: usuarioData?.email || mpData.payer?.email || '(email não informado)',
              status: 'iniciado',
              criadoEm: admin.firestore.FieldValue.serverTimestamp()
            };
            tx.set(assinRef, payload, { merge: true });
            return true;
          });
        } catch (err) {
          console.error('Erro na transação de marcação de envio:', err && err.message ? err.message : err);
          devoEnviar = false;
        }

        if (devoEnviar) {
          const linkAtivacao = _montarLinkAcesso(userId, usuarioData);
          const nomeAssinante = usuarioData?.nome || mpData.payer?.first_name || assinaturaData?.nome || '';
          const emailAssinante = usuarioData?.email || mpData.payer?.email || '(email não informado)';
          const whatsappAssinante = usuarioData?.whatsapp || null;

          // ── E-mail (comportamento existente, mantido) ──────────────────────
          const emailPromise = dispararMensagemAutomatica('pos_cadastro_assinante', {
            userId,
            assinaturaId,
            nome: nomeAssinante,
            email: emailAssinante,
            plano: nomePlano,
            data_assinatura: new Date(),
            link_ativacao: linkAtivacao,
          }).catch(err => {
            console.error('[pagamentoMP] Erro no e-mail de boas-vindas:', err?.message || err);
          });

          await emailPromise;

          const successPayload = {};
          successPayload[logKey] = {
            momento: 'pos_cadastro_assinante',
            email: emailAssinante,
            whatsapp: whatsappAssinante ? 'enviado' : 'sem_numero',
            status: 'enviado',
            links_grupos_ativos: false,
            enviadoEm: admin.firestore.FieldValue.serverTimestamp(),
          };
          await assinRef.set(successPayload, { merge: true });

        } else {
          if (logCompleto()) console.info('Envio já registrado para pedidoId:', pedidoId);
        }

      } else if (novoStatusPedido === 'falha') {
        // fix #4: pagamento recusado ≠ cancelamento intencional
        // usar 'pagamento_recusado' para que o usuário possa tentar novamente
        await assinRef.set({
          status: 'pagamento_recusado',
          atualizadoEm: admin.firestore.FieldValue.serverTimestamp()
        }, { merge: true });

      } else if (novoStatusPedido === 'pendente') {
        await assinRef.set({
          status: 'pendente_pagamento',
          atualizadoEm: admin.firestore.FieldValue.serverTimestamp()
        }, { merge: true });
      }

      // Marcar notificação global como processada (fix #6)
      await globalNotifRef.set({ processado: true }, { merge: true });

      return json(res, 200, { ok: true, message: 'processado' });
    }

    // Rota inválida
    return json(res, 400, { ok: false, message: 'Rota inválida. Use ?acao=criar-pedido, ?acao=status-pedido ou envie webhook do MP.' });

  } catch (err) {
    console.error('Erro pagamentoMP:', err && err.message ? err.message : err);
    return json(res, 500, { ok: false, message: 'Erro interno', detail: String(err && err.message ? err.message : err) });
  }
}
