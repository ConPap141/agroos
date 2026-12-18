import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import type { FileStorage } from './storage';

export interface S3Options {
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** For S3-compatible services (Cloudflare R2, Supabase Storage, MinIO). Leave empty for AWS. */
  endpoint?: string;
}

/** Production file storage on any S3-compatible service. Objects are private and written once. */
export class S3FileStorage implements FileStorage {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(o: S3Options, client?: S3Client) {
    this.bucket = o.bucket;
    this.client =
      client ??
      new S3Client({
        region: o.region,
        endpoint: o.endpoint || undefined,
        forcePathStyle: !!o.endpoint,
        credentials: { accessKeyId: o.accessKeyId, secretAccessKey: o.secretAccessKey },
      });
  }

  private checkKey(key: string): void {
    if (!/^[a-z0-9/_-]+$/i.test(key) || key.includes('..')) throw new Error('Invalid storage key');
  }

  async put(key: string, data: Buffer, contentType: string): Promise<void> {
    this.checkKey(key);
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: data,
        ContentType: contentType,
        // Write once: refuse to overwrite an existing object.
        IfNoneMatch: '*',
        ServerSideEncryption: undefined,
      }),
    );
  }

  async get(key: string): Promise<Buffer> {
    this.checkKey(key);
    const out = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    if (!out.Body) throw new Error('Empty object');
    return Buffer.from(await out.Body.transformToByteArray());
  }
}
