// Offline: node --test src/ui/diagnostics.test.mjs (Node 24+).
import test, {beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import manifest from '../../package.json' with {type:'json'};
import {diagnostics as d} from './diagnostics.ts';

const report = () => d.getSnapshot().text;
const rows = () => report().trimEnd().split('\n').slice(3).map(s => s.split('\t'));
const last = () => rows().at(-1)?.slice(3);
const fail = async (op, error) => {
  await assert.rejects(d.run(op, () => { throw error; }), actual => actual === error);
};
const deferred = () => Promise.withResolvers();
const bait = ['209912345678', 'ST-synthetic-ticket', 'synthetic@example.invalid',
  'https://campus.invalid/?secret=SYNTHETIC', 'Cookie: sid=SYNTHETIC', 'C:\\Users\\Synthetic\\private.txt',
  '<body>SYNTHETIC</body>', '模拟姓名甲'];
const assertNoBait = () => {
  for (const token of bait) assert.ok(!report().includes(token));
  assert.doesNotMatch(report(), /SYNTHETIC|Synthetic|\.invalid|Error:|\bat\s+\w+\s*\(/);
};

beforeEach(() => { d.setEnabled(true); d.clear(); });

test('success preserves identity, never reads the result or logs arguments, account, mail or response', async () => {
  const value = {account: bait[0], mail: bait[2], response: bait.join('|'),
    get message() { assert.fail('read result.message'); }, toJSON() { assert.fail('serialized result'); }};
  let calls = 0;
  assert.equal(await d.run('grades', () => { calls++; return value; }), value);
  assert.equal(calls, 1);
  assert.equal(rows().length, 1);
  const [utc, op, ms, status, code, stage] = rows()[0];
  assert.equal(rows()[0].length, 6);
  assert.equal(utc, new Date(utc).toISOString());
  assert.match(ms, /^\d+$/);
  assert.deepEqual([op, status, code, stage], ['grades', '成功', '-', '-']);
  assert.equal(report().split('\n')[1], `客户端版本：${manifest.version}`);
  assertNoBait();
});

test('operation names use whole-token membership; unknown ops still execute exactly once', async () => {
  const rejected = [...bait, 'email_unread', 'grades\n', ' grades', 'grades.evil', 'toString', '__proto__', 'constructor'];
  let calls = 0;
  for (const op of rejected) assert.equal(await d.run(op, () => ++calls), calls);
  assert.equal(calls, rejected.length);
  assert.equal(d.getSnapshot().count, 0);
  await fail(bait[0], new Error(bait.join(' ')));
  assert.equal(rows().length, 0);
  assertNoBait();
});

test('plugin runtime display failures record only fixed allowlisted operations', () => {
  const known = ['plugin_runtime_file', 'plugin_runtime_view', 'plugin_runtime_worker'];
  for (const op of known) d.resultFormat(op);
  d.resultFormat(`plugin_runtime_file:${bait[5]}`);
  assert.deepEqual(rows().map(([, op, , status, code, stage]) => [op, status, code, stage]),
    known.map(op => [op, '失败', 'format', 'display']));
  assertNoBait();
});

test('native error envelopes: exact diagnostics only, no getters, stacks or nested data', async () => {
  const raw = new Error(bait.join('|'));
  await fail('login', raw);
  assert.deepEqual(last(), ['失败', 'unknown', '-']);
  await fail('login', {code: 'auth-expired', message: bait[3], body: bait});
  assert.deepEqual(last(), ['失败', 'auth-expired', '-']);
  await fail('get_term_info', new Error(`service-expired: ${bait.join('|')}`));
  assert.deepEqual(last(), ['失败', 'service-expired', '-']);
  await fail('auth_status', 'not logged in');
  assert.deepEqual(last(), ['失败', 'not-logged-in', '-']);
  let reads = 0;
  const hostile = Object.create({code: 'network'}, {message: {get() { reads++; return 'auth-expired'; }}});
  await fail('verify', hostile);
  assert.equal(reads, 0);
  assert.deepEqual(last(), ['失败', 'unknown', '-']);
  await fail('verify', new Proxy({}, {getOwnPropertyDescriptor() {throw raw;}}));
  assert.deepEqual(last(), ['失败', 'unknown', '-']);
  assertNoBait();
});

test('native evaluation stage diagnostics are scoped, allowlisted, and privacy safe', async () => {
  const cases = [
    ...['payload-empty', 'payload-dto', 'payload-detail', 'payload-rules', 'payload-answer', 'payload-fields', 'payload-validation', 'payload-encoding',
      'rules-mode', 'rules-average', 'rules-dimensions', 'rules-flag', 'rules-weighted', 'rules-choice-score', 'rules-weight', 'rules-points', 'rules-saved-answer']
      .map(reason => [`eval-stage:${reason}`, ['失败', reason, 'eval-stage']]),
    ['eval-stage:permission', ['失败', 'permission', 'eval-stage']],
    ['eval-stage:payload', ['失败', 'payload', 'eval-stage']],
    ['eval-stage:body-too-large', ['失败', 'body-too-large', 'eval-stage']],
    ['eval-stage:http-599', ['失败', 'http-599', 'eval-stage']],
    ['evaluation-write-result-unknown: eval-stage:timeout', ['失败', 'timeout', 'eval-stage-uncertain']],
    ['evaluation-write-result-unknown: eval-stage:http-503', ['失败', 'http-503', 'eval-stage-uncertain']],
    ['evaluation-confirm-cancelled: eval-stage:cancelled', ['失败', 'cancelled', 'eval-stage']],
    [`evaluation-confirm-cancelled: ${bait.join('|')}`, ['失败', 'cancelled', 'eval-stage']],
  ];
  for (const [wire, expected] of cases) {
    await fail('eval_stage_course', wire);
    assert.deepEqual(last(), expected);
  }
  for (const wire of [
    'eval-stage:http-299', 'eval-stage:http-600', 'eval-stage:http-503\n',
    'eval-stage:payload-empty-extra', 'eval-stage:payload-empty:extra', 'eval-stage:payload-empty\n',
    'eval-stage:rules-mode-extra', 'eval-stage:rules-mode:extra', 'eval-stage:rules-mode\n',
    'eval-stage:PAYLOAD-EMPTY', 'eval-stage:RULES-MODE', `eval-stage:${bait.join('|')}`,
    'eval-stage:timeout:extra', `evaluation-write-result-unknown: eval-stage:payload-empty: ${bait.join('|')}`,
    `evaluation-write-result-unknown: eval-stage:timeout: ${bait.join('|')}`,
  ]) {
    await fail('eval_authorize_stage', wire);
    assert.deepEqual(last(), ['失败', 'unknown', '-']);
  }
  await fail('login', 'eval-stage:payload-empty');
  assert.deepEqual(last(), ['失败', 'unknown', '-']);
  await fail('eval_stage_course', `eval-stage:rules-saved-answer: ${bait.join('|')}`);
  assert.deepEqual(last(), ['失败', 'unknown', '-']);
  assertNoBait();
});

test('native evaluation submit diagnostics are allowlisted, uncertain writes are marked, and payloads stay hidden', async () => {
  const reasons = ['permission','batch','confirmation','cancelled','auth','gateway','timeout','network','html','body-too-large','response-format','scope','rules','not-staged','readback','staging-record','course-not-pending','answers-incomplete','saved-answers-mismatch','saved-score-mismatch','saved-result-id','saved-answer-shape'];
  for (const reason of reasons) {
    await fail('eval_submit_task', `eval-submit:${reason}`);
    assert.deepEqual(last(), ['失败', reason, 'eval-submit']);
    await fail('eval_submit_task', `evaluation-write-result-unknown: eval-submit:${reason}`);
    assert.deepEqual(last(), ['失败', reason, 'eval-submit-uncertain']);
  }
  for (const status of [300, 403, 599]) {
    await fail('eval_submit_task', `eval-submit:http-${status}`);
    assert.deepEqual(last(), ['失败', `http-${status}`, 'eval-submit']);
    await fail('eval_submit_task', `evaluation-write-result-unknown: eval-submit:http-${status}`);
    assert.deepEqual(last(), ['失败', `http-${status}`, 'eval-submit-uncertain']);
  }
  await fail('eval_submit_task', `evaluation-confirm-cancelled: ${bait.join('|')}`);
  assert.deepEqual(last(), ['失败', 'cancelled', 'eval-submit']);
  for (const wire of [
    'eval-submit:http-299', 'eval-submit:http-600', 'eval-submit:scope-extra', 'eval-submit:scope:extra',
    'eval-submit:timeout\n', 'eval-submit:staging-record-extra', 'eval-submit:saved-result-id:extra',
    `eval-submit:${bait.join('|')}`, `eval-submit:answers-incomplete ${bait.join('|')}`,
    `evaluation-write-result-unknown: eval-submit:saved-answer-shape: ${bait.join('|')}`,
    `evaluation-write-result-unknown: eval-submit:timeout: ${bait.join('|')}`,
  ]) {
    await fail('eval_submit_task', wire);
    assert.deepEqual(last(), ['失败', 'unknown', '-']);
  }
  await fail('eval_stage_course', 'eval-submit:permission');
  assert.deepEqual(last(), ['失败', 'unknown', '-']);
  await fail('login', 'eval-submit:permission');
  assert.deepEqual(last(), ['失败', 'unknown', '-']);
  assertNoBait();
});

test('life codes enforce stage, cause, HTTP boundaries and the end of the wire string', async () => {
  for (const value of ['life:summary-mail:http-400', 'life:summary-mail:http-599', 'life:dorm-power:decode', 'life:net-validate:connect', 'life:net-sso:interactive',
    'life:net-orders:pagination', 'life:net-month:flow-expired', 'life:net-lock:too-large']) {
    await fail('email_portal_unread', new Error(value));
    const [, stage, cause] = value.split(':');
    assert.deepEqual(last(), ['失败', cause, stage]);
  }
  for (const value of ['life:mail-count:http-403', 'life:summary-mail:http-399', 'life:summary-mail:http-600', 'life:summary-mail:http-0403',
    'life:summary-mail:http-403\n', 'life:summary-mail:http-403:extra', 'life:summary-mail:decode',
    'life:summary-mail:interactive', 'life:net-sso:pagination', 'life:net-day:too-large:fixture',
    'life:summary-mail:access-gateway', 'life:hdjw-login:access-gateway:private',
    'life:hdjw-read:access-gateway?ticket=PRIVATE', 'life:hdjw-read:auth-expired',
    'life:constructor:format', 'life:summary-mail:toString', 'life:summary-mail:format:',
    'auth-expiredX: anything', 'unrelated: network', 'network\n: text', ' network',
    ...bait.flatMap(s => [`life:${s}:timeout`, `life:summary-mail:${s}`, `life:summary-mail:timeout${s}`, `${s}: auth-expired`])]) {
    await fail('email_portal_unread', {message: value});
    assert.deepEqual(last(), ['失败', 'unknown', '-']);
  }
  assertNoBait();
});

test('fitness consent and stage codes retain only allowed diagnostic tokens', async () => {
  for (const value of ['gym-http-required', `gym-http-required: ${bait.join('|')}`]) {
    await fail('gym_grade', new Error(value));
    assert.deepEqual(last(), ['失败', 'gym-http-required', '-']);
  }
  for (const [stage, cause] of [['gym-sso', 'timeout'], ['gym-login', 'connect'], ['gym-score', 'http-503'],
    ['gym-score', 'exempt'], ['gym-score', 'incomplete-profile']]) {
    await fail('gym_grade', {code: `life:${stage}:${cause}`, message: bait[1]});
    assert.deepEqual(last(), ['失败', cause, stage]);
  }
  for (const value of ['gym-http-required-extra', 'gym-http-required:SYNTHETIC', 'prefix: gym-http-required',
    'life:gym-login:exempt', 'life:gym-sso:incomplete-profile', 'life:gym-score:exempt: SYNTHETIC', 'life:gym-score:http-600']) {
    await fail('gym_grade', value);
    assert.deepEqual(last(), ['失败', 'unknown', '-']);
  }
  assertNoBait();
});

test('fitness appointment authorization and reads preserve only allowlisted diagnostics', async () => {
  await fail('gym_appointments', `gym-http-required: ${bait.join('|')}`);
  assert.equal(rows().at(-1)[1], 'gym_appointments');
  assert.deepEqual(last(), ['失败', 'gym-http-required', '-']);
  await fail('gym_appointments_compatible', {code:'life:gym-appointments:format', message:bait.join('|')});
  assert.equal(rows().at(-1)[1], 'gym_appointments_compatible');
  assert.deepEqual(last(), ['失败', 'format', 'gym-appointments']);
  await fail('gym_appointments', 'life:gym-appointments:exempt');
  assert.deepEqual(last(), ['失败', 'unknown', '-']);
  assertNoBait();
});

test('HDJW query failures retain only the allowlisted stage and cause', async () => {
  for (const [op, stage, cause] of [
    ['get_class_table', 'hdjw-login', 'access-gateway'],
    ['get_exam_schedule', 'hdjw-read', 'access-gateway'],
    ['get_class_table_extra', 'hdjw-read', 'format'],
  ]) {
    await fail(op, {code: `life:${stage}:${cause}`, message: bait[0]});
    assert.deepEqual(last(), ['失败', cause, stage]);
  }
  assertNoBait();
});

test('dedup is adjacent only, fixed to a 1s window and distinguishes outcome, code, stage and operation', async t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  await d.run('card_balance', () => {});
  now = 997;
  await d.run('card_balance', () => { now += 2; });
  assert.equal(rows().length, 1);
  assert.equal(rows()[0][2], '2'); // replaced with the latest completed observation
  now = 1000;
  await d.run('card_balance', () => {});
  assert.equal(rows().length, 2);
  await fail('card_balance', 'life:card-balance:timeout');
  await fail('card_balance', 'life:card-balance:connect');
  await fail('card_balance', 'life:card-iportal-balance:connect');
  await fail('card_history', 'life:card-iportal-balance:connect');
  await fail('card_balance', 'life:card-iportal-balance:connect');
  assert.equal(rows().length, 7);
});

test('only newest 150 entries in completion order; snapshot and cleared preview agree', async () => {
  const empty = d.getSnapshot();
  let notifications = 0;
  const unsubscribe = d.subscribe(() => notifications++);
  await d.run('login', () => {});
  for (let i = 0; i < 151; i++) await d.run(i % 2 ? 'rank' : 'grades', () => {});
  assert.equal(d.getSnapshot().count, 150);
  assert.equal(rows().length, 150);
  assert.equal(rows()[0][1], 'rank');
  assert.equal(rows().at(-1)[1], 'grades');
  assert.ok(!report().includes('login'));
  assert.equal(d.getSnapshot(), d.getSnapshot());
  d.clear();
  assert.equal(notifications, 153);
  unsubscribe();
  d.clear();
  assert.equal(notifications, 153);
  assert.deepEqual(d.getSnapshot(), empty);
});

test('clear is an account boundary even with an empty buffer; stale success AND failure cannot reappear', async () => {
  const a = deferred(), b = deferred();
  const oldSuccess = d.run('card_balance', () => a.promise);
  const oldFailure = d.run('grades', () => b.promise);
  d.clear();
  await d.run('rank', () => {});
  const fresh = d.getSnapshot();
  a.resolve(bait); b.reject(new Error('auth-expired'));
  assert.equal(await oldSuccess, bait);
  await assert.rejects(oldFailure, /auth-expired/);
  assert.equal(d.getSnapshot(), fresh);
  assert.deepEqual(rows().map(r => r[1]), ['rank']);
});

test('disable clears; work started before or during opt-out cannot record after re-enable', async () => {
  const a = deferred(), b = deferred();
  await d.run('auth_status', () => true);
  const old = d.run('login', () => a.promise);
  d.setEnabled(false);
  assert.equal(d.getSnapshot().enabled, false);
  assert.equal(d.getSnapshot().count, 0);
  const off = d.run('grades', () => b.promise);
  await fail('verify', bait[0]);
  d.setEnabled(true);
  a.resolve(1); b.resolve(2);
  assert.deepEqual(await Promise.all([old, off]), [1, 2]);
  assert.equal(rows().length, 0);
  await d.run('login', () => 3);
  assert.equal(rows().length, 1);
  assertNoBait();
});

test('offline panel copies and saves exactly the preview, only on click; cancel and failures stay distinct', async t => {
  const {existsSync} = await import('node:fs');
  const {join} = await import('node:path');
  const {chromium, expect} = await import('@playwright/test');
  const edge = join(process.env['ProgramFiles(x86)'] ?? '', 'Microsoft/Edge/Application/msedge.exe');
  const executablePath = [chromium.executablePath(), edge].find(p => existsSync(p));
  if (!executablePath) return t.skip('No local test browser; no browser will be downloaded.');
  const {build} = await import('esbuild');
  const {fileURLToPath} = await import('node:url');
  const {outputFiles} = await build({stdin:{loader:'tsx', resolveDir:fileURLToPath(new URL('.', import.meta.url)), contents:`
    import {createRoot} from 'react-dom/client';
    import {DiagnosticsPanel} from './DiagnosticsPanel';
    import {diagnostics} from './diagnostics';
    const root = createRoot(document.querySelector('main'));
    window.copies = []; window.saves = []; window.choice = 'accept';
    const save = async text => { window.saves.push(text); if(window.choice === 'fail') throw Error('SYNTHETIC'); return window.choice === 'accept'; };
    Object.defineProperty(navigator, 'clipboard', {value: {writeText: async text => { window.copies.push(text); if(window.choice === 'fail') throw Error('SYNTHETIC'); }}});
    window.mount = available => root.render(<DiagnosticsPanel saveReport={available ? save : undefined}/>);
    diagnostics.run('grades', () => ({account:'209912345678'})); window.mount(true);
  `}, bundle:true, jsx:'automatic', format:'iife', write:false, loader:{'.css':'empty'}, define:{'process.env.NODE_ENV':'"production"'}});
  const browser = await chromium.launch({executablePath, headless:true, args:['--disable-background-networking','--disable-component-update']});
  t.after(() => browser.close()); // isolated temporary profile, not the user's browser
  const page = await browser.newPage({offline:true});
  const requests = []; page.on('request', r => requests.push(r.resourceType()));
  await page.setContent('<main></main>');
  await page.addScriptTag({content:outputFiles[0].text});
  const preview = page.getByRole('textbox'), status = page.getByRole('status');
  const button = name => page.getByRole('button', {name});
  await expect(preview).toHaveValue(/\tgrades\t/);
  const text = await preview.inputValue();
  assert.ok(!text.includes(bait[0]));
  assert.deepEqual(await page.evaluate(() => [window.copies, window.saves]), [[], []]);
  await button('复制全文').click(); await expect(status).toHaveText('日志已复制。');
  await button('另存为 .txt').click(); await expect(status).toHaveText('日志已保存。');
  await page.evaluate(() => {window.choice = 'cancel';});
  await button('另存为 .txt').click(); await expect(status).toHaveText('已取消保存。');
  await page.evaluate(() => {window.choice = 'fail';});
  await button('另存为 .txt').click(); await expect(status).toHaveText('保存失败，请重试或另选保存位置。');
  await button('复制全文').click(); await expect(status).toHaveText('复制失败，请选中日志后按 Ctrl+C。');
  assert.deepEqual(await page.evaluate(() => [window.copies, window.saves]), [[text, text], [text, text, text]]);
  await button('清空日志').click(); await expect(preview).not.toHaveValue(/grades/);
  const toggle = page.getByRole('switch'); await toggle.uncheck(); await expect(toggle).not.toBeChecked();
  await page.evaluate(() => window.mount(false)); await expect(button('另存为 .txt')).toHaveCount(0);
  await expect(page.getByText('当前仅支持复制日志。')).toBeVisible();
  assert.deepEqual(requests, []);
});
