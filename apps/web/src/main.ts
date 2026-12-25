import { bootstrapApplication } from '@angular/platform-browser';
import { provideRouter, RouterOutlet, type Routes } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { Component } from '@angular/core';
import { Access } from './app/auth/access';
import { Appearance } from './app/shared/appearance';
import { Workspace } from './app/shared/workspace';
import { inject } from '@angular/core';

// Text fields can match :focus-visible even after a pointer click. Restore the
// ring as soon as the user navigates by keyboard, including inside dialogs.
document.addEventListener(
  'pointerdown',
  () => document.documentElement.classList.add('pointer-focus'),
  true,
);
document.addEventListener(
  'keydown',
  (event) => {
    if (
      event.key === 'Tab' ||
      event.key === 'Escape' ||
      !(event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement)
    )
      document.documentElement.classList.remove('pointer-focus');
  },
  true,
);

const room = () => import('./app/shell/room').then((m) => m.Room);
const routes: Routes = [
  ...['setup', 'login', 'invite'].map((path) => ({ path, component: Access })),
  ...[
    '',
    'settings',
    'settings/account',
    'settings/appearance',
    'settings/members',
    'settings/sessions',
    'settings/billing',
    'settings/github',
    'settings/ai',
    'settings/mcp',
    'settings/mcp-clients',
  ].map((path) => ({
    path,
    loadComponent: room,
  })),
  { path: '**', redirectTo: '' },
];
@Component({
  selector: 'relay-root',
  imports: [RouterOutlet, Appearance],
  template: `
    @if (workspace.state()) {
      <router-outlet />
    } @else if (workspace.error()) {
      <main class="center screen">
        <p role="alert">{{ workspace.error() }}</p>
        <button class="primary" (click)="workspace.load()">Erneut versuchen</button>
      </main>
    } @else {
      <p class="center screen" role="status">Relay wird geladen …</p>
    }
    @if (workspace.error() && workspace.state()) {
      <div role="alert" class="toast">
        {{ workspace.error()
        }}<button (click)="workspace.error.set('')" aria-label="Meldung schließen">×</button>
      </div>
    }
    <relay-appearance />
  `,
})
class App {
  protected readonly workspace = inject(Workspace);
  constructor() {
    void this.workspace.load();
  }
}
void bootstrapApplication(App, { providers: [provideRouter(routes), provideHttpClient()] });
