/**
 * Loaded category suggestions for the Review page.
 *
 * GET    /api/review/category-suggestions - those still needed
 * POST   /api/review/category-suggestions - add some, replacing the same merchants
 * DELETE /api/review/category-suggestions - drop them all
 *
 * @module
 */

import { Router } from 'express';
import { z } from 'zod';
import type { TransactionCache } from '../cache/transaction-cache.js';
import type { ServerConfig } from '../config.js';
import {
  addCategorySuggestions,
  categorySuggestionsSchema,
  clearCategorySuggestions,
  readCategorySuggestions,
} from '../services/category-suggestion-service.js';
import { parseRequest } from './request-validation.js';

const addSchema = z.object({ suggestions: categorySuggestionsSchema.min(1) }).strict();

export function createReviewRouter(cache: TransactionCache, config: ServerConfig): Router {
  const router = Router();
  router.get('/category-suggestions', async (_req, res) => {
    res.json(readCategorySuggestions(config, await cache.getTransactions()));
  });
  router.post('/category-suggestions', async (req, res) => {
    const { suggestions } = parseRequest(addSchema, req.body);
    res.json(addCategorySuggestions(config, await cache.getTransactions(), suggestions));
  });
  router.delete('/category-suggestions', (_req, res) => {
    clearCategorySuggestions(config);
    res.json({ cleared: true });
  });
  return router;
}
