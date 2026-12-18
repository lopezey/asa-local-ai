import { NetworkingStatusCode, VoiceConnectionDisconnectReason as Reason, VoiceConnectionStatus as Status,
  type VoiceConnection } from "@discordjs/voice";

// Voice transport can be ready before the channel's encryption handshake.
export function audioReady(connection:VoiceConnection){
  const state=connection.state;
  if(state.status!==Status.Ready)return false;
  const network=state.networking.state;
  if(network.code!==NetworkingStatusCode.Ready)return false;
  const dave=network.dave;
  return !dave?.protocolVersion||dave.session?.ready===true;
}

// Discord handles most network reconnects itself. Only retry a failed gateway
// send, and never force a rejoin after a moderator disconnect or channel move.
export function watchConnection(connection:VoiceConnection, end:(reason:string)=>void,
    log:(event:string,fields?:Record<string,string|number|boolean>)=>void=console.log){
  let timeout:NodeJS.Timeout|undefined;
  let retry:NodeJS.Timeout|undefined;
  function reset(){
    clearTimeout(timeout);clearTimeout(retry);
    timeout=retry=undefined;
  }
  connection.on("stateChange",(_,state)=>{
    if(state.status===Status.Destroyed){reset();end("connection destroyed");return}
    if(state.status===Status.Ready){
      if(timeout)log("discord_restored");
      reset();return;
    }
    if(!timeout){
      log("discord_recovering");
      timeout=setTimeout(()=>end("voice reconnect timed out after 30 seconds"),30000);
    }
    if(state.status!==Status.Disconnected)return;
    log("discord_disconnected",{reason:Reason[state.reason],code:"closeCode" in state?state.closeCode:0});
    if(state.reason===Reason.Manual){reset();end("manual disconnect");return}
    if(state.reason===Reason.AdapterUnavailable&&!retry&&connection.rejoinAttempts<5){
      const delay=Math.min(8000,1000*2**connection.rejoinAttempts);
      log("discord_retry",{delay_ms:delay});
      retry=setTimeout(()=>{
        retry=undefined;
        const now=connection.state;
        if(now.status===Status.Disconnected&&now.reason===Reason.AdapterUnavailable)connection.rejoin();
      },delay);
    }
  });
}
