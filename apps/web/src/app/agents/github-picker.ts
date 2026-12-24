import { Component, computed, inject, input, output, signal } from '@angular/core';
import { LucideGitBranch } from '@lucide/angular';
import {
  githubStatus,
  fileSelection,
  type Binding,
  type FileSelection,
  type FileRange,
} from '../../../../../libs/contracts/github';
import { Workspace } from '../shared/workspace';
import { failure } from '../shared/api';

@Component({
  selector: 'relay-github-picker',
  imports: [LucideGitBranch],
  templateUrl: './github-picker.html',
  styles: [
    `
      :host {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: 0.65rem;
      }
      .between {
        margin: 0;
      }
      .entry {
        display: grid;
        gap: 0.45rem;
        min-width: 0;
        overflow-wrap: anywhere;
      }
      .entry input[type='checkbox'] {
        flex-shrink: 0;
      }
      .pick {
        justify-content: flex-start;
        color: var(--accent);
        padding-inline: 0;
      }
      .range {
        padding-left: 1.75rem;
      }
    `,
  ],
})
export class GithubPicker {
  private readonly ws = inject(Workspace);
  readonly channelId = input.required<string>();
  readonly disabled = input.required<boolean>();
  readonly remaining = input.required<number>();
  readonly external = input.required<boolean>();
  // null invalidates the displayed preview while the user is editing.
  readonly selection = output<FileSelection | null | undefined>();
  protected readonly busy = signal(false);
  protected readonly items = signal<Binding[] | undefined>(undefined);
  protected readonly error = signal('');
  protected readonly current = signal<Binding | undefined>(undefined);
  protected readonly files = signal<FileRange[]>([]);
  protected readonly candidate = computed(() => {
    const binding = this.current();
    if (!binding || (!binding.external && this.external()) || this.files().length > this.remaining())
      return;
    return fileSelection.safeParse({
      bindingId: binding.id,
      version: binding.version,
      files: this.files(),
    }).data;
  });
  protected async open() {
    this.busy.set(true);
    this.error.set('');
    try {
      const info = await this.ws.api.request('channels/' + this.channelId() + '/github', githubStatus);
      this.items.set(info.bindings);
      this.current.set(info.bindings[0]);
      if (!info.bindings.length)
        this.error.set(
          info.unavailable.length
            ? 'GitHub ist derzeit nicht erreichbar.'
            : 'Für diesen Kanal sind keine GitHub-Dateien verfügbar.',
        );
    } catch (e) {
      this.error.set(failure(e));
    } finally {
      this.busy.set(false);
    }
  }
  protected clear(id?: string) {
    this.files.set([]);
    this.current.set(this.items()?.find((item) => item.id === id));
    if (!id) {
      this.items.set(undefined);
      this.error.set('');
    }
    this.selection.emit(undefined);
  }
  protected chosen(path: string) {
    return this.files().find((file) => file.path === path);
  }
  protected toggle(path: string, add: boolean) {
    this.files.update((files) =>
      add ? [...files, { path, from: 1, to: 1 }] : files.filter((f) => f.path !== path),
    );
    this.selection.emit(this.files().length ? null : undefined);
  }
  protected update(path: string, key: 'from' | 'to', value: number) {
    this.files.update((files) => files.map((f) => (f.path === path ? { ...f, [key]: value } : f)));
    this.selection.emit(null);
  }
}
