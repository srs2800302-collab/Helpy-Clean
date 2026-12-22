import { CodecError, pack, unpack } from './d1-codec.js';

interface Payloads {
  job_payload: string;
  reservation_payload: string;
}

interface ActiveTimer {
  active_due_at: number | null;
  active_cycle_index: number | null;
  active_policy_version: string | null;
}

type Fields = Record<string, unknown>;
function fields(value: unknown): Fields {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CodecError();
  return value as Fields;
}

function number(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new CodecError();
  return value;
}

function active(state: string, payloads: Payloads) {
  const publication = state === 'published';
  if (!publication && state !== 'reserved') return null;
  const column = publication ? 'job_payload' : 'reservation_payload';
  const body = fields(unpack(payloads[column]));
  const cycle = publication ? fields(Array.isArray(body.cycles) && body.cycles.at(-1)) : null;
  const countdown = (cycle ?? body).countdown;
  if (countdown === null) return null;
  const timer = fields(countdown);
  if (!Object.hasOwn(timer,'deadline') || !Object.hasOwn(timer,'policyVersion') ||
      (cycle && !Object.hasOwn(cycle,'index'))) throw new CodecError();
  return {body, column, timer, cycle} as const;
}

export function splitActiveTimer(state: string, payloads: Payloads): Payloads & ActiveTimer {
  const source = active(state, payloads);
  if (!source) return {...payloads, active_due_at:null, active_cycle_index:null, active_policy_version:null};
  const {body, column, cycle, timer} = source;
  const active_due_at = number(timer.deadline);
  const active_cycle_index = cycle ? number(cycle.index) : null;
  const active_policy_version = timer.policyVersion;
  if (typeof active_policy_version !== 'string') throw new CodecError();
  // Keep each key at its original position as a tagged absent value.
  timer.deadline = timer.policyVersion = undefined;
  if (cycle) cycle.index = undefined;
  return {...payloads, [column]:pack(body), active_due_at, active_cycle_index, active_policy_version};
}

export function restoreActiveTimer(state: string, row: Payloads & ActiveTimer): Payloads {
  const payloads = {job_payload:row.job_payload, reservation_payload:row.reservation_payload};
  const source = active(state, payloads);
  if (!source) {
    if (row.active_due_at !== null || row.active_cycle_index !== null || row.active_policy_version !== null) throw new CodecError();
    return payloads;
  }
  const {body, column, cycle, timer} = source;
  if (timer.deadline !== undefined || timer.policyVersion !== undefined || typeof row.active_policy_version !== 'string' ||
      (cycle ? cycle.index !== undefined : row.active_cycle_index !== null)) throw new CodecError();
  timer.deadline = number(row.active_due_at);
  timer.policyVersion = row.active_policy_version;
  if (cycle) cycle.index = number(row.active_cycle_index);
  payloads[column] = pack(body);
  return payloads;
}
