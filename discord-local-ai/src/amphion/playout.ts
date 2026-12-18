import {Readable} from "node:stream";
import Opus from "opusscript";
import {AudioPlayerStatus,createAudioPlayer,createAudioResource,StreamType,
  VoiceConnectionStatus, type VoiceConnection} from "@discordjs/voice";
import {audioReady} from "../connection.ts";
import {DISCORD,Frames,MS,Resampler,SAMPLES,stereo,type Echo} from "./audio.ts";
import type {Config,Log} from "./config.ts";

const SILENCE=Buffer.from([0xf8,0xff,0xfe]);

// Discord pulls one Opus packet per 20 ms. Encode on demand, never encode a
// whole WebSocket patch in its receive callback or buffer seconds in a pipe.
export class Playout {
  readonly player=createAudioPlayer();
  private readonly frames:Frames;
  private readonly convert:Resampler;
  private readonly queue:Buffer[]=[];
  private readonly max:number;
  private encoder?:Opus;
  private source?:Readable;
  private connection:VoiceConnection;
  private echo:Echo;
  private log:Log;
  private firstAt?:number;
  private empty=0;
  private ended=false;
  lastSpeech=0;
  constructor(c:Config,connection:VoiceConnection,echo:Echo,log:Log){
    this.connection=connection;this.echo=echo;this.log=log;
    this.frames=new Frames(c.outputHz);this.convert=new Resampler(c.outputHz,DISCORD);
    this.max=Math.floor(c.queueMs/MS);
    connection.subscribe(this.player);
    this.player.on("error",()=>{this.log("player_error");this.cut()});
    this.player.on(AudioPlayerStatus.Idle,()=>{
      this.source=undefined;this.disposeEncoder();
      if(this.queue.length)this.pump();
      else this.log("playback_idle");
    });
  }
  get active(){return !!this.source||this.queue.length>0}
  get queuedMs(){return this.queue.length*MS}
  start(){
    this.frames.reset();this.firstAt=performance.now();this.ended=false;
  }
  private enqueue(frame:Buffer){
    if(this.queue.length>=this.max){this.queue.shift();this.drops++}
    this.queue.push(frame);
  }
  private drops=0;
  audio(chunk:Buffer){
    this.firstAt??=performance.now();
    this.frames.feed(chunk,f=>this.enqueue(f));
    if(this.drops){
      this.log("output_overflow",{dropped_ms:this.drops*MS});this.drops=0;this.convert.reset();
    }
    this.pump();
  }
  done(){
    this.frames.finish(f=>this.enqueue(f));this.ended=true;this.pump();
  }
  pump(){
    if(this.source||!this.queue.length||!audioReady(this.connection))return;
    this.empty=0;
    this.encoder=new Opus(DISCORD,2,Opus.Application.AUDIO);
    const stream=new Readable({objectMode:true,highWaterMark:1,read:()=>{
      if(stream!==this.source||!this.encoder)return;
      try{
        const frame=this.queue.shift();
        if(!frame){
          // Conceal short network gaps, then let Discord go idle. A future
          // patch starts a new resource on the same player.
          stream.push(!this.ended&&++this.empty<=4?SILENCE:null);return;
        }
        this.empty=0;
        const pcm=this.convert.frame(frame);
        this.echo.add(pcm,performance.now());
        stream.push(this.encoder.encode(stereo(pcm),SAMPLES));
      }catch{stream.destroy(Error("Opus encoding failed"))}
    }});
    this.source=stream;
    this.player.play(createAudioResource(stream,{inputType:StreamType.Opus,silencePaddingFrames:1}));
    if(this.firstAt!==undefined){
      const now=performance.now();
      this.log("playback_start",{buffer_ms:this.queuedMs,reply_to_player_ms:Math.round(now-this.firstAt),
        ...(this.lastSpeech?{speech_to_player_ms:Math.round(now-this.lastSpeech)}:{})});
      this.firstAt=undefined;
    }
  }
  private disposeEncoder(){this.encoder?.delete();this.encoder=undefined}
  cut(){
    const dropped=this.queuedMs, wasActive=this.active;
    this.queue.length=0;this.frames.reset();this.convert.reset();this.firstAt=undefined;
    const source=this.source;
    this.source=undefined;
    this.player.stop(true);
    source?.destroy();this.disposeEncoder();
    if(wasActive){
      // Overwrite any packet already prepared for the next Discord dispatch.
      // Packets already sent to remote clients cannot be retracted.
      if(this.connection.state.status===VoiceConnectionStatus.Ready){
        this.connection.prepareAudioPacket(SILENCE);
        this.connection.setSpeaking(false);
      }
      this.log("playback_cut",{dropped_ms:dropped});
    }
  }
}
