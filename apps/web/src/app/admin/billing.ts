import { RouterLink } from '@angular/router';
import { Component, inject, signal, viewChild, type ElementRef, type OnInit } from '@angular/core';
import { DatePipe, NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { LucideRefreshCw, LucideX, LucidePencil } from '@lucide/angular';
import { Dropdown } from '../shared/dropdown';
import { Workspace } from '../shared/workspace';
import { failure } from '../shared/api';
import {
  money,
  decimal,
  units,
  usage,
  type Book,
  type Usage,
  type Balance,
  type BudgetEdit,
} from '../../../../../libs/contracts/billing';
import {
  catalog,
  liveProvider,
  providerStatus,
  openAiModels,
  type LiveProvider,
} from '../../../../../libs/contracts/providers';
import type { z } from 'zod/v4';
type Call = Usage['calls'][number];
type Scope = BudgetEdit['scope'];
@Component({
  selector: 'relay-billing',
  imports: [
    Dropdown,
    RouterLink,
    DatePipe,
    NgTemplateOutlet,
    FormsModule,
    LucideRefreshCw,
    LucideX,
    LucidePencil,
  ],
  templateUrl: './billing.html',
  styleUrl: './billing.css',
})
export class Billing implements OnInit {
  protected readonly ws = inject(Workspace);
  protected readonly report = signal<Usage | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  protected readonly money = money;
  protected readonly catalog = catalog;
  protected readonly providers = liveProvider.options;
  protected provider: LiveProvider = 'openai';
  protected openaiModel: string = catalog.openai.model;
  private readonly discovered = signal<string[]>([]);
  protected get modelChoices() {
    const models = this.connection()?.models ?? [];
    return [...new Set([catalog.openai.model, ...models, ...this.discovered()])].map((id) => ({
      id,
      name: id,
    }));
  }
  protected async discoverModels() {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      this.discovered.set(await this.ws.api.request('integrations/openai/models', openAiModels, {}));
    } catch (error) {
      this.error.set(failure(error));
    } finally {
      this.busy.set(false);
    }
  }
  protected get current() {
    return this.provider === 'openai'
      ? { ...catalog.openai, model: this.openaiModel }
      : catalog[this.provider];
  }
  protected readonly connection = signal<z.infer<typeof providerStatus> | null>(null);
  protected cached = '';
  protected readonly labels = {
    held: 'Reserviert',
    unknown: 'Ungeklärt',
    settled: 'Gebucht',
    released: 'Freigegeben',
  };
  protected book: Book = 'simulation';
  protected month = new Date().toISOString().slice(0, 7);
  protected channel = '';
  protected title = '';
  protected mode: Scope | 'grant' | 'price' | 'adjust' | 'resume' = 'project';
  protected entryId?: string;
  protected first = '';
  protected second = '';
  protected reason = '';
  protected expiry = '';
  protected selected?: Call;
  private requestId = '';
  private readonly base = 'projects/' + this.ws.active()?.id;
  ngOnInit() {
    const requested = liveProvider.safeParse(new URLSearchParams(location.search).get('provider'));
    if (requested.success) {
      this.provider = requested.data;
      this.book = 'live';
    }
    this.channel = this.ws.selected()?.id ?? '';
    void this.load();
  }
  protected async load() {
    if (!this.channel) return;
    this.busy.set(true);
    this.error.set('');
    this.report.set(null);
    this.connection.set(null);
    const query = new URLSearchParams({ channelId: this.channel, book: this.book, month: this.month });
    try {
      if (this.book === 'live') {
        query.set('provider', this.provider);
        if (this.provider === 'openai') query.set('openaiModel', this.openaiModel);
        if (this.ws.lead())
          this.connection.set(
            await this.ws.api.request(this.base + '/providers/' + this.provider, providerStatus),
          );
      }
      this.report.set(await this.ws.api.request(this.base + '/usage?' + query.toString(), usage));
      void this.ws.checkBilling();
    } catch (error) {
      this.error.set(failure(error));
    } finally {
      this.busy.set(false);
    }
  }
  protected percentage(row: Balance) {
    const limit = units(row.limit ?? '0');
    if (!limit) return 0;
    return Math.min(100, Number(((units(row.spent) + units(row.reserved)) * 100n) / limit));
  }
  private field(amount: string | null) {
    return amount === null ? '' : decimal(units(amount)).replace('.', ',');
  }
  protected edit(scope: Scope, title: string, row: Balance, id?: string) {
    this.entryId = id;
    this.first = this.field(row.limit);
    this.second = this.field(row.perCall);
    this.open(scope, title);
  }
  protected changePrice(data: Usage) {
    const live = data.book === 'live';
    this.first = this.field(data.price?.inputRate ?? (live ? null : '2'));
    this.second = this.field(data.price?.outputRate ?? (live ? null : '8'));
    this.cached = this.field(data.price?.cachedRate ?? null);
    this.expiry = (data.price?.validUntil ?? new Date(Date.now() + 90 * 86400000).toISOString()).slice(
      0,
      10,
    );
    this.open('price', live ? this.current.name + '-Tarif festlegen' : 'Testtarif ändern');
  }
  protected adjust(call: Call) {
    this.selected = call;
    this.reason = '';
    this.first = '';
    this.requestId = crypto.randomUUID();
    this.open('adjust', call.state === 'unknown' ? 'Endbetrag bestätigen' : 'Nachbelastung buchen');
  }
  protected open(mode: typeof this.mode, title: string) {
    this.mode = mode;
    this.title = title;
    this.error.set('');
    this.dialog().nativeElement.showModal();
  }
  protected async save() {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    const number = (s: string) => s.trim().replace(',', '.');
    const first = number(this.first),
      second = number(this.second);
    try {
      switch (this.mode) {
        case 'grant':
          await this.ws.api.action(
            this.base + '/providers/' + this.provider,
            { enabled: !this.connection()?.enabled },
            'PATCH',
          );
          await this.ws.refreshAgents();
          break;
        case 'price':
          await this.ws.api.action(
            this.book === 'live' ? 'billing/providers/' + this.provider : 'billing/simulation',
            {
              ...(this.book === 'live'
                ? {
                    cachedRate: number(this.cached),
                    projectId: this.ws.active()?.id,
                    ...(this.provider === 'openai' ? { openaiModel: this.openaiModel } : {}),
                  }
                : {}),
              inputRate: first,
              outputRate: second,
              validUntil: new Date(this.expiry + 'T23:59:59Z').toISOString(),
            },
            'PATCH',
          );
          break;
        case 'adjust':
          await this.ws.api.action('billing/reconcile', {
            jobId: this.selected?.jobId,
            requestId: this.requestId,
            kind: this.selected?.state === 'unknown' ? 'resolve' : 'surcharge',
            amount: first,
            reason: this.reason,
          });
          break;
        case 'resume':
          await this.ws.api.action('billing/resume', { book: this.book, confirm: true }, 'PATCH');
          break;
        default:
          await this.ws.api.action(
            this.base + '/budgets',
            {
              scope: this.mode,
              entryId: this.entryId,
              month: this.month,
              book: this.book,
              limit: first || null,
              perCall: second || null,
            },
            'PATCH',
          );
      }
      this.dialog().nativeElement.close();
      await this.load();
    } catch (error) {
      this.error.set(failure(error));
    } finally {
      this.busy.set(false);
    }
  }
}
