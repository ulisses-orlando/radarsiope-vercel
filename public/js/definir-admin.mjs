// scripts/definir-admin.mjs — concede ou revoga a permissão de administrador (rodar localmente).
//   node --env-file=.env.local scripts/definir-admin.mjs pessoa@gmail.com
//   node --env-file=.env.local scripts/definir-admin.mjs pessoa@gmail.com --revogar
// A pessoa precisa ter entrado uma vez em admin-login.html (isso cria o usuário no Firebase Auth).
import admin from 'firebase-admin';

const email = (process.argv[2] || '').trim().toLowerCase();
const revogar = process.argv.includes('--revogar');
if (!email.includes('@')) {
  console.error('Uso: node --env-file=.env.local scripts/definir-admin.mjs email@dominio [--revogar]');
  process.exit(1);
}

admin.initializeApp({
  credential: admin.credential.cert({
    projectId: process.env.FIREBASE_PROJECT_ID,
    clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
    // aceita a chave com \n escapado (uma ou mais barras)
    privateKey: (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\+n/g, '\n'),
  }),
});

const db = admin.firestore();
const FieldValue = admin.firestore.FieldValue;

let user;
try {
  user = await admin.auth().getUserByEmail(email);
} catch (e) {
  console.error(`Usuário ${email} não encontrado no Firebase Auth. Peça para a pessoa entrar uma vez em admin-login.html.`);
  process.exit(1);
}

const ref = db.collection('usuarios_admin').doc(user.uid);

if (revogar) {
  await admin.auth().setCustomUserClaims(user.uid, null);
  await admin.auth().revokeRefreshTokens(user.uid);
  await ref.set({ ativo: false, revogado_em: FieldValue.serverTimestamp() }, { merge: true });
  await ref.collection('auditoria').add({ acao: 'admin_revogado', por: 'script-local', em: FieldValue.serverTimestamp() });
  console.log(`✅ Permissão de administrador REVOGADA para ${email} (${user.uid}).`);
} else {
  await admin.auth().setCustomUserClaims(user.uid, { papel: 'admin' });
  await ref.set({
    email,
    nome: user.displayName || email,
    papel: 'admin',
    ativo: true,
    concedido_em: FieldValue.serverTimestamp(),
    concedido_por: 'script-local',
  }, { merge: true });
  await ref.collection('auditoria').add({ acao: 'admin_concedido', por: 'script-local', em: FieldValue.serverTimestamp() });
  console.log(`✅ ${email} (${user.uid}) agora é administrador. A pessoa deve entrar de novo em admin-login.html.`);
}
process.exit(0);
