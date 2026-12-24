import { NgTemplateOutlet } from '@angular/common';
import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LucideGitBranch, LucideFileCode, LucideRefreshCw } from '@lucide/angular';
import { githubStatus, createBinding, type GithubStatus } from '../../../../../libs/contracts/github';
import { Workspace } from '../shared/workspace';
import { failure } from '../shared/api';

@Component({
  selector: 'relay-github-settings',
  imports: [NgTemplateOutlet, FormsModule, LucideGitBranch, LucideFileCode, LucideRefreshCw],
  templateUrl: './github.html',
  styleUrl: './source-settings.css',
})
export class GithubSettings {
  protected readonly ws = inject(Workspace);
  private readonly url = 'channels/' + this.ws.selected()!.id + '/github';
  protected readonly data = signal<GithubStatus | undefined>(undefined);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly confirm = signal('');
  protected repository = '';
  protected installationId: number | null = null;
  protected branch = 'main';
  protected paths = '';
  protected external = false;

  constructor() {
    void this.load();
  }
  protected pick(id: string) {
    const channel = this.ws.channels().find((c) => c.id === id);
    if (channel) this.ws.pick(channel);
  }
  protected async load() {
    this.busy.set(true);
    this.data.set(undefined);
    this.error.set('');
    this.confirm.set('');
    try {
      this.data.set(await this.ws.api.request(this.url, githubStatus));
    } catch (e) {
      this.error.set(failure(e));
    } finally {
      this.busy.set(false);
    }
  }
  protected async grant() {
    const values = createBinding.safeParse({
      installationId: this.installationId,
      repository: this.repository.trim(),
      branch: this.branch.trim(),
      paths: this.paths
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean),
      external: this.external,
    });
    if (!values.success) {
      this.error.set(
        'Prüfe Installations-ID, Repository und Branch. Gib bis zu 20 eindeutige Textdateien mit vollständigem Pfad an. Versteckte Dateien, Konfigurationsdateien und Platzhalter sind gesperrt.',
      );
      return;
    }
    this.busy.set(true);
    try {
      await this.ws.api.action(this.url, values.data);
      this.paths = '';
      this.repository = '';
      this.external = false;
      this.branch = 'main';
      await this.load();
    } catch (e) {
      this.error.set(failure(e));
    } finally {
      this.busy.set(false);
    }
  }
  protected async restrict(
    item: { id: string; version: number },
    paths: string[] = [],
    external = false,
  ) {
    this.busy.set(true);
    try {
      await this.ws.api.action(
        this.url + '/' + item.id,
        { version: item.version, paths, external },
        'PATCH',
      );
      await this.load();
    } catch (e) {
      this.error.set(failure(e));
    } finally {
      this.busy.set(false);
    }
  }
  protected remove(paths: string[], path: string) {
    return paths.filter((p) => p !== path);
  }
}
