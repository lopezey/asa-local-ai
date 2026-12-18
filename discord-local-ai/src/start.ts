import {spawn, spawnSync, type ChildProcess} from "node:child_process";
import {existsSync} from "node:fs";
import {setTimeout as delay} from "node:timers/promises";
import {detectHardwareProfile} from "./hardware.ts";
import {health,listInstalledModels,model,ollama,setActiveModel,warmModel} from "./local.ts";

// Only the Discord client needs the token. Keep it out of local model processes.
const {DISCORD_TOKEN,DISCORD_GUILD_ID,AMPHION_API_KEY,...env}=process.env;
const isWin=process.platform==="win32";
const defaultOllama=isWin&&process.env.LOCALAPPDATA?process.env.LOCALAPPDATA+"\\Programs\\Ollama\\ollama.exe":"";
const ollamaBin=defaultOllama&&existsSync(defaultOllama)?defaultOllama:(isWin?"ollama.exe":"ollama");
const pythonBin=existsSync(isWin?".venv/Scripts/python.exe":".venv/bin/python")
  ?(isWin?".venv/Scripts/python.exe":".venv/bin/python")
  :(isWin?"python.exe":"python3");
const children:ChildProcess[]=[];
process.on("exit",()=>{for(const child of children) child.kill()});
process.on("SIGINT",()=>process.exit(0));
process.on("SIGTERM",()=>process.exit(0));

async function available(url:string){
  try{return (await fetch(url,{signal:AbortSignal.timeout(1500)})).ok}
  catch{return false}
}
function isLoopback(url:string){
  const host=new URL(url).hostname;
  return host==="127.0.0.1"||host==="localhost"||host==="[::1]";
}
async function ensureService(name:string,url:string,command:string,args:string[],extraEnv:NodeJS.ProcessEnv=env){
  if(await available(url)) return;
  if(!isLoopback(url)){
    console.log("Waiting for remote "+name+" at "+url+"...");
    for(let i=0;i<180;i++){
      await delay(1000);
      if(await available(url)) return;
    }
    throw Error(name+" did not become reachable at "+url);
  }
  console.log("Starting "+name+"...");
  const isOllama=command.toLowerCase().endsWith("ollama.exe")||command.endsWith("/ollama")||command==="ollama";
  const child=spawn(command,args,{env:isOllama?{...extraEnv,OLLAMA_HOST:new URL(ollama).host,OLLAMA_VULKAN:"1"}:extraEnv,stdio:"inherit",windowsHide:true});
  children.push(child);
  child.on("error",()=>{console.error("Could not start "+name+". Check the installation.");process.exit(1)});
  for(let i=0;i<300;i++){
    if(child.exitCode!==null) throw Error(name+" stopped during startup.");
    await delay(1000);
    if(await available(url)) return;
  }
  throw Error(name+" did not become ready in five minutes.");
}

async function ensureModelPulled(target:string){
  const installed=await listInstalledModels();
  if(installed.some(x=>x===target||x===target+":latest")) return;
  console.log("Downloading model "+target+" (first run)...");
  const r=await fetch(ollama+"/api/pull",{
    method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({model:target,stream:false}),
    signal:AbortSignal.timeout(600000)
  });
  if(!r.ok) throw Error("Failed to pull "+target+" ("+r.status+")");
}

try{
  if(!DISCORD_TOKEN||!DISCORD_GUILD_ID) throw Error("Set DISCORD_TOKEN and DISCORD_GUILD_ID in .env.");
  if(env.VOICE_BACKEND==="amphion"){
    console.log("Using AmphionLive. Connecting to Discord.");
  }else{
    if(env.VOICE_BACKEND && env.VOICE_BACKEND!=="local")throw Error("Unknown VOICE_BACKEND");
    const hw=detectHardwareProfile();
    if(!env.OLLAMA_MODEL||env.OLLAMA_MODEL==="auto"){
      setActiveModel(hw.recommendedModel);
      console.log(`Hardware profile [${hw.tier}]: ${hw.gpuName}, ${hw.ramGb} GB RAM -> using ${hw.recommendedModel} + Whisper ${hw.recommendedWhisper}`);
    }
    const speechEnv={...env};
    if(!speechEnv.WHISPER_MODEL||speechEnv.WHISPER_MODEL==="auto"){
      speechEnv.WHISPER_MODEL=hw.recommendedWhisper;
    }
    await ensureService("Ollama",ollama+"/api/tags",ollamaBin,["serve"],speechEnv);
    await ensureModelPulled(model);
    await ensureService("speech server","http://127.0.0.1:"+(env.SPEECH_PORT||8765)+"/health",
      pythonBin,["-u","speech/server.py"],speechEnv);
    const info=await health();
    if(!info.voices.includes(env.VOICE||"af_heart")) throw Error("Unknown VOICE in .env.");
    console.log("Loading conversation model ("+model+")...");
    await warmModel();
    console.log("Local AI and speech ready. Connecting to Discord. Press Ctrl+C to stop.");
  }
  await import("./index.ts");
  if(process.exitCode) process.exit(1);
}catch(err){
  console.error("Startup failed:",(err as Error).message);
  process.exit(1);
}
