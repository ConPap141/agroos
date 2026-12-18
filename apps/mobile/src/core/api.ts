import type { Entity, Op, Organization, PullPage, PushResult } from './types';

/** No connection, a timeout, or a server that could not answer: try again later. */
export class NetworkError extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message);
    this.name = 'NetworkError';
  }
}

/** The server answered with an error that retrying will not fix (or sign-in expired). */
export class ApiError extends Error {
  constructor(readonly status: number, readonly body: any) {
    super(typeof body?.message === 'string' ? body.message : `HTTP ${status}`);
    this.name = 'ApiError';
  }
  get isAuth() {
    return this.status === 401;
  }
}

export interface ApiOptions {
  baseUrl: string;
  getToken: () => Promise<string | null>;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  uploadTimeoutMs?: number;
}

export class ApiClient {
  private readonly fetchFn: typeof fetch;

  constructor(private readonly o: ApiOptions) {
    this.fetchFn = o.fetchFn ?? fetch;
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const token = await this.o.getToken();
    if (!token) throw new ApiError(401, { message: 'Not signed in' });
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.o.timeoutMs ?? 30_000);
    let res: Response;
    try {
      res = await this.fetchFn(`${this.o.baseUrl}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
      });
    } catch (e) {
      throw new NetworkError('Could not reach the server', e);
    } finally {
      clearTimeout(timer);
    }
    const text = await res.text().catch(() => '');
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* not JSON */
    }
    // 5xx, rate limiting and gateway errors are temporary; anything else is the server's answer.
    if (res.status >= 500 || res.status === 429 || res.status === 408) throw new NetworkError(`Server busy (${res.status})`);
    if (!res.ok) throw new ApiError(res.status, json);
    return json as T;
  }

  /** Sends a photo. `file` is what the platform's FormData accepts (on the phone: {uri, name, type}). */
  async uploadAttachment(orgId: string, activityId: string, id: string, file: unknown, caption: string | null) {
    const token = await this.o.getToken();
    if (!token) throw new ApiError(401, { message: 'Not signed in' });
    const form = new FormData();
    form.append('id', id);
    if (caption) form.append('caption', caption);
    form.append('file', file as any);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.o.uploadTimeoutMs ?? 120_000);
    let res: Response;
    try {
      // No Content-Type: the platform adds the multipart boundary itself.
      res = await this.fetchFn(`${this.o.baseUrl}/organizations/${orgId}/activities/${activityId}/attachments`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: form,
        signal: ctrl.signal,
      });
    } catch (e) {
      throw new NetworkError('Could not reach the server', e);
    } finally {
      clearTimeout(timer);
    }
    const text = await res.text().catch(() => '');
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* not JSON */
    }
    if (res.status >= 500 || res.status === 429 || res.status === 408) throw new NetworkError(`Server busy (${res.status})`);
    if (!res.ok) throw new ApiError(res.status, json);
    return json as { id: string };
  }

  organizations() {
    return this.request<Organization[]>('GET', '/organizations');
  }

  push(orgId: string, deviceId: string, ops: Op[]) {
    return this.request<{ results: PushResult[] }>('POST', `/organizations/${orgId}/sync/push`, { deviceId, ops });
  }

  pull(orgId: string, entity: Entity, cursor: string | null, limit = 500) {
    const q = new URLSearchParams({ limit: String(limit) });
    if (cursor) q.set('cursor', cursor);
    return this.request<PullPage>('GET', `/organizations/${orgId}/sync/pull/${entity}?${q}`);
  }
}
