import {askExistingAgent,realtimeToolOutput,liveDelegationOutput} from './voice-adapters.js';
import {createVoiceDispatcher} from './voice-comparison.js';
const $=s=>document.querySelector(s);
export function installStreaming({api,run,toast,getMode,getConfig,onEvent,getConversation,resetConversation,comparison,getLesson=()=>null,onStatus=()=>{},onAudioStreams=()=>{}}){
 let generation=0,revision=0,mode='realtime',peer,channel,media,started=false,sessionId='',transcript='',seen=new Set(),context,signalTimer,inputEnded=null;
 const record=(type,detail={})=>{const event={type,lesson:getLesson(),at_ms:Math.round(performance.now()),architecture:mode,voice_session_id:sessionId,conversation:getConversation(),revision,...detail};window.claimsVoiceEvidence??=[];window.claimsVoiceEvidence.push(event);if($('#stream-events'))$('#stream-events').textContent=window.claimsVoiceEvidence.slice(-12).map(e=>e.type+' '+JSON.stringify(e)).join('\n');onEvent(event);};
 const dispatcher=createVoiceDispatcher(text=>askExistingAgent(run,'Voice request; use the latest correction and keep saved values separate:\n'+text.slice(-3800)), (type,detail)=>{record(type,detail);comparison.event(type,detail);if(!$('#voice-backend-state'))return;if(type==='voice.backend.dispatched')$('#voice-backend-state').textContent='Running';if(type==='voice.backend.completed')$('#voice-backend-state').textContent=detail.stale?'Superseded result':'Completed';if(type==='voice.backend.failed')$('#voice-backend-state').textContent='Failed';});
 let replyRequested=false;const activeResponses=new Set();
 function requestReply(){replyRequested=true;flushReply();}
 function flushReply(){if(mode==='realtime'&&replyRequested&&!activeResponses.size){replyRequested=false;send({type:'response.create'});}}
 const status=text=>{const label=$('#stream-status');if(label)label.textContent=text;onStatus(text);};
 const streams=detail=>{onAudioStreams(detail);window.dispatchEvent(new CustomEvent('claims:audio-streams',{detail}));};
 const send=value=>{if(channel?.readyState==='open')channel.send(JSON.stringify(value));};
 function stop(){generation++;revision++;dispatcher.reset();comparison.end();if(mode==='live'&&started)send({type:'session.close',event_id:crypto.randomUUID()});started=false;if($('#stream-start'))$('#stream-start').disabled=false;streams(null);media?.getTracks().forEach(t=>t.stop());media=null;const audio=$('#stream-audio');if(audio){audio.pause();audio.srcObject=null;}clearInterval(signalTimer);if(context&&context.state!=='closed')context.close().catch(()=>{});context=null;const oldPeer=peer,oldChannel=channel;setTimeout(()=>{oldChannel?.close();oldPeer?.close();},800);peer=null;channel=null;status('');}
 function observe(stream){try{context=new AudioContext();const source=context.createMediaStreamSource(stream),analyser=context.createAnalyser();analyser.fftSize=512;source.connect(analyser);const samples=new Float32Array(512);let heard=false;signalTimer=setInterval(()=>{analyser.getFloatTimeDomainData(samples);const loud=Math.sqrt(samples.reduce((sum,v)=>sum+v*v,0)/samples.length)>.015;if(loud&&!heard){comparison.event('voice.output_signal',{});record('voice.output_signal',{since_input_end_ms:inputEnded?Math.round(performance.now()-inputEnded):null,measurement:'received audio signal; confirm audible playback separately'});}heard=loud;},50);context.resume();}catch{record('voice.signal_observer_unavailable');}}
 function delegateLive(data,g){
  const id=data.delegation.id;
  dispatcher.enqueue(id,transcript.slice(-3800),async(payload,stale)=>{
   if(g!==generation)return;
   send(liveDelegationOutput(id,stale?{error:'This task was superseded. Do not speak its old result.'}:payload));
   record('voice.backend.handoff',{delegation_id:id,superseded:stale});
   status('Connected · listening and speaking');
  });
 }
 function realtimeTools(response,g){
  for(const call of (response.output||[]).filter(x=>x.type==='function_call')){
   if(seen.has(call.call_id))continue;seen.add(call.call_id);
   let args;try{args=JSON.parse(call.arguments);if(call.name!=='ask_workshop_agent'||typeof args.request!=='string'||!args.request.trim())throw Error('Invalid backend request');}catch(e){send({type:'conversation.item.create',item:{type:'function_call_output',call_id:call.call_id,output:JSON.stringify({error:e.message})}});requestReply();continue;}
   dispatcher.enqueue(call.call_id,args.request,async(payload,stale)=>{
    if(g!==generation)return;
    send(realtimeToolOutput(call.call_id,payload));
    record('voice.backend.handoff',{call_id:call.call_id,superseded:stale});
    if(!stale)requestReply();
   });
  }
 }
 async function start(){if(getMode()!=='live')return toast('Connect your project key before starting voice.');stop();const g=generation,requestedMode=document.querySelector('[data-voice].active')?.dataset.voice||'realtime';if($('#stream-start'))$('#stream-start').disabled=true;
 const lesson=getLesson();
 transcript='';if($('#stream-transcript'))$('#stream-transcript').textContent='';revision=0;replyRequested=false;activeResponses.clear();seen=new Set();try{
 status(lesson==='multimodal'?'Starting a new call…':'Preparing a fresh comparison conversation…');await dispatcher.idle();if(g!==generation)return;mode=requestedMode;resetConversation();sessionId='';inputEnded=null;
 const config=await getConfig(mode);if(g!==generation)return;
 // Use the settings returned by the learner's Python without appending text.
 const integration=config.integration;
 comparison.begin(mode,config.revision,config.integration?.audio?.input?.turn_detection?.eagerness,integration);
 const microphone=await navigator.mediaDevices.getUserMedia({audio:true});
 if(g!==generation){microphone.getTracks().forEach(t=>t.stop());return;}
 media=microphone;
 const connection=new RTCPeerConnection();peer=connection;
 const audio=$('#stream-audio');
 peer.ontrack=e=>{
  if(g!==generation)return;
  const assistant=e.streams[0]||new MediaStream([e.track]);
  audio.srcObject=assistant;
  observe(assistant);
  audio.play().catch(()=>{if(g===generation)status('Press play to hear the connected session.');});
  streams({microphone,assistant,mode,lesson,trial:config.trial});
 };
 media.getTracks().forEach(t=>peer.addTrack(t,media));channel=peer.createDataChannel('oai-events');channel.onmessage=event=>{let data;try{data=JSON.parse(event.data);}catch{return;}if(g!==generation)return;if(data.event_id&&seen.has(data.event_id))return;if(data.event_id)seen.add(data.event_id);
 if(data.type==='session.started'||data.type==='session.created'){started=true;sessionId=data.session?.id||sessionId;status(lesson==='multimodal'?'Connected · choose Record this call before speaking.':`${mode==='live'?'GPT-Live 1.1':'Realtime'} connected · speak your request`);record('voice.session.connected',{session_id:sessionId});}
 if(data.type==='input_audio_buffer.speech_started'){revision++;record(data.type);}
 if(data.type==='input_audio_buffer.speech_stopped'){inputEnded=performance.now();record(data.type);}
 if(data.type==='session.input_transcript.delta'){transcript+=data.delta;revision++;inputEnded=performance.now();if($('#stream-transcript'))$('#stream-transcript').textContent=transcript;record(data.type,{delta:data.delta});}
 if(data.type==='conversation.item.input_audio_transcription.completed'){if($('#stream-transcript'))$('#stream-transcript').textContent=data.transcript;record(data.type,{transcript:data.transcript});}
 if(data.type==='session.output_transcript.delta'||data.type==='response.output_audio_transcript.delta'){record(data.type,{delta:data.delta});}
 if(data.type==='session.delegation.created')delegateLive(data,g);
 if(data.type==='response.created'){activeResponses.add(data.response.id);}
 if(data.type==='response.done')activeResponses.delete(data.response.id);
 if(data.type==='response.done'&&data.response.status==='completed'){const calls=(data.response.output||[]).some(x=>x.type==='function_call');if(calls)realtimeTools(data.response,g);record(data.type,{response_id:data.response.id});}
 if(data.type==='response.done')flushReply();
 if(data.type==='error'){status(data.error?.message||'Voice API returned an error');record('voice.error',{error:data.error});}
 };
 const offer=await connection.createOffer();
 if(g!==generation)return;
 await connection.setLocalDescription(offer);
 if(g!==generation)return;
 if(connection.iceGatheringState!=='complete')await new Promise((resolve,reject)=>{
  const timeout=setTimeout(()=>reject(Error('WebRTC connection timed out')),12000);
  connection.addEventListener('icegatheringstatechange',()=>{if(connection.iceGatheringState==='complete'||g!==generation){clearTimeout(timeout);resolve();}});
 });
 if(g!==generation)return;
 status('Connecting the live voice API…');
 const session=await api('/studio-api/voice-session',{architecture:mode,sdp:connection.localDescription.sdp,instructions:config.instructions,integration});
 if(g!==generation)return;
 sessionId=session.session?.id||sessionId;
 await connection.setRemoteDescription({type:'answer',sdp:mode==='live'?session.transport.sdp:session.sdp});
 if(g===generation)record('voice.transport.connected',{model:mode==='live'?'gpt-live-1.1':'gpt-realtime'});
 }catch(e){if(g!==generation)return;stop();status(e.message);toast(e.message);}}
  if($('#stream-start'))$('#stream-start').onclick=start;if($('#stream-stop'))$('#stream-stop').onclick=stop;window.addEventListener('claims:lesson-change',stop);window.addEventListener('claims:lesson-reset',()=>{stop();sessionId='';transcript='';seen=new Set();inputEnded=null;replyRequested=false;activeResponses.clear();if($('#stream-events'))$('#stream-events').textContent='';if($('#stream-transcript'))$('#stream-transcript').textContent='';});window.addEventListener('beforeunload',stop);document.querySelectorAll('[data-voice]').forEach(b=>b.addEventListener('click',stop));return {start,stop};
}
