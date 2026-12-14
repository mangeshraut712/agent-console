#!/usr/bin/env node
// Exercise the real browser hook with deterministic frames; no provider/backend calls.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

const url = process.env.APP_URL || 'http://127.0.0.1:4320';
const browser = await chromium.launch({
  headless: true,
  ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH } : {}),
});
const failures = [];

async function until(check, label) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(20);
  }
  assert.fail(label);
}

async function scenario(name, run) {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  try {
    await context.route('**/*', route => new URL(route.request().url()).origin === new URL(url).origin
      ? route.continue() : route.abort());
    await page.addInitScript(() => {
      const sockets = [];
      class ScriptedSocket {
        static CONNECTING = 0;
        static OPEN = 1;
        static CLOSING = 2;
        static CLOSED = 3;
        readyState = 0;
        sent = [];
        onopen = null;
        onclose = null;
        onmessage = null;
        onerror = null;
        constructor() { sockets.push(this); }
        send(raw) { this.sent.push(JSON.parse(raw)); }
        close() { this.readyState = 3; this.onclose?.({}); }
        open() { this.readyState = 1; this.onopen?.({}); }
        receive(message) { this.onmessage?.({ data: JSON.stringify(message) }); }
      }
      window.WebSocket = ScriptedSocket;
      window.protocolTestSockets = sockets;
    });
    await page.clock.install();
    await page.goto(url);
    await page.getByRole('button', { name: 'Protocol console', exact: true }).click();
    await page.getByLabel('Agent WebSocket URL').fill('ws://protocol.invalid/ws');
    const status = () => page.locator('.connectionLabel').innerText();
    const sendFrame = async (message) => {
      await page.evaluate(message => window.protocolTestSockets.at(-1).receive(message), message);
      await page.clock.runFor(40);
    };
    const connect = async () => {
      const count = await page.evaluate(() => window.protocolTestSockets.length);
      await page.getByRole('button', { name: 'Connect', exact: true }).click();
      await until(() => page.evaluate(count => window.protocolTestSockets.length === count + 1, count), 'socket created');
      await page.evaluate(() => window.protocolTestSockets.at(-1).open());
      await until(async () => await status() === 'Connected', 'initial connection opens');
    };
    const submit = async (text) => {
      await page.getByLabel('Type a message').fill(text);
      await page.getByRole('button', { name: 'Send', exact: true }).click();
    };
    const reconnect = async () => {
      const count = await page.evaluate(() => window.protocolTestSockets.length);
      await page.evaluate(() => window.protocolTestSockets.at(-1).close());
      await page.clock.runFor(501);
      await until(() => page.evaluate(count => window.protocolTestSockets.length === count + 1, count), 'replacement socket created');
      await page.evaluate(() => window.protocolTestSockets.at(-1).open());
      await page.clock.runFor(40);
    };
    const sent = () => page.evaluate(() => window.protocolTestSockets.at(-1).sent);
    const noError = async () => assert.equal(await page.locator('.errorBanner').count(), 0, 'no recovery timeout error');
    await connect();
    await run({ page, status, sendFrame, submit, reconnect, sent, noError, connect });
    assert.deepEqual(pageErrors, [], 'no browser runtime errors');
    if (process.env.EVIDENCE_DIR) {
      await mkdir(process.env.EVIDENCE_DIR, { recursive: true });
      await page.screenshot({
        path: path.join(process.env.EVIDENCE_DIR, `${name.replace(/[^a-z0-9]+/gi, '-')}.png`),
        fullPage: true,
      });
    }
    console.log(`PASS ${name}`);
  } catch (error) {
    failures.push(name);
    console.error(`FAIL ${name}: ${error.message}`);
  } finally {
    await context.close();
  }
}

try {
  for (const completed of [true, false]) {
    await scenario(completed ? 'completed turn reconnects without RESUME' : 'idle heartbeat reconnects without RESUME', async t => {
      if (completed) {
        await t.submit('synthetic completed turn');
        await t.sendFrame({ type: 'TOKEN', seq: 1, stream_id: 's1', text: 'done' });
        await t.sendFrame({ type: 'STREAM_END', seq: 2, stream_id: 's1' });
      } else {
        await t.sendFrame({ type: 'PING', seq: 1, challenge: 'idle' });
      }
      await t.reconnect();
      assert.equal(await t.status(), 'Connected');
      assert.equal((await t.sent()).filter(m => m.type === 'RESUME').length, 0);
    });
  }

  await scenario('ordered progress confirms recovery without duplicate text or ACK', async t => {
    await t.submit('synthetic ordered turn');
    await t.sendFrame({ type: 'TOKEN', seq: 1, stream_id: 's1', text: 'A' });
    await t.sendFrame({ type: 'TOKEN', seq: 3, stream_id: 's1', text: 'C' });
    await t.reconnect();
    assert.deepEqual((await t.sent())[0], { type: 'RESUME', last_seq: 1 });
    assert.equal(await t.status(), 'Resuming…');
    await t.sendFrame({ type: 'PING', seq: 2, challenge: 'gap-filler' });
    assert.equal(await t.status(), 'Connected');
    await t.sendFrame({ type: 'TOKEN', seq: 3, stream_id: 's1', text: 'C' });
    const call = { type: 'TOOL_CALL', seq: 4, stream_id: 's1', call_id: 'call-1', tool_name: 'synthetic_lookup', args: {} };
    await t.sendFrame(call);
    await t.sendFrame(call);
    await until(async () => (await t.sent()).filter(m => m.type === 'TOOL_ACK').length === 1, 'one delivered ACK');
    await t.sendFrame({ type: 'TOKEN', seq: 5, stream_id: 's1', text: 'D' });
    await t.page.clock.runFor(3300);
    await t.noError();
    assert.equal(await t.page.getByRole('log').getAttribute('aria-busy'), 'true');
    assert.equal(await t.page.locator('[data-stream-id="s1"] .streamingText').innerText(), 'ACD▊');
    assert.equal(await t.page.locator('.toolCard').count(), 1);
    await t.sendFrame({ type: 'STREAM_END', seq: 6, stream_id: 's1' });
    assert.equal(await t.page.getByRole('log').getAttribute('aria-busy'), 'false');
    assert.equal((await t.sent()).filter(m => m.type === 'TOOL_ACK').length, 1);
  });

  await scenario('silent recovery stays pending beyond three seconds and ignores heartbeat as confirmation', async t => {
    await t.submit('synthetic delayed turn');
    await t.sendFrame({ type: 'TOKEN', seq: 1, stream_id: 's1', text: 'A' });
    await t.reconnect();
    await t.page.clock.runFor(3300);
    await t.noError();
    assert.equal(await t.status(), 'Resuming…');
    await t.sendFrame({ type: 'PING', seq: 2, challenge: 'alive' });
    assert.equal(await t.status(), 'Resuming…');
    await t.sendFrame({ type: 'TOKEN', seq: 3, stream_id: 's1', text: 'C' });
    assert.equal(await t.status(), 'Connected');
    await t.sendFrame({ type: 'STREAM_END', seq: 4, stream_id: 's1' });
  });

  for (const recover of [true, false]) {
    await scenario(`an empty stream completes ${recover ? 'during recovery' : 'without recovery'}`, async t => {
      await t.submit('synthetic empty turn');
      if (recover) {
        await t.reconnect();
        assert.deepEqual((await t.sent())[0], { type: 'RESUME', last_seq: 0 });
      }
      await t.sendFrame({ type: 'STREAM_END', seq: 1, stream_id: 'empty' });
      assert.equal(await t.status(), 'Connected');
      assert.equal(await t.page.getByRole('log').getAttribute('aria-busy'), 'false');
      await t.reconnect();
      assert.equal(await t.status(), 'Connected');
      assert.equal((await t.sent()).filter(m => m.type === 'RESUME').length, 0);
    });
  }

  await scenario('manual disconnect cancels recovery without a later false connection', async t => {
    await t.submit('synthetic disconnected turn');
    await t.sendFrame({ type: 'TOKEN', seq: 1, stream_id: 's1', text: 'A' });
    await t.reconnect();
    await t.page.getByRole('button', { name: 'Disconnect', exact: true }).click();
    await t.page.clock.runFor(3300);
    await t.noError();
    assert.equal(await t.status(), 'Disconnected');
    assert.equal(await t.page.getByRole('log').getAttribute('aria-busy'), 'false');
    await t.connect();
    assert.equal((await t.sent()).filter(m => m.type === 'RESUME').length, 0);
  });

  await scenario('a replayed tool result confirms the existing stream', async t => {
    await t.submit('synthetic tool turn');
    await t.sendFrame({ type: 'TOOL_CALL', seq: 1, stream_id: 'tool', call_id: 'tool-1', tool_name: 'synthetic_lookup', args: {} });
    await t.reconnect();
    assert.deepEqual((await t.sent())[0], { type: 'RESUME', last_seq: 1 });
    await t.sendFrame({ type: 'TOOL_RESULT', seq: 2, stream_id: 'tool', call_id: 'tool-1', result: { value: 'synthetic' } });
    assert.equal(await t.status(), 'Connected');
    assert.equal(await t.page.locator('.toolCardResult').count(), 1);
    await t.sendFrame({ type: 'STREAM_END', seq: 3, stream_id: 'tool' });
    assert.equal(await t.page.getByRole('log').getAttribute('aria-busy'), 'false');
  });

  await scenario('an unrelated terminal frame cannot confirm or end recovery', async t => {
    await t.submit('synthetic matching turn');
    await t.sendFrame({ type: 'TOKEN', seq: 1, stream_id: 'current', text: 'A' });
    await t.reconnect();
    await t.sendFrame({ type: 'STREAM_END', seq: 2, stream_id: 'stale' });
    assert.equal(await t.status(), 'Resuming…');
    assert.equal(await t.page.getByRole('log').getAttribute('aria-busy'), 'true');
    await t.sendFrame({ type: 'TOKEN', seq: 3, stream_id: 'current', text: 'B' });
    assert.equal(await t.status(), 'Connected');
    await t.sendFrame({ type: 'STREAM_END', seq: 4, stream_id: 'current' });
    assert.equal(await t.page.getByRole('log').getAttribute('aria-busy'), 'false');
  });

  await scenario('a recovery error ends the pending request without automatic resubmission', async t => {
    await t.submit('synthetic unavailable turn');
    await t.sendFrame({ type: 'TOKEN', seq: 1, stream_id: 'failed', text: 'A' });
    await t.reconnect();
    await t.sendFrame({ type: 'ERROR', seq: 2, code: 'RESUME_UNAVAILABLE', message: 'Synthetic unavailable history' });
    assert.equal(await t.status(), 'Connected');
    assert.equal(await t.page.getByRole('log').getAttribute('aria-busy'), 'false');
    assert.equal(await t.page.locator('.errorBanner').count(), 1);
    await t.reconnect();
    assert.equal(await t.status(), 'Connected');
    assert.deepEqual(await t.sent(), []);
  });

  await scenario('a replacement turn survives the previous recovery deadline', async t => {
    await t.submit('synthetic old turn');
    await t.sendFrame({ type: 'TOKEN', seq: 1, stream_id: 'old', text: 'A' });
    await t.reconnect();
    await t.submit('synthetic replacement turn');
    await t.sendFrame({ type: 'TOKEN', seq: 1, stream_id: 'new', text: 'B' });
    await t.page.clock.runFor(3300);
    await t.noError();
    assert.equal(await t.status(), 'Connected');
    assert.equal(await t.page.getByRole('log').getAttribute('aria-busy'), 'true');
    await t.sendFrame({ type: 'STREAM_END', seq: 2, stream_id: 'old' });
    assert.equal(await t.page.getByRole('log').getAttribute('aria-busy'), 'true');
    await t.sendFrame({ type: 'STREAM_END', seq: 3, stream_id: 'new' });
    assert.equal(await t.page.getByRole('log').getAttribute('aria-busy'), 'false');
  });
  assert.deepEqual(failures, [], 'browser hook regressions');
} finally {
  await browser.close();
}
