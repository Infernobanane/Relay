import { Component, computed, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { LucideServer, LucideRefreshCw, LucideShieldCheck } from '@lucide/angular';
import * as z from 'zod/v4';
import {
  chatGrantRequest,
  chatName,
  chatScopes,
  pendingLink,
  clientsStatus,
  grantRequest,
  type ClientsStatus,
} from '../../../../../libs/contracts/clients';
import { money, units } from '../../../../../libs/contracts/billing';
import { catalog } from '../../../../../libs/contracts/providers';
import { Workspace } from '../shared/workspace';
import { failure } from '../shared/api';

@Component({
  selector: 'relay-client-settings',
  imports: [FormsModule, DatePipe, LucideServer, LucideShieldCheck, LucideRefreshCw],
  templateUrl: './clients.html',
  styleUrls: ['./source-settings.css', './clients.css'],
})
export class ClientSettings {
  protected readonly ws = inject(Workspace);
  private readonly url = 'channels/' + this.ws.selected()!.id + '/mcp-clients';
  protected readonly data = signal<ClientsStatus | undefined>(undefined);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly confirm = signal('');
  protected readonly catalog = catalog;
  protected readonly money = money;
  protected readonly selected = signal('');
  protected readonly profile = computed(
    () => this.ws.activeAgents().find((a) => a.id === this.selected()) ?? this.ws.activeAgents()[0],
  );
  private readonly ticket = new URLSearchParams(location.search).get('connect');
  protected readonly pending = signal<z.infer<typeof pendingLink> | undefined>(undefined);
  protected readonly canInvoke = computed(
    () =>
      !this.pending() ||
      (this.pending()?.scopes.includes('agents:invoke') &&
        this.pending()?.scopes.includes('results:read')),
  );
  protected readonly chatMode = signal(false);
  protected readonly supportsChat = computed(
    () => !this.pending() || chatScopes.every((s) => this.pending()?.scopes.includes(s)),
  );
  protected displayName = '';
  protected pickMode(chat: boolean) {
    this.reset();
    this.chatMode.set(chat);
    this.dailyLimit = chat ? 20 : 5;
    this.error.set('');
  }
  protected clientId = '';
  protected subject = '';
  protected invoke = false;
  protected dailyLimit = 5;
  protected budget = '0';
  protected perCall = '0';
  protected checked = false;
  constructor() {
    void this.load();
  }
  protected pick(id: string) {
    const channel = this.ws.channels().find((c) => c.id === id);
    if (channel) this.ws.pick(channel);
  }
  protected reset() {
    this.checked = false;
    this.invoke = false;
    this.budget = '0';
    this.perCall = '0';
    this.dailyLimit = 5;
  }
  protected async load() {
    this.busy.set(true);
    this.error.set('');
    this.confirm.set('');
    this.reset();
    try {
      this.data.set(await this.ws.api.request(this.url, clientsStatus));
      if (this.ticket && this.data()?.server?.builtin && this.ws.person()?.owner) {
        const info = await this.ws.api.request(
          this.url + '/connect/' + z.uuid().parse(this.ticket),
          pendingLink,
        );
        this.pending.set(info);
        this.pickMode(this.supportsChat());
        this.displayName = chatName.safeParse(info.name).success ? info.name : '';
        this.clientId = info.clientId;
        this.subject = info.subject;
      }
    } catch (e) {
      this.error.set(failure(e));
      this.data.set(undefined);
    } finally {
      this.busy.set(false);
    }
  }
  private async change(path: string, body: object, verb = 'POST') {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      await this.ws.api.action(this.url + path, body, verb);
      this.clientId = '';
      this.subject = '';
      await this.load();
    } catch (e) {
      this.error.set(failure(e));
    } finally {
      this.busy.set(false);
    }
  }
  protected async save() {
    const agent = this.profile(),
      server = this.data()?.server;
    if (!this.checked || !server) return;
    if (this.chatMode()) {
      const grant = chatGrantRequest.safeParse({
        issuer: server.issuer,
        resource: server.resource,
        clientId: this.clientId.trim(),
        subject: this.subject.trim(),
        name: this.displayName,
        dailyLimit: this.dailyLimit,
        confirm: this.checked,
      });
      if (!grant.success) {
        this.error.set(
          'Prüfe Anzeigename, Client-ID, Subjekt und Tageslimit. Nutze maximal 32 Zeichen für den Namen.',
        );
        return;
      }
      if (server.builtin) await this.respond(grant.data, '/chat');
      else await this.change('/chat', grant.data);
      return;
    }
    if (!agent) return;
    const live = this.invoke && agent.connection.key !== 'simulation';
    const result = grantRequest.safeParse({
      issuer: server.issuer,
      resource: server.resource,
      clientId: this.clientId.trim(),
      subject: this.subject.trim(),
      profileId: agent.id,
      version: agent.version,
      invoke: this.invoke,
      dailyLimit: this.dailyLimit,
      budget: live ? this.budget.trim().replace(',', '.') : '0',
      perCall: live ? this.perCall.trim().replace(',', '.') : '0',
      confirm: this.checked,
    });
    if (!result.success) {
      this.error.set('Prüfe Client-ID, Subjekt, Tageslimit und Beträge.');
      return;
    }
    if (units(result.data.perCall) > units(result.data.budget)) {
      this.error.set('Das Limit pro Aufruf darf das Budget der Freigabe nicht übersteigen.');
      return;
    }
    if (server.builtin) await this.respond(result.data);
    else await this.change('', result.data);
  }
  protected async respond(body?: object, path = '') {
    if (!this.pending() || this.busy()) return;
    this.busy.set(true);
    try {
      const answer = await this.ws.api.request(
        body ? this.url + path : this.url + '/connect/' + this.ticket + '/deny',
        z.object({ redirect: z.url() }),
        body ? { ...body, connect: this.ticket } : {},
      );
      location.assign(answer.redirect);
    } catch (e) {
      this.error.set(failure(e));
    } finally {
      this.busy.set(false);
    }
  }
  protected removeChat(id: string) {
    return this.change('/chat/' + id, { revoke: true }, 'PATCH');
  }
  protected revoke(id: string) {
    return this.change('/' + id, { revoke: true }, 'PATCH');
  }
  protected review(r: ClientsStatus['pending'][number], approve: boolean) {
    return this.change(
      '/requests/' + r.id,
      approve
        ? {
            action: 'approve',
            confirm: true,
            confirmProvider: r.provider,
            priceId: r.priceId,
            maximum: r.maximum,
          }
        : { action: 'deny' },
    );
  }
}
