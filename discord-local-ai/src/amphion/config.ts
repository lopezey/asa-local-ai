export function bridgeConfig(env: NodeJS.ProcessEnv = process.env) {
  const url = new URL(env.AMPHION_WS_URL || "ws://127.0.0.1:8767");
  if (!["ws:", "wss:"].includes(url.protocol) || url.username || url.password || url.hash)
    throw Error("Use a ws:// or wss:// endpoint without embedded credentials.");
  if(env.AMPHION_API_KEY && /[^\x21-\x7e]/.test(env.AMPHION_API_KEY))
    throw Error("AMPHION_API_KEY must be a single HTTP bearer token.");
  if (url.protocol === "ws:" && !["localhost","127.0.0.1","[::1]"].includes(url.hostname))
    throw Error("Use wss:// for remote voice or forward the port to loopback.");
  function integer(key: string, fallback: number, min: number, max: number) {
    const value = Number(env[key] || fallback);
    if (!Number.isInteger(value) || value < min || value > max)
      throw Error(key+" must be an integer between "+min+" and "+max);
    return value;
  }
  function rate(key: string, fallback: number) {
    const value = integer(key, fallback, 8000, 48000);
    if (value % 50) throw Error(key+" must have whole samples per 20 ms");
    return value;
  }
  function ids(key: string) {
    const values = (env[key] || "").split(",").map(x=>x.trim()).filter(Boolean);
    if (values.some(x=>!/^\d{17,20}$/.test(x))) throw Error("Invalid Discord ID in "+key);
    return new Set(values);
  }
  const policy = env.AMPHION_SPEAKER || "sticky";
  if (!["sticky","loudest"].includes(policy)) throw Error("Use sticky or loudest");
  const vad = integer("AMPHION_VAD_RMS", 230, 1, 32767);
  return {
    url: url.href, key: env.AMPHION_API_KEY, voice: env.AMPHION_VOICE || "serena",
    instructions: env.AMPHION_INSTRUCTIONS || "You are "+(env.BOT_NAME||"Asa")+
      ", a friendly voice in a Discord call. Pronounce Asa as Ah-sa. Keep replies brief and conversational.",
    inputHz: rate("AMPHION_INPUT_HZ",16000), outputHz: rate("AMPHION_OUTPUT_HZ",48000),
    channels: ids("AMPHION_CHANNEL_IDS"), users: ids("AMPHION_USER_IDS"), ignore: ids("AMPHION_IGNORE_IDS"),
    policy, vad, hangMs: integer("AMPHION_VAD_HANG_MS",140,0,1000),
    holdMs: integer("AMPHION_HOLD_MS",180,0,2000),
    barge: integer("AMPHION_BARGE_RMS",Math.max(vad,500),vad,32767),
    attack: integer("AMPHION_BARGE_FRAMES",2,1,20),
    echo: integer("AMPHION_ECHO_PERCENT",88,0,100)/100,
    maxUsers: integer("AMPHION_MAX_STREAMS",8,1,32),
    queueMs: integer("AMPHION_QUEUE_MS",800,160,4000),
    retryMs: integer("AMPHION_RETRY_MS",500,50,5000)
  };
}
export type Config = ReturnType<typeof bridgeConfig>;
export type Log = (event:string, fields?:Record<string,number|string|boolean>)=>void;
export function allowed(c:Config,id:string,self:string,bot:boolean) {
  return id!==self && !bot && !c.ignore.has(id) && (!c.users.size || c.users.has(id));
}
