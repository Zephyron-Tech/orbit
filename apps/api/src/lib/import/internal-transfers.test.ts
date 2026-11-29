import { describe, expect, it } from 'vitest';

import {
  buildOwnAccountIndex,
  counterAccountFromRaw,
  isBrokerFunding,
  isInternalTransfer,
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
