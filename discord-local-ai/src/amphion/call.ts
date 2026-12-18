import Opus from "opusscript";
import type {VoiceBasedChannel} from "discord.js";
import {EndBehaviorType,VoiceConnectionStatus,type VoiceConnection} from "@discordjs/voice";
import {audioReady,watchConnection} from "../connection.ts";
import {DISCORD,Floor,Frames,MS,Resampler} from "./audio.ts";
import {allowed,type Config,type Log} from "./config.ts";
import {Playout} from "./playout.ts";
import {DuplexSocket} from "./socket.ts";

export class AmphionCall {
  readonly channel:VoiceBasedChannel;
  private readonly connection:VoiceConnection;
  private readonly c:Config;
  private readonly floor:Floor;
  private readonly input:Resampler;
  private readonly silence:Buffer;
  private readonly output:Playout;
  private readonly socket:DuplexSocket;
  private readonly streams=new Map<string,()=>void>();
  private readonly onEnd:(reason:string)=>void;
  private readonly log:Log;
  private tickTimer?:NodeJS.Timeout;
  private readonly deadline:NodeJS.Timeout;
  private next=performance.now();
  private owner?:string;
  private speaking=false;
  private closed=false;

  constructor(channel:VoiceBasedChannel,connection:VoiceConnection,config:Config,onEnd:(reason:string)=>void,logger?:Log){
    this.channel=channel;this.connection=connection;this.c=config;this.onEnd=onEnd;
    this.log=logger??((event,fields)=>console.log(JSON.stringify({at:new Date().toISOString(),event,...fields})));
    this.floor=new Floor(config);
    this.input=new Resampler(DISCORD,config.inputHz);
    this.silence=Buffer.alloc(config.inputHz/50*2);
    this.output=new Playout(config,connection,this.floor.echo,this.log);
    this.socket=new DuplexSocket(config,{
      start:()=>this.output.start(),
      audio:bytes=>this.output.audio(bytes),
      done:()=>this.output.done(),
      cut:()=>this.output.cut(),
      reset:()=>{
        this.output.cut();this.input.reset();this.floor.clear();
        this.owner=undefined;this.speaking=false;this.output.lastSpeech=0;
      }
    },this.log);
    connection.receiver.speaking.on("start",this.capture);
    connection.on("stateChange",(_,state)=>{
      if(this.closed)return;
      if(state.status!==VoiceConnectionStatus.Ready){
        this.socket.close();this.stopStreams();
      }else if(this.voiceAvailable())this.socket.open();
    });
    watchConnection(connection,reason=>this.close(reason),this.log);
    this.deadline=setTimeout(()=>this.close("session time limit"),
      Math.max(1,Number(process.env.MAX_SESSION_MINUTES)||180)*60000);
    this.log("call_start",{frame_ms:MS,policy:config.policy});
    this.tick();
  }
  get ready(){return !this.closed}
  private voiceAvailable(){
    return audioReady(this.connection)&&this.channel.guild.members.me?.voice.channelId===this.channel.id;
  }
  // Real-time clock, including silence. Never replay a long burst after a
  // stalled event loop. A caller can interrupt without waiting on this timer.
  private tick=()=>{
    if(this.closed)return;
    const now=performance.now();
    if(this.voiceAvailable()){
      this.socket.open();
      if(this.socket.ready){
        const f=this.floor.tick(now);
        if(f.owner!==this.owner){
          this.owner=f.owner;this.input.reset();
          this.log("floor_change",{occupied:!!this.owner});
        }
        if(f.voiced)this.output.lastSpeech=now;
        if(f.voiced!==this.speaking){
          this.speaking=f.voiced;this.log(f.voiced?"speech_start":"speech_end");
        }
        this.socket.mic(f.pcm?this.input.frame(f.pcm):this.silence);
        this.output.pump();
      }
      // A stream may already be speaking when the session becomes ready.
      if(this.socket.ready){
        for(const id of this.connection.receiver.speaking.users.keys()){
          if(this.streams.size>=this.c.maxUsers)break;
          this.capture(id);
        }
      }
    }else if(this.socket.ready){
      this.socket.close();this.stopStreams();
    }
    this.next+=MS;
    if(now-this.next>MS){this.log("clock_skip",{late_ms:Math.round(now-this.next)});this.next=now+MS}
    this.tickTimer=setTimeout(this.tick,Math.max(1,Math.round(this.next-performance.now())));
  };
  private capture=(id:string)=>{
    if(this.closed||!this.socket.ready||this.streams.has(id)||this.streams.size>=this.c.maxUsers)return;
    const voice=this.channel.guild.voiceStates.cache.get(id);
    const member=voice?.channelId===this.channel.id?voice.member:null;
    if(!member||!allowed(this.c,id,this.channel.client.user.id,member.user.bot))return;
    const stream=this.connection.receiver.subscribe(id,{end:{behavior:EndBehaviorType.AfterInactivity,duration:500}});
    // Libopus decodes stereo packets straight to mono at the requested rate.
    const decoder=new Opus(DISCORD,1,Opus.Application.VOIP);
    const frames=new Frames(DISCORD);
    let stopped=false;
    const stop=()=>{
      if(stopped)return;
      stopped=true;this.streams.delete(id);this.floor.remove(id);
      stream.destroy();decoder.delete();
    };
    this.streams.set(id,stop);
    stream.once("error",()=>{this.log("receive_error");stop()});
    stream.once("close",stop);
    stream.on("data",(packet:Buffer)=>{
      if(stopped||!this.socket.ready||!this.voiceAvailable())return;
      if(this.channel.guild.voiceStates.cache.get(id)?.channelId!==this.channel.id){stop();return}
      if(!packet.length||packet.length>Opus.MAX_PACKET_SIZE)return;
      try{
        frames.feed(decoder.decode(packet),pcm=>{
          const now=performance.now();
          const interrupt=this.floor.put(id,pcm,now);
          if(interrupt&&this.output.active){
            this.socket.interrupt();
            this.log("barge_cut",{cut_ms:Math.round(performance.now()-(this.floor.onset(id)??now))});
          }
        });
      }catch{this.log("decode_error");stop()}
    });
  };
  private stopStreams(){for(const stop of this.streams.values())stop()}
  userLeft(id:string){this.streams.get(id)?.();this.floor.remove(id)}
  leaveIfEmpty(){if(!this.channel.members.some(m=>!m.user.bot))this.close("voice channel empty")}
  ask(_name:string,text:string){this.socket.ask(text)}
  status(){
    return "AmphionLive | "+(this.socket.ready?"Streaming":"Connecting")+" | "+
      this.streams.size+" mic streams | "+this.output.queuedMs+" ms queued";
  }
  close(reason="bot shutdown"){
    if(this.closed)return;
    this.closed=true;clearTimeout(this.tickTimer);clearTimeout(this.deadline);
    this.connection.receiver.speaking.off("start",this.capture);
    this.stopStreams();this.socket.close();
    if(this.connection.state.status!==VoiceConnectionStatus.Destroyed)this.connection.destroy();
    this.log("call_end",{reason});this.onEnd(reason);
  }
}
