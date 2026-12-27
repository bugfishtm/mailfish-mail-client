// Runs after electron-builder has assembled the program folder ("afterPack" in package.json).
//
// Removes dxcompiler.dll. Chromium only loads it to compile shaders for WebGPU, which Mailfish does
// not use: its interface is ordinary HTML and the message frame cannot run code at all. Leaving
// the file out makes the installer and the portable archive about 6 MiB smaller, which keeps both
// clear of the 100 MiB limit that GitHub puts on a single file.
const fs = require('node:fs/promises');
const path = require('node:path');

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'win32') return;
  await fs.rm(path.join(context.appOutDir, 'dxcompiler.dll'), { force: true });
};
