import type {Language} from '@helpy/contracts';

export function exactFraction(numerator:bigint,denominator:bigint):string{
  if(denominator<=0n)return '';
  let a=numerator,b=denominator;while(b){const remainder=a%b;a=b;b=remainder;}numerator/=a||1n;denominator/=a||1n;
  if(denominator===1n)return numerator.toString();
  let remaining=denominator;while(remaining%2n===0n)remaining/=2n;while(remaining%5n===0n)remaining/=5n;
  if(remaining!==1n)return `${numerator}/${denominator}`;
  let fraction='',remainder=numerator%denominator;while(remainder){remainder*=10n;fraction+=String(remainder/denominator);remainder%=denominator;}
  return `${numerator/denominator}.${fraction}`;
}
export function parseExact(raw:string):{numerator:bigint;denominator:bigint}|null{
  const fraction=/^(\d+)\/(\d+)$/.exec(raw);if(fraction){const denominator=BigInt(fraction[2]!);return denominator?{numerator:BigInt(fraction[1]!),denominator}:null;}
  const decimal=/^(\d+)(?:\.(\d+))?$/.exec(raw);return decimal?{numerator:BigInt(decimal[1]!+(decimal[2]??'')),denominator:10n**BigInt(decimal[2]?.length??0)}:null;
}
export function scaledInput(raw:string,factor:number):number|string{
  const value=parseExact(raw);if(!value)return raw;const numerator=value.numerator*BigInt(factor);if(numerator%value.denominator)return raw;const result=numerator/value.denominator;return result<=BigInt(Number.MAX_SAFE_INTEGER)?Number(result):raw;
}
export function retentionUnit(language:Language,unit:'days'|'years',value:string):string{
  const exact=parseExact(value),count=exact?Number(exact.numerator)/Number(exact.denominator):NaN;
  if(language==='th')return unit==='days'?'วัน':'ปี';if(language==='en')return unit==='days'?count===1?'day':'days':count===1?'year':'years';
  const plural=new Intl.PluralRules('ru').select(count);return unit==='days'?plural==='one'?'день':plural==='few'?'дня':plural==='many'?'дней':'дня':plural==='one'?'год':plural==='few'?'года':plural==='many'?'лет':'года';
}

export function durationUnit(language:Language,unit:'hours'|'minutes',value:string):string{
  const exact=parseExact(value),count=exact?Number(exact.numerator)/Number(exact.denominator):NaN;
  if(language==='th')return unit==='hours'?'ชั่วโมง':'นาที';
  if(language==='en')return unit==='hours'?count===1?'hour':'hours':count===1?'minute':'minutes';
  const form=new Intl.PluralRules('ru').select(count);
  return unit==='hours'?form==='one'?'час':form==='many'?'часов':'часа':form==='one'?'минута':form==='many'?'минут':'минуты';
}
