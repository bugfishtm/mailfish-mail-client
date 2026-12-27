/*
 * Mailfish – the icon in the notification area of the taskbar.
 *
 * It says no more than a glance over the shoulder may see: whether unread mail is waiting and
 * whether the vault is locked. No sender, no subject, no account.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { Menu, nativeImage, Tray, type NativeImage } from 'electron';

/** The dot that stands for unread mail. */
export const UNREAD_COLOR = '#e5484d';

const SCALES = [1, 1.25, 1.5, 2, 3];

/** Paints a filled circle with a soft edge into a BGRA bitmap (premultiplied, as Electron keeps it). */
export function paintDot(pixels: Buffer, size: number, cx: number, cy: number, radius: number, color: string): void {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const alpha = Math.max(0, Math.min(1, radius + 0.5 - Math.hypot(x + 0.5 - cx, y + 0.5 - cy)));
      if (!alpha) continue;
      const at = (y * size + x) * 4;
      [b, g, r, 255].forEach((channel, i) => {
        pixels[at + i] = Math.round(channel * alpha + pixels[at + i] * (1 - alpha));
      });
    }
  }
}

/** The program icon in the size of the notification area for every display scaling, with a dot when mail is waiting. */
function trayImage(icon: NativeImage, dot: boolean): NativeImage {
  const image = nativeImage.createEmpty();
  for (const scaleFactor of SCALES) {
    const size = Math.round(16 * scaleFactor);
    const buffer = Buffer.from(icon.resize({ width: size, height: size, quality: 'best' }).toBitmap());
    // resize() keeps the pixel size asked for; anything else would be painted askew.
    if (buffer.length !== size * size * 4) continue;
    if (dot) paintDot(buffer, size, size * 0.74, size * 0.74, size * 0.26, UNREAD_COLOR);
    image.addRepresentation({ scaleFactor, width: size, height: size, buffer });
  }
  return image;
}

export interface TrayState {
  /** A vault exists and is open. */
  unlocked: boolean;
  /** Unread messages in the inboxes. */
  unread: number;
}

export interface TrayActions {
  show: () => void;
  compose: () => void;
  sync: () => void;
  lock: () => void;
  quit: () => void;
}

export class TrayIcon {
  private tray: Tray | null = null;
  private state: TrayState = { unlocked: false, unread: 0 };
  private shown = '';
  private images: { plain: NativeImage; dot: NativeImage } | null = null;

  constructor(
    private readonly iconFile: string,
    private readonly actions: TrayActions,
  ) {}

  get visible(): boolean {
    return this.tray !== null && !this.tray.isDestroyed();
  }

  setEnabled(enabled: boolean): void {
    if (enabled === this.visible) return;
    if (!enabled) {
      this.destroy();
      return;
    }
    try {
      const icon = nativeImage.createFromPath(this.iconFile);
      if (icon.isEmpty()) return;
      this.images ??= { plain: trayImage(icon, false), dot: trayImage(icon, true) };
      this.tray = new Tray(this.images.plain);
      this.tray.on('click', this.actions.show);
      this.tray.on('double-click', this.actions.show);
      this.shown = '';
      this.refresh();
    } catch {
      // No notification area (or no icon file): the program works without.
      this.destroy();
    }
  }

  update(patch: Partial<TrayState>): void {
    this.state = { ...this.state, ...patch };
    this.refresh();
  }

  private refresh(): void {
    if (!this.visible || !this.tray || !this.images) return;
    const { unlocked, unread } = this.state;
    const waiting = unlocked && unread > 0;
    const key = `${unlocked}|${waiting ? unread : 0}`;
    if (key === this.shown) return;
    this.shown = key;
    this.tray.setImage(waiting ? this.images.dot : this.images.plain);
    this.tray.setToolTip(!unlocked ? 'Mailfish – locked' : waiting ? `Mailfish – ${unread} unread` : 'Mailfish – no unread mail');
    this.tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Open Mailfish', click: this.actions.show },
        { type: 'separator' },
        { label: 'New message', enabled: unlocked, click: this.actions.compose },
        { label: 'Check for new mail', enabled: unlocked, click: this.actions.sync },
        { type: 'separator' },
        { label: 'Lock the vault', enabled: unlocked, click: this.actions.lock },
        { label: 'Quit Mailfish', click: this.actions.quit },
      ]),
    );
  }

  destroy(): void {
    if (this.tray && !this.tray.isDestroyed()) this.tray.destroy();
    this.tray = null;
  }
}
