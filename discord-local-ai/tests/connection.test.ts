import {test} from "node:test";
import assert from "node:assert/strict";
import {EventEmitter} from "node:events";
import {VoiceConnectionDisconnectReason as Reason, VoiceConnectionStatus as Status,
  type VoiceConnection} from "@discordjs/voice";
import {NetworkingStatusCode} from "@discordjs/voice";
import {audioReady,watchConnection} from "../src/connection.ts";

test("hold audio until Discord voice encryption is ready",()=>{
  const session={ready:false};
  const state={code:NetworkingStatusCode.Ready,dave:{protocolVersion:1,session}};
  const connection={state:{status:Status.Ready,networking:{state}}} as unknown as VoiceConnection;
  assert.equal(audioReady(connection),false);
  session.ready=true;
  assert.equal(audioReady(connection),true);
  session.ready=false;
  state.dave.protocolVersion=0;
  assert.equal(audioReady(connection),true);
});

function mockConnection(){
  const events=new EventEmitter();
  let retries=0;
  const ended:string[]=[];
  const connection=Object.assign(events,{
    state:{status:Status.Ready,reason:undefined as Reason|undefined},
    rejoinAttempts:0,rejoin(){retries++}
  });
  watchConnection(connection as unknown as VoiceConnection,reason=>ended.push(reason));
  return {
    ended,get retries(){return retries},
    change(status:Status,reason?:Reason){
      const old=connection.state;
      connection.state={status,reason};
      events.emit("stateChange",old,connection.state);
    }
  };
}

test("Discord can restore voice without ending the call",t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  const c=mockConnection();
  c.change(Status.Disconnected,Reason.EndpointRemoved);
  t.mock.timers.tick(5000);
  c.change(Status.Connecting);
  c.change(Status.Ready);
  t.mock.timers.tick(31000);
  assert.deepEqual(c.ended,[]);
  assert.equal(c.retries,0);
});

test("retry a failed gateway send, stop after destruction",t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  const c=mockConnection();
  c.change(Status.Disconnected,Reason.AdapterUnavailable);
  t.mock.timers.tick(3000);
  assert.equal(c.retries,1);
  c.change(Status.Destroyed);
  t.mock.timers.tick(31000);
  assert.deepEqual(c.ended,["connection destroyed"]);
});

test("do not force a rejoin after a Discord disconnect",t=>{
  t.mock.timers.enable({apis:["setTimeout"]});
  const c=mockConnection();
  c.change(Status.Disconnected,Reason.WebSocketClose);
  t.mock.timers.tick(30000);
  assert.equal(c.retries,0);
  assert.match(c.ended[0],/timed out/);
});
