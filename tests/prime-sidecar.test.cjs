const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');

test('Prime sidecar exposes bounded typed JSONL lifecycle', async () => {
  const root = path.resolve(__dirname, '..', 'prime-sidecar');
  const exe = process.platform === 'win32' ? 'agoragentic-prime-sidecar.exe' : 'agoragentic-prime-sidecar';
  const child = spawn(path.join(root, '..', 'vendor', 'prime', exe), [], { cwd: root });
  let buf = ''; const rows = [];
  child.stdout.on('data', d => { buf += d; while (buf.includes('\n')) { const i = buf.indexOf('\n'); rows.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
  const send = v => child.stdin.write(JSON.stringify(v) + '\n');
  await new Promise(r => setTimeout(r, 100));
  send({ command: 'start', goal: 'bounded test goal', max_steps: 2, max_tokens: 100 });
  await new Promise(r => setTimeout(r, 100)); assert.equal(rows[0].event, 'started'); const id = rows[0].run.run_id;
  send({ command: 'checkpoint', run_id: id, summary: 'evidence' });
  send({ command: 'child_result', run_id: id, id: 'child-1', status: 'succeeded', exit_code: 0, summary: 'typed result' });
  send({ command: 'turn', run_id: id, token_delta: 1, terminal: true });
  send({ command: 'stop', run_id: id }); await new Promise(r => setTimeout(r, 100));
  assert.equal(rows.at(-2).run.status, 'complete'); assert.equal(rows.at(-1).run.status, 'complete'); child.kill();
});
