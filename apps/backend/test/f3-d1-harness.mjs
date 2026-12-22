import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync } from 'node:fs';
export const migration = readFileSync(new URL('../migrations/0001_f3_base.sql',import.meta.url),'utf8');
export const supportMigration = readFileSync(new URL('../migrations/0002_f5_support_requests.sql',import.meta.url),'utf8');
export const contactBasisMigration = readFileSync(new URL('../migrations/0003_f5_contact_support_basis.sql',import.meta.url),'utf8');
export const savedTranslationMigration = readFileSync(new URL('../migrations/0004_f5_saved_translations.sql',import.meta.url),'utf8');
export const chatPurgeMigration = readFileSync(new URL('../migrations/0005_f5_chat_content_purges.sql',import.meta.url),'utf8');
export const repaymentMethodsMigration = readFileSync(new URL('../migrations/0006_f5_repayment_methods.sql',import.meta.url),'utf8');
export const devicePushMigration = readFileSync(new URL('../migrations/0007_f5_device_push.sql',import.meta.url),'utf8');
export class LocalDatabase {
  constructor(path=':memory:', { openExisting = false, f5 = false } = {}) {
    if (openExisting && (path === ':memory:' || !existsSync(path))) throw new Error('Existing database required');
    this.sqlite = new DatabaseSync(path);
    try {
      this.sqlite.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000');
      const version = this.sqlite.prepare('PRAGMA user_version').get().user_version;
      if (version === 0) {
        if (openExisting || this.sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type='table'").get()) throw new Error('Unversioned database');
        this.sqlite.exec('BEGIN IMMEDIATE');
        try { this.sqlite.exec(migration); this.sqlite.exec('PRAGMA user_version=1; COMMIT'); }
        catch (error) { if (this.sqlite.isTransaction) this.sqlite.exec('ROLLBACK'); throw error; }
      } else if (![1,2,3,4,5,6,7].includes(version)) throw new Error('Unsupported database version');
      if (f5 && this.sqlite.prepare('PRAGMA user_version').get().user_version === 1) {
        this.sqlite.exec('BEGIN IMMEDIATE');
        try { this.sqlite.exec(supportMigration); this.sqlite.exec('PRAGMA user_version=2; COMMIT'); }
        catch (error) { if (this.sqlite.isTransaction) this.sqlite.exec('ROLLBACK'); throw error; }
      }
      if (f5 && this.sqlite.prepare('PRAGMA user_version').get().user_version === 2) {
        this.sqlite.exec('BEGIN IMMEDIATE');
        try { this.sqlite.exec(contactBasisMigration); this.sqlite.exec('PRAGMA user_version=3; COMMIT'); }
        catch (error) { if (this.sqlite.isTransaction) this.sqlite.exec('ROLLBACK'); throw error; }
      }
      if (f5 && this.sqlite.prepare('PRAGMA user_version').get().user_version === 3) {
        this.sqlite.exec('BEGIN IMMEDIATE');
        try { this.sqlite.exec(savedTranslationMigration); this.sqlite.exec('PRAGMA user_version=4; COMMIT'); }
        catch (error) { if (this.sqlite.isTransaction) this.sqlite.exec('ROLLBACK'); throw error; }
      }
      if (f5 && this.sqlite.prepare('PRAGMA user_version').get().user_version === 4) {
        this.sqlite.exec('BEGIN IMMEDIATE');
        try { this.sqlite.exec(chatPurgeMigration); this.sqlite.exec('PRAGMA user_version=5; COMMIT'); }
        catch (error) { if (this.sqlite.isTransaction) this.sqlite.exec('ROLLBACK'); throw error; }
      }
      if(f5&&this.sqlite.prepare('PRAGMA user_version').get().user_version===5){
        this.sqlite.exec('BEGIN IMMEDIATE');
        try{this.sqlite.exec(repaymentMethodsMigration);this.sqlite.exec('PRAGMA user_version=6; COMMIT');}
        catch(error){if(this.sqlite.isTransaction)this.sqlite.exec('ROLLBACK');throw error;}
      }
      if(f5&&this.sqlite.prepare('PRAGMA user_version').get().user_version===6){
        this.sqlite.exec('BEGIN IMMEDIATE');
        try{this.sqlite.exec(devicePushMigration);this.sqlite.exec('PRAGMA user_version=7; COMMIT');}
        catch(error){if(this.sqlite.isTransaction)this.sqlite.exec('ROLLBACK');throw error;}
      }
      if (this.sqlite.prepare('PRAGMA foreign_key_check').all().length) throw new Error('Invalid database references');
    } catch (error) { this.sqlite.close(); throw error; }
    this.loseAck=false;this.fail=false;
  }
  close() { this.sqlite.close(); }
  prepare(sql) {return {sql,values:[],bind(...values){return {...this,values};}};}
  async batch(statements) {
    await Promise.resolve();
    if(this.fail)throw new Error('injected outage');
    this.sqlite.exec('BEGIN');
    try {
      const result=statements.map(s=>({success:true,results:this.sqlite.prepare(s.sql).all(...s.values)}));
      this.beforeCommit?.(statements);
      this.sqlite.exec('COMMIT');
      this.afterCommit?.(statements);
      if(this.loseAck&&statements.some(s=>s.sql.startsWith('UPDATE repository_meta'))){this.loseAck=false;throw new Error('injected lost acknowledgement');}
      return result;
    }catch(error){if(this.sqlite.isTransaction)this.sqlite.exec('ROLLBACK');throw error;}
  }
}
