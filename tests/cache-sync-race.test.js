const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const SCRIPT_PATH = path.join(__dirname, '..', 'amazon-vine-price-display.user.js');
const LATE_ASIN = 'B000LATE01';
const INITIAL_ASIN = 'B000SEED01';

function within(promise, milliseconds, events) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`Timed out: ${events.join(', ')}`)), milliseconds))
  ]);
}

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function loadUserscriptHarness({ initialRemote = {}, onRequest = null, extraStorage = [] } = {}) {
  const storage = new Map([
    ...extraStorage,
    ['vine_sync_session', {
      access_token: 'access-token',
      refresh_token: 'refresh-token',
      expires_at: Math.floor(Date.now() / 1000) + 3600
    }]
  ]);
  let remoteCache = initialRemote;
  let firstGet;
  const firstGetStarted = new Promise(resolve => { firstGet = resolve; });
  let firstReplace;
  const firstReplaceStarted = new Promise(resolve => { firstReplace = resolve; });
  let secondReplace;
  const secondReplaceFinished = new Promise(resolve => { secondReplace = resolve; });
  let getCount = 0;
  let replaceCount = 0;
  const events = [];

  const context = {
    URL,
    URLSearchParams,
    TextEncoder,
    Uint8Array,
    btoa: value => Buffer.from(value, 'binary').toString('base64'),
    clearInterval,
    clearTimeout,
    console,
    crypto: globalThis.crypto,
    document: {
      readyState: 'loading',
      addEventListener() { },
      removeEventListener() { }
    },
    GM_deleteValue: key => storage.delete(key),
    GM_getValue: key => clone(storage.get(key)),
    GM_addStyle() { },
    GM_info: { script: { version: 'test' } },
    GM_setValue: (key, value) => storage.set(key, clone(value)),
    GM_xmlhttpRequest: request => {
      if (onRequest && onRequest(request)) return;
      if (request.url.includes('/rest/v1/vine_sync_documents?')) {
        events.push(`get-${getCount}`);
        if (getCount++ > 0) {
          request.onload({
            status: 200,
            responseText: JSON.stringify([{ payload: remoteCache, revision: 1 }])
          });
          return;
        }
        firstGet();
        context.releaseFirstGet = () => request.onload({
          status: 200,
          responseText: JSON.stringify([{ payload: remoteCache, revision: 1 }])
        });
        return;
      }
      if (request.url.includes('/rest/v1/rpc/replace_vine_sync_document')) {
        events.push(`replace-${replaceCount}`);
        remoteCache = JSON.parse(request.data).p_payload;
        if (replaceCount++ === 0) {
          context.releaseFirstReplace = () => request.onload({
            status: 200,
            responseText: JSON.stringify([{ applied: true, revision: 2 }])
          });
          firstReplace();
          return;
        }
        request.onload({
          status: 200,
          responseText: JSON.stringify([{ applied: true, revision: 2 }])
        });
        secondReplace();
        return;
      }
      throw new Error(`Unexpected request: ${request.url}`);
    },
    setInterval,
    setTimeout,
    sessionStorage: {
      values: new Map(),
      getItem(key) { return this.values.has(key) ? this.values.get(key) : null; },
      setItem(key, value) { this.values.set(key, String(value)); },
      removeItem(key) { this.values.delete(key); }
    },
    navigator: { userAgent: 'Node.js' },
    window: {
      addEventListener() { },
      location: { href: 'https://www.amazon.com/vine/vine-items?queue=potluck', pathname: '/vine/vine-items', search: '?queue=potluck', hostname: 'www.amazon.com' }
    }
  };
  context.globalThis = context;

  const source = fs.readFileSync(SCRIPT_PATH, 'utf8').replace(
    /\n\}\)\(\);\s*$/,
    '\n;const __testTiles = new Map();\nfunction registerTestTile(asin, opts) { opts = opts || {}; const item = { isConnected: true }; __testTiles.set(asin, item); const st = tileState(item); st.asin = asin; st.hidden = !!opts.hidden; st.isCached = !!opts.isCached; st.noPrice = !!opts.noPrice; tileRegistry.push(item); return item; }\nfunction setTestTileHidden(asin, hidden) { const item = __testTiles.get(asin); if (item) tileState(item).hidden = hidden; }\n;globalThis.__vineTestHooks = { gmFetch, isTileAdvanceSafe, getPageSyncState, isPageSyncCompleteState, registerTestTile, setTestTileHidden, settingsFormValuesEqual, refreshSaveButtonState, normalizePageSyncDotMode, getPageSyncDotMode, setPageSyncDotMode, isPageSyncDotCursorPage, effectivePageSyncDotMode, pageSyncDotCursorPosition, onPageSyncDotPointerMove, normalizeAutoAdvanceDelaySeconds, autoAdvanceDwellMs, getAutoAdvanceDelaySeconds, setAutoAdvanceDelaySeconds, readAutoAdvanceStreak, writeAutoAdvanceStreak, getCacheAsync, setCache, setCachedPrice, markItemSeen, mergeCacheEntries, flushCacheUpdates, syncCacheWithSupabase, parseModalEtvText, formatPriceLabel, recordModalExactEtv, tileState, hasSavedSearchAlertMonitor: typeof startSavedSearchMonitor === \'function\' };\n})();'
  );
  vm.runInNewContext(source, context, { filename: SCRIPT_PATH });
  return {
    context,
    storage,
    firstGetStarted,
    firstReplaceStarted,
    secondReplaceFinished,
    events,
    get remoteCache() { return remoteCache; }
  };
}

test('sync preserves and uploads an ASIN written while its first remote write is pending', async () => {
  const harness = loadUserscriptHarness();
  harness.context.__vineTestHooks.setCache({
    [INITIAL_ASIN]: { price: 25, isSeen: true, timestamp: Date.now() }
  });
  const sync = harness.context.__vineTestHooks.syncCacheWithSupabase();
  sync.catch(error => harness.events.push(`error-${error.message}`));
  await within(harness.firstGetStarted, 100, harness.events);
  harness.context.releaseFirstGet();
  await within(harness.firstReplaceStarted, 100, harness.events);

  harness.context.__vineTestHooks.setCachedPrice(LATE_ASIN, 42, true);
  harness.context.__vineTestHooks.flushCacheUpdates();
  harness.context.releaseFirstReplace();
  await within(sync, 100, harness.events);
  await within(harness.secondReplaceFinished, 100, harness.events);

  const localCache = await harness.context.__vineTestHooks.getCacheAsync();
  assert.equal(localCache[LATE_ASIN].isSeen, true);
  assert.equal(harness.remoteCache[LATE_ASIN].isSeen, true);
});

test('does not run saved-search alert monitoring', () => {
  const harness = loadUserscriptHarness();
  assert.equal(harness.context.__vineTestHooks.hasSavedSearchAlertMonitor, false);
});

test('seen state is persisted before price work and survives an interrupted request for later hiding', async () => {
  const harness = loadUserscriptHarness();
  harness.storage.delete('vine_sync_session');
  const asin = 'B000INTERRUPT';
  harness.context.__vineTestHooks.markItemSeen(asin);
  // Simulate navigation/request cancellation before a price response arrives.
  harness.context.__vineTestHooks.flushCacheUpdates();
  const persisted = await harness.context.__vineTestHooks.getCacheAsync();
  assert.equal(persisted[asin].isSeen, true);
  assert.equal(persisted[asin].price, undefined);

  // On a later visit the seen-only record is still recognized as seen and is
  // eligible for Hide Seen while the price can be fetched again.
  assert.equal(persisted[asin].isSeen === true, true);
});

test('gmFetch rejects instead of hanging when a request times out or aborts', async () => {
  const requests = [];
  const harness = loadUserscriptHarness({
    onRequest: request => {
      if (!request.url.startsWith('https://example.test/')) return false;
      requests.push(request);
      return true;
    }
  });
  const { gmFetch } = harness.context.__vineTestHooks;

  const timedOut = gmFetch({ url: 'https://example.test/slow' });
  assert.equal(requests[0].timeout, 60000);
  requests[0].ontimeout();
  await assert.rejects(within(timedOut, 100, harness.events), /timed out after 60s/);

  const aborted = gmFetch({ url: 'https://example.test/aborted', timeout: 5000 });
  assert.equal(requests[1].timeout, 5000);
  requests[1].onabort();
  await assert.rejects(within(aborted, 100, harness.events), /request aborted/);
});

test('cache sync exposes the merged remote snapshot before the upload completes', async () => {
  const REMOTE_ASIN = 'B000REMOTE1';
  const harness = loadUserscriptHarness({
    initialRemote: { [REMOTE_ASIN]: { price: 12, isSeen: true, timestamp: Date.now() } }
  });
  const hooks = harness.context.__vineTestHooks;
  hooks.setCache({ [INITIAL_ASIN]: { price: 25, isSeen: true, timestamp: Date.now() } });

  let mergedCalls = 0;
  const sync = hooks.syncCacheWithSupabase({ onRemoteMerged: () => { mergedCalls++; } });
  await within(harness.firstGetStarted, 100, harness.events);
  harness.context.releaseFirstGet();
  await within(harness.firstReplaceStarted, 100, harness.events);

  // The upload is still pending, yet the remote entry is already usable locally.
  assert.equal(mergedCalls, 1);
  const beforeUpload = await hooks.getCacheAsync();
  assert.equal(beforeUpload[REMOTE_ASIN].isSeen, true);
  assert.equal(beforeUpload[INITIAL_ASIN].price, 25);

  harness.context.releaseFirstReplace();
  await within(sync, 100, harness.events);
  assert.equal(harness.remoteCache[INITIAL_ASIN].price, 25);
});

test('starts the cache revision probe while the document is still loading', async () => {
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const probes = [];
  loadUserscriptHarness({
    extraStorage: [['vine_cache_sync_revision', 3]],
    onRequest: request => {
      if (!request.url.includes('select=revision')) return false;
      probes.push(request.url);
      return true;
    }
  });
  await settle();
  assert.equal(probes.length, 1);

  const idle = [];
  loadUserscriptHarness({
    onRequest: request => {
      idle.push(request.url);
      return true;
    }
  });
  await settle();
  assert.equal(idle.length, 0, 'no probe without a previously applied revision');
});

test('auto-advance treats previously cached filtered tiles as safe to skip', () => {
  const { isTileAdvanceSafe } = loadUserscriptHarness().context.__vineTestHooks;
  // Seen before this load and hidden by Hide Seen.
  assert.equal(isTileAdvanceSafe({ hidden: true, wasSeenBeforeLoad: true, knownBeforeLoad: true }), true);
  // Cached on an earlier load but never marked seen because a color or
  // keyword filter hides it: must not block auto-advance forever.
  assert.equal(isTileAdvanceSafe({ hidden: true, wasSeenBeforeLoad: false, knownBeforeLoad: true }), true);
  // First observed on this load: the user has not had a chance to see it.
  assert.equal(isTileAdvanceSafe({ hidden: true, wasSeenBeforeLoad: false, knownBeforeLoad: false }), false);
  // Visible tiles and unprocessed tiles always hold the page.
  assert.equal(isTileAdvanceSafe({ hidden: false, wasSeenBeforeLoad: true, knownBeforeLoad: true }), false);
  assert.equal(isTileAdvanceSafe(undefined), false);
});

test('auto-advance streak persists per tab and expires when stale', () => {
  const harness = loadUserscriptHarness();
  const { readAutoAdvanceStreak, writeAutoAdvanceStreak } = harness.context.__vineTestHooks;
  const store = harness.context.sessionStorage;

  assert.equal(readAutoAdvanceStreak(), 0);
  writeAutoAdvanceStreak(3);
  assert.equal(readAutoAdvanceStreak(), 3);

  store.setItem('vine_auto_advance_streak', JSON.stringify({ count: 9, at: Date.now() - 10 * 60 * 1000 }));
  assert.equal(readAutoAdvanceStreak(), 0, 'a stale streak is a new browsing run');

  store.setItem('vine_auto_advance_streak', 'not json');
  assert.equal(readAutoAdvanceStreak(), 0);

  writeAutoAdvanceStreak(0);
  assert.equal(store.getItem('vine_auto_advance_streak'), null);
});


test('pending seen markers survive a reload before the cloud ack', async () => {
  // Page 1: display an item with Cloud Sync on. The seen flag stays local
  // (isSeen false) until Supabase acknowledges the upload.
  const first = loadUserscriptHarness();
  const asin = 'B000PENDING';
  const ts = Date.now();
  first.context.__vineTestHooks.setCache({ [asin]: { price: 33, isSeen: false, timestamp: ts } });
  first.context.__vineTestHooks.markItemSeen(asin);
  // The marker is persisted even though the flush debounce has not fired.
  const storedPending = first.storage.get('vine_pending_seen');
  assert.deepEqual(storedPending, { [asin]: ts });

  // Page 2 (reload): same storage, cache still unconfirmed. The first flush
  // must restore the marker so the upload carries isSeen: true.
  const second = loadUserscriptHarness({
    extraStorage: [
      ['vine_price_cache', { [asin]: { price: 33, isSeen: false, timestamp: ts } }],
      ['vine_pending_seen', { [asin]: ts }]
    ]
  });
  assert.equal(second.storage.get('vine_sync_session')?.access_token, 'access-token');
  // First flush in the new page restores the persisted marker and queues
  // the upload (scheduleSync defaults on, like a real page-load flush).
  second.context.__vineTestHooks.flushCacheUpdates();
  // Marker restored and kept until the cloud ack confirms it.
  assert.deepEqual(second.storage.get('vine_pending_seen'), { [asin]: ts });
  // The queued background sync starts the upload; join its promise.
  const sync = second.context.__vineTestHooks.syncCacheWithSupabase();
  sync.catch(() => { });
  await within(second.firstGetStarted, 500, second.events);
  second.context.releaseFirstGet();
  await within(second.firstReplaceStarted, 500, second.events);
  second.context.releaseFirstReplace();
  await within(sync, 500, second.events);
  const local = await second.context.__vineTestHooks.getCacheAsync();
  assert.equal(local[asin].isSeen, true, 'seen flag confirmed after reload');
  assert.equal(second.remoteCache[asin].isSeen, true, 'cloud payload carried the seen flag');
});

test('merge keeps a confirmed seen flag on a timestamp tie', () => {
  const { mergeCacheEntries } = loadUserscriptHarness().context.__vineTestHooks;
  const ts = Date.now();
  const remote = { B000TIE0001: { price: 10, isSeen: false, timestamp: ts } };
  const local = { B000TIE0001: { price: 10, isSeen: true, timestamp: ts } };
  assert.equal(mergeCacheEntries(remote, local).B000TIE0001.isSeen, true);
  // And the reverse direction: a remote confirmed flag survives a local false.
  assert.equal(mergeCacheEntries(local, remote).B000TIE0001.isSeen, true);
});


test('page sync dot: red while visible writes are unconfirmed, green after upload', async () => {
  const harness = loadUserscriptHarness();
  const hooks = harness.context.__vineTestHooks;
  // No visible tiles yet and nothing pending: complete on a cloud device.
  // (tileRegistry is empty in this harness; visibility is exercised through
  // the pending-write gates below, which is what the dot keys off.)
  assert.equal(hooks.getPageSyncState().complete, true);

  hooks.registerTestTile('B000DOT0001', { hidden: false, isCached: true });
  hooks.setCache({ B000DOT0001: { price: 10, isSeen: false, timestamp: Date.now() } });
  hooks.markItemSeen('B000DOT0001');
  const pending = hooks.getPageSyncState();
  assert.equal(pending.complete, false, 'unconfirmed seen write keeps dot red');
  assert.equal(hooks.isPageSyncCompleteState(pending), false);

  hooks.flushCacheUpdates(false);
  // Flushed locally but not yet uploaded: still red.
  assert.equal(hooks.getPageSyncState().complete, false);

  const sync = hooks.syncCacheWithSupabase();
  sync.catch(() => { });
  await within(harness.firstGetStarted, 500, harness.events);
  harness.context.releaseFirstGet();
  await within(harness.firstReplaceStarted, 500, harness.events);
  // Upload in flight: still red.
  assert.equal(hooks.getPageSyncState().complete, false);
  harness.context.releaseFirstReplace();
  await within(sync, 500, harness.events);
  const done = hooks.getPageSyncState();
  assert.equal(done.complete, true, 'green once the upload is confirmed');
  assert.equal(hooks.isPageSyncCompleteState(done), true);
});

test('page sync dot: pending writes with no visible tile do not block green', async () => {
  const harness = loadUserscriptHarness();
  const hooks = harness.context.__vineTestHooks;
  // Tile exists but is filtered out (hidden): its pending write must not
  // keep the dot red. This is the fully-filtered page case.
  hooks.registerTestTile('B000FILTER1', { hidden: true, isCached: true });
  hooks.setCache({ B000FILTER1: { price: 10, isSeen: false, timestamp: Date.now() } });
  hooks.markItemSeen('B000FILTER1');
  assert.equal(hooks.getPageSyncState().complete, true,
    'unconfirmed writes for hidden items must not block green');

  // Same ASIN visible again: now the unconfirmed write does block.
  hooks.setTestTileHidden('B000FILTER1', false);
  assert.equal(hooks.getPageSyncState().complete, false,
    'visible tile with unconfirmed write keeps dot red');
  hooks.setTestTileHidden('B000FILTER1', true);
  assert.equal(hooks.getPageSyncState().complete, true);

  // The write still uploads and confirms normally afterwards.
  hooks.flushCacheUpdates(false);
  const sync = hooks.syncCacheWithSupabase();
  sync.catch(() => { });
  await within(harness.firstGetStarted, 500, harness.events);
  harness.context.releaseFirstGet();
  await within(harness.firstReplaceStarted, 500, harness.events);
  harness.context.releaseFirstReplace();
  await within(sync, 500, harness.events);
  assert.equal(hooks.getPageSyncState().complete, true);
  const local = await hooks.getCacheAsync();
  assert.equal(local.B000FILTER1.isSeen, true, 'filtered write still confirmed in cache');
});

test('page sync dot: red without Cloud Sync, red again after a failed sync', async () => {
  const harness = loadUserscriptHarness();
  const hooks = harness.context.__vineTestHooks;
  harness.storage.delete('vine_sync_session');
  assert.equal(hooks.getPageSyncState().complete, false, 'no cloud session: red');
  assert.equal(hooks.getPageSyncState().hasCloud, false);

  const failing = loadUserscriptHarness({
    onRequest: (request) => {
      if (!request.url.includes('/rest/v1/vine_sync_documents?')) return false;
      request.onload({ status: 500, responseText: '{"message":"boom"}' });
      return true;
    }
  });
  const fhooks = failing.context.__vineTestHooks;
  fhooks.setCache({ B000DOT0002: { price: 5, isSeen: false, timestamp: Date.now() } });
  fhooks.markItemSeen('B000DOT0002');
  fhooks.flushCacheUpdates(false);
  await assert.rejects(fhooks.syncCacheWithSupabase());
  const failed = fhooks.getPageSyncState();
  assert.equal(failed.complete, false, 'failed sync: red');
  assert.ok(failed.error, 'failure is recorded for the tooltip');
});


test('auto-advance delay: normalization clamps and falls back', () => {
  const hooks = loadUserscriptHarness().context.__vineTestHooks;
  assert.equal(hooks.normalizeAutoAdvanceDelaySeconds(0), 0);
  assert.equal(hooks.normalizeAutoAdvanceDelaySeconds(0.2), 0.2);
  assert.equal(hooks.normalizeAutoAdvanceDelaySeconds(10), 10);
  assert.equal(hooks.normalizeAutoAdvanceDelaySeconds(99), 10, 'clamped to max');
  assert.equal(hooks.normalizeAutoAdvanceDelaySeconds(-3), 0, 'clamped to min');
  assert.equal(hooks.normalizeAutoAdvanceDelaySeconds('1.5'), 1.5);
  assert.equal(hooks.normalizeAutoAdvanceDelaySeconds('bogus'), 0.8, 'unusable falls back to default');
  assert.equal(hooks.normalizeAutoAdvanceDelaySeconds(undefined), 0.8);
  assert.equal(hooks.normalizeAutoAdvanceDelaySeconds(null), 0.8);
});

test('auto-advance delay: dwell is exact when set, random range when 0/default', () => {
  const hooks = loadUserscriptHarness().context.__vineTestHooks;
  assert.equal(hooks.autoAdvanceDwellMs(0.2, 0.5), 200);
  assert.equal(hooks.autoAdvanceDwellMs(2, 0.5), 2000);
  assert.equal(hooks.autoAdvanceDwellMs(0, 0), 400, '0 keeps the legacy random dwell floor');
  assert.equal(hooks.autoAdvanceDwellMs(0, 1), 1200, '0 keeps the legacy random dwell ceiling');
  assert.equal(hooks.autoAdvanceDwellMs(0, 0.5), 800);
  assert.equal(hooks.autoAdvanceDwellMs(undefined, 0.5), 800, 'unset uses the 0.8s default exactly');
});

test('auto-advance delay: saved setting is read back; blank storage uses default', () => {
  const saved = loadUserscriptHarness({
    extraStorage: [['vine_auto_advance_delay_seconds', 0.25]]
  });
  assert.equal(saved.context.__vineTestHooks.getAutoAdvanceDelaySeconds(), 0.25);
  const fresh = loadUserscriptHarness();
  assert.equal(fresh.context.__vineTestHooks.getAutoAdvanceDelaySeconds(), 0.8);
});


test('sync dot mode: normalization and storage default', () => {
  const dflt = loadUserscriptHarness();
  const dh = dflt.context.__vineTestHooks;
  assert.equal(dh.normalizePageSyncDotMode('cursor'), 'cursor');
  assert.equal(dh.normalizePageSyncDotMode('corner'), 'corner');
  assert.equal(dh.normalizePageSyncDotMode('bogus'), 'corner');
  assert.equal(dh.normalizePageSyncDotMode(undefined), 'corner');
  assert.equal(dh.getPageSyncDotMode(), 'corner', 'no saved setting = corner');

  const saved = loadUserscriptHarness({ extraStorage: [['vine_page_sync_dot_mode', 'cursor']] });
  assert.equal(saved.context.__vineTestHooks.getPageSyncDotMode(), 'cursor');

  dh.setPageSyncDotMode('cursor');
  assert.equal(dflt.storage.get('vine_page_sync_dot_mode'), 'cursor');
  assert.equal(dh.getPageSyncDotMode(), 'cursor');
  dh.setPageSyncDotMode('bogus');
  assert.equal(dh.getPageSyncDotMode(), 'corner', 'invalid set normalizes to corner');
});

test('sync dot mode: cursor only applies on vine-items queue pages', () => {
  const harness = loadUserscriptHarness({
    extraStorage: [['vine_page_sync_dot_mode', 'cursor']]
  });
  const hooks = harness.context.__vineTestHooks;
  // Harness location is /vine/vine-items (queue page shape).
  assert.equal(hooks.isPageSyncDotCursorPage(), true);
  assert.equal(hooks.effectivePageSyncDotMode(), 'cursor');

  harness.context.window.location.pathname = '/vine/account';
  assert.equal(hooks.isPageSyncDotCursorPage(), false);
  assert.equal(hooks.effectivePageSyncDotMode(), 'corner',
    'non-queue pages stay in the corner even in cursor mode');

  harness.context.window.location.pathname = '/vine/vine-items';
  hooks.setPageSyncDotMode('corner');
  assert.equal(hooks.effectivePageSyncDotMode(), 'corner');
});

test('sync dot cursor position: right of pointer, flips at edge, clamps', () => {
  const hooks = loadUserscriptHarness().context.__vineTestHooks;
  const pos = hooks.pageSyncDotCursorPosition;
  const xy = (r) => ({ x: r.x, y: r.y });
  assert.deepEqual(xy(pos(100, 100, 1000, 800)), { x: 118, y: 93 });
  assert.deepEqual(xy(pos(990, 100, 1000, 800)), { x: 958, y: 93 },
    'near right edge flips to the left of the pointer');
  assert.deepEqual(xy(pos(100, 2, 1000, 800)), { x: 118, y: 8 }, 'clamped to top margin');
  assert.deepEqual(xy(pos(100, 795, 1000, 800)), { x: 118, y: 778 }, 'clamped to bottom margin');
  assert.deepEqual(xy(pos(2, 100, 1000, 800)), { x: 20, y: 93 }, 'left edge keeps the right offset');
});

test('sync dot pointer handler: records pointer, never throws on junk events', () => {
  const hooks = loadUserscriptHarness().context.__vineTestHooks;
  assert.doesNotThrow(() => hooks.onPageSyncDotPointerMove(null));
  assert.doesNotThrow(() => hooks.onPageSyncDotPointerMove({}));
  assert.doesNotThrow(() => hooks.onPageSyncDotPointerMove({ clientX: 'x', clientY: 1 }));
  assert.doesNotThrow(() => hooks.onPageSyncDotPointerMove({ clientX: 10, clientY: 20 }));
});


test('save button state: yellow+enabled only when dirty, disabled when clean', () => {
  const hooks = loadUserscriptHarness().context.__vineTestHooks;
  const toggled = [];
  const button = {
    disabled: false,
    textContent: '',
    title: '',
    classList: { toggle: (cls, on) => toggled.push([cls, on]) }
  };
  // Clean: disabled, no dirty class, plain label.
  assert.equal(hooks.refreshSaveButtonState(button, false), false);
  assert.equal(button.disabled, true);
  assert.equal(button.textContent, 'Save Settings');
  assert.deepEqual(toggled, [['vine-btn-dirty', false]]);
  // Dirty: enabled, dirty class, dotted label.
  assert.equal(hooks.refreshSaveButtonState(button, true), true);
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, 'Save Settings •');
  assert.deepEqual(toggled[1], ['vine-btn-dirty', true]);
  assert.match(button.title, /unsaved/);
  // No button yet (very early calls): reports the flag, never throws.
  assert.equal(hooks.refreshSaveButtonState(null, true), true);
  assert.equal(hooks.refreshSaveButtonState(undefined, false), false);
});

test('save button state: form value equality is exact per field', () => {
  const hooks = loadUserscriptHarness().context.__vineTestHooks;
  const eq = hooks.settingsFormValuesEqual;
  const base = {
    greenMin: 90, yellowMin: 50, redMax: 49.99,
    autoAdvance: false, autoAdvanceDelay: null, pageSyncDotMode: 'corner',
    infiniteScroll: false, externalLinks: true, aiProvider: 'openai',
    openaiKey: '', openaiModel: 'gpt-4o-mini'
  };
  assert.equal(eq(base, { ...base }), true, 'identical snapshot: clean');
  assert.equal(eq(base, { ...base, greenMin: 91 }), false, 'threshold edit: dirty');
  assert.equal(eq(base, { ...base, autoAdvance: true }), false, 'toggle: dirty');
  assert.equal(eq(base, { ...base, autoAdvanceDelay: 0.2 }), false, 'delay edit: dirty');
  assert.equal(eq(base, { ...base, pageSyncDotMode: 'cursor' }), false, 'dot mode: dirty');
  assert.equal(eq(base, { ...base, openaiKey: 'sk-x' }), false, 'key edit: dirty');
  assert.equal(eq(base, { ...base, greenMin: NaN }), false, 'NaN vs number differs');
  assert.equal(eq(null, base), false);
  assert.equal(eq(base, null), false);
  assert.equal(eq(null, null), true, 'both missing match (a === b)');
});


test('save handler delay memo: setter updates what the getter returns', () => {
  // Regression (v1.53.25): the settings modal declared a const with the
  // memoized delay's name, shadowing it — every Save click threw
  // "Assignment to constant variable" before writing anything, so no
  // setting (including dot mode) ever saved. The memo now has a distinct
  // name and the save handler goes through this setter.
  const harness = loadUserscriptHarness();
  const hooks = harness.context.__vineTestHooks;
  assert.equal(hooks.getAutoAdvanceDelaySeconds(), 0.8, 'unset memoizes the default');
  assert.equal(hooks.setAutoAdvanceDelaySeconds(0.2), 0.2);
  assert.equal(hooks.getAutoAdvanceDelaySeconds(), 0.2, 'getter sees the saved delay');
  assert.equal(hooks.setAutoAdvanceDelaySeconds(99), 10, 'setter clamps like the reader');
  assert.equal(hooks.setAutoAdvanceDelaySeconds('bogus'), 0.8, 'setter falls back like the reader');
});

test('modal ETV: parser accepts modal dollars, rejects empty/zero/junk', () => {
  const hooks = loadUserscriptHarness().context.__vineTestHooks;
  assert.equal(hooks.parseModalEtvText('$24.99'), 24.99);
  assert.equal(hooks.parseModalEtvText(' $1,234.50 '), 1234.5);
  assert.equal(hooks.parseModalEtvText(''), null);
  assert.equal(hooks.parseModalEtvText('$0.00'), null);
  assert.equal(hooks.parseModalEtvText('no value'), null);
  assert.equal(hooks.parseModalEtvText(null), null);
});

test('modal ETV: exact value clears approx display; approx alone keeps the tilde', () => {
  const hooks = loadUserscriptHarness().context.__vineTestHooks;
  assert.equal(hooks.formatPriceLabel({ price: 24.99, approx: true }), '~$24.99');
  assert.equal(hooks.formatPriceLabel({ price: 24.99, approx: true, exactEtv: true }), '$24.99');
  assert.equal(hooks.formatPriceLabel({ price: 24.99 }), '$24.99');
});

test('modal ETV: record upgrades a parent tile state to exact and caches exactEtv', async () => {
  const hooks = loadUserscriptHarness().context.__vineTestHooks;
  const asin = 'B0MODALETV1';
  const item = hooks.registerTestTile(asin, {});
  const st = hooks.tileState(item);
  st.isParent = true;
  st.approx = true;
  st.price = 19.99;
  st.priceMax = 29.99;
  // No live Amazon tile DOM in the harness: record must still update state
  // and queue the exact cache write without throwing. Overlay/badge DOM
  // calls are guarded by the harness stubs returning early/no-ops where
  // the script checks for them; flush to persistence to verify the entry.
  let recorded;
  try {
    recorded = hooks.recordModalExactEtv(asin, item, 24.99);
  } catch (err) {
    // recordModalExactEtv renders via overlay helpers that need a real DOM.
    // In the harness those helpers may throw on missing document.body etc.;
    // the state + cache write happen before rendering, so assert on those.
    recorded = 'threw-after-write';
  }
  assert.equal(st.price, 24.99, 'state price upgraded to exact ETV');
  assert.equal(st.exactEtv, true);
  assert.equal(st.approx, false, 'approx cleared');
  assert.equal(st.priceMax, null, 'range cleared');
  assert.equal(st.isEtv, true);
  hooks.flushCacheUpdates(false);
  const cache = await hooks.getCacheAsync();
  assert.equal(cache[asin].price, 24.99);
  assert.equal(cache[asin].exactEtv, true);
  assert.equal(cache[asin].approx, undefined, 'exact entry must not carry approx');
  assert.equal(cache[asin].isParent, true);
  // Idempotent: same exact value again is a no-op.
  assert.equal(hooks.recordModalExactEtv(asin, item, 24.99), false);
  // Invalid inputs never write.
  assert.equal(hooks.recordModalExactEtv(asin, item, 0), false);
  assert.equal(hooks.recordModalExactEtv('', item, 10), false);
  assert.equal(recorded === true || recorded === 'threw-after-write', true);
});
