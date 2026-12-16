import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AccountType, Transaction, TransactionReason, Transactions } from '@moneyinmotion/core';
import { ReviewPage } from '../../src/pages/ReviewPage.js';

const useTransactionsMock = vi.fn();
const mutate = vi.fn();
const include = vi.fn();
vi.mock('../../src/api/hooks.js', () => ({
  useTransactions: () => useTransactionsMock(),
  useManageRules: () => ({ mutate, isPending: false }),
  useBankBalances: () => ({ data: [] }),
  useSkippedFiles: () => ({
    data: [
      {
        path: 'Card/old.exp',
        error: null,
        rows: 5,
        newRows: 2,
        detailRows: 0,
        from: '2024-01-01',
        to: '2024-01-09',
        charges: 30,
        credits: 0,
      },
      {
        path: 'Card/seen.exp',
        error: null,
        rows: 5,
        newRows: 0,
        detailRows: 3,
        charges: 0,
        credits: 0,
      },
    ],
  }),
  useIncludeSkippedFile: () => ({ mutate: include, isPending: false }),
}));

function snapshot() {
  const collection = new Transactions('review');
  const add = (account: 'checking' | 'card', amount: number, date: string, name: string) => {
    const tx = Transaction.create('statement', account, false, {
      amount,
      transactionDate: date,
      entityName: name,
      entityNameNormalized: name,
      transactionReason: TransactionReason.Purchase,
    });
    collection.addNew(
      tx,
      {
        id: account,
        instituteName: 'Generic',
        title: account === 'card' ? 'Chase card' : 'Checking',
        type: account === 'card' ? AccountType.CreditCard : AccountType.BankChecking,
        interAccountNameTags: account === 'card' ? ['chase'] : [],
        requiresParent: false,
      },
      { id: 'statement', portableAddress: `${account}/s.csv`, contentHash: 'path-id' },
      false,
    );
  };
  add('card', -100, '2024-02-03', 'Grocery');
  add('card', -50, '2024-02-20', 'Books');
  add('checking', -140, '2024-03-08', 'CHASE EPAY 1');
  add('checking', -300, '2023-06-05', 'CHASE AUTOPAY 2');
  return collection.serialize();
}

vi.mock('../../src/components/settings/BackupReminder.js', () => ({ BackupReminder: () => null }));
vi.mock('../../src/api/review.js', () => ({
  useLoadedSuggestions: () => ({
    data: [{ merchant: 'books', path: ['Fun'], reason: 'from a file' }],
  }),
  useSaveSuggestions: () => ({ isPending: false }),
}));

describe('Review page', () => {
  it('lists statements that don’t add up, and payments spread as estimates', () => {
    useTransactionsMock.mockReturnValue({ data: snapshot(), isLoading: false, error: null });
    render(
      <MemoryRouter>
        <ReviewPage />
      </MemoryRouter>,
    );
    const statements = screen.getByRole('region', { name: 'Card statements' });
    expect(within(statements).getByText('1 statement to look at')).toBeInTheDocument();
    const row = within(statements).getByRole('table', { name: 'Statements to look at' });
    expect(row).toHaveTextContent('More lines than paid');
    expect(row).toHaveTextContent('-$10.00');
    expect(
      within(row).getByRole('link', { name: /View Chase card statement closing/ }),
    ).toHaveAttribute('href', expect.stringContaining('statement=card%3A'));
    expect(statements).toHaveTextContent(
      '$300.00 paid to cards over 1 billing period has no statement lines',
    );
    expect(screen.getByRole('region', { name: 'What is left' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Rules' })).toBeInTheDocument();
  });

  it('offers to import a skipped file that has new transactions', () => {
    useTransactionsMock.mockReturnValue({ data: snapshot(), isLoading: false, error: null });
    render(
      <MemoryRouter>
        <ReviewPage />
      </MemoryRouter>,
    );
    const files = screen.getByRole('list', { name: 'Skipped files worth importing' });
    expect(files).toHaveTextContent('2 transactions you don’t have');
    expect(screen.queryByText(/seen\.exp/)).not.toBeInTheDocument();
    fireEvent.click(within(files).getByRole('button', { name: 'Import Card/old.exp' }));
    expect(include.mock.calls[0]![0]).toBe('Card/old.exp');
  });

  it('marks a statement as checked with a note', () => {
    useTransactionsMock.mockReturnValue({ data: snapshot(), isLoading: false, error: null });
    render(
      <MemoryRouter>
        <ReviewPage />
      </MemoryRouter>,
    );
    fireEvent.click(
      screen.getByRole('button', { name: /Mark Chase card statement closing .* as checked/ }),
    );
    fireEvent.change(screen.getByLabelText('What did you find? (optional)'), {
      target: { value: 'Cash refund at the store' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Mark as checked' }));
    expect(mutate).toHaveBeenCalledOnce();
    const [[change]] = mutate.mock.calls[0]!;
    expect(change.previous).toBeNull();
    expect(change.next.values.statementCheck).toEqual({
      value: { difference: -10, note: 'Cash refund at the store' },
      isVoided: false,
    });
  });

  it('categorizes the ticked merchants and offers Undo', () => {
    mutate.mockReset();
    mutate.mockImplementation((_changes, options) => options.onSuccess());
    useTransactionsMock.mockReturnValue({ data: snapshot(), isLoading: false, error: null });
    render(
      <MemoryRouter>
        <ReviewPage />
      </MemoryRouter>,
    );
    const table = screen.getByRole('region', { name: 'Merchants without a category' });
    // Both come with a suggestion, "Books" from a loaded file; any can be changed.
    expect(within(table).getByLabelText('Category for Books')).toHaveValue('Fun');
    expect(within(table).getByLabelText('Include Grocery')).toBeChecked();
    fireEvent.click(within(table).getByLabelText('Include Grocery'));
    fireEvent.change(within(table).getByLabelText('Category for Books'), {
      target: { value: 'Fun / Books' },
    });
    fireEvent.click(within(table).getByRole('button', { name: 'Categorize 1 merchant' }));
    const [[change]] = mutate.mock.calls[0]!;
    expect(change.next).toMatchObject({
      scopeFilters: [{ parameters: ['Books'] }],
      values: { categoryPath: { value: ['Fun', 'Books'] } },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(mutate.mock.calls[1]![0]).toEqual([{ previous: change.next, next: null }]);
  });
});
