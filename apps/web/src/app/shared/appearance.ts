import { Component, signal, effect, inject, Injectable, input } from '@angular/core';
import { LucideSun, LucideMoon, LucideContrast } from '@lucide/angular';
import { Workspace } from './workspace';

@Injectable({ providedIn: 'root' })
class Theme {
  readonly frost = signal(localStorage.getItem('theme') === 'frost');
  readonly solid = signal(localStorage.getItem('solid') === 'true');
  constructor() {
    effect(() => {
      document.documentElement.dataset['theme'] = this.frost() ? 'frost' : 'graphit';
      document.documentElement.classList.toggle('solid', this.solid());
      localStorage.setItem('theme', this.frost() ? 'frost' : 'graphit');
      localStorage.setItem('solid', String(this.solid()));
    });
  }
  toggle() {
    this.frost.update((value) => !value);
  }
  label() {
    return this.frost() ? 'Graphit aktivieren' : 'Frost aktivieren';
  }
}
@Component({
  selector: 'relay-appearance',
  imports: [LucideSun, LucideMoon, LucideContrast],
  template: `
    @if (panel()) {
      <button class="row" (click)="theme.toggle()">
        @if (theme.frost()) {
          <svg lucideMoon />
        } @else {
          <svg lucideSun />
        }
        {{ theme.label() }}
      </button>
      <label class="row"
        ><svg lucideContrast />Transparenz reduzieren<input
          type="checkbox"
          [checked]="theme.solid()"
          (change)="theme.solid.set(!theme.solid())"
      /></label>
    } @else if (!workspace.person() || invite) {
      <button
        class="icon appearance"
        [attr.aria-label]="theme.label()"
        [title]="theme.label()"
        (click)="theme.toggle()"
      >
        @if (theme.frost()) {
          <svg lucideMoon />
        } @else {
          <svg lucideSun />
        }
      </button>
    }
  `,
})
export class Appearance {
  protected readonly workspace = inject(Workspace);
  readonly panel = input(false);
  protected get invite() {
    return location.pathname === '/invite';
  }
  protected readonly theme = inject(Theme);
}
