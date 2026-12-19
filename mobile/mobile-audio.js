// Capture is opt-in. The call owns its tracks. This tap never stops or plays them.
const FRAME_MS = 20;
const MAX_SECONDS = 40;
const WAV_RATE = 16000;

function activity(samples, rate) {
  const width = Math.round(rate * FRAME_MS / 1000);
  const frames = [];
  for (let i = 0; i + width <= samples.length; i += width) {
    let sum = 0;
    for (let j = i; j < i + width; j++) sum += samples[j] ** 2;
    frames.push(Math.sqrt(sum / width) >= 0.012);
  }
  // Require 60 ms of energy. Group pauses shorter than 200 ms inside one utterance.
  const bursts = [];
  for (let i = 0; i < frames.length; i++) {
    if (!frames[i]) continue;
    const begin = i;
    while (frames[i + 1]) i++;
    if (i - begin < 2) continue;
    const last = bursts.at(-1);
    if (last && begin - last.end < 10) last.end = i + 1;
    else bursts.push({begin, end:i + 1});
  }
  return bursts;
}

export function measureCall(caller, reply, rate) {
  const input = activity(caller, rate);
  const output = activity(reply, rate);
  const first = input[0];
  const answer = first && output.find(b => b.begin >= first.begin);
  let overlapMs = 0;
  let interruptMs = null;
  for (const a of input) for (const b of output) {
    overlapMs += Math.max(0, Math.min(a.end,b.end) - Math.max(a.begin,b.begin)) * FRAME_MS;
    if (a !== first && b.begin < a.begin && b.end > a.begin && interruptMs === null
        && b.end * FRAME_MS < reply.length / rate * 1000 - 200) {
      interruptMs = (b.end - a.begin) * FRAME_MS;
    }
  }
  return {
    durationMs:Math.round(Math.min(caller.length, reply.length) / rate * 1000),
    firstReplyMs:answer ? (answer.begin - first.end) * FRAME_MS : null,
    overlapMs:input.length && output.length ? overlapMs : null,
    interruptMs,
    callerDetected:!!input.length, assistantDetected:!!output.length
  };
}

export function encodeStereo(caller, reply, rate) {
  const size = Math.floor(Math.min(caller.length, reply.length) * WAV_RATE / rate);
  const pcm = new DataView(new ArrayBuffer(44 + size * 4));
  const tag = (offset, text) => [...text].forEach((c,i)=>pcm.setUint8(offset+i,c.charCodeAt(0)));
  const number = (offset, n) => pcm.setUint32(offset,n,true);
  tag(0,'RIFF'); number(4,36 + size * 4); tag(8,'WAVEfmt '); number(16,16);
  pcm.setUint16(20,1,true); pcm.setUint16(22,2,true);
  number(24,WAV_RATE); number(28,4 * WAV_RATE);
  pcm.setUint16(32,4,true); pcm.setUint16(34,16,true);
  tag(36,'data'); number(40,size * 4);
  [caller, reply].forEach((channel,side)=>{
    for (let i=0; i<size; i++) {
      const a = Math.floor(i * rate / WAV_RATE);
      const b = Math.max(a+1, Math.floor((i+1) * rate / WAV_RATE));
      let sample = 0;
      for (let j=a; j<b; j++) sample += channel[j];
      pcm.setInt16(44 + 4*i + 2*side, Math.max(-1,Math.min(1,sample/(b-a))) * 32767, true);
    }
  });
  return new Blob([pcm.buffer],{type:'audio/wav'});
}

export function attachCallCapture({onClip=()=>{},onStatus=()=>{}}={}) {
  let current;
  function finish(save) {
    if (!current) return;
    const {audio,mode,tap,caller,reply,offset,timeout,recordedAt,lesson,trial} = current;
    current = null;
    clearTimeout(timeout);
    tap.onaudioprocess = null;
    tap.disconnect();
    audio.close().catch(()=>{});
    if (!save) { onStatus(''); return; }
    if (offset < audio.sampleRate / 2) { onStatus('No usable recording. Record both voices for a few seconds.'); return; }
    const left = caller.subarray(0,offset), right = reply.subarray(0,offset);
    const clip = {mode, recordedAt, lesson,trial, metrics:measureCall(left,right,audio.sampleRate), blob:encodeStereo(left,right,audio.sampleRate)};
    onStatus('Recording saved in this tab. Choose Audio review in Day 2 · Audio evals.');
    onClip(clip);
    return clip;
  }
  function start({microphone,assistant,mode,lesson,trial}={}) {
    finish(false);
    let audio;
    try {
      if (!microphone || !assistant) throw new Error('Connect voice first.');
      audio = new AudioContext();
      const mixer = audio.createChannelMerger(2);
      audio.createMediaStreamSource(microphone).connect(mixer,0,0);
      audio.createMediaStreamSource(assistant).connect(mixer,0,1);
      const tap = audio.createScriptProcessor(2048,2,2);
      mixer.connect(tap);
      tap.connect(audio.destination); // Output buffers stay silent.
      const limit = MAX_SECONDS * audio.sampleRate;
      const session = current = {audio,mode,lesson,trial,tap,caller:new Float32Array(limit),reply:new Float32Array(limit),offset:0,recordedAt:Date.now()};
      session.timeout = setTimeout(()=>{if(current===session)finish(true);},MAX_SECONDS*1000);
      tap.onaudioprocess = event=>{
        if (current!==session) return;
        const n = Math.min(event.inputBuffer.length,limit-session.offset);
        session.caller.set(event.inputBuffer.getChannelData(0).subarray(0,n),session.offset);
        session.reply.set(event.inputBuffer.getChannelData(1).subarray(0,n),session.offset);
        session.offset += n;
        if(session.offset>=limit)finish(true);
      };
      audio.resume().catch(()=>{if(current===session){finish(false);onStatus('Allow audio playback and start recording again.');}});
      onStatus('Recording both voices · up to 40 seconds');
      return true;
    } catch (error) {
      if(audio)audio.close().catch(()=>{});
      onStatus('Could not record this call. '+error.message);
      return false;
    }
  }
  return {start,stop:()=>finish(true),discard:()=>finish(false),get recording(){return !!current;}};
}
