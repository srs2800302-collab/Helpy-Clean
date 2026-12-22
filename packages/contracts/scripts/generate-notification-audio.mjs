import { mkdir, writeFile } from 'node:fs/promises';
import { notificationSignal } from '../dist/src/index.js';

const out=new URL('../../../apps/mobile/android/app/src/main/res/raw/',import.meta.url);
await mkdir(out,{recursive:true});
const rate=44100;
for(const name of ['single','double']){
  const offsets=name==='double'?[0,notificationSignal.repeatOffset]:[0];
  const samples=Math.round((offsets.at(-1)+notificationSignal.duration)*rate);
  const wav=Buffer.alloc(44+samples*2);
  wav.write('RIFF',0);wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);
  wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);
  wav.writeUInt32LE(rate,24);wav.writeUInt32LE(rate*2,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);
  wav.write('data',36);wav.writeUInt32LE(samples*2,40);
  for(let i=0;i<samples;i++){
    let value=0;
    for(const offset of offsets)for(const tone of notificationSignal.tones){
      const time=i/rate-offset-tone.start;
      if(time>=0&&time<tone.duration)value+=0.13*Math.min(1,time/0.012,(tone.duration-time)/0.045)*Math.sin(2*Math.PI*tone.frequency*time);
    }
    wav.writeInt16LE(Math.round(value*32767),44+i*2);
  }
  await writeFile(new URL(`helpy_${name}.wav`,out),wav);
}
