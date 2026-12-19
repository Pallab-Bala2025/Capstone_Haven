export const voiceTasks = [{id:'integration',title:'Same lookup · before and after',script:'Ask: “Look up CLM-104. What amount is saved?” Run before editing, make the lesson’s one code change, then reconnect or record again and repeat.',observe:'Listen for the setting you changed. The saved amount should remain the same. Record the actual result and timing; first sound may be an acknowledgment.'}];

// One dispatcher for both architectures. Only a newer task delegation supersedes work;
// transcript fragments and listening sounds alone do not cancel a task.
export function createVoiceDispatcher(execute,onEvent=()=>{}) {
 let generation=0,serial=0,pending=null,active=null,seen=new Set();
 async function drain(){
  while(pending){const job=pending;pending=null;const started=performance.now();
   try{onEvent('voice.backend.dispatched',{job_id:job.id});const result=await execute(job.text);
    const stale=job.generation!==generation||job.serial!==serial;
    onEvent('voice.backend.completed',{job_id:job.id,backend_ms:Math.round(performance.now()-started),session_id:result.session,turn_id:result.turn,source_revision:result.revision,stale});
    if(stale)onEvent('voice.result.suppressed',{job_id:job.id});
    await job.deliver(stale?{error:'Superseded by a newer request. Use the latest task result.',superseded:true}:{answer:result.answer,session_id:result.session,turn_id:result.turn},stale);
   }catch(error){onEvent('voice.backend.failed',{job_id:job.id,error:error.message});await job.deliver({error:'Backend lookup failed. Do not invent a value.',detail:error.message},job.generation!==generation||job.serial!==serial);}
  }
 }
 return {
  enqueue(id,text,deliver){if(seen.has(id))return active;seen.add(id);const old=pending;if(old)old.deliver({error:'Superseded by a newer request.',superseded:true},true);pending={id,text,deliver,generation,serial:++serial};if(!active)active=drain().finally(()=>{active=null;});return active;},
  reset(){generation++;serial++;pending=null;seen=new Set();},
  idle(){return active||Promise.resolve();},
 };
}

export function installVoiceComparison(record,getLesson=()=>null){
 const $=s=>document.querySelector(s);let current=null;const rows=[];
 $('#voice-task').innerHTML=voiceTasks.map(t=>`<option value="${t.id}">${t.title}</option>`).join('');
 
 function render(){const sec=v=>v==null?'—':(v/1000).toFixed(2)+' s';$('#voice-metrics').textContent=current
  ? current.phase+' · First signal '+sec(current.firstAudioMs)+' · Answer heard '+sec(current.groundedMs)+' · Lookup '+sec(current.backendMs)
  : 'Your times will appear here.';
 $('#voice-end-marker').disabled=!current||current.ended||current.requestFinished!=null;
 $('#voice-grounded-marker').disabled=current?.requestFinished==null||current.groundedMs!=null||!!current.error||!!(current.ended&&current.mode!=='chained');
 $('#voice-save-observation').disabled=!current;
 $('#voice-results').replaceChildren();for(const r of rows.filter(r=>r.lesson===getLesson())){const tr=document.createElement('tr');for(const v of [r.phase,r.model,r.sourceRevision?.slice(0,10)||'Unknown',sec(r.firstAudioMs),sec(r.groundedMs),sec(r.backendMs),sec(r.sttMs),sec(r.reviewMs),sec(r.ttsMs),r.error||r.observation||'Not recorded']){const td=document.createElement('td');td.textContent=v;tr.append(td);}$('#voice-results').append(tr);}
 }
 $('#voice-task').onchange=()=>{current=null;$('#voice-observation').value='';render();};
 $('#voice-end-marker').onclick=()=>{if(!current)return;current.requestFinished=performance.now();current.firstAudioMs=null;current.groundedMs=null;record('voice.measurement.request_finished',{attempt:current.id,method:'learner marker; includes reaction time'});render();};
 $('#voice-grounded-marker').onclick=()=>{if(!current||current.requestFinished==null)return;current.groundedMs=Math.round(performance.now()-current.requestFinished);record('voice.measurement.grounded_heard',{attempt:current.id,elapsed_ms:current.groundedMs,method:'learner confirmation; includes reaction time'});render();};
 $('#voice-save-observation').onclick=()=>{if(!current)return;current.observation=$('#voice-observation').value.trim();record('voice.comparison.observation',{...current});render();};
 $('#voice-export-comparison').onclick=()=>{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(rows.filter(r=>r.lesson===getLesson()),null,2)],{type:'application/json'}));a.download='voice-comparison.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);};
 window.addEventListener('claims:lesson-change',()=>queueMicrotask(()=>{current=rows.filter(r=>r.lesson===getLesson()).at(-1)||null;$('#voice-observation').value=current?.observation||'';render();}));
 window.addEventListener('claims:lesson-reset',event=>{for(let i=rows.length-1;i>=0;i--)if(event.detail.all||rows[i].lesson===event.detail.lesson)rows.splice(i,1);current=null;$('#voice-observation').value='';$('#voice-phase').value='Before edit';$('#voice-backend-state').textContent='Not started';render();});
 return {begin(mode,revision,vad,settings){current={mode,lesson:getLesson(),id:crypto.randomUUID(),phase:$('#voice-phase').value,task:voiceTasks.find(t=>t.id===$('#voice-task').value).title,model:mode==='chained'?'STT → agent → TTS':mode==='live'?'gpt-live-1.1':'gpt-realtime',sourceRevision:revision,settings,vad:mode==='live'?'model-managed':vad,requestFinished:null,firstAudioMs:null,groundedMs:null,backendMs:null,backendRuns:[],ended:false};rows.push(current);$('#voice-backend-state').textContent='Not started';$('#voice-task').disabled=true;$('#voice-phase').disabled=true;$('#voice-observation').value='';render();record('voice.comparison.started',{...current});},end(){if(current){current.ended=true;render();}$('#voice-task').disabled=false;$('#voice-phase').disabled=false;},event(type,detail){if(!current)return;if(type==='voice.backend.failed'||type==='voice.attempt.failed')current.error=detail.error||'Attempt failed';if(type==='voice.recording.finished')current.requestFinished=detail.at_ms;if(type==='voice.chained.timing'){Object.assign(current,{sourceRevision:detail.revision,models:detail.models,reviewMs:detail.reviewMs,sttMs:detail.transcriptionMs,ttsMs:detail.ttsMs,backendMs:detail.backendMs,firstAudioMs:detail.recordingStopToPlaybackMs});}if(type==='voice.backend.completed')current.sourceRevision=detail.source_revision||current.sourceRevision;if(type==='voice.output_signal'&&current.requestFinished!=null&&current.firstAudioMs==null)current.firstAudioMs=Math.round(performance.now()-current.requestFinished);if(type==='voice.backend.completed'){current.backendMs=detail.backend_ms;current.backendRuns.push(detail);}render();}};
}
