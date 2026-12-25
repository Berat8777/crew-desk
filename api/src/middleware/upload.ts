import multer from 'multer';
import { env } from '../config/env';

/**
 * Memory storage — the buffer never touches disk. We forward it straight to
 * MinIO: the API proxies the upload, clients never write to MinIO directly
 * (docs/architecture.md §1.2).
 */
export const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: env.maxUploadSizeMb * 1024 * 1024, files: 1, fields: 10 },
});
