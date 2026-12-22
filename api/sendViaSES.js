export const config = { runtime: 'nodejs', api: { bodyParser: false }, maxDuration: 300 };

import crypto from 'crypto';
import admin from 'firebase-admin';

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

/* import { SESClient, SendEmailCommand } from '@aws-sdk/client-ses';

const sesClient = new SESClient({
  region: process.env.AWS_REGION || 'sa-east-1',
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY
  }
}); */

import { createClient } from '@supabase/supabase-js';

const supabase = createClient(
  process.env.VITE_SUPABASE_URL,
  process.env.VITE_SUPABASE_SERVICE_KEY
);

// ── Parecer Fundeb: parser + template ───────────────────────────────────
import { parseDemonstrativoFundeb } from '../lib/parserDemonstrativoFundeb.js';
import { montarHTMLParecer } from '../lib/parecerFundebTemplate.js';
import { enviarEmail, emailValido, escaparHtml, dentroDoLimite, chaveLimite } from '../lib/email.js';
import { exigirAdmin } from '../lib/authAdmin.js';

// Confere se o uid é assinante com plano ativo, com a feature contratada,
// e se cod_municipio está dentro do(s) município(s) do plano.
async function _verificarAcessoParecerFundeb(uid, codMunicipio) {
  if (!uid) return { ok: false, motivo: 'uid_ausente' };

  const usuarioSnap = await db.collection('usuarios').doc(uid).get();
  if (!usuarioSnap.exists) return { ok: false, motivo: 'usuario_nao_encontrado' };

  const assinaturasSnap = await db.collection('usuarios').doc(uid).collection('assinaturas')
    .where('status', 'in', ['ativa', 'aprovada', 'pago'])
    .limit(1)
    .get();

  if (assinaturasSnap.empty) return { ok: false, motivo: 'sem_assinatura_ativa' };

  const assinaturaData = assinaturasSnap.docs[0].data();
  const usuarioData = usuarioSnap.data();
  const features = usuarioData.features || assinaturaData.features_snapshot || {};

  if (!features.parecer_fundeb) return { ok: false, motivo: 'feature_nao_contratada' };

  const municipiosPlano = assinaturaData.municipios_plano || [];
  const codStr = String(codMunicipio).replace(/\D/g, '');
  const autorizado = municipiosPlano.length
    ? municipiosPlano.some(mp => String(mp.cod_municipio || mp).replace(/\D/g, '') === codStr)
    : String(usuarioData.cod_municipio || '').replace(/\D/g, '') === codStr;

  if (!autorizado) return { ok: false, motivo: 'municipio_fora_do_plano' };

  return { ok: true };
}

// ── GET ?acao=parecer_fundeb_status ─────────────────────────────────────
async function _parecerFundebStatus(req, res) {
  const { uid, cod_municipio, uf, exercicio } = req.query;
  const bimestre = Number(req.query.bimestre || 6);

  if (!uid || !cod_municipio || !uf || !exercicio) {
    return res.status(400).json({ ok: false, error: 'uid, cod_municipio, uf e exercicio são obrigatórios.' });
  }
  const anoNum = Number(exercicio);
  const anoAtual = new Date().getFullYear();
  if (!Number.isInteger(anoNum) || anoNum < 2018 || anoNum > anoAtual) {
    return res.status(400).json({ ok: false, error: `exercicio inválido (use 2018..${anoAtual}).` });
  }
  if (![1, 2, 3, 4, 5, 6].includes(bimestre)) {
    return res.status(400).json({ ok: false, error: 'bimestre inválido (1..6).' });
  }

  const acesso = await _verificarAcessoParecerFundeb(uid, cod_municipio);
  if (!acesso.ok) return res.status(403).json({ ok: false, error: acesso.motivo });

  const { data, error } = await supabase
    .from('pareceres_fundeb')
    .select('versao, atualizado_em, token_acesso, presidente_cacs_email, bimestre_referencia')
    .eq('cod_municipio', cod_municipio)
    .eq('uf', uf)
    .eq('exercicio', Number(exercicio))
    .eq('bimestre_referencia', bimestre)
    .maybeSingle();

  if (error) {
    console.error('[parecer_fundeb_status] Supabase:', error.message);
    return res.status(500).json({ ok: false, error: 'Erro ao consultar status do parecer.' });
  }

  const { data: lista } = await supabase
    .from('pareceres_fundeb')
    .select('bimestre_referencia')
    .eq('cod_municipio', cod_municipio)
    .eq('uf', uf)
    .eq('exercicio', Number(exercicio))
    .eq('status', 'finalizado');

  return res.status(200).json({
    ok: true,
    existe: !!data,
    parecer: data ? {
      versao: data.versao,
      bimestre_referencia: data.bimestre_referencia,
      atualizado_em: data.atualizado_em,
      url_download: `${process.env.NEXT_PUBLIC_BASE_URL}/api/sendViaSES?acao=parecer_fundeb_ver&token=${data.token_acesso}`,
      presidente_cacs_email: data.presidente_cacs_email || null,
    } : null,
    existentes_no_ano: (lista || []).map(r => r.bimestre_referencia).sort((a, b) => a - b),
  });
}

// ── POST ?acao=parecer_fundeb_upload ────────────────────────────────────
// PDF em base64 (não multipart — evita depender de parser de multipart
// com o bodyParser deste arquivo desabilitado).
async function _parecerFundebUpload(req, res) {
  const body = await _lerBody(req);
  const { uid, cod_municipio, pdf_base64, pdf_nome } = body || {};
  if (!uid || !cod_municipio || !pdf_base64) {
    return res.status(400).json({ ok: false, error: 'uid, cod_municipio e pdf_base64 são obrigatórios.' });
  }

  const acesso = await _verificarAcessoParecerFundeb(uid, cod_municipio);
  if (!acesso.ok) return res.status(403).json({ ok: false, error: acesso.motivo });

  try {
    const buffer = Buffer.from(pdf_base64, 'base64');
    const dadosExtraidos = await parseDemonstrativoFundeb(buffer);
    return res.status(200).json({ ok: true, dados_extraidos: dadosExtraidos, pdf_nome });
  } catch (err) {
    console.error('[parecer_fundeb_upload] Erro no parser:', err.message);
    return res.status(500).json({ ok: false, error: 'Não foi possível ler o PDF. Verifique se é o demonstrativo do Fundeb gerado pelo SIOPE.' });
  }
}

async function _enviarEmailParecer(req, res) {
  const body = await _lerBody(req);
  const { url_parecer, email, assunto, nome } = body || {};
  
  if (!url_parecer || !email) {
    return res.status(400).json({ ok: false, error: 'URL e e-mail são obrigatórios.' });
  }

    // O link só pode apontar para o próprio parecer (evita usar o endpoint para enviar links arbitrários)
  const prefixoPermitido = `${process.env.NEXT_PUBLIC_BASE_URL}/api/sendViaSES?acao=parecer_fundeb_ver&token=`;
  if (typeof url_parecer !== 'string' || !url_parecer.startsWith(prefixoPermitido)) {
    return res.status(400).json({ ok: false, error: 'Link do parecer inválido.' });
  }
  if (!emailValido(email)) {
    return res.status(400).json({ ok: false, error: 'E-mail inválido.' });
  }
  if (!(await dentroDoLimite(chaveLimite('dest', email), 6))) {
    return res.status(429).json({ ok: false, error: 'Muitos envios para este destinatário. Tente mais tarde.' });
  }

  try {
    await enviarEmail({
      para: email,
      assunto: assunto || 'Parecer do CACS Fundeb',
      html: `
          <p>Olá, ${escaparHtml(nome || '')}.</p>
          <p>O parecer do Fundeb está disponível para visualização:</p>
          <p><a href="${escaparHtml(url_parecer)}">Clique aqui para visualizar o parecer</a></p>
          <p style="color:#64748b;font-size:12px">Radar SIOPE — radarsiope.com.br</p>
        `,
    });
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error('[enviar_email_parecer]', err.message);
    return res.status(500).json({ ok: false, error: 'Falha ao enviar e-mail.' });
  }
}

// ── POST ?acao=parecer_fundeb_finalizar ─────────────────────────────────
async function _parecerFundebFinalizar(req, res) {
  const body = await _lerBody(req);
  const {
    uid, cod_municipio, uf, municipio_nome, exercicio, bimestre,
    pdf_nome, dados_extraidos,
    presidente_cacs_nome, presidente_cacs_email, membros_cacs,
    checklist_documental, conclusao_tipo, conclusao_parecer, enviar_email,
  } = body || {};

  const bimestreNum = Number(bimestre || dados_extraidos?.bimestre_pdf || 6);
  if (![1, 2, 3, 4, 5, 6].includes(bimestreNum)) {
    return res.status(400).json({ ok: false, error: 'bimestre inválido (1..6).' });
  }

  if (!uid || !cod_municipio || !uf || !municipio_nome || !exercicio || !dados_extraidos || !presidente_cacs_email) {
    return res.status(400).json({ ok: false, error: 'Campos obrigatórios ausentes.' });
  }
  const anoNum = Number(exercicio);
  const anoAtual = new Date().getFullYear();
  if (!Number.isInteger(anoNum) || anoNum < 2018 || anoNum > anoAtual) {
    return res.status(400).json({ ok: false, error: `exercicio inválido (use 2018..${anoAtual}).` });
  }

  const acesso = await _verificarAcessoParecerFundeb(uid, cod_municipio);
  if (!acesso.ok) return res.status(403).json({ ok: false, error: acesso.motivo });

  const { data: existente } = await supabase
    .from('pareceres_fundeb')
    .select('versao')
    .eq('cod_municipio', cod_municipio)
    .eq('uf', uf)
    .eq('exercicio', Number(exercicio))
    .eq('bimestre_referencia', bimestreNum)
    .maybeSingle();

  const { data, error } = await supabase
    .from('pareceres_fundeb')
    .upsert({
      cod_municipio,
      uf,
      municipio_nome,
      exercicio: Number(exercicio),
      bimestre_referencia: bimestreNum,
      status: 'finalizado',
      pdf_original_nome: pdf_nome || null,
      data_upload: new Date().toISOString(),
      dados_extraidos,
      presidente_cacs_nome,
      presidente_cacs_email,
      membros_cacs: membros_cacs || [],
      checklist_documental: checklist_documental || [],
      conclusao_tipo,
      conclusao_parecer,
      criado_por: uid,
      versao: (existente?.versao || 0) + 1,
    }, { onConflict: 'cod_municipio,uf,exercicio,bimestre_referencia' })
    .select('token_acesso, versao')
    .single();

  if (error) {
    console.error('[parecer_fundeb_finalizar] Supabase:', error.message);
    return res.status(500).json({ ok: false, error: 'Erro ao salvar o parecer.' });
  }

  const urlDownload = `${process.env.NEXT_PUBLIC_BASE_URL}/api/sendViaSES?acao=parecer_fundeb_ver&token=${data.token_acesso}`;
  const rotuloBim = bimestreNum === 6 ? 'anual (6º bimestre)' : `${bimestreNum}º bimestre`;

  let enviadoEmail = false;
  if (enviar_email !== false) {
    try {
      await enviarEmail({
        para: presidente_cacs_email,
        assunto: `Parecer do CACS Fundeb ${exercicio} — ${rotuloBim}`,
        html: `
          <p>Olá, ${escaparHtml(presidente_cacs_nome || '')}.</p>
          <p>O parecer do Fundeb referente ao exercício de ${escaparHtml(exercicio)} (${escaparHtml(rotuloBim)}) foi gerado e está disponível para análise do CACS.</p>
          <p><a href="${urlDownload}">Clique aqui para visualizar o parecer</a></p>
          <p style="color:#64748b;font-size:12px">Radar SIOPE — radarsiope.com.br</p>
        `,
      });
      enviadoEmail = true;
    } catch (err) {
      console.error('[parecer_fundeb_finalizar] Erro ao enviar e-mail:', err.message);
    }
  }
  return res.status(200).json({ ok: true, url_download: urlDownload, enviado_email: enviadoEmail, versao: data.versao });
}

// ── Injeta barra flutuante com botão "✕ Fechar" no topo do HTML do parecer ───
function _injetarBarraFechar(html) {
  const baseUrl = process.env.NEXT_PUBLIC_BASE_URL || 'https://radarsiope.com.br';
  const barra = `
    <div id="rs-fechar-barra" style="
      position:fixed;top:0;left:0;right:0;z-index:99999;
      background:linear-gradient(135deg,#0A3D62 0%,#1a5c91 100%);
      color:#fff;padding:10px 16px;
      display:flex;align-items:center;justify-content:space-between;gap:12px;
      font-family:'Sora','Segoe UI',system-ui,sans-serif;font-size:13px;
      box-shadow:0 2px 8px rgba(0,0,0,.15);
    ">
      <button onclick="window.print()" style="
        background:rgba(255,255,255,.2);border:1px solid rgba(255,255,255,.3);
        color:#fff;padding:6px 12px;border-radius:6px;cursor:pointer;
        font-size:12px;font-weight:600;font-family:inherit;
      ">🖨️ Imprimir / PDF</button>
      <span style="font-weight:700;font-size:13px;opacity:.9">Parecer do CACS Fundeb</span>
      <button onclick="
        try { window.close(); } catch (e) {}
        setTimeout(function() {
          if (!window.closed) { window.location.href = '${baseUrl}'; }
        }, 150);
      " aria-label="Fechar" title="Fechar" style="
        background:none;border:none;color:#fff;font-size:22px;cursor:pointer;
        line-height:1;padding:4px 8px;border-radius:6px;
        transition:background .15s;
      " onmouseover="this.style.background='rgba(255,255,255,.2)'"
         onmouseout="this.style.background='none'">✕</button>
    </div>
    <style>
      body { padding-top: 56px !important; }
      @media print { #rs-fechar-barra { display: none !important; } body { padding-top: 0 !important; } }
    </style>
  `;
  return html.replace(/<body([^>]*)>/i, `<body$1>${barra}`);
}

// ── GET ?acao=parecer_fundeb_ver ────────────────────────────────────────
// Acesso público por token (link enviado ao presidente do CACS), sem login.
async function _parecerFundebVer(req, res) {
  const { token } = req.query;
  if (!token) {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(400).send('<!DOCTYPE html><html><body><h2>Token ausente.</h2></body></html>');
  }

  try {
    const { data, error } = await supabase
      .from('pareceres_fundeb')
      .select('*')
      .eq('token_acesso', token)
      .eq('status', 'finalizado')
      .maybeSingle();

      if (error || !data) {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        return res.status(404).send('<!DOCTYPE html><html><body><h2>Parecer não encontrado ou link inválido.</h2></body></html>');
      }

      // ✅ await aqui — montarHTMLParecer é async
      const html = await montarHTMLParecer({
        dadosExtraidos: data.dados_extraidos,
        form: {
          presidenteNome: data.presidente_cacs_nome,
          presidenteEmail: data.presidente_cacs_email,
          membros: data.membros_cacs,
          checklist: data.checklist_documental,
          conclusaoTipo: data.conclusao_tipo,
          conclusaoTexto: data.conclusao_parecer,
        },
        municipio: { cod: data.cod_municipio, uf: data.uf, nome: data.municipio_nome },
        exercicio: data.exercicio,
        bimestre: data.bimestre_referencia || 6,
        pdfNome: data.pdf_original_nome,
        dataGeracao: data.atualizado_em ? new Date(data.atualizado_em) : new Date(),
      }
    );

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(200).send(_injetarBarraFechar(html));

  } catch (err) {
    console.error('[parecer_fundeb_ver] Erro:', err);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.status(500).send('<!DOCTYPE html><html><body><h2>Erro ao carregar o parecer. Tente novamente.</h2></body></html>');
  }
}

// ─── Parser CSV do Tesouro Transparente ──────────────────────────────────────
// Parser por índice: ignora headers corrompidos e retorna Array<string[]>
function parseCsvTesouro(csvText) {
  const lines = csvText.trim().split(/\r?\n/).filter(l => l.trim());
  // CSV do Tesouro: 3 linhas de metadados + header na linha 3 (índice 3)
  if (lines.length < 5) return [];

  // Encontra header real (deve ter ~35 colunas e conter "IBGE")
  let headerIdx = 3; // Padrão conhecido do CSV oficial
  for (let i = 0; i < Math.min(6, lines.length); i++) {
    const parts = lines[i].split(';').length;
    if (parts > 30 && lines[i].includes('IBGE')) {
      headerIdx = i;
      break;
    }
  }

  const headers = lines[headerIdx].split(';').map(h => h.replace(/^"|"$/g, '').trim());

  const rows = [];
  for (let i = headerIdx + 1; i < lines.length; i++) {
    const values = [];
    let current = '';
    let inQuotes = false;

    for (let char of lines[i]) {
      if (char === '"') inQuotes = !inQuotes;
      else if (char === ';' && !inQuotes) {
        values.push(current.replace(/^"|"$/g, '').trim());
        current = '';
      } else {
        current += char;
      }
    }
    values.push(current.replace(/^"|"$/g, '').trim());

    if (values.length >= 35) rows.push(values); // Garante linha completa
  }
  return rows;
}

// ─── Sync CAUC: baixa CSV do Tesouro e atualiza Supabase ─────────────────────
async function syncCaucData({ force = false } = {}) {
  const CSV_URL = 'https://www.tesourotransparente.gov.br/ckan/dataset/72b5f371-0c35-4613-8076-c99c821a6410/resource/07af297a-5e59-494a-a88a-55ddfd2f4b01/download/relatorio-situacao-de-varios-entes---municipios---uf-todas---abrangencia-1.csv';

  // 1. Verifica cache
  if (!force) {
    const { data: meta } = await supabase
      .from('cauc_cache_meta')
      .select('last_sync, sync_status')
      .eq('id', 1)
      .maybeSingle();

    if (meta?.sync_status === 'success' &&
      new Date(meta.last_sync) > new Date(Date.now() - 24 * 60 * 60 * 1000)) {
      return { skipped: true, message: 'Cache válido (24h)' };
    }
  }

  await supabase.from('cauc_cache_meta').upsert({
    id: 1, sync_status: 'pending', last_sync: new Date()
  });

  try {
    // 3. Baixa e parseia o CSV FORÇANDO UTF-8
    // 3. Baixa e parseia o CSV (leitura ÚNICA do corpo)
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30000);

    const response = await fetch(CSV_URL, {
      cache: 'no-store',
      signal: controller.signal
    });
    clearTimeout(timeout);

    if (!response.ok) throw new Error(`HTTP ${response.status} - ${response.statusText}`);

    // 🔧 LEITURA ÚNICA: usa .text() diretamente (não arrayBuffer + TextDecoder)
    const csvText = await response.text();

    const rows = parseCsvTesouro(csvText);

    // Mapeamento POR ÍNDICE (imune a encoding quebrado nos headers)
    // Estrutura conhecida do CSV do Tesouro:
    // 0=UF | 1=Nome | 2=IBGE | 18=3.2.3 | 28=5.1 | 32=5.5 | 33=5.6 | 34=5.7
    const records = rows.map(cols => {
      const codRaw = String(cols[2] || '').replace(/\D/g, '');
      const cod_ibge = codRaw.padStart(7, '0');

      if (!cod_ibge || cod_ibge.length !== 7) return null;

      return {
        cod_ibge,
        uf: String(cols[0] || '').substring(0, 2).toUpperCase(),
        municipio: String(cols[1] || '').substring(0, 255),
        item_3_2_3: cols[18] || null,
        item_5_1: cols[28] || null,
        item_5_5: cols[32] || null,
        item_5_6: cols[33] || null,
        item_5_7: cols[34] || null,
      };
    }).filter(r => r !== null);

    // Deduplica por cod_ibge (evita erro "ON CONFLICT... second time")
    const uniqueRecords = [...new Map(records.map(r => [r.cod_ibge, r])).values()];

    // Debug: confirma se 1200385 está presente
    const target = uniqueRecords.find(r => r.cod_ibge === '1200385');
    if (target) {
    } else {
      const acSamples = uniqueRecords.filter(r => r.uf === 'AC').slice(0, 3);
    }

    // Upsert em batch
    for (let i = 0; i < uniqueRecords.length; i += 1000) {
      const batch = uniqueRecords.slice(i, i + 1000);

      const { error } = await supabase
        .from('cauc_municipios')
        .upsert(batch, {
          onConflict: 'cod_ibge',
          ignoreDuplicates: false // Tenta atualizar; se falhar por duplicata no batch, o Map já resolveu
        });

      if (error) {
        // Fallback: tenta com ignoreDuplicates: true (só insere, não atualiza)
        console.warn('[CAUC Sync] Tentando fallback com ignoreDuplicates...');
        const { error: error2 } = await supabase
          .from('cauc_municipios')
          .upsert(batch, { onConflict: 'cod_ibge', ignoreDuplicates: true });

        if (error2) throw new Error(`Upsert falhou: ${error2.message}`);
      }
    }

    // Atualiza meta
    await supabase.from('cauc_cache_meta').upsert({
      id: 1, sync_status: 'success', last_sync: new Date(), source_url: CSV_URL, error_log: null
    });

    return { success: true, processed: records.length };

  } catch (err) {
    console.error('[CAUC Sync] ❌ FALHA DETALHADA:', {
      message: err.message,
      stack: err.stack,
      name: err.name
    });
    await supabase.from('cauc_cache_meta').upsert({
      id: 1, sync_status: 'failed', error_log: err.message
    });
    throw err;
  }
}

// ─── Calendário: helpers ──────────────────────────────────────────
async function _calListar({ sistema, tipo, status, incluirInativos }) {
  let q = supabase
    .from('calendario_eventos')
    .select('*')
    .order('data', { ascending: true });

  if (!incluirInativos) q = q.eq('ativo', true);
  if (sistema) q = q.eq('sistema', sistema);
  if (tipo) q = q.eq('tipo', tipo);
  if (status) q = q.eq('status', status);

  const { data, error } = await q;
  if (error) throw error;
  return data;
}

async function _calGravar(id, dados) {
  if (id) {
    const { data, error } = await supabase
      .from('calendario_eventos')
      .update(dados).eq('id', id)
      .select().single();
    if (error) throw error;
    return data;
  }
  const { data, error } = await supabase
    .from('calendario_eventos')
    .insert(dados)
    .select().single();
  if (error) throw error;
  return data;
}

async function _calExcluir(id) {
  const { error } = await supabase
    .from('calendario_eventos')
    .delete().eq('id', id);
  if (error) throw error;
}

// ─── Calendário: helpers de repasses ─────────────────────────────
async function _calRepListar({ evento_id, cod_municipio }) {
  let q = supabase
    .from('calendario_repasses')
    .select('*')
    .order('cod_municipio', { ascending: true });
  if (evento_id) q = q.eq('evento_id', evento_id);
  if (cod_municipio) q = q.eq('cod_municipio', cod_municipio);
  const { data, error } = await q;
  if (error) throw error;
  return data;
}

async function _calRepGravar(id, dados) {
  if (id) {
    const { data, error } = await supabase
      .from('calendario_repasses')
      .update(dados).eq('id', id)
      .select().single();
    if (error) throw error;
    return data;
  }
  const { data, error } = await supabase
    .from('calendario_repasses')
    .insert(dados)
    .select().single();
  if (error) throw error;
  return data;
}

async function _calRepExcluir(id) {
  const { error } = await supabase
    .from('calendario_repasses')
    .delete().eq('id', id);
  if (error) throw error;
}

// ─── Helper: lê body com stream (bodyParser:false) ────────────────────────────
function _lerBody(req) {
  if (req.body && typeof req.body === 'object') return Promise.resolve(req.body);
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => { raw += chunk.toString(); });
    req.on('end', () => { try { resolve(JSON.parse(raw)); } catch { resolve({}); } });
    req.on('error', reject);
  });
}

// ─── Helper: filtra alertas pelo código do município ──────────────────────────
function _alertaDoMunicipio(alerta, cod) {
  const TIPOS_MUNICIPAIS = [
    'siope_prazo_proximo', 'siope_homologado',
    'siope_percentual_baixo', 'siope_nao_enviado',
    'fundeb_repasse_creditado',
  ];
  if (!TIPOS_MUNICIPAIS.includes(alerta.tipo)) return false;
  const codStr = String(cod);
  if (alerta.parametros?.municipio_cod &&
    String(alerta.parametros.municipio_cod) === codStr) return true;
  if (Array.isArray(alerta.municipios) &&
    alerta.municipios.some(m => String(m?.cod || m) === codStr)) return true;
  if (Array.isArray(alerta.filtros) &&
    alerta.filtros.some(f => f.key === 'municipio_cod' && String(f.value) === codStr)) return true;
  return false;
}

// ─── CAUC: itens de educação monitorados ─────────────────────────────────────
const CAUC_ITENS_EDUCACAO = {
  '3.2.3': 'Encaminhamento do Anexo 8 do Relatório Resumido de Execução Orçamentária ao Siope',
  '5.1': 'Aplicação Mínima de recursos em Educação',
  '5.5': 'Regularidade na aplicação mínima do Fundeb para pagamento de profissionais da educação básica',
  '5.6': 'Regularidade na aplicação mínima da complementação da União ao Fundeb em despesas de capital',
  '5.7': 'Regularidade na aplicação de 50% da complementação VAAT do Fundeb na educação infantil',
};
const CAUC_ITENS_KEYS = Object.keys(CAUC_ITENS_EDUCACAO);

// ─── Busca código IBGE 7 dígitos no Firestore (UF/{uf}/Municipio) ────────────
async function _buscarCod7Firestore(cod6, cod_uf) {
  if (!cod6 || !cod_uf) return null;

  try {
    const uf = String(cod_uf).toUpperCase().trim();

    // 1. Converter a busca para Número (pois o campo no Firestore é int64)
    const strLimpo = String(cod6).replace(/\D/g, '');
    const numBase = Number(strLimpo);
    if (isNaN(numBase)) return null;

    // 2. Calcular o intervalo numérico de busca
    // Se buscamos o prefixo "35001", queremos números entre 350010 e 350019.
    const startVal = numBase * 10;
    const endVal = startVal + 10;        // O operador '<' exclui este valor final

    // 3. Query com filtros numéricos (>= e <)
    const snap = await db.collection('UF').doc(uf)
      .collection('Municipio')
      .where('cod_municipio', '>=', startVal)
      .where('cod_municipio', '<', endVal)
      .limit(1)
      .get();

    if (!snap.empty) {
      const doc = snap.docs[0];
      const val = doc.data().cod_municipio;

      // Retorna o valor encontrado formatado como string de 7 dígitos
      // (padStart garante zeros à esquerda se o banco salvou como int sem eles)
      return val ? String(val).padStart(7, '0') : null;
    }

    return null;

  } catch (e) {
    console.warn('[cauc] Erro ao buscar cod7 no Firestore:', e.message);
    return null;
  }
}

// ─── Busca CAUC via Supabase (com fallback para sync on-demand) ──────────────
async function _buscarCaucComCache(cod7) {
  const codStr = String(cod7).padStart(7, '0');

  // 1. Tenta buscar no cache
  const { data, error } = await supabase
    .from('cauc_municipios')
    .select('item_3_2_3, item_5_1, item_5_5, item_5_6, item_5_7, updated_at, cod_ibge, uf, municipio')
    .eq('cod_ibge', codStr)
    .maybeSingle();

  if (error) {
    console.warn(`[CAUC] Erro na query: ${error.message}`);
    return { ok: false, erro: 'Erro ao consultar dados do CAUC.' };
  }

  if (data) {
    const itens = [
      { cod_item: '3.2.3', situacao: data.item_3_2_3, descricao: 'Encaminhamento do Anexo 8 do Relatório Resumido de Execução Orçamentária ao Siope' },
      { cod_item: '5.1', situacao: data.item_5_1, descricao: 'Aplicação Mínima de recursos em Educação' },
      { cod_item: '5.5', situacao: data.item_5_5, descricao: 'Regularidade na aplicação mínima do Fundeb para pagamento de profissionais da educação básica' },
      { cod_item: '5.6', situacao: data.item_5_6, descricao: 'Regularidade na aplicação mínima da complementação da União ao Fundeb em despesas de capital' },
      { cod_item: '5.7', situacao: data.item_5_7, descricao: 'Regularidade na aplicação de 50% da complementação VAAT do Fundeb na educação infantil' },
    ].filter(i => i.situacao && i.situacao.trim() !== '');

    const horasDesdeSync = (Date.now() - new Date(data.updated_at)) / (1000 * 60 * 60);
    const fonte = horasDesdeSync < 24 ? 'cache (atualizado hoje)' : 'cache (atualizado recentemente)';

    // ── Fallback: se dados têm mais de 25h, dispara sync em background ────────
    // Não bloqueia a resposta — o usuário recebe os dados do cache imediatamente
    // e a próxima consulta já terá os dados atualizados.
    if (horasDesdeSync > 25) {
      supabase.from('cauc_cache_meta')
        .select('sync_status, last_sync')
        .eq('id', 1)
        .maybeSingle()
        .then(({ data: meta }) => {
          const syncEmAndamento = meta?.sync_status === 'pending';
          const falhaRecente = meta?.sync_status === 'failed' &&
            meta?.last_sync && new Date(meta.last_sync) > new Date(Date.now() - 4 * 60 * 60 * 1000);
          if (!syncEmAndamento && !falhaRecente) {
            console.log('[CAUC] Dados defasados (>25h) — disparando sync em background');
            syncCaucData({ force: true }).catch(e =>
              console.warn('[CAUC] Sync background falhou:', e.message)
            );
          }
        })
        .catch(() => { }); // silencia erro na checagem de meta
    }

    return { ok: true, itens, fonte, updated_at: data.updated_at };
  }

  // 2. Não encontrou: tenta sync on-demand
  try {
    const { data: meta } = await supabase
      .from('cauc_cache_meta')
      .select('sync_status, last_sync')
      .eq('id', 1)
      .maybeSingle();

    const podeTentarSync = !meta ||
      meta.sync_status !== 'failed' ||
      (meta.last_sync && new Date(meta.last_sync) < new Date(Date.now() - 4 * 60 * 60 * 1000));

    if (podeTentarSync) {
      await syncCaucData({ force: false });

      // Tenta buscar novamente
      const { data: data2, error: error2 } = await supabase
        .from('cauc_municipios')
        .select('item_3_2_3, item_5_1, item_5_5, item_5_6, item_5_7, updated_at, cod_ibge')
        .eq('cod_ibge', codStr)
        .maybeSingle();

      if (data2) {
        const itens = [ /* mesmo mapeamento acima */].filter(i => i.situacao?.trim());
        return { ok: true, itens, fonte: 'api (sincronizado agora)', updated_at: data2.updated_at };
      }
    } else {
      console.warn('[CAUC Busca] Sync bloqueado por falha recente');
    }
  } catch (syncErr) {
    console.warn(`[CAUC] Sync on-demand falhou: ${syncErr.message}`);
  }

  return { ok: false, erro: `Município ${codStr} não encontrado na base do CAUC.` };
}

// ─── Relatório de Conformidade ────────────────────────────────────────────────
async function _relatorioConformidade(req, res) {
  const origin = process.env.ALLOWED_ORIGIN || 'https://app.radarsiope.com.br';
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Método não permitido.' });

  // ── Parse de body ──────────────────────────────────────────────────────────
  // Depois:
  const body = await _lerBody(req);
  const { uid, cod_municipio, acesso_pro_temp, cod_uf } = body;

  if (!uid) return res.status(400).json({ ok: false, error: 'uid obrigatório.' });
  if (!cod_municipio) return res.status(400).json({ ok: false, error: 'cod_municipio obrigatório.' });

  // ── Carrega usuário e verifica feature ────────────────────────────────────
  let user = null;

  if (acesso_pro_temp) {
    // Lead com acesso pro temporário: sem verificação de feature no Firestore
    user = {
      nome: '',
      nome_municipio: '',
      cod_uf: cod_uf || '',
      plano_slug: 'acesso_pro_temp',
      features: { relatorio_conformidade: true },
    };
  } else {
    const userSnap = await db.collection('usuarios').doc(uid).get();
    if (!userSnap.exists) return res.status(404).json({ ok: false, error: 'Usuário não encontrado.' });
    user = userSnap.data();

    if (!user.features?.relatorio_conformidade) {
      return res.status(403).json({
        ok: false,
        error: 'Recurso não disponível no plano atual.',
        upgrade_slug: 'profissional',
      });
    }
  }

  const codStr = String(cod_municipio).replace(/\D/g, '');
  const { data: siopeRows, error: siopeErr } = await supabase
    .from('vw_municipio_resumo')
    .select([
      'siope_id', 'cod_municipio', 'uf', 'ano', 'bimestre',
      'situacao', 'data_envio', 'prazo_envio', 'enviado_no_prazo', 'homologado',
      'pct_mde_aplicado', 'pct_fundeb_remuneracao', 'pct_fundeb_outras_mde',
      'pct_fundeb_nao_aplicado', 'pct_vaat_capital', 'pct_fundeb_eti',
      'vlr_exigido_mde', 'vlr_aplicado_mde',
      'invest_aluno_infantil', 'invest_aluno_fundamental', 'invest_aluno_basica',
      'saldo_fundeb', 'fundeb_nao_utilizado',
      'ideb_iniciais', 'ideb_finais',
    ].join(','))
    .eq('cod_municipio', codStr)
    .order('ano', { ascending: false })
    .order('bimestre', { ascending: false, nullsFirst: false });

  if (siopeErr) {
    console.error('[relatorio] Supabase:', siopeErr);
    return res.status(500).json({ ok: false, error: 'Erro ao consultar dados municipais.' });
  }

  const series = siopeRows || [];

  // Registro mais recente com indicadores financeiros
  const ultimoComDados = series.find(r =>
    r.pct_mde_aplicado !== null || r.vlr_aplicado_mde !== null
  ) || series[0] || null;

  // ── Firestore: alertas do município (12 meses) ────────────────────────────
  const dozeAtras = new Date();
  dozeAtras.setMonth(dozeAtras.getMonth() - 12);
  let alertas = [];
  try {
    const alertasSnap = await db.collection('alertas_disparados')
      .where('disparado_em', '>=', admin.firestore.Timestamp.fromDate(dozeAtras))
      .orderBy('disparado_em', 'desc')
      .limit(60)
      .get();
    alertas = alertasSnap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter(a => _alertaDoMunicipio(a, codStr))
      .slice(0, 10)
      .map(a => ({
        tipo: a.tipo || '',
        titulo: a.titulo || '',
        disparado_em: a.disparado_em?.toDate?.()?.toISOString() || null,
      }));
  } catch (e) { console.warn('[relatorio] alertas:', e.message); }

  // ── Firestore: resumo geral de quiz do assinante (via resumo_quiz denormalizado) ──
  let resumoQuiz = { edicoes: {}, total_edicoes_feitas: 0, total_edicoes_aprovadas: 0, media_geral: 0 };
  try {
    const userQuizDoc = await db.collection('usuarios').doc(uid).get();
    resumoQuiz = userQuizDoc.data()?.resumo_quiz || resumoQuiz;
  } catch (e) { console.warn('[relatorio] resumo_quiz:', e.message); }

  // ── Firestore: total de edições com quiz disponível (para taxa de participação) ─────────────────────────────────
  let edicoesPublicadas = 0;
  try {
    const edSnap = await db.collection('newsletters')
      .where('publicado', '==', true)
      .where('quiz.ativo', '==', true)
      .get();
    edicoesPublicadas = edSnap.size;
  } catch { edicoesPublicadas = resumoQuiz.total_edicoes_feitas; }

  const edicoesRespondidas = resumoQuiz.total_edicoes_feitas || 0;
  const edicoesAprovadas = resumoQuiz.total_edicoes_aprovadas || 0;
  const mediaPontuacao = edicoesRespondidas > 0 ? resumoQuiz.media_geral : null;

  // ── CAUC: situação nos itens de educação ──────────────────────────────────
  let caucResult;
  const ufParaCauc = user.cod_uf || cod_uf || series?.[0]?.uf || '';
  const cod7 = await _buscarCod7Firestore(codStr, ufParaCauc);
  if (!cod7) {
    caucResult = { disponivel: false, motivo: `Código IBGE de 7 dígitos não localizado (cod: ${codStr}, uf: ${ufParaCauc}).` };
  } else {
    const cauc = await _buscarCaucComCache(cod7);
    if (!cauc.ok) {
      caucResult = { disponivel: false, motivo: cauc.erro };
    } else {
      caucResult = { disponivel: true, cod7, itens: cauc.itens, fonte: cauc.fonte };
    }
  }

  return res.status(200).json({
    ok: true,
    assinante: {
      nome: user.nome || '',
      municipio: user.nome_municipio || '',
      uf: user.cod_uf || '',
      cod_municipio: codStr,
      plano_nome: user.plano_nome || user.plano_slug || '',
    },
    siope: {
      series,          // todos os registros, ordenados por ano desc
      ultimo: ultimoComDados,
    },
    alertas,
    quiz: {
      edicoes_com_quiz: edicoesPublicadas,
      edicoes_respondidas: edicoesRespondidas,
      taxa_participacao: edicoesPublicadas > 0
        ? Math.round((edicoesRespondidas / edicoesPublicadas) * 100) : 0,
      media_pontuacao: mediaPontuacao,
      edicoes_aprovadas: edicoesAprovadas,
    },
    cauc: caucResult,
    gerado_em: new Date().toISOString(),
  });
}

// ─── App Message: enviar para todos os assinantes ativos ─────────────────────
async function _appmsgEnviarTodosAtivos(req, res) {
  const adm = await exigirAdmin(req, res);
  if (!adm) return;

  const body = await _lerBody(req);
  const { titulo, corpo, permite_resposta, admin_nome } = body || {};

  if (!titulo || !corpo) {
    return res.status(400).json({ ok: false, error: 'titulo e corpo são obrigatórios.' });
  }

  const adminNome = adm.nome;
  let total = 0;
  let enviados = 0;
  let lastDoc = null;

  try {
    // Busca paginada de 500 em 500 (limite do Firestore)
    while (true) {
      let q = db.collection('usuarios')
        .where('ativo', '==', true)
        .limit(500);

      if (lastDoc) {
        q = q.startAfter(lastDoc);
      }

      const snap = await q.get();
      if (snap.empty) break;

      const docs = snap.docs;
      total += docs.length;
      lastDoc = docs[docs.length - 1];

      // Escreve em batches de 500 (limite do Firestore batch)
      let batch = db.batch();
      let count = 0;

      for (const userDoc of docs) {
        const ref = db.collection('usuarios').doc(userDoc.id).collection('solicitacoes').doc();
        batch.set(ref, {
          tipo: 'mensagem_admin',
          titulo,
          descricao: corpo,
          status: 'atendida',
          permite_resposta: !!permite_resposta,
          lida: false,
          enviado_por: adminNome,
          data_solicitacao: new Date().toISOString(),
        });
        count++;

        if (count === 500) {
          await batch.commit();
          enviados += count;
          batch = db.batch();
          count = 0;
        }
      }

      if (count > 0) {
        await batch.commit();
        enviados += count;
      }

      if (docs.length < 500) break; // última página
    }

    return res.status(200).json({
      ok: true,
      total,
      enviados,
      falhas: total - enviados,
    });

  } catch (err) {
    console.error('[appmsg] Erro no envio em massa:', err);
    return res.status(500).json({ ok: false, error: err.message });
  }
}

// ─── Handler principal ────────────────────────────────────────────────────────
export default async function handler(req, res) {
  const acao = req.query?.acao ? String(req.query.acao) : null;

  if (acao === 'relatorio_conformidade') {
    return _relatorioConformidade(req, res);
  }

  // ── Parecer Fundeb ─────────────────────────────────────────────────────
  if (req.method === 'GET' && acao === 'parecer_fundeb_status') return _parecerFundebStatus(req, res);
  if (req.method === 'GET' && acao === 'parecer_fundeb_ver') return _parecerFundebVer(req, res);
  if (req.method === 'POST' && acao === 'parecer_fundeb_upload') return _parecerFundebUpload(req, res);
  if (req.method === 'POST' && acao === 'parecer_fundeb_finalizar') return _parecerFundebFinalizar(req, res);
  if (req.method === 'POST' && acao === 'enviar_email_parecer') return _enviarEmailParecer(req, res);

  // Dentro do handler principal, após a verificação de 'relatorio_conformidade':
  if (req.query.acao === 'sync_cauc') {
    // Proteção: requer header x-cron-secret para evitar disparo não autorizado
    const cronSecret = process.env.CRON_SECRET;
    if (!cronSecret || req.headers['x-cron-secret'] !== cronSecret) {
      return res.status(401).json({ ok: false, error: 'Não autorizado.' });
    }
    const force = req.query.force === 'true';
    try {
      const result = await syncCaucData({ force });
      return res.status(200).json({ ok: true, ...result });
    } catch (err) {
      return res.status(500).json({ ok: false, error: err.message, log: err.stack });
    }
  }

  // Todas as ações do calendário são administrativas (o calendário público lê o Supabase direto)
  if (acao && acao.startsWith('calendario_')) {
    const adm = await exigirAdmin(req, res);
    if (!adm) return;
  }

  // ── Calendário admin ─────────────────────────────────────────────────────────
  if (acao === 'calendario_listar') {
    const { sistema, tipo, status, incluirInativos } = req.query;
    try {
      const dados = await _calListar({
        sistema, tipo, status,
        incluirInativos: incluirInativos === 'true',
      });
      return res.status(200).json({ ok: true, dados });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e.message });
    }
  }

  if (acao === 'calendario_criar' || acao === 'calendario_atualizar') {
    const body = await _lerBody(req);
    const { id, ...dados } = body;
    if (acao === 'calendario_atualizar' && !id)
      return res.status(400).json({ ok: false, error: 'id obrigatório' });
    try {
      const evento = await _calGravar(id || null, dados);
      return res.status(200).json({ ok: true, evento });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e.message });
    }
  }

  if (acao === 'calendario_desativar') {
    const body = await _lerBody(req);
    if (!body.id) return res.status(400).json({ ok: false, error: 'id obrigatório' });
    try {
      await _calGravar(body.id, { ativo: false });
      return res.status(200).json({ ok: true });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e.message });
    }
  }

  if (acao === 'calendario_excluir') {
    const body = await _lerBody(req);
    if (!body.id) return res.status(400).json({ ok: false, error: 'id obrigatório' });
    try {
      await _calExcluir(body.id);
      return res.status(200).json({ ok: true });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e.message });
    }
  }

  if (acao === 'calendario_repasse_listar') {
    const { evento_id, cod_municipio } = req.query;
    try {
      const dados = await _calRepListar({ evento_id, cod_municipio });
      return res.status(200).json({ ok: true, dados });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e.message });
    }
  }

  if (acao === 'calendario_repasse_criar' || acao === 'calendario_repasse_atualizar') {
    const body = await _lerBody(req);
    const { id, ...dados } = body;
    if (acao === 'calendario_repasse_atualizar' && !id)
      return res.status(400).json({ ok: false, error: 'id obrigatório' });
    try {
      const repasse = await _calRepGravar(id || null, dados);
      return res.status(200).json({ ok: true, repasse });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e.message });
    }
  }

  if (acao === 'calendario_repasse_excluir') {
    const body = await _lerBody(req);
    if (!body.id) return res.status(400).json({ ok: false, error: 'id obrigatório' });
    try {
      await _calRepExcluir(body.id);
      return res.status(200).json({ ok: true });
    } catch (e) {
      return res.status(500).json({ ok: false, error: e.message });
    }
  }

  if (acao === 'appmsg') {
    return _appmsgEnviarTodosAtivos(req, res);
  }

    return res.status(404).json({ ok: false, error: 'Ação desconhecida.' });
}