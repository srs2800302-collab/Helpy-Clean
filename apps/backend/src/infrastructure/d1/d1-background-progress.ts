import { validBackgroundWindow } from '../../application/background-runner.js';
import type { BackgroundCheckpoint, BackgroundProgress, BackgroundProgressPort, BackgroundReport, BackgroundWindow } from '../../application/background-runner.js';
import { failureCodes } from '../../domain/core.js';
import type { Database } from './d1-atomic-repository.js';
import { assertD1Row } from './d1-limits.js';
import { pack, unpack, codecVersion } from './d1-codec.js';
import { admittedRepositoryMetadata, repositoryMetadataSql } from './d1-atomic-repository.js';

export function validOutcomes(outcomes: BackgroundReport['outcomes']): boolean {
  return Array.isArray(outcomes) && outcomes.length <= 128 && outcomes.every(outcome => outcome && Object.keys(outcome).length === 2 &&
    typeof outcome.id === 'string' && /^[a-f0-9]{64}$/.test(outcome.id) &&
    (outcome.code === 'applied' || outcome.code === 'delivery_pending' || outcome.code === 'delivery_failed' || outcome.code === 'delivery_accepted' || outcome.code === 'delivery_unknown' || outcome.code === 'financial_pending' || failureCodes.includes(outcome.code)));
}

export class D1BackgroundProgress implements BackgroundProgressPort {
  constructor(private readonly db: Database) {}
  private checkpointStatement(){return this.db.prepare("SELECT value_payload,revision FROM infrastructure_settings WHERE setting_key='background:progress:v1'");}
  async read(): Promise<BackgroundProgress> {
    const rows=await this.db.batch([this.checkpointStatement()]);
    if(rows.length!==1)throw new Error('Background checkpoint unavailable');
    return this.decode(rows[0]!);
  }
  async readForTick():Promise<BackgroundCheckpoint>{
    const results=await this.db.batch([this.db.prepare(repositoryMetadataSql+" AND NOT EXISTS(SELECT 1 FROM infrastructure_settings WHERE setting_key='transfer:source-pin')"),this.checkpointStatement()]);
    if(results.length!==2||!results[0]!.success)throw new Error('Background checkpoint unavailable');
    return {...this.decode(results[1]!),admission:admittedRepositoryMetadata(results[0]!.results).admission};
  }
  private decode(result:Awaited<ReturnType<Database['batch']>>[number]):BackgroundProgress {
    if(!result.success||result.results.length>1)throw new Error('Background checkpoint unavailable');
    const row=result.results[0];
    if (!row) return { revision: 0, cursor: null };
    const value = unpack<{ cursor: string | null; at: number; outcomes: BackgroundReport['outcomes'];window?:BackgroundWindow }>(row.value_payload);
    if (!Number.isSafeInteger(row.revision) || Number(row.revision) < 1 || !value || Object.keys(value).length !== (value.window===undefined?3:4) || !Number.isSafeInteger(value.at) || value.at < 0 ||
        !validOutcomes(value.outcomes) ||
        value.cursor !== null && (typeof value.cursor !== 'string' || !/^[a-f0-9]{64}$/.test(value.cursor))||
        value.window!==undefined&&!validBackgroundWindow(value.window)) throw new Error('Background checkpoint unavailable');
    return { revision: Number(row.revision), cursor: value.cursor,...(value.window?{window:value.window}:{}) };
  }
  async advance(revision: number, cursor: string | null, at: number, outcomes: BackgroundReport['outcomes'],traversal?:{admission?:string|null;window?:BackgroundWindow}): Promise<boolean> {
    if (!Number.isSafeInteger(revision) || revision < 0 || revision >= Number.MAX_SAFE_INTEGER || cursor !== null && !/^[a-f0-9]{64}$/.test(cursor)) throw new Error('Invalid background checkpoint');
    if (!Number.isSafeInteger(at) || at < 0 || !validOutcomes(outcomes)||traversal?.window!==undefined&&!validBackgroundWindow(traversal.window)) throw new Error('Invalid background checkpoint');
    const payload = pack({ cursor, at, outcomes,...(traversal?.window?{window:traversal.window}:{}) }); assertD1Row({ setting_key: 'background:progress:v1', value_payload: payload, revision: revision + 1 });
    let admission=traversal?.admission;
    if(admission===undefined){
      const meta=await this.db.batch([this.db.prepare(repositoryMetadataSql+" AND NOT EXISTS(SELECT 1 FROM infrastructure_settings WHERE setting_key='transfer:source-pin')")]);
      if(meta.length!==1||!meta[0]!.success)throw new Error('Background checkpoint unavailable');
      admission=admittedRepositoryMetadata(meta[0]!.results).admission;
    }
    // The checkpoint is outside the domain projection. Its own revision is
    // sufficient for CAS; recheck the transfer fence in the same SQL write.
    const result=await this.db.batch([this.db.prepare(`INSERT INTO infrastructure_settings(setting_key,value_payload,revision)
      SELECT 'background:progress:v1',?,?
      WHERE EXISTS(SELECT 1 FROM repository_meta WHERE id='core' AND codec_version=? AND commit_token IS NULL)
        AND (SELECT value_payload FROM infrastructure_settings WHERE setting_key='transfer:admission') IS ?
        AND NOT EXISTS(SELECT 1 FROM infrastructure_settings WHERE setting_key IN('transfer:source-pin','transfer:retired'))
        AND (?=0 OR EXISTS(SELECT 1 FROM infrastructure_settings WHERE setting_key='background:progress:v1' AND revision=?))
      ON CONFLICT(setting_key) DO UPDATE SET value_payload=excluded.value_payload,revision=excluded.revision
        WHERE infrastructure_settings.revision=? RETURNING revision`)
       .bind(payload,revision+1,codecVersion,admission,revision,revision,revision)]);
    if(result.length!==1||!result[0]!.success||result[0]!.results.length>1)throw new Error('Background checkpoint unavailable');
    return result[0]!.results.length===1&&result[0]!.results[0]!.revision===revision+1;
  }
}
