import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';

/**
 * Where uploaded files live. Files are written once and never changed; keys are random and
 * carry no user data. A cloud driver (S3-compatible, e.g. Supabase Storage or Cloudflare R2)
 * implements the same interface for production.
 */
export interface FileStorage {
  put(key: string, data: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer>;
}

export const FILE_STORAGE = Symbol('FILE_STORAGE');

/** Development: files in a local folder (default apps/api/.data/files). */
export class LocalFileStorage implements FileStorage {
  private readonly root: string;

  constructor(dir: string) {
    this.root = resolve(dir);
  }

  private path(key: string): string {
    if (!/^[a-z0-9/_-]+$/i.test(key)) throw new Error('Invalid storage key');
    const p = resolve(this.root, key);
    if (!p.startsWith(this.root + sep)) throw new Error('Invalid storage key');
    return p;
  }

  async put(key: string, data: Buffer): Promise<void> {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    // Write then rename, so a half-written file is never served.
    await writeFile(`${p}.tmp`, data, { flag: 'wx' });
    await rename(`${p}.tmp`, p);
  }

  get(key: string): Promise<Buffer> {
    return readFile(this.path(key));
  }
}
