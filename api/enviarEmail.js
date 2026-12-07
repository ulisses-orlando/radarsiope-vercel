// api/enviarEmail.js — endpoint usado pelo navegador (formulário de captura e painel admin).
// As rotas de servidor NÃO passam por aqui: importam lib/email.js diretamente.
import {
  enviarEmail, validarEnvio, EmailError, dentroDoLimite, chaveLimite,
} from '../lib/email.js';

const ORIGENS = new Set([
  'https://www.radarsiope.com.br',
  'https://radarsiope.com.br',
  'https://app.radarsiope.com.br',
  ...(process.env.EMAIL_ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean),
]);

const LIMITE_DEST_HORA = Number(process.env.EMAIL_LIMITE_DEST_HORA) || 6;
const LIMITE_IP_HORA = Number(process.env.EMAIL_LIMITE_IP_HORA) || 300;

export default async function handler(req, res) {
  const origem = req.headers.origin;
  if (origem && ORIGENS.has(origem)) {
    res.setHeader('Access-Control-Allow-Origin', origem);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).send('Método não permitido.');

  const { email, assunto, mensagemHtml } = req.body || {};

  try {
    // Valida antes de contar no limitador
    validarEnvio({ para: email, assunto, html: mensagemHtml });

    const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '')
      .split(',')[0].trim();
    const [okDest, okIp] = await Promise.all([
      dentroDoLimite(chaveLimite('dest', email), LIMITE_DEST_HORA),
      dentroDoLimite(chaveLimite('ip', ip), LIMITE_IP_HORA),
    ]);
    if (!okDest || !okIp) return res.status(429).send('Muitos envios. Tente novamente mais tarde.');

    await enviarEmail({ para: email, assunto, html: mensagemHtml });
    return res.status(200).send('E-mail enviado com sucesso!');
  } catch (err) {
    const status = err instanceof EmailError ? err.status : 500;
    return res.status(status).send(status === 400 ? 'Dados inválidos.' : 'Erro ao enviar e-mail.');
  }
}