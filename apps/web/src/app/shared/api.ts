import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import * as z from 'zod/v4';
import { ok } from '../../../../../libs/contracts/relay';

@Injectable({ providedIn: 'root' })
export class Api {
  private readonly http = inject(HttpClient);
  async request<T>(
    path: string,
    schema: z.ZodType<T>,
    body?: unknown,
    method = body === undefined ? 'GET' : 'POST',
    headers?: Record<string, string>,
  ) {
    const url = path.startsWith('auth/') ? '/api/' + path : '/api/v1/' + path;
    const result = await firstValueFrom(this.http.request<unknown>(method, url, { body, headers }));
    return schema.parse(result);
  }
  action(path: string, body: unknown = {}, method = 'POST') {
    return this.request(path, ok, body, method);
  }
}
export function failure(error: unknown) {
  if (error instanceof HttpErrorResponse) {
    const payload = z.object({ message: z.string() }).safeParse(error.error);
    if (payload.success) return payload.data.message;
  }
  return 'Verbindung fehlgeschlagen. Bitte versuche es erneut.';
}
