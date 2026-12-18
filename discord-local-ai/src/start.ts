import {spawn, type ChildProcess} from "node:child_process";
import {existsSync} from "node:fs";
import {setTimeout as delay} from "node:timers/promises";
import {health,ollama,warmModel} from "./local.ts";

// Only the Discord client needs the token. Keep it out of local model processes.
const {DISCORD_TOKEN,DISCORD_GUILD_ID,AMPHION_API_KEY,...env}=process.env;
const defaultOllama=process.env.LOCALAPPDATA?process.env.LOCALAPPDATA+"\\Programs\\Ollama\\ollama.exe":"";
const ollamaBin=defaultOllama&&existsSync(defaultOllama)?defaultOllama:"ollama.exe";
const children:ChildProcess[]=[];
process.on("exit",()=>{for(const child of children) child.kill()});
process.on("SIGINT",()=>process.exit(0));
process.on("SIGTERM",()=>process.exit(0));

async function available(url:string){
  try{return (await fetch(url,{signal:AbortSignal.timeout(1500)})).ok}
  catch{return false}
}
async function ensureService(name:string,url:string,command:string,args:string[]){
  if(await available(url)) return;
  console.log("Starting "+name+"...");
  const isOllama=command.toLowerCase().endsWith("ollama.exe");
  const child=spawn(command,args,{env:isOllama?{...env,OLLAMA_HOST:new URL(ollama).host,OLLAMA_VULKAN:"1"}:env,stdio:"inherit",windowsHide:true});
  children.push(child);
  child.on("error",()=>{console.error("Could not start "+name+". Check the installation.");process.exit(1)});
  for(let i=0;i<300;i++){
    if(child.exitCode!==null) throw Error(name+" stopped during startup.");
    await delay(1000);
    if(await available(url)) return;
  }
  throw Error(name+" did not become ready in five minutes.");
}

try{
  if(!DISCORD_TOKEN||!DISCORD_GUILD_ID) throw Error("Set DISCORD_TOKEN and DISCORD_GUILD_ID in .env.");
  if(env.VOICE_BACKEND==="amphion"){
    console.log("Using AmphionLive. Connecting to Discord.");
  }else{
    if(env.VOICE_BACKEND && env.VOICE_BACKEND!=="local")throw Error("Unknown VOICE_BACKEND");
    await ensureService("Ollama",ollama+"/api/tags",ollamaBin,["serve"]);
    await ensureService("speech server","http://127.0.0.1:"+(env.SPEECH_PORT||8765)+"/health",
      ".venv/Scripts/python.exe",["-u","speech/server.py"]);
    const info=await health();
    if(!info.voices.includes(env.VOICE||"af_heart")) throw Error("Unknown VOICE in .env.");
    console.log("Loading conversation model...");
    await warmModel();
    console.log("Local AI and speech ready. Connecting to Discord. Press Ctrl+C to stop.");
  }
  await import("./index.ts");
  if(process.exitCode) process.exit(1);
}catch(err){
  console.error("Startup failed:",(err as Error).message);
  process.exit(1);
}
