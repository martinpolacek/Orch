// Claude Code hook -> sends the event to the running orch (only in sessions started from orch).
const tab = process.env.ORCH_TAB_ID;
const port = process.env.ORCH_PORT;
const token = process.env.ORCH_TOKEN;
if (!tab || !port) process.exit(0);

const chunks = [];
process.stdin.on('data', c => chunks.push(c));
process.stdin.on('end', async () => {
  let payload = {};
  try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { }
  const event = process.argv[2] || payload.hook_event_name || '';
  // PostToolUse carries the full tool output – orch does not need it
  if (event === 'PostToolUse') payload = { session_id: payload.session_id, agent_id: payload.agent_id, tool_name: payload.tool_name };
  if (event === 'PreToolUse') {
    const { description, subagent_type } = payload.tool_input || {};
    payload = { session_id: payload.session_id, tool_input: { description, subagent_type } };
  }
  delete payload.last_assistant_message;
  if (event === 'StatusLine') {
    const { model, context_window, cost, rate_limits, session_id } = payload;
    payload = { model, context_window: context_window && { used_percentage: context_window.used_percentage }, cost, rate_limits, session_id };
  }
  try {
    await fetch(`http://127.0.0.1:${port}/hook`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-orch-tab': tab, 'x-orch-token': token || '' },
      body: JSON.stringify({ event, payload }),
      signal: AbortSignal.timeout(2000),
    });
  } catch { /* orch not running – that's fine */ }
  process.exit(0);
});
