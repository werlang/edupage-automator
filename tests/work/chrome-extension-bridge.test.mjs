import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { connectEduPage, isEduPageEditor, sendEduPage } from '../../extension/edupage-bridge.mjs';

const editor = 'https://demo.edupage.org/timetable/online.php';
const fetchTeachers = { op: 'fetch', needed_part: { teachers: ['id', 'short'] }, needed_combos: {} };

/**
 * Exercise the production bridge through the Chrome scripting boundary. The VM
 * executes the injected function without its enclosing extension module.
 */
function mockChrome(t, {
  url = editor + '?ttgpid=321',
  edupage = { gsh: 'abc12345' },
  scripts = [],
  response = { ok: true, json: async () => ({ r: { tables: [] } }) },
  fetchImpl = null
} = {}) {
  const injections = [];
  const requests = [];
  const document = { id: 'content-1', url };
  const sessionStorage = { getItem: () => null };
  const timers = { calls: [], nextId: 1 };
  const setTimeoutImpl = (fn, ms) => {
    const id = timers.nextId++;
    timers.calls.push({ id, fn, ms, cleared: false });
    return id;
  };
  const clearTimeoutImpl = (id) => {
    const timer = timers.calls.find((entry) => entry.id === id);
    if (timer) timer.cleared = true;
  };
  const previous = globalThis.chrome;
  t.after(() => { globalThis.chrome = previous; });
  globalThis.chrome = {
    scripting: {
      async executeScript(injection) {
        injections.push(injection);
        if (injection.target.documentIds && !injection.target.documentIds.includes(document.id)) {
          throw new Error('missing test document');
        }
        const code = '(' + injection.func.toString() + ')(...args)';
        const result = await vm.runInNewContext(code, {
          args: structuredClone(injection.args),
          URL,
          AbortController: globalThis.AbortController,
          setTimeout: setTimeoutImpl,
          clearTimeout: clearTimeoutImpl,
          window: {
            location: { href: document.url },
            EduPage: edupage,
            async fetch(url, init) {
              requests.push({ url, ...init });
              if (fetchImpl) return fetchImpl(url, init);
              return response;
            }
          },
          document: { scripts },
          sessionStorage
        });
        return [{ documentId: document.id, frameId: 0, result: structuredClone(result) }];
      }
    }
  };
  return { document, injections, requests, timers };
}

test('editor eligibility excludes lookalike domains, insecure URLs and other pages', () => {
  assert.equal(isEduPageEditor(editor + '?ttgpid=1#time'), true);
  for (const url of [
    'http://demo.edupage.org/timetable/online.php',
    'https://demo.edupage.org:8443/timetable/online.php',
    'https://demo.edupage.org.example.test/timetable/online.php',
    'https://demo.edupage.org@elsewhere.example.test/timetable/online.php',
    'https://demo.edupage.org/timetable/admin.php',
    undefined
  ]) {
    assert.equal(isEduPageEditor(url), false, url);
  }
});

test('reads through the selected main document and same-origin accessor without exporting session values', async (t) => {
  const harness = mockChrome(t);
  const connection = await connectEduPage({ id: 42, url: harness.document.url + '#focus' });
  assert.deepEqual(connection, {
    tabId: 42, url: editor + '?ttgpid=321', ttgpid: '321', documentId: 'content-1'
  });
  assert.deepEqual(harness.injections[0].target, { tabId: 42, frameIds: [0] });
  assert.equal(harness.injections[0].world, 'MAIN');
  assert.deepEqual(harness.requests, []);

  assert.deepEqual(await sendEduPage(connection, fetchTeachers), { r: { tables: [] } });
  assert.deepEqual(harness.injections[1].target, { tabId: 42, documentIds: ['content-1'] });
  const [request] = harness.requests;
  assert.equal(request.url, 'https://demo.edupage.org/timetable/app/server/ttdoc.js?__func=ttuidocDBIAccessor');
  assert.equal(request.method, 'POST');
  assert.equal(request.credentials, 'same-origin');
  assert.equal(request.redirect, 'error');
  assert.deepEqual(JSON.parse(request.body), {
    __args: [null, 321, fetchTeachers], __gsh: 'abc12345'
  });
  assert.ok(request.signal instanceof globalThis.AbortSignal);
  assert.equal(harness.timers.calls.length, 1);
  assert.equal(harness.timers.calls[0].ms, 20000);
  assert.equal(harness.timers.calls[0].cleared, true);
});

test('inEditor enforces the 20 s timeout with AbortController and a clear timeout message', async (t) => {
  let capturedSignal = null;
  const harness = mockChrome(t, {
    fetchImpl(url, init) {
      capturedSignal = init.signal;
      return new Promise((resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        }, { once: true });
      });
    }
  });
  const connection = await connectEduPage({ id: 42, url: harness.document.url });
  const pending = sendEduPage(connection, fetchTeachers);
  await Promise.resolve();

  assert.equal(harness.timers.calls.length, 1);
  assert.equal(harness.timers.calls[0].ms, 20000);
  assert.ok(capturedSignal);
  assert.equal(capturedSignal.aborted, false);

  harness.timers.calls[0].fn();
  await assert.rejects(pending, /Tempo esgotado \(20 s\)/);
  assert.equal(capturedSignal.aborted, true);
  assert.equal(harness.timers.calls[0].cleared, true);
});

test('reads the document and hash from existing page fallbacks', async (t) => {
  const harness = mockChrome(t, {
    url: editor, edupage: { documentId: 125 }, scripts: [{ textContent: 'window.__gsh = "abcdef01";' }]
  });
  const connection = await connectEduPage({ id: 42, url: harness.document.url });
  assert.equal(connection.ttgpid, '125');
  await sendEduPage(connection, fetchTeachers);
  assert.equal(JSON.parse(harness.requests[0].body).__gsh, 'abcdef01');
});

test('blocks writes after same-document navigation or a replacement frame', async (t) => {
  const harness = mockChrome(t);
  const connection = await connectEduPage({ id: 42, url: harness.document.url });
  const update = { op: 'update', data: { table: 'teachers', rows: [{ id: 'test', timeoff: [[['1']]] }] } };
  harness.document.url = editor + '?ttgpid=654';
  await assert.rejects(sendEduPage(connection, update), /mudou de documento/);
  harness.document.url = editor + '?ttgpid=321';
  harness.document.id = 'content-2';
  await assert.rejects(sendEduPage(connection, update), /mudou de documento/);
  assert.deepEqual(harness.requests, []);
});

test('forwards a supported panel update unchanged to the authenticated document', async (t) => {
  const harness = mockChrome(t);
  const connection = await connectEduPage({ id: 42, url: harness.document.url });
  const update = { op: 'update', data: { table: 'teachers', rows: [{ id: 'test', timeoff: [[['1']]] }] } };
  await sendEduPage(connection, update);
  assert.deepEqual(JSON.parse(harness.requests[0].body).__args, [null, 321, update]);
});

test('rejects unsupported operations and out-of-scope tables before injection', async (t) => {
  const harness = mockChrome(t);
  const connection = await connectEduPage({ id: 42, url: harness.document.url });
  for (const desc of [
    { op: 'delete', data: { table: 'subjects', ids: ['test'] } },
    { op: 'remove', data: { table: 'teachers', ids: ['test'] } },
    { op: ['add'], data: { table: 'subjects', rows: [{ name: 'test' }] } },
    { op: 'remove', data: { table: 'subjects', ids: [null] } },
    { op: 'fetch', needed_part: { students: ['id'] }, needed_combos: {} }
  ]) {
    await assert.rejects(sendEduPage(connection, desc), /fora do escopo/);
  }
  assert.equal(harness.injections.length, 1);
  assert.deepEqual(harness.requests, []);
});

test('preserves the EduPage error envelope for the panel to handle without retrying', async (t) => {
  const response = { e: 'Error: 5096273150', em: 'undefined' };
  const harness = mockChrome(t, { response: { ok: true, json: async () => response } });
  const connection = await connectEduPage({ id: 42, url: harness.document.url });
  assert.deepEqual(await sendEduPage(connection, fetchTeachers), response);
  assert.equal(harness.requests.length, 1);
});

test('refuses an editor without session authentication', async (t) => {
  const harness = mockChrome(t, { edupage: {} });
  await assert.rejects(connectEduPage({ id: 42, url: harness.document.url }), /Sessão do EduPage indisponível/);
  assert.deepEqual(harness.requests, []);
});
