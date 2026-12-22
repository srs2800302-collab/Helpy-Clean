import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');

// Test-only R2 contract adapter: one atomic object includes bytes and metadata.
export async function persistentBucket(directory, contentType = 'image/webp') {
  if (!['image/webp', 'application/json'].includes(contentType)) throw new Error('Unsupported controlled object type');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const location = key => path.join(directory, digest(key));
  async function read(key) {
    let raw;
    try { raw = await readFile(location(key)); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    const value = JSON.parse(raw);
    if (value.version !== 1 || value.key !== key || typeof value.bytes !== 'string' ||
        value.contentType !== contentType && !(contentType==='image/webp'&&value.contentType==='application/octet-stream'&&value.bytes===''&&value.customMetadata?.deletionScope) || !value.customMetadata ||
        typeof value.customMetadata.sourceSignature !== 'string') throw new Error('Invalid stored object');
    const bytes = Buffer.from(value.bytes, 'base64');
    if (bytes.toString('base64') !== value.bytes || digest(bytes) !== value.digest) throw new Error('Corrupt stored object');
    return { bytes, customMetadata: value.customMetadata,etag:digest(raw) };
  }
  return {
    async head(key) { const row = await read(key); return row ? { etag:row.etag,customMetadata: row.customMetadata } : null; },
    async get(key) {
      const row = await read(key);
      return row ? { customMetadata: row.customMetadata, async arrayBuffer() { return Uint8Array.from(row.bytes).buffer; } } : null;
    },
    async put(key, source, options) {
      const barrier=contentType==='image/webp'&&options.httpMetadata.contentType==='application/octet-stream'&&source.byteLength===0&&/^[a-f0-9]{64}$/.test(options.customMetadata?.deletionScope);
      if (!(options.onlyIf.etagDoesNotMatch === '*' || barrier&&typeof options.onlyIf.etagMatches==='string') || options.httpMetadata.contentType !== contentType&&!barrier) throw new Error('Invalid conditional write');
      const bytes = Buffer.from(source), customMetadata = structuredClone(options.customMetadata);
      const temporary = path.join(directory, `.put-${randomUUID()}`);
      const file = await open(temporary, 'wx', 0o600);
      try {
        await file.writeFile(JSON.stringify({ version: 1, key, bytes: bytes.toString('base64'), digest: digest(bytes), customMetadata, contentType:options.httpMetadata.contentType }));
        await file.sync();
        await file.close();
        if(options.onlyIf.etagMatches){
          let lock;try{lock=await open(`${location(key)}.cas`,'wx',0o600);}catch(error){if(error.code==='EEXIST')return null;throw error;}
          try{const current=await read(key);if(current?.etag!==options.onlyIf.etagMatches)return null;await rename(temporary,location(key));}
          finally{await lock.close();await unlink(`${location(key)}.cas`);}
          return {customMetadata};
        }
        try { await link(temporary, location(key)); }
        catch (error) { if (error.code === 'EEXIST') return null; throw error; }
        return { customMetadata };
      } finally { await file.close();try{await unlink(temporary);}catch(error){if(error.code!=='ENOENT')throw error;} }
    },
    async delete(key) {
      try { await unlink(location(key)); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    },
  };
}
