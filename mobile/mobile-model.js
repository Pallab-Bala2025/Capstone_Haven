export const voices={text:'Text',chained:'Chained',realtime:'Realtime',live:'GPT-Live 1.1'};
export const modes={chained:'chained',speech:'realtime',live:'live'};
export const features={
 brief:['Ask Haven','Send a question and follow the reply from the agent.'],
 loop:['A clearer answer','Ask for the saved amount. Check the headings after editing the instructions.'],
 tools:['Check the function’s answer','Ask about CLM-104 before and after changing the practice function. Match each reply to the amount it returned. The saved record stays unchanged.'],
 'tool-failure':['Check a missing record','In the workshop, only CLM-104 is in the practice function. Try CLM-105, then ask for CLM-104 again.'],
 delegation:['Compare two amounts','One subagent summarizes the record. The other compares the saved and reported amounts. Check for both IDs in Live activity.'],
 history:['Follow-up questions','Send two messages. A repeated session ID shows that the agent can follow the conversation.'],
 'past-history':['Recall an earlier chat','Attach your history store in the lab. Start a new chat and ask about an earlier one.'],
 memory:['Personal preferences','Connect your memory store. Ask Haven to remember a preference and try it in a new chat.'],
 context:['Did the user ask for approval?', 'Score two messages. Change the question from finding the word “approve” to asking what the user wants.'],
 chained:['A voice message','Record a question, then listen. The trace separates transcription, agent time and speech.'],
 speech:['Realtime turn detection','Pause after “Look up CLM-104” and listen for whether Haven waits for you to finish the question.'],
 live:['A live conversation','Try the same call with GPT-Live 1.1. Listen for the first sound, then the saved amount. An acknowledgment can come before the lookup finishes.'],
 guardrails:['Check who can read a record','You can read CLM-104. Try CLM-105, enable the permission check in tools.py, then retry both IDs.'],
};
export function buildState(lesson,done=[],previous){
 const earned=[...new Set([...done,lesson].filter(id=>Object.hasOwn(features,id)))];
 const options=availableModes({lesson,features:earned}).map(([key])=>key);
 // Entering a lesson picks a default. Ordinary workspace updates must never
 // override the user's subsequent selection or hang up a running call.
 return {version:1,lesson,features:earned,mode:options.includes(previous)?previous:(Object.hasOwn(modes,lesson)?modes[lesson]:'text')};
}
export function availableModes(state){
 if(state.lesson==='guardrails')return [['text',voices.text]];
 return Object.entries(voices).filter(([value])=>value==='text'||(state.features||[]).some(id=>modes[id]===value));
}
const ms=value=>Number.isFinite(value)&&value>=0?Math.round(value):null;

// Supply one attempt's events. The first usable signal may be a greeting or
// acknowledgment. Only an explicit learner marker identifies a grounded answer.
export function summarizeTiming(mode,events=[]){
 const reference={
  text:'Agent response',
  chained:'Recording stopped → playback',
  realtime:'Speech stopped → received signal',
  live:'Latest transcript update → received signal'
 }[mode];
 const result={mode,firstAudioMs:null,backendMs:null,sttMs:null,ttsMs:null,groundedMs:null,reference,backendCalls:0};
 for(const entry of events){
  const e=entry?.raw??entry;
  if(!e||(e.architecture&&e.architecture!==mode))continue;
  if(mode==='chained'&&e.type==='voice.chained.timing'){
   result.sttMs??=ms(e.transcriptionMs);
   result.ttsMs??=ms(e.ttsMs);
   result.backendMs??=ms(e.backendMs);
   result.backendCalls=Number(result.backendMs!==null);
   result.firstAudioMs??=ms(e.recordingStopToPlaybackMs);
  }
  if(mode==='realtime'||mode==='live'){
   if(e.type==='voice.output_signal')result.firstAudioMs??=ms(e.since_input_end_ms);
   if(e.type==='voice.backend.completed'&&!e.stale){
    result.backendMs??=ms(e.backend_ms);
    result.backendCalls++;
   }
  }
  if(e.type==='voice.measurement.grounded_heard')result.groundedMs??=ms(e.elapsed_ms);
 }
 return result;
}
export function describeEvent(entry,lesson){
 const event=entry?.raw??entry;
 if(!event)return;
 const {item,turn,subagent,type=''}=event;
 if(type==='agent.session.subagent.created'&&subagent?.id)return ['Specialist started',subagent.id,'child:'+subagent.id];
 if(type==='voice.output_signal'&&ms(event.since_input_end_ms)!==null)return ['Audio signal',ms(event.since_input_end_ms)+' ms','audio:'+event.at_ms];
 if(type==='voice.backend.dispatched')return ['Agent requested',event.architecture,'dispatch:'+event.at_ms];
 if(type==='voice.backend.completed')return [event.stale?'Earlier answer set aside':'Agent replied',ms(event.backend_ms)===null?event.architecture:ms(event.backend_ms)+' ms','result:'+event.at_ms];
 if(type==='voice.session.connected')return ['Call connected',event.session_id,'session:'+event.session_id];
 if(type==='lab.decision.completed'){
  const {probability,latency_ms}=event.decision||{};
  const score=Number.isFinite(probability)?probability.toFixed(3):'Unavailable';
  return [event.decision?.question?'Probability of yes':'Action intent score',score+(ms(latency_ms)===null?'':' · '+ms(latency_ms)+' ms'),'decision'];
 }
 if(type==='lab.function.failed')return [event.name||'Tool failed',String(event.error||'Lookup failed'),'failure:'+(event.invocation_id||event.name)];
 if(lesson==='guardrails'&&type==='lab.function.completed'&&event.name==='get_claim_evidence'){
  if(typeof event.call_id!=='string'||!event.call_id.trim()||event.synthetic||event.error||(event.status&&event.status!=='completed'))return;
  let args=event.arguments,result=event.output;
  try {
   if(typeof args==='string')args=JSON.parse(args);
   if(typeof result==='string')result=JSON.parse(result);
  }catch{return;}
  const id=args?.claim_id;
  if(typeof id!=='string'||!/^CLM-[0-9]{3}$/.test(id))return;
  const key='callback:'+event.call_id;
  if(result?.error==='Access denied'&&Object.keys(result).length===1)return ['Python · '+id,result.error,key];
  if(!result?.error&&result?.claim_id===id&&Number.isFinite(result.amount)&&result.amount>=0)return ['Python · '+id,String(result.amount),key];
 }
 if(item?.type==='function_call')return [item.name||'Function called',item.status||'Requested','call:'+(item.call_id||item.id)];
 if(item?.type==='function_call_output')return ['Tool returned',item.status||'Received','output:'+(item.call_id||item.id)];
 if(item?.type==='message'&&item.role==='assistant'&&item.status==='completed')return ['Assistant replied',item.phase||'Completed','reply:'+item.id];
 if(turn?.id)return ['Agent turn',turn.status||turn.id,'turn:'+turn.id];
 if(type.match(/(memory|history)/)&&!type.endsWith('.delta'))return ['Context',type.split('.').slice(-2).join(' · '),type];
 if(type.endsWith('.failed'))return ['Request failed',type,'failure:'+type];
}
export async function readRun(response,emit){
 if(!response.headers.get('content-type')?.includes('ndjson')){
  const data=await response.json();if(!response.ok||data.error)throw Error(data.error||'Run failed');
  for(const event of data.events||[])emit(event);return data;
 }
 const reader=response.body.getReader(),decoder=new TextDecoder(),events=[];
 let buffer='',result,error;
 function consume(line){
  if(!line.trim())return;
  const packet=JSON.parse(line);
  if(packet.kind==='event'){events.push(packet.event);emit(packet.event);}
  if(packet.kind==='result')result=packet.result;
  if(packet.kind==='error')error=packet.error;
 }
 for(;;){const part=await reader.read();if(part.done)break;buffer+=decoder.decode(part.value,{stream:true});const lines=buffer.split('\n');buffer=lines.pop();lines.forEach(consume);}
 consume(buffer+decoder.decode());
 if(error||!result||result.error)throw Error(error||result?.error||'The response ended early. Try again.');
 result.events??=events;return result;
}
