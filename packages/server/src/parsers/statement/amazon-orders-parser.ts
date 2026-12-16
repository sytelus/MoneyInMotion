/**
 * Amazon Orders statement parser, ported from C# AmazonOrdersParser.
 *
 * Handles Amazon order CSV exports with item subtotal detection,
 * order total extraction, attribute handling, and status filtering.
 *
 * Also reads Amazon's refunds report, recognized by its "Refund Amount"
 * column: each completed refund is a record of its own that matches the credit
 * on a card. The returns report has no amounts, so it adds no records.
 *
 * @module
 */

import type { ImportedValues } from '@moneyinmotion/core';
import { TransactionReason, LineItemType, isNullOrWhitespace } from '@moneyinmotion/core';
import type { ParsedRow } from '../file-format/types.js';
import { ContentType, createFileFormatParser } from '../file-format/index.js';
import { StatementParserBase, StatementColumnType } from './statement-parser-base.js';

export class AmazonOrdersParser extends StatementParserBase {
  private parsedRows: ParsedRow[];

  constructor(content: string) {
    super();

    const parser = createFileFormatParser(ContentType.Csv);
    this.parsedRows = parser.parse(content);
  }

  protected getTransactionProperties(): ParsedRow[] {
    return this.parsedRows.filter(
      (row) =>
        // What Amazon writes in place of rows when a report is empty.
        !/^no data found/i.test(row['order id'] ?? '') &&
        // The returns report: what was sent back and why, without money.
        !('return date' in row && !('refund amount' in row)),
    );
  }

  /** A row of the refunds report. Its amount includes the tax given back, as the card's credit does. */
  private setRefundAttributes(importedValues: ImportedValues, attrs: Record<string, string>): void {
    const orderId = attrs['order id'] ?? '';
    const tax = attrs['refund tax amount'];
    const total =
      this.parseAmount(attrs['refund amount'] ?? '') +
      (isNullOrWhitespace(tax) ? 0 : this.parseAmount(tax!));
    importedValues.amount = Math.round(total * 100) / 100;
    importedValues.transactionDate = this.parseDateValue(attrs['refund date'] ?? '');
    importedValues.transactionReason = TransactionReason.Return;
    importedValues.lineItemType = LineItemType.None;
    importedValues.instituteReference = `Refund|${orderId}`;
    importedValues.entityId = attrs['asin/isbn'] ?? null;
    importedValues.subAccountName = attrs['buyer name'] || null;
    // Left empty so that the refund follows the category of the item it reverses.
    importedValues.providerCategoryName = null;
    if (isNullOrWhitespace(importedValues.entityName)) {
      importedValues.entityName = `Amazon refund, Order# ${orderId}`;
      importedValues.entityNameNormalized = importedValues.entityName;
    }
  }

  protected override setCalculatedAttributes(importedValues: ImportedValues): void {
    super.setCalculatedAttributes(importedValues);

    const attrs = importedValues.providerAttributes ?? {};
    if ('refund amount' in attrs) {
      this.setRefundAttributes(importedValues, attrs);
      return;
    }

    // Override transaction date with shipment date if available
    const shipmentDateString = attrs['shipment date'];
    if (!isNullOrWhitespace(shipmentDateString)) {
      importedValues.transactionDate = this.parseDateValue(shipmentDateString!);
    }

    // Determine line item type
    importedValues.lineItemType =
      'item subtotal' in attrs ? LineItemType.ItemSubtotal : LineItemType.None;

    // Parent-child match filter
    importedValues.parentChildMatchFilter = `${attrs['order id'] ?? ''}|${attrs['carrier name & tracking number'] ?? ''}`;

    importedValues.instituteReference = this.setImportedValueText(
      importedValues.instituteReference,
      importedValues.parentChildMatchFilter,
      StatementColumnType.InstituteReference,
    );

    importedValues.subAccountName = this.setImportedValueText(
      importedValues.subAccountName,
      attrs['buyer name'] ?? '',
      StatementColumnType.SubAccountName,
    );

    if (importedValues.lineItemType !== LineItemType.None) {
      // Individual item
      importedValues.amount = this.parseAmount(attrs['item subtotal'] ?? '0') * -1;
      importedValues.entityId = attrs['asin/isbn'] ?? null;
    } else {
      // Order total
      importedValues.amount = this.parseAmount(attrs['total charged'] ?? '0') * -1;

      // Parse values for future use
      attrs['total promotions'] = String(this.parseAmount(attrs['total promotions'] ?? '0'));
      attrs['shipping charge'] = String(-1 * this.parseAmount(attrs['shipping charge'] ?? '0'));
      attrs['tax charged'] = String(-1 * this.parseAmount(attrs['tax charged'] ?? '0'));
    }

    importedValues.transactionReason =
      importedValues.amount <= 0 ? TransactionReason.Purchase : TransactionReason.Return;

    if (isNullOrWhitespace(importedValues.entityName)) {
      if (importedValues.lineItemType !== LineItemType.None) {
        importedValues.entityName = `Amazon ASIN# ${attrs['asin/isbn'] ?? ''} Sold By ${attrs['seller'] ?? ''}, Order# ${attrs['order id'] ?? ''}, Shipment# ${attrs['carrier name & tracking number'] ?? ''}`;
      } else {
        importedValues.entityName = `Amazon Order# ${attrs['order id'] ?? ''}, Shipment# ${attrs['carrier name & tracking number'] ?? ''}`;
      }
      importedValues.entityNameNormalized = importedValues.entityName;
    }
  }

  /**
   * Disable default inference -- Amazon sets reason explicitly.
   */
  protected override inferTransactionReason(importedValues: ImportedValues): number {
    return importedValues.transactionReason ?? TransactionReason.Purchase;
  }

  protected override validateImportedValues(importedValues: ImportedValues): boolean {
    const attrs = importedValues.providerAttributes ?? {};

    // A refund that is pending or was cancelled hasn't moved any money.
    if ('refund amount' in attrs)
      return (attrs['refund condition'] || 'completed').toLowerCase() === 'completed';

    // Amazon renamed column "shipment/order condition" to "order status"
    const shippingStatus = (
      attrs['shipment/order condition'] ??
      attrs['order status'] ??
      ''
    ).toLowerCase();

    if (shippingStatus === 'shipment planned' || shippingStatus === 'shipping soon') {
      return false;
    }

    return super.validateImportedValues(importedValues);
  }

  /**
   * Handle replacement character (0xFFFD) as zero amount.
   */
  protected override parseAmount(columnValue: string): number {
    if (columnValue === '\uFFFD') {
      return 0;
    }
    return super.parseAmount(columnValue);
  }
}
