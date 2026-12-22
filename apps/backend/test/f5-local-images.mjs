import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

async function bytesOf(stream) {
  const chunks = []; let size = 0;
  for await (const chunk of stream) { size += chunk.byteLength; if (size > 10485760) throw { code: 9412 }; chunks.push(Buffer.from(chunk)); }
  return Buffer.concat(chunks);
}

// Local replacement for the Images binding, not another photo application
// service. Header bounds precede actual Chrome decode/EXIF orientation/encode.
export class LocalImages {
  active = false;
  async info(stream) {
    const bytes = await bytesOf(stream);
    if (bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
      return { format: 'image/png', width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
    }
    if (bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216) {
      for (let at = 2; at + 4 <= bytes.length;) {
        if (bytes[at++] !== 255) throw { code: 9412 };
        while (bytes[at] === 255) at++;
        const marker = bytes[at++];
        if (marker === 217 || marker === 218) break;
        const length = bytes.readUInt16BE(at);
        if (length < 2 || at + length > bytes.length) throw { code: 9412 };
        if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker)) {
          if (length < 7) throw { code: 9412 };
          return { format: 'image/jpeg', width: bytes.readUInt16BE(at + 5), height: bytes.readUInt16BE(at + 3) };
        }
        at += length;
      }
      throw { code: 9412 };
    }
    if (bytes.length >= 30 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' && bytes.readUInt32LE(4) === bytes.length - 8) {
      const kind = bytes.toString('ascii', 12, 16);
      if (kind === 'VP8X') return { format: 'image/webp', width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
      if (kind === 'VP8 ' && bytes.subarray(23, 26).equals(Buffer.from([157, 1, 42]))) return { format: 'image/webp', width: bytes.readUInt16LE(26) & 16383, height: bytes.readUInt16LE(28) & 16383 };
      if (kind === 'VP8L' && bytes[20] === 47) { const value = bytes.readUInt32LE(21); return { format: 'image/webp', width: (value & 16383) + 1, height: ((value >>> 14) & 16383) + 1 }; }
    }
    throw { code: 9412 };
  }
  input(source) {
    let width = 1920, height = 1920;
    const transformer = {
      transform(options) { width = options.width; height = options.height; return transformer; },
      output: async options => {
        if (options.format !== 'image/webp' || this.active || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || width > 1920 || height > 1920) throw new Error('Images binding unavailable');
        this.active = true;
        try {
          const bytes = await this.render(await bytesOf(source), width, height, options.quality);
          return { image: () => new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } }) };
        } finally { this.active = false; }
      },
    };
    return transformer;
  }
  async render(source, width, height, quality, format = 'image/webp') {
    if (!['image/webp', 'image/jpeg'].includes(format)) throw new Error('Unsupported controlled image format');
    const directory = await mkdtemp(path.join(tmpdir(), 'helpy-f5-images-'));
    const browserArguments = ['--headless=new', '--disable-gpu', '--no-first-run', '--password-store=basic', '--remote-debugging-port=0', `--user-data-dir=${directory}`, 'about:blank'];
    const child = spawn(process.execPath, [fileURLToPath(new URL('./f5-owned-chrome.mjs', import.meta.url)), JSON.stringify(browserArguments)], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    const closed = new Promise(resolve => child.once('close', resolve));
    let socket, serial = 0; const pending = new Map();
    const kill = () => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM'); };
    const deadline = setTimeout(kill, 45000);
    try {
      const address = await new Promise((resolve, reject) => {
        let output = '';
        child.stderr.on('data', chunk => { output += chunk; const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(output); if (match) resolve(match[1]); if (output.length > 65536) reject(new Error('Images startup failed')); });
        child.once('error', () => reject(new Error('Images binding unavailable'))); child.once('exit', () => reject(new Error('Images process exited')));
      });
      socket = new WebSocket(address);
      await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error('Images protocol unavailable')); });
      socket.onmessage = event => {
        const message = JSON.parse(event.data), request = pending.get(message.id); if (!request) return;
        pending.delete(message.id); clearTimeout(request.timer);
        if (message.error) request.reject(new Error('Images protocol failed')); else request.resolve(message.result);
      };
      socket.onclose = () => { for (const request of pending.values()) { clearTimeout(request.timer); request.reject(new Error('Images protocol closed')); } pending.clear(); };
      const call = (method, params, sessionId) => new Promise((resolve, reject) => {
        const id = ++serial, timer = setTimeout(() => { pending.delete(id); reject(new Error('Images operation timeout')); }, 15000);
        pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      });
      const target = await call('Target.createTarget', { url: 'about:blank' }), session = await call('Target.attachToTarget', { targetId: target.targetId, flatten: true });
      const result = await call('Runtime.evaluate', { awaitPromise: true, returnByValue: true, expression: `(async()=>{
        const source=Uint8Array.from(atob(${JSON.stringify(source.toString('base64'))}),character=>character.charCodeAt(0));
        let bitmap;
        try { bitmap=await createImageBitmap(new Blob([source]),{imageOrientation:'from-image'}); } catch { return {invalid:true}; }
        try {
          if(bitmap.width*bitmap.height>100000000)return {invalid:true};
          const scale=Math.min(1,${width}/bitmap.width,${height}/bitmap.height);
          const canvas=new OffscreenCanvas(Math.max(1,Math.floor(bitmap.width*scale)),Math.max(1,Math.floor(bitmap.height*scale)));
          canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);
          const encoded=await canvas.convertToBlob({type:${JSON.stringify(format)},quality:${JSON.stringify(quality / 100)}});
          const bytes=new Uint8Array(await encoded.arrayBuffer());let binary='';
          for(let at=0;at<bytes.length;at+=8192)binary+=String.fromCharCode(...bytes.subarray(at,at+8192));
          return {bytes:btoa(binary)};
        } finally { bitmap.close(); }
      })()` }, session.sessionId);
      if (result.result?.value?.invalid) throw { code: 9412 };
      const value = result.result?.value?.bytes;
      if (result.exceptionDetails || typeof value !== 'string' || value.length > 14 * 1024 * 1024) throw new Error('Images conversion failed');
      return Uint8Array.from(Buffer.from(value, 'base64'));
    } finally {
      clearTimeout(deadline); socket?.close(); kill(); await closed;
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
}
