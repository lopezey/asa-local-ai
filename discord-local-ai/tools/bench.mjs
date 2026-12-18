// No Discord traffic or real user audio. Run from the bot folder with npm run bench.
import {mock} from "node:test";
import assert from "node:assert/strict";
import {EventEmitter} from "node:events";
import {Readable} from "node:stream";
import {setTimeout as wait} from "node:timers/promises";
import {Client,Collection,ChannelType,Events} from "discord.js";
import * as voice from "@discordjs/voice";
import {upsample} from "../src/audio.ts";
import {synthesize} from "../src/local.ts";
import {writeFileSync,mkdirSync} from "node:fs";
import {resolve} from "node:path";
import {pathToFileURL} from "node:url";

const settings={...process.env};
let client,connection;
Client.prototype.login=async function(){client=this;return "test"};
mock.module("@discordjs/voice",{exports:{...voice,joinVoiceChannel:()=>connection}});
const variants=[];
async function load(label,root,env){
  Object.assign(process.env,env,{MODE:"active",DISCORD_TOKEN:"test-"+label,DISCORD_GUILD_ID:"test"});
  await import(pathToFileURL(resolve(root,"src/index.ts")).href);
  const handler=client.listeners(Events.InteractionCreate)[0];
  variants.push({label,handler,env,client});
}
if(settings.BENCH_BASE)await load("before",settings.BENCH_BASE,{
  VOICE:"af_heart",VOICE_SPEED:"1.05",SPEECH_PORT:"8765",OLLAMA_PORT:"11434"
});
await load("current",".",{VOICE:settings.VOICE||"af_heart",VOICE_SPEED:settings.VOICE_SPEED||"1.05",
  SPEECH_PORT:settings.SPEECH_PORT||"8765",OLLAMA_PORT:settings.OLLAMA_PORT||"11434"});

const channel={id:"vc",type:ChannelType.GuildVoice,guild:{id:"test",members:{}},
  members:new Collection(),joinable:true,speakable:true};
channel.members.set("1",{id:"1",user:{bot:false},voice:{channel},displayName:"Test"});
const input=await synthesize("Hey Ah-sa, should I push or wait for the team?","af_heart",AbortSignal.timeout(15000));
const stream=voice.createAudioResource(Readable.from([upsample(input)]),{inputType:voice.StreamType.Raw});
const packets=[];
for await(const packet of stream.playStream)packets.push(packet);
assert.ok(packets.length>20);
async function until(predicate){
  const limit=performance.now()+45000;
  while(!predicate()){if(performance.now()>limit)throw Error("No audio within 45s");await wait(10)}
}
async function trial({handler,env}){
  Object.assign(process.env,env);
  let audio,player,first=0,count=0,subscribers=0,privateJoin=false,cleared=false;
  const speaking=new EventEmitter();
  connection=Object.assign(new EventEmitter(),{
    state:{status:"ready",networking:{state:{code:voice.NetworkingStatusCode.Ready}}},
    receiver:{speaking,subscribe:(_,opts)=>audio=new voice.AudioReceiveStream(opts)},
    subscribe(p){subscribers++;player=p;return p.subscribe(this)},
    prepareAudioPacket(p){if(p.length>3){first||=performance.now();count++}},
    dispatchAudio(){},setSpeaking(){},destroy(){this.state.status="destroyed"}
  });
  const run=commandName=>handler({commandName,isChatInputCommand:()=>true,guildId:"test",inGuild:()=>true,
    user:{id:"1"},guild:{members:{fetch:async()=>channel.members.get("1")}},
    deferReply:async opts=>{privateJoin=opts?.flags===64},deleteReply:async()=>{cleared=true},
    editReply:async()=>{},reply:async()=>{}});
  try{
    await run("join");
    assert.equal(subscribers,1);
    assert.ok(privateJoin&&cleared);
    await until(()=>count>5&&player.state.status==="idle");
    first=count=0;
    speaking.emit("start","1");
    for(const packet of packets)audio.push(packet);
    const start=performance.now();
    await until(()=>count>=5);
    return Math.round(first-start);
  }finally{await run("leave")}
}
const rows=[];
for(let i=0;i<=5;i++){
  for(const variant of variants){
    try{
      const ms=await trial(variant);
      console.log(variant.label,i?"trial "+i:"warmup",ms,"ms");
      if(i)rows.push({version:variant.label,trial:i,ms});
    }catch(e){
      rows.push({version:variant.label,trial:i,error:e.message});process.exitCode=1;
      console.error(e.message);
    }
  }
}
for(const {label,client} of variants){
  client.destroy();
  const values=rows.filter(r=>r.version===label&&r.ms).map(r=>r.ms).sort((a,b)=>a-b);
  console.log(label,{successes:values.length,median:values[2],min:values[0],max:values.at(-1)});
}
mkdirSync("benchmarks",{recursive:true});
const file="benchmarks/voice-"+Date.now()+".json";
writeFileSync(file,JSON.stringify({metric:"Last input Opus packet to first output voice packet, ms. Active mode, simulated Discord.",rows},null,2));
console.log(file);
