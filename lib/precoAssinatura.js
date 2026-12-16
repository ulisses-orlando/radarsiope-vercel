// lib/precoAssinatura.js — cálculo de preço da assinatura NO SERVIDOR.
// Reproduz exatamente getDescontoPct / getPrecoPlano / calcularPreview do assinatura.js,
// para que o valor cobrado nunca dependa do que o navegador envia.

export function getDescontoPct(plano, cicloMeses) {
  if (!plano) return 0;
  const c = String(cicloMeses);
  if (plano.descontos_por_ciclo && plano.descontos_por_ciclo[c] !== undefined) {
    return Number(plano.descontos_por_ciclo[c]) || 0;
  }
  if (c === '6') return Number(plano.desconto_pct_6m) || 0;
  if (c === '12') return Number(plano.desconto_pct_12m) || 0;
  return 0;
}

export function getPrecoPlano(plano, cicloMeses) {
  if (!plano) return 0;
  const base = Number(plano.valor_mensal) || Number(plano.valor) || 0;
  const pct = getDescontoPct(plano, cicloMeses);
  return Math.round(base * (1 - pct / 100) * 100) / 100;
}

/**
 * @param {object} plano            documento de planos/{id}
 * @param {string[]} tiposSelecionados ids de tipo_newsletters escolhidos
 * @param {object|null} cupom       documento de cupons (tipo/valor), já validado
 * @param {number} cicloMeses       1, 3, 6 ou 12
 * @param {Date} [agora]
 */
export function calcularPrecoAssinatura(plano, tiposSelecionados = [], cupom = null, cicloMeses = 3, agora = new Date()) {
  const ciclo = Number(cicloMeses) || 3;
  const tipos = [...new Set((Array.isArray(tiposSelecionados) ? tiposSelecionados : []).map(String))];
  const baseMensal = Number(plano.valor_mensal) || Number(plano.valor) || 0;
  const pct = getDescontoPct(plano, ciclo);
  const basePrice = getPrecoPlano(plano, ciclo);
  const descontoMensal = Math.round((baseMensal - basePrice) * 100) / 100;
  const tiposIncl = Array.isArray(plano.tipos_inclusos) ? plano.tipos_inclusos.map(String) : [];
  const allowMulti = !!plano.allow_multi_select;
  const bundles = Array.isArray(plano.bundles) ? plano.bundles : [];

  const items = tipos.map((id) => ({
    id,
    included: tiposIncl.includes(String(id)),
    price: tiposIncl.includes(String(id)) ? 0 : (Number(plano.price_per_tipo) || basePrice),
  }));

  let totalMensal = allowMulti
    ? items.reduce((s, i) => s + i.price, 0)
    : items.find((i) => !i.included)?.price ?? (items.length ? basePrice : 0);

  bundles.forEach((b) => {
    if (Array.isArray(b.types) && b.types.every((t) => tipos.includes(t))) {
      if (b.discount_percent) totalMensal -= totalMensal * (Number(b.discount_percent) / 100);
      else if (b.discount_fixed) totalMensal -= Number(b.discount_fixed);
    }
  });

  const totalMensalBruto = Math.max(0, totalMensal);
  let descontoCupom = 0;
  if (cupom) {
    if (cupom.tipo === 'percentual') descontoCupom = totalMensalBruto * ((Number(cupom.valor) || 0) / 100);
    else if (cupom.tipo === 'fixo') descontoCupom = Number(cupom.valor) || 0;
  }
  const totalMensalFinal = Math.max(0, totalMensalBruto - descontoCupom);
  const totalCiclo = Math.round(totalMensalFinal * ciclo * 100) / 100;
  const temFidelizacao = ciclo >= 6 && pct > 0;
  const dataFimFidelizacao = new Date(agora);
  dataFimFidelizacao.setMonth(dataFimFidelizacao.getMonth() + ciclo);

  return {
    items, basePrice, baseMensal, totalBruto: totalMensalBruto, desconto: descontoCupom,
    total: totalCiclo, valor_mensal_contratado: totalMensalFinal,
    amountCentavos: Math.round(totalCiclo * 100), ciclo, ciclo_meses: ciclo,
    desconto_pct: pct, desconto_mensal: descontoMensal, tem_fidelizacao: temFidelizacao,
    data_fim_fidelizacao: dataFimFidelizacao,
  };
}
