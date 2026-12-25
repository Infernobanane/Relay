import { hex, palette } from './accent';
import { appPath } from './path';
import { Component, signal, effect, inject, Injectable, input } from '@angular/core';
import { LucideSun, LucideMoon, LucideContrast, LucideCheck } from '@lucide/angular';
import { Workspace } from './workspace';

@Injectable({ providedIn: 'root' })
class Theme {
  readonly frost = signal(localStorage.getItem('theme') === 'frost');
  readonly solid = signal(localStorage.getItem('solid') === 'true');
  readonly accent = signal(localStorage.getItem('accent') ?? '');
  constructor() {
    effect(() => {
      const root = document.documentElement;
      const color = this.accent();
      if (hex.test(color)) {
        for (const [key, value] of Object.entries(palette(color, this.frost())))
          root.style.setProperty('--' + key, value);
        localStorage.setItem('accent', color);
      } else {
        for (const key of ['accent', 'focus', 'cta', 'tint', 'ink'])
          root.style.removeProperty('--' + key);
        localStorage.removeItem('accent');
      }
    });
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
  imports: [LucideSun, LucideMoon, LucideContrast, LucideCheck],
  styleUrl: './appearance.css',
  template: `
    @if (panel()) {
      <section>
        <h2>Design</h2>
        <div class="themes">
          @for (design of ['Graphit', 'Frost']; track design; let light = $last) {
            <button
              type="button"
              class="design"
              [class.frost]="light"
              [attr.aria-label]="design + ' aktivieren'"
              [attr.aria-pressed]="theme.frost() === light"
              (click)="theme.frost.set(light)"
            >
              <span class="sample" aria-hidden="true"><i></i><i></i><i></i></span>
              <span class="inline-row">
                @if (light) {
                  <svg lucideSun />
                } @else {
                  <svg lucideMoon />
                }
                {{ design }}
                @if (theme.frost() === light) {
                  <svg lucideCheck class="ml-auto" />
                }
              </span>
            </button>
          }
        </div>
      </section>
      <section>
        <div class="between flex-wrap">
          <h2>Kontrastfarbe</h2>
          <button type="button" class="reset" (click)="theme.accent.set(''); code.value = color()">
            Zurücksetzen
          </button>
        </div>
        <div class="inline-row flex-wrap colors">
          @for (swatch of swatches; track swatch.value) {
            <button
              type="button"
              class="swatch"
              [attr.aria-label]="swatch.name"
              [title]="swatch.name"
              [attr.aria-pressed]="color() === swatch.value"
              [style.background]="swatch.value"
              (click)="theme.accent.set(swatch.value); code.value = color()"
            >
              @if (color() === swatch.value) {
                <svg lucideCheck />
              }
            </button>
          }
        </div>
        <div class="inline-row flex-wrap custom">
          <label for="contrast-color">Eigene Farbe</label>
          <input
            #picker
            id="contrast-color"
            type="color"
            [value]="color()"
            (input)="theme.accent.set(picker.value); code.value = color()"
          />
          <input
            #code
            type="text"
            aria-label="Hex-Farbwert"
            autocomplete="off"
            spellcheck="false"
            maxlength="7"
            [value]="color()"
            (input)="custom(code.value)"
            (blur)="code.value = color()"
          />
        </div>
        <p class="small">
          Relay passt die Helligkeit für gute Lesbarkeit an. Deine Auswahl bleibt in diesem Browser
          gespeichert.
        </p>
      </section>
      <section>
        <label class="inline-row"
          ><svg lucideContrast /><span class="flex-1">Transparenz reduzieren</span>
          <input
            type="checkbox"
            aria-describedby="glass-hint"
            [checked]="theme.solid()"
            (change)="theme.solid.set(!theme.solid())"
        /></label>
        <p class="small mt-2" id="glass-hint">
          Deaktiviert den Glaseffekt in den Seitenleisten. Relay berücksichtigt auch die
          Transparenzeinstellung deines Geräts.
        </p>
      </section>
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
    return appPath() === '/invite';
  }
  protected readonly theme = inject(Theme);
  protected readonly swatches = [
    { name: 'Mint', value: '#77e4c4' },
    { name: 'Blau', value: '#75baff' },
    { name: 'Lavendel', value: '#b5a2ff' },
    { name: 'Rosa', value: '#ff9bcf' },
    { name: 'Koralle', value: '#ff957d' },
    { name: 'Gold', value: '#ffcb65' },
  ];
  protected color() {
    return this.theme.accent() || (this.theme.frost() ? '#08745c' : '#77e4c4');
  }
  protected custom(input: string) {
    const value = input.startsWith('#') ? input : '#' + input;
    if (hex.test(value)) this.theme.accent.set(value.toLowerCase());
  }
}
