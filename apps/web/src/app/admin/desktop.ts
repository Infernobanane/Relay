import { Component, DestroyRef, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { LucideMonitor } from '@lucide/angular';
import * as z from 'zod/v4';
import { desktopConfig } from '../../../../../libs/contracts/desktop';
import { Workspace } from '../shared/workspace';
import { failure } from '../shared/api';
import { Dropdown } from '../shared/dropdown';

@Component({
  selector: 'relay-desktop',
  imports: [FormsModule, RouterLink, LucideMonitor, Dropdown],
  styleUrls: ['./source-settings.css', './desktop.css'],
  templateUrl: './desktop.html',
})
export class DesktopSettings {
  protected readonly ws = inject(Workspace);
  private readonly life = inject(DestroyRef);
  private readonly path = 'channels/' + this.ws.selected()!.id + '/desktop';
  protected readonly data = signal<z.infer<typeof desktopConfig> | null>(null);
  protected readonly busy = signal(false);
  protected readonly code = signal('');
  protected readonly error = signal('');
  protected readonly message = signal('');
  protected readonly enabled = signal<string[]>([]);
  protected model = '';
  protected instructions = '';
  protected confirmed = false;
  protected confirm: 'reset' | 'revoke' | '' = '';
  private timer?: number;
  private until = 0;
  constructor() {
    void this.load();
    this.life.onDestroy(() => window.clearTimeout(this.timer));
  }
  protected toggle(id: string) {
    this.confirmed = false;
    this.enabled.update((ids) => (ids.includes(id) ? ids.filter((i) => i !== id) : [...ids, id]));
  }
  protected async load(action?: 'configure' | 'reset' | 'revoke' | 'pair', background = false) {
    if (this.busy()) return;
    window.clearTimeout(this.timer);
    if (!background) this.busy.set(true);
    this.error.set('');
    if (!background) this.message.set('');
    try {
      if (action === 'pair') {
        const result = await this.ws.api.request(this.path, z.object({ code: z.string() }), {
          type: 'pair',
        });
        this.code.set(result.code);
        this.until = Date.now() + 600000;
      } else if (action) {
        const id = this.data()?.device?.id;
        await this.ws.api.action(
          this.path,
          action === 'configure'
            ? {
                type: action,
                id,
                model: this.model,
                enabled: this.enabled(),
                instructions: this.instructions,
                confirm: this.confirmed,
              }
            : { type: action, id },
        );
        this.message.set(
          action === 'configure'
            ? 'ChatGPT ist für diesen Kanal eingerichtet.'
            : action === 'reset'
              ? 'Neue Unterhaltung begonnen.'
              : 'Gerät getrennt.',
        );
      }
      const data = await this.ws.api.request(this.path, desktopConfig);
      if (this.life.destroyed) return;
      this.data.set(data);
      const d = data.device;
      if (d || this.until <= Date.now()) this.code.set('');
      this.confirmed = false;
      this.confirm = '';
      this.enabled.set(d?.enabled ?? []);
      this.model = d?.model ?? d?.models[0]?.id ?? '';
      this.instructions = d?.instructions ?? '';
    } catch (error) {
      this.error.set(failure(error));
    } finally {
      if (!this.life.destroyed && this.code() && this.until > Date.now())
        this.timer = window.setTimeout(() => void this.load(undefined, true), 3000);
      this.busy.set(false);
    }
  }
}
