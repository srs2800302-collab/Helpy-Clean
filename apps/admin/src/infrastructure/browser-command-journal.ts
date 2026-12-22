import { administrativeText, commandArea, commandResource, commandText, photoText, draftText, CommandJournalConflict, type CommandArea, type CommandJournal, type StoredIntent, type PhotoIntent, type ChatDraft } from '../application/command-journal.ts';
import type { CommandEnvelope, Models } from '@helpy/contracts';

type KeyRecord = { scope: string; id: string; key: CryptoKey };
type StoredCommand = { id: string; scope: string; keyId: string; area: CommandArea; resource: string; operationId: string; digest: string; iv: Uint8Array; ciphertext: Uint8Array; kind?: 'photo' | 'draft' | 'administrative' };

/** Origin-private encrypted records, not Web Storage or a persisted session. */
export class BrowserCommandJournal implements CommandJournal {
  private readonly factory: IDBFactory | undefined;
  private readonly crypto: Crypto;
  private database: Promise<IDBDatabase> | undefined;
  private tail: Promise<unknown> = Promise.resolve();
  private queued = 0;
  private readonly maxBytes = 16 * 1024 * 1024;
  private readonly revisions=new Map<string,number>();
  private readonly revoked=new Set<string>();
  private readonly observed=new Map<string,{keyId:string|undefined;rows:Pick<StoredCommand,'id'|'keyId'|'digest'|'resource'>[]}>();
  constructor(factory: IDBFactory | undefined, crypto: Crypto) { this.factory = factory; this.crypto = crypto; }
  private serial<T>(action: () => Promise<T>): Promise<T> {
    if (this.queued >= 64) return Promise.reject(new Error('Command storage unavailable'));
    this.queued++;
    const result = this.tail.then(action); this.tail = result.catch(() => {});
    return result.finally(() => { this.queued--; });
  }
  private open(): Promise<IDBDatabase> {
    return this.database ??= new Promise<IDBDatabase>((resolve,reject) => {
      if (!this.factory || !this.crypto?.subtle) { reject(new Error('Command storage unavailable')); return; }
      const request = this.factory.open('helpy-admin-intents-v1',2);
      let expired = false;
      const timeout = setTimeout(() => { expired = true; reject(new Error('Command storage unavailable')); },10000);
      request.onupgradeneeded = () => {
        const db = request.result;
        if(!db.objectStoreNames.contains('keys'))db.createObjectStore('keys',{ keyPath: 'scope' });
        if(!db.objectStoreNames.contains('commands'))db.createObjectStore('commands',{ keyPath: 'id' }).createIndex('scope','scope');
        db.createObjectStore('revocations',{keyPath:'scope'});
      };
      request.onerror = request.onblocked = () => { expired = true; clearTimeout(timeout); reject(new Error('Command storage unavailable')); };
      request.onsuccess = () => {
        clearTimeout(timeout); const db = request.result;
        if (expired) { db.close(); return; }
        db.onversionchange = () => { db.close(); this.database = undefined; };
        resolve(db);
      };
    }).catch(error => { this.database = undefined; throw error; });
  }
  private async transaction<T>(mode: IDBTransactionMode, run: (transaction: IDBTransaction, done: (value: T) => void, fail: (error: Error) => void) => void): Promise<T> {
    const db = await this.open();
    return new Promise((resolve,reject) => {
      const transaction = db.transaction(['keys','commands','revocations'],mode,mode === 'readwrite' ? { durability: 'strict' } : undefined);
      let ready = false, value: T, error: Error | undefined;
      const timeout = setTimeout(() => { error = new Error('Command storage unavailable'); try { transaction.abort(); } catch { reject(error); } },10000);
      transaction.oncomplete = () => { clearTimeout(timeout); if (ready) resolve(value); else reject(new Error('Command storage unavailable')); };
      transaction.onabort = transaction.onerror = () => { clearTimeout(timeout); reject(error ?? new Error('Command storage unavailable')); };
      try { run(transaction, result => { value = result; ready = true; }, reason => { error = reason; transaction.abort(); }); }
      catch (reason) { error = reason instanceof Error ? reason : new Error('Command storage unavailable'); transaction.abort(); }
    });
  }
  private async hash(value: string): Promise<string> {
    const bytes = new Uint8Array(await this.crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)));
    return Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('');
  }
  private read(scope: string,owner?:string): Promise<{ key: KeyRecord | undefined; rows: StoredCommand[];revoked:boolean }> {
    const revision=owner?this.revisions.get(owner)??0:0;
    return this.transaction<{key:KeyRecord|undefined;rows:StoredCommand[];revoked:boolean}>('readonly',(transaction,done) => {
      const key = transaction.objectStore('keys').get(scope), rows = transaction.objectStore('commands').index('scope').getAll(scope),revoked=transaction.objectStore('revocations').get(scope);
      let count = 0;
      const complete = () => { if (++count === 3) {const retired=Boolean(revoked.result)||Boolean(owner&&this.revoked.has(owner));done({ key: key.result as KeyRecord | undefined, rows: retired?[]:rows.result as StoredCommand[],revoked:retired });} };
      key.onsuccess = rows.onsuccess = revoked.onsuccess = complete;
    }).then(value=>{if(owner&&(this.revisions.get(owner)??0)===revision)this.observed.set(owner,{keyId:value.key?.id,rows:value.rows.map(row=>({id:row.id,keyId:row.keyId,digest:row.digest,resource:row.resource}))});return value;});
  }
  private erase(transaction:IDBTransaction,row:Pick<StoredCommand,'id'|'keyId'|'digest'>):void{
    const store=transaction.objectStore('commands'),request=store.get(row.id);request.onsuccess=()=>{const current=request.result as StoredCommand|undefined;if(current?.keyId===row.keyId&&current.digest===row.digest)store.delete(row.id);};
  }
  private aad(row: Omit<StoredCommand,'iv'|'ciphertext'>): Uint8Array<ArrayBuffer> {
    return new TextEncoder().encode(JSON.stringify([row.kind??1,row.scope,row.keyId,row.area,row.resource,row.operationId,row.digest]));
  }
  private async decode(scope: string, key: KeyRecord | undefined, rows: StoredCommand[]): Promise<StoredIntent[]> {
    if (rows.length > 64 || rows.reduce((size,row)=>size + (row.ciphertext?.byteLength ?? this.maxBytes + 1),0) > this.maxBytes) throw new Error('Command storage unavailable');
    if (!rows.length) return [];
    if (!key || key.scope !== scope || typeof key.id !== 'string' || key.key?.type !== 'secret' || key.key.extractable || key.key.algorithm.name !== 'AES-GCM') throw new Error('Command storage unavailable');
    const result: StoredIntent[] = [];
    for (const row of rows) {
      if (row.scope !== scope || row.keyId !== key.id || !['catalog','settings','support','finance','notifications','resolution','administration'].includes(row.area) || typeof row.operationId !== 'string' || !row.operationId.trim() ||
          row.kind!==undefined&&!['photo','draft','administrative'].includes(row.kind) || row.id !== JSON.stringify(row.kind?[scope,row.kind,row.operationId]:[scope,row.operationId]) || typeof row.resource !== 'string' || !/^[a-f0-9]{64}$/.test(row.digest) || !(row.iv instanceof Uint8Array) || row.iv.length !== 12 || !(row.ciphertext instanceof Uint8Array)) throw new Error('Command storage unavailable');
      const bytes = await this.crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(row.iv), additionalData: this.aad(row) },key.key,new Uint8Array(row.ciphertext));
      const text = new TextDecoder('utf-8',{ fatal: true }).decode(bytes), value: unknown = JSON.parse(text);
      if(await this.hash(text)!==row.digest)throw new Error('Command storage unavailable');
      if(row.kind==='administrative'){
        if(administrativeText(value)!==text||row.area!=='administration')throw new Error('Command storage unavailable');
        const envelope=value as Models['AdministrativeEnvelope'];if(envelope.operationId!==row.operationId)throw new Error('Command storage unavailable');result.push({kind:'administrative',value:envelope});
      }else if(row.kind==='photo'){
        if(photoText(value)!==text)throw new Error('Command storage unavailable');const photo=value as PhotoIntent;
        if(photo.operationId!==row.operationId||row.area!=='support'||row.resource!==JSON.stringify(['photo',photo.id]))throw new Error('Command storage unavailable');result.push({kind:'photo',value:photo});
      }else if(row.kind==='draft'){
        if(draftText(value)!==text)throw new Error('Command storage unavailable');const draft=value as ChatDraft;
        if(draft.chatId!==row.operationId||row.area!=='support'||row.resource!==JSON.stringify(['draft',draft.chatId]))throw new Error('Command storage unavailable');result.push({kind:'draft',value:draft});
      }else{
        if(commandText(value)!==text)throw new Error('Command storage unavailable');const envelope=value as CommandEnvelope;
        if(envelope.operationId!==row.operationId||commandArea(envelope.command)!==row.area||commandResource(envelope.command)!==row.resource)throw new Error('Command storage unavailable');result.push({kind:'command',value:envelope});
      }
    }
    return result;
  }
  save(owner: string, envelope: CommandEnvelope): Promise<void> {
    const text = commandText(envelope), frozen = JSON.parse(text) as CommandEnvelope;
    const revision=this.revisions.get(owner)??0;
    return this.serial(()=>this.write(owner,text,frozen.operationId,commandArea(frozen.command)!,commandResource(frozen.command),undefined,undefined,revision));
  }
  private async write(owner:string,text:string,operationId:string,area:CommandArea,resource:string,kind?:'photo'|'draft'|'administrative',expectedDigest?:string,revision=this.revisions.get(owner)??0):Promise<void>{
      const scope = await this.hash(owner), bytes = new TextEncoder().encode(text);
      if (bytes.length > (kind==='photo'?14681088:12582912)) throw new Error('Command storage unavailable');
       let { key,revoked } = await this.read(scope,owner);
       if(revoked||this.revoked.has(owner))throw new CommandJournalConflict();
      if((this.revisions.get(owner)??0)!==revision)throw new CommandJournalConflict();
      if (!key) {
        const candidate: KeyRecord = { scope, id: this.crypto.randomUUID(), key: await this.crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 },false,['encrypt','decrypt']) };
        key = await this.transaction<KeyRecord>('readwrite',(transaction,done,fail) => {
          const store = transaction.objectStore('keys'), request = store.get(scope),revoked=transaction.objectStore('revocations').get(scope);let count=0;
          const complete=()=>{if(++count!==2)return;try { if(revoked.result||this.revoked.has(owner)||(this.revisions.get(owner)??0)!==revision){fail(new CommandJournalConflict());return;}if (request.result) done(request.result as KeyRecord); else { store.add(candidate); done(candidate); } } catch { fail(new Error('Command storage unavailable')); }};request.onsuccess=revoked.onsuccess=complete;
        });
      }
      const row: StoredCommand = { id: JSON.stringify(kind?[scope,kind,operationId]:[scope,operationId]), scope, keyId: key.id, area, resource,
        operationId, digest: await this.hash(text), iv: this.crypto.getRandomValues(new Uint8Array(12)), ciphertext: new Uint8Array(),...(kind?{kind}:{}) };
      row.ciphertext = new Uint8Array(await this.crypto.subtle.encrypt({ name: 'AES-GCM', iv: new Uint8Array(row.iv), additionalData: this.aad(row) },key.key,bytes));
      if((this.revisions.get(owner)??0)!==revision)throw new CommandJournalConflict();
      await this.transaction<void>('readwrite',(transaction,done,fail) => {
        const store = transaction.objectStore('commands'), records = store.index('scope').getAll(scope), current = transaction.objectStore('keys').get(scope),revoked=transaction.objectStore('revocations').get(scope);
        let count = 0;
        const complete = () => {
          if (++count !== 3) return;
          try {
          if(revoked.result||this.revoked.has(owner)||(this.revisions.get(owner)??0)!==revision){fail(new CommandJournalConflict());return;}
          const rows = records.result as StoredCommand[], old = rows.find(value=>value.id===row.id);
          if ((current.result as KeyRecord | undefined)?.id !== row.keyId) { fail(new Error('Command storage unavailable')); return; }
          if (old && old.digest !== row.digest && old.digest!==expectedDigest || !old&&expectedDigest!==undefined || rows.some(value=>value.id!==row.id&&value.resource===row.resource)) { fail(new CommandJournalConflict()); return; }
          if (!old&&rows.length >= 64 || rows.reduce((size,value)=>size+value.ciphertext.byteLength,0)-(old?.ciphertext.byteLength??0)+row.ciphertext.byteLength > this.maxBytes) { fail(new Error('Command storage unavailable')); return; }
          if (!old) store.add(row);else if(old.digest!==row.digest)store.put(row); done();
          } catch { fail(new Error('Command storage unavailable')); }
        };
        records.onsuccess = current.onsuccess = revoked.onsuccess = complete;
      });
      const confirmed = await this.read(scope,owner), values = await this.decode(scope,confirmed.key,confirmed.rows);
      if (!values.some(value=>(value.kind==='command'?commandText(value.value):value.kind==='photo'?photoText(value.value):value.kind==='administrative'?administrativeText(value.value):draftText(value.value))===text)) throw new Error('Command storage unavailable');
  }
  load(owner: string, visible: readonly CommandArea[], retain: readonly CommandArea[]): Promise<readonly CommandEnvelope[]> {
    return this.serial(async () => {
      const scope = await this.hash(owner), value = await this.read(scope,owner);
      const values = await this.decode(scope,value.key,value.rows);
      const discarded = value.rows.filter(row=>!retain.includes(row.area));
      if (discarded.length) await this.transaction<void>('readwrite',(transaction,done) => { for (const row of discarded) this.erase(transaction,row); done(); });
      return values.flatMap(value=>value.kind==='command'&&retain.includes(commandArea(value.value.command)!)&&visible.includes(commandArea(value.value.command)!)?[value.value]:[]);
    });
  }
  remove(owner: string, operationId: string): Promise<void> {
    const rows=this.observed.get(owner)?.rows;
    return this.serial(async () => { const scope = await this.hash(owner),row=rows?.find(row=>row.id===JSON.stringify([scope,operationId]));if(!row)return;await this.transaction<void>('readwrite',(transaction,done) => { this.erase(transaction,row);done(); }); });
  }
  clear(owner: string): Promise<void> {
    const observed=this.observed.get(owner),revision=(this.revisions.get(owner)??0)+1;this.revisions.set(owner,revision);
    return this.serial(async () => {
      const scope = await this.hash(owner);if(!observed)return;
      await this.transaction<void>('readwrite',(transaction,done) => {
        const store=transaction.objectStore('commands'),records=store.index('scope').getAll(scope),keys=transaction.objectStore('keys'),key=keys.get(scope);let count=0;
        const complete=()=>{if(++count!==2)return;const rows=records.result as StoredCommand[];let removed=0;
          for(const row of rows)if(observed.rows.some(old=>old.id===row.id&&old.keyId===row.keyId&&old.digest===row.digest)){store.delete(row.id);removed++;}
          if(rows.length===removed&&(key.result as KeyRecord|undefined)?.id===observed.keyId)keys.delete(scope);done();
        };records.onsuccess=key.onsuccess=complete;
      });
      if(this.revisions.get(owner)===revision)this.observed.delete(owner);
    });
  }
  revoke(owner:string):Promise<void>{
    this.revoked.add(owner);this.revisions.set(owner,(this.revisions.get(owner)??0)+1);
    return this.serial(async()=>{const scope=await this.hash(owner);await this.transaction<void>('readwrite',(transaction,done)=>{
      transaction.objectStore('revocations').put({scope});transaction.objectStore('keys').delete(scope);
      const store=transaction.objectStore('commands'),request=store.index('scope').getAllKeys(scope);request.onsuccess=()=>{for(const id of request.result)store.delete(id);done();};
    });this.observed.delete(owner);});
  }
  saveAdministrative(owner:string,envelope:Models['AdministrativeEnvelope']):Promise<void>{const text=administrativeText(envelope),value=JSON.parse(text) as Models['AdministrativeEnvelope'],revision=this.revisions.get(owner)??0;return this.serial(()=>this.write(owner,text,value.operationId,'administration',JSON.stringify(['administration',value.action.action,value.action.userId??'self']),'administrative',undefined,revision));}
  loadAdministrative(owner:string):Promise<readonly Models['AdministrativeEnvelope'][]>{return this.serial(async()=>{const scope=await this.hash(owner),rows=await this.read(scope,owner),values=await this.decode(scope,rows.key,rows.rows);return values.flatMap(value=>value.kind==='administrative'?[value.value]:[]);});}
  removeAdministrative(owner:string,operationId:string):Promise<void>{const rows=this.observed.get(owner)?.rows;return this.serial(async()=>{const scope=await this.hash(owner),row=rows?.find(row=>row.id===JSON.stringify([scope,'administrative',operationId]));if(!row)return;await this.transaction<void>('readwrite',(transaction,done)=>{this.erase(transaction,row);done();});});}
  savePhoto(owner:string,value:PhotoIntent):Promise<void>{const text=photoText(value),frozen=JSON.parse(text) as PhotoIntent,revision=this.revisions.get(owner)??0;if(frozen.source===null)throw new Error('Invalid new upload');return this.serial(()=>this.write(owner,text,frozen.operationId,'support',JSON.stringify(['photo',frozen.id]),'photo',undefined,revision));}
  loadMedia(owner:string):Promise<{photos:readonly PhotoIntent[];drafts:readonly ChatDraft[]}>{return this.serial(async()=>{const scope=await this.hash(owner),stored=await this.read(scope,owner),values=await this.decode(scope,stored.key,stored.rows);return {photos:values.flatMap(value=>value.kind==='photo'?[value.value]:[]),drafts:values.flatMap(value=>value.kind==='draft'?[value.value]:[])};});}
  confirmPhoto(owner:string,id:string,photo:Models['StoredPhotoView']):Promise<void>{const frozen=structuredClone(photo),revision=this.revisions.get(owner)??0;return this.serial(async()=>{
    const scope=await this.hash(owner),stored=await this.read(scope,owner),values=await this.decode(scope,stored.key,stored.rows),old=values.find(value=>value.kind==='photo'&&value.value.id===id);
    if(!old||old.kind!=='photo')throw new Error('Missing upload');const row=stored.rows.find(row=>row.kind==='photo'&&row.operationId===old.value.operationId)!;
    const next={...old.value,source:null,photo:frozen},text=photoText(next);await this.write(owner,text,old.value.operationId,'support',JSON.stringify(['photo',id]),'photo',row.digest,revision);
  });}
  removePhoto(owner:string,id:string):Promise<void>{const row=this.observed.get(owner)?.rows.find(row=>row.resource===JSON.stringify(['photo',id]));return this.serial(async()=>{if(!row)return;await this.transaction<void>('readwrite',(transaction,done)=>{this.erase(transaction,row);done();});});}
  saveDraft(owner:string,chatId:string,text:string):Promise<void>{const encoded=draftText({chatId,text}),revision=this.revisions.get(owner)??0,old=this.observed.get(owner)?.rows.find(row=>row.resource===JSON.stringify(['draft',chatId]));return this.serial(async()=>{const scope=await this.hash(owner),stored=await this.read(scope,owner);await this.decode(scope,stored.key,stored.rows);if((this.revisions.get(owner)??0)!==revision)throw new CommandJournalConflict();
    if(!text){if(old)await this.transaction<void>('readwrite',(transaction,done,fail)=>{const store=transaction.objectStore('commands'),request=store.get(old.id);request.onsuccess=()=>{if(request.result&&(request.result.digest!==old.digest||request.result.keyId!==old.keyId)){fail(new CommandJournalConflict());return;}store.delete(old.id);done();};});return;}
    await this.write(owner,encoded,chatId,'support',JSON.stringify(['draft',chatId]),'draft',old?.digest,revision);});}
}
