import { notificationSignal } from '@helpy/contracts';
import type { AdminApi } from '../application/catalog-workspace.ts';

export class NotificationSound {
  private audio: AudioContext | undefined;
  private after: string | null = null;
  private active = false;
  private accessScope = '';
  private epoch = 0;
  private polling = false;
  private readonly seen = new Set<string>();
  private readonly scheduled = new Set<OscillatorNode>();
  private readonly document: Document;
  private readonly api: AdminApi;
  private readonly openChat: () => string | null;

  constructor(document: Document, api: AdminApi, openChat: () => string | null) {
    this.document = document;
    this.api = api;
    this.openChat = openChat;
    document.addEventListener('pointerdown',this.unlock);
    document.addEventListener('keydown',this.unlock);
  }
  private readonly unlock=(event:Event)=>{
    if(!this.active||!event.isTrusted)return;
    try{this.audio??=new AudioContext();if(this.audio.state!=='running')void this.audio.resume().catch(()=>{});}catch{/* Browser may not offer audio. */}
  };
  setActive(value:boolean,accessScope='') {
    if(!value)accessScope='';
    if(value===this.active&&accessScope===this.accessScope)return;
    this.accessScope=accessScope;
    this.active=value;this.invalidateCursor();
    if(value)void this.poll();
  }
  invalidateCursor():void {
    this.epoch++;this.after=null;this.polling=false;this.seen.clear();
    for(const node of this.scheduled){try{node.stop();}catch{/* Already ended. */}}
  }
  async poll(unchangedCursor:string|null=null) {
    if(!this.active||this.polling||this.document.hidden)return;
    // Synchronization never depends on sound. The independently admitted
    // sound cursor may skip its query only when the latest data check proved
    // the same global sequence has no new events.
    if(unchangedCursor!==null&&this.after===unchangedCursor)return;
    const epoch=this.epoch;this.polling=true;
    try{
      const value=await this.api.query({type:'notification_updates',after:this.after});
      if(epoch!==this.epoch||value.type!=='notification_updates')return;
      const first=this.after===null;this.after=value.after;
      if(first)return;
      let priority:'silent'|'single'|'double'='silent';
      for(const event of value.events){
        if(this.seen.has(event.id))continue;
        this.seen.add(event.id);
        if(event.chatId&&event.chatId===this.openChat()&&this.document.hasFocus())continue;
        if(event.priority==='double'||event.priority==='single'&&priority==='silent')priority=event.priority;
      }
      while(this.seen.size>512)this.seen.delete(this.seen.values().next().value!);
      if(priority!=='silent'&&!this.document.hidden)this.play(priority==='double');
    }catch{/* No signal for an unconfirmed update. */}
    finally{if(epoch===this.epoch)this.polling=false;}
  }
  private play(twice:boolean) {
    const audio=this.audio;if(!audio||audio.state!=='running')return;
    const start=audio.currentTime+0.01;
    for(const offset of twice?[0,notificationSignal.repeatOffset]:[0])for(const tone of notificationSignal.tones){
      const oscillator=audio.createOscillator(),gain=audio.createGain(),at=start+offset+tone.start,end=at+tone.duration;
      gain.gain.setValueAtTime(0,at);gain.gain.linearRampToValueAtTime(0.13,at+0.012);
      gain.gain.setValueAtTime(0.13,end-0.045);gain.gain.linearRampToValueAtTime(0,end);
      oscillator.type='sine';oscillator.frequency.value=tone.frequency;oscillator.connect(gain);gain.connect(audio.destination);
      this.scheduled.add(oscillator);oscillator.onended=()=>{oscillator.disconnect();gain.disconnect();this.scheduled.delete(oscillator);};
      oscillator.start(at);oscillator.stop(end);
    }
  }
  dispose(){this.setActive(false);this.document.removeEventListener('pointerdown',this.unlock);this.document.removeEventListener('keydown',this.unlock);void this.audio?.close().catch(()=>{});}
}
