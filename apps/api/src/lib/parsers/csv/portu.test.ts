import { describe, expect, it } from 'vitest';

import { parsePortuCsv } from './portu';
import { CsvStructureError } from './types';

const HEADER = 'Datum;Název;Typ;Symbol;ISIN;Kusy / Pozice;Popis;Cena;Hodnota;Měna;Srážková daň;Hrubá výše dividendy';

const DEPOSIT_A = '05.11.2026;Peněženka;Vklad z bankovního účtu;;;;;;10 000,00;CZK;;';
const DEPOSIT_B = '12.11.2026;Peněženka;Vklad z bankovního účtu;;;;;;1 000,00;CZK;;';
const BUY = '06.11.2026;1. portfolio;Nákup – XZMJ GY – 0,6959 kusů (27,73 € za kus);XZMJ GY;IE00BG36TC12;0,6959;;27,7300;-19,30;EUR;;';
const FOREX = '06.11.2026;1. portfolio;Forex nákup – USD/CZK;;;;USD/CZK;;291,05;USD;;';

function csv(...lines: string[]): string {
  return [HEADER, ...lines].join('\r\n');
}

describe('parsePortuCsv', () => {
  it('imports deposits as pending transfers and ignores trades and forex', () => {
    const result = parsePortuCsv(csv(DEPOSIT_B, FOREX, BUY, DEPOSIT_A));

    expect(result.provider).toBe('PORTU');
    expect(result.failures).toHaveLength(0);
    expect(result.ignoredCount).toBe(2);
    expect(result.transactions.map((row) => row.amount)).toEqual(['1000.00', '10000.00']);
    expect(result.transactions.every((row) => row.kind === 'PENDING_TRANSFER' && row.currency === 'CZK')).toBe(true);
    expect(result.transactions[1]?.date.toISOString()).toBe('2026-11-05T00:00:00.000Z');
  });

  it('gives the same reference to the same row in an overlapping export', () => {
    const first = parsePortuCsv(csv(DEPOSIT_B, DEPOSIT_A));
    const second = parsePortuCsv(csv(DEPOSIT_A));

    expect(second.transactions[0]?.externalId).toBe(first.transactions[1]?.externalId);
  });

  it('tells two identical same-day rows apart', () => {
    const result = parsePortuCsv(csv(DEPOSIT_A, DEPOSIT_A));

    expect(result.transactions).toHaveLength(2);
    expect(result.transactions[0]?.externalId).not.toBe(result.transactions[1]?.externalId);
  });

  it('fails a row type it has never seen instead of guessing', () => {
    const result = parsePortuCsv(csv('06.11.2026;1. portfolio;Dividenda – XYZ;;;;;;5,00;USD;0,75;5,75', DEPOSIT_A));

    expect(result.transactions).toHaveLength(1);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]?.rowNumber).toBe(2);
    expect(result.failures[0]?.reason).toContain('Unsupported Portu transaction type');
  });

  it('fails a deposit whose sign contradicts its label', () => {
    const result = parsePortuCsv(csv('05.11.2026;Peněženka;Vklad z bankovního účtu;;;;;;-10 000,00;CZK;;'));

    expect(result.transactions).toHaveLength(0);
    expect(result.failures[0]?.reason).toContain('sign');
  });

  it('refuses a file with a renamed column', () => {
    expect(() => parsePortuCsv(`${HEADER.replace('Hodnota', 'Částka')}\r\n${DEPOSIT_A}`)).toThrow(CsvStructureError);
  });

  it('strips a BOM from the header', () => {
    expect(parsePortuCsv(`﻿${csv(DEPOSIT_A)}`).transactions).toHaveLength(1);
  });
});
