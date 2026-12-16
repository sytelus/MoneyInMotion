import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { TransactionReason } from '@moneyinmotion/core';
import { AmexParser } from '../../src/parsers/statement/amex-parser.js';

const FIXTURES_DIR = path.join(import.meta.dirname, '..', 'fixtures');

describe('AmexParser', () => {
  it('parses Amex CSV with fixed column layout', () => {
    const content = fs.readFileSync(path.join(FIXTURES_DIR, 'amex-sample.csv'), 'utf-8');

    const parser = new AmexParser(content);
    const values = parser.getTransactionImportedValues();

    expect(values).toHaveLength(3);
  });

  it('extracts transaction date from first column', () => {
    const content = '01/15/2024,Reference: ABC123,-45.99,WHOLE FOODS,GROCERY STORE  Groceries\n';
    const parser = new AmexParser(content);
    const values = parser.getTransactionImportedValues();

    expect(values).toHaveLength(1);
    expect(values[0]!.transactionDate).toBeTruthy();
  });

  it('extracts entity name from description column', () => {
    const content = '01/15/2024,Reference: ABC123,-45.99,WHOLE FOODS MARKET,STORE  Groceries\n';
    const parser = new AmexParser(content);
    const values = parser.getTransactionImportedValues();

    expect(values[0]!.entityName).toBe('WHOLE FOODS MARKET');
  });

  it('extracts amount correctly', () => {
    const content = '01/15/2024,Reference: ABC123,-45.99,STORE,RETAIL  Shopping\n';
    const parser = new AmexParser(content);
    const values = parser.getTransactionImportedValues();

    expect(values[0]!.amount).toBe(-45.99);
  });

  it('extracts category from other info (letters)', () => {
    const content = '01/15/2024,Reference: ABC123,-45.99,STORE,RETAIL STORE  Groceries\n';
    const parser = new AmexParser(content);
    const values = parser.getTransactionImportedValues();

    expect(values[0]!.providerCategoryName).toBe('Groceries');
  });

  it('extracts phone number from other info (digits)', () => {
    const content = '01/15/2024,Reference: ABC123,-10.00,STORE,CITY  800-555-1234\n';
    const parser = new AmexParser(content);
    const values = parser.getTransactionImportedValues();

    expect(values[0]!.phoneNumber).toBe('800-555-1234');
  });

  it('extracts reference number from amex reference column', () => {
    const content = '01/15/2024,Reference: 320240116ABC123,-45.99,STORE,RETAIL  Shopping\n';
    const parser = new AmexParser(content);
    const values = parser.getTransactionImportedValues();

    expect(values[0]!.instituteReference).toBe('320240116ABC123');
  });

  it('handles positive amounts as credits', () => {
    const content = '01/20/2024,Reference: ABC789,125.00,AMEX PAYMENT THANK YOU,\n';
    const parser = new AmexParser(content);
    const values = parser.getTransactionImportedValues();

    expect(values[0]!.amount).toBe(125.0);
    expect(values[0]!.transactionReason).toBe(TransactionReason.OtherCredit);
  });

  it('infers Purchase for negative amounts', () => {
    const content = '01/15/2024,Reference: ABC123,-45.99,STORE,RETAIL  Shopping\n';
    const parser = new AmexParser(content);
    const values = parser.getTransactionImportedValues();

    expect(values[0]!.transactionReason).toBe(TransactionReason.Purchase);
  });

  it('rejects malformed quoting and unexpected extra fields', () => {
    expect(() => new AmexParser('"unterminated,-5.00\n')).toThrow(/Amex CSV parsing failed/i);
    expect(
      () => new AmexParser('01/15/2024,Reference: ABC123,-45.99,STORE,Shopping,unexpected\n'),
    ).toThrow(/four or five fields/i);
  });

  it('reads an export with a header, where charges are positive', () => {
    const [charge, refund] = new AmexParser(
      'Date,Description,Card Member,Account #,Amount,Extended Details,Reference,Category\n' +
        '03/02/2024,CORNER CAFE,A MEMBER,-1001,8.40,"LINE 1\nLINE 2",\'320240620001\',Restaurant-Cafe\n' +
        "03/04/2024,CORNER CAFE,A MEMBER,-1001,-8.40,,'320240640002',Restaurant-Cafe\n",
    ).getTransactionImportedValues();
    expect(charge).toMatchObject({
      amount: -8.4,
      entityName: 'CORNER CAFE',
      instituteReference: '320240620001',
      providerCategoryName: 'Restaurant-Cafe',
      subAccountName: 'A MEMBER',
    });
    expect(refund!.amount).toBe(8.4);
  });

  it('refuses a detailed row whose columns have shifted instead of misreading it', () => {
    const row = (amount: string) =>
      `01/12/2024  Fri,,"SHOP","A MEMBER","X-1",,,${amount},,"","SHOP","ST","12345","'320240120003'",,\n`;
    const [value] = new AmexParser(row('"1,007.25"')).getTransactionImportedValues();
    expect(value!.amount).toBe(-1007.25);
    expect(() => new AmexParser(row('1,007.25'))).toThrow(/17/);
  });

  it('keeps the amount in the original currency', () => {
    const foreign = (details: string) =>
      new AmexParser(
        `Date,Description,Amount,Extended Details\n01/12/2024,SHOP,9.10,"${details}"\n`,
      ).getTransactionImportedValues()[0]!.foreign;
    expect(foreign('LODGING\n Foreign Spend Amount:5,794.00 Indian Rupees')).toEqual({
      amount: 5794,
      currency: 'Indian Rupees',
    });
    expect(
      foreign(
        'Foreign Spend Amount: 8.40 EURO Commission Amount: 0.20 Currency Exchange Rate: 1.1',
      ),
    ).toEqual({ amount: 8.4, currency: 'EURO' });
    expect(foreign('SHOE STORE')).toBeNull();
  });
});
