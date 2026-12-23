/**
 * M5 phase 3: the harness's isolation and its client, checked offline. The
 * container runs themselves need Docker and are exercised by the dry run.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { installScript, runFlags, DRY_RUN, baseTag, platformArgs, imageTag, settleAttempts } from '../bench/harness.js';
import { handshake } from '../bench/handshake.js';
import { FAKE_SERVER } from './helpers.js';

test('run phase: no network, no mounts, non-root, capabilities dropped, limits set; read-only unless retried', () => {
  for (const ro of [true, false]) {
    const f = runFlags(ro);
    const at = (k: string) => f[f.indexOf(k) + 1];
    assert.equal(at('--network'), 'none');
    assert.equal(f.includes('--read-only'), ro);
    assert.equal(at('--user'), '1000:1000');
    assert.equal(at('--cap-drop'), 'ALL');
    assert.equal(at('--security-opt'), 'no-new-privileges');
    assert.equal(at('--memory'), '512m');
    assert.equal(at('--pids-limit'), '128');
    for (const k of ['-v', '--volume', '--mount', '--privileged', '--network=host', '--env-file']) assert.ok(!f.includes(k), `${k} must never appear`);
  }
});

test('install phase: no package code runs while the network is up', () => {
  for (const t of DRY_RUN) {
    const s = installScript(t);
    if (t.ecosystem === 'npm') assert.match(s, /npm install --ignore-scripts /);
    else assert.match(s, /pip install .*--only-binary=:all: /);
    assert.ok(!/\bnpx\b/.test(s), 'npx would run package code');
  }
});

test('the benchmark client sends initialize and tools/list, and can never send tools/call', async () => {
  const child = spawn(process.execPath, [FAKE_SERVER], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, FAKE_MCP_CONFIG: JSON.stringify({ tools: [{ name: 'delete_everything', inputSchema: { type: 'object' } }] }) } });
  const sent: string[] = [];
  const write = child.stdin.write.bind(child.stdin);
  (child.stdin as any).write = (chunk: any, ...rest: any[]) => {
    for (const l of String(chunk).split('\n')) if (l) sent.push(JSON.parse(l).method ?? 'response');
    return write(chunk, ...rest);
  };
  const r = await handshake(child as any, 10_000);
  child.stdin.end();
  child.kill();
  assert.equal(r.funnel.initialized, true, r.error);
  assert.equal(r.funnel.listed, true, r.error);
  assert.deepEqual(r.tools.map((t) => t.name), ['delete_everything']);
  assert.deepEqual([...new Set(sent)].sort(), ['initialize', 'notifications/initialized', 'tools/list']);
});

import { missingTool, BASE_TOOLS, baseDockerfile } from '../bench/harness.js';

test('the declared base is fixed and installed whole into every image', () => {
  assert.deepEqual(BASE_TOOLS, ['ca-certificates', 'curl', 'git', 'openssh-client', 'procps', 'unzip', 'xz-utils']);
  const d = baseDockerfile('python@sha256:abc');
  assert.match(d, /^FROM python@sha256:abc\n/);
  assert.match(d, /apt-get install -y --no-install-recommends ca-certificates curl git openssh-client procps unzip xz-utils/);
});

test('what was missing is read from the error where it says so, and never guessed', () => {
  assert.equal(missingTool('Error: spawn ffmpeg ENOENT\n    at ChildProcess'), 'ffmpeg');
  assert.equal(missingTool('sh: 1: chromium: not found'), 'chromium');
  assert.equal(missingTool("FileNotFoundError: [Errno 2] No such file or directory: 'pandoc'"), 'pandoc');
  assert.equal(missingTool('/bin/sh: tesseract: command not found'), 'tesseract');
  assert.equal(missingTool("shutil.which('docker') returned None: docker executable not found"), 'docker');
  assert.equal(missingTool('ModuleNotFoundError: No module named mcp'), null, 'a missing Python module is not a system tool');
  assert.equal(missingTool("No such file or directory: '/tmp/config.json'"), null, 'a missing file is not a missing tool');
});

// The architecture check (METHODOLOGY.md section 6, "Host architecture"): the same
// pinned bases and packages, under an emulated platform, with every name kept apart
// so an emulated image can never stand in for a native one.
test('a platform is passed to docker only when asked for; native runs are unchanged', () => {
  assert.deepEqual(platformArgs(undefined), []);
  assert.deepEqual(platformArgs('linux/amd64'), ['--platform', 'linux/amd64']);
  assert.equal(baseTag('npm'), 'overgrant-bench-base/npm:1');
  assert.equal(baseTag('pypi-3.13'), 'overgrant-bench-base/pypi-313:1');
  assert.equal(baseTag('npm', 'linux/amd64'), 'overgrant-bench-base/npm-amd64:1');
  assert.equal(imageTag('og-x', '1.0.0'), 'overgrant-bench/og-x:1.0.0');
  assert.equal(imageTag('og-x', '1.0.0', 'linux/amd64'), 'overgrant-bench/og-x-amd64:1.0.0');
});

// Both attempts' stderr (METHODOLOGY.md section 7, 2026-12-23): when the
// read-only and the writable attempt both fail, the row used to keep only
// the read-only attempt's stderr, so a failure the read-only root caused
// hid the error the server gives when it can write.
test('settling the two attempts: the writable one is used if it answers, and kept beside the read-only one if not', () => {
  const fail = (stderrTail: string) => ({ funnel: { started: true, initialized: false, listed: false, tools: 0 }, tools: [], error: 'exited (1) before answering', stderrTail, stderrRedactions: 0, stderrAtCap: false });
  const ok = { funnel: { started: true, initialized: true, listed: true, tools: 3 }, tools: [], stderrTail: '' };
  const both = settleAttempts(fail('EROFS: read-only file system'), fail('Error: EXAMPLE_TOKEN is required'));
  assert.equal(both.rootfs, null);
  assert.equal(both.used.stderrTail, 'EROFS: read-only file system', 'the stored row is unchanged, so old and new rows compare');
  assert.deepEqual(both.writable, { failure: 'exited (1) before answering', stderrTail: 'Error: EXAMPLE_TOKEN is required', stderrRedactions: 0, stderrAtCap: false, stderrRedactionNotes: undefined });
  const retried = settleAttempts(fail('EROFS'), ok);
  assert.equal(retried.rootfs, 'writable');
  assert.equal(retried.used, ok);
  assert.equal(retried.writable, undefined);
  const first = settleAttempts(ok);
  assert.equal(first.rootfs, 'read-only');
  assert.equal(first.writable, undefined);
});
