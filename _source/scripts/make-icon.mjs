// Renders the Mailfish icon (build/icon.svg) to build/icon.png and build/icon.ico, and – when this
// folder sits inside the repository – the pictures derived from it:
//   ../_images/logo.png, logo.jpg          logo for the README
//   ../docs/mkdocs/docs/logo.png           logo of the documentation
//   ../docs/mkdocs/docs/favicon.ico        its browser icon
//   ../docs/mkdocs/docs/meta.png           preview picture for links to the documentation
// Run with Electron, which brings the SVG rasteriser:  npm run icon
import { app, BrowserWindow } from 'electron';
import { access, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];

app.disableHardwareAcceleration();

async function main() {
  const svg = await readFile(path.join(root, 'build', 'icon.svg'));
  const win = new BrowserWindow({ show: false, width: 64, height: 64, webPreferences: { sandbox: true } });
  await win.loadURL('about:blank');
  const source = `data:image/svg+xml;base64,${svg.toString('base64')}`;
  const render = async (size) => {
    const url = await win.webContents.executeJavaScript(`(async () => {
      const img = new Image();
      img.src = ${JSON.stringify(source)};
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = ${size};
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, ${size}, ${size});
      return canvas.toDataURL('image/png');
    })()`);
    return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
  };

  await writeFile(path.join(root, 'build', 'icon.png'), await render(512));

  // An .ico file is a small directory followed by the images; PNG data is allowed for every size.
  const images = [];
  for (const size of SIZES) images.push({ size, data: await render(size) });
  const header = Buffer.alloc(6 + images.length * 16);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach((image, index) => {
    const at = 6 + index * 16;
    header.writeUInt8(image.size >= 256 ? 0 : image.size, at);
    header.writeUInt8(image.size >= 256 ? 0 : image.size, at + 1);
    header.writeUInt8(0, at + 2);
    header.writeUInt8(0, at + 3);
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(image.data.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += image.data.length;
  });
  const ico = Buffer.concat([header, ...images.map((i) => i.data)]);
  await writeFile(path.join(root, 'build', 'icon.ico'), ico);
  console.log(`icon.png (512 px) and icon.ico (${SIZES.join(', ')} px) written to build/`);

  // Pictures for the repository around this folder.
  const repo = path.resolve(root, '..');
  const exists = (dir) => access(dir).then(() => true, () => false);
  const draw = async (width, height, type, body) => {
    const url = await win.webContents.executeJavaScript(`(async () => {
      const img = new Image();
      img.src = ${JSON.stringify(source)};
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = ${width};
      canvas.height = ${height};
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      ${body}
      return canvas.toDataURL(${JSON.stringify(type)}, 0.92);
    })()`);
    return Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
  };
  const images_ = path.join(repo, '_images');
  if (await exists(images_)) {
    await writeFile(path.join(images_, 'logo.png'), await render(512));
    // JPEG has no transparency: the corners take the colour of the tile.
    await writeFile(path.join(images_, 'logo.jpg'), await draw(512, 512, 'image/jpeg', `ctx.fillStyle = '#0b1218'; ctx.fillRect(0, 0, 512, 512); ctx.drawImage(img, 0, 0, 512, 512);`));
    console.log('logo.png and logo.jpg written to ../_images/');
  }
  const docs = path.join(repo, 'docs', 'mkdocs', 'docs');
  if (await exists(docs)) {
    await writeFile(path.join(docs, 'logo.png'), await render(128));
    await writeFile(path.join(docs, 'favicon.ico'), ico);
    await writeFile(
      path.join(docs, 'meta.png'),
      await draw(
        1280,
        640,
        'image/png',
        `const bg = ctx.createLinearGradient(0, 0, 1280, 640);
         bg.addColorStop(0, '#0d1117');
         bg.addColorStop(1, '#0a1d22');
         ctx.fillStyle = bg;
         ctx.fillRect(0, 0, 1280, 640);
         const glow = ctx.createRadialGradient(250, 320, 0, 250, 320, 520);
         glow.addColorStop(0, 'rgba(45, 212, 191, 0.16)');
         glow.addColorStop(1, 'rgba(45, 212, 191, 0)');
         ctx.fillStyle = glow;
         ctx.fillRect(0, 0, 1280, 640);
         ctx.drawImage(img, 110, 180, 280, 280);
         ctx.textBaseline = 'alphabetic';
         ctx.fillStyle = '#e6edf3';
         ctx.font = '700 132px "Segoe UI", system-ui, sans-serif';
         ctx.fillText('Mailfish', 452, 318);
         ctx.fillStyle = '#2dd4bf';
         ctx.font = '600 40px "Segoe UI", system-ui, sans-serif';
         ctx.fillText('Private e-mail client for Windows', 458, 388);
         ctx.fillStyle = '#8b949e';
         ctx.font = '400 28px "Segoe UI", system-ui, sans-serif';
         ctx.fillText('Encrypted vault  ·  sandboxed messages  ·  IMAP and contacts', 458, 442);`,
      ),
    );
    console.log('logo.png, favicon.ico and meta.png written to ../docs/mkdocs/docs/');
  }
}

app.whenReady().then(main).then(
  () => app.exit(0),
  (err) => {
    console.error(err);
    app.exit(1);
  },
);
