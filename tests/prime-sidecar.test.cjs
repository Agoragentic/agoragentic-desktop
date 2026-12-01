const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');

test('Prime sidecar exposes bounded typed JSONL lifecycle', async () => {
  const root = path.resolve(__dirname, '..', 'prime-sidecar');
  const exe = process.platform === 'win32' ? 'agoragentic-prime-sidecar.exe' : 'agoragentic-prime-sidecar';
  const child = spawn(path.join(root, '..', 'vendor', 'prime', exe), [], { cwd: root });
  let buf = ''; const rows = [], waiters = new Set();
  const finishWaiters = () => { for (const waiter of [...waiters]) waiter.check(); };
  child.stdout.on('data', d => { buf += d; while (buf.includes('\n')) { const i = buf.indexOf('\n'); const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line.trim()) rows.push(JSON.parse(line)); finishWaiters(); } });
  const waitFor = (predicate, ms = 3000) => new Promise((resolve, reject) => {
    const waiter = { check() { const row = rows.find(predicate); if (!row) return; clearTimeout(timer); waiters.delete(waiter); resolve(row); } };
    const timer = setTimeout(() => { waiters.delete(waiter); reject(new Error('Timed out waiting for Prime sidecar event.')); }, ms); waiters.add(waiter); waiter.check();
  });
  const send = v => { if (!child.stdin.write(JSON.stringify(v) + '\n')) throw Error('Prime sidecar stdin closed.'); };
  try {
    send({ command: 'start', goal: 'bounded test goal', max_steps: 2, max_tokens: 100 });
    const started = await waitFor(row => row.event === 'started'); assert.equal(started.event, 'started'); const id = started.run.run_id;
    send({ command: 'checkpoint', run_id: id, summary: 'evidence' });
    send({ command: 'child_result', run_id: id, id: 'child-1', status: 'succeeded', exit_code: 0, summary: 'typed result' });
    send({ command: 'turn', run_id: id, token_delta: 1, terminal: true });
    send({ command: 'stop', run_id: id });
    await waitFor(row => row.run?.run_id === id && row.run.status === 'complete');
    assert.equal(rows.at(-1).run.status, 'complete');
  } finally {
    child.kill();
    await new Promise(resolve => { if (child.exitCode !== null) return resolve(); const timer = setTimeout(resolve, 1000); child.once('close', () => { clearTimeout(timer); resolve(); }); });
  }
});
