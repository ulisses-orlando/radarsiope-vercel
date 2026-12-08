// lib/authAdmin.js — verificação de administrador nas rotas de API.
// Exige "Authorization: Bearer <ID token do Firebase>" de um usuário com a claim papel === 'admin'.
// A inicialização do firebase-admin é feita pelo arquivo da rota (admin.initializeApp).
import admin from 'firebase-admin';

const PAPEIS_ADMIN = new Set(['admin']);

function _tokenDoHeader(req) {
  const h = String(req.headers?.authorization || req.headers?.Authorization || '');
  const m = h.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}

/**
 * Devolve { uid, email, nome, papel } se a requisição é de um admin; caso contrário responde 401/403 e devolve null.
 * Uso:  const adm = await exigirAdmin(req, res); if (!adm) return;
 * `verificar` existe só para testes.
 */
export async function exigirAdmin(req, res, verificar) {
  const token = _tokenDoHeader(req);
  if (!token) {
    res.status(401).json({ ok: false, error: 'Autenticação de administrador ausente.' });
    return null;
  }
  try {
    const decoded = verificar
      ? await verificar(token)
      : await admin.auth().verifyIdToken(token, true); // true = rejeita token revogado
    if (!PAPEIS_ADMIN.has(decoded.papel)) {
      res.status(403).json({ ok: false, error: 'Sem permissão de administrador.' });
      return null;
    }
    return { uid: decoded.uid, email: decoded.email || '', nome: decoded.name || decoded.email || 'Admin', papel: decoded.papel };
  } catch (e) {
    res.status(401).json({ ok: false, error: 'Sessão de administrador inválida ou expirada.' });
    return null;
  }
}
