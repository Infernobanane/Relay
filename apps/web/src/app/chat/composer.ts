import {
  Component,
  inject,
  signal,
  input,
  output,
  viewChild,
  type ElementRef,
  effect,
  untracked,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LucidePaperclip, LucideArrowUp, LucideX } from '@lucide/angular';
import { attachment, id, type Entry, type Channel } from '../../../../../libs/contracts/relay';
import { Dropdown } from '../shared/dropdown';
import { Workspace } from '../shared/workspace';
import { ChannelFeed } from './channel-feed';
import * as z from 'zod/v4';

@Component({
  selector: 'relay-composer',
  imports: [Dropdown, FormsModule, LucidePaperclip, LucideArrowUp, LucideX],
  template: `
    <form (ngSubmit)="send()" (dragover)="$event.preventDefault()" (drop)="drop($event)">
      @if (edit(); as item) {
        <div class="between small">
          Änderung für Revision {{ item.revision
          }}<button class="icon" type="button" aria-label="Änderung abbrechen" (click)="cancel()">
            <svg lucideX />
          </button>
        </div>
      }
      @if (files().length) {
        <div class="flex flex-wrap gap-2">
          @for (file of files(); track $index) {
            <button type="button" [disabled]="busy()" class="secondary" (click)="remove($index)">
              {{ file.name }}<svg lucideX />
            </button>
          }
        </div>
      }
      <textarea
        #field
        rows="2"
        name="body"
        aria-label="Beitrag"
        maxlength="10000"
        [disabled]="busy()"
        [placeholder]="placeholder()"
        [(ngModel)]="body"
        (paste)="paste($event)"
        (keydown.enter)="enter($event)"
      ></textarea>
      <div class="between">
        <div class="inline-row">
          <input
            hidden
            #picker
            type="file"
            multiple
            accept="image/png,image/jpeg,image/webp,video/mp4,video/webm"
            (change)="add(picker.files); picker.value = ''"
          />
          <button
            class="icon"
            type="button"
            aria-label="Datei anhängen"
            title="Bis zu 6 Dateien mit je 64 MiB"
            [disabled]="busy()"
            (click)="picker.click()"
          >
            <svg lucidePaperclip />
          </button>
          @if (!edit()) {
            <relay-dropdown
              label="Beitragsart"
              [compact]="true"
              [items]="modes"
              [value]="mode"
              [disabled]="busy()"
              (changed)="mode = $event"
            />
          }
        </div>
        <button
          class="primary icon"
          aria-label="Senden"
          [disabled]="
            busy() || (!body.trim() && !files().length) || (!!direct() && !!feed.desktop()?.turn)
          "
        >
          <svg lucideArrowUp />
        </button>
      </div>
    </form>
  `,
  styles: `
    :host {
      display: block;
      padding: 0.6rem clamp(0.8rem, 2.5vw, 2rem) 1.25rem;
    }
    form {
      padding: 0.6rem 0.75rem;
      background: var(--surface);
      border: 1px solid var(--stroke);
      border-radius: 1rem;
    }
    textarea {
      resize: none;
      background: none;
      border: 0;
      padding: 0.3rem 0.45rem;
      font-size: 0.95rem;
      outline-offset: 0;
    }
    button.primary {
      color: var(--ink);
      background: var(--cta);
    }
  `,
})
export class Composer {
  readonly channel = input.required<Channel>();
  readonly edit = input<Entry>();
  readonly finish = output<void>();
  private readonly ws = inject(Workspace);
  private readonly feed = inject(ChannelFeed);
  protected readonly files = signal<File[]>([]);
  protected readonly busy = signal(false);
  protected readonly modes = [
    { id: 'chat', name: 'Nachricht' },
    { id: 'task', name: 'Auftrag' },
    { id: 'knowledge', name: 'Wissen' },
  ] as const;
  protected mode: 'task' | 'knowledge' | 'chat' = 'chat';
  protected body = '';
  private readonly field = viewChild.required<ElementRef<HTMLTextAreaElement>>('field');
  private attempt?: { body: string; id: string };
  constructor() {
    effect(() => {
      const item = this.edit();
      if (item) {
        this.body =
          untracked(this.feed.messages).find(
            (m) => m.entryId === item.id && m.revision === item.revision,
          )?.body ?? '';
        this.field().nativeElement.focus();
      }
    });
  }
  protected cancel() {
    this.body = '';
    this.finish.emit();
  }
  protected placeholder() {
    return this.edit()
      ? 'Neuen Stand beschreiben …'
      : this.mode === 'task'
        ? 'Auftrag beschreiben …'
        : this.mode === 'knowledge'
          ? 'Entscheidung vorschlagen …'
          : this.direct()
            ? 'ChatGPT in #' + this.channel().name + ' fragen …'
            : 'Nachricht an #' + this.channel().name + ' …';
  }
  protected direct() {
    const device = this.feed.desktop();
    return device?.control &&
      this.feed.respond() &&
      !this.edit() &&
      !this.files().length &&
      this.mode === 'chat'
      ? device.id
      : undefined;
  }
  protected drop(event: DragEvent) {
    event.preventDefault();
    this.add(event.dataTransfer?.files);
  }
  protected paste(event: ClipboardEvent) {
    if (event.clipboardData?.files.length) {
      event.preventDefault();
      this.add(event.clipboardData.files);
    }
  }
  protected add(items?: FileList | null) {
    if (!items || this.busy()) return;
    const all = [...this.files(), ...Array.from(items)];
    if (all.length > 6 || all.some((f) => f.size > 64 * 1024 * 1024))
      this.ws.error.set('Bis zu sechs Dateien mit je 64 MiB sind möglich.');
    else this.files.set(all);
  }
  protected remove(index: number) {
    this.files.update((files) => files.filter((_, i) => i !== index));
  }
  protected enter(event: Event) {
    if (event instanceof KeyboardEvent && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void this.send();
    }
  }
  protected async send() {
    if (this.busy()) return;
    const command = this.body.startsWith('/auftrag ');
    const body = (command ? this.body.slice(9) : this.body).trim();
    const edit = this.edit();
    const kind = edit?.kind ?? (command ? 'task' : this.mode === 'chat' ? undefined : this.mode);
    if (!body && (kind || !this.files().length)) {
      this.ws.error.set('Bitte gib einen Text ein.');
      return;
    }
    const desktopId = kind ? undefined : this.direct();
    if (desktopId && this.feed.desktop()?.turn) {
      this.ws.error.set('ChatGPT arbeitet noch. Warte auf die Antwort oder stoppe die Anfrage.');
      return;
    }
    this.busy.set(true);
    const path = 'channels/' + this.channel().id;
    const fingerprint = JSON.stringify([
      body,
      desktopId,
      kind,
      edit?.id,
      edit?.revision,
      this.files().map((f) => [f.name, f.lastModified, f.size]),
    ]);
    if (this.attempt?.body !== fingerprint)
      this.attempt = { body: fingerprint, id: crypto.randomUUID() };
    const clientMessageId = this.attempt.id;
    await this.ws.attempt(async () => {
      const files: string[] = [];
      for (const file of this.files()) {
        const result = await this.ws.api.request(
          path + '/uploads?name=' + encodeURIComponent(file.name),
          attachment,
          file,
        );
        files.push(result.id);
      }
      await this.ws.api.request(path + '/messages', z.object({ id }), {
        body,
        files,
        desktopId,
        clientMessageId,
        kind,
        entryId: edit?.id,
        revision: edit?.revision,
      });
      this.body = '';
      this.files.set([]);
      this.attempt = undefined;
      this.mode = 'chat';
      this.finish.emit();
      await this.feed.refresh();
    });
    this.busy.set(false);
  }
}
