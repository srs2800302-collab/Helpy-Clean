import type { Result } from '../domain/core.js';
export interface AdministrativeAction {readonly action:string;readonly userId?:string|undefined;readonly permissions?:readonly string[]|undefined;readonly expiresAt?:number|null|undefined;readonly seats?:number|undefined;readonly proof?:string|undefined;readonly address?:string|undefined;readonly enabled?:boolean|undefined;readonly secret?:string|undefined}
export interface AdministrationView {readonly level:'superadmin'|'administrator';readonly canManage:boolean;readonly scope:readonly string[];readonly expiresAt:number|null;readonly stepUpUntil:number;readonly seats:number;readonly staff:readonly {readonly userId:string;readonly active:boolean;readonly permissions:readonly string[];readonly delegation:{readonly permissions:readonly string[];readonly expiresAt:number|null;readonly expiredAt:number|null}|null}[];readonly email:{readonly address:string;readonly enabled:boolean;readonly verified:boolean;readonly revision:number}|null}

export interface AdministrativeSettingsAccessPort {
  /** The authority verifies an individual secret and binds admission to this session. */
  stepUp(session: string, secret: string, operationId: string): Promise<Result<{ readonly expiresAt: number }>>;
  administration?(session:string,operationId:string,action:AdministrativeAction):Promise<Result<AdministrationView>>;
}
