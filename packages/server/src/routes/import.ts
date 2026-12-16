/**
 * Statement folder upload and snapshot build API.
 *
 * POST /api/import/folder stages a browser-selected directory, promotes only
 * content-new statements, and immediately performs a full rebuild.
 * POST /api/import/rebuild is the explicit maintenance rebuild action.
 * POST /api/import/history/:batchId/undo takes an upload's statements out again.
 *
 * @module
 */

import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import type { TransactionCache } from '../cache/transaction-cache.js';
import type { ServerConfig } from '../config.js';
import {
  FolderUploadValidationError,
  stageAndPromoteFolder,
  type FolderUploadFile,
} from '../services/folder-import-service.js';
import { readImportHistory } from '../services/import-history-service.js';
import { undoUpload } from '../services/import-undo-service.js';
import { readStatementInventory } from '../services/statement-inventory-service.js';
import type { DataMaintenance } from '../services/data-maintenance.js';
import { parseRequest } from './request-validation.js';

const folderUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    files: 200,
    fields: 2,
    fileSize: 20 * 1024 * 1024,
    parts: 203,
  },
});

const MAX_FOLDER_REQUEST_BYTES = 100 * 1024 * 1024;
const FOLDER_REQUEST_TOO_LARGE = {
  error:
    'Folder uploads are limited to 100 MiB per request. Split larger folders into smaller uploads.',
  status: 413,
};

const historyQuerySchema = z.object({
  page: z.coerce.number().int().min(0).max(100000).default(0),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
  search: z.string().max(300).default(''),
  status: z.enum(['all', 'promoted', 'duplicate', 'rejected']).default('all'),
});

function parseRelativePaths(raw: unknown): string[] {
  if (typeof raw !== 'string') {
    throw new FolderUploadValidationError('The upload is missing its relativePaths manifest.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    throw new FolderUploadValidationError('relativePaths must be valid JSON.');
  }
  if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== 'string')) {
    throw new FolderUploadValidationError('relativePaths must be a JSON array of strings.');
  }
  return parsed;
}

export function createImportRouter(
  cache: TransactionCache,
  config: ServerConfig,
  maintenance?: DataMaintenance,
): Router {
  const router = Router();

  router.get('/files', (_req, res) => {
    res.json(readStatementInventory(config));
  });

  router.get('/history', (req, res) => {
    res.json(readImportHistory(config, parseRequest(historyQuerySchema, req.query)));
  });

  router.post('/history/:batchId/undo', async (req, res) => {
    res.json(await undoUpload(config, cache, req.params.batchId));
  });

  router.post('/folder', (req, res, next) => {
    const declaredBytes = Number(req.headers['content-length']);
    if (Number.isFinite(declaredBytes) && declaredBytes > MAX_FOLDER_REQUEST_BYTES) {
      res.status(413).json(FOLDER_REQUEST_TOO_LARGE);
      return;
    }

    folderUpload.array('files')(req, res, async (uploadError) => {
      if (uploadError) {
        const isSizeLimit =
          uploadError instanceof multer.MulterError &&
          ['LIMIT_FILE_SIZE', 'LIMIT_FILE_COUNT', 'LIMIT_PART_COUNT', 'LIMIT_FIELD_VALUE'].includes(
            uploadError.code,
          );
        const status = isSizeLimit ? 413 : 400;
        res.status(status).json({
          error: uploadError.message,
          status,
        });
        return;
      }

      try {
        // A slow multipart request may have started before maintenance acquired
        // the gate. Recheck immediately before the first data-directory write.
        maintenance?.assertAvailable();
        if (req.aborted) return;
        const files = (Array.isArray(req.files) ? req.files : []).map((file): FolderUploadFile => ({
          buffer: file.buffer,
        }));
        const uploadedBytes = files.reduce((total, file) => total + file.buffer.byteLength, 0);
        if (uploadedBytes > MAX_FOLDER_REQUEST_BYTES) {
          res.status(413).json(FOLDER_REQUEST_TOO_LARGE);
          return;
        }
        const relativePaths = parseRelativePaths(req.body?.relativePaths);
        const staging = stageAndPromoteFolder(config, files, relativePaths);
        const rebuild = await cache.rebuildFromStatements();
        res.status(201).json({ staging, rebuild });
      } catch (err) {
        next(err);
      }
    });
  });

  router.post('/rebuild', async (_req, res) => {
    res.json(await cache.rebuildFromStatements());
  });

  return router;
}
