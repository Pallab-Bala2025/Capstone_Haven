// Chained: speech recognition → existing agent → speech synthesis.
// Each call below is used by the live app, not a slide-only example.
export async function transcribeRecording(api, recording, integration) {
  return api('/studio-api/audio', {
    action: 'transcribe', ...recording, integration,
  });
}
export async function askExistingAgent(run, text) {
  return run('chat', {message: text, inputKind: 'voice', preservePanel: true});
}
export async function speakAnswer(api, answer, integration) {
  return api('/studio-api/audio', {
    action: 'speak', text: answer.slice(0, 4000), integration,
  });
}

// Realtime: answer its function call using the existing agent's result.
export function realtimeToolOutput(callId, result) {
  return {type: 'conversation.item.create', item: {
    type: 'function_call_output', call_id: callId,
    output: JSON.stringify(result),
  }};
}

// GPT-Live: answer its client delegation using the same agent's result.
export function liveDelegationOutput(delegationId, result) {
  return {type: 'session.commentary.append', event_id: crypto.randomUUID(),
    delegation_id: delegationId, content: JSON.stringify(result)};
}
