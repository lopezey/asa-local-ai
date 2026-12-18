import {test} from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";

test("plain Node loads the bot and checks settings without logging into Discord",()=>{
  const result=spawnSync(process.execPath,["src/index.ts"],{
    cwd:new URL("../",import.meta.url),
    env:{...process.env,DISCORD_TOKEN:"",DISCORD_GUILD_ID:"",NODE_OPTIONS:""},
    encoding:"utf8",timeout:15000
  });
  assert.equal(result.status,1,result.stderr);
  assert.match(result.stderr,/Set DISCORD_TOKEN and DISCORD_GUILD_ID/);
});
