import { appPath } from '../shared/path';
import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { DatePipe } from '@angular/common';
import { BrnButton } from '@spartan-ng/brain/button';
import {
  LucideArrowRight,
  LucideEye,
  LucideEyeOff,
  LucideLockKeyhole,
  LucideMail,
  LucideUserRound,
  LucideKeyRound,
  LucideBuildingComplex,
  LucideShieldCheck,
} from '@lucide/angular';
import * as z from 'zod/v4';
import { preview, id } from '../../../../../libs/contracts/relay';
import { Workspace, roles } from '../shared/workspace';
import { failure, accessProblem } from '../shared/api';
import { Landscape } from './landscape';

@Component({
  selector: 'relay-access',
  templateUrl: './access.html',
  styleUrl: './access.css',
  imports: [
    Landscape,
    DatePipe,
    FormsModule,
    BrnButton,
    LucideArrowRight,
    LucideEye,
    LucideEyeOff,
    LucideLockKeyhole,
    LucideMail,
    LucideUserRound,
    LucideKeyRound,
    LucideBuildingComplex,
    LucideShieldCheck,
  ],
})
export class Access {
  protected readonly workspace = inject(Workspace);
  private readonly router = inject(Router);
  protected readonly setup = appPath() === '/setup';
  protected readonly invite = appPath() === '/invite';
  protected readonly details = signal<z.infer<typeof preview> | undefined>(undefined);
  protected readonly invalid = signal(false);
  protected readonly error = signal('');
  protected readonly busy = signal(false);
  protected readonly show = signal(false);
  protected readonly showToken = signal(false);
  protected readonly publicUrl = document.baseURI.replace(/\/$/, '');
  protected readonly routing = this.workspace.state()!.routing;
  protected readonly bind = this.setup && this.routing.canBind && location.protocol === 'https:';
  protected readonly mismatch = !this.bind && !this.routing.origins.includes(location.origin);
  protected readonly roles = roles;
  protected instance = '';
  protected email = '';
  protected password = '';
  protected name = '';
  protected token = this.invite ? location.hash.slice(1) : '';
  constructor() {
    if (this.invite && !this.mismatch)
      void this.workspace.api
        .request('invitations/preview', preview, { token: this.token })
        .then((info) => {
          this.email = info.email;
          this.details.set(info);
        })
        .catch((e: unknown) => {
          this.error.set(accessProblem(e) ?? '');
          this.invalid.set(true);
        });
  }
  protected async submit() {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    const api = this.workspace.api;
    let projectId: string | undefined;
    const accept = async (data: object) => {
      projectId = (await api.request('invitations/accept', z.object({ projectId: id }), data)).projectId;
    };
    const login = () => api.action('auth/sign-in/email', { email: this.email, password: this.password });
    try {
      if (this.setup) {
        await api.action('setup', {
          instance: this.instance,
          name: this.name,
          email: this.email,
          password: this.password,
          token: this.token.trim(),
          bindOrigin: this.bind ? location.origin : undefined,
        });
        await login();
        if (this.bind) {
          // Load the newly pinned origin's CSP before opening the live socket.
          location.replace(document.baseURI);
          return;
        }
      } else if (this.invite) {
        if (this.details()?.existing) {
          if (!this.workspace.person()) await login();
          await accept({ token: this.token });
        } else {
          await accept({ token: this.token, name: this.name, password: this.password });
          await login();
        }
        await this.router.navigateByUrl('/', { replaceUrl: true });
      } else await login();
      await this.workspace.load(projectId);
    } catch (error) {
      this.error.set(
        accessProblem(error) ??
          (this.setup
            ? 'Einrichtung fehlgeschlagen. Prüfe den Code und deine Angaben.'
            : this.invite
              ? 'Einladung oder Anmeldung ungültig. Bitte prüfe deine Angaben.'
              : 'Anmeldung fehlgeschlagen. ' + failure(error)),
      );
    } finally {
      this.busy.set(false);
    }
  }
}
