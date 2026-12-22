/** Opt-in generation-qualified addressed cursor. Legacy clients keep their
 * numerical cursor. The marker requests the current tail without history. */
export const addressedCursorStart = 'g1';
export const anchoredAddressedCursorStart = 'g2';
export type AddressedCursor = Readonly<{ generation: string | null; sequence: number; anchor?: string; reset?: boolean }>;
export function isAddressedGeneration(value: unknown): value is string {
  return value==='initial'||typeof value==='string'&&value.length===32&&/^[a-f0-9]{32}$/.test(value);
}
export function parseAddressedCursor(value: string | null): AddressedCursor | null {
  if (value === null) return null;
  if (/^\d{1,15}$/.exec(value)?.[0]===value) return {generation:null, sequence:Number(value)};
  const anchored=/^g2(r?)\.(initial|[a-f0-9]{32})\.(0|[1-9]\d{0,15})\.([a-f0-9]{64})$/.exec(value);
  if(anchored?.[0]===value){
    const sequence=Number(anchored[3]);
    return Number.isSafeInteger(sequence)?{generation:anchored[2]!,sequence,anchor:anchored[4]!,...(anchored[1]?{reset:true}:{})}:null;
  }
  const match = /^g1\.(initial|[a-f0-9]{32})\.(0|[1-9]\d{0,15})$/.exec(value);
  if (!match||match[0]!==value) return null;
  const generation=match[1]!, sequence=Number(match[2]);
  return Number.isSafeInteger(sequence) ? {generation,sequence} : null;
}
export function formatAnchoredAddressedCursor(generation:string,sequence:number,anchor:string,reset=false):string {
  if(!/^[a-f0-9]{64}$/.test(anchor)||anchor.length!==64)throw new RangeError('Invalid addressed anchor');
  return `${reset?'g2r':'g2'}${formatAddressedCursor(generation,sequence).slice(2)}.${anchor}`;
}
export function formatAddressedCursor(generation: string, sequence: number): string {
  if (!isAddressedGeneration(generation) || !Number.isSafeInteger(sequence) || sequence<0) throw new RangeError('Invalid addressed cursor');
  return `${addressedCursorStart}.${generation}.${sequence}`;
}
