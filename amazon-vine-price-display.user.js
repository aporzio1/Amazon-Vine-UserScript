// ==UserScript==
// @name         Amazon Vine Price Display
// @namespace    http://tampermonkey.net/
// @version      1.53.26
// @description  Displays product prices on Amazon Vine items with color-coded indicators and caching
// @author       Andrew Porzio
// @updateURL    https://raw.githubusercontent.com/aporzio1/Amazon-Vine-UserScript/main/amazon-vine-price-display.user.js
// @downloadURL  https://raw.githubusercontent.com/aporzio1/Amazon-Vine-UserScript/main/amazon-vine-price-display.user.js
// @match        https://www.amazon.com/vine/*
// @match        https://www.amazon.com/*/vine/*
// @match        https://vine.amazon.com/*
// @match        https://vine.amazon.com/**/*
// @match        https://www.amazon.com/*/dp/*
// @match        https://www.amazon.com/dp/*
// @match        https://www.amazon.com/review/create-review*
// @match        https://www.amazon.com/*/review/create-review*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_xmlhttpRequest
// @grant        GM_info
// @connect      www.amazon.com
// @connect      *.supabase.co
// @connect      api.github.com
// @connect      gist.githubusercontent.com
// @inject-into  content
// @run-at       document-start
// ==/UserScript==

(function () {
  'use strict';


  // Configuration constants
  const CONFIG = {
    CACHE_KEY: 'vine_price_cache',
    THRESHOLDS_KEY: 'vine_price_thresholds',
    HIDE_CACHED_KEY: 'vine_hide_cached',
    AUTO_ADVANCE_KEY: 'vine_auto_advance',
    AUTO_ADVANCE_DELAY_KEY: 'vine_auto_advance_delay_seconds',
    PAGE_SYNC_DOT_MODE_KEY: 'vine_page_sync_dot_mode', // 'corner' (default) | 'cursor'
    SAVED_SEARCHES_KEY: 'vine_saved_searches',
    SAVED_SEARCHES_TIMESTAMP_KEY: 'vine_saved_searches_timestamp',
    KEYWORD_LISTS_KEY: 'vine_keyword_lists',
    KEYWORD_LISTS_TIMESTAMP_KEY: 'vine_keyword_lists_timestamp',
    EXTERNAL_LINKS_KEY: 'vine_external_links',
    SORT_ORDER_KEY: 'vine_sort_order',
    INFINITE_SCROLL_KEY: 'vine_infinite_scroll',
    COLOR_FILTER_KEY: 'vine_color_filter',
    OPENAI_API_KEY: 'vine_openai_api_key',
    OPENAI_MODEL: 'vine_openai_model',
    DEEPSEEK_API_KEY: 'vine_deepseek_api_key',
    DEEPSEEK_MODEL: 'vine_deepseek_model',
    CLAUDE_API_KEY: 'vine_claude_api_key',
    CLAUDE_MODEL: 'vine_claude_model',
    AI_PROVIDER: 'vine_ai_provider',
    AI_SETTINGS_TIMESTAMP_KEY: 'vine_ai_settings_timestamp',
    SYNC_SESSION_KEY: 'vine_sync_session',
    SYNC_AI_KEYS_ENABLED_KEY: 'vine_sync_ai_keys_enabled',
    SYNC_AUTH_RESULT_PREFIX: 'vine_sync_auth_result_',
    LEGACY_GITHUB_TOKEN_KEY: 'vine_github_token',
    LEGACY_GIST_ID_KEY: 'vine_gist_id',
    LEGACY_GIST_SEARCHES_ID_KEY: 'vine_gist_searches_id',
    LEGACY_GIST_KEYWORDS_ID_KEY: 'vine_gist_keywords_id',
    LEGACY_GITHUB_IMPORTED_AT_KEY: 'vine_github_imported_at',
    LAST_SYNC_KEY: 'vine_last_sync',
    CACHE_SYNC_REVISION_KEY: 'vine_cache_sync_revision', // last cloud revision this device applied
    SUPABASE_URL: 'https://jlneekyaknmfciilobtw.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_sqh5s7rEqpHoEX4T8JkQFw_SDvH6OC1',
    SUPABASE_AUTH_CALLBACK_URL: 'https://amazon-vine-sync-auth.pages.dev/',
    SUPABASE_SYNC_TABLE: 'vine_sync_documents',
    LAST_ACTIVE_TAB_KEY: 'vine_last_active_tab',
    GOLD_STATUS_KEY: 'vine_gold_status_snapshot',
    GOLD_STATUS_UPDATED_KEY: 'vine_gold_status_updated_at',
    PENDING_SEEN_KEY: 'vine_pending_seen',
    CACHE_DURATION: 7 * 24 * 60 * 60 * 1000, // 7 days
    NEGATIVE_CACHE_DURATION: 12 * 60 * 60 * 1000, // retry "no price" lookups after 12 hours
    APPROX_PRICE_TTL: 6 * 60 * 60 * 1000, // serve ~approx (parent/wrong-variant) prices from cache this long
    SYNC_MIN_INTERVAL: 30 * 60 * 1000, // 30 min — min gap between auto-syncs
    CACHE_FLUSH_DEBOUNCE: 5000, // coalesce cache writes for 5s of idle...
    CACHE_FLUSH_MAX_WAIT: 15000, // ...but never delay a pending write past 15s
    REQUEST_TIMEOUT: 60000, // default cap for gmFetch requests (AI generation can be slow)
    SYNC_REQUEST_TIMEOUT: 120000, // generous: a full cache transfer can be large; the grid has its own shorter deadline
    AUTO_ADVANCE_MAX_STREAK: 25, // consecutive auto-advanced pages before pausing for the user
    AUTO_ADVANCE_DWELL_MIN_MS: 400, // random dwell before clicking Next so page loads are not machine-paced (fallback when no delay is saved)
    AUTO_ADVANCE_DWELL_MAX_MS: 1200,
    AUTO_ADVANCE_DELAY_MIN_SECONDS: 0, // settings range for the pre-advance wait; 0 = click Next immediately
    AUTO_ADVANCE_DELAY_MAX_SECONDS: 10,
    AUTO_ADVANCE_DELAY_DEFAULT_SECONDS: 0.8,
    AUTO_ADVANCE_STREAK_TTL: 2 * 60 * 1000, // a streak older than this is a new browsing run
    INITIAL_SYNC_MAX_WAIT: 5000, // render the grid from the local cache if the startup sync takes longer
    MAX_CACHE_SIZE: 50000,
    MAX_RETRIES: 3,
    RETRY_BASE_DELAY: 1000,
    DEFAULT_THRESHOLDS: {
      GREEN_MIN: 90,
      YELLOW_MIN: 50,
      RED_MAX: 49.99
    },
    DEFAULT_COLOR_FILTER: { green: true, yellow: true, red: true },
    AMAZON_DOMAINS: [
      'amazon.com', 'amazon.co.uk', 'amazon.ca', 'amazon.de',
      'amazon.fr', 'amazon.it', 'amazon.es', 'amazon.co.jp',
      'amazon.com.au', 'amazon.in'
    ],
    // Buybox containers searched first — prices found elsewhere in the document
    // are often carousels ("Frequently bought together") or strikethrough list prices.
    PRICE_SCOPE_SELECTORS: [
      '#corePriceDisplay_desktop_feature_div',
      '#corePrice_feature_div',
      '#apex_desktop',
      '#buybox'
    ],
    PRICE_SELECTORS: [
      '.a-price:not(.a-text-price) .a-offscreen',
      '#priceblock_ourprice',
      '#priceblock_dealprice',
      '[data-a-color="price"] .a-offscreen'
    ],
    PRICE_FALLBACK_SELECTORS: [
      '#apex_offerDisplay_desktop .a-price:not(.a-text-price) .a-offscreen',
      '#newAccordionRow_0 .a-price:not(.a-text-price) .a-offscreen',
      '#usedAccordionRow_0 .a-price:not(.a-text-price) .a-offscreen'
    ],
    PRICE_METADATA_SELECTORS: [
      'meta[itemprop="price"][content]',
      'meta[property="product:price:amount"][content]',
      '#twister-plus-price-data-price'
    ],
    VINE_ITEM_SELECTORS: [
      '.vvp-item-tile',
      '[data-recommendation-id]',
      '.a-section.a-spacing-base'
    ],
    PRODUCT_DESC_SELECTORS: [
      '#feature-bullets',
      '[data-feature-name="featurebullets"]',
      '#productDescription',
      '#productTitle'
    ],
    NEXT_PAGE_SELECTORS: [
      'li.a-last a',
      '.a-pagination .a-last a',
      'a[aria-label="Next page"]',
      '.a-pagination li:last-child:not(.a-disabled) a'
    ],
    PREV_PAGE_SELECTORS: [
      'li.a-first a',
      '.a-pagination .a-first a',
      'a[aria-label="Previous page"]',
      '.a-pagination li:first-child:not(.a-disabled) a'
    ],
    PROVIDERS: {
      openai: {
        label: 'OpenAI',
        url: 'https://api.openai.com/v1/chat/completions',
        defaultModel: 'gpt-4o-mini'
      },
      deepseek: {
        label: 'DeepSeek',
        url: 'https://api.deepseek.com/chat/completions',
        defaultModel: 'deepseek-v4-flash'
      },
      claude: {
        label: 'Claude (Anthropic)',
        url: 'https://api.anthropic.com/v1/messages',
        defaultModel: 'claude-opus-4-8'
      }
    }
  };

  // Global references for modal control (used by keyboard shortcuts and close buttons)
  let openSettingsModal = null;
  let settingsModal = null;
  let settingsModalPrevFocus = null;

  function closeSettingsModal() {
    if (!settingsModal) return;
    settingsModal.remove();
    settingsModal = null;
    document.body.style.removeProperty('overflow');
    if (settingsModalPrevFocus && typeof settingsModalPrevFocus.focus === 'function') {
      try { settingsModalPrevFocus.focus(); } catch (e) { /* focus target may have unmounted */ }
    }
    settingsModalPrevFocus = null;
    checkAndAutoAdvance();
  }

  // Storage helpers with GM API fallback to localStorage
  const STORAGE_PREFIX = 'vine_price_display_';

  function getStorage(key, defaultValue) {
    try {
      if (typeof GM_getValue !== 'undefined') {
        const value = GM_getValue(key);
        return value !== undefined ? value : defaultValue;
      }
    } catch (e) {
      console.warn(`GM_getValue failed for "${key}", falling back to localStorage:`, e);
    }

    try {
      const stored = localStorage.getItem(STORAGE_PREFIX + key);
      return stored === null ? defaultValue : JSON.parse(stored);
    } catch (e) {
      console.error(`Error reading ${key}:`, e);
      return defaultValue;
    }
  }

  function setStorage(key, value) {
    try {
      if (typeof GM_setValue !== 'undefined') {
        GM_setValue(key, value);
        return;
      }
    } catch (e) {
      console.warn(`GM_setValue failed for "${key}", falling back to localStorage:`, e);
    }

    try {
      localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(value));
    } catch (e) {
      console.error(`Error writing ${key}:`, e);
    }
  }

  function deleteStorage(key) {
    try {
      if (typeof GM_deleteValue !== 'undefined') {
        GM_deleteValue(key);
        return;
      }
    } catch (e) {
      console.warn(`GM_deleteValue failed for "${key}", falling back to localStorage:`, e);
    }

    try {
      if (typeof GM_setValue !== 'undefined') {
        GM_setValue(key, null);
        return;
      }
    } catch (e) {
      console.warn(`GM_setValue cleanup failed for "${key}", falling back to localStorage:`, e);
    }

    try {
      localStorage.removeItem(STORAGE_PREFIX + key);
    } catch (e) {
      console.error(`Error deleting ${key}:`, e);
    }
  }

  function captureSyncAuthFallback() {
    const params = new URLSearchParams(window.location.hash.slice(1));
    if (params.get('vine_sync_auth') !== '1') return false;

    const state = params.get('state');
    const code = params.get('code');
    const error = params.get('error');
    if (/^[A-Za-z0-9_-]{20,128}$/.test(state || '') && (code || error)) {
      setStorage(`${CONFIG.SYNC_AUTH_RESULT_PREFIX}${state}`, {
        code: code || null,
        error: error || null,
        createdAt: Date.now()
      });
    }

    try {
      history.replaceState(null, document.title, `${window.location.pathname}${window.location.search}`);
    } catch (e) {
      window.location.hash = '';
    }
    setTimeout(() => window.close(), 250);
    return true;
  }

  // ---- Network helpers (shared across AI, Supabase, and product-page fetches) ----
  function gmFetch({ method = 'GET', url, headers, data, timeout = CONFIG.REQUEST_TIMEOUT }) {
    let requestData = data;
    let uploadedSeenMarkers = null;
    if (url.includes('/rest/v1/rpc/replace_vine_sync_document') && typeof data === 'string') {
      try {
        const body = JSON.parse(data);
        if (body.p_kind === 'price_cache' && body.p_payload && typeof body.p_payload === 'object') {
          uploadedSeenMarkers = new Map();
          pendingSeenUpdates.forEach((marker, asin) => {
            const entry = body.p_payload[asin];
            if (entry && entry.timestamp === marker.timestamp) {
              body.p_payload[asin] = { ...entry, isSeen: true };
              uploadedSeenMarkers.set(asin, marker);
            }
          });
          requestData = JSON.stringify(body);
        }
      } catch (error) {
        // Leave unrelated or malformed requests untouched.
      }
    }

    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method,
        url,
        headers,
        ...(requestData != null ? { data: requestData } : {}),
        onload: (response) => {
          if (response.status >= 200 && response.status < 300) {
            if (uploadedSeenMarkers && uploadedSeenMarkers.size > 0) {
              let applied = true;
              try {
                const result = JSON.parse(response.responseText || 'null');
                const row = Array.isArray(result) ? result[0] : result;
                applied = Boolean(row && row.applied);
              } catch (error) {
                applied = false;
              }
              if (applied) {
                getCache((cache) => {
                  const confirmed = { ...cache };
                  uploadedSeenMarkers.forEach((marker, asin) => {
                    const entry = confirmed[asin];
                    if (entry && entry.timestamp === marker.timestamp) {
                      confirmed[asin] = { ...entry, isSeen: true };
                      pendingSeenUpdates.delete(asin);
                      const vis = pendingVisibleSyncs.get(asin);
                      if (vis && vis.timestamp === marker.timestamp) {
                        pendingVisibleSyncs.delete(asin);
                      }
                      const confirmation = pendingCacheConfirmations.get(asin);
                      if (confirmation && confirmation.timestamp === marker.timestamp) {
                        pendingCacheConfirmations.delete(asin);
                        confirmation.onConfirmed();
                      }
                    }
                  });
                  setCache(confirmed);
                  // Drop the persisted markers for entries just confirmed.
                  persistPendingSeen();
                  updatePageSyncDot();
                });
              }
            }
            resolve(response);
          } else {
            const err = new Error(`HTTP ${response.status} ${response.statusText || ''}`.trim());
            err.status = response.status;
            err.statusText = response.statusText || '';
            err.responseText = response.responseText || '';
            err.responseHeaders = response.responseHeaders || '';
            reject(err);
          }
        },
        onerror: () => reject(new Error(`Network error: ${url}`)),
        // Without these a stalled connection never settles the promise, which
        // would hold the startup grid gate and the cache-sync lock forever.
        ontimeout: () => reject(new Error(
          `Network error: timed out after ${Math.round(timeout / 1000)}s: ${url}`
        )),
        onabort: () => reject(new Error(`Network error: request aborted: ${url}`)),
        ...(timeout > 0 ? { timeout } : {})
      });
    });
  }

  function isFirefoxAndroid() {
    return /Android/i.test(navigator.userAgent)
      && /Firefox\//i.test(navigator.userAgent);
  }

  async function corsFetch({ method = 'GET', url, headers, data, timeout = CONFIG.REQUEST_TIMEOUT }) {
    const controller = timeout > 0 && typeof AbortController === 'function'
      ? new AbortController()
      : null;
    const abortTimer = controller ? setTimeout(() => controller.abort(), timeout) : null;
    let response;
    let responseText;
    try {
      response = await fetch(url, {
        method,
        headers,
        ...(data != null ? { body: data } : {}),
        ...(controller ? { signal: controller.signal } : {}),
        mode: 'cors',
        credentials: 'omit'
      });
      responseText = await response.text();
    } catch (cause) {
      const detail = controller && controller.signal.aborted
        ? `timed out after ${Math.round(timeout / 1000)}s: ${url}`
        : (cause.message || url);
      const error = new Error(`Network error: ${detail}`);
      error.cause = cause;
      throw error;
    } finally {
      if (abortTimer) clearTimeout(abortTimer);
    }

    const normalized = {
      status: response.status,
      statusText: response.statusText || '',
      responseText,
      responseHeaders: ''
    };
    if (response.ok) return normalized;

    const error = new Error(`HTTP ${response.status} ${response.statusText || ''}`.trim());
    Object.assign(error, normalized);
    throw error;
  }

  function supabaseFetch(options) {
    // Firefox Android userscript sandboxes can fail GM_xmlhttpRequest after an
    // OAuth popup. Supabase permits CORS, and Gecko's Xray view supplies the
    // unmodified native fetch implementation in this isolated content realm.
    const bounded = { timeout: CONFIG.SYNC_REQUEST_TIMEOUT, ...options };
    return isFirefoxAndroid() ? corsFetch(bounded) : gmFetch(bounded);
  }

  // Parse a `Retry-After` header value (seconds or HTTP-date) into a millisecond delay.
  function parseRetryAfterMs(headersStr) {
    if (!headersStr) return null;
    const match = headersStr.match(/^retry-after:\s*(.+)$/im);
    if (!match) return null;
    const value = match[1].trim();
    const seconds = Number(value);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
    const date = Date.parse(value);
    if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
    return null;
  }

  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  // Temporary status banner wired to a specific DOM element. Returns a showStatus(message, isError) fn.
  function makeShowStatus(statusEl, timeoutMs = 3000) {
    let hideTimer = null;
    return (message, isError = false) => {
      statusEl.textContent = message;
      statusEl.style.display = 'block';
      statusEl.style.background = isError ? '#FEF0EF' : '#E8F5E9';
      statusEl.style.color = isError ? '#B12704' : '#1B5E20';
      statusEl.style.border = isError ? '1px solid #F5C2C0' : '1px solid #C8E6C9';
      if (hideTimer) clearTimeout(hideTimer);
      hideTimer = setTimeout(() => { statusEl.style.display = 'none'; }, timeoutMs);
    };
  }

  // Two-step destructive button: first click arms (confirm label + .armed),
  // second click within timeoutMs fires onConfirm; otherwise it disarms.
  function wireConfirmButton(btn, confirmText, onConfirm, timeoutMs = 3000) {
    const restoreText = btn.textContent;
    let armed = false;
    let disarmTimer = null;
    const disarm = () => {
      armed = false;
      btn.textContent = restoreText;
      btn.classList.remove('armed');
      if (disarmTimer) { clearTimeout(disarmTimer); disarmTimer = null; }
    };
    btn.addEventListener('click', () => {
      if (!armed) {
        armed = true;
        btn.textContent = confirmText;
        btn.classList.add('armed');
        if (disarmTimer) clearTimeout(disarmTimer);
        disarmTimer = setTimeout(disarm, timeoutMs);
        return;
      }
      disarm();
      onConfirm();
    });
  }

  function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  function findFirstMatch(root, selectors) {
    for (const s of selectors) {
      const el = root.querySelector(s);
      if (el) return el;
    }
    return null;
  }

  // Cache management
  let cachedThresholds = null;
  let thresholdsLoaded = false;
  let hideCached = false;
  let hideCachedLoaded = false;
  let autoAdvance = false;
  let autoAdvanceLoaded = false;
  let pageAutoAdvanceDelaySeconds = null; // memoized delay; null until first read
  let colorFilter = { ...CONFIG.DEFAULT_COLOR_FILTER };
  let colorFilterLoaded = false;

  // Cache optimization
  const pendingCacheUpdates = new Map();
  let cacheUpdateTimeout = null;
  let firstPendingAt = 0; // when the oldest un-flushed update was queued
  let cacheWriteGeneration = 0;
  // A displayed item is kept locally as unseen until the cache upload that
  // contains its seen flag is acknowledged by Supabase. The timestamp lets us
  // avoid confirming a newer local observation from an older request.
  const pendingSeenUpdates = new Map();
  const pendingCacheConfirmations = new Map();
  // Page-completion tracking for the sync dot. pendingCacheConfirmations
  // covers tiles with a manually-wired onConfirmed callback, but visible
  // tiles whose seen mark is only flushed later (e.g. by applyColorFilter)
  // would never get one, so every gated write also records its ASIN here.
  // Entries clear when the cloud ack for the same timestamp lands, or when
  // the write is flushed while another sync is already in flight (the
  // re-queued sync carries it, just like a pending seen marker).
  const pendingVisibleSyncs = new Map(); // asin -> { timestamp, generation }
  let lastCacheSyncError = null;
  // Pending seen markers are also persisted (asin -> timestamp) so a reload
  // or tab close before the cloud ack cannot lose the seen flag forever.
  // Loaded lazily on first flush; entries whose cache timestamp moved on are
  // stale and dropped.
  let pendingSeenLoaded = false;
  function persistPendingSeen() {
    const obj = {};
    pendingSeenUpdates.forEach((marker, asin) => { obj[asin] = marker.timestamp; });
    try { setStorage(CONFIG.PENDING_SEEN_KEY, obj); } catch (e) { /* storage unavailable */ }
  }
  function loadPersistedPendingSeen(cache) {
    if (pendingSeenLoaded) return;
    pendingSeenLoaded = true;
    let stored = null;
    try { stored = getStorage(CONFIG.PENDING_SEEN_KEY, null); } catch (e) { /* ignore */ }
    if (!stored || typeof stored !== 'object') return;
    let changed = false;
    Object.entries(stored).forEach(([asin, timestamp]) => {
      const entry = cache && cache[asin];
      if (typeof timestamp === 'number' && entry && entry.timestamp === timestamp && entry.isSeen !== true) {
        if (!pendingSeenUpdates.has(asin)) {
          pendingSeenUpdates.set(asin, { timestamp, generation: cacheWriteGeneration });
        }
      } else {
        changed = true;
      }
    });
    if (pendingSeenUpdates.size > 0 || changed) persistPendingSeen();
  }
  let cacheSyncPromise = null;
  let cacheSyncRequested = false;
  let cacheSyncTimer = null;

  let autoAdvanceCheckTimeout = null;
  let memoryCache = null; // In-memory cache to avoid repeated storage reads
  let cacheLoaded = false;
  let lastCleanupTime = 0;
  const CLEANUP_INTERVAL = 60 * 60 * 1000; // Clean up once per hour max

  // Selector optimization
  let cachedSelector = null;

  function getHideCached(callback) {
    if (hideCachedLoaded) {
      callback(hideCached);
      return;
    }
    hideCachedLoaded = true;
    hideCached = getStorage(CONFIG.HIDE_CACHED_KEY, false);
    callback(hideCached);
  }

  function getAutoAdvance(callback) {
    if (autoAdvanceLoaded) {
      callback(autoAdvance);
      return;
    }
    autoAdvanceLoaded = true;
    autoAdvance = getStorage(CONFIG.AUTO_ADVANCE_KEY, false);
    callback(autoAdvance);
  }

  // User-set wait (seconds) before auto-advance clicks Next. Stored values
  // are clamped to the settings range; anything unusable falls back to the
  // default so a corrupt setting can never stall or rush navigation.
  function normalizeAutoAdvanceDelaySeconds(value) {
    const parsed = typeof value === 'number' ? value : parseFloat(value);
    if (!Number.isFinite(parsed)) return CONFIG.AUTO_ADVANCE_DELAY_DEFAULT_SECONDS;
    return Math.min(
      CONFIG.AUTO_ADVANCE_DELAY_MAX_SECONDS,
      Math.max(CONFIG.AUTO_ADVANCE_DELAY_MIN_SECONDS, parsed)
    );
  }

  // Save-button dirty state. The snapshot holds plain form values (numbers
  // already parsed, strings untrimmed as typed); the save handler parses
  // the same way, so equality here means "nothing to write".
  function settingsFormValuesEqual(a, b) {
    if (!a || !b) return a === b;
    const keys = Object.keys(a);
    if (keys.length !== Object.keys(b).length) return false;
    return keys.every((key) => a[key] === b[key]);
  }

  // Drives the modal Save button: yellow + enabled only when dirty.
  // Safe to call before the button exists (returns the dirty flag).
  function refreshSaveButtonState(button, isDirty) {
    if (!button) return isDirty;
    button.disabled = !isDirty;
    button.classList.toggle('vine-btn-dirty', Boolean(isDirty));
    button.textContent = isDirty ? 'Save Settings •' : 'Save Settings';
    button.title = isDirty
      ? 'You have unsaved changes'
      : 'No changes to save';
    return isDirty;
  }

  function getAutoAdvanceDelaySeconds() {
    if (pageAutoAdvanceDelaySeconds === null) {
      pageAutoAdvanceDelaySeconds = normalizeAutoAdvanceDelaySeconds(
        getStorage(CONFIG.AUTO_ADVANCE_DELAY_KEY, CONFIG.AUTO_ADVANCE_DELAY_DEFAULT_SECONDS)
      );
    }
    return pageAutoAdvanceDelaySeconds;
  }

  // Used by the save handler after writing storage, so the running page
  // picks up the new delay without a reload.
  function setAutoAdvanceDelaySeconds(seconds) {
    pageAutoAdvanceDelaySeconds = normalizeAutoAdvanceDelaySeconds(seconds);
    return pageAutoAdvanceDelaySeconds;
  }

  // Pre-click wait for auto-advance. A saved delay runs exact (0 = the
  // legacy random dwell); random01 is injected so tests are deterministic.
  function autoAdvanceDwellMs(delaySeconds, random01) {
    const delay = normalizeAutoAdvanceDelaySeconds(delaySeconds);
    const r = typeof random01 === 'number' && Number.isFinite(random01)
      ? Math.min(1, Math.max(0, random01))
      : Math.random();
    if (delay > 0) return delay * 1000;
    return CONFIG.AUTO_ADVANCE_DWELL_MIN_MS
      + r * (CONFIG.AUTO_ADVANCE_DWELL_MAX_MS - CONFIG.AUTO_ADVANCE_DWELL_MIN_MS);
  }

  function getColorFilter(callback) {
    if (colorFilterLoaded) {
      callback(colorFilter);
      return;
    }
    colorFilterLoaded = true;
    colorFilter = { ...CONFIG.DEFAULT_COLOR_FILTER, ...getStorage(CONFIG.COLOR_FILTER_KEY, {}) };

    // Clean up legacy preRelease key if it exists
    if (typeof colorFilter.preRelease !== 'undefined') {
      delete colorFilter.preRelease;
      setStorage(CONFIG.COLOR_FILTER_KEY, colorFilter);
    }

    callback(colorFilter);
  }

  function getThresholds(callback) {
    if (cachedThresholds !== null) {
      callback(cachedThresholds);
      return;
    }
    if (!thresholdsLoaded) {
      thresholdsLoaded = true;
      let thresholds = getStorage(CONFIG.THRESHOLDS_KEY, CONFIG.DEFAULT_THRESHOLDS);

      // Migrate old format (HIGH/MEDIUM) to new format (GREEN_MIN/YELLOW_MIN/RED_MAX)
      if (thresholds.HIGH !== undefined && thresholds.MEDIUM !== undefined) {
        thresholds = {
          GREEN_MIN: thresholds.HIGH,
          YELLOW_MIN: thresholds.MEDIUM,
          RED_MAX: thresholds.MEDIUM - 0.01
        };
        setStorage(CONFIG.THRESHOLDS_KEY, thresholds);
      }

      // Ensure all required fields exist
      if (thresholds.GREEN_MIN == null) thresholds.GREEN_MIN = CONFIG.DEFAULT_THRESHOLDS.GREEN_MIN;
      if (thresholds.YELLOW_MIN == null) thresholds.YELLOW_MIN = CONFIG.DEFAULT_THRESHOLDS.YELLOW_MIN;
      if (thresholds.RED_MAX == null) thresholds.RED_MAX = CONFIG.DEFAULT_THRESHOLDS.RED_MAX;

      cachedThresholds = thresholds;
      callback(cachedThresholds);
    } else {
      callback(CONFIG.DEFAULT_THRESHOLDS);
    }
  }

  function getCache(callback) {
    if (memoryCache !== null) {
      callback(memoryCache);
      return;
    }

    if (!cacheLoaded) {
      cacheLoaded = true;
      const storedCache = getStorage(CONFIG.CACHE_KEY, {});
      memoryCache = (storedCache && typeof storedCache === 'object' && !Array.isArray(storedCache))
        ? storedCache
        : {};

      // Defer O(n) cleanup off the first-load path so the first processBatch() isn't blocked.
      const idle = window.requestIdleCallback || ((cb) => setTimeout(cb, 500));
      idle(() => {
        const cleaned = cleanupExpiredCache(memoryCache);
        if (Object.keys(cleaned).length !== Object.keys(memoryCache).length) {
          memoryCache = cleaned;
          setStorage(CONFIG.CACHE_KEY, cleaned);
        }
        lastCleanupTime = Date.now();
      });
    }

    callback(memoryCache);
  }

  function setCache(cache, callback) {
    const now = Date.now();
    let toSave = cache;

    // Only clean up if enough time has passed (throttle expensive operation)
    if (now - lastCleanupTime > CLEANUP_INTERVAL) {
      toSave = cleanupExpiredCache(cache);
      lastCleanupTime = now;
    }

    // Skip the Object.entries()/sort machinery unless we're actually over the
    // cap — the common case is far under it.
    const limited = Object.keys(toSave).length > CONFIG.MAX_CACHE_SIZE
      ? enforceCacheSizeLimit(toSave)
      : toSave;
    memoryCache = limited; // Update in-memory cache
    setStorage(CONFIG.CACHE_KEY, limited);
    if (callback) callback();
  }

  // Keep every seen record for the full cache lifetime. A no-price entry has
  // a shorter retry interval, but must not disappear after that interval or
  // "Hide Seen" will treat the same unavailable tile as new every day.
  function cacheTTL() {
    return CONFIG.CACHE_DURATION;
  }

  function noPriceNeedsRetry(entry, now = Date.now()) {
    return Boolean(
      entry
      && entry.noPrice
      && (!entry.timestamp || now - entry.timestamp > CONFIG.NEGATIVE_CACHE_DURATION)
    );
  }

  function cleanupExpiredCache(cache) {
    const now = Date.now();
    const cleaned = {};
    for (const asin in cache) {
      const entry = cache[asin];
      if (entry && entry.timestamp && (now - entry.timestamp <= cacheTTL(entry))) {
        cleaned[asin] = entry;
      }
    }
    return cleaned;
  }

  function enforceCacheSizeLimit(cache) {
    const entries = Object.entries(cache);
    if (entries.length <= CONFIG.MAX_CACHE_SIZE) {
      return cache;
    }
    entries.sort((a, b) => {
      const entryA = a[1];
      const entryB = b[1];
      const timeA = entryA && typeof entryA === 'object' && typeof entryA.timestamp === 'number'
        ? entryA.timestamp
        : 0;
      const timeB = entryB && typeof entryB === 'object' && typeof entryB.timestamp === 'number'
        ? entryB.timestamp
        : 0;
      return timeA - timeB;
    });
    const toKeep = entries.slice(-CONFIG.MAX_CACHE_SIZE);
    return Object.fromEntries(toKeep);
  }

  function getMultipleCachedPrices(asins, callback) {
    getCache((cache) => {
      const now = Date.now();
      const results = {};
      asins.forEach(asin => {
        const entry = cache[asin];
        const hasValue = entry && entry.timestamp &&
          (entry.noPrice === true || (entry.price !== undefined && entry.price !== null));
        if (hasValue && (now - entry.timestamp) <= cacheTTL(entry)) {
          results[asin] = entry;
        } else {
          results[asin] = null;
        }
      });
      callback(results);
    });
  }

  function flushCacheUpdates(scheduleSync = true) {
    if (cacheUpdateTimeout) { clearTimeout(cacheUpdateTimeout); cacheUpdateTimeout = null; }
    firstPendingAt = 0;
    // A reload can leave only a persisted seen marker behind (no in-memory
    // pending updates). Flush anyway so the marker is restored and uploaded.
    if (pendingCacheUpdates.size === 0 && !getStorage(CONFIG.PENDING_SEEN_KEY, null)) return;

    // Re-read the latest blob from storage and fold pending updates into THAT,
    // so a concurrent tab's newly cached prices aren't clobbered. Fall back to
    // the in-memory copy only if storage is missing/unreadable — never wipe the
    // cache on a transient read failure.
    const stored = getStorage(CONFIG.CACHE_KEY, null);
    const base = (stored && typeof stored === 'object' && !Array.isArray(stored))
      ? stored
      : (memoryCache && typeof memoryCache === 'object' && !Array.isArray(memoryCache) ? memoryCache : {});
    pendingCacheUpdates.forEach((value, key) => { base[key] = value; });
    pendingCacheUpdates.clear();
    // Restore any seen markers persisted by a previous page so this upload
    // still carries them, then drop markers whose cache entry moved on.
    loadPersistedPendingSeen(base);
    // A restored marker means this device already showed the item but the
    // cloud ack never landed. Re-adopt it as a pending update so the upload
    // below still carries isSeen: true in its payload.
    pendingSeenUpdates.forEach((marker, asin) => {
      const entry = base[asin];
      if (!entry || entry.timestamp !== marker.timestamp || entry.isSeen === true) {
        pendingSeenUpdates.delete(asin);
      } else if (!pendingCacheUpdates.has(asin)) {
        pendingCacheUpdates.set(asin, { ...entry });
      }
    });
    pendingCacheUpdates.forEach((value, key) => { base[key] = value; });
    pendingCacheUpdates.clear();
    persistPendingSeen();
    setCache(base);
    if (scheduleSync) queueCacheSync();
    updatePageSyncDot();
  }

  function markItemSeen(asin) {
    const gateSeenUntilCloudAck = isSupabaseSyncConfigured()
      && Boolean(getStoredSyncSession());
    const timestamp = Date.now();
    getCache((cache) => {
      const current = cache[asin] || {};
      const currentTimestamp = typeof current.timestamp === 'number'
        && timestamp - current.timestamp <= cacheTTL(current)
        ? current.timestamp
        : timestamp;
      pendingCacheUpdates.set(asin, {
        ...current,
        isSeen: gateSeenUntilCloudAck ? false : true,
        timestamp: currentTimestamp
      });
      cacheWriteGeneration++;
      if (gateSeenUntilCloudAck) {
        pendingSeenUpdates.set(asin, {
          timestamp: currentTimestamp,
          generation: cacheWriteGeneration
        });
        pendingVisibleSyncs.set(asin, { timestamp: currentTimestamp, generation: cacheWriteGeneration });
      } else {
        pendingSeenUpdates.delete(asin);
        pendingVisibleSyncs.delete(asin);
      }
      updatePageSyncDot();
      persistPendingSeen();
      const now = Date.now();
      if (!firstPendingAt) firstPendingAt = now;
      if (cacheUpdateTimeout) clearTimeout(cacheUpdateTimeout);
      cacheUpdateTimeout = setTimeout(flushCacheUpdates, CONFIG.CACHE_FLUSH_DEBOUNCE);
    });
  }

  function setCachedPrice(asin, price, isSeen = true, extra = null) {
    const gateSeenUntilCloudAck = isSeen
      && isSupabaseSyncConfigured()
      && Boolean(getStoredSyncSession());
    const timestamp = Date.now();
    const entry = {
      price: price,
      // Do not let Hide Seen consume a local-only claim. The upload path
      // promotes this entry in its request, then confirms it after success.
      isSeen: gateSeenUntilCloudAck ? false : isSeen,
      timestamp
    };
    if (extra) {
      if (extra.priceMax != null && extra.priceMax > price) entry.priceMax = extra.priceMax;
      if (extra.isParent) entry.isParent = true;
      if (extra.isEtv) entry.isEtv = true;
      if (extra.exactEtv) entry.exactEtv = true;
      if (extra.noPrice) entry.noPrice = true;
      if (extra.approx) entry.approx = true;
    }
    // Add to pending updates
    pendingCacheUpdates.set(asin, entry);
    cacheWriteGeneration++;
    if (gateSeenUntilCloudAck) {
      pendingSeenUpdates.set(asin, { timestamp, generation: cacheWriteGeneration });
      pendingVisibleSyncs.set(asin, { timestamp, generation: cacheWriteGeneration });
    } else {
      pendingSeenUpdates.delete(asin);
      pendingVisibleSyncs.delete(asin);
    }
    persistPendingSeen();
    updatePageSyncDot();

    // Debounce the save, but force a flush once the oldest pending update has
    // waited CACHE_FLUSH_MAX_WAIT so a steady price stream can't defer it forever.
    const now = Date.now();
    if (!firstPendingAt) firstPendingAt = now;
    if (cacheUpdateTimeout) {
      clearTimeout(cacheUpdateTimeout);
      cacheUpdateTimeout = null;
    }
    if (now - firstPendingAt >= CONFIG.CACHE_FLUSH_MAX_WAIT) {
      flushCacheUpdates();
    } else {
      cacheUpdateTimeout = setTimeout(flushCacheUpdates, CONFIG.CACHE_FLUSH_DEBOUNCE);
    }
    return { timestamp, cloudPending: gateSeenUntilCloudAck };
  }

  // Price extraction
  function extractASIN(url) {
    const match = url.match(/\/dp\/([A-Z0-9]{10})/i) || url.match(/\/gp\/product\/([A-Z0-9]{10})/i);
    return match ? match[1].toUpperCase() : null;
  }

  function isValidAmazonURL(url) {
    try {
      const urlObj = new URL(url);
      return CONFIG.AMAZON_DOMAINS.some(domain => urlObj.hostname.includes(domain));
    } catch (e) {
      return false;
    }
  }

  function parsePriceText(text) {
    const match = (text || '').match(/\$?([\d,]+(?:\.\d{1,2})?)/);
    if (!match) return null;
    const price = parseFloat(match[1].replace(/,/g, ''));
    return (!isNaN(price) && price >= 0) ? price : null;
  }

  function extractStructuredPriceFromDoc(doc) {
    for (const selector of CONFIG.PRICE_METADATA_SELECTORS) {
      const element = doc.querySelector(selector);
      if (!element) continue;
      const raw = element.getAttribute('content')
        || element.getAttribute('value')
        || element.textContent;
      const price = parsePriceText(raw);
      if (price !== null) return price;
    }

    const extractOfferPrice = (offer) => {
      if (Array.isArray(offer)) {
        for (const entry of offer) {
          const price = extractOfferPrice(entry);
          if (price !== null) return price;
        }
        return null;
      }
      if (!offer || typeof offer !== 'object') return null;
      for (const key of ['price', 'lowPrice']) {
        const price = parsePriceText(String(offer[key] ?? ''));
        if (price !== null) return price;
      }
      return extractOfferPrice(offer.priceSpecification);
    };

    const extractProductPrice = (node) => {
      if (Array.isArray(node)) {
        for (const entry of node) {
          const price = extractProductPrice(entry);
          if (price !== null) return price;
        }
        return null;
      }
      if (!node || typeof node !== 'object') return null;
      const types = Array.isArray(node['@type']) ? node['@type'] : [node['@type']];
      const isProduct = types.some(type =>
        type === 'Product' || (typeof type === 'string' && type.endsWith('/Product'))
      );
      if (isProduct) {
        const price = extractOfferPrice(node.offers);
        if (price !== null) return price;
      }
      return extractProductPrice(node['@graph']);
    };

    for (const script of doc.querySelectorAll('script[type="application/ld+json"]')) {
      try {
        const price = extractProductPrice(JSON.parse(script.textContent || 'null'));
        if (price !== null) return price;
      } catch (e) {
        // Ignore unrelated or malformed structured-data blocks.
      }
    }
    return null;
  }

  function extractPriceFromDoc(doc) {
    const scopes = [];
    for (const sel of CONFIG.PRICE_SCOPE_SELECTORS) {
      const el = doc.querySelector(sel);
      if (el) scopes.push(el);
    }
    if (scopes.length === 0) scopes.push(doc);
    for (const scope of scopes) {
      for (const selector of CONFIG.PRICE_SELECTORS) {
        const element = scope.querySelector(selector);
        if (element) {
          const price = parsePriceText(element.textContent.trim());
          if (price !== null) return price;
        }
      }
    }

    const structuredPrice = extractStructuredPriceFromDoc(doc);
    if (structuredPrice !== null) return structuredPrice;

    for (const selector of CONFIG.PRICE_FALLBACK_SELECTORS) {
      const element = doc.querySelector(selector);
      if (!element) continue;
      const price = parsePriceText(element.textContent.trim());
      if (price !== null) return price;
    }
    return null;
  }

  // Which ASIN the fetched page actually shows. Amazon serves a default child
  // variant when asked for a parent ASIN, so this can differ from the requested one.
  function extractPageAsin(html, doc) {
    const m = html.match(/"currentAsin"\s*:\s*"([A-Z0-9]{10})"/i);
    if (m) return m[1].toUpperCase();
    const input = doc.querySelector('input[name="ASIN"]');
    if (input && /^[A-Z0-9]{10}$/i.test(input.value)) return input.value.toUpperCase();
    return null;
  }

  function extractPriceFromHTML(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    return { price: extractPriceFromDoc(doc), pageAsin: extractPageAsin(html, doc) };
  }

  // ---- Amazon throttle circuit breaker ----
  // When Amazon signals throttling (429/503 or a robot-check interstitial),
  // pause every Amazon-bound queue for a cooldown instead of retrying into it.
  const THROTTLE_BASE_COOLDOWN_MS = 60000;
  const THROTTLE_MAX_COOLDOWN_MS = 900000;
  const THROTTLE_REQUEUE_LIMIT = 2;
  let throttledUntil = 0;
  let throttleStrikes = 0;

  function isThrottled() {
    return Date.now() < throttledUntil;
  }

  function noteFetchSuccess() {
    throttleStrikes = 0;
    // Adaptive concurrency: after a sustained run of clean responses, allow one
    // more parallel fetch (3→4→5). Any throttle signal drops straight back to 3.
    if (dpConcurrency < DP_MAX_CONCURRENT && ++dpSuccessStreak >= 12) {
      dpSuccessStreak = 0;
      dpConcurrency++;
      pumpDpQueue(); // a slot just opened up
    }
  }

  function tripThrottle(retryAfterMs, source) {
    const cooldown = retryAfterMs
      ? Math.min(retryAfterMs, THROTTLE_MAX_COOLDOWN_MS)
      : Math.min(THROTTLE_BASE_COOLDOWN_MS * Math.pow(2, throttleStrikes), THROTTLE_MAX_COOLDOWN_MS);
    throttledUntil = Math.max(throttledUntil, Date.now() + cooldown);
    throttleStrikes++;
    dpConcurrency = DP_MIN_CONCURRENT;
    dpSuccessStreak = 0;
    console.warn(`[Vine] Amazon throttling detected (${source}) — pausing fetches for ${Math.round(cooldown / 1000)}s`);
    showThrottleIndicator(throttledUntil);
    setTimeout(() => {
      if (isThrottled()) return; // a later trip extended the cooldown; its timer resumes
      removeThrottleIndicator();
      pumpDpQueue();
    }, cooldown + 50);
  }

  function showThrottleIndicator(until) {
    let el = document.getElementById('vine-throttle-indicator');
    if (!el) {
      el = document.createElement('div');
      el.id = 'vine-throttle-indicator';
      el.style.cssText = 'position:fixed;bottom:16px;right:16px;z-index:99999;background:#b12704;color:#fff;padding:8px 12px;border-radius:6px;font-size:13px;box-shadow:0 2px 8px rgba(0,0,0,.3);';
      (document.body || document.documentElement).appendChild(el);
    }
    el.textContent = `Vine price fetches paused — Amazon throttling (resumes in ~${Math.max(1, Math.round((until - Date.now()) / 1000))}s)`;
    updatePageSyncDot();
  }

  function removeThrottleIndicator() {
    const el = document.getElementById('vine-throttle-indicator');
    if (el) el.remove();
    updatePageSyncDot();
  }

  // Robot-check/captcha interstitials are small pages (real product pages run
  // to ~1MB), often served with HTTP 200 — sniff before parsing for a price.
  function looksLikeRobotCheck(html) {
    if (!html || html.length > 100000) return false;
    return html.includes('/errors/validateCaptcha') ||
      html.includes('api-services-support@amazon.com') ||
      html.includes('Type the characters you see in this image') ||
      /<title>[^<]*(Robot Check|Bot Check|CAPTCHA)/i.test(html);
  }

  // ---- /dp/ product-page fetch queue ----
  // Product pages used to be fetched one-per-tile in parallel (30+ at once on
  // a fresh grid), which is what trips Amazon's rate limiting. Cap concurrency
  // and space completions out with jitter.
  const dpQueue = [];
  let dpActive = 0;
  const DP_MIN_CONCURRENT = 3;
  const DP_MAX_CONCURRENT = 5;
  const DP_DELAY_MIN_MS = 100;
  const DP_DELAY_MAX_MS = 300;
  // Ramped by noteFetchSuccess (3→4→5 while responses stay clean), reset to the
  // floor by tripThrottle on any throttle signal.
  let dpConcurrency = DP_MIN_CONCURRENT;
  let dpSuccessStreak = 0;

  // Serve the queue viewport-first: each time a slot frees, run the task whose
  // tile is closest to what the user is looking at (recomputed per pump, so it
  // follows scrolling). Tasks without a live tile and hidden tiles keep FIFO
  // order behind the visible ones.
  function dpQueueTakeNext() {
    if (dpQueue.length === 0) return null;
    const viewportMid = window.scrollY + window.innerHeight / 2;
    let bestIdx = 0;
    let bestScore = Infinity;
    for (let i = 0; i < dpQueue.length; i++) {
      const el = dpQueue[i].el;
      let score;
      if (!el || !el.isConnected) {
        score = 1e12 + i;
      } else {
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) {
          score = 1e9 + i; // filtered/hidden tile — fetch last
        } else {
          score = Math.abs(rect.top + window.scrollY + rect.height / 2 - viewportMid);
        }
      }
      if (score < bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    return dpQueue.splice(bestIdx, 1)[0];
  }

  function pumpDpQueue() {
    if (isThrottled()) return; // tripThrottle re-pumps after the cooldown
    while (dpActive < dpConcurrency && dpQueue.length > 0) {
      const task = dpQueueTakeNext();
      dpActive++;
      task.run(() => {
        dpActive--;
        setTimeout(pumpDpQueue, DP_DELAY_MIN_MS + Math.random() * (DP_DELAY_MAX_MS - DP_DELAY_MIN_MS));
      });
    }
  }

  function fetchPrice(url, asin, callback, retries = CONFIG.MAX_RETRIES, requeues = 0, el = null) {
    if (!isValidAmazonURL(url)) {
      callback(null);
      return;
    }
    dpQueue.push({ el, run: (done) => fetchPriceNow(url, asin, callback, retries, requeues, el, done) });
    pumpDpQueue();
  }

  function fetchPriceNow(url, asin, callback, retries, requeues, el, done) {
    // Transient failure: free the slot, back off, rejoin the queue.
    const retry = () => {
      done();
      if (retries > 0) {
        const delay = CONFIG.RETRY_BASE_DELAY * Math.pow(2, CONFIG.MAX_RETRIES - retries);
        setTimeout(() => fetchPrice(url, asin, callback, retries - 1, requeues, el), delay);
      } else {
        callback(null);
      }
    };

    // Amazon is throttling: re-enqueue (bounded) so the item retries after the
    // cooldown without counting as a failed fetch.
    const requeue = () => {
      done();
      if (requeues >= THROTTLE_REQUEUE_LIMIT) {
        callback(null);
      } else {
        fetchPrice(url, asin, callback, retries, requeues + 1, el);
      }
    };

    GM_xmlhttpRequest({
      method: 'GET',
      url,
      onload: (response) => {
        if (response.status === 404 || response.status === 410) {
          done();
          return callback(null); // gone for good — retrying can't help
        }
        if (response.status === 429 || response.status === 503) {
          tripThrottle(parseRetryAfterMs(response.responseHeaders), `HTTP ${response.status}`);
          return requeue();
        }
        if (response.status !== 200) return retry();
        if (looksLikeRobotCheck(response.responseText)) {
          tripThrottle(null, 'robot check');
          return requeue();
        }
        noteFetchSuccess();
        done();
        const { price, pageAsin } = extractPriceFromHTML(response.responseText);
        // Page loaded fine but carries no price (pre-release / unavailable):
        // retrying would just re-download the same page.
        if (price === null) return callback(null);
        // Amazon substituted a different variant (typically a parent's default
        // child) — its price is not this ASIN's price.
        if (pageAsin && asin && pageAsin !== asin.toUpperCase()) {
          return callback({ price, isCached: false, unreliable: true });
        }
        callback({ price, isCached: false });
      },
      onerror: retry
    });
  }

  // ---- Parent (multi-variant) listing prices ----
  // A parent tile's link goes to /dp/{parentAsin}, where Amazon renders the
  // default child's buybox — so the shown price can belong to a different
  // variant than Vine offers. We surface that price marked APPROXIMATE (and
  // served from cache for APPROX_PRICE_TTL); exact variant prices/ETV only come from the user opening
  // Amazon's own "See details" modal.
  //
  // WARNING — never call /vine/api/recommendations/* from this script.
  // recIds are per-render, session-bound tokens on the SAME endpoint the
  // item-request flow drives. Prefetching them (v1.43–v1.48.0) made Amazon
  // reject the user's real "Request product" with server-side 403s. That was
  // root-caused by the v1.46–v1.48 bisection (PRs #6/#8) after every DOM
  // theory failed — do not reintroduce a call to that endpoint, on-demand or
  // otherwise.
  function fetchParentPrices(parentUrl, callback, el = null) {
    fetchPrice(parentUrl, null, (data) => {
      callback(data ? { price: data.price, approx: true } : null);
    }, CONFIG.MAX_RETRIES, 0, el);
  }

  // UI helpers — called per-item on hot paths. getThresholds() handles format migration once at load.
  function getPriceColorSync(price) {
    const t = cachedThresholds || CONFIG.DEFAULT_THRESHOLDS;
    if (price >= t.GREEN_MIN) return 'green';
    if (price >= t.YELLOW_MIN) return 'yellow';
    return 'red';
  }

  // priceData: { price, priceMax?, isEtv?, exactEtv?, approx? } — priceMax renders a range
  // (multi-variant listing), approx marks a wrong-variant fallback price.
  // exactEtv means the price came from Amazon's own details modal; it always
  // wins over approx display even if a stale approx flag rides along.
  function formatPriceLabel(priceData) {
    const base = `$${priceData.price.toFixed(2)}`;
    if (priceData.priceMax != null && priceData.priceMax > priceData.price) {
      return `${base}–$${priceData.priceMax.toFixed(2)}`;
    }
    return (priceData.approx && !priceData.exactEtv) ? `~${base}` : base;
  }

  // Modal tax values arrive as text like "$24.99". Pure parser so it can be
  // unit-tested without a DOM; rejects anything without a plausible amount.
  function parseModalEtvText(text) {
    const price = parsePriceText(text);
    if (price === null || price <= 0) return null;
    return price;
  }

  function appendCacheStateIndicators(badge, isCached, isSeen) {
    if (isCached) {
      const cacheIndicator = document.createElement('span');
      cacheIndicator.className = 'vine-cache-indicator';
      cacheIndicator.textContent = '📦';
      cacheIndicator.title = 'Cached result';
      badge.appendChild(cacheIndicator);
    }

    if (isSeen) {
      const seenIndicator = document.createElement('span');
      seenIndicator.className = 'vine-seen-indicator';
      seenIndicator.textContent = '👁️';
      seenIndicator.title = 'Previously seen';
      seenIndicator.style.marginLeft = '4px';
      badge.appendChild(seenIndicator);
    }
  }

  function appendCloudPendingIndicator(badge) {
    const pendingIndicator = document.createElement('span');
    pendingIndicator.className = 'vine-pending-indicator';
    pendingIndicator.textContent = '⏳';
    pendingIndicator.title = 'Not yet saved to Cloud Sync';
    pendingIndicator.style.marginLeft = '4px';
    badge.appendChild(pendingIndicator);
  }

  function createPriceBadge(priceData, isCached, isSeen, color) {
    const label = formatPriceLabel(priceData);
    const isRange = priceData.priceMax != null && priceData.priceMax > priceData.price;

    const badge = document.createElement('div');
    badge.className = `vine-price-badge vine-price-${color}`;
    badge.setAttribute('aria-label', isRange
      ? `Product price range: ${label}`
      : `Product price: ${label}`);
    badge.setAttribute('role', 'status');
    badge.setAttribute('data-price-color', color);

    const priceText = document.createElement('span');
    priceText.className = 'vine-price-text';
    priceText.textContent = label;
    if (priceData.exactEtv) {
      priceText.title = 'Exact ETV from Vine details modal';
    } else if (priceData.isEtv) {
      priceText.title = 'ETV (estimated tax value) reported by Vine';
    } else if (priceData.approx) {
      priceText.title = 'Approximate — Amazon showed a different variant of this listing';
    }
    badge.appendChild(priceText);

    if (isRange) {
      const variantIndicator = document.createElement('span');
      variantIndicator.className = 'vine-variant-indicator';
      variantIndicator.textContent = '🔀';
      variantIndicator.title = 'Multiple variants offered — price range shown';
      badge.appendChild(variantIndicator);
    }

    appendCacheStateIndicators(badge, isCached, isSeen);

    return badge;
  }

  function createUnavailablePriceBadge(isCached, isSeen) {
    const badge = document.createElement('div');
    badge.className = 'vine-price-badge vine-price-unavailable';
    badge.setAttribute('aria-label', 'Product price unavailable');
    badge.setAttribute('role', 'status');

    const priceText = document.createElement('span');
    priceText.className = 'vine-price-text';
    priceText.textContent = 'Price unavailable';
    priceText.title = 'Amazon did not provide a reliable price; this item will be checked again later';
    badge.appendChild(priceText);
    appendCacheStateIndicators(badge, isCached, isSeen);
    return badge;
  }

  // ---- Off-DOM tile state + overlay rendering ----
  // Amazon serializes the item tile (attributes and all) into the item-request
  // flow: the request popover clones the tile, and the server 403s requests
  // built from a modified one. Proven by the v1.46–v1.47.2 bisection — with
  // zero tile writes, requests succeed 100%. So ALL per-tile script state
  // lives here (WeakMap), badges/highlights render into an overlay layer on
  // <body>, and hiding is done from our own stylesheet. Amazon's tile subtree
  // is never written to — no attributes, no classes, no styles, no children.
  const tileStates = new WeakMap();
  const tileRegistry = []; // processed tiles in processing order (page lifetime)

  function tileState(item) {
    let s = tileStates.get(item);
    if (!s) {
      s = {
        asin: null, isParent: false,
        price: null, priceMax: null, isEtv: false, exactEtv: false, approx: false,
        isCached: false, noPrice: false,
        seen: false, seenPersisted: false, wasSeenBeforeLoad: false, knownBeforeLoad: false,
        hidden: false, color: null,
        preRelease: null, title: null, kwState: null, kwRev: -1,
        processed: false, overlay: null, badge: null, highlightBox: null
      };
      tileStates.set(item, s);
    }
    return s;
  }

  function isTileProcessed(item) {
    const s = tileStates.get(item);
    return !!(s && s.processed);
  }

  let overlayRoot = null;
  function ensureOverlayRoot() {
    if (!overlayRoot || !overlayRoot.isConnected) {
      overlayRoot = document.createElement('div');
      overlayRoot.id = 'vine-overlay-root';
      document.body.appendChild(overlayRoot);
    }
    return overlayRoot;
  }

  function ensureTileOverlay(item) {
    const s = tileState(item);
    if (!s.overlay || !s.overlay.isConnected) {
      const ov = document.createElement('div');
      ov.className = 'vine-tile-overlay';
      if (s.overlay) { // carry surviving children (badge/highlight) across a re-create
        while (s.overlay.firstChild) ov.appendChild(s.overlay.firstChild);
      }
      ensureOverlayRoot().appendChild(ov);
      s.overlay = ov;
      positionTileOverlay(item);
    }
    return s.overlay;
  }

  function positionTileOverlay(item) {
    const s = tileStates.get(item);
    if (!s || !s.overlay) return;
    if (s.hidden || !item.isConnected) {
      s.overlay.style.display = 'none';
      return;
    }
    const rect = item.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      s.overlay.style.display = 'none';
      return;
    }
    s.overlay.style.display = '';
    s.overlay.style.left = `${rect.left + window.scrollX}px`;
    s.overlay.style.top = `${rect.top + window.scrollY}px`;
    s.overlay.style.width = `${rect.width}px`;
    s.overlay.style.height = `${rect.height}px`;
  }

  // Overlays live at document coordinates, so scrolling needs no work — only
  // layout changes do (resize, hide/show, sort reorder, appended pages).
  let overlaySyncQueued = false;
  function repositionAllOverlays() {
    if (overlaySyncQueued) return;
    overlaySyncQueued = true;
    requestAnimationFrame(() => {
      overlaySyncQueued = false;
      tileRegistry.forEach(positionTileOverlay);
    });
  }

  let gridResizeObserver = null;
  function watchGridLayout() {
    const root = vineItemsRoot();
    const target = root === document ? document.body : root;
    if (gridResizeObserver) gridResizeObserver.disconnect();
    if (typeof ResizeObserver === 'function') {
      gridResizeObserver = new ResizeObserver(repositionAllOverlays);
      gridResizeObserver.observe(target);
    }
    window.addEventListener('resize', repositionAllOverlays);
  }

  function attachBadgeToTile(item, badge) {
    const s = tileState(item);
    if (s.badge) s.badge.remove();
    s.badge = badge;
    ensureTileOverlay(item).appendChild(badge);
  }

  function setTileHighlight(item, on) {
    const s = tileState(item);
    if (on) {
      if (!s.highlightBox || !s.highlightBox.isConnected) {
        s.highlightBox = document.createElement('div');
        s.highlightBox.className = 'vine-tile-highlight';
        ensureTileOverlay(item).appendChild(s.highlightBox);
      }
    } else if (s.highlightBox) {
      s.highlightBox.remove();
      s.highlightBox = null;
    }
  }

  // Hide tiles from OUR stylesheet by grid position (:nth-child) — display:none
  // without writing a class/style/attribute onto Amazon's nodes. Rebuilt
  // (rAF-debounced) whenever hidden-state changes; anything that reorders or
  // restructures the grid (sort) must rebuild too, since the indexes shift.
  let hideStyleEl = null;
  let hideRebuildQueued = false;
  function scheduleHideRebuild() {
    if (hideRebuildQueued) return;
    hideRebuildQueued = true;
    requestAnimationFrame(() => {
      hideRebuildQueued = false;
      rebuildHideStyles();
    });
  }

  function rebuildHideStyles() {
    if (!hideStyleEl || !hideStyleEl.isConnected) {
      hideStyleEl = document.createElement('style');
      hideStyleEl.id = 'vine-hide-styles';
      document.head.appendChild(hideStyleEl);
    }
    const selectors = [];
    // One pass per grid instead of an indexOf scan per hidden tile, which went
    // quadratic as infinite scroll grew the page.
    const positionsByParent = new Map();
    const childPosition = (parent, item) => {
      let positions = positionsByParent.get(parent);
      if (!positions) {
        positions = new Map();
        const children = parent.children;
        for (let i = 0; i < children.length; i++) positions.set(children[i], i + 1);
        positionsByParent.set(parent, positions);
      }
      return positions.get(item);
    };
    tileRegistry.forEach((item) => {
      const s = tileStates.get(item);
      if (!s || !s.hidden || !item.isConnected) return;
      const parent = item.parentElement;
      // Known grids only — never fall back to touching the tile itself.
      if (!parent || !parent.matches('.vvp-items-grid, #vvp-items-grid')) return;
      const idx = childPosition(parent, item);
      if (!idx) return;
      selectors.push(`:is(.vvp-items-grid, #vvp-items-grid) > :nth-child(${idx})`);
    });
    hideStyleEl.textContent = selectors.length
      ? `${selectors.join(',\n')} { display: none !important; }`
      : '';
    repositionAllOverlays();
  }

  // Pre-release detection drives the "auto mark as seen" path when price fetch fails.
  // Memoized in tile state because the full text-normalization scan is expensive.
  function isPreReleaseItem(item) {
    const s = tileState(item);
    if (s.preRelease === null) s.preRelease = computePreReleaseItem(item);
    return s.preRelease;
  }

  function computePreReleaseItem(item) {
    const htmlContent = item.innerHTML || '';
    if (htmlContent.includes('data-is-pre-release="true"') || htmlContent.includes('vvp-badge-prerelease')) {
      return true;
    }
    if (item.querySelector('input[data-is-pre-release="true"]')) return true;
    if (item.classList.contains('vvp-badge-prerelease') || item.querySelector('.vvp-badge-prerelease')) {
      return true;
    }

    // Normalized text match handles "Pre-Release", "Pre - Release", "Pre Release", etc.
    const normalizedText = (item.textContent || '').toLowerCase().replace(/[\W_]+/g, '');
    if (/prerelease|availableforpreorder|preorder|presale|willbereleasedon/.test(normalizedText)) {
      return true;
    }

    for (const img of item.querySelectorAll('img')) {
      const alt = (img.alt || '').toLowerCase().replace(/[\W_]+/g, '');
      const title = (img.title || '').toLowerCase().replace(/[\W_]+/g, '');
      if (alt.includes('prerelease') || title.includes('prerelease')) return true;
    }

    for (const badge of item.querySelectorAll('.a-badge-text')) {
      const label = (badge.textContent || '').toLowerCase().replace(/[\W_]+/g, '');
      if (label.includes('prerelease')) return true;
    }

    return false;
  }

  // ---- Tile title + keyword lists + external price-check links ----

  function getTileTitle(item) {
    const s = tileState(item);
    if (s.title !== null) return s.title;
    // .a-truncate-full holds the un-ellipsized title (visually hidden)
    const fullTitle = item.querySelector('.vvp-item-product-title-container .a-truncate-full');
    let title = fullTitle ? fullTitle.textContent.trim() : '';
    if (!title) {
      const link = item.querySelector('a[href*="/dp/"]');
      title = link ? link.textContent.trim() : '';
    }
    if (!title) {
      const img = item.querySelector('img[alt]');
      title = img ? img.alt.trim() : '';
    }
    s.title = title;
    return title;
  }

  // Keyword lists: 'block' hides tiles, 'highlight' outlines them. Loaded once,
  // matched synchronously (applyColorFilter is already two callbacks deep), and
  // memoized per tile against a revision counter so edits invalidate cleanly.
  let cachedKeywordLists = null;
  let keywordListsRevision = 0;

  function getKeywordListsSync() {
    if (cachedKeywordLists === null) {
      const stored = getStorage(CONFIG.KEYWORD_LISTS_KEY, {});
      cachedKeywordLists = {
        highlight: Array.isArray(stored && stored.highlight) ? stored.highlight : [],
        block: Array.isArray(stored && stored.block) ? stored.block : []
      };
    }
    return cachedKeywordLists;
  }

  function setKeywordLists(lists) {
    cachedKeywordLists = lists;
    keywordListsRevision++;
    setStorage(CONFIG.KEYWORD_LISTS_KEY, lists);
    setStorage(CONFIG.KEYWORD_LISTS_TIMESTAMP_KEY, Date.now());
  }

  function getKeywordStateSync(item) {
    const s = tileState(item);
    if (s.kwRev === keywordListsRevision && s.kwState) {
      return s.kwState;
    }
    const lists = getKeywordListsSync();
    let state = 'none';
    if (lists.block.length || lists.highlight.length) {
      const title = getTileTitle(item).toLowerCase();
      if (lists.block.some(kw => kw && title.includes(kw.toLowerCase()))) {
        state = 'block'; // block wins over highlight
      } else if (lists.highlight.some(kw => kw && title.includes(kw.toLowerCase()))) {
        state = 'highlight';
      }
    }
    s.kwState = state;
    s.kwRev = keywordListsRevision;
    return state;
  }

  // Keepa's URL scheme uses a numeric marketplace id, not the domain.
  const KEEPA_DOMAIN_IDS = {
    'amazon.com': 1, 'amazon.co.uk': 2, 'amazon.de': 3, 'amazon.fr': 4,
    'amazon.co.jp': 5, 'amazon.ca': 6, 'amazon.it': 8, 'amazon.es': 9,
    'amazon.in': 10, 'amazon.com.au': 11
  };

  function keepaDomainId() {
    const host = location.hostname;
    for (const [domain, id] of Object.entries(KEEPA_DOMAIN_IDS)) {
      if (host.endsWith(domain)) return id;
    }
    return 1;
  }

  let externalLinksEnabled = true;
  let externalLinksLoaded = false;

  function getExternalLinksEnabled() {
    if (!externalLinksLoaded) {
      externalLinksLoaded = true;
      externalLinksEnabled = getStorage(CONFIG.EXTERNAL_LINKS_KEY, true);
    }
    return externalLinksEnabled;
  }

  function attachExternalLinks(badge, asin, title) {
    if (!getExternalLinksEnabled()) return;
    const row = document.createElement('span');
    row.className = 'vine-ext-links';
    const links = [
      { label: 'K', tip: 'Price history on Keepa', url: `https://keepa.com/#!product/${keepaDomainId()}-${asin}` },
      { label: 'C', tip: 'Price history on CamelCamelCamel', url: `https://camelcamelcamel.com/product/${asin}` },
      { label: 'G', tip: 'Search Google for this product', url: `https://www.google.com/search?q=${encodeURIComponent(title || asin)}` }
    ];
    links.forEach(({ label, tip, url }) => {
      const a = document.createElement('a');
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = label;
      a.title = tip;
      a.className = 'vine-ext-link';
      // keep tile click handlers out of it, but let the link itself navigate
      a.addEventListener('click', (e) => e.stopPropagation());
      row.appendChild(a);
    });
    badge.appendChild(row);
  }

  // Apply color filter to an item.
  // NOTE: we intentionally don't flip state.seen to true when a not-seen item is shown,
  // otherwise toggling "Hide Seen" back on would make it vanish mid-session. The cache is bumped
  // to seen=true once, for the next session — guarded by state.seenPersisted so we don't re-write
  // the cache every time the filter re-applies.
  function applyColorFilter(item, color) {
    getColorFilter((filter) => {
      getHideCached((shouldHideCached) => {
        const s = tileState(item);
        s.color = color;
        const isSeen = s.seen === true;
        const colorAllowed = filter[color];
        const kwState = getKeywordStateSync(item);
        setTileHighlight(item, kwState === 'highlight');
        const shouldShow = colorAllowed && !(isSeen && shouldHideCached) && kwState !== 'block';

        if (shouldShow) {
          s.hidden = false;

          // Approx (wrong-variant) tiles are excluded here — this write doesn't
          // tag the entry as approx, and doing so would let a stale/possibly-wrong
          // price get served directly on a future load. Their isSeen is instead
          // persisted (with the approx tag) at fetch time in processBatch.
          if (!isSeen && !s.seenPersisted && !s.approx) {
            const asin = s.asin;
            const price = s.price;
            if (asin && typeof price === 'number' && !isNaN(price)) {
              // carry the variant metadata through, or this rewrite would strip
              // isParent and force a refetch of parent items on every load
              setCachedPrice(asin, price, true, {
                priceMax: s.priceMax != null ? s.priceMax : null,
                isParent: s.isParent,
                isEtv: s.isEtv,
                exactEtv: s.exactEtv || undefined
              });
              s.seenPersisted = true;
            }
          }
        } else {
          s.hidden = true;
        }

        scheduleHideRebuild();
        updatePageSyncDot();
        checkAndAutoAdvance();
      });
    });
  }

  function applyUnavailableFilter(item) {
    getHideCached((shouldHideCached) => {
      const s = tileState(item);
      const kwState = getKeywordStateSync(item);
      setTileHighlight(item, kwState === 'highlight');
      s.hidden = isPreReleaseItem(item)
        || (s.seen && shouldHideCached)
        || kwState === 'block';
      scheduleHideRebuild();
      updatePageSyncDot();
      checkAndAutoAdvance();
    });
  }

  // Processing
  const activeFetches = new Map();

  function flushCacheWhenFetchesIdle() {
    if (activeFetches.size === 0 && pendingCacheUpdates.size > 0) flushCacheUpdates();
    updatePageSyncDot();
  }

  function processBatch(items, isInitialLoad = false) {
    if (items.length === 0) return;

    const itemData = items.map(item => {
      // The "See details" button input is authoritative: it carries the offer's
      // ASIN, whether it's a variation parent, and the recommendation id the
      // Vine API needs. The dp-link is the fallback for layout changes.
      const detailsInput = item.querySelector('.vvp-details-btn input, input[data-recommendation-id]');
      const link = item.querySelector('a[href*="/dp/"]');
      const inputAsin = detailsInput && detailsInput.dataset.asin;
      const asin = (inputAsin && /^[A-Z0-9]{10}$/i.test(inputAsin))
        ? inputAsin.toUpperCase()
        : (link ? extractASIN(link.href) : null);
      if (!asin) return null;
      let origin = location.origin;
      if (link) {
        try { origin = new URL(link.href, location.href).origin; } catch (e) { /* keep location.origin */ }
      }
      // Track ASIN/variant info immediately — off-DOM, never on Amazon's tile
      const s = tileState(item);
      s.asin = asin;
      s.isParent = !!(detailsInput && detailsInput.dataset.isParentAsin === 'true');
      return {
        item,
        asin,
        url: link ? link.href : `${origin}/dp/${asin}`,
        isParent: !!(detailsInput && detailsInput.dataset.isParentAsin === 'true')
      };
    }).filter(data => data && data.asin);

    if (itemData.length === 0) return;

    itemData.forEach(({ item }) => {
      const s = tileState(item);
      if (!s.processed) {
        s.processed = true;
        tileRegistry.push(item);
      }
    });

    const asins = itemData.map(data => data.asin);
    getMultipleCachedPrices(asins, (cachedResults) => {
      getHideCached((shouldHide) => {
        const uncachedItems = [];

        itemData.forEach(({ item, asin, url, isParent }) => {
          const cached = cachedResults[asin];
          tileState(item).knownBeforeLoad = !!cached;
          // Entries cached before parent detection existed hold the parent
          // page's default-child price (the wrong product) — refetch them.
          const staleParentEntry = isParent && cached && !cached.isParent;
          // Approx (parent/wrong-variant) prices are served from cache while
          // fresh — since the rec-API removal every multi-variant tile is
          // approx, so refetching them all on every page load was most of the
          // fetch traffic. Stale ones refetch (their isSeen still carries over,
          // and the entry itself keeps the full cache TTL for that purpose).
          const staleApproxEntry = !!(
            cached
            && cached.approx === true
            && cached.exactEtv !== true
            && !(typeof cached.timestamp === 'number'
              && Date.now() - cached.timestamp <= CONFIG.APPROX_PRICE_TTL)
          );
          const staleNoPriceEntry = noPriceNeedsRetry(cached);
          if (cached && !staleParentEntry && !staleApproxEntry && cached.price !== undefined && cached.price !== null) {
            const s = tileState(item);
            s.isCached = true;
            s.price = cached.price;
            if (cached.priceMax != null) s.priceMax = cached.priceMax;
            s.isEtv = !!cached.isEtv;
            s.exactEtv = cached.exactEtv === true;
            s.approx = cached.approx === true && !s.exactEtv;
            // Default to true for legacy cache entries without isSeen property
            const isSeen = cached.isSeen !== undefined ? cached.isSeen : true;
            s.wasSeenBeforeLoad = !!isSeen;
            s.seen = !!isSeen;

            const color = getPriceColorSync(cached.price);
            const badge = createPriceBadge(
              { price: cached.price, priceMax: cached.priceMax, isEtv: cached.isEtv, exactEtv: cached.exactEtv === true, approx: cached.approx === true && cached.exactEtv !== true },
              true, isSeen, color
            );
            attachExternalLinks(badge, asin, getTileTitle(item));
            attachBadgeToTile(item, badge);
            applyColorFilter(item, color);
          } else if (
            cached
            && !staleParentEntry
            && !staleApproxEntry
            && cached.noPrice
            && !staleNoPriceEntry
          ) {
            // A recent no-price result is still a real cached/seen item. Show
            // that state instead of silently making the tile look uncached.
            const s = tileState(item);
            s.isCached = true;
            s.noPrice = true;
            s.wasSeenBeforeLoad = true;
            s.seen = true;
            const badge = createUnavailablePriceBadge(true, true);
            attachExternalLinks(badge, asin, getTileTitle(item));
            attachBadgeToTile(item, badge);
            applyUnavailableFilter(item);
          } else {
            // Keep the seen state while refreshing an approximate, legacy
            // parent, or expired no-price result.
            const priorIsSeen = Boolean(
              cached
              && (cached.isSeen === true || cached.noPrice || ((staleApproxEntry || staleParentEntry) && cached.isSeen))
            );
            if (priorIsSeen) {
              const s = tileState(item);
              s.wasSeenBeforeLoad = priorIsSeen;
              s.seen = true;
              s.noPrice = Boolean(cached && cached.noPrice);
              if (s.noPrice) {
                s.isCached = true;
                const badge = createUnavailablePriceBadge(true, true);
                attachExternalLinks(badge, asin, getTileTitle(item));
                attachBadgeToTile(item, badge);
                applyUnavailableFilter(item);
              } else {
                s.hidden = shouldHide;
                scheduleHideRebuild();
              }
            }
            uncachedItems.push({ item, asin, url, isParent, priorIsSeen });
          }
        });

        uncachedItems.forEach(({ item, asin, url, isParent, priorIsSeen }) => {
          if (!priorIsSeen) markItemSeen(asin);
          const fetchId = `${asin}-${Date.now()}`;
          activeFetches.set(asin, fetchId);

          const handleResult = (priceData) => {
            if (activeFetches.get(asin) !== fetchId) return;
            activeFetches.delete(asin);
            if (priceData) {
              const color = getPriceColorSync(priceData.price);
              const s = tileState(item);

              // Store price (lowest of a range) — filters/sort key off this
              s.isCached = false;
              s.noPrice = false;
              s.price = priceData.price;
              if (priceData.priceMax != null) s.priceMax = priceData.priceMax;
              if (priceData.isEtv) s.isEtv = true;
              if (priceData.approx) s.approx = true;

              // Calculate visibility (isSeen) based on filters
              s.wasSeenBeforeLoad = priorIsSeen;
              getColorFilter((filter) => {
                const isVisible = filter[color];

                // Always persist isSeen so "Hide Seen" keeps working across
                // reloads. Approx (wrong-variant) prices are tagged so the
                // read path above never trusts the cached price itself —
                // only the isSeen flag is reused; the price is refetched
                // fresh every time.
                const cacheWrite = setCachedPrice(asin, priceData.price, priorIsSeen || isVisible, {
                  priceMax: priceData.priceMax,
                  isParent,
                  isEtv: priceData.isEtv,
                  approx: priceData.approx || undefined
                });

                // Show the price right away. On connected devices the badge
                // carries a pending marker until the cloud-backed cache write
                // is acknowledged; only then does it gain the cached marker
                // that signals the item is safe to leave behind.
                const renderPrice = (cloudPending) => {
                  s.isCached = !cloudPending;
                  // Keep a newly fetched item visible for this session. Its
                  // confirmed cache entry is seen, so the next session can hide it.
                  s.seen = priorIsSeen;
                  s.seenPersisted = true;
                  const badge = createPriceBadge(priceData, !cloudPending, priorIsSeen, color);
                  if (cloudPending) appendCloudPendingIndicator(badge);
                  attachExternalLinks(badge, asin, getTileTitle(item));
                  attachBadgeToTile(item, badge);
                };
                renderPrice(cacheWrite.cloudPending);
                if (cacheWrite.cloudPending) {
                  pendingCacheConfirmations.set(asin, {
                    timestamp: cacheWrite.timestamp,
                    onConfirmed: () => {
                      renderPrice(false);
                      // Auto-advance waits on pending confirmations.
                      checkAndAutoAdvance();
                    }
                  });
                }
                applyColorFilter(item, color);
                updatePageSyncDot();
                scheduleSortRefresh();
              });
            } else {
              // Genuine no-price result (not a throttle abort): remember it so
              // this item doesn't re-fetch on every page load.
              if (!isThrottled()) {
                // Persist as seen for the full cache lifetime, but retry the
                // price lookup after NEGATIVE_CACHE_DURATION.
                setCachedPrice(asin, null, true, { noPrice: true, isParent });
                const s = tileState(item);
                s.noPrice = true;
                s.seen = !!priorIsSeen;
                const badge = createUnavailablePriceBadge(false, priorIsSeen);
                attachExternalLinks(badge, asin, getTileTitle(item));
                attachBadgeToTile(item, badge);
                applyUnavailableFilter(item);
                updatePageSyncDot();
              } else if (isPreReleaseItem(item)) {
                applyColorFilter(item, 'gray');
              }
            }
            flushCacheWhenFetchesIdle();
          };

          if (isParent) {
            fetchParentPrices(url, handleResult, item);
          } else {
            fetchPrice(url, asin, (data) => {
              if (data && data.unreliable) {
                handleResult({ price: data.price, approx: true });
              } else {
                handleResult(data);
              }
            }, CONFIG.MAX_RETRIES, 0, item);
          }
        });

        // Check if all items are hidden and auto-advance if enabled
        checkAndAutoAdvance();

        // Cached items got their badges synchronously above
        scheduleSortRefresh();
      });
    });
  }

  // A hidden tile is safe to auto-advance past when the user has already had
  // the chance to see it: either it was seen before this load, or it was
  // already cached before this load and is hidden by a color or keyword
  // filter. Filtered tiles are deliberately never marked seen, so requiring
  // "seen" alone made any page holding one block auto-advance forever.
  function isTileAdvanceSafe(s) {
    return !!(s && s.hidden === true && (s.wasSeenBeforeLoad === true || s.knownBeforeLoad === true));
  }

  // Consecutive auto-advances are counted per tab so a long run of all-seen
  // pages pauses instead of paging through the whole catalog unattended.
  const AUTO_ADVANCE_STREAK_KEY = 'vine_auto_advance_streak';
  let autoAdvanceNavigating = false;
  let autoAdvancePaused = false;

  function readAutoAdvanceStreak() {
    try {
      const stored = JSON.parse(sessionStorage.getItem(AUTO_ADVANCE_STREAK_KEY) || 'null');
      if (!stored || typeof stored.count !== 'number' || typeof stored.at !== 'number') return 0;
      return Date.now() - stored.at <= CONFIG.AUTO_ADVANCE_STREAK_TTL ? stored.count : 0;
    } catch (e) {
      return 0;
    }
  }

  function writeAutoAdvanceStreak(count) {
    try {
      if (count > 0) {
        sessionStorage.setItem(AUTO_ADVANCE_STREAK_KEY, JSON.stringify({ count, at: Date.now() }));
      } else {
        sessionStorage.removeItem(AUTO_ADVANCE_STREAK_KEY);
      }
    } catch (e) { /* storage unavailable — pacing still applies per page */ }
  }

  // Going Back to an all-seen page would otherwise auto-advance straight off
  // it again, making earlier pages unreachable.
  function isBackForwardNavigation() {
    try {
      if (typeof performance === 'undefined' || typeof performance.getEntriesByType !== 'function') return false;
      const entry = performance.getEntriesByType('navigation')[0];
      return !!(entry && entry.type === 'back_forward');
    } catch (e) {
      return false;
    }
  }

  function showAutoAdvancePausedNotice(pages) {
    if (document.getElementById('vine-auto-advance-notice')) return;
    const el = document.createElement('div');
    el.id = 'vine-auto-advance-notice';
    el.setAttribute('role', 'status');
    el.style.cssText = 'position:fixed;bottom:16px;left:16px;z-index:99999;background:#232f3e;color:#fff;padding:8px 12px;border-radius:6px;font-size:13px;box-shadow:0 2px 8px rgba(0,0,0,.3);';
    el.textContent = `Auto-advance paused after ${pages} pages — press → or click Next to continue`;
    (document.body || document.documentElement).appendChild(el);
  }

  // Check if all items are hidden and auto-advance to next page (Debounced)
  function checkAndAutoAdvance() {
    if (autoAdvanceCheckTimeout) {
      clearTimeout(autoAdvanceCheckTimeout);
    }

    autoAdvanceCheckTimeout = setTimeout(() => {
      // Synchronous read: don't do any DOM work if auto-advance is disabled.
      if (!autoAdvanceLoaded) {
        getAutoAdvance(() => checkAndAutoAdvance());
        return;
      }
      if (!autoAdvance) return;
      if (autoAdvanceNavigating || autoAdvancePaused) return;
      if (isBackForwardNavigation()) return;
      // Infinite scroll subsumes auto-advance: it keeps loading pages inline
      // while everything is hidden (see continueInfiniteScrollIfNeeded).
      if (getInfiniteScroll()) return;

      const allItems = findVineItems();
      if (allItems.length === 0) return;

      // Do not advance while fresh prices or cloud confirmations are pending.
      const workPending = () => activeFetches.size > 0 || pendingCacheConfirmations.size > 0;
      if (workPending()) return;

      const everyTileSkippable = () => {
        const items = findVineItems();
        return items.length > 0 && items.every(item => isTileAdvanceSafe(tileStates.get(item)));
      };
      const allHidden = everyTileSkippable();
      if (!allHidden) {
        // This page has something to look at, so the unattended run is over.
        writeAutoAdvanceStreak(0);
        return;
      }

      // Never navigate away from under an open Vine Tools dialog.
      if (settingsModal) return;

      const nextButton = findPageLink(CONFIG.NEXT_PAGE_SELECTORS);
      if (!nextButton || nextButton.parentElement.classList.contains('a-disabled')) {
        console.log('All items hidden but no next page available');
        return;
      }

      const streak = readAutoAdvanceStreak();
      if (streak >= CONFIG.AUTO_ADVANCE_MAX_STREAK) {
        autoAdvancePaused = true;
        writeAutoAdvanceStreak(0);
        showAutoAdvancePausedNotice(streak);
        console.log(`[Vine] Auto-advance paused after ${streak} consecutive pages`);
        return;
      }

      autoAdvanceNavigating = true;
      const dwell = autoAdvanceDwellMs(getAutoAdvanceDelaySeconds());
      setTimeout(() => {
        // The page can change during the dwell (a filter toggle, the
        // setting being switched off, Vine Tools opening) — check again.
        if (settingsModal || !autoAdvance || getInfiniteScroll() || !nextButton.isConnected
          || workPending() || !everyTileSkippable()) {
          autoAdvanceNavigating = false;
          return;
        }
        writeAutoAdvanceStreak(streak + 1);
        console.log('All items hidden, auto-advancing to next page...');
        nextButton.click();
      }, dwell);
    }, 1000);
  }

  // Scope every tile lookup to the items grid. Amazon clones a tile (with its
  // `data-recommendation-id`) into the request/order popover it appends to
  // <body>; a document-wide query would match that clone and inject our badge
  // into Amazon's order DOM, breaking the submit selector. The grid never
  // contains the popover, so scoping to it excludes the clone regardless of
  // the popover's class. Falls back to document-wide on Vine layouts that
  // have no grid (which also never render the request popover).
  function vineItemsRoot() {
    return document.querySelector('.vvp-items-grid, #vvp-items-grid') || document;
  }

  function findVineItems() {
    const root = vineItemsRoot();
    for (const selector of CONFIG.VINE_ITEM_SELECTORS) {
      const found = root.querySelectorAll(selector);
      if (found.length > 0) return Array.from(found);
    }
    return [];
  }

  function findPageLink(selectors) {
    return findFirstMatch(document, selectors);
  }

  // ---- Sort tiles by price ----
  let sortOrder = null; // 'none' | 'asc' | 'desc'
  let sortRefreshTimeout = null;

  function getSortOrder() {
    if (sortOrder === null) sortOrder = getStorage(CONFIG.SORT_ORDER_KEY, 'none');
    return sortOrder;
  }

  function sortVineTiles() {
    const order = getSortOrder();
    if (order !== 'asc' && order !== 'desc') return;
    const items = findVineItems();
    if (items.length < 2) return;
    const parent = items[0].parentElement;
    if (!parent) return;

    const sorted = [...items].sort((a, b) => {
      const sa = tileStates.get(a);
      const sb = tileStates.get(b);
      const pa = sa && typeof sa.price === 'number' ? sa.price : NaN;
      const pb = sb && typeof sb.price === 'number' ? sb.price : NaN;
      const va = isNaN(pa) ? Infinity : pa; // unpriced tiles sink to the end
      const vb = isNaN(pb) ? Infinity : pb;
      if (va === vb) return 0;
      if (va === Infinity) return 1;
      if (vb === Infinity) return -1;
      return order === 'asc' ? va - vb : vb - va;
    });

    // appendChild moves nodes (Amazon's tiles are untouched — just reordered).
    sorted.forEach(item => parent.appendChild(item));

    // Reorder shifts :nth-child indexes and tile positions — resync both.
    scheduleHideRebuild();
  }

  // Debounced re-sort: prices arrive async, so the page settles into order
  // shortly after fetches complete instead of thrashing per item.
  function scheduleSortRefresh() {
    if (getSortOrder() === 'none') return;
    if (sortRefreshTimeout) clearTimeout(sortRefreshTimeout);
    sortRefreshTimeout = setTimeout(sortVineTiles, 500);
  }

  // ---- Infinite scroll ----
  let infiniteScroll = false;
  let infiniteScrollLoaded = false;
  let infiniteScrollObserver = null;
  let infiniteSentinel = null;
  let nextPageHref = null;
  let isLoadingNextPage = false;
  let lastInfiniteLoadAt = 0;
  let loadsSinceScroll = 0;
  const INFINITE_LOAD_COOLDOWN = 1000;
  const INFINITE_MAX_CHAIN = 5; // pages loaded without a user scroll (filters can hide everything)
  const INFINITE_ROOT_MARGIN_PX = 800;
  let infiniteGrid = null;
  let infiniteContinueTimer = null;
  let infiniteThrottledLoads = 0; // consecutive loads Amazon throttled
  const INFINITE_MAX_THROTTLED_LOADS = 3;
  // The chain cap must only reset for the user. Hiding tiles, sort reorders
  // and scroll anchoring all fire `scroll` events too, and now that all-hidden
  // pages chain on their own, counting those would let the script page through
  // the catalog unattended. A scroll counts only alongside recent real input.
  const INFINITE_USER_INPUT_WINDOW_MS = 1500;
  const INFINITE_INPUT_EVENTS = ['wheel', 'touchstart', 'touchmove', 'keydown'];
  let lastInfiniteUserInputAt = 0;
  let infinitePointerHeld = false; // scrollbar drags produce no wheel/touch/key events
  const noteInfiniteUserInput = () => { lastInfiniteUserInputAt = Date.now(); };
  const onInfinitePointerDown = () => { infinitePointerHeld = true; noteInfiniteUserInput(); };
  const onInfinitePointerUp = () => { infinitePointerHeld = false; noteInfiniteUserInput(); };
  const isInfiniteUserScrolling = () =>
    infinitePointerHeld || Date.now() - lastInfiniteUserInputAt <= INFINITE_USER_INPUT_WINDOW_MS;
  const onInfiniteUserScroll = () => {
    if (isInfiniteUserScrolling()) loadsSinceScroll = 0;
  };

  function getInfiniteScroll() {
    if (!infiniteScrollLoaded) {
      infiniteScrollLoaded = true;
      infiniteScroll = getStorage(CONFIG.INFINITE_SCROLL_KEY, false);
    }
    return infiniteScroll;
  }

  function setupInfiniteScroll() {
    if (!getInfiniteScroll() || infiniteScrollObserver) return;
    const items = findVineItems();
    const grid = items.length
      ? items[0].parentElement
      : document.querySelector('.vvp-items-grid, #vvp-items-grid');
    if (!grid) return;

    const nextLink = findPageLink(CONFIG.NEXT_PAGE_SELECTORS);
    nextPageHref = (nextLink && !nextLink.parentElement.classList.contains('a-disabled'))
      ? nextLink.href
      : null;
    if (!nextPageHref) return;

    // A previous teardown may have left an end-message sentinel in the DOM.
    const staleSentinel = document.getElementById('vine-infinite-sentinel');
    if (staleSentinel) staleSentinel.remove();

    infiniteSentinel = document.createElement('div');
    infiniteSentinel.id = 'vine-infinite-sentinel';
    grid.parentElement.insertBefore(infiniteSentinel, grid.nextSibling);
    infiniteGrid = grid;

    window.addEventListener('scroll', onInfiniteUserScroll, { passive: true });
    INFINITE_INPUT_EVENTS.forEach(type =>
      window.addEventListener(type, noteInfiniteUserInput, { passive: true, capture: true }));
    window.addEventListener('pointerdown', onInfinitePointerDown, { passive: true, capture: true });
    window.addEventListener('pointerup', onInfinitePointerUp, { passive: true, capture: true });
    window.addEventListener('pointercancel', onInfinitePointerUp, { passive: true, capture: true });

    infiniteScrollObserver = new IntersectionObserver((entries) => {
      if (entries.some(e => e.isIntersecting)) loadNextPageInline(grid);
    }, { rootMargin: `${INFINITE_ROOT_MARGIN_PX}px` });
    infiniteScrollObserver.observe(infiniteSentinel);
  }

  // The IntersectionObserver only fires when the sentinel's intersection
  // CHANGES. When an appended page is entirely hidden (or a load fails, or a
  // trigger lands inside the cooldown) the sentinel never leaves view, so the
  // observer stays silent and scrolling would stall. This re-checks by hand.
  function scheduleInfiniteContinue(delayMs) {
    if (infiniteContinueTimer) clearTimeout(infiniteContinueTimer);
    infiniteContinueTimer = setTimeout(() => {
      infiniteContinueTimer = null;
      continueInfiniteScrollIfNeeded();
    }, Math.max(0, delayMs));
  }

  function continueInfiniteScrollIfNeeded() {
    if (!infiniteScrollObserver || !infiniteSentinel || !infiniteGrid || !nextPageHref) return;
    if (isLoadingNextPage) return; // its completion schedules the next check
    if (isThrottled()) {
      scheduleInfiniteContinue(throttledUntil - Date.now() + 100);
      return;
    }
    const rect = infiniteSentinel.getBoundingClientRect();
    if (rect.top > window.innerHeight + INFINITE_ROOT_MARGIN_PX) return; // the observer covers real scrolling
    loadNextPageInline(infiniteGrid);
  }

  function clearInfiniteLoadMore() {
    const button = document.getElementById('vine-infinite-load-more');
    if (!button) return;
    button.remove();
    if (infiniteSentinel) {
      infiniteSentinel.style.removeProperty('text-align');
      infiniteSentinel.style.removeProperty('padding');
    }
  }

  // At the no-scroll chain cap the sentinel used to go silent; offer a manual
  // way forward instead.
  function showInfiniteLoadMore() {
    if (!infiniteSentinel || document.getElementById('vine-infinite-load-more')) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'vine-infinite-load-more';
    button.className = 'vine-btn-secondary';
    button.textContent = 'Load more results';
    button.addEventListener('click', () => {
      loadsSinceScroll = 0;
      lastInfiniteLoadAt = 0;
      clearInfiniteLoadMore();
      if (infiniteGrid) loadNextPageInline(infiniteGrid);
    });
    infiniteSentinel.style.textAlign = 'center';
    infiniteSentinel.style.padding = '16px 0';
    infiniteSentinel.appendChild(button);
  }

  function teardownInfiniteScroll(endMessage) {
    window.removeEventListener('scroll', onInfiniteUserScroll);
    INFINITE_INPUT_EVENTS.forEach(type =>
      window.removeEventListener(type, noteInfiniteUserInput, { capture: true }));
    window.removeEventListener('pointerdown', onInfinitePointerDown, { capture: true });
    window.removeEventListener('pointerup', onInfinitePointerUp, { capture: true });
    window.removeEventListener('pointercancel', onInfinitePointerUp, { capture: true });
    infinitePointerHeld = false;
    if (infiniteContinueTimer) {
      clearTimeout(infiniteContinueTimer);
      infiniteContinueTimer = null;
    }
    clearInfiniteLoadMore();
    if (infiniteScrollObserver) {
      infiniteScrollObserver.disconnect();
      infiniteScrollObserver = null;
    }
    if (infiniteSentinel) {
      if (endMessage) {
        infiniteSentinel.textContent = endMessage;
        infiniteSentinel.className = 'vine-infinite-end';
      } else {
        infiniteSentinel.remove();
        infiniteSentinel = null;
      }
    }
  }

  async function loadNextPageInline(grid) {
    if (isLoadingNextPage || !nextPageHref) return;
    if (isThrottled()) {
      scheduleInfiniteContinue(throttledUntil - Date.now() + 100);
      return;
    }
    const now = Date.now();
    if (now - lastInfiniteLoadAt < INFINITE_LOAD_COOLDOWN) {
      scheduleInfiniteContinue(INFINITE_LOAD_COOLDOWN - (now - lastInfiniteLoadAt) + 50);
      return;
    }
    if (loadsSinceScroll >= INFINITE_MAX_CHAIN) {
      showInfiniteLoadMore(); // or a real scroll, which resets the chain
      return;
    }
    clearInfiniteLoadMore();
    isLoadingNextPage = true;
    lastInfiniteLoadAt = now;
    loadsSinceScroll++;
    const fetchedUrl = nextPageHref;

    try {
      const res = await gmFetch({ url: fetchedUrl });
      // Robot-check interstitials arrive as HTTP 200 with no tiles and no
      // pagination, which would otherwise read as the last page.
      if (looksLikeRobotCheck(res.responseText)) {
        const robotCheck = new Error('Amazon returned a robot check');
        robotCheck.throttled = true;
        throw robotCheck;
      }
      const doc = new DOMParser().parseFromString(res.responseText, 'text/html');
      const fetchedPagination = doc.querySelector('.a-pagination');

      // Look for tiles inside the fetched page's item grid only. The fallback
      // tile selectors are generic Amazon markup, so a sign-in or error page
      // could otherwise "match" and be appended as tiles. A page without the
      // grid is a failed load, not the end of results. Document-wide lookup is
      // kept only for Vine layouts whose live page has no grid either.
      const gridSelector = '.vvp-items-grid, #vvp-items-grid';
      const fetchedGrid = doc.querySelector(gridSelector);
      if (!fetchedGrid && document.querySelector(gridSelector)) {
        throw new Error('Next page did not contain a Vine item grid');
      }
      const tileRoot = fetchedGrid || doc;
      let newTiles = [];
      for (const selector of CONFIG.VINE_ITEM_SELECTORS) {
        const found = tileRoot.querySelectorAll(selector);
        if (found.length > 0) { newTiles = Array.from(found); break; }
      }
      if (newTiles.length === 0 && !fetchedGrid && !fetchedPagination) {
        throw new Error('Next page did not contain Vine items or pagination');
      }

      // Vine reshuffles items between pages — skip tiles already on the page.
      const presentAsins = new Set();
      tileRegistry.forEach((t) => {
        const s = tileStates.get(t);
        if (s && s.asin) presentAsins.add(s.asin);
      });
      const appended = [];
      newTiles.forEach(tile => {
        const input = tile.querySelector('.vvp-details-btn input, input[data-recommendation-id]');
        const link = tile.querySelector('a[href*="/dp/"]');
        const inputAsin = input && input.dataset.asin;
        const asin = (inputAsin && /^[A-Z0-9]{10}$/i.test(inputAsin))
          ? inputAsin.toUpperCase()
          : (link ? extractASIN(link.href) : null);
        if (asin && presentAsins.has(asin)) return;
        if (asin) presentAsins.add(asin);
        appended.push(document.adoptNode(tile));
      });
      // Scripts parsed by DOMParser are inert. One fragment append = one layout.
      const fragment = document.createDocumentFragment();
      appended.forEach(tile => fragment.appendChild(tile));
      grid.appendChild(fragment);
      // Process the newly appended tiles directly — there is no MutationObserver
      // watching the page anymore (see observePageChanges removal notes), so
      // infinite scroll drives processing itself instead of relying on one.
      if (appended.length > 0) processVineItems(false);

      // Advance pagination state from the FETCHED document — the live DOM
      // still points at the page we just consumed.
      const fetchedNext = findFirstMatch(doc, CONFIG.NEXT_PAGE_SELECTORS);
      const hasNext = fetchedNext && fetchedNext.parentElement
        && !fetchedNext.parentElement.classList.contains('a-disabled')
        && fetchedNext.getAttribute('href');
      const livePagination = document.querySelector('.a-pagination');
      if (livePagination && fetchedPagination) {
        // keeps ArrowLeft/ArrowRight keyboard nav coherent
        livePagination.replaceWith(document.adoptNode(fetchedPagination));
      }
      try { history.replaceState(null, '', fetchedUrl); } catch (e) { /* ignore */ }
      infiniteThrottledLoads = 0;
      nextPageHref = hasNext ? new URL(fetchedNext.getAttribute('href'), fetchedUrl).href : null;
      if (!nextPageHref) teardownInfiniteScroll('— End of results —');

      scheduleSortRefresh();
    } catch (err) {
      const status = err && err.status;
      if (status === 429 || status === 503 || (err && err.throttled)) {
        // Share the Amazon circuit breaker so price fetches back off too. Its
        // cooldown grows with repeated strikes, and the completion check below
        // retries once it lifts.
        tripThrottle(
          parseRetryAfterMs(err.responseHeaders),
          err.throttled ? 'robot check (infinite scroll)' : `HTTP ${status} (infinite scroll)`
        );
        if (++infiniteThrottledLoads >= INFINITE_MAX_THROTTLED_LOADS) {
          // Stop retrying on our own; the next attempt needs the user (a
          // scroll or the Load more button).
          infiniteThrottledLoads = 0;
          loadsSinceScroll = INFINITE_MAX_CHAIN;
        } else {
          // No page was consumed — don't let the failed attempt count
          // against the no-scroll chain cap.
          loadsSinceScroll = Math.max(0, loadsSinceScroll - 1);
        }
      } else {
        console.error('[Vine] Infinite scroll load failed:', err);
      }
    } finally {
      isLoadingNextPage = false;
      if (nextPageHref && infiniteScrollObserver) {
        scheduleInfiniteContinue(INFINITE_LOAD_COOLDOWN + 50);
      }
    }
  }

  function processVineItems(isInitialLoad = false) {
    let items = [];
    // Grid-scoped so the request/order popover clone is never processed — see vineItemsRoot().
    const root = vineItemsRoot();

    if (cachedSelector) {
      const found = root.querySelectorAll(cachedSelector);
      if (found.length > 0) {
        items = Array.from(found).filter(item => !isTileProcessed(item));
      } else {
        cachedSelector = null;
      }
    }

    if (items.length === 0) {
      for (const selector of CONFIG.VINE_ITEM_SELECTORS) {
        const found = root.querySelectorAll(selector);
        if (found.length > 0) {
          items = Array.from(found).filter(item => !isTileProcessed(item));
          cachedSelector = selector;
          break;
        }
      }
    }

    if (items.length > 0) processBatch(items, isInitialLoad);
  }

  // ---- Exact ETV capture from Amazon's own details modal (read-only) ----
  // Opening "See details" makes Amazon populate
  // #vvp-product-details-modal--tax-value-string with the exact ETV for the
  // offered variant. We only OBSERVE that value: no fetches, no clicks, no
  // writes into Amazon's DOM, and never a call to /vine/api/recommendations/*
  // (prefetching those recIds caused server-side 403s on real requests).
  // This upgrades parent-ASIN approx (~) prices to exact ETVs over time at
  // zero extra requests. The pending/ASIN mapping comes from the grid tile
  // the user actually clicked — never from the request popover's tile clone.
  const MODAL_ETV_TAX_SELECTOR = '#vvp-product-details-modal--tax-value-string';
  const MODAL_ETV_TAX_SPINNER_SELECTOR = '#vvp-product-details-modal--tax-spinner';
  const MODAL_ETV_TIMEOUT_MS = 30000;
  const MODAL_ETV_POLL_MS = 250;
  let modalEtvPending = null; // { asin, item, startedAt, timer }

  function clearModalEtvPending() {
    if (modalEtvPending && modalEtvPending.timer) clearTimeout(modalEtvPending.timer);
    modalEtvPending = null;
  }

  function readModalEtvValue() {
    const el = document.querySelector(MODAL_ETV_TAX_SELECTOR);
    if (!el) return null;
    return parseModalEtvText(el.textContent || '');
  }

  function modalEtvSpinnerVisible(modalEl) {
    const spinner = modalEl ? modalEl.querySelector(MODAL_ETV_TAX_SPINNER_SELECTOR) : null;
    if (!spinner) return false;
    // Amazon hides the spinner once the value lands; treat a visible,
    // rendered spinner as still-loading. A missing computed style (test
    // doubles) falls back to "not loading" so parsers can decide.
    if (typeof getComputedStyle !== 'function') return false;
    try {
      const style = getComputedStyle(spinner);
      return style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
    } catch (e) {
      return false;
    }
  }

  function recordModalExactEtv(asin, item, etv) {
    if (!asin || typeof etv !== 'number' || !(etv > 0)) return false;
    const targetItem = item && item.isConnected ? item : findTileByAsin(asin);
    if (!targetItem) {
      // No live tile on this page (modal opened from elsewhere): still cache
      // the exact value so the next grid load serves it directly.
      setCachedPrice(asin, etv, true, { isEtv: true, exactEtv: true });
      console.log(`[Vine] Exact ETV captured for ${asin}: $${etv.toFixed(2)} (no live tile)`);
      return true;
    }
    const s = tileState(targetItem);
    // Already exact at the same value: nothing to upgrade.
    if (s.exactEtv && typeof s.price === 'number' && Math.abs(s.price - etv) < 0.005) return false;
    const wasApprox = s.approx === true;
    const color = getPriceColorSync(etv);
    const isSeen = s.wasSeenBeforeLoad === true || s.seen === true;
    s.price = etv;
    s.priceMax = null;
    s.isEtv = true;
    s.exactEtv = true;
    s.approx = false;
    s.noPrice = false;
    const cacheWrite = setCachedPrice(asin, etv, true, {
      isParent: s.isParent,
      isEtv: true,
      exactEtv: true
    });
    const renderExact = (cloudPending) => {
      s.isCached = !cloudPending;
      const badge = createPriceBadge(
        { price: etv, isEtv: true, exactEtv: true },
        !cloudPending, isSeen, color
      );
      if (cloudPending) appendCloudPendingIndicator(badge);
      attachExternalLinks(badge, asin, getTileTitle(targetItem));
      attachBadgeToTile(targetItem, badge);
    };
    renderExact(cacheWrite.cloudPending);
    if (cacheWrite.cloudPending) {
      pendingCacheConfirmations.set(asin, {
        timestamp: cacheWrite.timestamp,
        onConfirmed: () => {
          renderExact(false);
          checkAndAutoAdvance();
        }
      });
    }
    applyColorFilter(targetItem, color);
    updatePageSyncDot();
    scheduleSortRefresh();
    console.log(`[Vine] Exact ETV captured for ${asin}: $${etv.toFixed(2)}${wasApprox ? ' (upgraded from approx)' : ''}`);
    return true;
  }

  function findTileByAsin(asin) {
    if (!asin) return null;
    const root = vineItemsRoot();
    const tiles = root.querySelectorAll
      ? Array.from(root.querySelectorAll('.vvp-item-tile, [data-recommendation-id]'))
      : [];
    for (const tile of tiles) {
      const input = tile.querySelector
        ? tile.querySelector('.vvp-details-btn input, input[data-recommendation-id]')
        : null;
      const inputAsin = input && input.dataset ? input.dataset.asin : null;
      const link = tile.querySelector ? tile.querySelector('a[href*="/dp/"]') : null;
      const tileAsin = (inputAsin && /^[A-Z0-9]{10}$/i.test(inputAsin))
        ? inputAsin.toUpperCase()
        : (link ? extractASIN(link.href || '') : null);
      if (tileAsin === asin) return tile;
    }
    // Fall back to already-processed tiles (e.g. after infinite-scroll churn).
    for (const tile of tileRegistry) {
      const s = tileStates.get(tile);
      if (s && s.asin === asin && tile.isConnected) return tile;
    }
    return null;
  }

  function pollModalEtv() {
    if (!modalEtvPending) return;
    const pending = modalEtvPending;
    const modalEl = document.querySelector('#vvp-product-details-modal--content')
      || document.querySelector(MODAL_ETV_TAX_SELECTOR);
    const timedOut = Date.now() - pending.startedAt > MODAL_ETV_TIMEOUT_MS;
    if (!timedOut && !modalEtvSpinnerVisible(modalEl)) {
      const etv = readModalEtvValue();
      if (etv !== null) {
        clearModalEtvPending();
        recordModalExactEtv(pending.asin, pending.item, etv);
        return;
      }
    }
    if (timedOut) {
      // Amazon never populated a value (error alert, out of stock, slow
      // modal): drop the watch silently. The tile keeps its current badge.
      clearModalEtvPending();
      return;
    }
    pending.timer = setTimeout(pollModalEtv, MODAL_ETV_POLL_MS);
  }

  function armModalEtvCapture(asin, item) {
    if (!asin) return;
    clearModalEtvPending();
    modalEtvPending = { asin, item: item || null, startedAt: Date.now(), timer: null };
    // Amazon may reuse a stale value from a previous modal open; only accept
    // a value that appears after this arm. The poll itself is the guard —
    // empty/spinner states keep waiting, timeout drops the watch.
    modalEtvPending.timer = setTimeout(pollModalEtv, MODAL_ETV_POLL_MS);
  }

  // Grid-scoped click watch: remember which tile's "See details" was opened.
  // Scoped to the grid root so the request popover's cloned tile can never
  // set the pending ASIN. Read-only: we never preventDefault or stop the
  // click, so Amazon's own modal flow runs untouched.
  let modalEtvClickWatchAttached = false;
  function attachModalEtvCapture() {
    if (modalEtvClickWatchAttached) return;
    modalEtvClickWatchAttached = true;
    const root = vineItemsRoot();
    const target = root === document ? document.body : root;
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener('click', (event) => {
      try {
        const el = event.target;
        if (!el || typeof el.closest !== 'function') return;
        const grid = vineItemsRoot();
        const detailsInput = el.closest('.vvp-details-btn input, input[data-recommendation-id]');
        if (!detailsInput) return;
        // Ignore clicks inside our own overlays/badges.
        if (el.closest && el.closest('#vine-overlay-root')) return;
        const tile = detailsInput.closest('.vvp-item-tile');
        // Grid scope check: the clicked tile must live inside the grid.
        if (tile && grid !== document && !grid.contains(tile)) return;
        const asinRaw = detailsInput.dataset ? detailsInput.dataset.asin : null;
        let asin = (asinRaw && /^[A-Z0-9]{10}$/i.test(asinRaw)) ? asinRaw.toUpperCase() : null;
        if (!asin && tile) {
          const link = tile.querySelector ? tile.querySelector('a[href*="/dp/"]') : null;
          asin = link ? extractASIN(link.href || '') : null;
        }
        if (asin) armModalEtvCapture(asin, tile);
      } catch (e) {
        // Observation must never break Amazon's click handling.
      }
    }, true);
  }

  // NOTE: a whole-body MutationObserver used to drive reactive re-processing
  // here (childList+subtree on document.body). Bisection isolated it as the
  // cause of a 403 on Amazon's own order-request API — the observer's
  // relevance check matches the order-popover's tile clone
  // (data-recommendation-id), so it fired reactively at the exact moment
  // "Request product" was clicked and broke Amazon's own request handling.
  // Removed entirely rather than narrowed further, to stop the breakage
  // immediately. Cost: tiles Amazon adds to the page other than via our own
  // infinite-scroll fetch (loadNextPageInline, which now calls
  // processVineItems directly) won't get badges without a reload.

  let colorFilterRetries = 0;
  let reviewGenRetries = 0;
  const MAX_UI_INJECT_RETRIES = 10;

  function createColorFilterUI() {
    if (document.getElementById('vine-color-filter-wrapper')) return;

    const searchContainer = document.querySelector('.vvp-search-container') || document.querySelector('#vvp-search-box') || document.querySelector('.vvp-header-search-container');
    const searchForm = document.querySelector('#vvp-search-form') || document.querySelector('#search-vine-items-form');
    const contentArea = document.querySelector('.vvp-items-grid') ||
      document.querySelector('.vvp-body') ||
      document.querySelector('#vvp-items-grid');

    if (!contentArea && !searchContainer) {
      if (++colorFilterRetries <= MAX_UI_INJECT_RETRIES) {
        setTimeout(createColorFilterUI, 500);
      }
      return;
    }
    colorFilterRetries = 0;

    // Wrapper for the filters
    const filterWrapper = document.createElement('div');
    filterWrapper.id = 'vine-color-filter-wrapper';

    // Check if we can inject nicely into the toolbar
    const isToolbarInjection = !!(searchForm && searchForm.parentNode);

    if (isToolbarInjection) {
      filterWrapper.style.cssText = `
        display: inline-flex;
        align-items: center;
        margin-right: 20px;
        vertical-align: middle;
      `;
    } else {
      // Fallback style (subtle bar above content)
      filterWrapper.style.cssText = `
        display: flex;
        justify-content: flex-end;
        padding: 10px 0;
        margin-bottom: 10px;
        border-bottom: 1px solid var(--vine-border);
      `;
    }

    const filterContainer = document.createElement('div');
    filterContainer.id = 'vine-color-filter';
    filterContainer.style.cssText = `
      display: inline-flex;
      align-items: center;
      gap: 15px;
      flex-wrap: wrap;
    `;

    // Prime memoized state — these read from storage exactly once.
    let currentFilter;
    getColorFilter((f) => { currentFilter = f; });
    getHideCached(() => {});

    // Hide Cached Items Toggle
    const hideCachedWrapper = document.createElement('label');
    hideCachedWrapper.style.cssText = `
      display: flex;
      align-items: center;
      cursor: pointer;
      user-select: none;
      font-size: 13px;
      color: var(--vine-fg);
      font-family: "Amazon Ember", Arial, sans-serif;
    `;

    const hideCachedCheckbox = document.createElement('input');
    hideCachedCheckbox.type = 'checkbox';
    hideCachedCheckbox.id = 'vine-filter-hide-cached';
    hideCachedCheckbox.checked = hideCached;
    hideCachedCheckbox.style.cssText = `
      margin-right: 6px;
      cursor: pointer;
    `;

    const hideCachedLabel = document.createElement('span');
    hideCachedLabel.textContent = 'Hide Seen 📦';

    hideCachedCheckbox.addEventListener('change', (e) => {
      hideCached = e.target.checked;
      hideCachedLoaded = true;
      setStorage(CONFIG.HIDE_CACHED_KEY, e.target.checked);
      applyColorFilterToAllItems();
    });

    hideCachedWrapper.appendChild(hideCachedCheckbox);
    hideCachedWrapper.appendChild(hideCachedLabel);

    // Add separator if sticking to toolbar
    if (isToolbarInjection) {
      hideCachedWrapper.style.marginRight = '12px';
      hideCachedWrapper.style.paddingRight = '12px';
      hideCachedWrapper.style.borderRight = '1px solid #ccc';
    }

    filterContainer.appendChild(hideCachedWrapper);

    const colors = [
      { name: 'green', label: '🟢 Green ($90+)', color: '#10b981' },
      { name: 'yellow', label: '🟡 Yellow', color: '#fbbf24' },
      { name: 'red', label: '🔴 Red', color: '#ef4444' }
    ];

    colors.forEach(({ name, label: colorLabel, color }) => {
      const checkboxWrapper = document.createElement('label');
      checkboxWrapper.style.cssText = `
        display: flex;
        align-items: center;
        cursor: pointer;
        user-select: none;
        font-size: 13px;
        color: var(--vine-fg);
        font-family: "Amazon Ember", Arial, sans-serif;
      `;

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.id = `vine-filter-${name}`;
      checkbox.checked = currentFilter[name];
      checkbox.style.cssText = `
        margin-right: 4px;
        cursor: pointer;
      `;

      const labelText = document.createElement('span');
      labelText.style.color = color;
      labelText.style.fontWeight = 'bold';
      labelText.textContent = colorLabel;

      checkbox.addEventListener('change', (e) => {
        colorFilter[name] = e.target.checked;
        setStorage(CONFIG.COLOR_FILTER_KEY, colorFilter);
        applyColorFilterToAllItems();
      });

      checkboxWrapper.appendChild(checkbox);
      checkboxWrapper.appendChild(labelText);
      filterContainer.appendChild(checkboxWrapper);
    });

    // Sort-by-price toggle: Off → low-to-high → high-to-low
    const sortBtn = document.createElement('button');
    sortBtn.type = 'button';
    sortBtn.id = 'vine-sort-btn';
    const sortLabels = { none: 'Sort: Off', asc: 'Sort: $ ↑', desc: 'Sort: $ ↓' };
    sortBtn.textContent = sortLabels[getSortOrder()] || sortLabels.none;
    sortBtn.title = 'Sort items on this page by price';
    sortBtn.addEventListener('click', () => {
      const next = { none: 'asc', asc: 'desc', desc: 'none' }[getSortOrder()] || 'none';
      sortOrder = next;
      setStorage(CONFIG.SORT_ORDER_KEY, next);
      sortBtn.textContent = sortLabels[next];
      // 'none' leaves the current order; a reload restores Vine's natural order
      if (next !== 'none') sortVineTiles();
    });
    filterContainer.appendChild(sortBtn);

    filterWrapper.appendChild(filterContainer);
    updatePageSyncDot();

    // Injection logic
    if (isToolbarInjection) {
      // Insert before the search form in the toolbar
      searchForm.parentNode.insertBefore(filterWrapper, searchForm);
    } else {
      // Fallback: Insert at top of content area
      contentArea.insertBefore(filterWrapper, contentArea.firstChild);
    }
  }

  // Apply color filter to all items on the page
  function applyColorFilterToAllItems() {
    // Re-use the single item logic which handles checks, 'seen' status updates, and auto-advance
    tileRegistry.forEach(item => {
      if (!item.isConnected) return;
      const s = tileStates.get(item);
      if (!s) return;
      if (s.noPrice) {
        applyUnavailableFilter(item);
      } else if (s.color) {
        applyColorFilter(item, s.color);
      } else if (isPreReleaseItem(item)) {
        // Handle pre-release items that didn't get a price badge (failed fetch)
        // We pass 'gray' as a dummy color, but applyColorFilter prioritizes isPreRelease check anyway
        applyColorFilter(item, 'gray');
      }
    });
  }

  // ---- Review-form auto-fill (title + body) ----
  // Amazon's review form comes in two flavors: (1) legacy React <input>/<textarea> pair, or
  // (2) a contenteditable rich-text editor (body is a div[contenteditable], not a textarea).
  // We try both. Title is virtually always a plain <input>. Body is the moving target.

  const REVIEW_TITLE_SELECTORS = [
    'input#ryp__review-title__input',
    'input[name="reviewTitle"]',
    'input[id*="review-title"]',
    'input[aria-label*="review" i][aria-label*="title" i]',
    'input[placeholder*="title" i]'
  ];

  const REVIEW_BODY_TEXTAREA_SELECTORS = [
    'textarea#ryp__review-text__textarea',
    'textarea.ryp__review-text__textarea',
    'textarea#reviewText',
    'textarea[id*="review-text"]',
    'textarea[id*="reviewText"]',
    'textarea[id*="review-body"]',
    'textarea[id*="reviewBody"]',
    'textarea[name="reviewText"]',
    'textarea[name="review"]',
    'textarea[aria-label*="review" i]',
    'textarea[placeholder*="review" i]',
    'textarea[placeholder*="like or dislike" i]',
    '[data-hook="review-body"]',
    '[data-testid*="review-text" i]',
    '[data-testid*="review-body" i]'
  ];

  const REVIEW_BODY_CONTENTEDITABLE_SELECTORS = [
    'div[contenteditable="true"][aria-label*="review" i]',
    'div[contenteditable="true"][data-hook*="review"]',
    '[contenteditable="true"].ProseMirror',
    '[contenteditable="true"][data-lexical-editor="true"]',
    'div[role="textbox"][contenteditable="true"]'
  ];

  const REVIEW_RATING_SCOPE_SELECTORS = [
    '#ryp__star-rating',
    '.in-context-ryp__form-field--starRating',
    '[id*="star-rating" i]',
    '[class*="star-rating" i]',
    '[class*="starRating"]',
    '[data-hook*="star-rating" i]',
    '[data-testid*="star-rating" i]',
    '[role="radiogroup"][aria-label*="star" i]',
    '[role="radiogroup"][aria-label*="rating" i]'
  ];

  const REVIEW_SUBMIT_SELECTORS = [
    '.ryp-submit-button-desktop input[type="submit"]',
    '.ryp__submit-button input[type="submit"]',
    '#in-context-ryp-form input[type="submit"]',
    'form.ryp__review-form input[type="submit"]',
    'button[type="submit"][data-hook*="submit" i]',
    'button[type="submit"]',
    'input[type="submit"]'
  ];

  // React-mounted container for the entire review form (Scarface app).
  const REVIEW_APP_SCOPE_SELECTORS = [
    '#react-app.ryp__desktop',
    '#react-app',
    'form[name="ryp__review-form"]',
    'form[action*="review"]',
    '[data-hook*="review-form"]',
    '[class*="ryp__"]'
  ];

  // Must be excluded from any fallback — these are other textareas Amazon injects on the
  // same page (Rufus AI chat, search, etc.) that would otherwise match first.
  const NON_REVIEW_FIELD_IDS = new Set(['vine-review-comments', 'rufus-text-area']);
  const NON_REVIEW_ID_PATTERNS = [/rufus/i, /search/i];

  function isNonReviewField(el) {
    if (!el || !el.id) return false;
    if (NON_REVIEW_FIELD_IDS.has(el.id)) return true;
    return NON_REVIEW_ID_PATTERNS.some(p => p.test(el.id));
  }

  function findReviewFormScope() {
    return findFirstMatch(document, REVIEW_APP_SCOPE_SELECTORS);
  }

  function findReviewTitleField() {
    return findFirstMatch(document, REVIEW_TITLE_SELECTORS);
  }

  // Amazon now writes the review title with AI a few seconds after the body
  // lands, so the title field can be missing or empty right after auto-fill.
  // Clicking Submit at that moment fails Amazon's validation, so wait for it.
  const REVIEW_TITLE_WAIT_MS = 10000;
  const REVIEW_TITLE_POLL_MS = 250;

  function readReviewTitleValue() {
    const candidates = [findReviewTitleField()];
    const root = findReviewFormScope() || document;
    for (const field of root.querySelectorAll('input, textarea, [contenteditable="true"]')) {
      if (field.closest('#vine-review-generator')) continue;
      const hints = [
        field.id,
        field.name,
        field.getAttribute('aria-label'),
        field.getAttribute('placeholder')
      ].filter(Boolean).join(' ');
      // Title fields Amazon fills on its own may not match REVIEW_TITLE_SELECTORS.
      if (/title/i.test(hints)) candidates.push(field);
    }
    for (const field of candidates) {
      if (!field) continue;
      const value = field.isContentEditable ? field.textContent : field.value;
      if (value && value.trim()) return value.trim();
    }
    return '';
  }

  async function waitForReviewTitle(timeoutMs = REVIEW_TITLE_WAIT_MS) {
    const startedAt = Date.now();
    while (Date.now() - startedAt < timeoutMs) {
      if (readReviewTitleValue()) return true;
      await new Promise(resolve => setTimeout(resolve, REVIEW_TITLE_POLL_MS));
    }
    return !!readReviewTitleValue();
  }

  function describeEl(el) {
    if (!el) return 'null';
    const id = el.id ? `#${el.id}` : '';
    const cls = el.className && typeof el.className === 'string'
      ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}`
      : '';
    const aria = el.getAttribute && el.getAttribute('aria-label');
    const ariaStr = aria ? ` aria-label="${aria.slice(0, 40)}"` : '';
    const editable = el.isContentEditable ? '[contenteditable]' : '';
    return `${el.tagName}${id}${cls}${ariaStr}${editable}`;
  }

  function dumpReviewFormCandidates() {
    const scope = findReviewFormScope();
    console.log('[Vine Tools] Review form scope:', scope ? describeEl(scope) : 'NO SCOPE FOUND');
    const searchRoot = scope || document;
    const textareas = Array.from(searchRoot.querySelectorAll('textarea'))
      .filter(el => el.id !== 'vine-review-comments' && el.offsetParent !== null);
    const editables = Array.from(searchRoot.querySelectorAll('[contenteditable="true"]'))
      .filter(el => el.offsetParent !== null);
    console.log('[Vine Tools] Visible textareas in scope:', textareas.map(describeEl));
    console.log('[Vine Tools] Visible contenteditables in scope:', editables.map(describeEl));
  }

  function findReviewBodyField() {
    const scope = findReviewFormScope();

    // 1. Scoped search within the React app (most reliable — can't match Rufus).
    if (scope) {
      for (const s of REVIEW_BODY_TEXTAREA_SELECTORS) {
        const el = scope.querySelector(s);
        if (el && !isNonReviewField(el)) return el;
      }
      for (const s of REVIEW_BODY_CONTENTEDITABLE_SELECTORS) {
        const el = scope.querySelector(s);
        if (el) return el;
      }
      // Any contenteditable inside the scope, visible.
      for (const el of scope.querySelectorAll('[contenteditable="true"]')) {
        if (el.offsetParent !== null) return el;
      }
      // Any non-excluded, visible textarea inside the scope.
      for (const ta of scope.querySelectorAll('textarea')) {
        if (isNonReviewField(ta)) continue;
        if (ta.offsetParent === null) continue;
        return ta;
      }
    }

    // 2. Unscoped selector fallback (older layouts without the React app container).
    for (const s of REVIEW_BODY_TEXTAREA_SELECTORS) {
      const el = document.querySelector(s);
      if (el && !isNonReviewField(el)) return el;
    }
    for (const s of REVIEW_BODY_CONTENTEDITABLE_SELECTORS) {
      const el = document.querySelector(s);
      if (el) return el;
    }

    return null;
  }

  function ratingValueFromElement(el) {
    if (!el) return null;
    const values = [
      el.getAttribute && el.getAttribute('aria-label'),
      el.getAttribute && el.getAttribute('title'),
      el.getAttribute && el.getAttribute('data-rating'),
      el.getAttribute && el.getAttribute('data-value'),
      el.getAttribute && el.getAttribute('value'),
      el.getAttribute && el.getAttribute('data-hook'),
      el.getAttribute && el.getAttribute('data-testid'),
      el.getAttribute && el.getAttribute('name'),
      el.id,
      el.textContent
    ].filter(Boolean);

    for (const rawValue of values) {
      const value = String(rawValue).trim();
      if (/^[1-5]$/.test(value)) return Number(value);
      const match = value.match(/(?:^|\D)([1-5])\s*(?:out\s+of\s+5\s*)?stars?(?:\D|$)/i);
      if (match) return Number(match[1]);
      const namedMatch = value.match(/(?:stars?|rating)[^0-9]*([1-5])(?:\D|$)/i);
      if (namedMatch) return Number(namedMatch[1]);
    }
    return null;
  }

  function setReviewRating(stars) {
    const scope = findReviewFormScope();
    if (!scope || !Number.isInteger(stars) || stars < 1 || stars > 5) return false;

    // Older forms may expose a native rating select.
    for (const select of scope.querySelectorAll('select[name*="rating" i], select[id*="rating" i]')) {
      if (select.closest('#vine-review-generator')) continue;
      const option = Array.from(select.options).find(entry => ratingValueFromElement(entry) === stars);
      if (!option) continue;
      const nativeSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
      if (nativeSetter && nativeSetter.set) {
        nativeSetter.set.call(select, option.value);
      } else {
        select.value = option.value;
      }
      select.dispatchEvent(new Event('input', { bubbles: true }));
      select.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }

    // Current forms use buttons or radio-like controls. Limit the search to
    // rating containers so unrelated "5 star" text elsewhere is never clicked.
    const ratingRoots = [];
    for (const selector of REVIEW_RATING_SCOPE_SELECTORS) {
      for (const root of scope.querySelectorAll(selector)) {
        if (!ratingRoots.includes(root) && !root.closest('#vine-review-generator')) {
          ratingRoots.push(root);
        }
      }
    }

    const interactiveSelector = [
      'button',
      'input[type="radio"]',
      '[role="radio"]',
      'label',
      'a[aria-label]',
      '[data-rating]',
      '[data-value]'
    ].join(',');

    for (const root of ratingRoots) {
      // Amazon's current in-context form renders five unlabeled spans in
      // ascending order, so select by position and reproduce the mouse events
      // its React handler listens for.
      const orderedStars = root.matches('.in-context-ryp__form-field--starRating-single')
        ? [root]
        : Array.from(root.querySelectorAll('.in-context-ryp__form-field--starRating-single'));
      if (orderedStars.length >= stars) {
        const target = orderedStars[stars - 1];
        const mouseEventProps = { bubbles: true, cancelable: true, view: window };
        target.click();
        target.dispatchEvent(new MouseEvent('mousedown', mouseEventProps));
        target.dispatchEvent(new MouseEvent('mouseup', mouseEventProps));
        const image = target.querySelector('img');
        if (image) {
          image.click();
          image.dispatchEvent(new MouseEvent('mousedown', mouseEventProps));
          image.dispatchEvent(new MouseEvent('mouseup', mouseEventProps));
        }
        return true;
      }

      const candidates = [root, ...root.querySelectorAll(interactiveSelector)];
      const control = candidates.find(el =>
        !el.closest('#vine-review-generator')
        && ratingValueFromElement(el) === stars
      );
      if (!control) continue;
      control.click();
      return true;
    }

    console.warn('[Vine Tools] Amazon star-rating control not found', {
      requestedStars: stars,
      ratingRoots: ratingRoots.map(describeEl)
    });
    return false;
  }

  function submitReviewForm() {
    const scope = findReviewFormScope();
    if (!scope) return false;

    const candidates = [];
    for (const selector of REVIEW_SUBMIT_SELECTORS) {
      for (const control of scope.querySelectorAll(selector)) {
        if (!candidates.includes(control) && !control.closest('#vine-review-generator')) {
          candidates.push(control);
        }
      }
    }

    const isEnabled = control =>
      !control.disabled && control.getAttribute('aria-disabled') !== 'true';
    const submitControl = candidates.find(control =>
      isEnabled(control) && (control.offsetParent !== null || control.getClientRects().length > 0)
    ) || candidates.find(isEnabled);

    if (!submitControl) {
      console.warn('[Vine Tools] Enabled Amazon review Submit control not found', {
        candidates: candidates.map(describeEl)
      });
      return false;
    }

    // Click Amazon's actual control so its normal validation and submission
    // handlers still run; never bypass them with form.submit().
    submitControl.click();
    return true;
  }

  function fillReviewField(el, value) {
    if (!el) return false;
    const tag = el.tagName.toLowerCase();

    if (tag === 'input' || tag === 'textarea') {
      const proto = tag === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value');
      if (nativeSetter && nativeSetter.set) {
        nativeSetter.set.call(el, value);
      } else {
        el.value = value;
      }
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }

    if (el.isContentEditable) {
      el.focus();
      // Select everything currently in the editor, then let execCommand do the insert —
      // this works across Draft/Lexical/ProseMirror-style editors because they all
      // listen for beforeinput/input events produced by execCommand.
      const range = document.createRange();
      range.selectNodeContents(el);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);

      let inserted = false;
      try {
        inserted = document.execCommand('insertText', false, value);
      } catch (e) {
        inserted = false;
      }

      if (!inserted) {
        // Fallback: direct DOM write + bubbling input event. Most rich editors will
        // re-render from their internal state, but this at least gets the text visible.
        el.textContent = value;
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste', data: value }));
      } else {
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }
      return true;
    }

    console.warn('[Vine Tools] Unknown review field type:', el);
    return false;
  }

  function autoFillReviewForm(title, body, stars) {
    const titleEl = findReviewTitleField();
    const bodyEl = findReviewBodyField();
    console.log('[Vine Tools] Review fields found:', {
      title: titleEl ? describeEl(titleEl) : 'NONE',
      body: bodyEl ? describeEl(bodyEl) : 'NONE'
    });
    if (!bodyEl) dumpReviewFormCandidates();
    return {
      title: !!(titleEl && fillReviewField(titleEl, title)),
      body: !!(bodyEl && fillReviewField(bodyEl, body)),
      rating: setReviewRating(stars)
    };
  }

  // Pull a human-readable error message + structured code out of an OpenAI error response.
  function parseOpenAIError(err) {
    const status = err && err.status;
    let code = null;
    let message = '';
    if (err && err.responseText) {
      try {
        const body = JSON.parse(err.responseText);
        if (body && body.error) {
          code = body.error.code || body.error.type || null;
          message = body.error.message || '';
        }
      } catch (_) { /* non-JSON body — leave message empty */ }
    }
    return { status, code, message };
  }

  // AI Review Generator
  // Per-provider storage keys — keeps generateReview free of nested provider ternaries.
  const PROVIDER_STORAGE = {
    openai: { apiKey: CONFIG.OPENAI_API_KEY, model: CONFIG.OPENAI_MODEL },
    deepseek: { apiKey: CONFIG.DEEPSEEK_API_KEY, model: CONFIG.DEEPSEEK_MODEL },
    claude: { apiKey: CONFIG.CLAUDE_API_KEY, model: CONFIG.CLAUDE_MODEL }
  };

  async function generateReview(productDescription, starRating, userComments, onRetry) {
    const providerKey = getStorage(CONFIG.AI_PROVIDER, 'openai');
    const provider = CONFIG.PROVIDERS[providerKey] || CONFIG.PROVIDERS.openai;
    const storageKeys = PROVIDER_STORAGE[providerKey] || PROVIDER_STORAGE.openai;
    const isClaude = provider === CONFIG.PROVIDERS.claude;
    const apiKey = getStorage(storageKeys.apiKey, '');

    if (!apiKey) {
      throw new Error(`${provider.label} API key not configured. Please add your key in Vine Tools > Price Settings.`);
    }

    const model = storageKeys.model
      ? (getStorage(storageKeys.model, '') || provider.defaultModel)
      : provider.defaultModel;

    const sentiment = starRating >= 4 ? 'positive' : starRating >= 3 ? 'neutral' : 'negative';

    const systemPrompt = `You are writing an Amazon product review as a real customer who actually used this product. Your writing should sound completely natural and human - like you're telling a friend about your experience.

CRITICAL: Write like a real person, not an AI. Use:
- Casual, conversational language
- Personal pronouns (I, my, me)
- Contractions (it's, don't, I've)
- Varied sentence lengths
- Occasional minor imperfections that make it sound authentic
- Observations grounded in the product's actual features and typical use

Amazon Vine Voice Guidelines (follow these strictly):

Be unbiased: Whether positive, neutral, or negative, your review is about YOUR experience with the product and what YOU liked and didn't like about it. Your reviews are YOUR independent opinions and should not be influenced by anyone else.

Be honest: The honesty in an honest review will come through when you find a writing voice that comes natural to you. That's what customers can trust from Vine Voices - a solid honest review from another customer just like them who happens to spend their free time reviewing new products.

Be insightful yet specific: Reviews are about the product. Avoid vague, general, and repetitive comments. Share context that may help customers better assess the product and your experience with it, like:
- Your familiarity with this type of product
- How you used the product
- How long you used the product
- Specific situations where it worked well or didn't

Check your review for basic grammar and sentence structure (but don't make it sound overly polished or formal).

AVOID these AI tells and unnatural formats:
- Starting with greetings (e.g., "Hey there", "Hi", "Hello")
- Starting with "As a..." or "As someone who..."
- Phrases like "overall," "in conclusion," "it's worth noting"
- Overly balanced structure (pro, con, pro, con)
- Perfect grammar with no personality
- Generic statements that could apply to any product
- Fabricated personal scenarios (invented trips, events, or life context not provided by the user — stick to the product itself)

Output format:
You MUST return a JSON object with exactly two string fields:
- "title": a single short phrase, under 10 words, max 60 characters. NEVER a multi-sentence title. Do NOT include "Title:" or surrounding quotes. "Less is more."
- "body": the review body, 5-8 sentences. Jump straight into it with no greetings. Do NOT mention the star rating number.
Return ONLY the JSON object — no prose before or after.`;

    const productSection = productDescription
      ? `Product: ${productDescription}`
      : 'The product listing is no longer available, so rely only on the notes below and do not invent features.';

    const userPrompt = `Write a review for this product based on its features and typical use.

${productSection}

${userComments ? `Notes from testing: ${userComments}` : 'Base the review on the product description and realistic use cases for this type of product.'}

This should be a ${sentiment} review. Write naturally - like you're telling a friend about this product, but do not use any greetings or pleasantries. Do not invent personal stories, trips, or events — keep it grounded in what the product actually does.

Respond with a JSON object: {"title": "...", "body": "..."}`;

    // Anthropic's Messages API differs from the OpenAI-compatible providers:
    // auth via x-api-key + anthropic-version, system prompt is a top-level
    // field, no response_format (the prompt's JSON contract + parse fallbacks
    // cover that), and recent Claude models reject sampling params.
    const requestOpts = isClaude
      ? {
        method: 'POST',
        url: provider.url,
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01'
        },
        data: JSON.stringify({
          model,
          max_tokens: 1024,
          system: systemPrompt,
          messages: [
            { role: 'user', content: userPrompt }
          ]
        })
      }
      : {
        method: 'POST',
        url: provider.url,
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`
        },
        data: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt }
          ],
          temperature: 0.7,
          max_tokens: 700,
          response_format: { type: 'json_object' }
        })
      };

    // Retry transient 429 (rate_limit_exceeded) and 5xx with exponential backoff, honoring
    // Retry-After header when present. Don't retry insufficient_quota — that's a billing issue.
    const MAX_ATTEMPTS = 4;
    const BASE_DELAY_MS = 1000;
    let attempt = 0;
    while (true) {
      try {
        const response = await gmFetch(requestOpts);
        const data = JSON.parse(response.responseText);
        if (isClaude) {
          if (data.stop_reason === 'refusal') {
            throw new Error('Claude declined to generate this review. Try adjusting your comments.');
          }
          const textBlock = (data.content || []).find(b => b.type === 'text');
          if (!textBlock || !textBlock.text) {
            throw new Error('Claude returned no text content.');
          }
          return textBlock.text.trim();
        }
        const choice = data.choices && data.choices[0];
        if (!choice || !choice.message || typeof choice.message.content !== 'string') {
          throw new Error(`${provider.label} returned no review content. Try again.`);
        }
        return choice.message.content.trim();
      } catch (error) {
        const info = parseOpenAIError(error);
        const isRateLimit = info.status === 429 && info.code !== 'insufficient_quota';
        const isServerErr = info.status >= 500 && info.status < 600;
        const canRetry = (isRateLimit || isServerErr) && attempt < MAX_ATTEMPTS - 1;

        if (!canRetry) {
          console.error('Error generating review:', error, info);
          if (info.status === 401) {
            throw new Error(`${provider.label} rejected the API key (401). Check it in Vine Tools > Price Settings.`);
          }
          if (info.status === 429 && info.code === 'insufficient_quota') {
            throw new Error(`${provider.label} quota exceeded — check your plan and billing. (${info.message || 'insufficient_quota'})`);
          }
          if (info.status === 429) {
            throw new Error(`${provider.label} rate limit hit and retries exhausted. ${info.message || 'Please wait a minute and try again.'}`);
          }
          if (info.status >= 500) {
            throw new Error(`${provider.label} server error (${info.status}) after ${attempt + 1} attempts. Try again shortly.`);
          }
          if (info.status && info.message) {
            throw new Error(`${provider.label} ${info.status}: ${info.message}`);
          }
          throw error;
        }

        const retryAfterMs = parseRetryAfterMs(error.responseHeaders);
        const backoff = BASE_DELAY_MS * Math.pow(2, attempt);
        const delayMs = retryAfterMs != null ? retryAfterMs : backoff;
        const reason = isRateLimit ? 'Rate limited' : ('Server error ' + info.status);
        console.warn('[Vine Tools] ' + reason + ' — retrying in ' + Math.round(delayMs / 1000) + 's (attempt ' + (attempt + 2) + '/' + MAX_ATTEMPTS + ')');
        if (typeof onRetry === 'function') {
          onRetry({ attempt: attempt + 1, maxAttempts: MAX_ATTEMPTS, delayMs, reason });
        }
        await sleep(delayMs);
        attempt++;
      }
    }
  }

  // Parse the AI response into {title, body}. Prefers JSON (our contract), then falls back
  // to newline-split, then to first-sentence-split — in case the model ignores JSON mode.
  function parseGeneratedReview(raw) {
    const text = (raw || '').trim();

    try {
      const obj = JSON.parse(text);
      if (obj && typeof obj.title === 'string' && typeof obj.body === 'string') {
        return { title: obj.title.trim(), body: obj.body.trim() };
      }
    } catch (e) { /* fall through */ }

    const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
    if (lines.length >= 2) {
      return { title: lines[0], body: lines.slice(1).join('\n').trim() };
    }

    // Single-line response: split on the first sentence boundary if it keeps the title under
    // the 60-char / 10-word budget. Otherwise bail — caller shows the whole thing as body.
    const match = text.match(/^([^.!?]{1,60}[.!?])\s+(.+)$/s);
    if (match && match[1].split(/\s+/).length <= 10) {
      return { title: match[1].trim(), body: match[2].trim() };
    }

    return { title: '', body: text };
  }

  function createReviewGeneratorUI() {
    // Show on product detail pages OR review creation pages
    const isProductPage = window.location.href.includes('/dp/');
    const isReviewPage = window.location.href.includes('/review/create-review');

    if (!isProductPage && !isReviewPage) {
      return;
    }

    // Check if already exists
    if (document.getElementById('vine-review-generator')) {
      return;
    }

    // Find the appropriate area to insert the generator
    let reviewArea;
    let insertPosition = 'before'; // 'before' or 'prepend'

    if (isReviewPage) {
      // On review creation page, try multiple selectors
      reviewArea = document.querySelector('form[name="ryp__review-form"]') ||
        document.querySelector('#ryp-review-form') ||
        document.querySelector('[data-hook="review-form"]') ||
        document.querySelector('.cr-widget-ReviewForm') ||
        document.querySelector('#product-review-form') ||
        document.querySelector('form[action*="review"]') ||
        document.querySelector('.a-section.review-form') ||
        document.querySelector('#cm-cr-review-form') ||
        document.querySelector('textarea[name="review"]')?.closest('form') ||
        document.querySelector('body'); // Fallback to body

      // If we found a form or specific element, prepend to it
      if (reviewArea && reviewArea.tagName !== 'BODY') {
        insertPosition = 'before';
      } else {
        // If using body, prepend to it
        insertPosition = 'prepend';
      }
    } else {
      // On product detail page, look for review section
      reviewArea = document.querySelector('#cr-write-review-link') ||
        document.querySelector('[data-hook="write-review-button"]') ||
        document.querySelector('#reviewsMedley') ||
        document.querySelector('body'); // Fallback
      insertPosition = 'before';
    }

    if (!reviewArea) {
      if (++reviewGenRetries <= MAX_UI_INJECT_RETRIES) {
        console.log('[Vine Tools] Review generator: waiting for page elements...');
        setTimeout(createReviewGeneratorUI, 1000);
      }
      return;
    }
    reviewGenRetries = 0;

    console.log('[Vine Tools] Review generator: inserting UI', {
      isReviewPage,
      element: reviewArea.tagName,
      insertPosition
    });

    const container = document.createElement('div');
    container.id = 'vine-review-generator';
    container.className = 'vine-review-panel';

    container.innerHTML = `
      <div class="vine-review-header">
        <h3 class="vine-review-title">🤖 AI Review Generator</h3>
        <button type="button" id="vine-close-generator" class="vine-review-close" aria-label="Close AI review generator">✕</button>
      </div>
      <div class="vine-review-body-wrap">
        <label class="vine-review-label" for="vine-review-stars">Star Rating</label>
        <select id="vine-review-stars" class="vine-review-input">
          <option value="5">⭐⭐⭐⭐⭐ (5 stars)</option>
          <option value="4">⭐⭐⭐⭐ (4 stars)</option>
          <option value="3">⭐⭐⭐ (3 stars)</option>
          <option value="2">⭐⭐ (2 stars)</option>
          <option value="1">⭐ (1 star)</option>
        </select>

        <label class="vine-review-label" for="vine-review-comments">Your Comments <span class="vine-review-hint">(optional)</span></label>
        <textarea id="vine-review-comments" class="vine-review-input vine-review-textarea" placeholder="e.g. Used it for 2 weeks, great battery, too heavy for daily use"></textarea>

        <button type="button" id="vine-generate-review-btn" class="vine-btn-primary vine-review-generate">Generate Review</button>
        ${isReviewPage ? `
          <button type="button" id="vine-generate-submit-review-btn" class="vine-btn-secondary vine-review-generate" aria-label="Generate and immediately submit this Amazon review">Generate and Submit</button>
        ` : ''}

        <div id="vine-review-output" class="vine-review-output" style="display: none;" role="region" aria-label="Generated review">
          <label class="vine-review-label">Review Title</label>
          <div id="vine-review-title" class="vine-review-result"></div>
          <button type="button" id="vine-copy-title-btn" class="vine-btn-secondary vine-review-copy" aria-label="Copy review title to clipboard">📋 Copy Title</button>

          <label class="vine-review-label">Review Body</label>
          <div id="vine-review-body" class="vine-review-result vine-review-result-body"></div>
          <button type="button" id="vine-copy-body-btn" class="vine-btn-secondary vine-review-copy" aria-label="Copy review body to clipboard">📋 Copy Review Body</button>
        </div>

        <div id="vine-review-status" class="vine-status-banner" role="status" aria-live="polite"></div>
      </div>
    `;

    // Insert the container based on position
    if (insertPosition === 'prepend' && reviewArea.tagName === 'BODY') {
      // Prepend to body
      reviewArea.insertBefore(container, reviewArea.firstChild);
    } else if (reviewArea.parentNode) {
      // Insert before the target element
      reviewArea.parentNode.insertBefore(container, reviewArea);
    } else {
      // Fallback: append to body
      document.body.appendChild(container);
    }

    // Event listeners
    const closeBtn = document.getElementById('vine-close-generator');
    const generateBtn = document.getElementById('vine-generate-review-btn');
    const generateSubmitBtn = document.getElementById('vine-generate-submit-review-btn');
    const copyTitleBtn = document.getElementById('vine-copy-title-btn');
    const copyBodyBtn = document.getElementById('vine-copy-body-btn');
    const starsSelect = document.getElementById('vine-review-stars');
    const commentsTextarea = document.getElementById('vine-review-comments');
    const outputDiv = document.getElementById('vine-review-output');
    const titleDiv = document.getElementById('vine-review-title');
    const bodyDiv = document.getElementById('vine-review-body');
    const statusDiv = document.getElementById('vine-review-status');

    // Closing used to orphan the panel (display:none + the getElementById
    // early-return above blocked recreation). A reopen button restores it.
    const reopenBtn = document.createElement('button');
    reopenBtn.type = 'button';
    reopenBtn.id = 'vine-reopen-generator';
    reopenBtn.className = 'vine-btn-secondary vine-review-reopen';
    reopenBtn.textContent = '🤖 AI Review Generator';
    reopenBtn.setAttribute('aria-label', 'Reopen AI review generator');
    reopenBtn.style.display = 'none';
    container.parentNode.insertBefore(reopenBtn, container);
    const setGeneratorCollapsed = (collapsed) => {
      container.style.display = collapsed ? 'none' : '';
      reopenBtn.style.display = collapsed ? '' : 'none';
    };
    reopenBtn.addEventListener('click', () => {
      setGeneratorCollapsed(false);
    });
    closeBtn.addEventListener('click', () => {
      setGeneratorCollapsed(true);
    });
    const showStatus = makeShowStatus(statusDiv, 5000);

    const handleGenerateReview = async (submitAfterFill) => {
      const stars = parseInt(starsSelect.value, 10);
      const comments = commentsTextarea.value.trim();
      const activeButton = submitAfterFill ? generateSubmitBtn : generateBtn;
      const actionButtons = [generateBtn, generateSubmitBtn].filter(Boolean);

      actionButtons.forEach(button => { button.disabled = true; });
      activeButton.textContent = 'Generating...';
      outputDiv.style.display = 'none';

      try {
        let description = '';
        let productUnavailable = false;

        if (window.location.href.includes('/review/create-review')) {
          // On review page, extract ASIN from URL and fetch product page
          const urlParams = new URLSearchParams(window.location.search);
          const asin = urlParams.get('asin');

          if (!asin) {
            showStatus('Could not find product ASIN in URL', true);
            return;
          }

          showStatus('Fetching product details...');

          // Fetch the product page
          const productUrl = `https://www.amazon.com/dp/${asin}`;

          try {
            const response = await gmFetch({ method: 'GET', url: productUrl });
            const doc = new DOMParser().parseFromString(response.responseText, 'text/html');
            const descElement = findFirstMatch(doc, CONFIG.PRODUCT_DESC_SELECTORS);
            if (descElement) {
              description = descElement.textContent.trim().substring(0, 1000);
            } else {
              productUnavailable = true;
            }
          } catch (fetchError) {
            // Removed listings usually fail here (404 or a "page not found" dog page).
            console.warn('[Vine Tools] Product details fetch failed:', fetchError);
            productUnavailable = true;
          }
        } else {
          // Live product-detail page — omit #productTitle so we prefer body copy when available.
          const descriptionElement = findFirstMatch(document, CONFIG.PRODUCT_DESC_SELECTORS.slice(0, 3));
          if (descriptionElement) {
            description = descriptionElement.textContent.trim().substring(0, 1000);
          } else {
            productUnavailable = true;
          }
        }

        // A removed listing has no description to work from, so fall back to
        // the reviewer's own comments instead of failing generation.
        if (productUnavailable) {
          if (!comments) {
            showStatus(
              'Product details unavailable (the listing may have been removed) — add comments to generate a review',
              true
            );
            return;
          }
          console.log('[Vine Tools] Product details unavailable; generating from comments');
          showStatus('Product details unavailable — generating from your comments…');
        }

        const review = await generateReview(description, stars, comments, ({ attempt, maxAttempts, delayMs, reason }) => {
          showStatus(`${reason} — retrying in ${Math.round(delayMs / 1000)}s (attempt ${attempt + 1}/${maxAttempts})…`);
        });
        const { title, body } = parseGeneratedReview(review);

        titleDiv.textContent = title;
        bodyDiv.textContent = body;
        outputDiv.style.display = 'block';

        if (window.location.href.includes('/review/create-review')) {
          try {
            const filled = autoFillReviewForm(title, body, stars);
            console.log('[Vine Tools] Auto-fill result:', filled);
            // Amazon now writes the review title itself, so a title field that
            // is absent or cannot be filled is not an error — only the body and
            // star rating have to be inserted.
            const missing = [];
            if (!filled.body) missing.push('body');
            if (!filled.rating) missing.push('star rating');
            if (!missing.length) {
              if (submitAfterFill) {
                showStatus('Review inserted — submitting...');
                activeButton.textContent = 'Submitting...';
                // Allow Amazon's React state and validation to process the
                // field and rating events before clicking its Submit control.
                await new Promise(resolve => setTimeout(resolve, 750));
                // Amazon's AI-written title appears a few seconds after the
                // body, so clicking Submit before then trips validation.
                let titleReady = !!readReviewTitleValue();
                if (!titleReady) {
                  showStatus('Waiting for Amazon’s AI title…');
                  titleReady = await waitForReviewTitle();
                }
                if (!titleReady) {
                  showStatus(
                    'Review inserted, but Amazon’s title has not appeared yet. Please submit once it does.',
                    true
                  );
                  return;
                }
                showStatus('Review inserted — submitting...');
                if (submitReviewForm()) {
                  showStatus('Review submitted');
                  setGeneratorCollapsed(true);
                } else {
                  showStatus(
                    'Review inserted, but Amazon’s Submit button was unavailable. Please submit manually.',
                    true
                  );
                }
              } else {
                const titleNote = filled.title ? '' : ' — Amazon fills the title';
                showStatus(`Review and star rating inserted${titleNote}`);
                // Leave a moment for Amazon's React handlers to process the
                // synthetic form events before hiding the generator panel.
                setTimeout(() => setGeneratorCollapsed(true), 300);
              }
            } else {
              showStatus(
                `Review generated — ${missing.join(' and ')} not found, please complete manually`,
                true
              );
            }
          } catch (e) {
            console.error('Vine Tools auto-fill error:', e);
            showStatus('Review generated — auto-fill threw, please paste manually', true);
          }
        } else {
          showStatus('Review generated successfully!');
        }
      } catch (error) {
        showStatus(error.message, true);
      } finally {
        actionButtons.forEach(button => { button.disabled = false; });
        generateBtn.textContent = 'Generate Review';
        if (generateSubmitBtn) generateSubmitBtn.textContent = 'Generate and Submit';
      }
    };
    generateBtn.addEventListener('click', () => handleGenerateReview(false));
    if (generateSubmitBtn) {
      generateSubmitBtn.addEventListener('click', () => handleGenerateReview(true));
    }

    const wireCopy = (btn, sourceEl, label) => {
      btn.addEventListener('click', () => {
        navigator.clipboard.writeText(sourceEl.textContent).then(() => {
          const original = btn.textContent;
          btn.textContent = '✓ Copied!';
          btn.classList.add('vine-copied');
          setTimeout(() => {
            btn.textContent = original;
            btn.classList.remove('vine-copied');
          }, 1500);
        }).catch(err => {
          console.error(`Failed to copy ${label}:`, err);
          showStatus(`Failed to copy ${label}`, true);
        });
      });
    };
    wireCopy(copyTitleBtn, titleDiv, 'title');
    wireCopy(copyBodyBtn, bodyDiv, 'body');
  }

  // Cloud Sync (Supabase Auth + Row Level Security)

  function isSupabaseSyncConfigured() {
    try {
      const projectUrl = new URL(CONFIG.SUPABASE_URL);
      const callbackUrl = new URL(CONFIG.SUPABASE_AUTH_CALLBACK_URL);
      return projectUrl.protocol === 'https:'
        && projectUrl.hostname.endsWith('.supabase.co')
        && callbackUrl.protocol === 'https:'
        && Boolean(CONFIG.SUPABASE_PUBLISHABLE_KEY);
    } catch (e) {
      return false;
    }
  }

  function requireSupabaseSyncConfig() {
    if (!isSupabaseSyncConfigured()) {
      throw new Error('Cloud Sync is not configured in this build');
    }
  }

  function parseSupabaseError(error, fallback) {
    const networkFallback = error && /^Network error:/.test(error.message || '')
      ? `${fallback}: ${error.message}`
      : fallback;
    try {
      const body = JSON.parse(error.responseText || '{}');
      return new Error(
        body.msg || body.message || body.error_description || body.error || networkFallback
      );
    } catch (e) {
      return new Error(networkFallback || error.message || 'Supabase request failed');
    }
  }

  function bytesToBase64Url(bytes) {
    let binary = '';
    bytes.forEach(byte => { binary += String.fromCharCode(byte); });
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function randomPkceValue(byteLength = 32) {
    let value = '';
    const characterLength = byteLength * 2;
    while (value.length < characterLength) {
      value += crypto.randomUUID().replace(/-/g, '');
    }
    return value.slice(0, characterLength);
  }

  function sha256Bytes(message) {
    const constants = [
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5,
      0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
      0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
      0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
      0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
      0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3,
      0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5,
      0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
      0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ];
    const hash = [
      0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
      0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
    ];
    const words = [];
    const bitLength = message.length * 8;

    for (let i = 0; i < message.length; i++) {
      words[i >> 2] = (words[i >> 2] || 0)
        | (message.charCodeAt(i) << (24 - (i % 4) * 8));
    }
    words[message.length >> 2] = (words[message.length >> 2] || 0)
      | (0x80 << (24 - (message.length % 4) * 8));
    words[(((message.length + 8) >> 6) + 1) * 16 - 1] = bitLength;

    const rotateRight = (value, shift) => (value >>> shift) | (value << (32 - shift));
    for (let offset = 0; offset < words.length; offset += 16) {
      const schedule = new Array(64);
      for (let i = 0; i < 16; i++) schedule[i] = words[offset + i] || 0;
      for (let i = 16; i < 64; i++) {
        const s0 = rotateRight(schedule[i - 15], 7)
          ^ rotateRight(schedule[i - 15], 18)
          ^ (schedule[i - 15] >>> 3);
        const s1 = rotateRight(schedule[i - 2], 17)
          ^ rotateRight(schedule[i - 2], 19)
          ^ (schedule[i - 2] >>> 10);
        schedule[i] = (schedule[i - 16] + s0 + schedule[i - 7] + s1) | 0;
      }

      let [a, b, c, d, e, f, g, h] = hash;
      for (let i = 0; i < 64; i++) {
        const sum1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
        const choose = (e & f) ^ (~e & g);
        const temp1 = (h + sum1 + choose + constants[i] + schedule[i]) | 0;
        const sum0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
        const majority = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (sum0 + majority) | 0;
        h = g;
        g = f;
        f = e;
        e = (d + temp1) | 0;
        d = c;
        c = b;
        b = a;
        a = (temp1 + temp2) | 0;
      }

      hash[0] = (hash[0] + a) | 0;
      hash[1] = (hash[1] + b) | 0;
      hash[2] = (hash[2] + c) | 0;
      hash[3] = (hash[3] + d) | 0;
      hash[4] = (hash[4] + e) | 0;
      hash[5] = (hash[5] + f) | 0;
      hash[6] = (hash[6] + g) | 0;
      hash[7] = (hash[7] + h) | 0;
    }

    return hash.flatMap(value => [
      value >>> 24,
      (value >>> 16) & 0xff,
      (value >>> 8) & 0xff,
      value & 0xff
    ]);
  }

  function createPkceChallenge(verifier) {
    return bytesToBase64Url(sha256Bytes(verifier));
  }

  function saveSyncSession(session) {
    const normalized = {
      access_token: session.access_token,
      refresh_token: session.refresh_token,
      expires_at: session.expires_at || (Math.floor(Date.now() / 1000) + session.expires_in),
      user: session.user ? {
        id: session.user.id,
        email: session.user.email || '',
        name: session.user.user_metadata && (
          session.user.user_metadata.full_name || session.user.user_metadata.name
        ) || ''
      } : null
    };
    setStorage(CONFIG.SYNC_SESSION_KEY, normalized);
    return normalized;
  }

  function getStoredSyncSession() {
    const session = getStorage(CONFIG.SYNC_SESSION_KEY, null);
    return session && session.access_token && session.refresh_token ? session : null;
  }

  let syncRefreshPromise = null;

  async function refreshSyncSession() {
    if (syncRefreshPromise) return syncRefreshPromise;
    const current = getStoredSyncSession();
    if (!current) throw new Error('Connect Cloud Sync first');

    syncRefreshPromise = supabaseFetch({
      method: 'POST',
      url: `${CONFIG.SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`,
      headers: {
        'apikey': CONFIG.SUPABASE_PUBLISHABLE_KEY,
        'Authorization': `Bearer ${CONFIG.SUPABASE_PUBLISHABLE_KEY}`,
        'Content-Type': 'application/json'
      },
      data: JSON.stringify({ refresh_token: current.refresh_token })
    }).then(response => saveSyncSession(JSON.parse(response.responseText)))
      .catch(error => {
        if (error.status === 400 || error.status === 401) {
          setStorage(CONFIG.SYNC_SESSION_KEY, null);
        }
        throw parseSupabaseError(error, 'Cloud Sync session expired; connect again');
      })
      .finally(() => { syncRefreshPromise = null; });

    return syncRefreshPromise;
  }

  async function getValidSyncSession() {
    requireSupabaseSyncConfig();
    const session = getStoredSyncSession();
    if (!session) throw new Error('Connect Cloud Sync first');
    if ((session.expires_at || 0) > Math.floor(Date.now() / 1000) + 90) return session;
    return refreshSyncSession();
  }

  async function connectSupabase() {
    requireSupabaseSyncConfig();
    if (typeof crypto === 'undefined' || typeof crypto.randomUUID !== 'function') {
      throw new Error('This browser does not support secure PKCE sign-in');
    }

    const verifier = randomPkceValue(56);
    const challenge = createPkceChallenge(verifier);
    const state = randomPkceValue(24);
    const authResultKey = `${CONFIG.SYNC_AUTH_RESULT_PREFIX}${state}`;
    deleteStorage(authResultKey);
    const callbackUrl = new URL(CONFIG.SUPABASE_AUTH_CALLBACK_URL);
    callbackUrl.searchParams.set('origin', window.location.origin);
    callbackUrl.searchParams.set('state', state);

    const authorizeUrl = new URL(`${CONFIG.SUPABASE_URL}/auth/v1/authorize`);
    authorizeUrl.searchParams.set('provider', 'google');
    authorizeUrl.searchParams.set('redirect_to', callbackUrl.href);
    authorizeUrl.searchParams.set('code_challenge', challenge);
    authorizeUrl.searchParams.set('code_challenge_method', 's256');
    authorizeUrl.searchParams.set('prompt', 'select_account');

    const popup = window.open(
      authorizeUrl.href,
      'vine-sync-auth',
      'popup=yes,width=520,height=720,resizable=yes,scrollbars=yes'
    );
    if (!popup) throw new Error('Allow pop-ups to connect Cloud Sync');

    const authCode = await new Promise((resolve, reject) => {
      const callbackOrigin = new URL(CONFIG.SUPABASE_AUTH_CALLBACK_URL).origin;
      let resultPoll = null;
      const timeout = setTimeout(() => {
        cleanup();
        deleteStorage(authResultKey);
        reject(new Error('Sign-in timed out; please try again'));
      }, 5 * 60 * 1000);

      const cleanup = () => {
        clearTimeout(timeout);
        if (resultPoll) clearInterval(resultPoll);
        window.removeEventListener('message', onMessage);
      };

      const finish = (data) => {
        cleanup();
        deleteStorage(authResultKey);
        if (data.error || !data.code) {
          reject(new Error(data.error || 'Sign-in did not return an authorization code'));
          return;
        }
        resolve(data.code);
      };

      const onMessage = (event) => {
        if (event.origin !== callbackOrigin || event.source !== popup) return;
        const data = event.data;
        if (!data || data.type !== 'vine-supabase-auth' || data.state !== state) return;
        finish(data);
      };

      window.addEventListener('message', onMessage);
      resultPoll = setInterval(() => {
        const result = getStorage(authResultKey, null);
        if (!result || Date.now() - result.createdAt > 5 * 60 * 1000) return;
        finish(result);
      }, 500);
    });

    try { popup.close(); } catch (e) { /* popup may already be closed */ }

    let response;
    try {
      response = await supabaseFetch({
        method: 'POST',
        url: `${CONFIG.SUPABASE_URL}/auth/v1/token?grant_type=pkce`,
        headers: {
          'apikey': CONFIG.SUPABASE_PUBLISHABLE_KEY,
          'Authorization': `Bearer ${CONFIG.SUPABASE_PUBLISHABLE_KEY}`,
          'Content-Type': 'application/json'
        },
        data: JSON.stringify({ auth_code: authCode, code_verifier: verifier })
      });
    } catch (error) {
      throw parseSupabaseError(error, 'Could not finish Cloud Sync sign-in');
    }

    return saveSyncSession(JSON.parse(response.responseText));
  }

  async function disconnectSupabase() {
    const session = getStoredSyncSession();
    setStorage(CONFIG.SYNC_SESSION_KEY, null);
    if (!session || !isSupabaseSyncConfigured()) return;
    try {
      await supabaseFetch({
        method: 'POST',
        url: `${CONFIG.SUPABASE_URL}/auth/v1/logout?scope=local`,
        headers: {
          'apikey': CONFIG.SUPABASE_PUBLISHABLE_KEY,
          'Authorization': `Bearer ${session.access_token}`
        }
      });
    } catch (error) {
      console.warn('[Vine Sync] Remote sign-out failed; local session was removed:', error);
    }
  }

  async function supabaseDataRequest(path, method = 'GET', body = null, canRefresh = true) {
    const session = await getValidSyncSession();
    try {
      const response = await supabaseFetch({
        method,
        url: `${CONFIG.SUPABASE_URL}/rest/v1/${path}`,
        headers: {
          'apikey': CONFIG.SUPABASE_PUBLISHABLE_KEY,
          'Authorization': `Bearer ${session.access_token}`,
          'Accept': 'application/json',
          'Content-Type': 'application/json',
          'Prefer': 'return=representation'
        },
        data: body === null ? null : JSON.stringify(body)
      });
      return response.responseText ? JSON.parse(response.responseText) : null;
    } catch (error) {
      if (error.status === 401 && canRefresh) {
        await refreshSyncSession();
        return supabaseDataRequest(path, method, body, false);
      }
      throw parseSupabaseError(error, 'Cloud Sync request failed');
    }
  }

  async function fetchSyncDocument(kind) {
    const table = encodeURIComponent(CONFIG.SUPABASE_SYNC_TABLE);
    const rows = await supabaseDataRequest(
      `${table}?select=payload,revision,updated_at&kind=eq.${encodeURIComponent(kind)}`
    );
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  }

  // Tiny freshness probe (~bytes): just the cache row's revision, so page loads
  // can skip the full payload transfer when no other device has written.
  async function fetchCacheSyncRevision() {
    const table = encodeURIComponent(CONFIG.SUPABASE_SYNC_TABLE);
    const rows = await supabaseDataRequest(
      `${table}?select=revision&kind=eq.price_cache`
    );
    const row = Array.isArray(rows) && rows[0] ? rows[0] : null;
    return row && typeof row.revision === 'number' ? row.revision : null;
  }

  async function replaceSyncDocument(kind, payload, expectedRevision) {
    const result = await supabaseDataRequest('rpc/replace_vine_sync_document', 'POST', {
      p_kind: kind,
      p_payload: payload,
      p_expected_revision: expectedRevision
    });
    const row = Array.isArray(result) ? result[0] : result;
    return Boolean(row && row.applied);
  }

  async function syncDocument(kind, mergePayload, applyLocal) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const row = await fetchSyncDocument(kind);
      const remotePayload = row && row.payload && typeof row.payload === 'object'
        ? row.payload
        : {};
      const remoteRevision = row && typeof row.revision === 'number' ? row.revision : 0;
      const merged = await mergePayload(remotePayload);

      if (JSON.stringify(merged.payload) === JSON.stringify(remotePayload)) {
        await applyLocal(merged.payload);
        return { success: true, count: merged.count, revision: remoteRevision };
      }

      const applied = await replaceSyncDocument(kind, merged.payload, row ? row.revision : 0);
      if (applied) {
        await applyLocal(merged.payload);
        // The CAS RPC bumps the revision by one on success. If the server ever
        // diverges from that, the next probe just triggers one extra full sync
        // and re-stores the observed value — self-healing, never stuck.
        return { success: true, count: merged.count, revision: remoteRevision + 1 };
      }
    }
    throw new Error(`Cloud Sync conflict for ${kind}; please retry`);
  }

  // The passphrase is intentionally memory-only. It is never written to
  // userscript storage or sent to Supabase.
  let aiKeySyncPassphrase = null;

  function isAiKeySyncEnabled() {
    return getStorage(CONFIG.SYNC_AI_KEYS_ENABLED_KEY, false) === true;
  }

  function getLocalAiKeySettings() {
    return {
      timestamp: getStorage(CONFIG.AI_SETTINGS_TIMESTAMP_KEY, 0) || 0,
      provider: getStorage(CONFIG.AI_PROVIDER, 'openai'),
      openaiKey: getStorage(CONFIG.OPENAI_API_KEY, ''),
      openaiModel: getStorage(CONFIG.OPENAI_MODEL, '') || CONFIG.PROVIDERS.openai.defaultModel,
      deepseekKey: getStorage(CONFIG.DEEPSEEK_API_KEY, ''),
      deepseekModel: getStorage(CONFIG.DEEPSEEK_MODEL, '') || CONFIG.PROVIDERS.deepseek.defaultModel,
      claudeKey: getStorage(CONFIG.CLAUDE_API_KEY, ''),
      claudeModel: getStorage(CONFIG.CLAUDE_MODEL, '') || CONFIG.PROVIDERS.claude.defaultModel
    };
  }

  function normalizeAiKeySettings(value) {
    const safe = value && typeof value === 'object' ? value : {};
    const provider = Object.prototype.hasOwnProperty.call(CONFIG.PROVIDERS, safe.provider)
      ? safe.provider
      : 'openai';
    return {
      timestamp: typeof safe.timestamp === 'number' ? safe.timestamp : 0,
      provider,
      openaiKey: typeof safe.openaiKey === 'string' ? safe.openaiKey : '',
      openaiModel: typeof safe.openaiModel === 'string' && safe.openaiModel
        ? safe.openaiModel
        : CONFIG.PROVIDERS.openai.defaultModel,
      deepseekKey: typeof safe.deepseekKey === 'string' ? safe.deepseekKey : '',
      deepseekModel: typeof safe.deepseekModel === 'string' && safe.deepseekModel
        ? safe.deepseekModel
        : CONFIG.PROVIDERS.deepseek.defaultModel,
      claudeKey: typeof safe.claudeKey === 'string' ? safe.claudeKey : '',
      claudeModel: typeof safe.claudeModel === 'string' && safe.claudeModel
        ? safe.claudeModel
        : CONFIG.PROVIDERS.claude.defaultModel
    };
  }

  function applyAiKeySettings(settings) {
    const normalized = normalizeAiKeySettings(settings);
    setStorage(CONFIG.AI_PROVIDER, normalized.provider);
    setStorage(CONFIG.OPENAI_API_KEY, normalized.openaiKey);
    setStorage(CONFIG.OPENAI_MODEL, normalized.openaiModel);
    setStorage(CONFIG.DEEPSEEK_API_KEY, normalized.deepseekKey);
    setStorage(CONFIG.DEEPSEEK_MODEL, normalized.deepseekModel);
    setStorage(CONFIG.CLAUDE_API_KEY, normalized.claudeKey);
    setStorage(CONFIG.CLAUDE_MODEL, normalized.claudeModel);
    setStorage(CONFIG.AI_SETTINGS_TIMESTAMP_KEY, normalized.timestamp);
    return normalized;
  }

  function mergeAiKeySettings(local, remote) {
    const normalizedLocal = normalizeAiKeySettings(local);
    const normalizedRemote = normalizeAiKeySettings(remote);
    const localIsNewer = normalizedLocal.timestamp >= normalizedRemote.timestamp;
    const chooseKey = (localValue, remoteValue) => {
      if (!localValue) return remoteValue;
      if (!remoteValue) return localValue;
      return localIsNewer ? localValue : remoteValue;
    };

    return {
      timestamp: Math.max(normalizedLocal.timestamp, normalizedRemote.timestamp),
      provider: localIsNewer ? normalizedLocal.provider : normalizedRemote.provider,
      openaiKey: chooseKey(normalizedLocal.openaiKey, normalizedRemote.openaiKey),
      deepseekKey: chooseKey(normalizedLocal.deepseekKey, normalizedRemote.deepseekKey),
      deepseekModel: localIsNewer
        ? normalizedLocal.deepseekModel
        : normalizedRemote.deepseekModel,
      claudeKey: chooseKey(normalizedLocal.claudeKey, normalizedRemote.claudeKey),
      claudeModel: localIsNewer ? normalizedLocal.claudeModel : normalizedRemote.claudeModel
    };
  }

  const AI_KEY_CRYPTO_WORKER = String.raw`
    const toBase64Url = (bytes) => {
      let binary = '';
      bytes.forEach(byte => { binary += String.fromCharCode(byte); });
      return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    };
    const fromBase64Url = (value) => {
      const padded = value.replace(/-/g, '+').replace(/_/g, '/')
        + '='.repeat((4 - value.length % 4) % 4);
      const binary = atob(padded);
      return Uint8Array.from(binary, char => char.charCodeAt(0));
    };
    const deriveKey = async (passphrase, salt, iterations) => {
      const password = new TextEncoder().encode(passphrase);
      const baseKey = await crypto.subtle.importKey('raw', password, 'PBKDF2', false, ['deriveKey']);
      return crypto.subtle.deriveKey({
        name: 'PBKDF2',
        salt,
        iterations,
        hash: 'SHA-256'
      }, baseKey, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    };
    self.onmessage = async ({ data }) => {
      try {
        const iterations = 250000;
        if (data.operation === 'encrypt') {
          const salt = crypto.getRandomValues(new Uint8Array(16));
          const iv = crypto.getRandomValues(new Uint8Array(12));
          const key = await deriveKey(data.passphrase, salt, iterations);
          const plaintext = new TextEncoder().encode(JSON.stringify(data.payload));
          const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
          self.postMessage({
            id: data.id,
            result: {
              version: 1,
              algorithm: 'PBKDF2-SHA-256/AES-256-GCM',
              iterations,
              salt: toBase64Url(salt),
              iv: toBase64Url(iv),
              ciphertext: toBase64Url(new Uint8Array(encrypted))
            }
          });
          return;
        }
        const envelope = data.payload || {};
        if (envelope.version !== 1 || envelope.algorithm !== 'PBKDF2-SHA-256/AES-256-GCM'
          || !envelope.salt || !envelope.iv || !envelope.ciphertext) {
          throw new Error('Unsupported encrypted AI key data');
        }
        const key = await deriveKey(
          data.passphrase,
          fromBase64Url(envelope.salt),
          envelope.iterations || iterations
        );
        const plaintext = await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: fromBase64Url(envelope.iv) },
          key,
          fromBase64Url(envelope.ciphertext)
        );
        self.postMessage({
          id: data.id,
          result: JSON.parse(new TextDecoder().decode(plaintext))
        });
      } catch (error) {
        self.postMessage({ id: data.id, error: error.message || 'Encryption failed' });
      }
    };
  `;

  function runAiKeyCrypto(operation, passphrase, payload) {
    if (typeof Worker !== 'function' || typeof Blob !== 'function' || !URL.createObjectURL) {
      return Promise.reject(new Error('This browser cannot securely encrypt AI key sync data'));
    }
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(new Blob([AI_KEY_CRYPTO_WORKER], { type: 'text/javascript' }));
      const worker = new Worker(url);
      const cleanup = () => {
        worker.terminate();
        URL.revokeObjectURL(url);
      };
      worker.onmessage = (event) => {
        cleanup();
        if (event.data && event.data.error) {
          reject(new Error(event.data.error));
          return;
        }
        resolve(event.data && event.data.result);
      };
      worker.onerror = () => {
        cleanup();
        reject(new Error('Could not run secure AI key encryption'));
      };
      worker.postMessage({ id: 1, operation, passphrase, payload });
    });
  }

  async function syncAiKeysWithSupabase() {
    if (!isAiKeySyncEnabled()) return null;
    if (!aiKeySyncPassphrase) {
      throw new Error('Enter your AI key sync passphrase before syncing encrypted keys');
    }

    const local = getLocalAiKeySettings();
    for (let attempt = 0; attempt < 4; attempt++) {
      const row = await fetchSyncDocument('ai_keys');
      let remote = null;
      if (row) {
        try {
          remote = normalizeAiKeySettings(
            await runAiKeyCrypto('decrypt', aiKeySyncPassphrase, row.payload)
          );
        } catch (error) {
          throw new Error('Could not decrypt AI keys. Check the sync passphrase.');
        }
      }

      if (!remote) {
        const payload = await runAiKeyCrypto('encrypt', aiKeySyncPassphrase, local);
        const applied = await replaceSyncDocument('ai_keys', payload, row ? row.revision : 0);
        if (applied) {
          applyAiKeySettings(local);
          return { success: true, direction: 'uploaded' };
        }
        continue;
      }

      const merged = mergeAiKeySettings(local, remote);
      if (JSON.stringify(merged) === JSON.stringify(remote)) {
        applyAiKeySettings(remote);
        return { success: true, direction: 'downloaded' };
      }

      const payload = await runAiKeyCrypto('encrypt', aiKeySyncPassphrase, merged);
      const applied = await replaceSyncDocument('ai_keys', payload, row.revision);
      if (applied) {
        applyAiKeySettings(merged);
        return { success: true, direction: 'merged' };
      }
    }
    throw new Error('Cloud Sync conflict for encrypted AI keys; please retry');
  }

  async function downloadAiKeysFromSupabase() {
    if (!aiKeySyncPassphrase) {
      throw new Error('Enter your AI key sync passphrase before downloading encrypted keys');
    }
    const row = await fetchSyncDocument('ai_keys');
    if (!row) throw new Error('No encrypted AI keys have been uploaded yet');

    try {
      const settings = applyAiKeySettings(
        await runAiKeyCrypto('decrypt', aiKeySyncPassphrase, row.payload)
      );
      return { settings, updatedAt: row.updated_at || null };
    } catch (error) {
      throw new Error('Could not decrypt AI keys. Check the sync passphrase.');
    }
  }

  function getCacheAsync() {
    return new Promise(resolve => getCache(resolve));
  }

  function mergeCacheEntries(remoteCache, localCache) {
    const now = Date.now();
    const safeLocal = localCache && typeof localCache === 'object' && !Array.isArray(localCache)
      ? localCache
      : {};
    const safeRemote = remoteCache && typeof remoteCache === 'object' && !Array.isArray(remoteCache)
      ? remoteCache
      : {};
    const mergedCache = {};

    for (const [asin, entry] of Object.entries(safeRemote)) {
      if (!entry || typeof entry !== 'object') continue;
      const timestamp = typeof entry.timestamp === 'number' ? entry.timestamp : 0;
      if (now - timestamp <= cacheTTL(entry)) mergedCache[asin] = entry;
    }

    for (const [asin, entry] of Object.entries(safeLocal)) {
      if (!entry || typeof entry !== 'object') continue;
      const localTimestamp = typeof entry.timestamp === 'number' ? entry.timestamp : 0;
      if (now - localTimestamp > cacheTTL(entry)) continue;
      const remoteTimestamp = mergedCache[asin] && typeof mergedCache[asin].timestamp === 'number'
        ? mergedCache[asin].timestamp
        : 0;
      // Equal timestamps: a confirmed seen flag beats an unconfirmed one, so
      // the cloud-ack promotion can never be clobbered by a stale copy.
      const tiePrefersLocal = localTimestamp === remoteTimestamp
        && entry.isSeen === true
        && mergedCache[asin] && mergedCache[asin].isSeen !== true;
      if (!mergedCache[asin] || localTimestamp > remoteTimestamp || tiePrefersLocal) mergedCache[asin] = entry;
    }

    return mergedCache;
  }

  // NOTE (v1.52.1): do NOT flip on-screen tiles to seen from a synced cache
  // entry. `isSeen` in the cache means "has been displayed to a user", and
  // BOTH local write paths set it true for items visible right now — the fetch
  // path caches `priorIsSeen || isVisible`, and applyColorFilter deliberately
  // bumps a shown tile to seen for the NEXT session while keeping state.seen
  // false for this one. Reading that flag back onto live tiles (v1.52.0) made
  // brand-new items hide themselves seconds after they appeared. Cross-device
  // seen flags land in the local cache at page load via the revision probe and
  // take effect the next time tiles are processed, which is the correct point.
  // A gated write counts as synced once a successful cache upload covers
  // its generation. Writes flushed while this sync is in flight stay
  // pending in `pendingVisibleSyncs` until the re-queued follow-up lands.
  let lastSyncedCacheGeneration = -1;
  let cacheSyncInFlight = false;

  function isPageSyncCompleteState(state) {
    return state.complete;
  }

  // Drives the header dot: green only when every visible tile has finished
  // and this page's cache writes are confirmed in Supabase. Red while any
  // visible tile is still pending, while a sync failed, or on devices
  // without Cloud Sync (nothing to confirm against).
  function getPageSyncState() {
    const hasCloud = isSupabaseSyncConfigured() && Boolean(getStoredSyncSession());
    const tileStatesList = [];
    tileRegistry.forEach((item) => {
      if (!item.isConnected) return;
      const s = tileStates.get(item);
      if (!s || s.hidden) return;
      tileStatesList.push(s);
    });
    const visibleAsins = new Set(tileStatesList.map((s) => s.asin).filter(Boolean));
    const visibleUnfinished = tileStatesList.some((s) => !s.isCached && !s.noPrice);
    const pendingVisible = [...pendingVisibleSyncs.entries()]
      .filter(([asin, marker]) => marker.generation > lastSyncedCacheGeneration
        && visibleAsins.has(asin))
      .map(([asin]) => asin);
    const pendingVisibleSeen = [...pendingSeenUpdates.entries()]
      .filter(([asin, marker]) => marker.generation > lastSyncedCacheGeneration
        && visibleAsins.has(asin) && pendingVisibleSyncs.has(asin))
      .map(([asin]) => asin);
    const pendingVisibleFlush = [...pendingCacheUpdates.keys()]
      .filter((asin) => visibleAsins.has(asin) && pendingVisibleSyncs.has(asin));
    const pendingVisibleConfirmations = [...pendingCacheConfirmations.keys()]
      .filter((asin) => visibleAsins.has(asin));
    // Visible-only: pending writes for hidden/filtered tiles, or writes
    // with no tile on this page at all, must not keep the dot red. A
    // fully filtered page has no visible tiles, so once its own upload
    // lands (generation covered) the dot goes green.
    const complete = hasCloud
      && !visibleUnfinished
      && pendingVisible.length === 0
      && pendingVisibleSeen.length === 0
      && pendingVisibleFlush.length === 0
      && pendingVisibleConfirmations.length === 0
      && !lastCacheSyncError;
    return {
      complete,
      hasCloud,
      visibleUnfinished,
      pendingVisibleCount: pendingVisible.length,
      error: lastCacheSyncError
    };
  }

  let syncDotUpdateQueued = false;
  function updatePageSyncDot() {
    if (syncDotUpdateQueued) return;
    syncDotUpdateQueued = true;
    const apply = () => {
      syncDotUpdateQueued = false;
      try {
        const el = document.getElementById('vine-sync-dot');
        if (!el) return;
        const state = getPageSyncState();
        const ok = isPageSyncCompleteState(state);
        el.className = 'vine-sync-dot' + (ok ? ' synced' : ' unsynced');
        el.title = !state.hasCloud
          ? 'Page sync: Cloud Sync is not connected on this device'
          : ok
            ? 'Page synced to Cloud Sync'
            : state.error
              ? `Page sync failed: ${state.error.message || state.error}`
              : state.visibleUnfinished
                ? 'Page still loading visible items'
                : `Waiting for Cloud Sync (${state.pendingVisibleCount} visible item${state.pendingVisibleCount === 1 ? '' : 's'} unconfirmed; filtered-out items do not block this)`;
        el.setAttribute('aria-label', el.title);
        applyPageSyncDotMode();
      } catch (e) { /* decorative; never break features */ }
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(apply);
    else apply();
  }

  // Dot placement: fixed bottom-right (default), or trailing the cursor on
  // queue pages (/vine/vine-items?queue=...). Cursor mode parks just right
  // of the pointer and flips left near the viewport edge so it never clips.
  let pageSyncDotMode = null; // memoized; null until first read
  let pageSyncDotPointer = null; // last {clientX, clientY} on queue pages
  let pageSyncDotListenersAttached = false;

  function normalizePageSyncDotMode(value) {
    return value === 'cursor' ? 'cursor' : 'corner';
  }

  function getPageSyncDotMode() {
    if (pageSyncDotMode === null) {
      pageSyncDotMode = normalizePageSyncDotMode(getStorage(CONFIG.PAGE_SYNC_DOT_MODE_KEY, 'corner'));
    }
    return pageSyncDotMode;
  }

  function setPageSyncDotMode(mode) {
    pageSyncDotMode = normalizePageSyncDotMode(mode);
    setStorage(CONFIG.PAGE_SYNC_DOT_MODE_KEY, pageSyncDotMode);
  }

  // Queue pages are the /vine/vine-items grid in any of its forms: the
  // ?queue= tabs and saved searches alike. Cursor mode only applies here.
  function isPageSyncDotCursorPage() {
    try {
      return /\/vine-items(\/|$)/.test(window.location.pathname);
    } catch (e) {
      return false;
    }
  }

  function effectivePageSyncDotMode() {
    return getPageSyncDotMode() === 'cursor' && isPageSyncDotCursorPage() ? 'cursor' : 'corner';
  }

  function pageSyncDotCursorPosition(clientX, clientY, viewportWidth, viewportHeight) {
    const offsetX = 18;
    const dotSize = 14;
    const margin = 8;
    let x = clientX + offsetX;
    if (x + dotSize + margin > viewportWidth) x = clientX - offsetX - dotSize;
    x = Math.max(margin, Math.min(x, Math.max(margin, viewportWidth - dotSize - margin)));
    const y = Math.max(margin, Math.min(clientY - dotSize / 2, Math.max(margin, viewportHeight - dotSize - margin)));
    return { x, y };
  }

  // Raw pointermove handler (also a test hook): remembers the pointer and,
  // in cursor mode, moves the dot beside it. Never throws into the page.
  function onPageSyncDotPointerMove(event) {
    try {
      if (!event || typeof event.clientX !== 'number' || typeof event.clientY !== 'number') return;
      pageSyncDotPointer = { clientX: event.clientX, clientY: event.clientY };
      if (effectivePageSyncDotMode() !== 'cursor') return;
      const dot = document.getElementById('vine-sync-dot');
      if (!dot) return;
      const pos = pageSyncDotCursorPosition(
        event.clientX, event.clientY,
        window.innerWidth || 0, window.innerHeight || 0
      );
      dot.style.left = `${pos.x}px`;
      dot.style.top = `${pos.y}px`;
    } catch (e) { /* decorative */ }
  }

  function attachPageSyncDotPointerTracking() {
    if (pageSyncDotListenersAttached) return;
    pageSyncDotListenersAttached = true;
    try {
      window.addEventListener('pointermove', onPageSyncDotPointerMove, { passive: true });
    } catch (e) { /* decorative */ }
  }

  // Fixed bottom-right so the dot stays visible while scrolling. The
  // throttle banner (bottom:16px, right:16px) stacks above it when both
  // show: the dot shifts up instead of hiding underneath.
  function createPageSyncDot() {
    try {
      if (document.getElementById('vine-sync-dot')) return;
      const dot = document.createElement('span');
      dot.id = 'vine-sync-dot';
      dot.className = 'vine-sync-dot unsynced';
      dot.title = 'Page sync: checking';
      dot.setAttribute('role', 'status');
      dot.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:99999;';
      (document.body || document.documentElement).appendChild(dot);
      attachPageSyncDotPointerTracking();
      applyPageSyncDotMode();
      updatePageSyncDot();
    } catch (e) { /* decorative */ }
  }

  function applyPageSyncDotMode() {
    const dot = document.getElementById('vine-sync-dot');
    if (!dot) return;
    if (effectivePageSyncDotMode() === 'cursor') {
      dot.style.right = 'auto';
      dot.style.bottom = 'auto';
      if (pageSyncDotPointer) {
        const pos = pageSyncDotCursorPosition(
          pageSyncDotPointer.clientX, pageSyncDotPointer.clientY,
          window.innerWidth || 0, window.innerHeight || 0
        );
        dot.style.left = `${pos.x}px`;
        dot.style.top = `${pos.y}px`;
      }
    } else {
      dot.style.left = 'auto';
      dot.style.top = 'auto';
      dot.style.right = '16px';
      positionPageSyncDot();
    }
  }

  function positionPageSyncDot() {
    const dot = document.getElementById('vine-sync-dot');
    if (!dot) return;
    if (effectivePageSyncDotMode() === 'cursor') return; // cursor handler owns placement
    const throttleEl = document.getElementById('vine-throttle-indicator');
    const throttled = !!(throttleEl && throttleEl.isConnected);
    dot.style.bottom = throttled ? '64px' : '16px';
  }

  function queueCacheSync() {
    if (!isSupabaseSyncConfigured() || !getStoredSyncSession()) return;
    cacheSyncRequested = true;
    updatePageSyncDot();
    if (cacheSyncPromise || cacheSyncTimer) return;

    cacheSyncTimer = setTimeout(() => {
      cacheSyncTimer = null;
      if (!cacheSyncRequested) return;
      cacheSyncRequested = false;
      syncCacheWithSupabase().catch(error => console.error('[Vine Sync] Background cache sync failed:', error));
    }, 0);
  }

  async function syncCacheWithSupabaseNow({ onRemoteMerged } = {}) {
    cacheSyncInFlight = true;
    updatePageSyncDot();
    try {
    // Include writes that were queued before sync began without creating a
    // second upload. Writes arriving later are detected by the generation.
    flushCacheUpdates(false);
    const syncStartGeneration = cacheWriteGeneration;

    const result = await syncDocument('price_cache', async (remoteCache) => {
      // The remote GET can take seconds. Re-read after it completes so price
      // fetches that finished during that wait join this upload.
      flushCacheUpdates(false);
      const localCache = await getCacheAsync();
      const mergedCache = mergeCacheEntries(remoteCache, localCache);
      if (typeof onRemoteMerged === 'function') {
        // The merge is a superset of the local cache, so it is safe to store
        // before the upload. Callers that only need the remote state (the
        // startup grid render) can proceed without waiting for the RPC.
        setCache(mergedCache);
        try {
          onRemoteMerged();
        } catch (error) {
          // A render problem must not abort the upload half of the sync.
          console.error('[Vine Sync] Remote-merge callback failed:', error);
        }
      }
      return { payload: mergedCache, count: Object.keys(mergedCache).length };
    }, async (mergedCache) => {
      // Never overwrite local writes that landed between the merge and RPC.
      flushCacheUpdates(false);
      const latestLocalCache = await getCacheAsync();
      setCache(mergeCacheEntries(mergedCache, latestLocalCache));
      if (cacheWriteGeneration > syncStartGeneration) queueCacheSync();
    });
    if (typeof result.revision === 'number') {
      setStorage(CONFIG.CACHE_SYNC_REVISION_KEY, result.revision);
    }
    lastCacheSyncError = null;
    lastSyncedCacheGeneration = syncStartGeneration;
    // Markers covered by this upload are confirmed. The ack path clears
    // markers it promoted; clear any remnants at or below this generation
    // (e.g. a write superseded by a newer timestamp) so the dot does not
    // wait on them. Anything newer stays pending until its upload lands.
    pendingVisibleSyncs.forEach((marker, asin) => {
      if (marker.generation <= lastSyncedCacheGeneration) pendingVisibleSyncs.delete(asin);
    });
    pendingSeenUpdates.forEach((marker, asin) => {
      if (marker.generation <= lastSyncedCacheGeneration) pendingSeenUpdates.delete(asin);
    });
    if (pendingSeenUpdates.size === 0) persistPendingSeen();
    updatePageSyncDot();
    return result;
    } catch (error) {
      lastCacheSyncError = error;
      updatePageSyncDot();
      throw error;
    } finally {
      cacheSyncInFlight = false;
      updatePageSyncDot();
    }
  }

  // `options.onRemoteMerged` only applies when this call starts the sync; a
  // caller joining an in-flight sync should also wait on the returned promise.
  function syncCacheWithSupabase(options) {
    if (cacheSyncPromise) return cacheSyncPromise;

    const syncPromise = syncCacheWithSupabaseNow(options);
    cacheSyncPromise = syncPromise;
    syncPromise.then(
      () => {
        if (cacheSyncPromise !== syncPromise) return;
        cacheSyncPromise = null;
        if (cacheSyncRequested) queueCacheSync();
      },
      () => {
        if (cacheSyncPromise !== syncPromise) return;
        cacheSyncPromise = null;
        if (cacheSyncRequested) queueCacheSync();
      }
    );
    return syncPromise;
  }

  const normalizeSearches = (searches) => (Array.isArray(searches) ? searches : [])
    .filter(search => search && typeof search === 'object' && typeof search.term === 'string');

  // Keep saved-search navigation independent from the removed alert monitor.
  // The script can run on either Amazon Vine hostname, but saved searches must
  // always open the canonical www.amazon.com Vine route.
  function savedSearchUrl(term) {
    const url = new URL('/vine/vine-items', 'https://www.amazon.com');
    url.searchParams.set('search', String(term || '').trim());
    return url.href;
  }

  // Saved-search chaining: when the current saved search has no next page, a
  // "next" attempt (→ or the disabled Next control) opens the next saved
  // search in list order. A search whose results fit on one page renders no
  // pagination at all, so it counts as its own last page. Searches typed by
  // hand match no saved term, so they keep Amazon's default behavior; the
  // final saved search stops instead of wrapping around.
  function isVineItemsPage() {
    return /\/vine-items(\/|$)/.test(window.location.pathname);
  }

  function hasEnabledNextPage() {
    const nextLink = findPageLink(CONFIG.NEXT_PAGE_SELECTORS);
    // Same test infinite scroll uses: a control without an href cannot
    // navigate, even when Vine leaves off the `a-disabled` class.
    return !!(nextLink && nextLink.parentElement
      && !nextLink.parentElement.classList.contains('a-disabled')
      && nextLink.getAttribute('href'));
  }

  function advanceToNextSavedSearch() {
    if (!isVineItemsPage() || hasEnabledNextPage()) return false;

    const currentTerm = (new URLSearchParams(window.location.search).get('search') || '')
      .trim()
      .toLowerCase();
    if (!currentTerm) return false;

    const searches = normalizeSearches(getStorage(CONFIG.SAVED_SEARCHES_KEY, []));
    const index = searches.findIndex(search => search.term.trim().toLowerCase() === currentTerm);
    if (index === -1 || index + 1 >= searches.length) return false;

    console.log(`[Vine] Last page of "${searches[index].name}" — opening saved search "${searches[index + 1].name}"`);
    window.location.href = savedSearchUrl(searches[index + 1].term);
    return true;
  }

  function setupSavedSearchChaining() {
    if (!isVineItemsPage()) return;
    // On the last page Amazon renders the Next control disabled and without
    // an href, so a click there is the user trying to go past the last page.
    // A working Next keeps its default navigation (advance returns false).
    document.addEventListener('click', (e) => {
      if (!(e.target instanceof Element)) return;
      if (!e.target.closest('.a-pagination .a-last, .a-pagination a[aria-label="Next page"]')) return;
      if (advanceToNextSavedSearch()) {
        e.preventDefault();
        e.stopPropagation();
      }
    }, true);
  }

  async function syncSearchesWithSupabase() {
    const localSearches = normalizeSearches(getStorage(CONFIG.SAVED_SEARCHES_KEY, []));
    const localTimestamp = getStorage(CONFIG.SAVED_SEARCHES_TIMESTAMP_KEY, 0);

    return syncDocument('saved_searches', (remote) => {
      const remoteSearches = normalizeSearches(remote.searches);
      const remoteTimestamp = typeof remote.timestamp === 'number' ? remote.timestamp : 0;
      let finalSearches;

      if (localTimestamp > remoteTimestamp) {
        finalSearches = localSearches;
      } else if (remoteTimestamp > localTimestamp) {
        finalSearches = remoteSearches;
      } else {
        const localTerms = new Set(localSearches.map(search => search.term.toLowerCase()));
        finalSearches = [...localSearches];
        remoteSearches.forEach(search => {
          if (!localTerms.has(search.term.toLowerCase())) finalSearches.push(search);
        });
      }

      return {
        payload: {
          timestamp: Math.max(localTimestamp, remoteTimestamp) || Date.now(),
          searches: finalSearches
        },
        count: finalSearches.length
      };
    }, (payload) => {
      setStorage(CONFIG.SAVED_SEARCHES_KEY, payload.searches);
      setStorage(CONFIG.SAVED_SEARCHES_TIMESTAMP_KEY, payload.timestamp);
    });
  }

  async function syncKeywordsWithSupabase() {
    const localLists = getKeywordListsSync();
    const localTimestamp = getStorage(CONFIG.KEYWORD_LISTS_TIMESTAMP_KEY, 0);

    return syncDocument('keyword_lists', (remote) => {
      const remoteLists = {
        highlight: Array.isArray(remote.highlight) ? remote.highlight : [],
        block: Array.isArray(remote.block) ? remote.block : []
      };
      const remoteTimestamp = typeof remote.timestamp === 'number' ? remote.timestamp : 0;
      let finalLists;

      if (localTimestamp > remoteTimestamp) {
        finalLists = localLists;
      } else if (remoteTimestamp > localTimestamp) {
        finalLists = remoteLists;
      } else {
        const union = (a, b) => Array.from(new Set([...a, ...b]));
        finalLists = {
          highlight: union(localLists.highlight, remoteLists.highlight),
          block: union(localLists.block, remoteLists.block)
        };
      }

      return {
        payload: {
          timestamp: Math.max(localTimestamp, remoteTimestamp) || Date.now(),
          ...finalLists
        },
        count: finalLists.highlight.length + finalLists.block.length
      };
    }, (payload) => {
      cachedKeywordLists = {
        highlight: payload.highlight,
        block: payload.block
      };
      keywordListsRevision++;
      setStorage(CONFIG.KEYWORD_LISTS_KEY, cachedKeywordLists);
      setStorage(CONFIG.KEYWORD_LISTS_TIMESTAMP_KEY, payload.timestamp);
      applyColorFilterToAllItems();
    });
  }

  async function syncAllWithSupabase({ syncAiKeys = Boolean(aiKeySyncPassphrase) } = {}) {
    const [cacheResult, searchesResult, keywordsResult] = await Promise.all([
      syncCacheWithSupabase(),
      syncSearchesWithSupabase(),
      syncKeywordsWithSupabase()
    ]);
    const aiKeysResult = syncAiKeys && isAiKeySyncEnabled()
      ? await syncAiKeysWithSupabase()
      : null;
    setStorage(CONFIG.LAST_SYNC_KEY, Date.now());
    return { cacheResult, searchesResult, keywordsResult, aiKeysResult };
  }

  const LEGACY_GIST_SPECS = [
    {
      kind: 'price_cache',
      fileName: 'vine_price_cache.json',
      storageKey: CONFIG.LEGACY_GIST_ID_KEY
    },
    {
      kind: 'saved_searches',
      fileName: 'vine_saved_searches.json',
      storageKey: CONFIG.LEGACY_GIST_SEARCHES_ID_KEY
    },
    {
      kind: 'keyword_lists',
      fileName: 'vine_keyword_lists.json',
      storageKey: CONFIG.LEGACY_GIST_KEYWORDS_ID_KEY
    }
  ];

  function parseLegacyGithubError(error, fallback) {
    try {
      const body = JSON.parse(error.responseText || '{}');
      return new Error(body.message || fallback);
    } catch (e) {
      return new Error(fallback || error.message || 'GitHub import failed');
    }
  }

  async function legacyGithubRequest(token, endpoint) {
    try {
      const response = await gmFetch({
        method: 'GET',
        url: `https://api.github.com/${endpoint}`,
        headers: {
          'Accept': 'application/vnd.github+json',
          'Authorization': `Bearer ${token}`,
          'X-GitHub-Api-Version': '2022-11-28'
        }
      });
      return JSON.parse(response.responseText || 'null');
    } catch (error) {
      throw parseLegacyGithubError(error, 'Could not read the legacy GitHub Gists');
    }
  }

  async function discoverLegacyGistIds(token) {
    const discovered = {};
    for (let page = 1; page <= 10; page++) {
      const gists = await legacyGithubRequest(token, `gists?per_page=100&page=${page}`);
      if (!Array.isArray(gists) || gists.length === 0) break;

      LEGACY_GIST_SPECS.forEach(spec => {
        if (discovered[spec.kind]) return;
        const gist = gists.find(item => item.files && item.files[spec.fileName]);
        if (gist) discovered[spec.kind] = gist.id;
      });

      if (Object.keys(discovered).length === LEGACY_GIST_SPECS.length || gists.length < 100) {
        break;
      }
    }
    return discovered;
  }

  async function readLegacyGistDocument(token, spec, discoveredId) {
    const candidates = Array.from(new Set([
      getStorage(spec.storageKey, null),
      discoveredId
    ].filter(Boolean)));
    let lastRequestError = null;

    for (const gistId of candidates) {
      let gist;
      try {
        gist = await legacyGithubRequest(token, `gists/${encodeURIComponent(gistId)}`);
      } catch (error) {
        lastRequestError = error;
        continue;
      }
      lastRequestError = null;

      const file = gist && gist.files && gist.files[spec.fileName];
      if (!file) continue;

      let content = file.content || '';
      if (file.truncated) {
        try {
          const raw = await gmFetch({
            method: 'GET',
            url: file.raw_url,
            headers: { 'Authorization': `Bearer ${token}` }
          });
          content = raw.responseText;
        } catch (error) {
          throw parseLegacyGithubError(error, `Could not download ${spec.fileName}`);
        }
      }

      try {
        return content ? JSON.parse(content) : {};
      } catch (error) {
        throw new Error(`${spec.fileName} contains invalid JSON`);
      }
    }
    if (lastRequestError) throw lastRequestError;
    return null;
  }

  const normalizeKeywordArray = (values) => (Array.isArray(values) ? values : [])
    .filter(value => typeof value === 'string' && value.trim())
    .map(value => value.trim().toLowerCase());

  async function importLegacyGithubSync(token) {
    if (!token) throw new Error('Enter the GitHub token used by the previous sync');
    await getValidSyncSession();

    const discoveredIds = await discoverLegacyGistIds(token);
    const entries = await Promise.all(LEGACY_GIST_SPECS.map(async spec => [
      spec.kind,
      await readLegacyGistDocument(token, spec, discoveredIds[spec.kind])
    ]));
    const legacy = Object.fromEntries(entries);
    const foundKinds = entries.filter(([, payload]) => payload !== null).map(([kind]) => kind);
    if (foundKinds.length === 0) {
      throw new Error('No Amazon Vine sync Gists were found for this token');
    }

    const localCache = await getCacheAsync();
    const localSearches = normalizeSearches(getStorage(CONFIG.SAVED_SEARCHES_KEY, []));
    const localSearchTimestamp = getStorage(CONFIG.SAVED_SEARCHES_TIMESTAMP_KEY, 0);
    const localKeywords = getKeywordListsSync();
    const localKeywordTimestamp = getStorage(CONFIG.KEYWORD_LISTS_TIMESTAMP_KEY, 0);
    const migrationTimestamp = Date.now();

    const legacyCache = legacy.price_cache && typeof legacy.price_cache === 'object'
      && !Array.isArray(legacy.price_cache) ? legacy.price_cache : {};
    const legacySearchPayload = Array.isArray(legacy.saved_searches)
      ? { timestamp: 0, searches: legacy.saved_searches }
      : legacy.saved_searches || {};
    const legacyKeywordPayload = legacy.keyword_lists || {};

    const cacheResult = await syncDocument('price_cache', (remoteCache) => {
      const now = Date.now();
      const mergedCache = {};
      [remoteCache, localCache, legacyCache].forEach(cache => {
        if (!cache || typeof cache !== 'object' || Array.isArray(cache)) return;
        Object.entries(cache).forEach(([asin, entry]) => {
          if (!entry || typeof entry !== 'object') return;
          const timestamp = typeof entry.timestamp === 'number' ? entry.timestamp : 0;
          if (now - timestamp > cacheTTL(entry)) return;
          const currentTimestamp = mergedCache[asin]
            && typeof mergedCache[asin].timestamp === 'number'
            ? mergedCache[asin].timestamp
            : 0;
          if (!mergedCache[asin] || timestamp > currentTimestamp) mergedCache[asin] = entry;
        });
      });
      return { payload: mergedCache, count: Object.keys(mergedCache).length };
    }, mergedCache => new Promise(resolve => setCache(mergedCache, resolve)));

    const searchesResult = await syncDocument('saved_searches', (remote) => {
      const mergedSearches = [];
      const seenTerms = new Set();
      [
        localSearches,
        normalizeSearches(legacySearchPayload.searches),
        normalizeSearches(remote.searches)
      ].forEach(searches => searches.forEach(search => {
        const term = search.term.toLowerCase();
        if (seenTerms.has(term)) return;
        seenTerms.add(term);
        mergedSearches.push(search);
      }));
      return {
        payload: {
          timestamp: Math.max(
            migrationTimestamp,
            localSearchTimestamp,
            typeof legacySearchPayload.timestamp === 'number' ? legacySearchPayload.timestamp : 0,
            typeof remote.timestamp === 'number' ? remote.timestamp : 0
          ),
          searches: mergedSearches
        },
        count: mergedSearches.length
      };
    }, payload => {
      setStorage(CONFIG.SAVED_SEARCHES_KEY, payload.searches);
      setStorage(CONFIG.SAVED_SEARCHES_TIMESTAMP_KEY, payload.timestamp);
    });

    const keywordsResult = await syncDocument('keyword_lists', (remote) => {
      const union = (...lists) => Array.from(new Set(lists.flatMap(normalizeKeywordArray)));
      const highlight = union(
        localKeywords.highlight,
        legacyKeywordPayload.highlight,
        remote.highlight
      );
      const block = union(
        localKeywords.block,
        legacyKeywordPayload.block,
        remote.block
      );
      return {
        payload: {
          timestamp: Math.max(
            migrationTimestamp,
            localKeywordTimestamp,
            typeof legacyKeywordPayload.timestamp === 'number' ? legacyKeywordPayload.timestamp : 0,
            typeof remote.timestamp === 'number' ? remote.timestamp : 0
          ),
          highlight,
          block
        },
        count: highlight.length + block.length
      };
    }, payload => {
      cachedKeywordLists = { highlight: payload.highlight, block: payload.block };
      keywordListsRevision++;
      setStorage(CONFIG.KEYWORD_LISTS_KEY, cachedKeywordLists);
      setStorage(CONFIG.KEYWORD_LISTS_TIMESTAMP_KEY, payload.timestamp);
      applyColorFilterToAllItems();
    });

    setStorage(CONFIG.LAST_SYNC_KEY, migrationTimestamp);
    setStorage(CONFIG.LEGACY_GITHUB_IMPORTED_AT_KEY, migrationTimestamp);
    [
      CONFIG.LEGACY_GITHUB_TOKEN_KEY,
      CONFIG.LEGACY_GIST_ID_KEY,
      CONFIG.LEGACY_GIST_SEARCHES_ID_KEY,
      CONFIG.LEGACY_GIST_KEYWORDS_ID_KEY
    ].forEach(deleteStorage);

    return { cacheResult, searchesResult, keywordsResult, foundKinds };
  }


  // Stats dashboard — recomputed on every tab open in one pass over the cache
  // (which can hold tens of thousands of entries: counters only, no sorting).
  function goldPeriodLabel(snapshot) {
    if (!snapshot || !snapshot.periodStart) return 'evaluation period unknown';
    const fmt = (iso) => {
      const d = new Date(iso);
      return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    };
    let days = snapshot.daysRemaining;
    if (typeof days !== 'number' && snapshot.periodEnd) {
      const end = new Date(snapshot.periodEndExclusive || snapshot.periodEnd);
      days = Math.ceil((end.getTime() - Date.now()) / (24 * 60 * 60 * 1000));
    }
    const left = typeof days === 'number' && days >= 0 ? ` (${days} days remaining)` : '';
    return `${fmt(snapshot.periodStart)} – ${fmt(snapshot.periodEnd)}${left}`;
  }

  function renderGoldStatsSection(host, snapshot) {
    if (!host) return;
    host.replaceChildren();
    const wrap = document.createElement('div');
    wrap.className = 'vine-gold-wrap';

    const head = document.createElement('div');
    head.className = 'vine-gold-head';
    const title = document.createElement('div');
    title.className = 'vine-gold-title';
    title.textContent = '🏆 Gold status';
    head.appendChild(title);

    if (!snapshot) {
      const empty = document.createElement('div');
      empty.className = 'vine-gold-note';
      empty.textContent = 'No Gold snapshot yet. Refreshing from your Account and Orders pages… (open /vine/account once if this keeps failing)';
      wrap.appendChild(head);
      wrap.appendChild(empty);
      host.appendChild(wrap);
      return;
    }

    const verdict = goldStatusVerdict(snapshot);
    const pill = document.createElement('span');
    pill.className = 'vine-gold-pill ' + (verdict && verdict.onTrack ? 'ok' : verdict && verdict.atRisk ? 'risk' : 'unknown');
    pill.textContent = !verdict ? 'Gold: unknown'
      : verdict.onTrack ? 'On track for Gold ✓'
      : verdict.atRisk ? 'Gold at risk ⚠'
      : 'Gold: incomplete data';
    head.appendChild(pill);
    wrap.appendChild(head);

    const sub = document.createElement('div');
    sub.className = 'vine-gold-sub';
    const tierText = snapshot.tier ? `${snapshot.tier} · ` : '';
    const updated = snapshot.updatedAt ? new Date(snapshot.updatedAt) : null;
    const updatedText = updated && !Number.isNaN(updated.getTime())
      ? ` · updated ${updated.toLocaleString()}`
      : '';
    sub.textContent = `${tierText}${goldPeriodLabel(snapshot)}${updatedText}`;
    wrap.appendChild(sub);

    if (verdict) {
      verdict.checks.forEach((c) => {
        const row = document.createElement('div');
        row.className = 'vine-gold-row';
        const mark = document.createElement('span');
        mark.className = 'vine-gold-mark ' + (c.ok === null ? 'unknown' : c.ok ? 'ok' : 'risk');
        mark.textContent = c.ok === null ? '?' : c.ok ? '✓' : '✗';
        const label = document.createElement('span');
        label.className = 'vine-gold-row-label';
        label.textContent = c.label;
        const detail = document.createElement('span');
        detail.className = 'vine-gold-row-detail';
        detail.textContent = c.detail;
        row.appendChild(mark);
        row.appendChild(label);
        row.appendChild(detail);
        wrap.appendChild(row);
      });
    }

    const extra = document.createElement('div');
    extra.className = 'vine-gold-note';
    const parts = [];
    if (typeof snapshot.totalReviews === 'number') parts.push(`Total reviews ${snapshot.totalReviews}`);
    if (typeof snapshot.mediaPct === 'number') parts.push(`Reviews with media ${snapshot.mediaPct}% (media helps shoppers decide)`);
    if (snapshot.voiceSince) parts.push(`Vine Voice since ${snapshot.voiceSince}`);
    extra.textContent = parts.join(' · ');
    if (parts.length) wrap.appendChild(extra);

    const actions = document.createElement('div');
    actions.className = 'vine-gold-actions';
    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'vine-btn-secondary vine-gold-refresh';
    refreshBtn.textContent = '↻ Refresh Gold status';
    refreshBtn.addEventListener('click', async () => {
      refreshBtn.disabled = true;
      refreshBtn.textContent = 'Refreshing…';
      const snap = await refreshGoldStatus({ force: true });
      renderGoldStatsSection(host, snap || loadGoldSnapshot());
    });
    actions.appendChild(refreshBtn);
    const accountLink = document.createElement('a');
    accountLink.href = `${amazonBaseUrl()}/vine/account`;
    accountLink.target = '_blank';
    accountLink.rel = 'noopener';
    accountLink.className = 'vine-gold-link';
    accountLink.textContent = 'Open Account page ↗';
    actions.appendChild(accountLink);
    wrap.appendChild(actions);

    host.appendChild(wrap);
  }

  function renderGoldPill(snapshot) {
    try {
      const el = document.getElementById('vine-gold-pill');
      if (!el) return;
      if (!snapshot) {
        el.textContent = 'Gold: —';
        el.className = 'vine-gold-pill-link unknown';
        return;
      }
      const verdict = goldStatusVerdict(snapshot);
      el.className = 'vine-gold-pill-link ' + (verdict && verdict.onTrack ? 'ok' : verdict && verdict.atRisk ? 'risk' : 'unknown');
      const tierBit = snapshot.tier ? `Gold (${snapshot.tier})` : 'Gold';
      const rateBit = typeof snapshot.reviewRate === 'number' ? ` · ${snapshot.reviewRate}%` : '';
      const daysBit = typeof snapshot.daysRemaining === 'number' ? ` · ${snapshot.daysRemaining}d left` : '';
      const statusBit = verdict && verdict.onTrack ? '✓ on track' : verdict && verdict.atRisk ? '⚠ at risk' : '';
      el.textContent = `${tierBit}${rateBit}${daysBit}${statusBit ? ' · ' + statusBit : ''}`;
      el.title = verdict
        ? 'Vine Tools → Stats for the full Gold breakdown'
        : 'Gold status — open Vine Tools → Stats';
    } catch (e) {
      // Pill is decorative; never let it break page features.
    }
  }

  function createGoldPill() {
    try {
      if (document.getElementById('vine-gold-pill')) return;
      const headerContainer = (() => {
        const selectors = ['.vvp-header-links-container', '#vvp-header-links', '.vvp-header'];
        for (const sel of selectors) {
          const el = document.querySelector(sel);
          if (el) return el;
        }
        return null;
      })();
      if (!headerContainer) return;
      const li = document.createElement('li');
      li.className = 'vvp-header-link';
      const a = document.createElement('a');
      a.id = 'vine-gold-pill';
      a.href = 'javascript:void(0)';
      a.setAttribute('role', 'button');
      a.className = 'vine-gold-pill-link unknown';
      a.textContent = 'Gold: —';
      a.addEventListener('click', (e) => {
        e.preventDefault();
        try { openSettingsModal && openSettingsModal(); } catch (err) { /* noop */ }
        setTimeout(() => {
          try {
            const tab = document.querySelector('#tab-stats');
            if (tab) tab.click();
          } catch (err) { /* noop */ }
        }, 60);
      });
      li.appendChild(a);
      headerContainer.appendChild(li);
      renderGoldPill(loadGoldSnapshot());
    } catch (e) {
      console.warn('[Vine] Gold pill skipped:', e);
    }
  }

  // ---- Gold tier tracker (My Vine status on the Account page) ----
  // Gold needs, per evaluation period: 80+ items ordered, a 90% review-to-order
  // ratio, and an Excellent insightfulness score. The Account page shows the
  // period and those metrics; the Orders page carries the per-item dates the
  // Account page lacks, so the "ordered this period" count is derived from
  // /vine/orders timestamps. Snapshots persist locally so the header pill and
  // the Stats tab can show last-known status on any Vine page.
  const GOLD_TARGETS = {
    minOrders: 80,
    minReviewRate: 90,
    requiredInsightfulness: 'Excellent'
  };
  const INSIGHTFULNESS_ORDER = ['Needs Improvement', 'Fair', 'Good', 'Excellent'];
  const GOLD_STATUS_TTL_MS = 6 * 60 * 60 * 1000; // refresh at most every 6h per device

  function parseAccountDate(text) {
    // "Dec 19, 2026", "Jun 18, 2027", "June 19, 2026 — ..." etc.
    const months = {
      jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
      jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11
    };
    const m = String(text || '').match(
      /\b(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/i
    );
    if (!m) return null;
    const month = months[m[1].slice(0, 3).toLowerCase()];
    const day = parseInt(m[2], 10);
    const year = parseInt(m[3], 10);
    if (month === undefined || !day || !year) return null;
    const d = new Date(year, month, day);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  function parseAccountPeriod(text) {
    // "Dec 19, 2026 to Jun 18, 2027" or "Dec 19, 2026 - Jun 18, 2027"
    const dateRe = '(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4}';
    const m = String(text || '').match(new RegExp(`(${dateRe})[^0-9A-Za-z]{0,12}(${dateRe})`, 'i'));
    if (!m) return null;
    const start = parseAccountDate(m[1]);
    const end = parseAccountDate(m[2]);
    if (!start || !end || end <= start) return null;
    // Amazon shows the end date inclusively; store an exclusive bound.
    const endExclusive = new Date(end);
    endExclusive.setDate(endExclusive.getDate() + 1);
    return { start, end, endExclusive };
  }

  function extractGoldAccountFromDoc(doc) {
    const text = doc && doc.body ? (doc.body.innerText || doc.body.textContent || '') : '';
    const flat = text.replace(/\s+/g, ' ');

    const period = parseAccountPeriod(flat);
    const daysMatch = flat.match(/\(\s*(\d+)\s+days?\s+remaining\s*\)/i);

    let tier = null;
    const tierMatch = flat.match(/My Vine status\s+(Gold|Silver)\b/i);
    if (tierMatch) tier = tierMatch[1][0].toUpperCase() + tierMatch[1].slice(1).toLowerCase();

    const totalMatch = flat.match(/Total Reviews\s+(\d[\d,]*)/i);
    const rateMatch = flat.match(/Review-to-order ratio\s+(\d+(?:\.\d+)?)\s*%/i);
    const insightMatch = flat.match(/Review insightfulness score\s+(Needs Improvement|Excellent|Good|Fair)\b/i);
    const mediaMatch = flat.match(/Reviews with media\s+(\d+(?:\.\d+)?)\s*%/i);
    const sinceMatch = flat.match(/Vine Voice since[:\s]*([A-Za-z]+\.?\s+\d{1,2},?\s+\d{4})/i);

    if (!period && !tier && !totalMatch && !rateMatch) return null;

    return {
      tier,
      periodStart: period ? period.start.toISOString() : null,
      periodEnd: period ? period.end.toISOString() : null,
      daysRemaining: daysMatch ? parseInt(daysMatch[1], 10) : null,
      totalReviews: totalMatch ? parseInt(totalMatch[1].replace(/,/g, ''), 10) : null,
      reviewRate: rateMatch ? parseFloat(rateMatch[1]) : null,
      insightfulness: insightMatch ? insightMatch[1] : null,
      mediaPct: mediaMatch ? parseFloat(mediaMatch[1]) : null,
      voiceSince: sinceMatch ? sinceMatch[1].trim() : null
    };
  }

  function extractOrderTimestampsFromDoc(doc) {
    const stamps = [];
    if (!doc || !doc.querySelectorAll) return stamps;
    doc.querySelectorAll('[data-order-timestamp]').forEach(el => {
      const raw = el.getAttribute('data-order-timestamp');
      const n = raw ? parseInt(raw, 10) : NaN;
      if (Number.isFinite(n) && n > 0) stamps.push(n);
    });
    if (stamps.length) return stamps;
    // Fallback: visible "M/D/YYYY" or "Mon D, YYYY" dates inside order rows.
    const rows = doc.querySelectorAll(
      'tr.vvp-orders-table--row, .vvp-orders-list-item, .vvp-orders-tab-content .vvp-item-tile, [data-testid="order-row"]'
    );
    rows.forEach(row => {
      const t = row.innerText || row.textContent || '';
      const slash = t.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/);
      if (slash) {
        const d = new Date(+slash[3], +slash[1] - 1, +slash[2]);
        if (!Number.isNaN(d.getTime())) stamps.push(d.getTime());
        return;
      }
      const named = t.match(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})\b/i);
      if (named) {
        const d = parseAccountDate(named[0]);
        if (d) stamps.push(d.getTime());
      }
    });
    return stamps;
  }

  function countOrdersInPeriod(timestamps, periodStartIso, periodEndExclusiveIso) {
    if (!periodStartIso) return null;
    const start = new Date(periodStartIso).getTime();
    if (Number.isNaN(start)) return null;
    const end = periodEndExclusiveIso ? new Date(periodEndExclusiveIso).getTime() : Infinity;
    let n = 0;
    (timestamps || []).forEach(ts => { if (ts >= start && ts < end) n++; });
    return n;
  }

  function goldStatusVerdict(snapshot) {
    if (!snapshot) return null;
    const checks = [];
    const ordersKnown = typeof snapshot.ordersThisPeriod === 'number';
    checks.push({
      key: 'orders',
      label: `Ordered ${GOLD_TARGETS.minOrders}+`,
      ok: ordersKnown ? snapshot.ordersThisPeriod >= GOLD_TARGETS.minOrders : null,
      detail: ordersKnown
        ? `${snapshot.ordersThisPeriod} ordered this period`
        : 'order count unknown — open Vine Orders'
    });
    checks.push({
      key: 'rate',
      label: `Review rate ${GOLD_TARGETS.minReviewRate}%+`,
      ok: typeof snapshot.reviewRate === 'number' ? snapshot.reviewRate >= GOLD_TARGETS.minReviewRate : null,
      detail: typeof snapshot.reviewRate === 'number'
        ? `${snapshot.reviewRate}% reviewed`
        : 'review rate unknown'
    });
    const idx = INSIGHTFULNESS_ORDER.indexOf(snapshot.insightfulness || '');
    const reqIdx = INSIGHTFULNESS_ORDER.indexOf(GOLD_TARGETS.requiredInsightfulness);
    checks.push({
      key: 'insight',
      label: `Insightfulness ${GOLD_TARGETS.requiredInsightfulness}`,
      ok: idx >= 0 ? idx >= reqIdx : null,
      detail: snapshot.insightfulness || 'insightfulness unknown'
    });
    const known = checks.filter(c => c.ok !== null);
    const onTrack = known.length === checks.length && known.every(c => c.ok);
    const atRisk = known.some(c => !c.ok);
    return { checks, onTrack, atRisk, complete: known.length === checks.length };
  }

  function loadGoldSnapshot() {
    const snap = getStorage(CONFIG.GOLD_STATUS_KEY, null);
    if (!snap || typeof snap !== 'object') return null;
    return snap;
  }

  function saveGoldSnapshot(patch) {
    try {
      const prev = loadGoldSnapshot() || {};
      const merged = { ...prev, ...patch, updatedAt: new Date().toISOString() };
      setStorage(CONFIG.GOLD_STATUS_KEY, merged);
      setStorage(CONFIG.GOLD_STATUS_UPDATED_KEY, Date.now());
      renderGoldPill(merged);
      return merged;
    } catch (e) {
      console.warn('[Vine] Could not save Gold status snapshot:', e);
      return loadGoldSnapshot();
    }
  }

  function amazonBaseUrl() {
    return window.location.origin && window.location.origin.includes('amazon.')
      ? window.location.origin
      : 'https://www.amazon.com';
  }

  async function fetchTextWithThrottle(url) {
    if (isThrottled()) throw new Error('Amazon throttling — try again shortly');
    let response;
    try {
      response = await gmFetch({ method: 'GET', url, timeout: 30000 });
    } catch (e) {
      if (e && (e.status === 429 || e.status === 503)) {
        tripThrottle(parseRetryAfterMs(e.responseHeaders || ''), `HTTP ${e.status}`);
      }
      throw e;
    }
    const html = response.responseText || '';
    if (looksLikeRobotCheck(html)) {
      tripThrottle(null, 'robot check');
      throw new Error('Amazon robot check — open the Account page in this browser');
    }
    noteFetchSuccess();
    return html;
  }

  function parseHtmlDoc(html) {
    return new DOMParser().parseFromString(html, 'text/html');
  }

  async function fetchGoldAccountSnapshot() {
    const html = await fetchTextWithThrottle(`${amazonBaseUrl()}/vine/account`);
    const parsed = extractGoldAccountFromDoc(parseHtmlDoc(html));
    if (!parsed) throw new Error('Gold metrics not found on the Account page (layout may have changed)');
    const patch = { ...parsed };
    if (patch.periodStart) {
      const endExclusive = new Date(patch.periodEnd);
      endExclusive.setDate(endExclusive.getDate() + 1);
      patch.periodEndExclusive = endExclusive.toISOString();
    }
    return patch;
  }

  async function fetchOrdersThisPeriod(periodStartIso, periodEndExclusiveIso) {
    const base = `${amazonBaseUrl()}/vine/orders`;
    let all = [];
    let pageNum = 1;
    const maxPages = 10;
    while (pageNum <= maxPages) {
      const url = pageNum === 1 ? base : `${base}?page=${pageNum}`;
      const html = await fetchTextWithThrottle(url);
      const doc = parseHtmlDoc(html);
      const stamps = extractOrderTimestampsFromDoc(doc);
      if (!stamps.length) break;
      all = all.concat(stamps);
      const hrefs = Array.from(doc.querySelectorAll('ul.a-pagination a[href*="page="]'))
        .map(a => a.getAttribute('href') || '');
      let maxPage = 1;
      hrefs.forEach(href => {
        const m = href.match(/[?&]page=(\d+)/);
        if (m) maxPage = Math.max(maxPage, parseInt(m[1], 10));
      });
      if (pageNum >= maxPage) break;
      pageNum++;
    }
    if (!all.length) return null;
    return countOrdersInPeriod(all, periodStartIso, periodEndExclusiveIso);
  }

  async function refreshGoldStatus({ force = false } = {}) {
    if (goldRefreshInFlight) return goldRefreshInFlight;
    goldRefreshInFlight = (async () => {
      try {
        const last = getStorage(CONFIG.GOLD_STATUS_UPDATED_KEY, 0) || 0;
        if (!force && Date.now() - last < GOLD_STATUS_TTL_MS) {
          return loadGoldSnapshot();
        }
        const account = await fetchGoldAccountSnapshot();
        saveGoldSnapshot(account);
        let merged = loadGoldSnapshot();
        if (account.periodStart) {
          const count = await fetchOrdersThisPeriod(account.periodStart, account.periodEndExclusive);
          if (typeof count === 'number') {
            saveGoldSnapshot({ ordersThisPeriod: count, ordersScannedAt: new Date().toISOString() });
            merged = loadGoldSnapshot();
          }
        }
        return merged;
      } catch (e) {
        console.warn('[Vine] Gold status refresh failed:', e);
        return loadGoldSnapshot();
      } finally {
        goldRefreshInFlight = null;
      }
    })();
    return goldRefreshInFlight;
  }
  let goldRefreshInFlight = null;

  function renderStatsTab(container) {
    if (!container) return;
    flushCacheUpdates(); // include debounced writes
    getCache((cache) => {
      const now = Date.now();
      const DAY = 24 * 60 * 60 * 1000;
      const startOfToday = new Date().setHours(0, 0, 0, 0);

      let total = 0;
      const ageBuckets = { '< 1 day': 0, '1–3 days': 0, '3–7 days': 0 };
      let seenToday = 0;
      let seenThisWeek = 0;
      const priceBuckets = [
        { label: '$0–10', min: 0, max: 10, count: 0 },
        { label: '$10–25', min: 10, max: 25, count: 0 },
        { label: '$25–50', min: 25, max: 50, count: 0 },
        { label: '$50–100', min: 50, max: 100, count: 0 },
        { label: '$100–200', min: 100, max: 200, count: 0 },
        { label: '$200+', min: 200, max: Infinity, count: 0 }
      ];

      for (const asin in cache) {
        const entry = cache[asin];
        if (!entry || typeof entry.timestamp !== 'number') continue;
        const age = now - entry.timestamp;
        if (age > cacheTTL(entry)) continue;
        total++;
        if (age < DAY) ageBuckets['< 1 day']++;
        else if (age < 3 * DAY) ageBuckets['1–3 days']++;
        else ageBuckets['3–7 days']++;
        if (entry.isSeen !== false) {
          if (entry.timestamp >= startOfToday) seenToday++;
          if (age <= 7 * DAY) seenThisWeek++;
        }
        const price = typeof entry.price === 'number' ? entry.price : parseFloat(entry.price);
        if (!isNaN(price)) {
          const bucket = priceBuckets.find(b => price >= b.min && price < b.max);
          if (bucket) bucket.count++;
        }
      }

      const pageItems = tileRegistry.filter(t => t.isConnected);
      let pageHidden = 0;
      pageItems.forEach(item => {
        const s = tileStates.get(item);
        if (s && s.hidden) pageHidden++;
      });

      container.replaceChildren();

      // Gold tracker renders synchronously from the last saved snapshot;
      // the refresh below updates it once fresh Account/Orders data lands.
      const goldHost = document.createElement('div');
      goldHost.id = 'vine-gold-stats-host';
      container.appendChild(goldHost);
      renderGoldStatsSection(goldHost, loadGoldSnapshot());
      refreshGoldStatus().then((snap) => {
        if (snap && goldHost.isConnected) renderGoldStatsSection(goldHost, snap);
      });

      const addHeading = (text) => {
        const h = document.createElement('div');
        h.style.cssText = 'font-weight: 600; color: var(--vine-fg); margin: 16px 0 8px;';
        h.textContent = text;
        container.appendChild(h);
      };
      const addLine = (label, value) => {
        const row = document.createElement('div');
        row.style.cssText = 'display: flex; justify-content: space-between; padding: 4px 0; font-size: 13px; color: var(--vine-fg-muted);';
        const l = document.createElement('span');
        l.textContent = label;
        const v = document.createElement('span');
        v.style.cssText = 'font-weight: 600; color: var(--vine-fg);';
        v.textContent = value;
        row.appendChild(l);
        row.appendChild(v);
        container.appendChild(row);
      };

      addHeading('📦 Price Cache');
      addLine('Cached items', String(total));
      Object.entries(ageBuckets).forEach(([label, count]) => addLine(`Age ${label}`, String(count)));
      addLine('Seen today', String(seenToday));
      addLine('Seen this week', String(seenThisWeek));

      addHeading('💰 Price Distribution');
      const maxCount = Math.max(1, ...priceBuckets.map(b => b.count));
      priceBuckets.forEach(({ label, min, count }) => {
        const row = document.createElement('div');
        row.style.cssText = 'display: flex; align-items: center; gap: 8px; padding: 2px 0; font-size: 12px;';
        const l = document.createElement('span');
        l.style.cssText = 'width: 70px; color: var(--vine-fg-muted); flex-shrink: 0;';
        l.textContent = label;
        const barWrap = document.createElement('div');
        barWrap.style.cssText = 'flex: 1; background: var(--vine-surface); border-radius: 3px; height: 14px;';
        const bar = document.createElement('div');
        const color = getPriceColorSync(min + 0.01);
        const barColor = color === 'green' ? '#046044' : color === 'yellow' ? '#FFD814' : '#B12704';
        bar.style.cssText = `width: ${Math.round(count / maxCount * 100)}%; background: ${barColor}; height: 100%; border-radius: 3px; min-width: ${count > 0 ? 2 : 0}px;`;
        barWrap.appendChild(bar);
        const c = document.createElement('span');
        c.style.cssText = 'width: 50px; text-align: right; color: var(--vine-fg); font-weight: 600;';
        c.textContent = String(count);
        row.appendChild(l);
        row.appendChild(barWrap);
        row.appendChild(c);
        container.appendChild(row);
      });

      addHeading('📄 Current Page');
      if (pageItems.length === 0) {
        addLine('Items', 'n/a (not on an items page)');
      } else {
        addLine('Items processed', String(pageItems.length));
        addLine('Visible', String(pageItems.length - pageHidden));
        addLine('Hidden by filters', String(pageHidden));
      }
    });
  }

  // Settings UI
  function createSettingsUI() {
    function findHeaderContainer() {
      // Try multiple selectors for desktop and mobile
      const selectors = [
        '.vvp-header-links-container',  // Desktop
        '#vvp-header-links',             // Mobile variant
        '.vvp-header',                   // Mobile header
        'nav[role="navigation"]',       // Generic mobile nav
        '#nav-main',                     // Amazon mobile nav
      ];

      for (const selector of selectors) {
        const element = document.querySelector(selector);
        if (element) {
          return element;
        }
      }

      return null;
    }

    function addSettingsLink() {
      const headerContainer = findHeaderContainer();
      if (!headerContainer) {
        return false;
      }

      // Check if already added
      if (document.getElementById('vvp-price-settings-link')) {
        return true;
      }

      const settingsLi = document.createElement('li');
      settingsLi.id = 'vvp-price-settings-link';
      settingsLi.className = 'vvp-header-link';

      const settingsLink = document.createElement('a');
      settingsLink.href = 'javascript:void(0)';
      settingsLink.role = 'button';
      settingsLink.className = 'a-popover-trigger a-declarative';
      settingsLink.textContent = 'Vine Tools';
      settingsLink.style.cursor = 'pointer';

      settingsLink.addEventListener('click', (e) => {
        e.preventDefault();
        openSettingsModal();
      });

      settingsLi.appendChild(settingsLink);
      headerContainer.appendChild(settingsLi);
      document.body.classList.add('vine-has-header-link');
      return true;
    }

    // Floating Action Button (FAB) fallback for mobile
    function createFloatingButton() {
      // Check if already exists
      if (document.getElementById('vine-fab-button')) {
        return;
      }

      const fab = document.createElement('button');
      fab.id = 'vine-fab-button';
      fab.className = 'vine-fab';
      fab.setAttribute('aria-label', 'Open Vine Tools');
      fab.innerHTML = '⚙️';
      fab.title = 'Vine Tools';

      fab.addEventListener('click', (e) => {
        e.preventDefault();
        openSettingsModal();
      });

      document.body.appendChild(fab);
    }

    openSettingsModal = function () {
      if (settingsModal) {
        closeSettingsModal();
        return;
      }

      settingsModalPrevFocus = document.activeElement;
      document.body.style.overflow = 'hidden';

      settingsModal = document.createElement('div');
      settingsModal.id = 'vine-settings-modal';
      settingsModal.style.cssText = `
        position: fixed;
        top: 0;
        left: 0;
        right: 0;
        bottom: 0;
        background: rgba(0, 0, 0, 0.6);
        z-index: 10001;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 10px;
        overflow-y: auto;
      `;

      const dialog = document.createElement('div');
      dialog.className = 'vine-settings-dialog';
      dialog.setAttribute('role', 'dialog');
      dialog.setAttribute('aria-modal', 'true');
      dialog.setAttribute('aria-labelledby', 'vine-modal-title');
      dialog.style.cssText = `
        background: #fff;
        border: 1px solid #D5D9D9;
        border-radius: 8px;
        box-shadow: 0 8px 32px rgba(0, 0, 0, 0.2);
        max-width: 600px;
        width: 100%;
        max-height: 90vh;
        overflow-y: auto;
        position: relative;
        margin: auto;
        padding: 20px;
      `;

      let thresholds = getStorage(CONFIG.THRESHOLDS_KEY, CONFIG.DEFAULT_THRESHOLDS);

      // Migrate old format to new format
      if (thresholds.HIGH !== undefined && thresholds.MEDIUM !== undefined) {
        thresholds = {
          GREEN_MIN: thresholds.HIGH,
          YELLOW_MIN: thresholds.MEDIUM,
          RED_MAX: thresholds.MEDIUM - 0.01
        };
        setStorage(CONFIG.THRESHOLDS_KEY, thresholds);
      }

      // Ensure all required fields exist
      if (thresholds.GREEN_MIN == null) thresholds.GREEN_MIN = CONFIG.DEFAULT_THRESHOLDS.GREEN_MIN;
      if (thresholds.YELLOW_MIN == null) thresholds.YELLOW_MIN = CONFIG.DEFAULT_THRESHOLDS.YELLOW_MIN;
      if (thresholds.RED_MAX == null) thresholds.RED_MAX = CONFIG.DEFAULT_THRESHOLDS.RED_MAX;

      // Keep the badge-coloring hot path in step with what the modal shows —
      // otherwise migrated/backfilled values only take effect after a Save.
      cachedThresholds = thresholds;

      const autoAdvanceEnabled = getStorage(CONFIG.AUTO_ADVANCE_KEY, false);
      const savedAutoAdvanceDelaySeconds = getStorage(CONFIG.AUTO_ADVANCE_DELAY_KEY, null);
      const pageSyncDotMode = getStorage(CONFIG.PAGE_SYNC_DOT_MODE_KEY, 'corner');
      const savedSearches = getStorage(CONFIG.SAVED_SEARCHES_KEY, []);
      const syncSession = getStoredSyncSession();
      const syncConfigured = isSupabaseSyncConfigured();
      const lastSyncTime = getStorage(CONFIG.LAST_SYNC_KEY, 0);
      const aiProvider = getStorage(CONFIG.AI_PROVIDER, 'openai');
      const externalLinks = getStorage(CONFIG.EXTERNAL_LINKS_KEY, true);
      const infiniteScrollEnabled = getStorage(CONFIG.INFINITE_SCROLL_KEY, false);

      dialog.innerHTML = `
        <div class="vine-modal-header">
          <h2 id="vine-modal-title" class="vine-modal-title">Vine Tools <span class="vine-modal-version">v${GM_info.script.version}</span></h2>
          <button type="button" id="vine-modal-close" class="vine-modal-close-btn" aria-label="Close settings">✕</button>
        </div>

        <div class="vine-tabs" role="tablist">
          <button type="button" id="tab-searches" class="vine-tab" role="tab">Saved Searches</button>
          <button type="button" id="tab-keywords" class="vine-tab" role="tab">Keywords</button>
          <button type="button" id="tab-stats" class="vine-tab" role="tab">Stats</button>
          <button type="button" id="tab-sync" class="vine-tab" role="tab">Cloud Sync</button>
          <button type="button" id="tab-price" class="vine-tab" role="tab">Price Settings</button>
          <button type="button" id="tab-shortcuts" class="vine-tab" role="tab">Shortcuts</button>
        </div>

        <div id="content-price" class="vine-tab-content" style="display: none;">
          <div style="margin-bottom: 24px;">
          <label style="display: block; margin-bottom: 8px; font-weight: 600; color: var(--vine-fg);">Price Ranges</label>
          <div style="margin-bottom: 12px;">
            <label style="display: block; margin-bottom: 4px; color: var(--vine-fg-muted);">🟢 Green (minimum): $</label>
            <input type="number" id="vine-green-min" value="${thresholds.GREEN_MIN}" step="0.01"
              style="width: 100%; padding: 8px; border: 1px solid var(--vine-border); border-radius: 6px; font-size: 14px;">
            <div style="font-size: 11px; color: var(--vine-fg-muted); margin-top: 2px;">Items $${thresholds.GREEN_MIN} and above</div>
          </div>
          <div style="margin-bottom: 12px;">
            <label style="display: block; margin-bottom: 4px; color: var(--vine-fg-muted);">🟡 Yellow (minimum): $</label>
            <input type="number" id="vine-yellow-min" value="${thresholds.YELLOW_MIN}" step="0.01"
              style="width: 100%; padding: 8px; border: 1px solid var(--vine-border); border-radius: 6px; font-size: 14px;">
            <div style="font-size: 11px; color: var(--vine-fg-muted); margin-top: 2px;">Items $${thresholds.YELLOW_MIN} to $${(thresholds.GREEN_MIN - 0.01).toFixed(2)}</div>
          </div>
          <div style="margin-bottom: 12px;">
            <label style="display: block; margin-bottom: 4px; color: var(--vine-fg-muted);">🔴 Red (maximum): $</label>
            <input type="number" id="vine-red-max" value="${thresholds.RED_MAX}" step="0.01"
              style="width: 100%; padding: 8px; border: 1px solid var(--vine-border); border-radius: 6px; font-size: 14px;">
            <div style="font-size: 11px; color: var(--vine-fg-muted); margin-top: 2px;">Items below $${(thresholds.YELLOW_MIN).toFixed(2)}</div>
          </div>
          <div style="font-size: 12px; color: var(--vine-fg-muted); margin-top: 8px; padding: 8px; background: var(--vine-surface); border-radius: 4px;">
            <div><strong>Current ranges:</strong></div>
            <div>🟢 Green: $${thresholds.GREEN_MIN}+</div>
            <div>🟡 Yellow: $${thresholds.YELLOW_MIN} - $${(thresholds.GREEN_MIN - 0.01).toFixed(2)}</div>
            <div>🔴 Red: Below $${thresholds.YELLOW_MIN}</div>
          </div>
        </div>



        <div style="margin-bottom: 24px;">
          <label style="display: flex; align-items: center; cursor: pointer;">
            <input type="checkbox" id="vine-auto-advance" ${autoAdvanceEnabled ? 'checked' : ''} 
              style="margin-right: 8px; width: 18px; height: 18px;">
            <span style="font-weight: 600; color: var(--vine-fg);">Auto-advance when all items hidden</span>
          </label>
          <div style="font-size: 12px; color: var(--vine-fg-muted); margin-top: 4px; margin-left: 26px;">
            Automatically go to the next page when all items on the current page are hidden
          </div>
          <div style="margin-top: 8px; margin-left: 26px; display: flex; align-items: center; gap: 8px;">
            <label for="vine-auto-advance-delay" style="font-size: 13px; color: var(--vine-fg);">Delay before advancing (seconds):</label>
            <input type="number" id="vine-auto-advance-delay" min="0" max="10" step="0.1"
              value="${savedAutoAdvanceDelaySeconds === null ? '' : savedAutoAdvanceDelaySeconds}"
              placeholder="0.8"
              style="width: 90px; padding: 6px; border: 1px solid var(--vine-border); border-radius: 6px; font-size: 14px;">
          </div>
          <div style="font-size: 12px; color: var(--vine-fg-muted); margin-top: 4px; margin-left: 26px;">
            0 = random 0.4-1.2s (default feel). Lower is faster; 10 = slowest.
          </div>
        </div>

        <div style="margin-bottom: 24px;">
          <label style="display: flex; align-items: center; cursor: pointer;">
            <input type="checkbox" id="vine-infinite-scroll" ${infiniteScrollEnabled ? 'checked' : ''}
              style="margin-right: 8px; width: 18px; height: 18px;">
            <span style="font-weight: 600; color: var(--vine-fg);">Infinite scroll</span>
          </label>
          <div style="font-size: 12px; color: var(--vine-fg-muted); margin-top: 4px; margin-left: 26px;">
            Load the next page inline when you near the bottom (replaces auto-advance)
          </div>
        </div>

        <div style="margin-bottom: 24px;">
          <label style="display: block; font-weight: 600; color: var(--vine-fg); margin-bottom: 4px;">Page sync dot position</label>
          <label style="display: flex; align-items: center; cursor: pointer; margin-left: 26px;">
            <input type="radio" name="vine-page-sync-dot-mode" value="corner" ${pageSyncDotMode !== 'cursor' ? 'checked' : ''}
              style="margin-right: 8px;">
            <span style="color: var(--vine-fg);">Bottom-right corner (always visible)</span>
          </label>
          <label style="display: flex; align-items: center; cursor: pointer; margin-left: 26px; margin-top: 4px;">
            <input type="radio" name="vine-page-sync-dot-mode" value="cursor" ${pageSyncDotMode === 'cursor' ? 'checked' : ''}
              style="margin-right: 8px;">
            <span style="color: var(--vine-fg);">Follow cursor on queue pages</span>
          </label>
          <div style="font-size: 12px; color: var(--vine-fg-muted); margin-top: 4px; margin-left: 26px;">
            Cursor mode parks the dot just right of the pointer on vine-items queue pages; everywhere else it stays in the corner.
          </div>
        </div>

        <div style="margin-bottom: 24px;">
          <label style="display: flex; align-items: center; cursor: pointer;">
            <input type="checkbox" id="vine-external-links" ${externalLinks ? 'checked' : ''}
              style="margin-right: 8px; width: 18px; height: 18px;">
            <span style="font-weight: 600; color: var(--vine-fg);">Show price-check links on badges</span>
          </label>
          <div style="font-size: 12px; color: var(--vine-fg-muted); margin-top: 4px; margin-left: 26px;">
            K = Keepa, C = CamelCamelCamel, G = Google search (applies to newly loaded items)
          </div>
        </div>

        <div style="margin-bottom: 24px; padding-top: 24px; border-top: 1px solid var(--vine-border);">
          <label style="display: block; margin-bottom: 8px; font-weight: 600; color: var(--vine-fg);">AI Review Generator</label>
          <div style="margin-bottom: 12px;">
            <label style="display: block; margin-bottom: 4px; color: var(--vine-fg-muted);">AI Provider:</label>
            <select id="vine-ai-provider" style="width: 100%; padding: 8px; border: 1px solid var(--vine-border); border-radius: 6px; font-size: 14px; background: var(--vine-bg); color: var(--vine-fg);">
              <option value="openai" ${aiProvider === 'openai' ? 'selected' : ''}>OpenAI</option>
              <option value="deepseek" ${aiProvider === 'deepseek' ? 'selected' : ''}>DeepSeek</option>
              <option value="claude" ${aiProvider === 'claude' ? 'selected' : ''}>Claude (Anthropic)</option>
            </select>
          </div>
          <div id="vine-openai-section" style="margin-bottom: 12px; ${aiProvider !== 'openai' ? 'display: none;' : ''}">
            <label style="display: block; margin-bottom: 4px; color: var(--vine-fg-muted);">OpenAI API Key:</label>
            <input type="password" id="vine-openai-key"
              placeholder="sk-..."
              style="width: 100%; padding: 8px; border: 1px solid var(--vine-border); border-radius: 6px; font-size: 14px;">
            <label style="display: block; margin: 8px 0 4px; color: var(--vine-fg-muted);">OpenAI Model:</label>
            <input type="text" id="vine-openai-model" placeholder="gpt-4o-mini" style="width: 100%; padding: 8px; border: 1px solid var(--vine-border); border-radius: 6px; font-size: 14px;">
            <div style="font-size: 12px; color: var(--vine-fg-muted); margin-top: 4px;">
              Get your key at <a href="https://platform.openai.com/api-keys" target="_blank" style="color: var(--vine-link);">platform.openai.com</a>
            </div>
          </div>
          <div id="vine-claude-section" style="margin-bottom: 12px; ${aiProvider !== 'claude' ? 'display: none;' : ''}">
            <label style="display: block; margin-bottom: 4px; color: var(--vine-fg-muted);">Anthropic API Key:</label>
            <input type="password" id="vine-claude-key"
              placeholder="sk-ant-..."
              style="width: 100%; padding: 8px; border: 1px solid var(--vine-border); border-radius: 6px; font-size: 14px; margin-bottom: 8px;">
            <label style="display: block; margin-bottom: 4px; color: var(--vine-fg-muted);">Claude Model:</label>
            <input type="text" id="vine-claude-model"
              placeholder="claude-opus-4-8"
              style="width: 100%; padding: 8px; border: 1px solid var(--vine-border); border-radius: 6px; font-size: 14px;">
            <div style="font-size: 12px; color: var(--vine-fg-muted); margin-top: 4px;">
              Get your key at <a href="https://platform.claude.com/" target="_blank" style="color: var(--vine-link);">platform.claude.com</a>
            </div>
          </div>
          <div id="vine-deepseek-section" style="margin-bottom: 12px; ${aiProvider !== 'deepseek' ? 'display: none;' : ''}">
            <label style="display: block; margin-bottom: 4px; color: var(--vine-fg-muted);">DeepSeek API Key:</label>
            <input type="password" id="vine-deepseek-key"
              placeholder="sk-..."
              style="width: 100%; padding: 8px; border: 1px solid var(--vine-border); border-radius: 6px; font-size: 14px; margin-bottom: 8px;">
            <label style="display: block; margin-bottom: 4px; color: var(--vine-fg-muted);">DeepSeek Model:</label>
            <input type="text" id="vine-deepseek-model"
              placeholder="deepseek-v4-flash"
              style="width: 100%; padding: 8px; border: 1px solid var(--vine-border); border-radius: 6px; font-size: 14px;">
            <div style="font-size: 12px; color: var(--vine-fg-muted); margin-top: 4px;">
              Get your key at <a href="https://platform.deepseek.com/api-keys" target="_blank" style="color: var(--vine-link);">platform.deepseek.com</a>
            </div>
          </div>
        </div>

        <div style="margin-bottom: 24px;">
          <button type="button" id="vine-save-btn" class="vine-btn-primary" style="width: 100%;">Save Settings</button>
          <div style="display: flex; justify-content: flex-end; margin-top: 12px;">
            <button type="button" id="vine-clear-cache-btn" class="vine-btn-link-danger">Clear cached prices</button>
          </div>
        </div>
        </div>

        <div id="content-searches" class="vine-tab-content">
          <div style="margin-bottom: 20px;">
            <label style="display: block; margin-bottom: 8px; font-weight: 600; color: var(--vine-fg);">Add New Search</label>
            <div style="display: flex; gap: 8px;">
              <input type="text" id="new-search-term" placeholder="Enter search term (e.g. 'laptop', 'headphones')"
                style="flex: 1; padding: 8px; border: 1px solid var(--vine-border); border-radius: 6px; font-size: 14px;">
              <button type="button" id="add-search-btn" class="vine-btn-primary" style="white-space: nowrap;">Add Search</button>
            </div>
          </div>

          <div style="margin-bottom: 16px;">
            <label style="display: block; margin-bottom: 12px; font-weight: 600; color: var(--vine-fg);">Your Saved Searches</label>
            <div id="saved-searches-list" style="display: flex; flex-direction: column; gap: 8px;">
              ${savedSearches.length === 0 ? '<div style="padding: 20px; text-align: center; color: var(--vine-fg-muted); background: var(--vine-surface); border-radius: 6px;">No saved searches yet. Add one above!</div>' : ''}
            </div>
          </div>
        </div>

        <div id="content-keywords" class="vine-tab-content" style="display: none;">
          <div style="margin-bottom: 24px;">
            <label style="display: block; margin-bottom: 4px; font-weight: 600; color: var(--vine-fg);">✨ Highlight Keywords</label>
            <div style="font-size: 12px; color: var(--vine-fg-muted); margin-bottom: 8px;">Items whose title contains one of these get an orange glow.</div>
            <div style="display: flex; gap: 8px; margin-bottom: 8px;">
              <input type="text" id="vine-kw-highlight-input" placeholder="e.g. 'ssd', 'torque wrench'"
                style="flex: 1; padding: 8px; border: 1px solid var(--vine-border); border-radius: 6px; font-size: 14px;">
              <button type="button" id="vine-kw-highlight-add" class="vine-btn-primary" style="white-space: nowrap;">Add</button>
            </div>
            <div id="vine-kw-highlight-list" class="vine-kw-chips"></div>
          </div>
          <div style="margin-bottom: 16px;">
            <label style="display: block; margin-bottom: 4px; font-weight: 600; color: var(--vine-fg);">🚫 Block Keywords</label>
            <div style="font-size: 12px; color: var(--vine-fg-muted); margin-bottom: 8px;">Items whose title contains one of these are hidden from the grid.</div>
            <div style="display: flex; gap: 8px; margin-bottom: 8px;">
              <input type="text" id="vine-kw-block-input" placeholder="e.g. 'ring sizer', 'phone case'"
                style="flex: 1; padding: 8px; border: 1px solid var(--vine-border); border-radius: 6px; font-size: 14px;">
              <button type="button" id="vine-kw-block-add" class="vine-btn-primary" style="white-space: nowrap;">Add</button>
            </div>
            <div id="vine-kw-block-list" class="vine-kw-chips"></div>
          </div>
        </div>

        <div id="content-stats" class="vine-tab-content" style="display: none;">
          <div id="vine-stats-body"></div>
        </div>

        <div id="content-sync" class="vine-tab-content" style="display: none;">
          <div style="margin-bottom: 24px;">
            <label style="display: block; margin-bottom: 8px; font-weight: 600; color: var(--vine-fg);">Cloud Sync</label>
            <div style="background: var(--vine-surface); border: 1px solid var(--vine-border); color: var(--vine-fg); padding: 12px; border-radius: 6px; font-size: 13px; margin-bottom: 16px;">
              Sign in with Google to securely sync your price cache, saved searches, and keywords across devices.
            </div>

            <div style="display: flex; align-items: center; gap: 10px; padding: 12px; margin-bottom: 16px; border: 1px solid var(--vine-border); border-radius: 6px;">
              <div aria-hidden="true" style="display: grid; place-items: center; width: 34px; height: 34px; flex: none; color: #fff; background: #0D766E; border-radius: 50%; font-weight: 700;">V</div>
              <div style="min-width: 0;">
                <div id="vine-sync-account-status" style="font-weight: 600; color: var(--vine-fg);">Not connected</div>
                <div id="vine-sync-account-email" style="overflow: hidden; color: var(--vine-fg-muted); font-size: 12px; text-overflow: ellipsis; white-space: nowrap;"></div>
              </div>
            </div>

            <div style="display: flex; gap: 12px; align-items: center; margin-bottom: 16px;">
              <button type="button" id="vine-sync-connect-btn" class="vine-btn-primary" style="flex: 1;">Connect with Google</button>
              <button type="button" id="vine-sync-btn" class="vine-btn-primary" style="flex: 1;">🔄 Sync Now</button>
              <button type="button" id="vine-sync-disconnect-btn" class="vine-btn-secondary">Disconnect</button>
            </div>

            <div id="vine-sync-status" role="status" aria-live="polite" style="font-size: 12px; color: var(--vine-fg-muted); text-align: center;">
              ${lastSyncTime ? `Last synced: ${new Date(lastSyncTime).toLocaleString()}` : 'Never synced'}
            </div>
            <div style="font-size: 11px; color: var(--vine-fg-muted); margin-top: 10px; text-align: center;">
              Vine cache data, searches, and keywords are synced. Amazon sessions always stay on this device.
            </div>

            <div style="margin-top: 16px; padding: 12px; border: 1px solid var(--vine-border); border-radius: 6px;">
              <label style="display: flex; align-items: flex-start; gap: 8px; font-weight: 600; color: var(--vine-fg); cursor: pointer;">
                <input type="checkbox" id="vine-sync-ai-keys" style="margin-top: 2px;">
                <span>Sync AI API keys with encryption</span>
              </label>
              <div style="font-size: 11px; color: var(--vine-fg-muted); margin: 6px 0 0 24px;">
                Keys are encrypted on this device before upload. Your passphrase is never stored or sent to Supabase.
              </div>
              <div id="vine-sync-ai-key-controls" style="display: none; margin: 12px 0 0 24px;">
                <label for="vine-sync-ai-key-passphrase" style="display: block; margin-bottom: 4px; color: var(--vine-fg-muted);">Encryption passphrase</label>
                <input type="password" id="vine-sync-ai-key-passphrase" autocomplete="new-password" placeholder="At least 12 characters"
                  style="width: 100%; padding: 8px; border: 1px solid var(--vine-border); border-radius: 6px; font-size: 14px; box-sizing: border-box;">
                <label for="vine-sync-ai-key-passphrase-confirm" style="display: block; margin: 8px 0 4px; color: var(--vine-fg-muted);">Confirm passphrase for uploads</label>
                <input type="password" id="vine-sync-ai-key-passphrase-confirm" autocomplete="new-password" placeholder="Not needed when downloading"
                  style="width: 100%; padding: 8px; border: 1px solid var(--vine-border); border-radius: 6px; font-size: 14px; box-sizing: border-box;">
                <div id="vine-sync-ai-key-upload-status" style="font-size: 11px; color: var(--vine-fg-muted); margin-top: 8px;">
                  Checking for an encrypted key upload…
                </div>
                <button type="button" id="vine-sync-ai-key-download-btn" class="vine-btn-secondary" style="width: 100%; margin-top: 8px;" disabled>
                  Download encrypted keys
                </button>
                <div style="font-size: 11px; color: var(--vine-fg-muted); margin-top: 6px;">
                  Downloading replaces local AI-key settings. If you forget the passphrase, encrypted keys cannot be recovered. Turning this off stops future key sync but does not erase the encrypted cloud copy.
                </div>
              </div>
            </div>

            <div style="margin-top: 20px; padding-top: 16px; border-top: 1px solid var(--vine-border);">
              <label for="vine-legacy-github-token" style="display: block; margin-bottom: 4px; font-weight: 600; color: var(--vine-fg);">Moving from GitHub Gists?</label>
              <div style="font-size: 12px; color: var(--vine-fg-muted); margin-bottom: 10px;">
                Import the old price cache, saved searches, and keyword lists once. Your Gists remain as a backup.
              </div>
              <input type="password" id="vine-legacy-github-token"
                autocomplete="off" placeholder="Legacy GitHub token"
                style="width: 100%; padding: 8px; border: 1px solid var(--vine-border); border-radius: 6px; font-size: 14px; margin-bottom: 8px;">
              <button type="button" id="vine-legacy-import-btn" class="vine-btn-secondary" style="width: 100%;">Import legacy Gists</button>
              <div id="vine-legacy-import-note" style="font-size: 11px; color: var(--vine-fg-muted); margin-top: 8px;">
                The token is used only for this import and removed from local storage after a successful migration.
              </div>
            </div>
          </div>
        </div>

        <div id="content-shortcuts" class="vine-tab-content" style="display: none;">
          <div style="margin-bottom: 16px;">
            <label style="display: block; margin-bottom: 12px; font-weight: 600; color: var(--vine-fg); font-size: 16px;">⌨️ Keyboard Shortcuts</label>
            <div style="background: var(--vine-surface); border: 1px solid var(--vine-border); color: var(--vine-fg); padding: 12px; border-radius: 6px; font-size: 13px; margin-bottom: 16px;">
              Use these keyboard shortcuts to navigate faster and boost your productivity!
            </div>
            <table style="width: 100%; border-collapse: collapse;">
              <thead>
                <tr style="background: var(--vine-surface);">
                  <th style="padding: 12px; text-align: left; border-bottom: 1px solid var(--vine-border); font-weight: 600; color: var(--vine-fg);">Shortcut</th>
                  <th style="padding: 12px; text-align: left; border-bottom: 1px solid var(--vine-border); font-weight: 600; color: var(--vine-fg);">Action</th>
                </tr>
              </thead>
              <tbody>
                <tr style="border-bottom: 1px solid var(--vine-border);">
                  <td style="padding: 12px;">
                    <code style="background: var(--vine-surface); padding: 6px 10px; border-radius: 4px; font-family: monospace; font-size: 13px;">V V (double-tap)</code>
                  </td>
                  <td style="padding: 12px; color: var(--vine-fg-muted);">Open/Close Vine Tools</td>
                </tr>
                <tr style="border-bottom: 1px solid var(--vine-border);">
                  <td style="padding: 12px;">
                    <code style="background: var(--vine-surface); padding: 6px 10px; border-radius: 4px; font-family: monospace; font-size: 13px;">Escape</code>
                  </td>
                  <td style="padding: 12px; color: var(--vine-fg-muted);">Close any open modal</td>
                </tr>
                <tr style="border-bottom: 1px solid var(--vine-border);">
                  <td style="padding: 12px;">
                    <code style="background: var(--vine-surface); padding: 6px 10px; border-radius: 4px; font-family: monospace; font-size: 13px;">1</code>
                  </td>
                  <td style="padding: 12px; color: var(--vine-fg-muted);">Toggle Hide Cached</td>
                </tr>
                <tr style="border-bottom: 1px solid var(--vine-border);">
                  <td style="padding: 12px;">
                    <code style="background: var(--vine-surface); padding: 6px 10px; border-radius: 4px; font-family: monospace; font-size: 13px;">4</code>
                  </td>
                  <td style="padding: 12px; color: var(--vine-fg-muted);">Toggle Green filter</td>
                </tr>
                <tr style="border-bottom: 1px solid var(--vine-border);">
                  <td style="padding: 12px;">
                    <code style="background: var(--vine-surface); padding: 6px 10px; border-radius: 4px; font-family: monospace; font-size: 13px;">5</code>
                  </td>
                  <td style="padding: 12px; color: var(--vine-fg-muted);">Toggle Yellow filter</td>
                </tr>
                <tr style="border-bottom: 1px solid var(--vine-border);">
                  <td style="padding: 12px;">
                    <code style="background: var(--vine-surface); padding: 6px 10px; border-radius: 4px; font-family: monospace; font-size: 13px;">6</code>
                  </td>
                  <td style="padding: 12px; color: var(--vine-fg-muted);">Toggle Red filter</td>
                </tr>
                <tr style="border-bottom: 1px solid var(--vine-border);">
                  <td style="padding: 12px;">
                    <code style="background: var(--vine-surface); padding: 6px 10px; border-radius: 4px; font-family: monospace; font-size: 13px;">←</code>
                  </td>
                  <td style="padding: 12px; color: var(--vine-fg-muted);">Go to previous page</td>
                </tr>
                <tr>
                  <td style="padding: 12px;">
                    <code style="background: var(--vine-surface); padding: 6px 10px; border-radius: 4px; font-family: monospace; font-size: 13px;">→</code>
                  </td>
                  <td style="padding: 12px; color: var(--vine-fg-muted);">Go to next page</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <div id="vine-status" class="vine-status-banner" role="status" aria-live="polite"></div>
      `;



      const saveBtn = dialog.querySelector('#vine-save-btn');
      const clearCacheBtn = dialog.querySelector('#vine-clear-cache-btn');
      const closeBtn = dialog.querySelector('#vine-modal-close');
      const statusDiv = dialog.querySelector('#vine-status');
      const greenMinInput = dialog.querySelector('#vine-green-min');
      const yellowMinInput = dialog.querySelector('#vine-yellow-min');
      const redMaxInput = dialog.querySelector('#vine-red-max');

      const autoAdvanceCheckbox = dialog.querySelector('#vine-auto-advance');
      const autoAdvanceDelayInput = dialog.querySelector('#vine-auto-advance-delay');
      const pageSyncDotModeRadios = dialog.querySelectorAll('input[name="vine-page-sync-dot-mode"]');
      const infiniteScrollCheckbox = dialog.querySelector('#vine-infinite-scroll');
      const externalLinksCheckbox = dialog.querySelector('#vine-external-links');
      const openaiKeyInput = dialog.querySelector('#vine-openai-key');
      const openaiModelInput = dialog.querySelector('#vine-openai-model');

      // Auto-advance and infinite scroll are mutually exclusive
      infiniteScrollCheckbox.addEventListener('change', () => {
        if (infiniteScrollCheckbox.checked) autoAdvanceCheckbox.checked = false;
      });
      autoAdvanceCheckbox.addEventListener('change', () => {
        if (autoAdvanceCheckbox.checked) infiniteScrollCheckbox.checked = false;
      });
      const syncAccountStatus = dialog.querySelector('#vine-sync-account-status');
      const syncAccountEmail = dialog.querySelector('#vine-sync-account-email');
      const syncConnectBtn = dialog.querySelector('#vine-sync-connect-btn');
      const syncDisconnectBtn = dialog.querySelector('#vine-sync-disconnect-btn');
      const aiKeySyncCheckbox = dialog.querySelector('#vine-sync-ai-keys');
      const aiKeySyncControls = dialog.querySelector('#vine-sync-ai-key-controls');
      const aiKeySyncPassphraseInput = dialog.querySelector('#vine-sync-ai-key-passphrase');
      const aiKeySyncPassphraseConfirmInput = dialog.querySelector('#vine-sync-ai-key-passphrase-confirm');
      const aiKeySyncUploadStatus = dialog.querySelector('#vine-sync-ai-key-upload-status');
      const aiKeySyncDownloadBtn = dialog.querySelector('#vine-sync-ai-key-download-btn');
      const legacyGithubTokenInput = dialog.querySelector('#vine-legacy-github-token');
      const legacyImportBtn = dialog.querySelector('#vine-legacy-import-btn');
      const legacyImportNote = dialog.querySelector('#vine-legacy-import-note');
      const aiProviderSelect = dialog.querySelector('#vine-ai-provider');
      const deepseekKeyInput = dialog.querySelector('#vine-deepseek-key');
      const deepseekModelInput = dialog.querySelector('#vine-deepseek-model');
      const claudeKeyInput = dialog.querySelector('#vine-claude-key');
      const claudeModelInput = dialog.querySelector('#vine-claude-model');
      const openaiSection = dialog.querySelector('#vine-openai-section');
      const deepseekSection = dialog.querySelector('#vine-deepseek-section');
      const claudeSection = dialog.querySelector('#vine-claude-section');

      // Secrets are set as DOM properties, never interpolated into innerHTML —
      // a synced value containing a quote must not be able to break out of an attribute.
      openaiKeyInput.value = getStorage(CONFIG.OPENAI_API_KEY, '');
      openaiModelInput.value = getStorage(CONFIG.OPENAI_MODEL, '') || CONFIG.PROVIDERS.openai.defaultModel;
      claudeKeyInput.value = getStorage(CONFIG.CLAUDE_API_KEY, '');
      claudeModelInput.value = getStorage(CONFIG.CLAUDE_MODEL, '') || CONFIG.PROVIDERS.claude.defaultModel;
      deepseekKeyInput.value = getStorage(CONFIG.DEEPSEEK_API_KEY, '');
      deepseekModelInput.value = getStorage(CONFIG.DEEPSEEK_MODEL, '') || CONFIG.PROVIDERS.deepseek.defaultModel;
      legacyGithubTokenInput.value = getStorage(CONFIG.LEGACY_GITHUB_TOKEN_KEY, '');
      const previousImportTime = getStorage(CONFIG.LEGACY_GITHUB_IMPORTED_AT_KEY, 0);
      if (previousImportTime) {
        legacyImportNote.textContent = `Last imported: ${new Date(previousImportTime).toLocaleString()}. The legacy Gists were left unchanged.`;
      } else if (legacyGithubTokenInput.value) {
        legacyImportNote.textContent = 'A token from the previous sync setup was detected. It will be removed after a successful import.';
      }
      let hasUploadedAiKeyBundle = false;

      // Dirty tracking for the Save button: snapshot the form exactly as
      // Save reads it, compare on any input/change, refresh the button.
      const readSettingsFormValues = () => {
        let delay = null;
        const delayText = autoAdvanceDelayInput.value.trim();
        if (delayText) {
          const parsed = Number(delayText);
          delay = Number.isFinite(parsed) ? parsed : delayText;
        }
        let dotMode = 'corner';
        pageSyncDotModeRadios.forEach((radio) => { if (radio.checked) dotMode = radio.value; });
        return {
          greenMin: parseFloat(greenMinInput.value),
          yellowMin: parseFloat(yellowMinInput.value),
          redMax: parseFloat(redMaxInput.value),
          autoAdvance: autoAdvanceCheckbox.checked,
          autoAdvanceDelay: delay,
          pageSyncDotMode: dotMode,
          infiniteScroll: infiniteScrollCheckbox.checked,
          externalLinks: externalLinksCheckbox.checked,
          aiProvider: aiProviderSelect.value,
          openaiKey: openaiKeyInput.value.trim(),
          openaiModel: openaiModelInput.value.trim(),
          deepseekKey: deepseekKeyInput.value.trim(),
          deepseekModel: deepseekModelInput.value.trim(),
          claudeKey: claudeKeyInput.value.trim(),
          claudeModel: claudeModelInput.value.trim()
        };
      };
      let savedSettingsSnapshot = readSettingsFormValues();
      const refreshSaveButtonFromForm = () => refreshSaveButtonState(
        saveBtn,
        !settingsFormValuesEqual(readSettingsFormValues(), savedSettingsSnapshot)
      );
      [
        greenMinInput, yellowMinInput, redMaxInput, autoAdvanceDelayInput,
        openaiKeyInput, openaiModelInput, deepseekKeyInput, deepseekModelInput,
        claudeKeyInput, claudeModelInput
      ].forEach((input) => {
        input.addEventListener('input', refreshSaveButtonFromForm);
        input.addEventListener('change', refreshSaveButtonFromForm);
      });
      [
        autoAdvanceCheckbox, infiniteScrollCheckbox, externalLinksCheckbox, aiProviderSelect
      ].forEach((input) => input.addEventListener('change', refreshSaveButtonFromForm));
      pageSyncDotModeRadios.forEach((radio) => radio.addEventListener('change', refreshSaveButtonFromForm));
      refreshSaveButtonFromForm();

      const renderSyncAccount = () => {
        const session = getStoredSyncSession();
        const connected = Boolean(session);
        syncAccountStatus.textContent = !syncConfigured
          ? 'Setup required'
          : connected ? 'Connected' : 'Not connected';
        syncAccountEmail.textContent = connected && session.user
          ? (session.user.name || session.user.email || '')
          : !syncConfigured ? 'Add the Supabase project values to CONFIG' : '';
        syncConnectBtn.hidden = connected;
        syncConnectBtn.disabled = !syncConfigured;
        syncDisconnectBtn.hidden = !connected;
        syncDisconnectBtn.disabled = false;
        legacyImportBtn.disabled = !connected;
        aiKeySyncDownloadBtn.disabled = !connected
          || !aiKeySyncCheckbox.checked
          || !hasUploadedAiKeyBundle;
      };
      renderSyncAccount();

      const showStatus = makeShowStatus(statusDiv, 3000);
      closeBtn.addEventListener('click', closeSettingsModal);

      const renderAiKeySyncControls = () => {
        aiKeySyncControls.style.display = aiKeySyncCheckbox.checked ? '' : 'none';
      };
      aiKeySyncCheckbox.checked = isAiKeySyncEnabled();
      renderAiKeySyncControls();
      aiKeySyncCheckbox.addEventListener('change', () => {
        setStorage(CONFIG.SYNC_AI_KEYS_ENABLED_KEY, aiKeySyncCheckbox.checked);
        if (!aiKeySyncCheckbox.checked) aiKeySyncPassphrase = null;
        renderAiKeySyncControls();
        renderSyncAccount();
      });

      const unlockAiKeySync = ({ requireConfirmation = true } = {}) => {
        if (!aiKeySyncCheckbox.checked) return false;
        const passphrase = aiKeySyncPassphraseInput.value;
        const confirmation = aiKeySyncPassphraseConfirmInput.value;
        if (!passphrase && aiKeySyncPassphrase) return true;
        if (passphrase.length < 12) {
          throw new Error('Use an AI key sync passphrase with at least 12 characters');
        }
        if (requireConfirmation && passphrase !== confirmation) {
          throw new Error('The AI key sync passphrases do not match');
        }
        aiKeySyncPassphrase = passphrase;
        aiKeySyncPassphraseInput.value = '';
        aiKeySyncPassphraseConfirmInput.value = '';
        return true;
      };

      const refreshAiKeySettingInputs = () => {
        openaiKeyInput.value = getStorage(CONFIG.OPENAI_API_KEY, '');
        openaiModelInput.value = getStorage(CONFIG.OPENAI_MODEL, '') || CONFIG.PROVIDERS.openai.defaultModel;
        deepseekKeyInput.value = getStorage(CONFIG.DEEPSEEK_API_KEY, '');
        deepseekModelInput.value = getStorage(CONFIG.DEEPSEEK_MODEL, '');
        claudeKeyInput.value = getStorage(CONFIG.CLAUDE_API_KEY, '');
        claudeModelInput.value = getStorage(CONFIG.CLAUDE_MODEL, '');
        aiProviderSelect.value = getStorage(CONFIG.AI_PROVIDER, 'openai');
        openaiSection.style.display = aiProviderSelect.value === 'openai' ? '' : 'none';
        deepseekSection.style.display = aiProviderSelect.value === 'deepseek' ? '' : 'none';
        claudeSection.style.display = aiProviderSelect.value === 'claude' ? '' : 'none';
      };

      const refreshAiKeyUploadStatus = async () => {
        if (!getStoredSyncSession()) {
          hasUploadedAiKeyBundle = false;
          aiKeySyncUploadStatus.textContent = 'Connect Cloud Sync to check for encrypted keys.';
          renderSyncAccount();
          return;
        }
        aiKeySyncUploadStatus.textContent = 'Checking for an encrypted key upload…';
        try {
          const row = await fetchSyncDocument('ai_keys');
          hasUploadedAiKeyBundle = Boolean(row);
          if (row && row.updated_at) {
            aiKeySyncUploadStatus.textContent = `Encrypted keys uploaded: ${new Date(row.updated_at).toLocaleString()}`;
          } else {
            aiKeySyncUploadStatus.textContent = 'No encrypted AI keys have been uploaded yet.';
          }
        } catch (error) {
          hasUploadedAiKeyBundle = false;
          aiKeySyncUploadStatus.textContent = 'Could not check encrypted key upload status.';
        }
        renderSyncAccount();
      };

      wireConfirmButton(aiKeySyncDownloadBtn, 'Confirm download', async () => {
        try {
          unlockAiKeySync({ requireConfirmation: false });
          aiKeySyncDownloadBtn.disabled = true;
          const result = await downloadAiKeysFromSupabase();
          refreshAiKeySettingInputs();
          showStatus('Encrypted AI keys downloaded to this device');
          if (result.updatedAt) {
            aiKeySyncUploadStatus.textContent = `Encrypted keys uploaded: ${new Date(result.updatedAt).toLocaleString()}`;
          }
        } catch (error) {
          showStatus(error.message || 'Could not download encrypted AI keys', true);
        } finally {
          renderSyncAccount();
        }
      });
      refreshAiKeyUploadStatus();

      aiProviderSelect.addEventListener('change', () => {
        openaiSection.style.display = aiProviderSelect.value === 'openai' ? '' : 'none';
        deepseekSection.style.display = aiProviderSelect.value === 'deepseek' ? '' : 'none';
        claudeSection.style.display = aiProviderSelect.value === 'claude' ? '' : 'none';
      });

      saveBtn.addEventListener('click', () => {
        const greenMin = parseFloat(greenMinInput.value);
        const yellowMin = parseFloat(yellowMinInput.value);
        const redMax = parseFloat(redMaxInput.value);

        if (isNaN(greenMin) || isNaN(yellowMin) || isNaN(redMax) || greenMin < 0 || yellowMin < 0 || redMax < 0) {
          showStatus('Please enter valid positive numbers', true);
          return;
        }

        if (yellowMin >= greenMin) {
          showStatus('Yellow minimum must be less than green minimum', true);
          return;
        }

        if (redMax >= yellowMin) {
          showStatus('Red maximum should be less than yellow minimum', true);
          return;
        }

        const delayText = autoAdvanceDelayInput.value.trim();
        let delaySeconds = null;
        if (delayText) {
          const parsedDelay = Number(delayText);
          if (!Number.isFinite(parsedDelay)
            || parsedDelay < CONFIG.AUTO_ADVANCE_DELAY_MIN_SECONDS
            || parsedDelay > CONFIG.AUTO_ADVANCE_DELAY_MAX_SECONDS) {
            showStatus(`Auto-advance delay must be between ${CONFIG.AUTO_ADVANCE_DELAY_MIN_SECONDS} and ${CONFIG.AUTO_ADVANCE_DELAY_MAX_SECONDS} seconds (blank = default)`, true);
            return;
          }
          delaySeconds = parsedDelay;
        }

        const newThresholds = {
          GREEN_MIN: greenMin,
          YELLOW_MIN: yellowMin,
          RED_MAX: redMax
        };

        setStorage(CONFIG.THRESHOLDS_KEY, newThresholds);
        setStorage(CONFIG.AUTO_ADVANCE_KEY, autoAdvanceCheckbox.checked);
        if (delaySeconds === null || delaySeconds === 0) {
          deleteStorage(CONFIG.AUTO_ADVANCE_DELAY_KEY);
          setAutoAdvanceDelaySeconds(CONFIG.AUTO_ADVANCE_DELAY_DEFAULT_SECONDS);
        } else {
          setStorage(CONFIG.AUTO_ADVANCE_DELAY_KEY, delaySeconds);
          setAutoAdvanceDelaySeconds(delaySeconds);
        }
        let selectedDotMode = 'corner';
        pageSyncDotModeRadios.forEach((radio) => { if (radio.checked) selectedDotMode = radio.value; });
        setPageSyncDotMode(selectedDotMode);
        applyPageSyncDotMode();
        setStorage(CONFIG.EXTERNAL_LINKS_KEY, externalLinksCheckbox.checked);
        externalLinksEnabled = externalLinksCheckbox.checked;
        externalLinksLoaded = true;

        const wasInfinite = getInfiniteScroll();
        infiniteScroll = infiniteScrollCheckbox.checked;
        infiniteScrollLoaded = true;
        setStorage(CONFIG.INFINITE_SCROLL_KEY, infiniteScroll);
        if (infiniteScroll && !wasInfinite) setupInfiniteScroll();
        if (!infiniteScroll && wasInfinite) teardownInfiniteScroll();
        setStorage(CONFIG.OPENAI_API_KEY, openaiKeyInput.value.trim());
        setStorage(CONFIG.OPENAI_MODEL, openaiModelInput.value.trim());
        setStorage(CONFIG.AI_PROVIDER, aiProviderSelect.value);
        setStorage(CONFIG.DEEPSEEK_API_KEY, deepseekKeyInput.value.trim());
        setStorage(CONFIG.DEEPSEEK_MODEL, deepseekModelInput.value.trim());
        setStorage(CONFIG.CLAUDE_API_KEY, claudeKeyInput.value.trim());
        setStorage(CONFIG.CLAUDE_MODEL, claudeModelInput.value.trim());
        setStorage(CONFIG.AI_SETTINGS_TIMESTAMP_KEY, Date.now());

        cachedThresholds = newThresholds;
        autoAdvance = autoAdvanceCheckbox.checked;
        autoAdvanceLoaded = true;

        // Update page
        tileRegistry.forEach(item => {
          if (!item.isConnected) return;
          const s = tileStates.get(item);
          const badge = s && s.badge;
          if (badge) {
            // state holds the lowest price of a range — badge text may be "$a–$b"
            const price = s.price;
            if (typeof price === 'number' && !isNaN(price)) {
              const color = getPriceColorSync(price);
              badge.className = `vine-price-badge vine-price-${color}`;
              badge.setAttribute('data-price-color', color);

              // Re-apply filter since color might have changed
              applyColorFilter(item, color);
            }
          }
        });

        // Values just written are the new clean baseline (the modal
        // auto-closes below; if it stays open the button greys out).
        savedSettingsSnapshot = readSettingsFormValues();
        refreshSaveButtonFromForm();
        showStatus('Settings saved!');

        // Check if we should auto-advance after settings change
        checkAndAutoAdvance();

        setTimeout(() => { if (settingsModal) closeSettingsModal(); }, 800);
      });

      // Tab switching
      const tabPrice = dialog.querySelector('#tab-price');
      const tabSearches = dialog.querySelector('#tab-searches');
      const tabKeywords = dialog.querySelector('#tab-keywords');
      const tabStats = dialog.querySelector('#tab-stats');
      const tabSync = dialog.querySelector('#tab-sync');
      const tabShortcuts = dialog.querySelector('#tab-shortcuts');

      const contentPrice = dialog.querySelector('#content-price');
      const contentSearches = dialog.querySelector('#content-searches');
      const contentKeywords = dialog.querySelector('#content-keywords');
      const contentStats = dialog.querySelector('#content-stats');
      const contentSync = dialog.querySelector('#content-sync');
      const contentShortcuts = dialog.querySelector('#content-shortcuts');

      const tabMap = {
        price: [tabPrice, contentPrice],
        searches: [tabSearches, contentSearches],
        keywords: [tabKeywords, contentKeywords],
        stats: [tabStats, contentStats],
        sync: [tabSync, contentSync],
        shortcuts: [tabShortcuts, contentShortcuts]
      };

      function switchTab(tab) {
        Object.values(tabMap).forEach(([t, c]) => {
          t.classList.remove('vine-tab-active');
          t.setAttribute('aria-selected', 'false');
          c.style.display = 'none';
        });
        const [activeTab, activeContent] = tabMap[tab] || tabMap.searches;
        activeTab.classList.add('vine-tab-active');
        activeTab.setAttribute('aria-selected', 'true');
        activeContent.style.display = 'block';
        if (tab === 'stats') renderStatsTab(dialog.querySelector('#vine-stats-body'));
      }

      tabPrice.addEventListener('click', () => { switchTab('price'); setStorage(CONFIG.LAST_ACTIVE_TAB_KEY, 'price'); });
      tabSearches.addEventListener('click', () => { switchTab('searches'); setStorage(CONFIG.LAST_ACTIVE_TAB_KEY, 'searches'); });
      tabKeywords.addEventListener('click', () => { switchTab('keywords'); setStorage(CONFIG.LAST_ACTIVE_TAB_KEY, 'keywords'); });
      tabStats.addEventListener('click', () => { switchTab('stats'); setStorage(CONFIG.LAST_ACTIVE_TAB_KEY, 'stats'); });
      tabSync.addEventListener('click', () => { switchTab('sync'); setStorage(CONFIG.LAST_ACTIVE_TAB_KEY, 'sync'); });
      tabShortcuts.addEventListener('click', () => { switchTab('shortcuts'); setStorage(CONFIG.LAST_ACTIVE_TAB_KEY, 'shortcuts'); });

      switchTab(getStorage(CONFIG.LAST_ACTIVE_TAB_KEY, 'searches'));

      // Keyword list management
      function syncKeywordsInBackground() {
        if (!getStoredSyncSession() || !isSupabaseSyncConfigured()) return;
        syncKeywordsWithSupabase().catch(err => console.error('Background keywords sync failed:', err));
      }

      function renderKeywordChips() {
        ['highlight', 'block'].forEach(listName => {
          const container = dialog.querySelector(`#vine-kw-${listName}-list`);
          if (!container) return;
          container.replaceChildren();
          const lists = getKeywordListsSync();
          if (lists[listName].length === 0) {
            const empty = document.createElement('span');
            empty.className = 'vine-kw-empty';
            empty.textContent = 'No keywords yet.';
            container.appendChild(empty);
            return;
          }
          lists[listName].forEach(kw => {
            const chip = document.createElement('span');
            chip.className = 'vine-kw-chip';
            const text = document.createElement('span');
            text.textContent = kw;
            chip.appendChild(text);
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'vine-kw-chip-remove';
            remove.textContent = '✕';
            remove.setAttribute('aria-label', `Remove keyword "${kw}"`);
            remove.addEventListener('click', () => {
              const current = getKeywordListsSync();
              setKeywordLists({
                ...current,
                [listName]: current[listName].filter(k => k !== kw)
              });
              renderKeywordChips();
              applyColorFilterToAllItems();
              syncKeywordsInBackground();
            });
            chip.appendChild(remove);
            container.appendChild(chip);
          });
        });
      }

      function wireKeywordAdd(listName) {
        const input = dialog.querySelector(`#vine-kw-${listName}-input`);
        const addBtn = dialog.querySelector(`#vine-kw-${listName}-add`);
        const add = () => {
          const kw = input.value.trim().toLowerCase();
          if (!kw) return;
          const current = getKeywordListsSync();
          if (current[listName].includes(kw)) {
            // Duplicate: skip the full re-filter + cloud sync a real add triggers.
            input.value = '';
            showStatus(`"${kw}" is already in the list`, true);
            return;
          }
          setKeywordLists({ ...current, [listName]: [...current[listName], kw] });
          input.value = '';
          renderKeywordChips();
          applyColorFilterToAllItems();
          syncKeywordsInBackground();
        };
        addBtn.addEventListener('click', add);
        input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
      }

      wireKeywordAdd('highlight');
      wireKeywordAdd('block');
      renderKeywordChips();

      // Helper to sync searches in the background
      async function syncSearchesInBackground() {
        if (!getStoredSyncSession() || !isSupabaseSyncConfigured()) return;
        try {
          await syncSearchesWithSupabase();
        } catch (error) {
          console.error('Background search sync failed:', error);
          // Silent fail - don't disrupt user experience
        }
      }

      // Cloud Sync account and manual sync controls
      const syncBtn = dialog.querySelector('#vine-sync-btn');
      const syncStatus = dialog.querySelector('#vine-sync-status');
      syncBtn.disabled = !syncConfigured || !syncSession;

      const runManualSync = async () => {
        if (!getStoredSyncSession()) {
          showStatus('Connect Cloud Sync first', true);
          return;
        }

        syncBtn.disabled = true;
        syncBtn.innerHTML = '<span>⏳</span> Syncing...';

        try {
          const syncAiKeys = unlockAiKeySync();
          const { cacheResult, searchesResult, keywordsResult, aiKeysResult } = await syncAllWithSupabase({ syncAiKeys });

          const aiKeyStatus = aiKeysResult ? ', encrypted AI keys' : '';
          showStatus(`Sync complete! (${cacheResult.count} cached items, ${searchesResult.count} searches, ${keywordsResult.count} keywords${aiKeyStatus})`);
          renderKeywordChips();
          syncStatus.textContent = `Last synced: ${new Date().toLocaleString()}`;
          renderSearches();
          if (aiKeysResult) {
            refreshAiKeySettingInputs();
            refreshAiKeyUploadStatus();
          }
        } catch (error) {
          console.error('Sync error details:', error);
          const errorMsg = error.message || String(error);
          showStatus('Sync failed: ' + errorMsg, true);
        } finally {
          renderSyncAccount();
          syncBtn.disabled = !getStoredSyncSession();
          syncBtn.innerHTML = '<span>🔄</span> Sync Now';
        }
      };

      syncBtn.addEventListener('click', runManualSync);

      syncConnectBtn.addEventListener('click', async () => {
        syncConnectBtn.disabled = true;
        syncConnectBtn.textContent = 'Opening secure sign-in…';
        try {
          const session = await connectSupabase();
          renderSyncAccount();
          syncBtn.disabled = false;
          showStatus(`Connected${session.user && session.user.email ? ` as ${session.user.email}` : ''}`);
          await refreshAiKeyUploadStatus();
          await runManualSync();
        } catch (error) {
          showStatus(error.message || 'Could not connect Cloud Sync', true);
        } finally {
          syncConnectBtn.textContent = 'Connect with Google';
          if (!getStoredSyncSession()) syncConnectBtn.disabled = !syncConfigured;
        }
      });

      syncDisconnectBtn.addEventListener('click', async () => {
        syncDisconnectBtn.disabled = true;
        await disconnectSupabase();
        renderSyncAccount();
        syncBtn.disabled = true;
        syncStatus.textContent = 'Not connected';
        hasUploadedAiKeyBundle = false;
        aiKeySyncUploadStatus.textContent = 'Connect Cloud Sync to check for encrypted keys.';
        showStatus('This computer has been disconnected');
      });

      legacyImportBtn.addEventListener('click', async () => {
        if (!getStoredSyncSession()) {
          showStatus('Connect Cloud Sync before importing', true);
          return;
        }

        const token = legacyGithubTokenInput.value.trim();
        if (!token) {
          showStatus('Enter the GitHub token used by the previous sync', true);
          legacyGithubTokenInput.focus();
          return;
        }

        legacyImportBtn.disabled = true;
        legacyImportBtn.textContent = 'Importing and merging…';
        try {
          const result = await importLegacyGithubSync(token);
          legacyGithubTokenInput.value = '';
          legacyImportNote.textContent = 'Import complete. The local token was removed; your GitHub Gists were left unchanged as a backup.';
          syncStatus.textContent = `Last synced: ${new Date().toLocaleString()}`;
          renderKeywordChips();
          renderSearches();
          showStatus(`GitHub import complete! (${result.cacheResult.count} cached items, ${result.searchesResult.count} searches, ${result.keywordsResult.count} keywords)`);
        } catch (error) {
          console.error('Legacy GitHub import failed:', error);
          showStatus(`GitHub import failed: ${error.message || String(error)}`, true);
        } finally {
          legacyImportBtn.textContent = 'Import legacy Gists';
          legacyImportBtn.disabled = !getStoredSyncSession();
        }
      });

      // Saved searches functionality
      const addSearchBtn = dialog.querySelector('#add-search-btn');
      const newSearchTerm = dialog.querySelector('#new-search-term');
      const searchesList = dialog.querySelector('#saved-searches-list');

      function persistSearches(searches, statusMsg) {
        setStorage(CONFIG.SAVED_SEARCHES_KEY, searches);
        setStorage(CONFIG.SAVED_SEARCHES_TIMESTAMP_KEY, Date.now());
        renderSearches();
        if (statusMsg) showStatus(statusMsg);
        syncSearchesInBackground();
      }

      // Focus to restore after a re-render (e.g. after drag-drop so the dragged row stays focused).
      let focusAfterRender = null;

      function renderSearches() {
        const searches = getStorage(CONFIG.SAVED_SEARCHES_KEY, []);
        searchesList.replaceChildren();

        if (searches.length === 0) {
          const empty = document.createElement('div');
          empty.className = 'vine-search-empty';
          empty.textContent = "No saved searches. Type a term above (e.g. 'usb-c hub') and press Enter to add one.";
          searchesList.appendChild(empty);
          return;
        }

        searches.forEach((search, index) => {
          searchesList.appendChild(renderSearchRow(search, index, searches.length));
        });

        if (focusAfterRender !== null) {
          const target = searchesList.querySelector(`.vine-search-row[data-index="${focusAfterRender}"] .vine-search-go`);
          if (target) target.focus();
          focusAfterRender = null;
        }
      }

      function renderSearchRow(search, index, total) {
        const row = document.createElement('div');
        row.className = 'vine-search-row';
        row.dataset.index = String(index);
        row.draggable = true;

        const grip = document.createElement('span');
        grip.className = 'vine-search-grip';
        grip.textContent = '⋮⋮';
        grip.setAttribute('aria-hidden', 'true');
        row.appendChild(grip);

        const goBtn = document.createElement('button');
        goBtn.type = 'button';
        goBtn.className = 'vine-search-go';
        goBtn.textContent = search.name;
        goBtn.setAttribute('aria-label', `Run search: ${search.name}`);
        goBtn.title = `Open monitored search for “${search.term}”`;
        goBtn.addEventListener('click', () => {
          window.location.href = savedSearchUrl(search.term);
        });
        row.appendChild(goBtn);

        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'vine-search-edit';
        editBtn.textContent = '✏️';
        editBtn.setAttribute('aria-label', `Rename "${search.name}"`);
        editBtn.addEventListener('click', () => beginRename(row, index));
        row.appendChild(editBtn);

        const deleteBtn = document.createElement('button');
        deleteBtn.type = 'button';
        deleteBtn.className = 'vine-search-delete';
        deleteBtn.textContent = '🗑️';
        deleteBtn.setAttribute('aria-label', `Delete "${search.name}"`);
        wireConfirmButton(deleteBtn, '⚠️ Confirm?', () => {
          const searches = getStorage(CONFIG.SAVED_SEARCHES_KEY, []);
          searches.splice(index, 1);
          persistSearches(searches, 'Search deleted');
        });
        row.appendChild(deleteBtn);

        wireDragAndDrop(row, index);
        return row;
      }

      function beginRename(row, index) {
        const goBtn = row.querySelector('.vine-search-go');
        if (!goBtn) return;
        const currentName = goBtn.textContent;

        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'vine-search-rename';
        input.value = currentName;
        input.setAttribute('aria-label', 'Rename search');

        const commit = () => {
          const newName = input.value.trim();
          if (newName && newName !== currentName) {
            const searches = getStorage(CONFIG.SAVED_SEARCHES_KEY, []);
            if (searches[index]) {
              searches[index].name = newName;
              persistSearches(searches, 'Search renamed');
              return;
            }
          }
          renderSearches();
        };

        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') { e.preventDefault(); commit(); }
          if (e.key === 'Escape') { e.preventDefault(); renderSearches(); }
        });
        input.addEventListener('blur', commit);

        goBtn.replaceWith(input);
        input.focus();
        input.select();
      }

      function wireDragAndDrop(row, index) {
        row.addEventListener('dragstart', (e) => {
          row.classList.add('dragging');
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', String(index));
        });
        row.addEventListener('dragend', () => {
          row.classList.remove('dragging');
          searchesList.querySelectorAll('.drop-target').forEach(el => el.classList.remove('drop-target'));
        });
        row.addEventListener('dragover', (e) => {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          row.classList.add('drop-target');
        });
        row.addEventListener('dragleave', () => row.classList.remove('drop-target'));
        row.addEventListener('drop', (e) => {
          e.preventDefault();
          row.classList.remove('drop-target');
          const from = parseInt(e.dataTransfer.getData('text/plain'), 10);
          const to = index;
          if (Number.isNaN(from) || from === to) return;
          const searches = getStorage(CONFIG.SAVED_SEARCHES_KEY, []);
          const [moved] = searches.splice(from, 1);
          searches.splice(to, 0, moved);
          focusAfterRender = to;
          persistSearches(searches, 'Search reordered');
        });
      }

      addSearchBtn.addEventListener('click', () => {
        const term = newSearchTerm.value.trim();
        if (!term) {
          showStatus('Please enter a search term', true);
          return;
        }
        const searches = getStorage(CONFIG.SAVED_SEARCHES_KEY, []);
        const duplicate = searches.some(search => (
          search && typeof search.term === 'string'
          && search.term.trim().toLowerCase() === term.toLowerCase()
        ));
        if (duplicate) {
          showStatus('That search is already saved', true);
          return;
        }
        searches.push({ name: term, term });
        newSearchTerm.value = '';
        persistSearches(searches, 'Search added');
      });

      // Allow Enter key to add search
      newSearchTerm.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          addSearchBtn.click();
        }
      });

      renderSearches();

      wireConfirmButton(clearCacheBtn, '⚠️ Confirm: clear all cached prices?', () => {
        setStorage(CONFIG.CACHE_KEY, {});
        memoryCache = {};
        pendingCacheUpdates.clear();
        if (cacheUpdateTimeout) { clearTimeout(cacheUpdateTimeout); cacheUpdateTimeout = null; }
        firstPendingAt = 0;
        showStatus('Cache cleared');
      });

      settingsModal.addEventListener('click', (e) => {
        if (e.target === settingsModal) closeSettingsModal();
      });

      // Focus trap inside the dialog (Tab / Shift-Tab cycles first↔last).
      dialog.addEventListener('keydown', (e) => {
        if (e.key !== 'Tab') return;
        // Skip controls inside hidden tab panels (offsetParent is null for
        // display:none) or the trap wraps focus onto invisible elements.
        const focusables = Array.from(dialog.querySelectorAll(
          'a[href], button:not([disabled]), textarea, input:not([disabled]), select, [tabindex]:not([tabindex="-1"])'
        )).filter(el => el.offsetParent !== null);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      });

      settingsModal.appendChild(dialog);
      document.body.appendChild(settingsModal);
    };

    // Try to add the link immediately
    if (!addSettingsLink()) {
      // If header not found, retry with a mutation observer
      const headerObserver = new MutationObserver(() => {
        if (addSettingsLink()) {
          headerObserver.disconnect();
        }
      });
      headerObserver.observe(document.body, {
        childList: true,
        subtree: true
      });

      // Also try after a short delay
      setTimeout(() => {
        if (!addSettingsLink()) {
          // If still no header found, create a floating button (mobile fallback)
          createFloatingButton();
        }
        headerObserver.disconnect();
      }, 2000);
    }
  }

  // Add CSS with fallback for GM_addStyle
  function addStyle(css) {
    if (typeof GM_addStyle !== 'undefined') {
      GM_addStyle(css);
      return;
    }
    const target = document.head || document.documentElement;
    if (!target) {
      // Injected at document-start before any element exists.
      document.addEventListener('DOMContentLoaded', () => addStyle(css), { once: true });
      return;
    }
    const style = document.createElement('style');
    style.textContent = css;
    target.appendChild(style);
  }

  addStyle(`
    :root {
      --vine-bg: #ffffff;
      --vine-fg: #0F1111;
      --vine-fg-muted: #565959;
      --vine-border: #D5D9D9;
      --vine-border-strong: #8D9091;
      --vine-surface: #F7F8F8;
      --vine-primary: #FFD814;
      --vine-primary-hover: #F7CA00;
      --vine-primary-border: #FCD200;
      --vine-secondary: #F0F2F2;
      --vine-secondary-hover: #E3E6E6;
      --vine-link: #007185;
      --vine-link-hover: #C7511F;
      --vine-danger: #B12704;
      --vine-danger-bg: #FEF0EF;
      --vine-success-fg: #1B5E20;
      --vine-success-bg: #E8F5E9;
      --vine-z-badge: 10;
      --vine-z-fab: 9000;
      --vine-z-modal: 10000;
    }

    /* Intentionally light-only: this UI is injected into Amazon, which is also light-only.
       Tokens above don't flip with prefers-color-scheme — that caused button text to go
       illegible on macOS dark-mode (v1.41.0 regression). */

    /* Overlay layer: badges/highlights render here, at document coordinates
       over each tile — never inside Amazon's tile subtree (writing anything
       into a tile corrupts the item-request flow; see tileState). */
    #vine-overlay-root {
      position: absolute;
      top: 0;
      left: 0;
      width: 0;
      height: 0;
      overflow: visible;
      pointer-events: none;
      z-index: var(--vine-z-badge);
    }

    .vine-tile-overlay {
      position: absolute;
      pointer-events: none;
    }

    .vine-price-badge {
      position: absolute;
      top: 6px;
      right: 6px;
      padding: 4px 8px;
      border-radius: 4px;
      font-weight: 700;
      font-size: 13px;
      display: flex;
      align-items: center;
      gap: 4px;
      box-shadow: 0 1px 2px rgba(15, 17, 17, 0.15);
      pointer-events: auto;
    }

    .vine-price-badge:hover {
      box-shadow: 0 2px 6px rgba(15, 17, 17, 0.2);
    }

    .vine-price-green  { background: #046044; color: #fff; }
    .vine-price-yellow { background: #FFD814; color: #0F1111; }
    .vine-price-red    { background: #B12704; color: #fff; }
    .vine-price-unavailable { background: #565959; color: #fff; }

    .vine-price-text {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      letter-spacing: 0.5px;
    }

    .vine-cache-indicator {
      font-size: 12px;
      opacity: 0.9;
      cursor: help;
      animation: pulse 2s ease-in-out infinite;
    }

    .vine-variant-indicator {
      font-size: 11px;
      cursor: help;
    }

    /* External price-check links inside the badge */
    .vine-ext-links {
      display: inline-flex;
      gap: 5px;
      margin-left: 4px;
      padding-left: 5px;
      border-left: 1px solid rgba(255, 255, 255, 0.35);
    }
    .vine-price-yellow .vine-ext-links { border-left-color: rgba(15, 17, 17, 0.25); }
    .vine-ext-link {
      color: inherit !important;
      font-size: 11px;
      font-weight: 700;
      text-decoration: none;
      opacity: 0.85;
    }
    .vine-ext-link:hover {
      opacity: 1;
      text-decoration: underline;
    }

    /* Keyword highlight — an overlay box covering the tile, not a class on it */
    .vine-tile-highlight {
      position: absolute;
      inset: 0;
      outline: 3px solid #C7511F;
      outline-offset: -3px;
      box-shadow: 0 0 8px rgba(199, 81, 31, 0.5);
      pointer-events: none;
    }

    /* Keyword chips in the settings modal */
    .vine-kw-chips {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .vine-kw-empty {
      font-size: 12px;
      color: var(--vine-fg-muted);
      padding: 4px 0;
    }
    .vine-kw-chip {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      background: var(--vine-surface);
      border: 1px solid var(--vine-border);
      border-radius: 14px;
      padding: 4px 6px 4px 12px;
      font-size: 13px;
      color: var(--vine-fg);
    }
    .vine-kw-chip-remove {
      background: none;
      border: none;
      cursor: pointer;
      color: var(--vine-fg-muted);
      font-size: 12px;
      padding: 2px 5px;
      border-radius: 50%;
    }
    .vine-kw-chip-remove:hover {
      background: var(--vine-secondary-hover);
      color: var(--vine-danger);
    }

    /* Sort-by-price toggle in the filter bar */
    #vine-sort-btn {
      background: var(--vine-secondary);
      color: var(--vine-fg);
      border: 1px solid var(--vine-border);
      border-radius: 6px;
      padding: 4px 10px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      font-family: "Amazon Ember", Arial, sans-serif;
      white-space: nowrap;
    }
    #vine-sort-btn:hover { background: var(--vine-secondary-hover); }

    /* Infinite scroll sentinel / end marker */
    #vine-infinite-sentinel {
      min-height: 1px;
    }
    .vine-infinite-end {
      text-align: center;
      color: var(--vine-fg-muted);
      font-size: 13px;
      padding: 16px 0;
    }

    @keyframes pulse {
      0%, 100% {
        opacity: 0.9;
      }
      50% {
        opacity: 0.6;
      }
    }

    [data-vine-price-processed="true"] {
      position: relative !important;
    }

    @media (prefers-reduced-motion: reduce) {
      .vine-price-badge,
      .vine-cache-indicator {
        animation: none;
      }
      .vine-price-badge:hover {
        transform: none;
      }
    }
    
    /* Mobile responsiveness */
    @media screen and (max-width: 768px) {
      .vine-price-badge {
        font-size: 12px;
        padding: 6px 8px;
        top: 4px;
        right: 4px;
      }
      
      #vine-color-filter-wrapper {
        flex-wrap: wrap;
        gap: 8px;
        padding: 8px;
      }
      
      #vine-color-filter-wrapper label {
        font-size: 12px;
        padding: 6px 10px;
      }
      
      .vine-settings-dialog {
        max-width: 95vw !important;
        max-height: 95vh !important;
        margin: 10px !important;
        border-radius: 8px !important;
      }
      
      #vine-settings-modal {
        padding: 5px !important;
      }
    }
    
    /* Floating Action Button (FAB) — shown only when there's no header link. */
    .vine-fab {
      position: fixed;
      bottom: 20px;
      right: 20px;
      width: 56px;
      height: 56px;
      border-radius: 50%;
      background: var(--vine-primary);
      color: var(--vine-fg);
      border: 1px solid var(--vine-primary-border);
      font-size: 24px;
      cursor: pointer;
      box-shadow: 0 4px 12px rgba(15, 17, 17, 0.2);
      z-index: var(--vine-z-fab);
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .vine-fab:hover { background: var(--vine-primary-hover); }
    .vine-fab:active { transform: scale(0.97); }
    body.vine-has-header-link .vine-fab { display: none; }

    /* Shared button styles inside the settings modal and review generator. */
    .vine-btn-primary {
      background: var(--vine-primary);
      color: #0F1111; /* hardcoded: always dark text on Amazon yellow — WCAG AA */
      border: 1px solid var(--vine-primary-border);
      border-radius: 8px;
      padding: 8px 14px;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
      min-height: 36px;
    }
    .vine-btn-primary:hover:not([disabled]) { background: var(--vine-primary-hover); }
    .vine-btn-primary[disabled] { opacity: 0.5; cursor: not-allowed; }
    .vine-btn-primary.vine-btn-dirty {
      background: var(--vine-primary-hover);
      border-color: #B12704;
      box-shadow: 0 0 0 2px rgba(255, 184, 0, 0.45);
    }
    .vine-btn-primary.vine-btn-dirty:hover:not([disabled]) { background: #F7CA00; }

    .vine-btn-secondary {
      background: var(--vine-secondary);
      color: var(--vine-fg);
      border: 1px solid var(--vine-border);
      border-radius: 8px;
      padding: 8px 14px;
      font-size: 14px;
      cursor: pointer;
      min-height: 36px;
    }
    .vine-btn-secondary:hover:not([disabled]) { background: var(--vine-secondary-hover); }
    .vine-btn-secondary[disabled] { opacity: 0.5; cursor: not-allowed; }

    /* Saved-search rows (DOM-rendered). */
    .vine-search-row {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px;
      background: var(--vine-surface);
      border: 1px solid var(--vine-border);
      border-radius: 6px;
    }
    .vine-search-row.dragging { opacity: 0.4; }
    .vine-search-row.drop-target { border-color: var(--vine-link); background: #E6F3F5; }
    .vine-search-grip {
      cursor: grab;
      color: var(--vine-fg-muted);
      padding: 0 4px;
      font-size: 14px;
      letter-spacing: -2px;
      user-select: none;
    }
    .vine-search-row.dragging .vine-search-grip { cursor: grabbing; }
    .vine-search-go {
      flex: 1;
      text-align: left;
      padding: 8px 12px;
      background: var(--vine-secondary);
      color: var(--vine-fg);
      border: 1px solid var(--vine-border);
      border-radius: 6px;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
      min-height: 36px;
    }
    .vine-search-go:hover { background: var(--vine-secondary-hover); }
    .vine-search-edit, .vine-search-delete {
      padding: 6px 10px;
      background: var(--vine-bg);
      color: var(--vine-fg);
      border: 1px solid var(--vine-border);
      border-radius: 6px;
      font-size: 14px;
      cursor: pointer;
      min-height: 36px;
      min-width: 40px;
    }
    .vine-search-edit:hover, .vine-search-delete:hover { background: var(--vine-secondary); }
    .vine-search-delete.armed {
      background: var(--vine-danger-bg);
      border-color: var(--vine-danger);
      color: var(--vine-danger);
      font-weight: 600;
    }
    .vine-search-rename {
      flex: 1;
      padding: 8px 10px;
      border: 2px solid var(--vine-link);
      border-radius: 6px;
      font-size: 14px;
      background: var(--vine-bg);
      color: var(--vine-fg);
      outline: none;
    }
    .vine-search-empty {
      padding: 20px;
      text-align: center;
      color: var(--vine-fg-muted);
      background: var(--vine-surface);
      border: 1px dashed var(--vine-border);
      border-radius: 6px;
      font-size: 13px;
    }

    /* Settings modal chrome. */
    .vine-modal-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 16px;
      padding-bottom: 12px;
      border-bottom: 1px solid var(--vine-border);
    }
    .vine-modal-title {
      margin: 0;
      font-size: clamp(18px, 4vw, 22px);
      font-weight: 600;
      color: var(--vine-fg);
    }
    .vine-modal-version {
      margin-left: 6px;
      font-size: 12px;
      font-weight: 400;
      color: var(--vine-fg-muted);
    }
    .vine-modal-close-btn {
      width: 32px;
      height: 32px;
      border-radius: 50%;
      border: 1px solid var(--vine-border);
      background: var(--vine-bg);
      color: var(--vine-fg);
      font-size: 14px;
      cursor: pointer;
    }
    .vine-modal-close-btn:hover { background: var(--vine-secondary); }

    .vine-tabs {
      display: flex;
      gap: 4px;
      margin-bottom: 20px;
      border-bottom: 1px solid var(--vine-border);
    }
    .vine-tab {
      flex: 1;
      padding: 10px 8px;
      background: none;
      border: none;
      border-bottom: 3px solid transparent;
      font-size: 13px;
      font-weight: 600;
      color: var(--vine-fg-muted);
      cursor: pointer;
      min-height: 44px;
    }
    .vine-tab:hover { color: var(--vine-fg); }
    .vine-tab.vine-tab-active {
      color: var(--vine-fg);
      border-bottom-color: var(--vine-primary);
    }

    /* Destructive-but-recoverable actions: de-emphasized link-style, not a full-width
       twin of the primary. Upgrades visually (bg + border) when "armed" via two-step click. */
    .vine-btn-link-danger {
      background: transparent;
      color: var(--vine-danger);
      border: 1px solid transparent;
      border-radius: 6px;
      padding: 6px 10px;
      font-size: 13px;
      cursor: pointer;
      text-decoration: underline;
      text-underline-offset: 2px;
    }
    .vine-btn-link-danger:hover { background: var(--vine-danger-bg); text-decoration: none; }
    .vine-btn-link-danger.armed {
      background: var(--vine-danger-bg);
      border-color: var(--vine-danger);
      font-weight: 600;
      text-decoration: none;
    }

    /* AI Review Generator panel — matches Amazon's card aesthetic. */
    /* Gold tier tracker (Stats tab + header pill). */
    .vine-gold-wrap {
      border: 1px solid var(--vine-border);
      border-radius: 8px;
      padding: 12px 14px;
      margin-bottom: 16px;
      background: var(--vine-surface);
    }
    .vine-gold-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .vine-gold-title { font-weight: 700; color: var(--vine-fg); font-size: 15px; }
    .vine-gold-pill {
      font-size: 12px; font-weight: 700; padding: 3px 10px; border-radius: 999px;
      border: 1px solid var(--vine-border); color: var(--vine-fg-muted); background: var(--vine-bg);
    }
    .vine-gold-pill.ok { color: var(--vine-success-fg); background: var(--vine-success-bg); border-color: var(--vine-success-fg); }
    .vine-gold-pill.risk { color: var(--vine-danger); background: var(--vine-danger-bg); border-color: var(--vine-danger); }
    .vine-gold-sub { font-size: 12px; color: var(--vine-fg-muted); margin: 6px 0 10px; }
    .vine-gold-row {
      display: flex; align-items: center; gap: 8px; padding: 5px 0;
      font-size: 13px; border-top: 1px solid var(--vine-border);
    }
    .vine-gold-mark {
      width: 20px; height: 20px; border-radius: 50%; flex: none;
      display: grid; place-items: center; font-size: 12px; font-weight: 700;
      background: var(--vine-secondary); color: var(--vine-fg-muted);
    }
    .vine-gold-mark.ok { background: var(--vine-success-bg); color: var(--vine-success-fg); }
    .vine-gold-mark.risk { background: var(--vine-danger-bg); color: var(--vine-danger); }
    .vine-gold-row-label { font-weight: 600; color: var(--vine-fg); }
    .vine-gold-row-detail { margin-left: auto; color: var(--vine-fg-muted); font-size: 12px; text-align: right; }
    .vine-gold-note { font-size: 12px; color: var(--vine-fg-muted); margin-top: 8px; }
    .vine-gold-actions { display: flex; align-items: center; gap: 12px; margin-top: 12px; flex-wrap: wrap; }
    .vine-gold-link { color: var(--vine-link); font-size: 13px; font-weight: 600; text-decoration: none; }
    .vine-gold-link:hover { color: var(--vine-link-hover); text-decoration: underline; }
    .vine-gold-pill-link {
      font-weight: 700; cursor: pointer; white-space: nowrap;
      padding: 2px 8px; border-radius: 999px; border: 1px solid var(--vine-border);
    }
    .vine-gold-pill-link.ok { color: var(--vine-success-fg); border-color: var(--vine-success-fg); background: var(--vine-success-bg); }
    .vine-gold-pill-link.risk { color: var(--vine-danger); border-color: var(--vine-danger); background: var(--vine-danger-bg); }
    .vine-gold-pill-link.unknown { color: var(--vine-fg-muted); }
    .vine-sync-dot {
      width: 14px; height: 14px; border-radius: 50%; flex: none;
      display: inline-block; vertical-align: middle;
      border: 1px solid rgba(0, 0, 0, 0.25);
      background: #ef4444;
      box-shadow: 0 1px 4px rgba(0, 0, 0, 0.35);
    }
    .vine-sync-dot.synced { background: #22c55e; }
    .vine-sync-dot.unsynced { background: #ef4444; }

    .vine-review-panel {
      margin: 20px 0;
      padding: 16px;
      background: var(--vine-bg);
      border: 1px solid var(--vine-border);
      border-radius: 8px;
      box-shadow: 0 1px 2px rgba(15, 17, 17, 0.06);
    }
    .vine-review-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 12px;
    }
    .vine-review-title {
      margin: 0;
      font-size: 16px;
      font-weight: 600;
      color: var(--vine-fg);
    }
    .vine-review-close {
      width: 32px;
      height: 32px;
      min-width: 32px;
      border-radius: 50%;
      border: 1px solid var(--vine-border);
      background: var(--vine-bg);
      color: var(--vine-fg);
      font-size: 16px;
      cursor: pointer;
    }
    .vine-review-close:hover { background: var(--vine-secondary); }
    .vine-review-reopen { margin: 10px 0; }
    .vine-review-label {
      display: block;
      margin: 10px 0 4px;
      font-size: 13px;
      font-weight: 600;
      color: var(--vine-fg);
    }
    .vine-review-hint {
      font-weight: 400;
      color: var(--vine-fg-muted);
    }
    .vine-review-input {
      width: 100%;
      padding: 8px;
      border: 1px solid var(--vine-border);
      border-radius: 6px;
      font-size: 14px;
      background: var(--vine-bg);
      color: var(--vine-fg);
      font-family: inherit;
      box-sizing: border-box;
    }
    .vine-review-input:focus {
      border-color: var(--vine-link);
      outline: 2px solid rgba(0, 113, 133, 0.2);
      outline-offset: -1px;
    }
    .vine-review-textarea {
      min-height: 80px;
      resize: vertical;
    }
    .vine-review-generate {
      width: 100%;
      margin-top: 12px;
    }
    .vine-review-output { margin-top: 12px; }
    .vine-review-result {
      padding: 10px 12px;
      background: var(--vine-surface);
      border: 1px solid var(--vine-border);
      border-radius: 6px;
      font-size: 14px;
      line-height: 1.5;
      margin-bottom: 6px;
    }
    .vine-review-result-body { white-space: pre-wrap; }
    .vine-review-copy { width: 100%; margin-bottom: 10px; }
    .vine-review-copy.vine-copied {
      background: var(--vine-success-bg);
      border-color: var(--vine-success-fg);
      color: var(--vine-success-fg);
    }
    .vine-status-banner {
      display: none;
      padding: 10px 12px;
      border-radius: 6px;
      margin-top: 10px;
      font-size: 13px;
    }

    /* Improve filter bar tap targets on mobile. */
    @media screen and (max-width: 768px) {
      #vine-color-filter label {
        min-height: 44px;
        padding: 0 6px;
      }
      #vine-color-filter input[type="checkbox"] {
        width: 18px;
        height: 18px;
      }
    }
  `);

  const FILTER_HOTKEYS = {
    '1': 'vine-filter-hide-cached',
    '4': 'vine-filter-green',
    '5': 'vine-filter-yellow',
    '6': 'vine-filter-red'
  };

  function setupKeyboardNavigation() {
    console.log('[Vine] Setting up keyboard navigation...');

    let lastVPress = 0;

    const keyHandler = (e) => {
      const activeElement = document.activeElement;
      const isTyping = activeElement && (
        activeElement.tagName === 'INPUT' ||
        activeElement.tagName === 'TEXTAREA' ||
        activeElement.isContentEditable
      );

      // Escape always closes modals/panels — even while typing inside them.
      if (e.key === 'Escape') {
        if (settingsModal) {
          e.preventDefault();
          closeSettingsModal();
          return;
        }
        const reviewPanel = document.getElementById('vine-review-generator');
        if (reviewPanel && reviewPanel.style.display !== 'none') {
          e.preventDefault();
          reviewPanel.style.display = 'none';
          const reopenBtn = document.getElementById('vine-reopen-generator');
          if (reopenBtn) reopenBtn.style.display = '';
          return;
        }
      }

      // Settings modal open: stop here so filter hotkeys and pagination keys
      // can't act on the page behind the dialog (focus can sit on a modal
      // button, which isTyping doesn't catch).
      if (settingsModal) return;

      // Double-tap V: Open Vine Tools (only when NOT typing)
      if (!isTyping && e.key === 'v' && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
        const now = Date.now();
        if (now - lastVPress < 500) {
          e.preventDefault();
          e.stopPropagation();
          openSettingsModal();
          lastVPress = 0;
          return false;
        }
        lastVPress = now;
      } else if (e.key !== 'Escape') {
        // Any key that isn't another 'v' resets the double-tap window.
        lastVPress = 0;
      }

      if (isTyping) return;

      const filterId = FILTER_HOTKEYS[e.key];
      if (filterId) {
        const checkbox = document.getElementById(filterId);
        if (checkbox) {
          e.preventDefault();
          checkbox.checked = !checkbox.checked;
          checkbox.dispatchEvent(new Event('change'));
        }
        return;
      }

      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        const selectors = e.key === 'ArrowRight' ? CONFIG.NEXT_PAGE_SELECTORS : CONFIG.PREV_PAGE_SELECTORS;
        const btn = findPageLink(selectors);
        if (btn && !btn.parentElement.classList.contains('a-disabled')) {
          e.preventDefault();
          btn.click();
        } else if (e.key === 'ArrowRight' && advanceToNextSavedSearch()) {
          e.preventDefault();
        }
      }
    };

    // Use window instead of document and capture phase for better Safari support
    window.addEventListener('keydown', keyHandler, true);
    console.log('[Vine] Keyboard navigation ready');
  }

  function isVinePageUrl() {
    return window.location.href.includes('/vine/') ||
      window.location.hostname.includes('vine.amazon.com');
  }

  // The script is injected at document-start so this small revision probe can
  // overlap Amazon's own page load. Everything that touches the page still
  // waits for DOMContentLoaded in init().
  let earlyCacheRevisionProbe = null;

  function startEarlyCacheRevisionProbe() {
    try {
      if (!isVinePageUrl()) return;
      const hashParams = new URLSearchParams((window.location.hash || '').slice(1));
      if (hashParams.get('vine_sync_auth') === '1') return;
      if (!isSupabaseSyncConfigured() || !getStoredSyncSession()) return;
      if (getStorage(CONFIG.CACHE_SYNC_REVISION_KEY, null) === null) return;
      earlyCacheRevisionProbe = fetchCacheSyncRevision();
      // init() awaits and reports the outcome; avoid an unhandled rejection.
      earlyCacheRevisionProbe.catch(() => { });
    } catch (e) {
      earlyCacheRevisionProbe = null;
    }
  }

  // Initialize
  function init() {
    // Google can isolate an OAuth popup with COOP, which severs window.opener.
    // The callback then returns through an Amazon URL fragment; consume the
    // one-time result through userscript storage before initializing the page.
    if (captureSyncAuthFallback()) return;

    // Check if we're on a Vine page
    const isVinePage = isVinePageUrl();

    // Only run Vine-specific features on Vine pages
    if (isVinePage) {
      getThresholds(() => { });
      getHideCached(() => { });
      getColorFilter(() => { });
      const processInitialVineItems = () => {
        processVineItems(true);
        watchGridLayout(); // keep badge overlays glued to tiles across layout changes
      };

      const hasCloudSync = isSupabaseSyncConfigured() && getStoredSyncSession();
      let initialCacheSyncPromise = null;
      if (hasCloudSync) {
        let initialRenderDone = false;
        const renderInitialOnce = () => {
          if (initialRenderDone) return;
          initialRenderDone = true;
          processInitialVineItems();
        };

        const syncInitialCache = async () => {
          const lastSync = getStorage(CONFIG.LAST_SYNC_KEY, 0) || 0;
          const lastRevision = getStorage(CONFIG.CACHE_SYNC_REVISION_KEY, null);
          const recentlySynced = (Date.now() - lastSync) < CONFIG.SYNC_MIN_INTERVAL;
          if (pendingCacheUpdates.size === 0 && lastRevision !== null) {
            try {
              const revisionProbe = earlyCacheRevisionProbe || fetchCacheSyncRevision();
              earlyCacheRevisionProbe = null;
              const remoteRevision = await revisionProbe;
              if (remoteRevision === lastRevision) {
                // The local cache already holds everything in the cloud, so
                // the grid never needs to wait on a full transfer here.
                renderInitialOnce();
                if (recentlySynced) {
                  console.log('Vine Price Display: Initial cache sync skipped (cloud unchanged)');
                  return null;
                }
                console.log('Vine Price Display: Cloud unchanged; refreshing cache sync in the background');
              }
            } catch (err) {
              console.warn('Vine Price Display: Cache revision probe failed; performing full sync', err);
            }
          }
          // Render as soon as the remote snapshot is merged into the local
          // cache; the upload half of the sync does not affect what is shown.
          return syncCacheWithSupabase({ onRemoteMerged: renderInitialOnce });
        };

        // Only the price cache gates the initial grid. These independent
        // documents can synchronize without delaying item rendering.
        Promise.all([syncSearchesWithSupabase(), syncKeywordsWithSupabase()])
          .catch(err => console.error('Vine Price Display: Background settings sync failed', err));
        initialCacheSyncPromise = syncInitialCache().then(() => {
          setStorage(CONFIG.LAST_SYNC_KEY, Date.now());
        }).catch(err => {
          console.error('Vine Price Display: Initial cache sync failed; using local cache', err);
        }).then(renderInitialOnce);

        // Never let a slow cloud round trip hold the grid indefinitely.
        setTimeout(() => {
          if (initialRenderDone) return;
          console.warn('Vine Price Display: Initial cache sync is slow; rendering from the local cache');
          renderInitialOnce();
        }, CONFIG.INITIAL_SYNC_MAX_WAIT);
      } else {
        processInitialVineItems();
      }

      // Auto-sync if this device is connected. Cache-expiry cleanup is deferred in getCache.
      // Every page load makes a tiny revision probe (~bytes); the full sync runs
      // only when another device actually wrote since we last applied (so seen
      // flags cross devices fast) or when the freshness window lapsed. Blindly
      // skipping for 30 min made items seen on one device stay visible on the
      // next — the probe keeps navigation cheap without that staleness.
      const syncFreshEnough = () =>
        (Date.now() - (getStorage(CONFIG.LAST_SYNC_KEY, 0) || 0)) < CONFIG.SYNC_MIN_INTERVAL;
      if (isSupabaseSyncConfigured() && getStoredSyncSession()) {
        // Small jitter so multiple open tabs don't all probe at the same instant.
        setTimeout(async () => {
          try {
            if (initialCacheSyncPromise) {
              await initialCacheSyncPromise;
              console.log('Vine Price Display: Auto-sync skipped (initial cache sync already completed)');
              return;
            }
            let needsSync = !syncFreshEnough();
            if (!needsSync) {
              const remoteRevision = await fetchCacheSyncRevision();
              const lastApplied = getStorage(CONFIG.CACHE_SYNC_REVISION_KEY, null);
              needsSync = remoteRevision !== null && remoteRevision !== lastApplied;
            }
            if (!needsSync) {
              console.log('Vine Price Display: Auto-sync skipped (cloud unchanged)');
              return;
            }
            console.log('Vine Price Display: Starting auto-sync...');
            const { cacheResult, searchesResult, keywordsResult } = await syncAllWithSupabase();
            console.log(
              `Vine Price Display: Auto-sync complete (${cacheResult.count} cached items, `
              + `${searchesResult.count} searches, ${keywordsResult.count} keywords)`
            );
          } catch (err) {
            console.error('Vine Price Display: Auto-sync failed', err);
          }
        }, 800 + Math.random() * 1200);
      }

      // NOTE: no MutationObserver here anymore — see removal notes near the
      // old observePageChanges location. Infinite scroll drives its own
      // processing directly (loadNextPageInline calls processVineItems).
      createSettingsUI();
      createGoldPill();
      createPageSyncDot();
      attachModalEtvCapture();
      updatePageSyncDot();
      // Gold snapshot: parse locally when already on Account; otherwise a
      // throttled background refresh (6h TTL). Never blocks the grid.
      try {
        if (window.location.pathname.includes('/vine/account')) {
          const parsed = extractGoldAccountFromDoc(document);
          if (parsed) {
            const patch = { ...parsed };
            if (patch.periodStart) {
              const endExclusive = new Date(patch.periodEnd);
              endExclusive.setDate(endExclusive.getDate() + 1);
              patch.periodEndExclusive = endExclusive.toISOString();
            }
            saveGoldSnapshot(patch);
            if (patch.periodStart) {
              fetchOrdersThisPeriod(patch.periodStart, patch.periodEndExclusive)
                .then((count) => {
                  if (typeof count === 'number') {
                    saveGoldSnapshot({ ordersThisPeriod: count, ordersScannedAt: new Date().toISOString() });
                  }
                })
                .catch(() => { /* pill keeps last-known values */ });
            }
          }
        } else {
          setTimeout(() => { refreshGoldStatus().catch(() => { }); }, 4000);
        }
      } catch (e) {
        console.warn('[Vine] Gold snapshot skipped:', e);
      }
      if (window.location.href.startsWith('https://www.amazon.com/vine/vine-items')) {
        createColorFilterUI();
        setupInfiniteScroll();
        setupSavedSearchChaining();
      }
    }

    // Always run review generator on product pages (works on all Amazon product pages)
    createReviewGeneratorUI();

    // Add keyboard navigation for pagination
    setupKeyboardNavigation();

    console.log('Amazon Vine Price Display userscript loaded');
  }

  if (document.readyState === 'loading') {
    startEarlyCacheRevisionProbe();
    // Yield a task so Amazon's own DOMContentLoaded handlers run first, as
    // they did when this script was injected at document-idle.
    document.addEventListener('DOMContentLoaded', () => setTimeout(init, 0));
  } else {
    init();
  }

  // Flush on every signal that the page is about to be backgrounded,
  // navigated, or reloaded, so seen markers reach storage (and start the
  // cloud upload) instead of dying with the page. A tab switch only hides
  // the page, which is exactly the case users hit by clicking away.
  const flushPendingOnLeave = () => {
    if (pendingCacheUpdates.size > 0 || pendingSeenUpdates.size > 0) flushCacheUpdates();
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushPendingOnLeave();
  });
  window.addEventListener('pagehide', flushPendingOnLeave);
  window.addEventListener('blur', flushPendingOnLeave);
  window.addEventListener('beforeunload', flushPendingOnLeave);
})();
