# Asa · AmphionLive-1.0 Discord bridge

This is a client for an existing speech server. It replaces the local Whisper → Ollama → Kokoro path for a call. Switching back to `VOICE_BACKEND=local` restores the original path. Only one backend should run per Discord bot token.

## Wire assumptions

The adapter targets the [reference single-session server](https://github.com/AmphionTeam/AmphionLive/blob/main/model_serving/amphionlive1/server.py) and [engine events](https://github.com/AmphionTeam/AmphionLive/blob/main/model_serving/amphionlive1/engine.py). Verify your deployment against these before opening a group call.

1. One WebSocket per voice call. First send a JSON text frame with `type=session.start`, QA mode, English instructions, voice, no connection greeting and no delegation. Wait for `session.ready` with numeric `input_sample_rate` and `output_sample_rate`. Mismatches close the socket before any mic audio is sent. The configured rates are expectations, not a request to reconfigure the model.
2. Send raw signed little-endian 16-bit mono samples in binary messages. At 16 kHz each 20 ms message is 320 samples or 640 bytes. Continue sending zeros through silence. The model advances on incoming audio and can aggregate four such messages into an 80 ms step.
3. Receive signed little-endian 16-bit mono audio, normally 48 kHz, often in 160 ms patches of 15,360 bytes. WebSocket message boundaries are independent of playout frames. A 20 ms mono output frame at 48 kHz is 1,920 bytes, or 3,840 bytes after stereo expansion. No WAV, JSON audio, base64 or Opus crosses this socket. The optional base64 greeting is disabled.
4. Expect ordered `reply.started`, audio, `reply.done`, and possible `yield` controls. The reference server has no client cancel message. Local interruption suppresses binary packets up to the next `reply.started`; the server hears the interruption over the still-active mic. This requires a reliable new-reply marker. If your server permits old audio after that marker, add turn IDs to its binary envelopes and reject old IDs in `src/amphion/socket.ts`. If your fork supports a cancel command, send it in `interrupt()`. Do not wait for its acknowledgement to cut playback.
5. `/ask` submits `input.text` with role user and respond true. On exit the bridge sends `session.end`. Tool calls and transcripts are ignored. For a different auth scheme, handshake, packet type, or event names edit `DuplexSocket.connect`, `control`, `mic` and `interrupt` together.

## Start

The upstream [model serving guide](https://github.com/AmphionTeam/AmphionLive/blob/main/model_serving/README.md) covers checkpoints and the GPU host. No Amphion weights are included here.

**Recording and routing.** The upstream server can save both sides by default. For its single-session Python server pass `--record-dir ''` in the Linux shell to disable session recordings. Check the actual server's retention policy and tell participants where their audio goes. An input allowlist restricts whose mic is forwarded. Everyone who can hear the bot in Discord can still hear replies.

1. Run the model on a trusted host. For example, use a tunnel from this PC if the server listens on its default loopback port on a remote machine. Keep the tunnel open. The chosen local port avoids Asa's existing HTTP speech service on 8765.

   ```sh
   ssh -N -L 127.0.0.1:8767:127.0.0.1:8765 user@gpu-host
   ```

2. In `discord-local-ai`, use Node 24 and `npm ci` for a fresh install. Copy `.env.example` to `.env` only if it doesn't already exist. In the existing installation just add or update the desired settings. Never publish `.env`. Set the bot token and guild ID. Invite with bot and applications.commands scopes and View Channels, Connect and Speak. Only regular voice channels are supported.
3. Set these keys on separate lines. Replace the endpoint and optional gates for your deployment.

   ```dotenv
   VOICE_BACKEND=amphion
   AMPHION_WS_URL=ws://127.0.0.1:8767
   AMPHION_INPUT_HZ=16000
   AMPHION_OUTPUT_HZ=48000
   AMPHION_VOICE=serena
   BOT_NAME=Asa
   ```

4. Stop the previous bot before launching. On this PC double-click `Start Nova.cmd` or run `npm start` in the project with Node 24. Python, Kokoro and Ollama are skipped in bridge mode. Startup replaces this application's guild commands with `/join`, `/leave`, `/ask` and `/status`. Voice and model behavior are set at handshake. Changes require restart.
5. In a private test room use `/join`, then `/status`. A successful voice join clears the private progress indicator. Wait for **Streaming** before speaking. **Connecting** means the voice encryption or server handshake is pending, or retry is active. Check console events. Use `/leave` to close both connections. The last human leaving or a forced move also ends the call.

## Configuration and files

| Setting | Default and purpose |
|---|---|
| DISCORD_TOKEN, DISCORD_GUILD_ID | Required. Only the selected guild can control the bridge. |
| VOICE_BACKEND | local. Set amphion to opt in. |
| AMPHION_WS_URL, AMPHION_API_KEY | ws://127.0.0.1:8767 and no key. Optional HTTP Bearer token for a proxy. Remote endpoints require wss://. |
| AMPHION_CHANNEL_IDS | Comma-separated allowed voice channel IDs. Empty allows all regular channels in the guild. |
| AMPHION_USER_IDS, AMPHION_IGNORE_IDS | Comma-separated users allowed and denied for streaming and commands. Empty allowlist admits humans. Deny wins. Anyone in the voice call can disconnect the bot. |
| AMPHION_VOICE, AMPHION_INSTRUCTIONS | serena and a short Discord role with the Ah-sa pronunciation. This is a server voice, independent of the Kokoro blend. |
| AMPHION_INPUT_HZ, AMPHION_OUTPUT_HZ | 16000 and 48000. Supported range 8000–48000 in multiples of 50. |
| AMPHION_SPEAKER, AMPHION_MAX_STREAMS | sticky or loudest, up to 8 simultaneous decoders by default. |
| AMPHION_VAD_RMS, AMPHION_VAD_HANG_MS | 230 PCM units and 140 ms of quiet tail to avoid clipping word endings. |
| AMPHION_HOLD_MS | Keep the last speaker identity for up to 180 ms through quiet. A newly voiced speaker can take over immediately. |
| AMPHION_BARGE_RMS, AMPHION_BARGE_FRAMES | 500 PCM units for 2 consecutive 20 ms frames, evaluated independently per user. |
| AMPHION_ECHO_PERCENT | 88% normalized waveform correlation with recent bot output. 0 disables this additional near-copy filter. |
| AMPHION_QUEUE_MS, AMPHION_RETRY_MS | 800 ms maximum output backlog, 500 ms starting WebSocket retry delay. |
| MAX_SESSION_MINUTES | 180. Maximum duration of a Discord call. |

- `src/start.ts` selects the backend. `src/index.ts` owns guild commands, permissions, Discord join, channel membership and shutdown. `src/connection.ts` watches the voice gateway and encryption readiness.
- `src/amphion/config.ts` validates settings and sender gates. `call.ts` owns the clock, subscriptions and one model session. `audio.ts` implements frame assembly, sample conversion, echo detection and active-speaker logic. `socket.ts` is the only wire adapter. `playout.ts` owns the Discord audio player and cancellation.
- `tests/amphion.test.ts` uses a real loopback WebSocket and real Opus codecs with a simulated Discord transport. `tests/connection.test.ts` exercises Discord state transitions.

## Audio and scheduling

Discord sends per-user Opus to one decoder per admitted speaker. Libopus downmixes to 48 kHz mono. Packets are split or joined into 960-sample frames. The floor selector takes one frame per participant each tick and forwards a single speaker. Sticky mode keeps the current voiced speaker until another is 1.6 times louder. The 20 ms clock does not wait for playback, speaker end events or model turns. The server receives no speaker identities. Simultaneous speech from nonselected speakers is intentionally discarded.

The input and output converters use precomputed 48-tap windowed-sinc filters with per-stream history. Equal rates bypass filtering. Input queues hold five frames per speaker and drop stale data. If the WebSocket accumulates 200 ms of unsent mic data the session reconnects rather than replaying delayed speech. A missed tick skips backlog. The output queue drops oldest frames when full. Discord pulls one stereo Opus packet at a time through a Readable with a one-packet high-water mark. Small gaps get up to four silence frames before idle. Work per tick is bounded, but Opus and DSP still consume CPU on Node's thread. Watch `clock_skip` and lower the stream limit on a busy system.

Barge-in runs inside the incoming audio callback, independently of floor selection. It calls `player.stop(true)`, destroys the old resource, resets queued and partial frames and filter history, and replaces a prepared packet with silence. It does not unsubscribe the mic. A packet already dispatched or buffered by a listener cannot be recalled.

The voice library handles ordinary gateway recovery. A failed adapter send retries with exponential waits up to 8 seconds within a 30-second recovery window. A moderator disconnect never forces a rejoin. Voice loss invalidates the model session. When voice is ready a fresh socket is opened. Socket retries use jittered exponential backoff capped at 15 seconds with heartbeat and handshake timeouts. Reconnecting loses the prior server conversation.

## Verification and tuning

Run `npm run check`, `npm test`, and `node --test tests/amphion.test.ts` under Node 24. Tests require no Discord token, model or network beyond loopback.

1. **Uplink.** Check `session_ready` rates. Verify the server receives roughly 50 packets or 32,000 bytes per second at 16 kHz even during silence. Speaking produces `speech_start` and `speech_end`. A rate mismatch should cause `rate_mismatch` and no mic upload.
2. **Downlink.** Use `/ask` with a short sentence. Look for `reply_started`, `playback_start`, then `playback_idle`. Check natural pitch and duration using a 1 kHz test tone at the negotiated output rate. Compare different chunk boundaries. Listen for underflow during longer replies.
3. **Interruption.** Ask for a long answer, then speak over it. Inspect `barge_cut.cut_ms` from first qualifying decoded frame to local stop, and `playback_cut.dropped_ms`. Check that mic frames continue and late old packets stay silent until a new reply. Repeat five times. To cut faster try 1 frame. For keyboard noise raise the RMS threshold or require 3 frames.
4. **Multiple people.** Test a quiet speaker, louder interruption, a second bot and an excluded account. Compare sticky and loudest. Use headphones. The correlation filter catches aligned near-copies, not arbitrary room echoes. Increase the percentage if it rejects real speech. Replace `Echo.matches` with acoustic echo cancellation for loudspeaker rooms.
5. **Recovery.** Drop the test socket and restart the endpoint. Observe `ws_retry` followed by a new `session_ready`. Briefly interrupt the voice gateway separately. Verify the old audio does not resume. Test `/leave` during a retry and moving the bot out of the room.
6. **Latency.** `speech_to_player_ms` is from the latest selected voiced frame to enqueueing the resource, not remote audibility. `reply_to_player_ms` starts at a reply event. Compare these with server `lag_ms`, `backlog`, output overflow and clock skips. Logs omit audio, transcripts, tokens and user IDs. A live call is needed to measure actual listener delay.
