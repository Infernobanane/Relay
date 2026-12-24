import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import * as z from 'zod/v4';
import { credentialPath, challenge, sealCredentials } from '../../../../../libs/contracts/credentials';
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
  ): Promise<T> {
    const url = path.startsWith('auth/') ? 'api/' + path : 'api/v1/' + path;
    const purpose = credentialPath.safeParse(path);
    if (purpose.success) {
      if (!globalThis.crypto?.subtle) throw new Error('SECURE_CONTEXT');
      const ticket = await this.request('identity/challenge', challenge);
      body = await sealCredentials(ticket, purpose.data, body);
    }
    const result = await firstValueFrom(this.http.request<unknown>(method, url, { body, headers }));
    return schema.parse(result);
  }
  action(path: string, body: unknown = {}, method = 'POST') {
    return this.request(path, ok, body, method);
  }
}
export function accessProblem(error: unknown) {
  if (error instanceof Error && error.message === 'SECURE_CONTEXT')
    return 'Zum Schutz deiner Zugangsdaten benötigt Relay HTTPS oder eine lokale Adresse auf localhost.';
  if (error instanceof HttpErrorResponse) {
    if (error.headers.get('Content-Type')?.includes('text/html') || error.redirected)
      return 'Der vorgeschaltete Dienst hat keine API-Antwort geliefert. Lade die Seite neu und melde dich bei Bedarf erneut am Zugangsschutz an.';
    if (error.status === 0)
      return 'Relay ist nicht erreichbar. Prüfe die Verbindung und lade die Seite neu, falls die Anmeldung am Zugangsschutz abgelaufen ist.';
    const payload = z
      .object({ code: z.literal('ORIGIN_MISMATCH'), message: z.string() })
      .safeParse(error.error);
    if (payload.success) return payload.data.message;
  }
  return null;
}
export function failure(error: unknown) {
  const hint = accessProblem(error);
  if (hint) return hint;
  if (error instanceof HttpErrorResponse) {
    const payload = z.object({ message: z.string() }).safeParse(error.error);
    if (payload.success) return payload.data.message;
  }
  return 'Verbindung fehlgeschlagen. Bitte versuche es erneut.';
}
