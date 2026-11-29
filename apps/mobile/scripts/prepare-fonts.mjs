import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

// Vendored OFL resources shared by Android and Web. A changed upstream payload fails closed.
const resources = [
  ['NotoSans.ttf', 'notosans/NotoSans%5Bwdth,wght%5D.ttf', 'bfb7bb691513f12e734dc346c03a03f784912432d7e3fa8e56efcf906fe86b3d'],
  ['NotoSansThai.ttf', 'notosansthai/NotoSansThai%5Bwdth,wght%5D.ttf', '5a1c559bb539583c8a1fd99d1c5b9491e5e14478c9cd2bd0970d5c3096cc9ef8'],
  ['NotoSans-OFL.txt', 'notosans/OFL.txt', 'cee9892f9f0cc8fe882c9e9537ee6a89621d86ee7ceaf70b02e2b2b1c25c061a'],
  ['NotoSansThai-OFL.txt', 'notosansthai/OFL.txt', '2e98fd23a52d253db8612cd5942c8f2ff4111b21d2367050fdca91d8ccc374a0'],
];
const directory = new URL('../assets/fonts/', import.meta.url);
await mkdir(directory, { recursive: true });
for (const [name, remote, expected] of resources) {
  const file = new URL(name, directory);
  let payload;
  try { payload = await readFile(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (!payload) {
    const response = await fetch(`https://raw.githubusercontent.com/google/fonts/main/ofl/${remote}`, { signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error(`Font unavailable: ${name}`);
    payload = Buffer.from(await response.arrayBuffer());
  }
  if (createHash('sha256').update(payload).digest('hex') !== expected) throw new Error(`Font checksum mismatch: ${name}`);
  await writeFile(file, payload);
  console.log(`${expected}  ${name}`);
}
