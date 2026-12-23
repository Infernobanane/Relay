import { Component } from '@angular/core';
import { LucideMessagesSquare, LucideListChecks, LucideFolderClosed } from '@lucide/angular';

@Component({
  selector: 'relay-landscape',
  imports: [LucideMessagesSquare, LucideListChecks, LucideFolderClosed],
  template: ` <div class="landscape">
    <svg class="map" viewBox="0 0 720 680" fill="none" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <pattern id="grid" width="24" height="24" patternUnits="userSpaceOnUse">
          <circle cx="12" cy="12" r="1" fill="currentColor" opacity=".28" />
        </pattern>
        <linearGradient id="depth" x2="0" y2="1">
          <stop stop-color="currentColor" stop-opacity=".24" />
          <stop offset="1" stop-color="currentColor" stop-opacity="0" />
        </linearGradient>
        <radialGradient id="glow">
          <stop stop-color="currentColor" stop-opacity=".24" />
          <stop offset="1" stop-color="currentColor" stop-opacity="0" />
        </radialGradient>
      </defs>
      <path d="M0 0H720V680H0Z" fill="url(#grid)" />
      <circle cx="366" cy="254" r="235" fill="url(#glow)" />
      <g stroke="currentColor">
        @for (radius of [145, 188, 231]; track radius) {
          <circle cx="360" cy="300" [attr.r]="radius" stroke-opacity=".18" />
        }
        <path d="M-5 325Q100 295 220 355T450 375T730 305V690H-5Z" fill="url(#depth)" stroke="none" />
        @for (line of waves; track $index) {
          <path [attr.d]="line" [attr.opacity]="0.78 - $index * 0.0085" stroke-width="1.25" />
        }
        <path
          d="M155 311C200 248 250 207 360 207S536 242 569 283"
          stroke-dasharray="4 7"
          opacity=".78"
        />
        <path d="M155 311V387M360 207V326M569 283V361" stroke-width="1.5" />
        @for (node of nodes; track node.x) {
          <g [attr.transform]="'translate(' + node.x + ' ' + node.y + ')'">
            <circle r="19" fill="currentColor" opacity=".1" />
            <circle r="11" opacity=".6" />
            <circle r="5" fill="currentColor" />
          </g>
        }
      </g>
    </svg>
    <span class="pin first"><svg lucideFolderClosed /></span>
    <span class="pin second"><svg lucideMessagesSquare /></span>
    <span class="pin third"><svg lucideListChecks /></span>
  </div>`,
  styles: `
    :host {
      display: grid;
      place-items: center;
    }
    .landscape {
      position: absolute;
      top: 50%;
      transform: translateY(-50%);
      width: 100%;
      aspect-ratio: 720/680;
      color: var(--art-line);
    }
    .map {
      display: block;
      width: 100%;
      height: auto;
      mask-image: linear-gradient(transparent, #000 20%, #000 70%, transparent);
    }
    .pin {
      display: flex;
      align-items: center;
      justify-content: center;
      color: var(--accent);
      position: absolute;
      width: 9%;
      aspect-ratio: 1;
      border: 1px solid color-mix(in srgb, currentColor 60%, transparent);
      background: var(--art);
      box-shadow:
        0 12px 40px #041e1e33,
        inset 0 0 24px #70e4bd26;
      border-radius: 26%;
      transform: translate(-50%, -50%);
    }
    .pin svg {
      width: 53%;
      height: auto;
      justify-self: center;
      stroke-width: 1.55;
    }
    .pin.first {
      left: 21.53%;
      top: 45.74%;
      transform: translate(-50%, -50%) rotate(-9deg);
    }
    .pin.second {
      left: 50%;
      top: 30.44%;
      width: 13%;
      background: #76e6c6;
      color: #102926;
      box-shadow:
        0 0 65px #53ecc152,
        inset 0 0 12px #fff9;
      border-color: #b5ffe9;
    }
    .pin.third {
      left: 79%;
      top: 41.62%;
      transform: translate(-50%, -50%) rotate(9deg);
    }
  `,
})
export class Landscape {
  readonly nodes = [
    { x: 155, y: 387 },
    { x: 360, y: 326 },
    { x: 569, y: 361 },
  ];
  readonly waves = Array.from({ length: 86 }, (_, i) => {
    const offset = i * 3.65;
    return (
      'M-10 ' +
      (300 + offset) +
      ' C120 ' +
      (264 + offset * 1.65) +
      ' 140 ' +
      (465 + offset * 0.48) +
      ' 284 ' +
      (370 + offset) +
      ' S410 ' +
      (313 + offset * 1.65) +
      ' 490 ' +
      (357 + offset) +
      ' S640 ' +
      (243 + offset * 0.8) +
      ' 730 ' +
      (290 + offset * 0.9)
    );
  });
}
