/**
 * Starting points for a new rule in Rule Studio. A template only fills in the
 * editor: the rule it leads to is an ordinary one, previewed and saved like
 * any other, and nothing remembers which template it came from.
 *
 * Keep the list short. A template earns its place when the right conditions or
 * transaction type are hard to guess; blanks are left for the user to fill in.
 */
import { ScopeType, editValue, type EditedValues, type ScopeFilter } from '@moneyinmotion/core';
import { INVESTMENT_DECISION_REASON, SPENDING_DECISION_REASON } from './cash-flow.js';

export interface RuleTemplate {
  key: string;
  label: string;
  /** What to fill in, and what the rule then does. */
  help: string;
  scopes: Array<Pick<ScopeFilter, 'type' | 'parameters'>>;
  values: EditedValues;
}

const NAME = { type: ScopeType.EntityNameAllTokens, parameters: [''] };
/** Any amount coming in; the range condition is how a rule tells in from out. */
const INCOMING = { type: ScopeType.AmountRange, parameters: ['0', '1000000', 'false'] };

export const ruleTemplates: readonly RuleTemplate[] = [
  {
    key: 'categorize',
    label: 'Always categorize a merchant',
    help: 'Enter words from the merchant’s name and the category to use, now and for future imports.',
    scopes: [NAME],
    values: { categoryPath: editValue(['']) },
  },
  {
    key: 'credits',
    label: 'Count a merchant’s credits against spending',
    help: 'Enter words from the name, such as “statement credit”. Money coming in under that name then lowers your spending instead of waiting to be decided or counting as income.',
    scopes: [NAME, INCOMING],
    values: { transactionReason: editValue(SPENDING_DECISION_REASON) },
  },
  {
    key: 'investment',
    label: 'Treat transfers with a name as investments',
    help: 'Enter words from the name of the investment company. Money to and from it then counts as neither spending nor income. If it also pays you interest or dividends under that name, add a condition that leaves those out.',
    scopes: [NAME],
    values: { transactionReason: editValue(INVESTMENT_DECISION_REASON) },
  },
  {
    key: 'person',
    label: 'Use a person’s category at a merchant',
    help: 'Enter words from the merchant’s name, choose the person, and enter their category, such as “Eating Out / Sam”. Only their own purchases change, so it works where the statement says who paid.',
    scopes: [NAME, { type: ScopeType.Person, parameters: [''] }],
    values: { categoryPath: editValue(['']) },
  },
];
