import { describe, expect, it } from 'vitest';

import {
  buildOwnAccountIndex,
  counterAccountFromRaw,
  isBrokerFunding,
  isInternalTransfer,
  resolveTransferTarget,
  variableSymbolFromRaw,
  normalizeAccountNumber,
} from './internal-transfers';

describe('normalizeAccountNumber', () => {
  it('drops the bank code', () => {
    expect(normalizeAccountNumber('204370628/0600')).toBe('204370628');
  });

  it('drops leading zeros, which statements add inconsistently', () => {
    expect(normalizeAccountNumber('0204370628')).toBe('204370628');
    expect(normalizeAccountNumber('0204370628')).toBe(normalizeAccountNumber('204370628/0600'));
  });

  it('keeps only the account number of a prefixed account', () => {
    expect(normalizeAccountNumber('670100-2205220540')).toBe('2205220540');
    expect(normalizeAccountNumber('123-8840130277/0100')).toBe('8840130277');
  });

  it('handles empty input', () => {
    expect(normalizeAccountNumber('')).toBe('');
    expect(normalizeAccountNumber('   ')).toBe('');
  });
});

describe('isInternalTransfer', () => {
  const own = buildOwnAccountIndex([{ externalId: '204370628/0600' }, { externalId: '235025552/0600' }]);

  it('recognises the real savings-to-current transfer', () => {
    expect(isInternalTransfer('204370628', own)).toBe(true);
  });

  it('does not flag a payment to somebody else', () => {
    expect(isInternalTransfer('7770227', own)).toBe(false);
  });

  it('does not flag a card payment, which has no counterparty account', () => {
    expect(isInternalTransfer(null, own)).toBe(false);
    expect(isInternalTransfer('', own)).toBe(false);
  });

  it('ignores accounts without a number', () => {
    expect(buildOwnAccountIndex([{ externalId: null }]).size).toBe(0);
  });
});

describe('isBrokerFunding', () => {
  it('recognises the payee however it was typed', () => {
    expect(isBrokerFunding('T212', null, '-7000')).toBe(true);
    expect(isBrokerFunding('Portu', 'Portu', '-1000')).toBe(true);
    expect(isBrokerFunding('Trading 212 Limassol CY', null, '-4028')).toBe(true);
    expect(isBrokerFunding(null, 'Portu Investice', '-10000')).toBe(true);
  });

  it('ignores incoming money and unrelated payees', () => {
    expect(isBrokerFunding('Portu', null, '1000')).toBe(false);
    expect(isBrokerFunding('Portugalsko s.r.o.', null, '-500')).toBe(false);
    expect(isBrokerFunding('Alza.cz', null, '-500')).toBe(false);
  });
});

describe('counterAccountFromRaw', () => {
  it('reads every source shape', () => {
    expect(counterAccountFromRaw({ 'Číslo protiúčtu': '284230042', 'Banka protiúčtu': '0600' })).toBe('284230042');
    expect(counterAccountFromRaw({ '@other-account-number': '235025552/0600' })).toBe('235025552/0600');
    expect(counterAccountFromRaw({ counterAccount: '284230130/0600' })).toBe('284230130/0600');
    expect(counterAccountFromRaw({ code: 'X', middle: '284230042/0600' })).toBe('284230042/0600');
  });

  it('ignores a label in place of an account', () => {
    expect(counterAccountFromRaw({ middle: 'PLATBA KARTOU ONLINE' })).toBeNull();
    expect(counterAccountFromRaw({ 'Číslo protiúčtu': '' })).toBeNull();
  });

  it('ignores a payload that is not an object', () => {
    expect(counterAccountFromRaw(null)).toBeNull();
    expect(counterAccountFromRaw(['284230042'])).toBeNull();
  });
});

describe('resolveTransferTarget', () => {
  const portfolio = { id: 'portfolio', externalId: null, paymentAccount: '76788295/2010', paymentReferences: ['21169680'] };
  const housing = { id: 'housing', externalId: null, paymentAccount: '76788295/2010', paymentReferences: ['21333802'] };
  const pension = { id: 'pension', externalId: '5005004433/0800', paymentAccount: null, paymentReferences: ['0246065338'] };
  const savings = { id: 'savings', externalId: '284230042/0600', paymentAccount: null, paymentReferences: [] };
  const accounts = [portfolio, housing, pension, savings];

  it('lets the symbol pick one of two portfolios behind one collection account', () => {
    expect(resolveTransferTarget('76788295/2010', '21333802', accounts)).toEqual({ status: 'resolved', accountId: 'housing' });
    expect(resolveTransferTarget('76788295/2010', '21169680', accounts)).toEqual({ status: 'resolved', accountId: 'portfolio' });
  });

  it('ignores padding on the symbol', () => {
    expect(resolveTransferTarget('5005004433/0800', '246065338', accounts)).toEqual({ status: 'resolved', accountId: 'pension' });
  });

  it('never assigns an unknown symbol to the first account', () => {
    expect(resolveTransferTarget('76788295/2010', '60472258', accounts)).toEqual({ status: 'unresolved', accountIds: ['portfolio', 'housing'] });
    expect(resolveTransferTarget('76788295/2010', null, accounts)).toEqual({ status: 'unresolved', accountIds: ['portfolio', 'housing'] });
  });

  it('does not guess when the only account behind the number expects another symbol', () => {
    expect(resolveTransferTarget('5005004433/0800', '999', accounts)).toEqual({ status: 'unresolved', accountIds: ['pension'] });
  });

  it('keeps the plain account-number match for an account without symbols', () => {
    expect(resolveTransferTarget('284230042', '123', accounts)).toEqual({ status: 'resolved', accountId: 'savings' });
  });

  it('lets a claimed symbol alone place an e-mail row that has no counterparty', () => {
    expect(resolveTransferTarget(null, '21333802', accounts)).toEqual({ status: 'resolved', accountId: 'housing' });
    expect(resolveTransferTarget(null, '3223', accounts)).toEqual({ status: 'none' });
  });

  it('says nothing about a counterparty that is not ours', () => {
    expect(resolveTransferTarget('123456789/0100', '21333802', accounts)).toEqual({ status: 'none' });
  });
});

describe('variableSymbolFromRaw', () => {
  it('reads the symbol from a CSV or live-sync row and from the XML statement', () => {
    expect(variableSymbolFromRaw({ 'Variabilní Symbol': '21333802' })).toBe('21333802');
    expect(variableSymbolFromRaw({ '@var-sym': '0246065338' })).toBe('0246065338');
    expect(variableSymbolFromRaw({ 'Variabilní Symbol': '' })).toBeNull();
    expect(variableSymbolFromRaw(null)).toBeNull();
    expect(variableSymbolFromRaw({ merchant: 'TRVALÝ PŘÍK.K ÚHRADĚ, 26158785, VS: 21333802' })).toBe('21333802');
  });
});

describe('buildOwnAccountIndex with collection accounts', () => {
  it('treats a payment to a collection account as a transfer', () => {
    const index = buildOwnAccountIndex([{ externalId: null, paymentAccount: '76788295/2010' }]);
    expect(isInternalTransfer('76788295/2010', index)).toBe(true);
  });
});
