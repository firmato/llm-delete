(() => {
  const PLATFORM = window.location.hostname.includes('notion.so') ? 'notion' : 'chatgpt';

  let selectionMode = false;
  const selected = new Set();
  let toolbar = null;
  let isDeleting = false;

  const log = (...args) => console.log('[nlcd]', ...args);

  // ── Shared DOM helpers ─────────────────────────────────────────────────────

  // Resolves with the first element matching `selector` inside `root` once it
  // appears in the DOM. Rejects after `timeout` ms if nothing matched.
  // Pass `{ root: someParentEl }` to scope the search to a subtree.
  function awaitElement(selector, { root = document.body, timeout = 4000 } = {}) {
    return new Promise((resolve, reject) => {
      const existing = root.querySelector(selector);
      if (existing) { resolve(existing); return; }
      const obs = new MutationObserver(() => {
        const match = root.querySelector(selector);
        if (match) { obs.disconnect(); resolve(match); }
      });
      obs.observe(root, { childList: true, subtree: true });
      setTimeout(() => {
        obs.disconnect();
        reject(new Error(`awaitElement timed out: ${selector}`));
      }, timeout);
    });
  }

  // Resolves once `el` is removed from the document, or after `timeout` ms
  // (whichever comes first). Never rejects — removal is best-effort.
  function awaitRemoval(el, timeout = 5000) {
    return new Promise(resolve => {
      if (!document.contains(el)) { resolve(); return; }
      const obs = new MutationObserver(() => {
        if (!document.contains(el)) { obs.disconnect(); resolve(); }
      });
      obs.observe(document.body, { childList: true, subtree: true });
      setTimeout(() => { obs.disconnect(); resolve(); }, timeout);
    });
  }

  function sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
  }

  // ── Platform: Notion ───────────────────────────────────────────────────────

  const notion = {
    getAllRows() {
      const rows = [...document.querySelectorAll('.notion-sidebar-chat-item')];
      log(`getAllRows (notion): ${rows.length}`);
      return rows;
    },

    async deleteRow(row) {
      row.scrollIntoView({ block: 'center' });

      const titleEl = row.querySelector('[role="presentation"]');
      const title = titleEl ? titleEl.textContent.trim().slice(0, 40) : '(unknown)';
      log(`Deleting notion: "${title}"`);

      // Fast path: focus the row (tabindex=-1 allows it).
      // Notion may render action buttons on focus just like on hover.
      row.focus();
      await sleep(80);
      let dotsBtn = row.querySelector('[aria-label="Delete, rename, and more…"]');

      if (!dotsBtn) {
        // Slow path: click to navigate — active rows always render the button.
        log('Focus did not reveal dots button, falling back to navigation');
        const clickTarget = titleEl || row.firstElementChild || row;
        clickTarget.click();
        await sleep(300);
        dotsBtn = await awaitElement('[aria-label="Delete, rename, and more…"]', { timeout: 3000 })
          .catch(() => null);
      }

      if (!dotsBtn) throw new Error(`Dots button not found for "${title}"`);

      dotsBtn.click();
      await awaitElement('.trash, [class*="trash"]', { timeout: 3000 });

      const allMenuItems = [...document.querySelectorAll('[role="menuitem"]')];
      const deleteItem = allMenuItems.find(item =>
        !item.classList.contains('notion-sidebar-chat-item') &&
        (item.querySelector('.trash, [class*="trash"]') ||
         item.textContent.trim().toLowerCase() === 'delete')
      );

      if (!deleteItem) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        throw new Error(`Delete item not found for "${title}"`);
      }

      deleteItem.click();

      const confirmBtn = await awaitElement('.notion-dialog-renderer-accept-item', { timeout: 3000 });
      confirmBtn.click();

      await awaitRemoval(row);
      log(`Deleted notion: "${title}"`);
    }
  };

  // ── Platform: ChatGPT ──────────────────────────────────────────────────────
  // Uses ChatGPT's internal REST API directly — no UI navigation needed.
  // Requires a Bearer token fetched from /api/auth/session.

  const chatgpt = {
    _token: null,

    async getToken() {
      if (this._token) return this._token;
      try {
        const res = await fetch('/api/auth/session', { credentials: 'include' });
        const data = await res.json();
        this._token = data?.accessToken ?? null;
        log(`ChatGPT token: ${this._token ? 'obtained' : 'NOT FOUND — check session'}`);
      } catch (e) {
        log('Failed to fetch ChatGPT session token:', e);
      }
      return this._token;
    },

    getAllRows() {
      const rows = [...document.querySelectorAll('nav li')]
        .filter(li => li.querySelector('a[href*="/c/"]'));
      log(`getAllRows (chatgpt): ${rows.length}`);
      return rows;
    },

    async deleteRow(row) {
      const link = row.querySelector('a[href*="/c/"]');
      const title = link ? link.textContent.trim().slice(0, 40) : '(unknown)';
      const match = (link?.href || '').match(/\/c\/([a-zA-Z0-9-]+)/);

      if (!match) throw new Error(`Could not extract conversation ID for "${title}"`);
      const id = match[1];
      log(`Deleting chatgpt via API: "${title}" (${id})`);

      const token = await this.getToken();
      if (!token) throw new Error('No auth token — cannot delete via API');

      const res = await fetch(`/backend-api/conversation/${id}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ is_visible: false })
      });

      log(`API response for "${title}": ${res.status}`);
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`API ${res.status} for "${title}": ${body.slice(0, 100)}`);
      }

      row.remove();
      log(`Deleted chatgpt: "${title}"`);
    }
  };

  // ── Platform dispatch ──────────────────────────────────────────────────────

  const platform = PLATFORM === 'notion' ? notion : chatgpt;
  log(`Platform: ${PLATFORM}`);

  // ── Shared: checkbox injection ─────────────────────────────────────────────

  function attachCheckbox(row) {
    if (row.dataset.nlcdAttached) return;
    row.dataset.nlcdAttached = '1';

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'nlcd-checkbox';
    cb.addEventListener('change', e => {
      e.stopPropagation();
      if (cb.checked) {
        selected.add(row);
        row.classList.add('nlcd-row-selected');
      } else {
        selected.delete(row);
        row.classList.remove('nlcd-row-selected');
      }
      updateToolbar();
    });
    cb.addEventListener('click', e => e.stopPropagation());
    cb.addEventListener('mousedown', e => e.stopPropagation());

    row.style.position = 'relative';
    row.appendChild(cb);
  }

  function detachCheckbox(row) {
    delete row.dataset.nlcdAttached;
    const cb = row.querySelector('.nlcd-checkbox');
    if (cb) cb.remove();
    row.classList.remove('nlcd-row-selected');
    selected.delete(row);
  }

  // ── Shared: toolbar ────────────────────────────────────────────────────────

  function createToolbar() {
    const bar = document.createElement('div');
    bar.id = 'nlcd-toolbar';
    bar.className = 'nlcd-toolbar';

    const selectAll = document.createElement('button');
    selectAll.className = 'nlcd-btn';
    selectAll.textContent = 'Select all';
    selectAll.addEventListener('click', () => {
      platform.getAllRows().forEach(row => {
        attachCheckbox(row);
        const cb = row.querySelector('.nlcd-checkbox');
        if (cb && !cb.checked) { cb.checked = true; cb.dispatchEvent(new Event('change')); }
      });
    });

    const deleteBtn = document.createElement('button');
    deleteBtn.className = 'nlcd-btn nlcd-btn-danger';
    deleteBtn.id = 'nlcd-delete-btn';
    deleteBtn.textContent = 'Delete selected (0)';
    deleteBtn.addEventListener('click', () => {
      if (!isDeleting && selected.size > 0) deleteSelected();
    });

    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'nlcd-btn nlcd-btn-cancel';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.addEventListener('click', exitSelectionMode);

    bar.appendChild(selectAll);
    bar.appendChild(deleteBtn);
    bar.appendChild(cancelBtn);
    document.body.appendChild(bar);
    return bar;
  }

  function updateToolbar() {
    if (!toolbar) return;
    const btn = document.getElementById('nlcd-delete-btn');
    if (btn) btn.textContent = `Delete selected (${selected.size})`;
  }

  // ── Shared: selection mode ─────────────────────────────────────────────────

  function enterSelectionMode() {
    log('Entering selection mode');
    selectionMode = true;
    observer.disconnect();
    toolbar = createToolbar();
    const rows = platform.getAllRows();
    log(`Attaching checkboxes to ${rows.length} row(s)`);
    rows.forEach(attachCheckbox);
    updateToolbar();
    startObserver();
  }

  function exitSelectionMode() {
    log('Exiting selection mode');
    selectionMode = false;
    isDeleting = false;
    observer.disconnect();
    platform.getAllRows().forEach(detachCheckbox);
    selected.clear();
    if (toolbar) { toolbar.remove(); toolbar = null; }
    startObserver();
  }

  function toggleSelectionMode() {
    if (selectionMode) exitSelectionMode();
    else enterSelectionMode();
  }

  // ── Shared: bulk delete loop ───────────────────────────────────────────────

  async function deleteSelected() {
    isDeleting = true;
    const rows = [...selected];
    const deleteBtn = document.getElementById('nlcd-delete-btn');
    if (deleteBtn) { deleteBtn.textContent = 'Deleting…'; deleteBtn.disabled = true; }

    for (const row of rows) {
      try {
        await platform.deleteRow(row);
        selected.delete(row);
        updateToolbar();
        if (deleteBtn) deleteBtn.textContent = `Deleting… (${selected.size} left)`;
      } catch (err) {
        console.warn('[nlcd] Failed:', err.message);
        detachCheckbox(row);
        selected.delete(row);
      }
    }

    isDeleting = false;
    if (deleteBtn) { deleteBtn.disabled = false; }
    if (selectionMode) {
      platform.getAllRows().forEach(attachCheckbox);
      updateToolbar();
    }
  }

  // ── Shared: MutationObserver ───────────────────────────────────────────────

  let scanScheduled = false;

  const observer = new MutationObserver(mutations => {
    if (!selectionMode || scanScheduled) return;
    const hasExternal = mutations.some(m =>
      [...m.addedNodes].some(n =>
        n.nodeType === Node.ELEMENT_NODE &&
        !n.classList.contains('nlcd-checkbox') &&
        n.id !== 'nlcd-toolbar'
      )
    );
    if (!hasExternal) return;
    scanScheduled = true;
    setTimeout(() => {
      scanScheduled = false;
      if (selectionMode) {
        observer.disconnect();
        platform.getAllRows().forEach(attachCheckbox);
        updateToolbar();
        startObserver();
      }
    }, 200);
  });

  function startObserver() {
    observer.observe(document.body, { childList: true, subtree: true });
  }

  startObserver();

  // ── Shared: keyboard shortcut Alt+N ───────────────────────────────────────

  document.addEventListener('keydown', e => {
    if (e.altKey && e.key === 'n' && !isDeleting) {
      e.preventDefault();
      toggleSelectionMode();
    }
  });

  log('Content script loaded. Alt+N to toggle selection mode.');
})();
