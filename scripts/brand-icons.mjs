// Generate all installed-app icons from the same mark as the navigation.
// Uses sharp from the Next.js installation. Run with node scripts/brand-icons.mjs.
import sharp from 'sharp';
import { writeFile } from 'node:fs/promises';
const root = new URL('../public/', import.meta.url);
const write = (name, data) => writeFile(new URL(name, root), data);
const icon = (radius, mask = false) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="512" height="512">
<rect width="64" height="64" rx="${radius}" fill="#293dc1"/>
<g transform="${mask ? 'translate(6.4 6.4) scale(.8)' : 'translate(0)'}">
<path d="M10 13l19 7v33L10 46zm24 7 19-7v33l-19 7z" fill="#fffdf4"/>
<path fill="#293dc1" d="M34 33l19-7v5l-19 7z"/>
<path fill="#ffac77" d="M39 11l8-3v15l-4 5-4-2z"/>
</g></svg>\n`;
for (const path of ['imprint.svg','favicon.svg']) await write(path,icon(13));
const render = (svg, n) => sharp(Buffer.from(svg)).resize(n, n).png().toBuffer();
for (const n of [180,192,512]) await write('icons/home-'+n+'.png', await render(icon(0),n));
await write('icons/maskable-512.png',await render(icon(0,true),512));
await write('seoul-shelf-logo.png',await render(icon(0),512));
const sizes = [16,32,48,64,128];
const directory = Buffer.alloc(6 + 16*sizes.length);
directory.writeUInt16LE(1,2);
directory.writeUInt16LE(sizes.length,4);
let offset = directory.length;
const images = [];
for (const [index,n] of sizes.entries()) {
  const png = await render(icon(13),n);
  await write('icons/favicon-'+n+'.png',png);
  const start = 6 + index*16;
  directory[start]=directory[start+1]=n;
  directory.writeUInt16LE(1,start+4);
  directory.writeUInt16LE(32,start+6);
  directory.writeUInt32LE(png.length,start+8);
  directory.writeUInt32LE(offset,start+12);
  offset += png.length;
  images.push(png);
}
await write('favicon.ico',Buffer.concat([directory,...images]));
