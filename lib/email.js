// lib/email.js — envio de e-mail transacional (Zoho SMTP).
// Usado direto pelas rotas da API (sem HTTP interno) e pelo endpoint /api/enviarEmail.
import crypto from 'crypto';
import nodemailer from 'nodemailer';

const REMETENTE = 'Radar SIOPE <contato@radarsiope.com.br>';
const MAX_ASSUNTO = 250;
const MAX_HTML = 500_000;
const EMAIL_RE = /^[^\s@,;<>"'()\[\]\\]+@[^\s@,;<>"'()\[\]\\]+\.[^\s@,;<>"'()\[\]\\]+$/;

export class EmailError extends Error {
  constructor(message, status = 500) {
    super(message);
    this.name = 'EmailError';
    this.status = status;
  }
}

let _transporter = null;
function _getTransporter() {
  if (!_transporter) {
    _transporter = nodemailer.createTransport({
      host: 'smtp.zoho.com',
      port: 465,
      secure: true,
      auth: { user: 'contato@radarsiope.com.br', pass: process.env.ZOHO_PASS },
      connectionTimeout: 8000,
      greetingTimeout: 8000,
      socketTimeout: 15000,
    });
  }
  return _transporter;
}

// Um único endereço, sem separadores nem caracteres de cabeçalho
export function emailValido(email) {
  return typeof email === 'string' && email.length <= 254 && EMAIL_RE.test(email.trim());
}

export function escaparHtml(t) {
  return String(t ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// Lança EmailError(400) se algo estiver fora do esperado. Devolve os campos já normalizados.
export function validarEnvio({ para, assunto, html }) {
  if (!emailValido(para)) throw new EmailError('Destinatário inválido.', 400);
  const assuntoLimpo = String(assunto ?? '').replace(/[\r\n]+/g, ' ').trim();
  if (!assuntoLimpo || assuntoLimpo.length > MAX_ASSUNTO) throw new EmailError('Assunto inválido.', 400);
  if (typeof html !== 'string' || !html.trim() || html.length > MAX_HTML) {
    throw new EmailError('Conteúdo inválido.', 400);
  }
  return { para: para.trim(), assunto: assuntoLimpo, html };
}

export async function enviarEmail(dados) {
  const { para, assunto, html } = validarEnvio(dados);
  try {
    const info = await _getTransporter().sendMail({ from: REMETENTE, to: para, subject: assunto, html });
    return { ok: true, messageId: info.messageId };
  } catch (err) {
    console.error('[email] Falha no envio SMTP:', err.message);
    throw new EmailError('Falha ao enviar e-mail.', 502);
  }
}

// ── Limite de frequência (RPC email_rate_limit_hit no Supabase) ─────────────
// Guarda só um hash da chave (não armazena e-mail nem IP em claro).
export function chaveLimite(tipo, valor) {
  const h = crypto.createHash('sha256').update(String(valor || '').toLowerCase()).digest('hex').slice(0, 32);
  return `${tipo}:${h}`;
}

// true = pode enviar. Se o limitador estiver indisponível, libera (falha aberta).
export async function dentroDoLimite(chave, limite, janelaSeg = 3600) {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_KEY || process.env.VITE_SUPABASE_SERVICE_KEY;
  if (!url || !key) return true;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 3000);
  try {
    const res = await fetch(`${url}/rest/v1/rpc/email_rate_limit_hit`, {
      method: 'POST',
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_chave: chave, p_limite: limite, p_janela_seg: janelaSeg }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return (await res.json()) !== false;
  } catch (e) {
    console.warn('[email] limitador indisponível, liberando envio:', e.message);
    return true;
  } finally {
    clearTimeout(timer);
  }
}