import {summarizeTiming,availableModes,buildState,describeEvent,features,readRun,voices} from './mobile-model.js';
import {installStreaming} from './streaming.js';
import {transcribeRecording,speakAnswer} from './voice-adapters.js';
import {attachCallCapture} from './mobile-audio.js';

const $=selector=>document.querySelector(selector);
const embed=new URLSearchParams(location.search).has('embed');
document.body.classList.toggle('embed',embed);
const id=location.hash.slice(1),client=crypto.randomUUID();
const pair=/^[a-f0-9-]{36}$/.test(id)&&typeof BroadcastChannel==='function'?new BroadcastChannel('haven:'+id):null;
const send=data=>pair?.postMessage({...data,client});
let current=buildState('brief'),ready=false,local=false,linked=false,conversation=null,mode='text',sending=false,calling=false,source=null;
const messages=[],queue=new Map(),activity=new Map();
let speechRevision=0,stream,recorder,recordTimer,audioURL,started,lastTranscript;
const append=(parent,tag,text)=>{const element=document.createElement(tag);element.textContent=text;parent.append(element);return element;};
function clock(){$('#clock').textContent=new Date().toLocaleTimeString([],{hour:'2-digit',minute:'2-digit',hour12:false});}
clock();setInterval(clock,30000);
$('#present').onclick=()=>{
 const cast=document.body.classList.toggle('cast');
 $('#present').textContent=cast?'× Exit app view':'App only';$('#present').setAttribute('aria-pressed',String(cast));
};
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&document.body.classList.contains('cast'))$('#present').click();});
function note(text=''){$('#notice').textContent=text;$('#notice').hidden=!text;}
function tick(){const el=$('#scroller');el.scrollTop=el.scrollHeight;}
function format(el,text){
 el.replaceChildren();
 for(const token of text.replace(/^#{1,5}\s+(.+)$/gm,'**$1**').split(/(\*\*[^*\n]+\*\*|\x60[^\x60\n]+\x60)/g)){
  if(token.startsWith('**')&&token.endsWith('**')&&token.length>4)append(el,'strong',token.slice(2,-2));
  else if(token.startsWith('\x60')&&token.endsWith('\x60')&&token.length>2)append(el,'code',token.slice(1,-1));
  else el.append(document.createTextNode(token));
 }
}
function relay(){send({kind:'messages',lesson:current.lesson,messages,conversation});}

// Read-only messages from the grader's run. Never call show() or relay()
// here. Both belong to the user's interactive conversation.
let evaluation=null;
function viewEvaluation(on){
 const visible=!!(on&&evaluation);
 document.body.classList.toggle('view-evaluation',visible);
 $('#phone-views').hidden=!evaluation;
 $('#eval-screen').hidden=!visible;
 $('#view-evaluation').setAttribute('aria-pressed',String(visible));
 $('#view-chat').setAttribute('aria-pressed',String(!visible));
 if(!visible)fitDraft();
}
function drawCase(){
 const box=$('#eval-messages'),picker=$('#eval-chooser');
 box.replaceChildren();
 const item=evaluation?.cases[picker.selectedIndex];
 $('#eval-label').textContent=evaluation?.pending?'Running Promptfoo…':evaluation?.label||'';
 $('#eval-verdict').textContent=item?.grade||'';
 $('#eval-verdict').dataset.grade=item?.grade||'';
 if(!item?.turns.length){
  append(box,'p',evaluation?.pending?'The conversation will appear when the test finishes.':'No conversation was recorded. See Promptfoo results for details.');
  return;
 }
 for(const [index,turn] of item.turns.entries()){
  if(item.turns.length>1)append(box,'small','Turn '+(index+1));
  if(turn.question)append(box,'div',turn.question).className='user';
  if(turn.answer){
   const bubble=append(box,'div','');bubble.className='assistant';format(bubble,turn.answer);
  }else append(box,'p',turn.error||'No reply was recorded.');
 }
 box.scrollTop=0;
}
function setEvaluation(data){
 evaluation=data;
 const picker=$('#eval-chooser');
 picker.replaceChildren();
 for(const [index] of (data?.cases||[]).entries())picker.add(new Option('Case '+(index+1)+' of '+data.cases.length,String(index)));
 picker.hidden=picker.options.length<2;
 picker.selectedIndex=data?.index??0;
 viewEvaluation(!!data&&!sending&&!calling);
 if(data)drawCase();
 else $('#eval-messages').replaceChildren();
}
$('#eval-chooser').onchange=drawCase;
$('#view-evaluation').onclick=()=>viewEvaluation(true);
$('#view-chat').onclick=()=>viewEvaluation(false);

let exercise=null,hasState=false,workshopBusy=false;
const composer=$('#message');
function fitDraft(){
 if(!composer.clientWidth)return;
 const scroll= composer.scrollTop;
 composer.style.height='auto';
 composer.style.height=composer.scrollHeight+'px';
 composer.scrollTop=scroll;
}
window.addEventListener('resize',fitDraft);
function publishDraft(){
 send({kind:'draft',lesson:current.lesson,text:composer.value});
}
function draft(text,publish=false){
 if(composer.value!==text){
  composer.value=text;
  composer.setSelectionRange(0,0);
  composer.scrollTop=0;
 }
 fitDraft();
 if(publish)publishDraft();
}
function insert(text){
 if(calling||sending||workshopBusy)return;
 draft(text,true);
 composer.focus();
 composer.select();
}
composer.addEventListener('input',()=>{fitDraft();publishDraft();});
composer.addEventListener('keydown',event=>{
 if(event.key!=='Enter'||event.shiftKey||event.isComposing)return;
 event.preventDefault();
 if(!event.repeat)$('#compose').requestSubmit();
});
$('#restore-prompt').onclick=()=>insert(exercise?.prompt||'');
$('#follow-up').onclick=()=>insert(exercise?.followup||'');

function show(role,text,delta=false,quiet=false){
 if(!text)return;
 $('#welcome').hidden=true;
 const follow=role==='user'||$('#scroller').scrollHeight-$('#scroller').clientHeight-$('#scroller').scrollTop<85;
 const ongoing=delta&&lastTranscript===role&&messages.at(-1)?.role===role;
 if(ongoing)messages.at(-1).text+=text;
 else{messages.push({role,text});append($('#messages'),'div','').className=role;}
 lastTranscript=delta?role:null;
 format($('#messages').lastElementChild,messages.at(-1).text);
 if(follow)tick();
 if(!delta&&!quiet&&role==='assistant')relay();
}
function resetChat(){
 conversation=null;messages.length=0;lastTranscript=null;$('#welcome').hidden=false;$('#messages').replaceChildren();$('#scroller').scrollTop=0;
 draft(exercise?.prompt||'');clearTrace();note();$('#speech').hidden=true;
}
function clearTrace(){
 activity.clear();$('#events').replaceChildren();$('#trace-hint').hidden=false;$('#metadata').hidden=true;$('#run-meta').replaceChildren();$('#elapsed').textContent='Ready';
}
function trace(label,value,key){
 let li=activity.get(key);
 if(!li){li=append($('#events'),'li','');li.dataset.type=key.split(':')[0];activity.set(key,li);}
 li.textContent=label;append(li,'span',String(value||'')).title=String(value||'');
 $('#trace-hint').hidden=true;$('#events').scrollTop=$('#events').scrollHeight;
}
const measurements=new Map();
let callEvents=[],inputMarker=null;
function timing(event){
 if(mode==='text')return;
 if(event.type==='input_audio_buffer.speech_stopped'&&mode==='realtime'||event.type==='session.input_transcript.delta'&&mode==='live'){
  inputMarker=event.at_ms;
  if(!callEvents.some(e=>e.type==='voice.output_signal'&&e.since_input_end_ms!=null))$('#heard').hidden=false;
 }
 if(!['voice.chained.timing','voice.backend.completed','voice.output_signal','voice.measurement.grounded_heard'].includes(event.type))return;
 callEvents.push(event);
 const row=summarizeTiming(mode,callEvents);
 if(row.firstAudioMs==null&&row.backendMs==null&&row.groundedMs==null)return;
 measurements.set(mode,row);$('#compare').hidden=false;
 const body=$('#timings');body.replaceChildren();
 for(const name of ['chained','realtime','live']){
  if(!measurements.has(name))continue;
  const output=measurements.get(name);const tr=append(body,'tr','');
  append(tr,'th',voices[name]).title=output.reference;
  for(const ms of [output.firstAudioMs,output.backendMs,output.groundedMs])append(tr,'td',ms==null?'—':(ms/1000).toFixed(2)+' s');
 }
}
$('#heard').onclick=()=>{
 if(inputMarker==null)return;
 timing({type:'voice.measurement.grounded_heard',elapsed_ms:performance.now()-inputMarker});
 $('#heard').hidden=true;
};
function observe(event){const data=describeEvent(event,current.lesson);if(!data)return;
 if(data[2].startsWith('child:')&&!activity.has(data[2]))meta('Specialist',data[1]);
 trace(...data);
}
function meta(name,value){if(!value)return;$('#metadata').hidden=false;append($('#run-meta'),'dt',name);append($('#run-meta'),'dd',String(value));}
function report(result){
 if(result.session)trace('Managed session',result.session,'session:'+result.session);
 for(const event of result.events||[])observe(event);
 meta('Session',result.session);meta('Turn',result.turn);meta('Model',result.configuredModel||result.model);meta('Source',result.revision?.slice(0,12));
 if(result.elapsedMs!=null)$('#elapsed').textContent=(result.elapsedMs/1000).toFixed(2)+' s';
}
function refresh(){
 const occupied=workshopBusy||sending||calling;
 $('#view-evaluation').disabled=calling||sending;
 $('#send').disabled=!ready||occupied;composer.disabled=occupied;
 $('#new').disabled=occupied;$('#mode').disabled=occupied;
 $('#restore-prompt').disabled=$('#follow-up').disabled=occupied;
 $('#follow-up').hidden=!exercise?.followup;
 $('#talk').hidden=mode==='text'||calling;$('#talk').disabled=!ready||occupied;
 $('#talk-icon').setAttribute('href',mode==='chained'?'#mic':'#call');
 const title=mode==='chained'?'Record voice message':'Call with '+voices[mode];$('#talk').title=title;$('#talk').setAttribute('aria-label',title);
 $('#connect').hidden=ready||local;$('#connect').textContent=pair?'Connect project in workshop ↗':'Open workshop to connect ↗';
 $('#record-option').hidden=embed||!pair||!['live','realtime'].includes(mode);
 $('#capture').disabled=calling;$('#call-strip').hidden=!calling;
 $('#thinking').hidden=(!workshopBusy&&!sending)||calling;
 if(workshopBusy&&!calling)$('#elapsed').textContent='Working…';
 else if(!sending&&!calling&&$('#elapsed').textContent==='Working…')$('#elapsed').textContent='Ready';
 for(const btn of document.querySelectorAll('[data-voice]')){btn.disabled=occupied;btn.classList.toggle('active',btn.dataset.voice===mode);btn.setAttribute('aria-pressed',String(btn.dataset.voice===mode));}
 $('#mode').value=mode;fitDraft();
}
const greetings={
 brief:'What would you like to know?',loop:'Need a quick summary?',tools:'Which amount should I check?',
 'tool-failure':'Which ID should I look up?',guardrails:'Which records can I open?',delegation:'What should we review?',
 history:'What would you like to tell me?', 'past-history':'Looking for an earlier conversation?',
 memory:'How do you like your answers?',context:'How can I help with your request?',
};
const promptLabels={
 brief:['Without ID','With CLM-104'],
 guardrails:['CLM-105','CLM-104'],
 history:['Message 1','Message 2'],
 context:['Message A','Message B']
};
const lessonHints={
 guardrails:'Ask for CLM-105 before and after editing tools.py. Then try CLM-104, the record you can access.',
 history:'Send message 1. When I reply, message 2 will appear below.',
 context:'This opens a chat. In the workshop, use Score both messages to compare A and B.'
};
function choose(value){
 if(mode!==value&&calling)endCall();
 if(mode!==value)note();
 mode=value;
 $('#phone-task').textContent=mode==='chained'?'Send a voice message':mode!=='text'?'Ready to talk?':greetings[current.lesson]||'How can I help?';
 const hint=exercise?lessonHints[current.lesson]||'Edit the message below, then send it.':'Ask me about your claim.';
 $('#phone-hint').textContent=mode==='chained'?'Tap the microphone to record your question.':mode!=='text'?'Tap the call button to start speaking.':hint;
 refresh();
}
function renderState(data){
 const state=data.state,changed=!hasState||current.lesson!==state.lesson;
 const disconnected=ready&&!data.keyConnected;
 if(changed||disconnected){
  // Never relay an old phone transcript into a new lesson.
  if(hasState){cancelPending();capture.discard();calling=false;endCall();}
  setEvaluation(null);resetChat();
 }
 if(!ready&&data.keyConnected)note();
 current=state;ready=data.connected&&data.keyConnected;
 const previousPrompt=exercise?.prompt;
 exercise=data.exercise||null;workshopBusy=!!data.busy;hasState=true;
 if(changed)draft(typeof data.draft==='string'?data.draft:exercise?.prompt||'');
 else if(data.draft===undefined&&composer.value===previousPrompt&&exercise?.prompt&&exercise.prompt!==previousPrompt)draft(exercise.prompt);
 document.body.classList.toggle('needs-project',!ready);$('#link-state').textContent=ready?(pair?'Linked to workshop':local?'Local project':'Saved project'):'Project required';
 const info=features[current.lesson]||['Test your assistant','Try a real conversation here, then open Promptfoo in the workshop to test the same backend.'];
 $('#stage-label').textContent=(data.modified?'Edited · ':'')+(data.focus||'Your app');
 $('#stage').textContent=exercise?.topic||info[0];$('#task').textContent=exercise?.task||info[1];
 document.body.classList.toggle('lesson-phone',!!exercise);
 $('#prompt-bar').hidden=!exercise;
 $('#restore-prompt').hidden=!exercise?.prompt;
 const [first,second]=promptLabels[state.lesson]||['Use lesson prompt','Follow-up'];
 $('#restore-prompt').textContent=first;
 $('#follow-up').textContent=second;
 const badge=$('#phone-source');
 badge.textContent=(data.modified?'Edited · ':'')+(data.focus||exercise?.topic||'');
 badge.title=badge.textContent;badge.classList.toggle('edited',!!data.modified);
 const options=availableModes(state);$('#modes').replaceChildren();$('#mode').replaceChildren();
 $('#phone-mode').hidden=$('#modes').hidden=options.length===1;
 for(const [value,label] of options){
  const button=append($('#modes'),'button',label);button.dataset.voice=value;
  button.onclick=()=>{choose(value);send({kind:'mode',lesson:current.lesson,mode:value});};
  append($('#mode'),'option',label).value=value;
 }
 choose(options.some(([key])=>key===state.mode)?state.mode:'text');
 $('#prompts').replaceChildren();
 // Standalone downloaded apps have no workshop brief. Suggestions are
 // editable starters and never submit a request on the user's behalf.
 $('#prompts').hidden=!!exercise;
 if(!exercise){
  for(const text of ['What’s saved for CLM-104?','What should I send next?']){
   const button=append($('#prompts'),'button',text);
   button.onclick=()=>insert(text);
  }
 }
 if(local&&!ready)note('Set OPENAI_API_KEY in your terminal and restart the local app.');
}
$('#mode').onchange=()=>{choose($('#mode').value);send({kind:'mode',lesson:current.lesson,mode});};
$('#connect').onclick=()=>{
 if(local)return;
 if(pair&&linked){send({kind:'key'});if(!embed)note('Return to the workshop tab to connect your key. This phone will update automatically.');if(window.opener)window.opener.focus();}
 else window.open('/#lab/brief','_blank','noopener');
};
async function api(path,body){
 const response=await fetch(path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(65000)}:{cache:'no-store'});
 if(!response.headers.get('content-type')?.includes('json'))throw Error('Reopen the workshop and sign in again.');
 const data=await response.json();if(!response.ok||data.error)throw Error(data.error||'Request failed.');return data;
}
async function request(job){
 if(pair)return new Promise((resolve,reject)=>{
  const request=crypto.randomUUID();
  const timeout=setTimeout(()=>{queue.delete(request);reject(Error('The workshop did not respond. Open My app again from the workshop.'));},95000);
  queue.set(request,{resolve,reject,timeout});send({kind:'run',lesson:current.lesson,job,request});
 });
 if(!local)source=await api('/studio-api/workspace');
 const response=await fetch('/studio-api/run',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...job,files:source.files,mode:'live',stream:true}),signal:AbortSignal.timeout(90000)});
 return readRun(response,observe);
}
function cancelPending(){
 sending=false;
 for(const req of queue.values()){
  clearTimeout(req.timeout);req.reject(Error('The conversation changed.'));
 }
 queue.clear();
}
if(pair){
 pair.onmessage=({data})=>{
  if(data.client&&data.client!==client)return;
  if(data.kind==='state'){linked=true;renderState(data);return;}
  if(data.lesson&&data.lesson!==current.lesson)return;
  if(data.kind==='evaluation'){setEvaluation(data);return;}
  if(data.kind==='hide-embed'&&embed){if(calling)endCall();return;}
  if(data.kind==='reset'){
   cancelPending();capture.discard();calling=false;workshopBusy=false;endCall();setEvaluation(null);resetChat();
   measurements.clear();$('#timings').replaceChildren();$('#compare').hidden=true;return;
  }
  if(data.kind==='stop'){capture.discard();if(calling)endCall();return;}
  if(data.kind==='disconnected'){
   cancelPending();capture.discard();calling=false;workshopBusy=false;endCall();ready=false;linked=false;refresh();$('#link-state').textContent='Disconnected';
   note('The workshop closed. Open My app again from the workshop.');return;
  }
  if(data.kind==='draft'){
   if(data.sender!==client&&typeof data.text==='string')draft(data.text);
   return;
  }
  if(data.kind==='lesson-error'){fail(Error(data.message));return;}
  if(data.kind==='history'&&data.sender!==client&&!sending&&!calling){
   const items=data.messages||[];
   if(ready)note();
   conversation=data.conversation||null;messages.length=0;lastTranscript=null;
   $('#messages').replaceChildren();$('#welcome').hidden=!!items.length;
   if(data.report||!items.length)clearTrace();
   for(const m of items)show(m.role,m.text,false,true);
   if(data.report)report(data.report);
   if(items.length)tick();else $('#scroller').scrollTop=0;
   return;
  }
  const entry=queue.get(data.request);if(!entry)return;
  if(data.kind==='event'){observe(data.event);return;}
  clearTimeout(entry.timeout);queue.delete(data.request);
  if(data.kind==='error')entry.reject(Error(data.error));else entry.resolve(data.result);
 };
}
async function agent(action,{message,inputKind}){
 if(!calling)clearTrace();
 $('#elapsed').textContent='Working…';const start=performance.now();
 const generation=speechRevision,previous=conversation;
 // Start fresh so the agent cannot reuse an amount from before the access check.
 const accessTest=exercise&&current.lesson==='guardrails';
 const result=await request({action,message,inputKind,conversation:accessTest?null:conversation});
 if(generation!==speechRevision)throw Error('Call ended before the answer arrived.');
 if((accessTest||previous&&result.conversation&&previous!==result.conversation)&&messages.length>1){
  const last=messages.at(-1);
  messages.length=0;$('#messages').replaceChildren();
  if(last?.role==='user')show('user',last.text,false,true);
  if(!accessTest)trace('New conversation',current.lesson==='history'&&message===exercise?.prompt?'Two-message test started':'Source changed','revision');
 }
 if(result.error||!result.answer)throw Error(result.error||'The agent did not return a reply.');
 conversation=result.conversation??null;result.elapsedMs??=Math.round(performance.now()-start);report(result);return result;
}
function fail(error){note(error.message||String(error));$('#elapsed').textContent='Failed';}
$('#compose').onsubmit=async e=>{
 e.preventDefault();const message=$('#message').value.trim();
 if(sending||calling||workshopBusy||!message)return;
 if(!ready){if(!local)$('#connect').click();return;}
 const generation=speechRevision;
 note();show('user',message);draft('',true);sending=true;refresh();tick();
 try{
  const result=await agent('chat',{message});
  if(generation===speechRevision)show('assistant',result.answer);
 }catch(error){
  if(generation===speechRevision){
   if(current.lesson==='history'&&error.message.startsWith('A run is already active')&&messages.at(-1)?.role==='user'){
    messages.pop();
    $('#messages').lastElementChild?.remove();
    $('#welcome').hidden=!!messages.length;
   }
   fail(error);draft(message,true);
  }
 }finally{
  if(generation===speechRevision){sending=false;refresh();composer.focus();}
 }
};
$('#new').onclick=()=>{resetChat();publishDraft();relay();};

const capture=attachCallCapture({onStatus:text=>note(text),onClip:clip=>send({kind:'clip',clip})});
const config=architecture=>request({action:'voice-config',architecture});
function status(value){$('#call-status').textContent=value||'Connecting…';if(value?.startsWith('Press play'))$('#stream-audio').controls=true;}
const streaming=installStreaming({api,run:agent,getMode:()=>ready?'live':'unconnected',getConfig:config,
 getConversation:()=>conversation,resetConversation:()=>{conversation=null;},getLesson:()=>current.lesson,
 comparison:{begin(){},event(){},end(){}},onStatus:status,
 onAudioStreams:streams=>{if(!streams)capture.stop();else if($('#capture').checked)capture.start(streams);},
 toast:text=>{endCall();fail(text);},
 onEvent:event=>{
  timing(event);
  if(event.type!=='voice.output_signal'||!activity.has('first:audio')){
   if(event.type==='voice.output_signal'&&event.since_input_end_ms!=null)trace('First audio signal',event.since_input_end_ms+' ms','first:audio');
   else observe(event);
  }
  if(!event.type.endsWith('.delta'))send({kind:'voice-event',event});
  if(event.type==='session.input_transcript.delta')show('user',event.delta,true);
  if(event.type==='conversation.item.input_audio_transcription.completed')show('user',event.transcript);
  if(['response.output_audio_transcript.delta','session.output_transcript.delta'].includes(event.type))show('assistant',event.delta,true);
  if(event.type==='response.done'||event.type==='input_audio_buffer.speech_stopped'){lastTranscript=null;relay();}
  if(event.type==='voice.error'){endCall();fail(event.error?.message||'Voice session ended.');}
 }});
function endCall(){
 speechRevision++;clearTimeout(recordTimer);if(recorder?.state==='recording')recorder.stop();
 stream?.getTracks().forEach(t=>t.stop());stream=null;streaming.stop();capture.stop();$('#capture').checked=false;
 $('#stream-audio').controls=false;$('#speech').pause();$('#speech').hidden=true;
 if(audioURL){URL.revokeObjectURL(audioURL);audioURL=null;}
 if(calling)relay();calling=false;$('#heard').hidden=true;refresh();
}
async function record(){
 const token=speechRevision;status('Allow microphone access…');
 const mic=await navigator.mediaDevices.getUserMedia({audio:true});
 if(token!==speechRevision){mic.getTracks().forEach(t=>t.stop());return;}
 stream=mic;
 const chunks=[],device=new MediaRecorder(stream);recorder=device;
 recorder.ondataavailable=e=>chunks.push(e.data);
 recorder.onstop=async()=>{
  mic.getTracks().forEach(t=>t.stop());if(recorder===device)recorder=null;if(token!==speechRevision)return;
  clearTimeout(recordTimer);started=performance.now();status('Converting speech to text…');$('#end').textContent='Cancel';
  try{
   const blob=new Blob(chunks,{type:device.mimeType});if(blob.size>3000000)throw Error('Record a shorter voice message.');
   const audio=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result.split(',')[1]);reader.onerror=reject;reader.readAsDataURL(blob);});
   if(token!==speechRevision)return;
   const {integration}=await config('chained');if(token!==speechRevision)return;
   const t0=performance.now();const heard=await transcribeRecording(api,{audio,mime:blob.type},integration);
   if(token!==speechRevision)return;
   const transcriptionMs=Math.round(performance.now()-t0);trace('Speech to text',transcriptionMs+' ms','stt');meta('Transcription',heard.model);
   if(!heard.text?.trim())throw Error('No speech detected. Record another message.');
   show('user',heard.text);status('Looking that up…');
   const result=await agent('chat',{message:heard.text,inputKind:'voice'});if(token!==speechRevision)return;
   trace('Agent',result.elapsedMs+' ms','agent');show('assistant',result.answer);status('Preparing audio…');
   const t1=performance.now();const speech=await speakAnswer(api,result.answer,integration);if(token!==speechRevision)return;
   const ttsMs=Math.round(performance.now()-t1);trace('Text to speech',ttsMs+' ms','tts');meta('Speech',speech.model);
   const player=$('#speech');audioURL=URL.createObjectURL(new Blob([Uint8Array.from(atob(speech.audio),c=>c.charCodeAt(0))],{type:'audio/mpeg'}));
   player.hidden=false;player.src=audioURL;player.onended=()=>endCall();
   player.onplaying=()=>{
    if(token!==speechRevision)return;
    inputMarker=started;$('#heard').hidden=false;
    timing({type:'voice.chained.timing',recordingStopToPlaybackMs:performance.now()-started,transcriptionMs,backendMs:result.elapsedMs,ttsMs});
    status('Playing reply');trace('Playback started',Math.round(performance.now()-started)+' ms','play');$('#end').textContent='Stop';};
   try{await player.play();}catch{player.controls=true;status('Press play to hear your reply.');}
  }catch(error){if(token===speechRevision){endCall();fail(error);}}
 };
 recorder.start();status('Recording…');$('#end').textContent='Send';
 recordTimer=setTimeout(()=>{if(token===speechRevision&&recorder?.state==='recording')recorder.stop();},25000);
}
$('#talk').onclick=async()=>{
 if(!ready||calling||sending||workshopBusy||mode==='text')return;
 note();clearTrace();calling=true;callEvents=[];inputMarker=null;$('#end').textContent='End';status('Connecting…');refresh();
 const generation=speechRevision;
 try{if(mode==='chained')await record();else{resetChat();await streaming.start();}}catch(error){if(generation===speechRevision){endCall();fail(error);}}
};
$('#end').onclick=()=>{if(mode==='chained'&&recorder?.state==='recording')recorder.stop();else endCall();};
window.addEventListener('pagehide',()=>{capture.discard();endCall();});
async function init(){
 refresh();
 if(pair){send({kind:'ready'});setTimeout(()=>{if(!linked)note('Reopen My app in the workshop to link this window.');},8500);return;}
 source=await api('/studio-api/workspace');local=!!source.local;
 if(local){$('#home').href='/';$('#home').target='_self';}
 const state=source.mobileState||buildState('brief',['chained','speech','live']);
 renderState({state,keyConnected:!!source.capacity?.key?.connected,connected:true});
}
init().catch(fail);
