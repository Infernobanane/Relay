import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { LucideCamera, LucideMail, LucideKeyRound } from '@lucide/angular';
import { avatarLimit } from '../../../../../libs/contracts/relay';
import { Avatar } from '../shared/avatar';
import { accessProblem, failure } from '../shared/api';
import { Workspace } from '../shared/workspace';

type Edit = 'email' | 'password';

@Component({
  selector: 'relay-account',
  imports: [FormsModule, Avatar, LucideCamera, LucideMail, LucideKeyRound],
  templateUrl: './account.html',
  styleUrl: './account.css',
})
export class Account {
  protected readonly ws = inject(Workspace);
  protected readonly editing = signal<Edit | null>(null);
  protected readonly busy = signal(false);
  protected readonly error = signal('');
  protected readonly saved = signal('');
  protected name = this.ws.person()!.name;
  protected email = '';
  protected current = '';
  protected password = '';
  protected confirmation = '';

  protected edit(field: Edit | null) {
    this.editing.set(field);
    this.current = this.password = this.confirmation = '';
    this.email = this.ws.person()!.email;
    this.error.set('');
    this.saved.set('');
  }

  protected async save(
    path: 'name' | 'security' | 'avatar',
    body: unknown,
    message: string,
    method = 'POST',
  ) {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    this.saved.set('');
    try {
      await this.ws.api.action('account/' + path, body, method);
      if (path === 'security') this.edit(null);
      if (path === 'name') this.name = this.name.trim();
      this.saved.set(message);
      await this.ws.load();
    } catch (error) {
      if (error instanceof HttpErrorResponse) {
        if (error.status === 401) {
          await this.ws.load();
          return;
        }
        if (path === 'security' && error.status === 403 && !accessProblem(error))
          return this.error.set('Das aktuelle Passwort stimmt nicht.');
        if (path === 'security' && error.status === 409)
          return this.error.set('Diese E-Mail-Adresse ist bereits vergeben.');
        if (path === 'avatar' && [413, 415].includes(error.status))
          return this.error.set('Wähle ein gültiges PNG-, JPEG- oder WebP-Bild bis 2 MB.');
      }
      this.error.set(failure(error));
    } finally {
      this.busy.set(false);
    }
  }
  protected photo(file?: File) {
    if (!file) return;
    if (file.size > avatarLimit || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      this.saved.set('');
      this.error.set('Wähle ein PNG-, JPEG- oder WebP-Bild bis 2 MB.');
      return;
    }
    void this.save('avatar', file, 'Profilbild gespeichert.');
  }
  protected security() {
    const email = this.editing() === 'email';
    if (!email && this.password !== this.confirmation)
      return this.error.set('Die neuen Passwörter stimmen nicht überein.');
    return this.save(
      'security',
      {
        currentPassword: this.current,
        ...(email ? { email: this.email.trim() } : { newPassword: this.password }),
      },
      email ? 'E-Mail-Adresse geändert.' : 'Passwort geändert.',
    );
  }
}
