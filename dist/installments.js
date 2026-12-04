export const maxInstallments = 120;

export function allocateInstallments(year, month, total, count) {
  if (!Number.isInteger(count) || count < 1 || count > maxInstallments) {
    throw new Error('Informe de 1 a ' + maxInstallments + ' parcelas.');
  }
  if (count === 1) return [{ year, month, amount: total }];

  const cents = Math.round(total * 100);
  if (!Number.isSafeInteger(cents) || cents < count) {
    throw new Error('Informe um valor total que cubra pelo menos R$ 0,01 por parcela.');
  }
  const base = Math.floor(cents / count);
  const remainder = cents % count;
  const start = Number(month.split('-')[0]);
  if (Number(year) + Math.floor((start + count - 1) / 12) > 9999) {
    throw new Error('As parcelas ultrapassam o último ano disponível.');
  }
  return Array.from({ length: count }, (_, index) => {
    const offset = start + index;
    return {
      year: String(Number(year) + Math.floor(offset / 12)),
      month: index === 0 ? month : String(offset % 12),
      amount: (base + Number(index < remainder)) / 100,
      installment: { number: index + 1, count },
    };
  });
}

export function allocateRecurringPayments(year, month, amount, count) {
  if (!Number.isInteger(count) || count < 2 || count > maxInstallments) {
    throw new Error('Informe de 2 a ' + maxInstallments + ' pagamentos recorrentes.');
  }
  const cents = Math.round(amount * 100);
  if (!Number.isSafeInteger(cents) || cents < 1) {
    throw new Error('Informe um valor de pelo menos R$ 0,01 por pagamento.');
  }
  const start = Number(month.split('-')[0]);
  if (Number(year) + Math.floor((start + count - 1) / 12) > 9999) {
    throw new Error('Os pagamentos ultrapassam o último ano disponível.');
  }
  return Array.from({ length: count }, (_, index) => {
    const offset = start + index;
    return {
      year: String(Number(year) + Math.floor(offset / 12)),
      month: index === 0 ? month : String(offset % 12),
      amount: cents / 100,
      installment: { number: index + 1, count, type: 'recurrence' },
    };
  });
}
