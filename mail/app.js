(() => {
  'use strict';

  const DEFAULT_API_BASE = 'https://api.mail.akaros.si';
  const KEY_STORAGE = 'rossi-mail-api-key';
  const BASE_STORAGE = 'rossi-mail-api-base';
  const LEGACY_KEY_STORAGE = 'akaros-mail-api-key';
  const LEGACY_BASE_STORAGE = 'akaros-mail-api-base';
  const MAX_ATTACHMENTS_SIZE = 10 * 1024 * 1024;
  const FOLDER_LABELS = {
    inbox: '收件箱',
    sent: '已发送',
    junk: '垃圾邮件',
    failed: '发件失败',
    outbox: '发件箱',
    trash: '垃圾箱',
    all: '全部邮件'
  };
  const FOLDER_LABELS_EN = {
    inbox: 'INBOX',
    sent: 'SENT',
    junk: 'JUNK',
    failed: 'FAILED',
    outbox: 'OUTBOX',
    trash: 'TRASH',
    all: 'ALL MAIL'
  };
  const FILTER_FIELD_OPTIONS = [
    { value: 'domain', label: '发件域名' },
    { value: 'from', label: '发件人地址' },
    { value: 'from_name', label: '发件人名称' },
    { value: 'to', label: '收件地址' },
    { value: 'subject', label: '主题' },
    { value: 'body', label: '正文内容' },
    { value: 'has_attachment', label: '是否有附件' }
  ];
  const FILTER_FIELD_LABELS = Object.fromEntries(FILTER_FIELD_OPTIONS.map((item) => [item.value, item.label]));
  const FILTER_OP_LABELS = { contains: '包含', equals: '等于', not_contains: '不包含', domain_is: '域名属于（含子域）' };
  const FILTER_ACTION_OPTIONS = [
    { value: 'junk', label: '移入垃圾邮件箱（可恢复，同步到 IMAP 的 Junk）' },
    { value: 'discard', label: '直接丢弃（不保存、不退信）' },
    { value: 'reject', label: '拒收并退信（SMTP Reject）' },
    { value: 'inbox', label: '保留到收件箱（白名单）' }
  ];
  const FILTER_ACTION_LABELS = { junk: '移入垃圾邮件', discard: '直接丢弃', reject: '拒收退信', inbox: '保留收件箱' };

  const $ = (id) => document.getElementById(id);
  const dom = {
    loginView: $('login-view'),
    loginForm: $('login-form'),
    loginError: $('login-error'),
    apiKey: $('api-key'),
    apiBase: $('api-base'),
    app: $('app'),
    searchForm: $('search-form'),
    searchInput: $('search-input'),
    refreshButton: $('refresh-button'),
    logoutButton: $('logout-button'),
    accountLabel: $('account-label'),
    folderNav: $('folder-nav'),
    folderTitle: $('folder-title'),
    folderEyebrow: $('folder-eyebrow'),
    mobileFolderSelect: $('mobile-folder-select'),
    messageCount: $('message-count'),
    messageList: $('message-list'),
    messageDetail: $('message-detail'),
    listPanel: $('list-panel'),
    detailPanel: $('detail-panel'),
    routingPanel: $('routing-panel'),
    routingContent: $('routing-content'),
    composeModal: $('compose-modal'),
    composeTitle: $('compose-title'),
    composeForm: $('compose-form'),
    composeFrom: $('compose-from'),
    composeFromName: $('compose-from-name'),
    composeTo: $('compose-to'),
    composeCc: $('compose-cc'),
    composeBcc: $('compose-bcc'),
    composeSubject: $('compose-subject'),
    composeText: $('compose-text'),
    composeInReplyTo: $('compose-in-reply-to'),
    composeReferences: $('compose-references'),
    composeFiles: $('compose-files'),
    composeFileList: $('compose-file-list'),
    sendButton: $('send-button'),
    toast: $('toast')
  };

  function storageGet(key) {
    try { return localStorage.getItem(key); } catch { return null; }
  }

  function storageSet(key, value) {
    try { localStorage.setItem(key, value); } catch { /* Storage can be unavailable. */ }
  }

  function storageRemove(key) {
    try { localStorage.removeItem(key); } catch { /* Storage can be unavailable. */ }
  }

  function migrateStorage(legacyKey, currentKey) {
    const legacyValue = storageGet(legacyKey);
    if (legacyValue === null) return;
    if (storageGet(currentKey) === null) storageSet(currentKey, legacyValue);
    storageRemove(legacyKey);
  }
  migrateStorage(LEGACY_KEY_STORAGE, KEY_STORAGE);
  migrateStorage(LEGACY_BASE_STORAGE, BASE_STORAGE);

  const entryUrl = new URL(window.location.href);
  if (entryUrl.searchParams.has('key')) {
    const keyFromUrl = (entryUrl.searchParams.get('key') || '').trim();
    if (keyFromUrl) storageSet(KEY_STORAGE, keyFromUrl);
    entryUrl.searchParams.delete('key');
    window.history.replaceState(null, '', `${entryUrl.pathname}${entryUrl.search}${entryUrl.hash}`);
  }

  function normalizeBase(value) {
    const raw = String(value || '').trim();
    const url = new URL(raw || DEFAULT_API_BASE);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('API 地址无效');
    url.search = '';
    url.hash = '';
    return url.toString().replace(/\/+$/, '');
  }

  let savedBase = DEFAULT_API_BASE;
  try { savedBase = normalizeBase(storageGet(BASE_STORAGE) || DEFAULT_API_BASE); } catch { /* Use default. */ }

  const state = {
    key: storageGet(KEY_STORAGE) || '',
    apiBase: savedBase,
    view: 'mail',
    folder: 'inbox',
    query: '',
    messages: [],
    loadingList: false,
    listError: '',
    selectedId: null,
    message: null,
    attachments: [],
    loadingDetail: false,
    detailError: '',
    detailMode: 'html',
    routing: null,
    identity: null,
    loadingRouting: false,
    routingError: '',
    filterRules: [],
    filterRulesError: '',
    smtp: null,
    smtpError: '',
    semantic: null,
    semanticError: '',
    addressStats: null,
    addressStatsError: '',
    filterDraft: null,
    filterPreview: null,
    composeFiles: [],
    sending: false,
    listRequest: 0,
    detailRequest: 0,
    routingRequest: 0
  };

  let toastTimer = 0;
  let searchTimer = 0;
  let lastFocused = null;

  class ApiError extends Error {
    constructor(message, status) {
      super(message);
      this.status = status;
    }
  }

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[char]);
  }

  function icon(name, className = '') {
    const allowed = new Set(['mail', 'compose', 'route', 'refresh', 'logout', 'search', 'inbox', 'send', 'alert', 'outbox', 'trash', 'junk', 'all', 'back', 'reply', 'forward', 'paperclip', 'download', 'close']);
    const safeName = allowed.has(name) ? name : 'mail';
    return `<svg class="icon${className ? ` ${esc(className)}` : ''}" aria-hidden="true"><use href="#i-${safeName}"></use></svg>`;
  }

  function toast(message) {
    window.clearTimeout(toastTimer);
    const singleLine = String(message || '操作失败').replace(/\s+/g, ' ').trim();
    dom.toast.textContent = singleLine.length > 30 ? `${singleLine.slice(0, 29)}…` : singleLine;
    dom.toast.hidden = false;
    toastTimer = window.setTimeout(() => { dom.toast.hidden = true; }, 2400);
  }

  function showError(error, fallback = '操作失败') {
    if (error && error.status === 401) return;
    if (error instanceof TypeError) {
      toast('网络错误');
      return;
    }
    toast(error && error.message ? error.message : fallback);
  }

  async function request(path, options = {}) {
    if (!state.key) throw new ApiError('未授权', 401);
    const headers = new Headers(options.headers || {});
    headers.set('Authorization', `Bearer ${state.key}`);
    headers.set('Accept', options.responseType === 'blob' ? '*/*' : 'application/json');
    const init = { method: options.method || 'GET', headers, credentials: 'omit' };
    if (options.body !== undefined) {
      headers.set('Content-Type', 'application/json');
      init.body = JSON.stringify(options.body);
    }

    let response;
    try {
      response = await fetch(`${state.apiBase}${path}`, init);
    } catch (error) {
      throw error;
    }

    if (response.status === 401) {
      handleUnauthorized();
      throw new ApiError('未授权', 401);
    }

    if (!response.ok) {
      let message = `请求失败 (${response.status})`;
      try {
        const data = await response.json();
        if (data && typeof data.error === 'string' && data.error) message = data.error;
      } catch { /* Keep the short HTTP error. */ }
      throw new ApiError(message, response.status);
    }

    if (options.responseType === 'blob') return response.blob();
    if (response.status === 204) return null;
    const text = await response.text();
    if (!text) return null;
    try { return JSON.parse(text); } catch { throw new ApiError('响应无效', response.status); }
  }

  function handleUnauthorized() {
    storageRemove(KEY_STORAGE);
    state.key = '';
    resetSession();
    dom.app.hidden = true;
    dom.composeModal.hidden = true;
    dom.loginView.hidden = false;
    updateFunctionLabel();
    dom.loginError.textContent = '请重新登录';
    dom.loginError.hidden = false;
    dom.apiKey.value = '';
    window.setTimeout(() => dom.apiKey.focus(), 0);
  }

  function resetSession() {
    state.listRequest += 1;
    state.detailRequest += 1;
    state.routingRequest += 1;
    state.messages = [];
    state.selectedId = null;
    state.message = null;
    state.attachments = [];
    state.routing = null;
    state.identity = null;
    dom.accountLabel.textContent = '';
    state.composeFiles = [];
    state.sending = false;
    composeMode = null;
    state.view = 'mail';
    state.loadingList = false;
    state.loadingDetail = false;
    state.loadingRouting = false;
    dom.app.classList.remove('detail-open', 'route-open');
    dom.toast.hidden = true;
  }

  function formatDate(value, withTime = false) {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    const now = new Date();
    const sameDay = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
    const options = withTime
      ? { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }
      : sameDay
        ? { hour: '2-digit', minute: '2-digit', hour12: false }
        : date.getFullYear() === now.getFullYear()
          ? { month: '2-digit', day: '2-digit' }
          : { year: 'numeric', month: '2-digit', day: '2-digit' };
    return new Intl.DateTimeFormat('zh-CN', options).format(date);
  }

  function formatSize(value) {
    const bytes = Number(value);
    if (!Number.isFinite(bytes) || bytes < 0) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KiB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  }

  function parseAddresses(value) {
    if (value === null || value === undefined || value === '') return [];
    let parsed = value;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed) return [];
      if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
        try { parsed = JSON.parse(trimmed); } catch { parsed = value; }
      }
    }
    if (Array.isArray(parsed)) return parsed.flatMap((entry) => parseAddresses(entry));
    if (typeof parsed === 'object') {
      const email = parsed.email || parsed.address || '';
      const name = parsed.name || parsed.display_name || '';
      if (email && name) return [`${name} <${email}>`];
      return email ? [String(email)] : [];
    }
    return String(parsed).split(/[,;\n]/).map((entry) => entry.trim()).filter(Boolean);
  }

  function messageAddresses(message, field) {
    const jsonValue = message[`${field}_json`];
    const values = parseAddresses(jsonValue !== undefined && jsonValue !== null && jsonValue !== '' ? jsonValue : message[field]);
    return values;
  }

  function senderLabel(message) {
    if (message.direction === 'out') {
      const recipients = messageAddresses(message, 'to');
      return recipients.length ? `至 ${recipients.join(', ')}` : '至';
    }
    return message.from_name || message.from_email || '';
  }

  function setView(view) {
    state.view = view;
    const routing = view === 'routing';
    dom.app.classList.toggle('route-open', routing);
    dom.routingPanel.hidden = !routing;
    dom.listPanel.hidden = routing;
    dom.detailPanel.hidden = routing;
    dom.searchForm.hidden = routing;
    document.querySelectorAll('.bottom-item').forEach((button) => {
      button.classList.toggle('active', button.dataset.action === (routing ? 'routing' : 'mail'));
    });
    document.querySelectorAll('.routing-nav').forEach((button) => button.classList.toggle('active', routing));
    updateFunctionLabel();
  }

  function updateFolderNav() {
    dom.folderTitle.textContent = FOLDER_LABELS[state.folder] || '邮件';
    dom.folderEyebrow.textContent = `// ${FOLDER_LABELS_EN[state.folder] || 'MAIL'}`;
    dom.mobileFolderSelect.value = state.folder;
    document.querySelectorAll('[data-folder]').forEach((button) => {
      button.classList.toggle('active', button.dataset.folder === state.folder);
      if (button.dataset.folder === state.folder) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
      if (button.closest('.status-folders') && button.dataset.folder === state.folder) {
        button.closest('.status-folders').open = true;
      }
    });
    updateFunctionLabel();
  }

  function renderList() {
    dom.messageCount.textContent = state.messages.length ? `${state.messages.length} 封` : '';
    if (state.loadingList && !state.messages.length) {
      dom.messageList.innerHTML = '<div class="loading-state"><span class="loading-bar"></span>正在加载邮件</div>';
      return;
    }
    if (state.listError && !state.messages.length) {
      dom.messageList.innerHTML = `<div class="error-state"><div>邮件加载失败<br><button class="text-button" type="button" data-action="retry-list">重试</button></div></div>`;
      return;
    }
    if (!state.messages.length) {
      dom.messageList.innerHTML = '<div class="empty-state"><div><strong>没有邮件</strong><span>此文件夹中的邮件会显示在这里</span></div></div>';
      return;
    }

    dom.messageList.innerHTML = state.messages.map((message, index) => {
      const id = String(message.id);
      const unread = message.direction !== 'out' && !message.is_read;
      const failed = message.folder === 'failed' || message.status === 'failed';
      const pending = !failed && (message.folder === 'outbox' || message.status === 'queued' || message.status === 'pending');
      const count = Number(message.attachment_count) || 0;
      return `<button type="button" class="message-item${unread ? ' unread' : ''}${state.selectedId === id ? ' selected' : ''}" data-message-id="${esc(id)}">
        <span class="message-index">${String(index + 1).padStart(2, '0')}</span>
        <span class="message-main">
          <span class="message-line"><span class="sender">${esc(senderLabel(message))}</span><time class="message-date">${esc(formatDate(message.created_at))}</time></span>
          <span class="subject">${esc(message.subject || '(无主题)')}</span>
          <span class="snippet">${esc(message.snippet || '')}</span>
          <span class="message-meta">
            ${failed ? '<span class="badge failed">失败</span>' : ''}
            ${pending ? '<span class="badge pending">待发</span>' : ''}
            ${count > 0 ? `${icon('paperclip')}<span>${esc(count)}</span>` : ''}
          </span>
        </span>
      </button>`;
    }).join('') + renderLoadMoreFooter();
  }

  function renderLoadMoreFooter() {
    if (!state.hasMore && !state.loadingMore) return '';
    const totalHint = Number(state.totalMessages) > state.messages.length ? `<span class="load-more-hint">已显示 ${state.messages.length} / 共 ${state.totalMessages} 封</span>` : `<span class="load-more-hint">已显示 ${state.messages.length} 封</span>`;
    return `<div class="load-more-bar">
      <button type="button" class="button subtle load-more-btn" data-action="load-more" ${state.loadingMore ? 'disabled' : ''}>${state.loadingMore ? '加载中…' : '加载更多邮件'}</button>
      ${totalHint}
    </div>`;
  }

  async function loadIdentity() {
    const identity = await request('/api/me');
    state.identity = identity;
    const account = identity.account || '全部邮箱';
    dom.accountLabel.textContent = account;
    dom.accountLabel.title = account;
    dom.app.querySelector('.brand').title = account;
  }

  async function initializeMailbox() {
    // Authentication is part of the initial load, not a confirmed empty inbox.
    state.loadingList = true;
    state.listError = '';
    renderList();
    try {
      await loadIdentity();
    } catch (error) {
      state.loadingList = false;
      if (state.key) {
        state.listError = error.message || '登录失败';
        renderList();
        showError(error, '登录失败');
      }
      return;
    }
    await loadMessages();
  }

  async function loadMessages({ silent = false } = {}) {
    const ticket = ++state.listRequest;
    state.loadingList = true;
    state.listError = '';
    const keepScrollTop = dom.messageList.scrollTop;
    const keepPages = silent ? Math.max(1, Math.min(20, Math.ceil((state.messages.length || 0) / 100))) : 1;
    if (!silent || !state.messages.length) renderList();
    try {
      const collected = [];
      let cursor = null;
      let lastData = null;
      for (let p = 0; p < keepPages; p++) {
        const params = new URLSearchParams({ folder: state.folder, limit: '100' });
        if (state.query) params.set('q', state.query);
        if (cursor) params.set('cursor', cursor);
        const data = await request(`/api/messages?${params.toString()}`);
        if (ticket !== state.listRequest) return;
        lastData = data;
        const pageItems = data && Array.isArray(data.messages) ? data.messages : [];
        collected.push(...pageItems);
        cursor = data && data.next_cursor ? data.next_cursor : null;
        if (!cursor || pageItems.length === 0) break;
      }
      const seen = new Set();
      state.messages = collected.filter((m) => {
        const id = String(m.id);
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      });
      state.nextCursor = cursor || null;
      state.hasMore = Boolean(state.nextCursor);
      state.totalMessages = lastData && Number.isFinite(Number(lastData.total)) ? Number(lastData.total) : state.messages.length;
      state.loadingList = false;
      renderList();
      if (silent) dom.messageList.scrollTop = keepScrollTop;
    } catch (error) {
      if (ticket !== state.listRequest) return;
      state.listError = error.message || '加载失败';
      state.loadingList = false;
      renderList();
      if (silent) dom.messageList.scrollTop = keepScrollTop;
      if (!silent) showError(error, '加载失败');
    }
  }

  async function loadMoreMessages() {
    if (state.loadingMore || state.loadingList || !state.hasMore || !state.nextCursor) return;
    const ticket = state.listRequest;
    const keepScrollTop = dom.messageList.scrollTop;
    state.loadingMore = true;
    renderList();
    dom.messageList.scrollTop = keepScrollTop;
    try {
      const params = new URLSearchParams({ folder: state.folder, limit: '100' });
      if (state.query) params.set('q', state.query);
      params.set('cursor', state.nextCursor);
      const data = await request(`/api/messages?${params.toString()}`);
      if (ticket !== state.listRequest) { state.loadingMore = false; return; }
      const incoming = data && Array.isArray(data.messages) ? data.messages : [];
      const seen = new Set(state.messages.map((m) => String(m.id)));
      for (const item of incoming) {
        const id = String(item.id);
        if (!seen.has(id)) {
          state.messages.push(item);
          seen.add(id);
        }
      }
      state.nextCursor = data && data.next_cursor ? data.next_cursor : null;
      state.hasMore = Boolean(state.nextCursor);
      state.totalMessages = data && Number.isFinite(Number(data.total)) ? Number(data.total) : state.messages.length;
      state.loadingMore = false;
      renderList();
      dom.messageList.scrollTop = keepScrollTop;
    } catch (error) {
      state.loadingMore = false;
      if (ticket === state.listRequest) {
        renderList();
        dom.messageList.scrollTop = keepScrollTop;
      }
      showError(error, '加载更多失败');
    }
  }

  function clearDetail() {
    state.detailRequest += 1;
    state.selectedId = null;
    state.message = null;
    state.attachments = [];
    state.loadingDetail = false;
    state.detailError = '';
    state.detailMode = 'html';
    dom.app.classList.remove('detail-open');
    dom.messageDetail.innerHTML = '<div class="empty-state"><span class="empty-copy">选择一封邮件查看内容</span></div>';
    updateFunctionLabel();
    renderList();
  }

  function metaRow(label, value) {
    if (!value || (Array.isArray(value) && !value.length)) return '';
    const display = Array.isArray(value) ? value.join(', ') : value;
    return `<div class="meta-row"><dt>${esc(label)}</dt><dd>${esc(display)}</dd></div>`;
  }

  function messageText(message) {
    if (message.text) return String(message.text);
    if (message.html) {
      const document = new DOMParser().parseFromString(String(message.html), 'text/html');
      const text = (document.body.textContent || '').replace(/\r/g, '').trim();
      return text || '无正文';
    }
    return '无正文';
  }

  function htmlDocument(content) {
    const safeContent = String(content || '')
      .replace(/(\b(?:src|poster|background)\s*=\s*["'])http:\/\//gi, '$1https://')
      .replace(/(\b(?:src|poster|background)\s*=\s*)http:\/\//gi, '$1https://')
      .replace(/(\bsrcset\s*=\s*["'])([^"']*)/gi, (_, prefix, value) => `${prefix}${value.replace(/http:\/\//gi, 'https://')}`)
      .replace(/(url\(\s*['"]?)http:\/\//gi, '$1https://');
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; connect-src 'none'; img-src data: https:; media-src 'none'; object-src 'none'; frame-src 'none'; child-src 'none'; font-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><meta name="referrer" content="no-referrer"><style>html,body{margin:0;padding:0;background:#fff;color:#161616;font:14px/1.65 -apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;overflow-wrap:anywhere}body{padding:16px}img,svg,video{max-width:100%;height:auto}table{max-width:100%}a{color:#161616;text-decoration-color:#fffa00}</style></head><body>${safeContent}</body></html>`;
  }

  function renderDetail() {
    if (state.loadingDetail) {
      dom.messageDetail.innerHTML = '<div class="loading-state">加载中…</div>';
      return;
    }
    if (state.detailError) {
      dom.messageDetail.innerHTML = '<div class="error-state">加载失败</div>';
      return;
    }
    const message = state.message;
    if (!message) {
      dom.messageDetail.innerHTML = '<div class="empty-state"><span class="empty-copy">选择一封邮件查看内容</span></div>';
      return;
    }

    const inTrash = message.folder === 'trash' || message.folder === 'junk';
    const read = Boolean(message.is_read);
    const attachments = Array.isArray(state.attachments) ? state.attachments : [];
    const showHtml = state.detailMode === 'html' && Boolean(message.html);
    const body = showHtml
      ? '<iframe id="html-preview" class="html-frame" title="HTML 邮件" sandbox="" referrerpolicy="no-referrer"></iframe>'
      : `<pre class="text-body">${esc(messageText(message))}</pre>`;

    dom.messageDetail.innerHTML = `<header class="detail-header">
      <div class="detail-title-row">
        <button class="icon-button mobile-back" type="button" data-action="back" title="返回" aria-label="返回">${icon('back')}</button>
        <div class="detail-title-stack">
          <span class="detail-crumb" aria-hidden="true">// ${esc(FOLDER_LABELS_EN[state.folder] || 'MAIL')} / MESSAGE</span>
          <h2>${esc(message.subject || '(无主题)')}</h2>
        </div>
      </div>
      <div class="detail-actions">
        <button class="button subtle" type="button" data-action="reply">${icon('reply')}回复</button>
        <button class="button subtle" type="button" data-action="forward">${icon('forward')}转发</button>
        <button class="button subtle" type="button" data-action="toggle-read">${read ? '标为未读' : '标为已读'}</button>
        ${inTrash
          ? '<button class="button subtle" type="button" data-action="restore">恢复</button><button class="button danger" type="button" data-action="delete-permanent">彻底删除</button>'
          : `${message.direction === 'in' ? `<button class="button subtle" type="button" data-action="mark-junk">${icon('junk')}标为垃圾</button><button class="button subtle" type="button" data-action="rule-for-sender">过滤发件人</button>` : ''}<button class="button danger" type="button" data-action="delete">${icon('trash')}删除</button>`}
      </div>
    </header>
    <dl class="detail-meta">
      ${metaRow('发件人', message.from_name ? `${message.from_name} <${message.from_email || ''}>` : message.from_email)}
      ${metaRow('收件人', messageAddresses(message, 'to'))}
      ${metaRow('抄送', messageAddresses(message, 'cc'))}
      ${metaRow('密送', messageAddresses(message, 'bcc'))}
      ${metaRow('日期', formatDate(message.created_at, true))}
    </dl>
    ${message.error ? `<div class="detail-error">${esc(message.error)}</div>` : ''}
    ${attachments.length ? `<div class="detail-attachments">${attachments.map((attachment) => `<button class="attachment" type="button" data-action="download" data-attachment-id="${esc(attachment.id)}">
      ${icon('download')}<span class="attachment-name">${esc(attachment.filename || '附件')}</span><span class="attachment-size">${esc(formatSize(attachment.size))}</span>
    </button>`).join('')}</div>` : ''}
    ${message.html ? `<div class="body-toolbar"><button class="text-button${showHtml ? '' : ' active'}" type="button" data-action="body-text">文本</button><button class="text-button${showHtml ? ' active' : ''}" type="button" data-action="body-html">HTML</button></div>` : ''}
    <div class="message-body">${body}</div>`;

    if (showHtml) {
      const frame = $('html-preview');
      frame.srcdoc = htmlDocument(message.html);
    }
  }

  async function openMessage(id) {
    const normalizedId = String(id);
    const ticket = ++state.detailRequest;
    state.selectedId = normalizedId;
    state.message = null;
    state.attachments = [];
    state.detailMode = 'html';
    state.detailError = '';
    state.loadingDetail = true;
    dom.app.classList.add('detail-open');
    updateFunctionLabel();
    renderList();
    renderDetail();
    try {
      const data = await request(`/api/messages/${encodeURIComponent(normalizedId)}`);
      if (ticket !== state.detailRequest) return;
      state.message = data && data.message ? data.message : null;
      state.attachments = data && Array.isArray(data.attachments) ? data.attachments : [];
      state.loadingDetail = false;
      renderDetail();

      if (state.message && (state.message.is_read === false || state.message.is_read === 0)) {
        try {
          await request(`/api/messages/${encodeURIComponent(normalizedId)}`, { method: 'PATCH', body: { is_read: true } });
          if (ticket !== state.detailRequest) return;
          state.message.is_read = true;
          renderDetail();
          loadMessages({ silent: true });
        } catch (error) {
          if (error.status !== 401 && ticket === state.detailRequest) loadMessages({ silent: true });
        }
      }
    } catch (error) {
      if (ticket !== state.detailRequest) return;
      state.loadingDetail = false;
      state.detailError = error.message || '加载失败';
      renderDetail();
      showError(error, '加载失败');
    }
  }

  async function toggleRead() {
    if (!state.message) return;
    const id = state.selectedId;
    const isRead = !Boolean(state.message.is_read);
    try {
      await request(`/api/messages/${encodeURIComponent(id)}`, { method: 'PATCH', body: { is_read: isRead } });
      state.message.is_read = isRead;
      renderDetail();
      toast(isRead ? '已标为已读' : '已标为未读');
      loadMessages({ silent: true });
    } catch (error) { showError(error); }
  }

  async function removeMessage(permanent = false) {
    if (!state.selectedId) return;
    if (permanent && !window.confirm('永久删除？')) return;
    const id = state.selectedId;
    try {
      await request(`/api/messages/${encodeURIComponent(id)}${permanent ? '?permanent=1' : ''}`, { method: 'DELETE' });
      clearDetail();
      toast('已删除');
      loadMessages();
    } catch (error) { showError(error, '删除失败'); }
  }

  async function restoreMessage() {
    if (!state.selectedId) return;
    const id = state.selectedId;
    try {
      await request(`/api/messages/${encodeURIComponent(id)}`, { method: 'PATCH', body: { folder: 'inbox' } });
      clearDetail();
      toast('已恢复');
      loadMessages();
    } catch (error) { showError(error, '恢复失败'); }
  }


  async function markAsJunk() {
    if (!state.selectedId || !state.message) return;
    const id = state.selectedId;
    try {
      await request(`/api/messages/${encodeURIComponent(id)}`, { method: 'PATCH', body: { folder: 'junk' } });
      clearDetail();
      toast('已移入垃圾邮件');
      loadMessages();
    } catch (error) { showError(error, '操作失败'); }
  }

  function openSenderFilter() {
    if (!state.message || !state.message.from_email) return;
    const email = String(state.message.from_email || '').trim().toLowerCase();
    const domain = email.includes('@') ? email.split('@').pop() : email;
    if (!domain) { toast('无法识别该邮件的发件域名'); return; }
    state.filterDraft = {
      id: null,
      name: `拦截 ${domain}`,
      mailbox: defaultScopeMailbox(),
      match: 'all',
      conditions: [{ field: 'domain', op: 'domain_is', value: domain }],
      action: 'junk',
      enabled: true
    };
    state.filterPreview = null;
    clearDetail();
    setView('routing');
    loadRouting().then(() => {
      const target = dom.routingContent.querySelector('#filter-editor-section');
      if (target) target.scrollIntoView({ block: 'start' });
    });
  }

  async function downloadAttachment(id, button) {
    const attachment = state.attachments.find((item) => String(item.id) === String(id));
    if (!attachment) return;
    button.disabled = true;
    try {
      const blob = await request(`/api/attachments/${encodeURIComponent(String(id))}`, { responseType: 'blob' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = attachment.filename || 'attachment';
      link.hidden = true;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    } catch (error) {
      showError(error, '下载失败');
    } finally {
      button.disabled = false;
    }
  }

  function addressListInput(value) {
    return String(value || '').split(/[,;\n]/).map((entry) => entry.trim()).filter(Boolean);
  }

  function validAddresses(values) {
    return values.every((value) => /^[^\s@]+@[^\s@]+$/.test(value));
  }

  function quotedText(message) {
    return messageText(message).split('\n').map((line) => `> ${line}`).join('\n');
  }

  function renderComposeFiles() {
    dom.composeFileList.innerHTML = state.composeFiles.map((file, index) => `<span class="file-chip"><span title="${esc(file.name)}">${esc(file.name)} · ${esc(formatSize(file.size))}</span><button class="icon-button" type="button" data-action="remove-file" data-file-index="${index}" title="移除" aria-label="移除">${icon('close')}</button></span>`).join('');
  }

  function openCompose(mode = 'new') {
    if (state.sending) return;
    lastFocused = document.activeElement;
    composeMode = mode;
    updateFunctionLabel();
    dom.composeForm.reset();
    const accountOnly = state.identity?.role === 'account';
    dom.composeFrom.value = accountOnly ? state.identity.account : 'no-reply@akaros.si';
    dom.composeFrom.readOnly = accountOnly;
    dom.composeInReplyTo.value = '';
    dom.composeReferences.value = '';
    state.composeFiles = [];
    dom.composeFiles.value = '';
    renderComposeFiles();
    dom.composeTitle.textContent = mode === 'reply' ? '回复' : mode === 'forward' ? '转发' : '写邮件';

    const message = state.message;
    if (message && (mode === 'reply' || mode === 'forward')) {
      const subject = String(message.subject || '');
      if (mode === 'reply') {
        const recipients = message.direction === 'out' ? messageAddresses(message, 'to') : [message.from_email].filter(Boolean);
        dom.composeTo.value = recipients.join(', ');
        dom.composeSubject.value = /^re\s*:/i.test(subject) ? subject : `Re: ${subject}`;
        dom.composeText.value = `\n\n${formatDate(message.created_at, true)} ${message.from_email || ''} 写道：\n${quotedText(message)}`;
        dom.composeInReplyTo.value = message.message_id || '';
        dom.composeReferences.value = `${message.references_header || ''} ${message.message_id || ''}`.trim();
      } else {
        dom.composeSubject.value = /^fwd\s*:/i.test(subject) ? subject : `Fwd: ${subject}`;
        dom.composeText.value = `\n\n---------- 转发邮件 ----------\n发件人：${message.from_email || ''}\n日期：${formatDate(message.created_at, true)}\n主题：${subject}\n收件人：${messageAddresses(message, 'to').join(', ')}\n\n${messageText(message)}`;
      }
    }

    dom.composeModal.hidden = false;
    window.setTimeout(() => {
      if (mode === 'reply') dom.composeText.focus();
      else dom.composeTo.focus();
    }, 0);
  }

  function closeCompose(force = false) {
    if (state.sending && !force) return;
    dom.composeModal.hidden = true;
    composeMode = null;
    updateFunctionLabel();
    state.composeFiles = [];
    dom.composeFiles.value = '';
    renderComposeFiles();
    if (lastFocused && typeof lastFocused.focus === 'function') lastFocused.focus();
  }

  function addFiles() {
    const files = Array.from(dom.composeFiles.files || []);
    const combined = state.composeFiles.concat(files);
    const total = combined.reduce((sum, file) => sum + file.size, 0);
    if (total > MAX_ATTACHMENTS_SIZE) {
      toast('附件超过 10 MiB');
      dom.composeFiles.value = '';
      return;
    }
    state.composeFiles = combined;
    dom.composeFiles.value = '';
    renderComposeFiles();
  }

  async function fileBase64(file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const chunkSize = 0x8000;
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length)));
    }
    return btoa(binary);
  }

  async function sendMessage() {
    if (state.sending) return;
    const to = addressListInput(dom.composeTo.value);
    const cc = addressListInput(dom.composeCc.value);
    const bcc = addressListInput(dom.composeBcc.value);
    if (!to.length) { toast('请填写收件人'); return; }
    if (!validAddresses(to.concat(cc, bcc))) { toast('地址无效'); return; }
    const total = state.composeFiles.reduce((sum, file) => sum + file.size, 0);
    if (total > MAX_ATTACHMENTS_SIZE) { toast('附件超过 10 MiB'); return; }

    state.sending = true;
    dom.sendButton.disabled = true;
    dom.sendButton.textContent = '发送中…';
    try {
      const attachments = await Promise.all(state.composeFiles.map(async (file) => ({
        name: file.name,
        type: file.type || 'application/octet-stream',
        data: await fileBase64(file)
      })));
      const payload = {
        from: dom.composeFrom.value.trim(),
        from_name: dom.composeFromName.value.trim(),
        to,
        cc,
        bcc,
        subject: dom.composeSubject.value,
        text: dom.composeText.value,
        attachments
      };
      if (dom.composeInReplyTo.value) payload.in_reply_to = dom.composeInReplyTo.value;
      if (dom.composeReferences.value) payload.references = dom.composeReferences.value;
      await request('/api/send', { method: 'POST', body: payload });
      state.sending = false;
      closeCompose(true);
      toast('已发送');
      loadMessages({ silent: true });
    } catch (error) {
      showError(error, '发送失败');
    } finally {
      state.sending = false;
      dom.sendButton.disabled = false;
      dom.sendButton.innerHTML = `${icon('send')}发送`;
    }
  }

  function routingRuleAddress(rule) {
    const matchers = rule && Array.isArray(rule.matchers) ? rule.matchers : [];
    const literal = matchers.find((matcher) => matcher.type === 'literal' && matcher.field === 'to');
    if (literal) return literal.value || '';
    return matchers.some((matcher) => matcher.type === 'all') ? '全部' : '';
  }

  function routingAction(rule) {
    return rule && Array.isArray(rule.actions) && rule.actions[0] ? rule.actions[0] : {};
  }

  function actionDestination(action) {
    if (!action || !Array.isArray(action.value)) return '';
    return action.value[0] || '';
  }

  function isAdminUser() {
    return (state.routing && state.routing.access && state.routing.access.role === 'admin') || state.identity?.role === 'admin';
  }

  function defaultScopeMailbox() {
    if (isAdminUser()) return '*';
    return state.identity?.account || state.routing?.access?.account || '';
  }

  function newFilterDraft() {
    return {
      id: null,
      name: '',
      mailbox: defaultScopeMailbox(),
      match: 'all',
      conditions: [{ field: 'domain', op: 'domain_is', value: '' }],
      action: 'junk',
      enabled: true
    };
  }

  function ensureFilterDraft() {
    if (!state.filterDraft) state.filterDraft = newFilterDraft();
    return state.filterDraft;
  }

  function opsForField(field) {
    if (field === 'domain') return ['domain_is', 'contains', 'equals', 'not_contains'];
    if (field === 'has_attachment') return ['equals'];
    return ['contains', 'equals', 'not_contains'];
  }

  function syncFilterDraftFromDom() {
    const form = dom.routingContent.querySelector('form[data-form="filter-rule"]');
    if (!form || !state.filterDraft) return;
    const draft = state.filterDraft;
    const pick = (name) => form.querySelector(`[name="${name}"]`);
    const nameEl = pick('name');
    const mbEl = pick('mailbox');
    const matchEl = pick('match');
    const actionEl = pick('action');
    const enabledEl = pick('enabled');
    if (nameEl) draft.name = String(nameEl.value || '');
    if (mbEl) draft.mailbox = String(mbEl.value || '').trim() || draft.mailbox;
    if (matchEl && (matchEl.value === 'all' || matchEl.value === 'any')) draft.match = matchEl.value;
    if (actionEl && FILTER_ACTION_LABELS[actionEl.value]) draft.action = actionEl.value;
    if (enabledEl) draft.enabled = Boolean(enabledEl.checked);
    form.querySelectorAll('[data-cond-row]').forEach((rowEl) => {
      const idx = Number(rowEl.dataset.condRow);
      if (!Number.isInteger(idx) || !draft.conditions[idx]) return;
      const fieldEl = rowEl.querySelector('[data-cond-key="field"]');
      const opEl = rowEl.querySelector('[data-cond-key="op"]');
      const valEl = rowEl.querySelector('[data-cond-key="value"]');
      const field = fieldEl && FILTER_FIELD_LABELS[fieldEl.value] ? fieldEl.value : draft.conditions[idx].field;
      draft.conditions[idx].field = field;
      const op = field === 'has_attachment' ? 'equals' : (opEl && opsForField(field).includes(opEl.value) ? opEl.value : opsForField(field)[0]);
      draft.conditions[idx].op = op;
      if (field === 'has_attachment') {
        draft.conditions[idx].value = valEl && valEl.value === 'no' ? 'no' : 'yes';
      } else if (valEl) {
        draft.conditions[idx].value = String(valEl.value || '');
      }
    });
  }

  function conditionSummary(cond) {
    const field = FILTER_FIELD_LABELS[cond.field] || cond.field;
    if (cond.field === 'has_attachment') return `<span class="filter-chip"><b>附件</b>${cond.value === 'yes' ? '有附件' : '无附件'}</span>`;
    const op = FILTER_OP_LABELS[cond.op] || cond.op;
    return `<span class="filter-chip"><b>${esc(field)}</b>${esc(op)} “${esc(cond.value)}”</span>`;
  }

  function actionBadge(action) {
    const cls = action === 'junk' ? 'ok' : (action === 'discard' || action === 'reject' ? 'danger' : 'off');
    return `<span class="badge ${cls}">${esc(FILTER_ACTION_LABELS[action] || action)}</span>`;
  }

  function renderConditionRow(cond, idx) {
    const ops = opsForField(cond.field);
    const op = ops.includes(cond.op) ? cond.op : ops[0];
    const fieldOptions = FILTER_FIELD_OPTIONS.map((item) => `<option value="${item.value}" ${item.value === cond.field ? 'selected' : ''}>${item.label}</option>`).join('');
    const opOptions = ops.map((value) => `<option value="${value}" ${value === op ? 'selected' : ''}>${FILTER_OP_LABELS[value]}</option>`).join('');
    const placeholder = cond.field === 'domain' ? '例如 fuckattract.com' : cond.field === 'from' || cond.field === 'to' ? 'name@example.com' : '输入关键词';
    const valueControl = cond.field === 'has_attachment'
      ? `<select class="route-control" data-cond-key="value" aria-label="附件判断"><option value="yes" ${cond.value !== 'no' ? 'selected' : ''}>有附件</option><option value="no" ${cond.value === 'no' ? 'selected' : ''}>无附件</option></select>`
      : `<input class="route-control" type="text" maxlength="200" data-cond-key="value" value="${esc(cond.value)}" placeholder="${esc(placeholder)}" aria-label="条件内容">`;
    return `<div class="filter-cond-row" data-cond-row="${idx}">
      <select class="route-control" data-cond-key="field" aria-label="条件字段">${fieldOptions}</select>
      <select class="route-control" data-cond-key="op" aria-label="匹配方式" ${cond.field === 'has_attachment' ? 'disabled' : ''}>${opOptions}</select>
      <div class="cond-value-wrap">${valueControl}</div>
      <button type="button" class="button subtle cond-remove-btn" data-action="cond-remove" data-cond-index="${idx}" aria-label="移除条件">移除</button>
    </div>`;
  }

  function renderFilterPreview() {
    const pv = state.filterPreview;
    if (!pv) return '<span class="route-note">提示：保存「直接丢弃」规则前，建议先点「测试匹配」确认不会误伤正常邮件。</span>';
    if (pv.loading) return '<span class="route-note">正在测试匹配…</span>';
    if (pv.error) return `<span style="color:var(--red)">测试失败：${esc(pv.error)}</span>`;
    const rows = (pv.matches || []).map((m) => `<div class="filter-preview-row"><span class="route-note">${esc(formatDate(m.created_at, true))} · ${esc(FOLDER_LABELS[m.folder] || m.folder)}</span><br>${esc(m.from_name ? `${m.from_name} <${m.from_email}>` : m.from_email)} — ${esc(m.subject || '(无主题)')}</div>`).join('');
    return `<div><strong>预览结果</strong>：最近扫描 ${Number(pv.scanned) || 0} 封来信，匹配 <strong>${Number(pv.matched_count) || 0}</strong> 封${pv.basis === 'snippet' ? '<span class="route-note">（预览检索发件人、主题与正文前 300 字摘要；实际规则对完整正文生效）</span>' : ''}</div>${rows || '<div class="route-note">没有匹配到邮件</div>'}`;
  }

  function renderFilterEditor() {
    const draft = ensureFilterDraft();
    const admin = isAdminUser();
    const accountMailbox = defaultScopeMailbox();
    const mailboxControl = admin
      ? `<input name="mailbox" class="route-control" value="${esc(draft.mailbox || '*')}" placeholder="* 或 contact@akaros.si" spellcheck="false">`
      : `<input name="mailbox" class="route-control" value="${esc(accountMailbox)}" readonly>`;
    const actionOptions = FILTER_ACTION_OPTIONS.map((item) => `<option value="${item.value}" ${item.value === draft.action ? 'selected' : ''}>${item.label}</option>`).join('');
    return `<div class="filter-editor" id="filter-editor-section" data-filter-editor>
      <div class="filter-editor-head">
        <h4>${draft.id ? '编辑过滤规则' : '新建过滤规则'}</h4>
        ${draft.id ? '<button type="button" class="button subtle" data-action="filter-cancel-edit">取消编辑</button>' : ''}
      </div>
      <form class="route-form" data-form="filter-rule">
        <div class="filter-editor-grid">
          <label class="route-field">规则名称（可选）<input name="name" class="route-control" maxlength="80" value="${esc(draft.name)}" placeholder="例如：拦截成人垃圾域名"></label>
          <label class="route-field">适用邮箱${mailboxControl}</label>
          <label class="route-field">条件关系<select name="match" class="route-control"><option value="all" ${draft.match === 'all' ? 'selected' : ''}>满足全部条件（AND）</option><option value="any" ${draft.match === 'any' ? 'selected' : ''}>满足任一条件（OR）</option></select></label>
          <label class="route-field">执行动作<select name="action" class="route-control">${actionOptions}</select></label>
        </div>
        ${admin ? '<p class="route-note">适用邮箱填 * 表示作用于全部邮箱；也可填某个 @akaros.si 地址只过滤发往该地址的邮件。</p>' : ''}
        <div class="route-field">
          <span>匹配条件（${draft.conditions.length}/10）</span>
          <div class="filter-cond-list">${draft.conditions.map((cond, idx) => renderConditionRow(cond, idx)).join('')}</div>
          <div><button type="button" class="button subtle" data-action="cond-add" ${draft.conditions.length >= 10 ? 'disabled' : ''}>+ 添加条件</button></div>
        </div>
        <label class="route-check"><input name="enabled" type="checkbox" ${draft.enabled ? 'checked' : ''}>启用此规则</label>
        <div class="filter-form-actions">
          <button type="button" class="button subtle" data-action="filter-preview">测试匹配（近 200 封）</button>
          <button type="submit" class="button primary">${draft.id ? '保存规则' : '添加规则'}</button>
        </div>
        <div class="filter-preview" id="filter-preview-box">${renderFilterPreview()}</div>
      </form>
    </div>`;
  }

  function renderFilterRuleCard(rule, idx, total) {
    const scopeLabel = rule.mailbox === '*' ? '全部邮箱' : rule.mailbox;
    const joiner = rule.match === 'any' ? ' <strong>或</strong> ' : ' <strong>且</strong> ';
    const summary = rule.conditions.map(conditionSummary).join(joiner);
    return `<div class="filter-rule-card${rule.enabled ? '' : ' disabled'}">
      <div class="filter-rule-head">
        <div class="filter-rule-title"><span class="filter-order">#${idx + 1}</span><strong>${esc(rule.name || '未命名规则')}</strong><span class="badge">${esc(scopeLabel)}</span>${actionBadge(rule.action)}${rule.enabled ? '' : '<span class="badge off">已停用</span>'}</div>
        <div class="filter-rule-btns">
          <button type="button" class="button subtle" data-action="filter-up" data-filter-id="${esc(rule.id)}" ${idx === 0 ? 'disabled' : ''}>上移</button>
          <button type="button" class="button subtle" data-action="filter-down" data-filter-id="${esc(rule.id)}" ${idx === total - 1 ? 'disabled' : ''}>下移</button>
          <button type="button" class="button subtle" data-action="filter-toggle" data-filter-id="${esc(rule.id)}" data-enabled="${rule.enabled ? '1' : '0'}">${rule.enabled ? '停用' : '启用'}</button>
          <button type="button" class="button subtle" data-action="filter-edit" data-filter-id="${esc(rule.id)}">编辑</button>
          <button type="button" class="button subtle" data-action="filter-delete" data-filter-id="${esc(rule.id)}">删除</button>
        </div>
      </div>
      <div class="filter-cond-summary">${summary || '<span class="route-note">（无条件内容）</span>'}</div>
    </div>`;
  }

  function destinationDatalistHtml() {
    const list = state.routing && Array.isArray(state.routing.destinations) ? state.routing.destinations : [];
    const emails = list.map((item) => String(item.email || '')).filter(Boolean);
    return `<datalist id="verified-destinations">${emails.map((email) => `<option value="${esc(email)}"></option>`).join('')}</datalist>`;
  }

  function renderSmtpCard() {
    const smtp = state.smtp;
    if (state.smtpError && !smtp) {
      return `<section class="route-card wide" id="smtp-config-section">
        <div class="route-card-head"><h3>SMTP 和 IMAP 配置</h3></div>
        <div class="route-help error">SMTP 配置加载失败：${esc(state.smtpError)}</div>
        <button type="button" class="button subtle" data-action="retry-routing">重新加载</button>
      </section>`;
    }
    if (!smtp) {
      return `<section class="route-card wide" id="smtp-config-section"><div class="route-card-head"><h3>SMTP 和 IMAP 配置</h3></div><div class="loading-state">加载中…</div></section>`;
    }
    const sourceBadge = smtp.customized ? '<span class="badge ok">自定义配置（D1）</span>' : '<span class="badge">Worker 默认配置</span>';
    let pwStatus = '';
    if (smtp.password_source === 'worker_secret') {
      pwStatus = '<span class="badge ok">密码已配置</span> 来源：Worker Secret（BREVO_SMTP_KEY）';
    } else if (smtp.password_source === 'd1_encrypted') {
      pwStatus = '<span class="badge ok">密码已配置</span> 来源：自定义密码（AES-GCM 加密存于 D1） <button type="button" class="text-button" data-action="smtp-use-worker-pw">改用 Worker 默认密码</button>';
    } else if (smtp.password_source === 'decrypt_error') {
      pwStatus = `<span style="color:var(--red)">${esc(smtp.password_error || '密码无法解密，请重新输入并保存')}</span>`;
    } else {
      pwStatus = '<span style="color:var(--red)">尚未配置 SMTP 密码，发件会失败，请在下方输入密码并保存</span>';
    }
    const portOptions = [[465, '465（SSL/TLS 直连）'], [587, '587（STARTTLS，推荐）'], [2525, '2525（STARTTLS，备用端口）']].map(([p, label]) => `<option value="${p}" ${Number(smtp.port) === p ? 'selected' : ''}>${label}</option>`).join('');
    return `<section class="route-card wide" id="smtp-config-section">
      <div class="route-card-head"><h3>SMTP 和 IMAP 配置</h3>${sourceBadge}</div>
      <div class="route-card-head" style="margin-bottom:10px"><h4 style="margin:0;font-size:15px;font-weight:700">SMTP 配置</h4></div>
      <div class="route-help" style="margin-bottom:12px">密码状态：${pwStatus}</div>
      <form class="route-form" data-form="smtp-config" autocomplete="off">
        <div class="filter-editor-grid">
          <label class="route-field">SMTP 服务器地址<input name="host" class="route-control" value="${esc(smtp.host)}" placeholder="smtp-relay.brevo.com" required spellcheck="false"></label>
          <label class="route-field">端口（加密方式）<select name="port" class="route-control">${portOptions}</select></label>
          <label class="route-field">SMTP 用户名<input name="username" class="route-control" value="${esc(smtp.username)}" autocomplete="off" required spellcheck="false"></label>
          <label class="route-field">默认发件人名称<input name="default_name" class="route-control" value="${esc(smtp.default_name)}" maxlength="80" placeholder="Royirin Rosmontis"></label>
          <label class="route-field">默认发件地址<input name="default_from" type="email" class="route-control" value="${esc(smtp.default_from)}" placeholder="no-reply@akaros.si" required></label>
          <label class="route-field">SMTP 密码 / API Key
            <div class="pw-input-wrap">
              <input name="password" type="password" value="" class="route-control" autocomplete="new-password" placeholder="${smtp.has_password ? '已配置（留空不修改）' : '请输入 SMTP 密码'}">
              <button type="button" class="button subtle pw-show-btn" data-action="smtp-show-pw">显示</button>
            </div>
          </label>
        </div>
        <div class="filter-form-actions">
          <button class="button primary" type="submit">保存 SMTP 配置</button>
          ${smtp.customized ? '<button class="button subtle" type="button" data-action="smtp-reset">重置为默认配置</button>' : ''}
        </div>
      </form>
      <div class="route-help" style="margin-top:12px;margin-bottom:0">
        · 安全限制：仅支持加密端口 <strong>465</strong>（隐式 SSL/TLS）或 <strong>587 / 2525</strong>（强制 STARTTLS 升级加密后才发送账号密码）。<br>
        · 默认发件地址须为 <strong>@akaros.si</strong> 地址，用于管理员网页发件及 MCP 发件未指定 <code>from</code> 时的默认值；子账户发件仍强制使用其自身地址。
      </div>
      ${renderImapSubsection()}
      ${renderCorsSubsection()}
    </section>`;
  }

  function renderCorsSubsection() {
    const cfg = state.corsConfig || { extra_origins: [] };
    const list = Array.isArray(cfg.extra_origins) ? cfg.extra_origins : [];
    const err = state.corsError ? `<div class="route-help error" style="margin-top:10px">CORS 来源加载失败：${esc(state.corsError)}</div>` : '';
    return `
      <div style="border-top:1px solid var(--line);margin:18px 0 16px"></div>
      <div id="cors-settings-section">
        <div class="route-card-head" style="margin-bottom:12px">
          <h4 style="margin:0;font-size:15px;font-weight:700">CORS 来源许可</h4>
          <span class="badge ${list.length ? 'ok' : 'off'}">${list.length ? `额外 ${list.length} 个来源` : '仅默认来源'}</span>
        </div>
        <form class="route-form" data-form="cors-config">
          <label class="route-field">额外允许的跨域来源（每行一个 https:// 来源，或逗号分隔）<textarea name="extra_origins" class="route-control" rows="3" placeholder="https://example.com&#10;https://mail.example.org" spellcheck="false" style="resize:vertical">${esc(list.join('\n'))}</textarea></label>
          <div class="filter-form-actions"><button type="submit" class="button primary">保存 CORS 来源许可</button></div>
        </form>
        ${err}
        <div class="route-note" style="margin-top:10px">默认始终允许 https://akaros.si 和本机 localhost / 127.0.0.1 来源；公网来源须为 https:// 且不支持 * 通配。保存后立即对新的跨域请求生效。</div>
      </div>`;
  }

  function renderImapSubsection() {
    const cfg = state.imapConfig || { hook_enabled: true, server: 'imap.mail.akaros.si', imap_port: 993, webhook_url: 'https://imap.mail.akaros.si/hooks/rossi-mail' };
    const err = state.imapError ? `<div class="route-help error" style="margin-top:10px">IMAP 配置加载失败：${esc(state.imapError)}</div>` : '';
    return `
      <div style="border-top:1px solid var(--line);margin:18px 0 16px"></div>
      <div id="imap-settings-section">
        <div class="route-card-head" style="margin-bottom:12px">
          <h4 style="margin:0;font-size:15px;font-weight:700">外部 IMAP</h4>
          <span class="badge ${cfg.hook_enabled ? 'ok' : 'off'}">${cfg.hook_enabled ? '主动 HOOK 已启用' : '仅轮询模式'}</span>
        </div>
        <form class="route-form" data-form="imap-config">
          <label class="route-check"><input name="hook_enabled" type="checkbox" ${cfg.hook_enabled ? 'checked' : ''}>启用外部 IMAP HOOK</label>
          <label class="route-field">外部 IMAP 服务器地址<input name="server" class="route-control" value="${esc(cfg.server)}" placeholder="imap.mail.akaros.si" required spellcheck="false"></label>
          <div class="filter-form-actions"><button type="submit" class="button primary">保存 IMAP 设置</button></div>
        </form>
        ${err}
        <div class="route-note" style="margin-top:10px">IMAP 端口 ${Number(cfg.imap_port) || 993}（SSL/TLS）· 关闭「启用外部 IMAP HOOK」后不发送实时通知，仅允许外部 IMAP 轮询（约 15 秒）。</div>
      </div>`;
  }

  function renderAddressStatsCard() {
    const data = state.addressStats;
    const rows = data && Array.isArray(data.stats) ? data.stats : [];
    let bodyHtml = '';
    if (state.addressStatsError) {
      bodyHtml = `<div class="route-help error">统计加载失败：${esc(state.addressStatsError)} <button type="button" class="text-button" data-action="retry-routing">重试</button></div>`;
    } else if (!data) {
      bodyHtml = '<div class="loading-state">统计加载中…</div>';
    } else {
      const trs = rows.map((r) => `<tr><td class="stats-addr">${esc(r.address)}</td><td class="num">${Number(r.received) || 0}</td><td class="num">${Number(r.sent) || 0}</td></tr>`).join('');
      const totalRow = rows.length ? `<tfoot><tr><td>合计</td><td class="num">${Number(data.total_received) || 0}</td><td class="num">${Number(data.total_sent) || 0}</td></tr></tfoot>` : '';
      bodyHtml = `<div class="stats-table-wrap"><table class="stats-table"><thead><tr><th>已使用邮件地址</th><th class="num">收件数</th><th class="num">发件数</th></tr></thead><tbody>${trs || '<tr><td colspan="3" style="text-align:center;color:var(--muted)">暂无收发记录</td></tr>'}</tbody>${totalRow}</table></div>
      <p class="route-note">口径：统计 Rossi Mail 当前在库邮件（子账户仅显示本人地址）。收件数包含收件箱、垃圾邮件箱与垃圾箱中的在库收件（不含已永久删除）；发件数统计已成功发出的邮件（不含发送失败或排队中的记录）。点右上角刷新可更新。</p>`;
    }
    return `<section class="route-card wide" id="address-stats-section">
      <div class="route-card-head"><h3>地址收发统计</h3><span class="count">${data ? `${rows.length} 个地址` : ''}</span></div>
      ${bodyHtml}
    </section>`;
  }

  function renderRouting() {
    const scrollTop = dom.routingPanel.scrollTop;
    if (state.loadingRouting && !state.routing) {
      dom.routingContent.innerHTML = '<div class="loading-state">加载中…</div>';
      return;
    }
    if (state.routingError && !state.routing) {
      dom.routingContent.innerHTML = '<div class="error-state"><div>加载失败<br><button class="text-button" type="button" data-action="retry-routing">重试</button></div></div>';
      return;
    }
    if (!state.routing) {
      dom.routingContent.innerHTML = '<div class="loading-state">加载中…</div>';
      return;
    }

    const routing = state.routing;
    const policy = routing.default_forwarding || { enabled: Boolean(routing.settings?.enabled), action: 'worker', destination: '' };
    const action = ['worker', 'drop', 'forward'].includes(policy.action) ? policy.action : 'worker';
    const catchDestination = policy.destination || '';
    const adminEnabled = routing.admin_enabled !== undefined ? Boolean(routing.admin_enabled) : policy.admin_enabled !== false;
    const canManageCatchAll = routing.access?.manage_catch_all !== false;
    const accountOnly = routing.access?.role === 'account' || state.identity?.role === 'account';
    const accountAddress = routing.access?.account || state.identity?.account || '';
    const rules = Array.isArray(routing.rules) ? routing.rules.filter((rule) => routingRuleAddress(rule) && routingRuleAddress(rule) !== '全部') : [];
    const cfInfo = routing.cf_routing || {};
    const cfBad = cfInfo.catch_all_enabled === false || cfInfo.zone_enabled === false || (cfInfo.catch_all_action && cfInfo.catch_all_action !== 'worker');

    const forwardBlocks = [];
    if (canManageCatchAll) {
      forwardBlocks.push(`
            <h3>默认转发规则</h3>
            <form class="route-form catch-all-form" data-form="catch-all">
            <label class="route-check"><input name="enabled" type="checkbox" ${policy.enabled ? 'checked' : ''}>启用</label>
            <label class="route-field">处理方式<select name="action" data-action-select>
            <option value="worker" ${action === 'worker' ? 'selected' : ''}>按转发规则处理</option>
            <option value="forward" ${action === 'forward' ? 'selected' : ''}>转发到指定地址</option>
            <option value="drop" ${action === 'drop' ? 'selected' : ''}>丢弃</option>
            </select></label>
            <label class="route-field" data-destination-field ${action !== 'forward' ? 'hidden' : ''}>目标地址<input name="destination" type="email" list="verified-destinations" value="${esc(catchDestination)}" ${action === 'forward' ? 'required' : ''}></label>
            <button class="button primary" type="submit">保存</button>
            </form>
            <div class="route-help" style="margin-top:12px;margin-bottom:0">
            <strong>说明：</strong>这里的「启用」只控制外部转发，不会关闭 Cloudflare 收信入口（catch-all 始终投递到 Worker）。<br>
            · 不勾选「启用」：仅留信到 Rossi Mail，不进行外部转发。<br>
            · 勾选「启用」+「按转发规则处理」：按下方已启用的地址规则转发；下方规则全部停用时仅留信不转发。<br>
            · 勾选「启用」+「转发到指定地址」：未命中下方启用规则的邮件，留信同时额外转发到指定地址。<br>
            · 勾选「启用」+「丢弃」：未命中下方启用规则的邮件直接丢弃（不保存、不同步）。
            </div>
          `);
      forwardBlocks.push(`
            <form class="route-form inline" data-form="admin-mailbox" style="align-items:end">
            <label class="route-check"><input name="admin_enabled" type="checkbox" ${adminEnabled ? 'checked' : ''}><strong>启用管理员邮箱</strong></label>
            <button class="button primary" type="submit" style="margin-left:auto">保存</button>
            </form>
            <div class="route-help" style="margin-top:10px;margin-bottom:0">
            勾选（默认，当前状态）：所有正常留存的邮件都会投递到管理员邮箱 <strong>admin@akaros.si</strong>（即外置 IMAP / Apple Mail 桥账户）。<br>
            取消勾选并保存：之后新收到的正常邮件只留在 Rossi Mail 网页邮箱（外部转发规则照常执行），<strong>不再投递到 IMAP 收件箱</strong>。已同步到 IMAP 的邮件在网页移动时会随双向同步调整。
            </div>
          `);
    }
    forwardBlocks.push(`
            <div class="route-card-head"><h3>收件地址转发规则</h3><span class="count">${rules.length}</span></div>
            <p class="route-note" style="margin-bottom:12px">每条启用规则只作用于对应收件地址（目标邮箱需已在 Cloudflare 验证）。命中时保留本邮箱副本并同步管理员邮箱，同时额外转发到目标地址。</p>
            <div class="rule-list">${rules.length ? rules.map((rule) => {
            const ruleAction = routingAction(rule);
            const target = actionDestination(ruleAction) || (ruleAction.type === 'worker' ? '按规则处理' : ruleAction.type || '');
            const address = routingRuleAddress(rule);
            return `<div class="rule-item">
            <div class="rule-address" title="${esc(address)}">${esc(address || '(无地址)')}${rule.name ? `<span class="rule-name">${esc(rule.name)}</span>` : ''}</div>
            <div class="rule-target" title="${esc(target)}">${esc(target)}</div>
            <button class="button subtle rule-toggle" type="button" data-action="rule-toggle" data-rule-id="${esc(rule.id)}" data-enabled="${rule.enabled ? '1' : '0'}">${rule.enabled ? '停用' : '启用'}</button>
            <button class="icon-button rule-delete" type="button" data-action="rule-delete" data-rule-id="${esc(rule.id)}" title="删除" aria-label="删除">${icon('trash')}</button>
            </div>`;
            }).join('') : '<div class="empty-state">无规则</div>'}</div>
            <form class="route-form rule-form" data-form="add-rule">
            <label class="route-field">地址<input name="address" type="email" placeholder="x@akaros.si" value="${esc(accountAddress)}" ${accountOnly ? 'readonly' : ''} required></label>
            <label class="route-field">目标地址<input name="destination" type="email" list="verified-destinations" required></label>
            <label class="route-field">名称<input name="name" type="text"></label>
            <label class="route-check"><input name="enabled" type="checkbox" checked>启用</label>
            <button class="button primary" type="submit">添加</button>
            </form>
          `);
    if (canManageCatchAll) {
      forwardBlocks.push(`
            <h3>添加目标地址</h3>
            <form class="route-form inline route-destination-form" data-form="add-destination">
            <label class="route-field">邮箱<input name="email" type="email" required></label>
            <button class="button primary" type="submit">添加</button>
            </form>
            <p class="route-note">添加新目标地址时 Cloudflare 会向该邮箱发送验证邮件，验证通过后才能作为外部转发目标。</p>
          `);
    }

    const enabledFilterRulesCount = state.filterRules.filter((r) => r.enabled).length;
    const filterRulesBody = `
          <div class="route-help">
            <strong>匹配方式：</strong>按 <strong>#1 → 最后</strong> 的顺序逐条匹配，<strong>命中第一条规则后停止</strong>执行后续规则；未命中任何规则的正常邮件默认进入收件箱。<br>
            · <strong>移入垃圾邮件</strong>：进入左侧「垃圾邮件」箱，可在网页查看或恢复；不会转发到外部地址；会同步到 IMAP 的「Junk / 垃圾邮件」文件夹，不进 IMAP 收件箱。<br>
            · <strong>直接丢弃</strong>：不保存到数据库、不同步 IMAP、不给发件人退信（静默丢弃）。<br>
            · <strong>拒收退信</strong>：在 SMTP 阶段退回发件方（消息不入库）。<br>
            · <strong>保留收件箱</strong>：白名单，命中后强制保留进收件箱并跳过后续过滤规则。
          </div>
          ${state.filterRulesError ? `<div class="route-help error">规则加载失败：${esc(state.filterRulesError)}<br><button class="text-button" type="button" data-action="retry-routing">重试</button></div>` : ''}
          <details class="rules-list-collapse" ${state.rulesListOpen ? 'open' : ''}>
            <summary class="rules-list-summary">
              <span class="rules-list-summary-title"><span class="rules-list-caret" aria-hidden="true"></span>规则列表（共 ${state.filterRules.length} 条${state.filterRules.length ? ` · 启用 ${enabledFilterRulesCount} 条` : ''}）</span>
              <span class="rules-list-summary-action"><span class="rl-open-text">点击展开</span><span class="rl-close-text">点击收起</span></span>
            </summary>
            <div class="filter-rule-list">${state.filterRules.length
              ? state.filterRules.map((rule, idx) => renderFilterRuleCard(rule, idx, state.filterRules.length)).join('')
              : '<div class="empty-state">暂无过滤规则，所有来信默认进入收件箱。可在下方添加自定义规则。</div>'}</div>
          </details>
          ${renderFilterEditor()}
    `;
    const filterRulesSectionAdmin = `
        <div class="route-card wide" id="spam-filter-combined">
          <div class="route-card-head"><h3>反垃圾邮件与过滤规则</h3></div>
          ${renderSemanticCard()}
          <div style="border-top:1px solid var(--line);margin:20px 0 18px"></div>
          <div id="filter-rules-section">
            <div class="route-card-head">
              <h4 style="margin:0;font-size:15px;font-weight:700">过滤与丢弃规则</h4>
              <div class="filter-rule-btns"><span class="count">${state.filterRules.length}</span><button type="button" class="button subtle" data-action="filter-new">+ 新建空白规则</button></div>
            </div>
            ${filterRulesBody}
          </div>
        </div>
    `;
    const filterRulesSectionUser = `
        <section class="route-card wide" id="filter-rules-section">
          <div class="route-card-head">
            <h3>过滤与丢弃规则</h3>
            <div class="filter-rule-btns"><span class="count">${state.filterRules.length}</span><button type="button" class="button subtle" data-action="filter-new">+ 新建空白规则</button></div>
          </div>
          ${filterRulesBody}
        </section>
    `;

    dom.routingContent.innerHTML = `<div class="routing-header"><div><span class="eyebrow">// SETTINGS</span><h2>邮箱设置</h2></div><span class="badge ${policy.enabled ? 'ok' : 'off'}">${policy.enabled ? '默认转发已启用' : '外部转发已停用（仅留信）'}</span></div>
      ${destinationDatalistHtml()}
      ${cfBad ? `<div class="route-help error">提示：Cloudflare 入口投递当前异常（zone_enabled=${esc(String(cfInfo.zone_enabled))}, catch_all=${esc(String(cfInfo.catch_all_enabled))} / ${esc(String(cfInfo.catch_all_action || ''))}）。正常情况下 Cloudflare catch-all 应保持开启并投递到 Worker。</div>` : ''}
      <div class="route-grid">
        <div class="route-card wide" id="forwarding-combined">
          ${forwardBlocks.join('<div style="border-top:1px solid var(--line);margin:18px 0 16px"></div>')}
        </div>

        ${canManageCatchAll ? renderSmtpCard() + filterRulesSectionAdmin : filterRulesSectionUser}

        ${renderAddressStatsCard()}
      </div>`;
    const rulesListDetails = dom.routingContent.querySelector('details.rules-list-collapse');
    if (rulesListDetails) rulesListDetails.addEventListener('toggle', () => { state.rulesListOpen = rulesListDetails.open; });
    const semanticLogDetails = dom.routingContent.querySelector('details.semantic-log-collapse');
    if (semanticLogDetails) semanticLogDetails.addEventListener('toggle', () => { state.semanticLogOpen = semanticLogDetails.open; });
    dom.routingContent.querySelectorAll('form[data-form="smtp-config"] input[name="password"]').forEach((el) => { el.value = ''; });
    dom.routingPanel.scrollTop = scrollTop;
  }

  function renderSemanticCard() {
    const info = state.semantic;
    if (state.semanticError && !info) {
      return `<div id="semantic-filter-section"><h4 style="margin:0 0 12px;font-size:15px;font-weight:700">本地智能语义过滤</h4><div class="route-help error">加载失败：${esc(state.semanticError)}<br><button class="text-button" type="button" data-action="retry-routing">重试</button></div></div>`;
    }
    if (!info || !info.config) {
      return `<div id="semantic-filter-section"><h4 style="margin:0 0 12px;font-size:15px;font-weight:700">本地智能语义过滤</h4><div class="route-note">加载中…</div></div>`;
    }
    const cfg = info.config;
    const ms = info.model_stats || {};
    const recent = Array.isArray(info.recent) ? info.recent.slice(0, 8) : [];
    const wlText = Array.isArray(cfg.whitelist_domains) ? cfg.whitelist_domains.join(', ') : '';
    const tsText = (ts) => {
      try { return new Date(Number(ts)).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' }); } catch { return ''; }
    };
    return `<div id="semantic-filter-section">
      <div class="route-card-head">
        <h4 style="margin:0;font-size:15px;font-weight:700">本地智能语义过滤</h4>
        <span class="badge ${cfg.enabled ? 'ok' : 'off'}">${cfg.enabled ? '已启用' : '已停用'}</span>
      </div>
      <form class="route-form" data-form="semantic-config">
        <label class="route-check"><input name="enabled" type="checkbox" ${cfg.enabled ? 'checked' : ''}><strong>启用本地智能语义过滤</strong></label>
        <label class="route-field">自动拦截阈值（越高越严格，当前推荐 11）<input name="threshold" type="number" min="1" max="100" step="1" class="route-control" value="${esc(cfg.threshold)}" required></label>
        <label class="route-check"><input name="ml_enabled" type="checkbox" ${cfg.ml_enabled ? 'checked' : ''}>启用自学习模型 B 参与加权（A 评分卡 + B 概率）</label>
        <label class="route-check"><input name="include_subject" type="checkbox" ${cfg.include_subject ? 'checked' : ''}>结合标题参与分析</label>
        <label class="route-field">白名单域名（用逗号分隔，白名单域名永不自动拦截）<input name="whitelist_domains" type="text" class="route-control" value="${esc(wlText)}" placeholder="例如 university.edu, partner.org"></label>
        <div class="filter-rule-btns">
          <button type="submit" class="button primary">保存语义过滤设置</button>
          <button type="button" class="button subtle" data-action="semantic-retrain">用当前垃圾箱/收件箱重训模型</button>
        </div>
      </form>
      <div class="route-help" style="margin-top:12px">
        <strong>防误伤与自学习机制：</strong><br>
        · 模型统计：特征权重 ${Number(ms.nonzero_weights) || 0} 项；初始训练样本 ${Number(ms.seed_samples) || 0}；你手动「标为垃圾」正反馈 <strong>${Number(ms.pos_fb) || 0}</strong> 次，从垃圾箱「恢复」纠错反馈 <strong>${Number(ms.neg_fb) || 0}</strong> 次。<br>
        · 至少要命中 <strong>${Number(cfg.min_categories) || 2} 类</strong>以上独立特征（如露骨词、话术短语、交友模板、链接结构）并达到阈值才会自动移入垃圾箱；单个单词不会触发。<br>
        · <strong>可信发件人豁免</strong>：历史正常收到过 ${Number(cfg.trusted_sender_min_inbox) || 2} 封以上且从未进垃圾箱的发件人自动豁免，防误伤熟人。<br>
        · <strong>反馈自学习</strong>：你在详情页点「标为垃圾」→ B 模型自动学习为正样本；从「垃圾邮件」箱点「恢复」→ 强负样本纠错（模型不会再犯同类误判）。IMAP 双向同步的移动不会干扰学习。
      </div>
      <details class="rules-list-collapse semantic-log-collapse" style="margin-top:14px" ${state.semanticLogOpen ? 'open' : ''}>
        <summary class="rules-list-summary">
          <span class="rules-list-summary-title"><span class="rules-list-caret" aria-hidden="true"></span>最近语义判定记录（最多显示 8 条${recent.length ? ` · 当前 ${recent.length} 条` : ''}）</span>
          <span class="rules-list-summary-action"><span class="rl-open-text">点击展开</span><span class="rl-close-text">点击收起</span></span>
        </summary>
        <div class="rule-list">${recent.length ? recent.map((r) => `<div class="rule-item">
          <div class="rule-address" style="min-width:0"><span class="badge ${r.spam ? 'ok' : 'off'}">${r.spam ? '自动拦截' : (r.trusted ? '豁免保留' : '保留')}</span> <strong>${Number(r.score).toFixed(1)} 分</strong> · ${esc(r.subject || '(无主题)')}<span class="route-note"> ${tsText(r.ts)} · ${esc(r.from || '')}</span></div>
          <div class="rule-target" title="${esc((r.reasons || []).join('；'))}">${esc((r.reasons || []).join('；') || '无命中词库特征')}</div>
        </div>`).join('') : '<div class="empty-state">暂无语义判定记录（新来信到达后自动记录）</div>'}</div>
      </details>
    </div>`;
  }

  async function retrainSemanticModel() {
    if (!window.confirm('将按当前「垃圾邮件」箱作为正样本、「收件箱」作为负样本，重置并重新训练自学习模型（约几秒），确定吗？')) return;
    const buttons = Array.from(document.querySelectorAll('[data-action="semantic-retrain"]'));
    buttons.forEach((b) => { b.disabled = true; });
    try {
      let offset = 0, first = true, totalDone = 0, guard = 0;
      while (true) {
        const body = first
          ? { reset: true, offset: 0, batch_size: 30, epochs_per_batch: 2 }
          : { offset, batch_size: 30, epochs_per_batch: 2 };
        const r = await request('/api/filter-semantic/retrain', { method: 'POST', body });
        totalDone += Number(r.batch_processed || 0);
        if (r.done) break;
        if (r.next_offset === null || r.next_offset <= offset) throw new Error('重训分页游标异常');
        offset = r.next_offset;
        first = false;
        if (++guard > 200) throw new Error('重训批次数超限');
      }
      toast(`模型重训完成：共学习 ${totalDone} 封邮件样本`);
      await loadRouting();
    } catch (error) {
      showError(error);
      buttons.forEach((b) => { b.disabled = false; });
    }
  }

  async function loadRouting() {
    const ticket = ++state.routingRequest;
    state.loadingRouting = true;
    state.routingError = '';
    state.filterRulesError = '';
    renderRouting();
    try {
      const includeSmtp = isAdminUser();
      const [routingRes, filterRes, smtpRes, statsRes, semRes, imapRes, corsRes] = await Promise.allSettled([
        request('/api/routing'),
        request('/api/filter-rules'),
        includeSmtp ? request('/api/smtp') : Promise.resolve(null),
        request('/api/address-stats'),
        includeSmtp ? request('/api/filter-semantic/config') : Promise.resolve(null),
        includeSmtp ? request('/api/imap') : Promise.resolve(null),
        includeSmtp ? request('/api/cors') : Promise.resolve(null)
      ]);
      if (ticket !== state.routingRequest) return;
      if (routingRes.status === 'fulfilled') {
        state.routing = routingRes.value || {};
      } else {
        state.routingError = routingRes.reason?.message || '加载失败';
        showError(routingRes.reason, '加载失败');
      }
      if (filterRes.status === 'fulfilled') {
        state.filterRules = filterRes.value && Array.isArray(filterRes.value.rules) ? filterRes.value.rules : [];
      } else {
        state.filterRulesError = filterRes.reason?.message || '加载失败';
      }
      if (smtpRes.status === 'fulfilled' && smtpRes.value) {
        state.smtp = smtpRes.value.smtp || null;
        state.smtpError = '';
      } else if (includeSmtp) {
        state.smtpError = smtpRes.reason?.message || '加载失败';
      } else if (state.routing && state.routing.access && state.routing.access.role === 'admin') {
        try {
          const smtpData = await request('/api/smtp');
          if (ticket !== state.routingRequest) return;
          state.smtp = smtpData && smtpData.smtp ? smtpData.smtp : null;
          state.smtpError = '';
        } catch (error) {
          state.smtpError = error.message || '加载失败';
        }
      } else {
        state.smtp = null;
        state.smtpError = '';
      }
      if (statsRes.status === 'fulfilled' && statsRes.value) {
        state.addressStats = statsRes.value;
        state.addressStatsError = '';
      } else {
        state.addressStatsError = statsRes.reason?.message || '加载失败';
      }
      if (semRes.status === 'fulfilled' && semRes.value) {
        state.semantic = semRes.value;
        state.semanticError = '';
      } else if (includeSmtp) {
        state.semanticError = semRes.reason?.message || '加载失败';
      }
      if (imapRes && imapRes.status === 'fulfilled' && imapRes.value) {
        state.imapConfig = imapRes.value.imap || null;
        state.imapError = '';
      } else if (imapRes && includeSmtp) {
        state.imapError = imapRes.reason?.message || '加载失败';
      }
      if (corsRes && corsRes.status === 'fulfilled' && corsRes.value) {
        state.corsConfig = corsRes.value.cors || null;
        state.corsError = '';
      } else if (corsRes && includeSmtp) {
        state.corsError = corsRes.reason?.message || '加载失败';
      }
    } finally {
      if (ticket === state.routingRequest) {
        state.loadingRouting = false;
        if (!state.filterDraft) state.filterDraft = newFilterDraft();
        renderRouting();
      }
    }
  }

  function setFormBusy(form, busy) {
    form.querySelectorAll('button, input, select, textarea').forEach((control) => { control.disabled = busy; });
  }

  async function submitRoutingForm(form) {
    const kind = form.dataset.form;
    if (kind === 'filter-rule') {
      await submitFilterRule(form);
      return;
    }
    const values = new FormData(form);
    setFormBusy(form, true);
    try {
      if (kind === 'add-rule') {
        await request('/api/routing/rules', {
          method: 'POST',
          body: {
            address: String(values.get('address') || '').trim(),
            destination: String(values.get('destination') || '').trim(),
            name: String(values.get('name') || '').trim(),
            enabled: values.get('enabled') === 'on'
          }
        });
        toast('已添加转发规则');
      } else if (kind === 'catch-all') {
        const action = String(values.get('action') || 'worker');
        const body = { enabled: values.get('enabled') === 'on', action };
        if (action === 'forward') body.destination = String(values.get('destination') || '').trim();
        await request('/api/routing/catch-all', { method: 'PUT', body });
        toast(body.enabled ? '已保存默认转发规则' : '已保存：关闭外部转发，仅留信');
      } else if (kind === 'admin-mailbox') {
        const adminEnabled = values.get('admin_enabled') === 'on';
        await request('/api/routing/catch-all', { method: 'PUT', body: { admin_enabled: adminEnabled } });
        toast(adminEnabled ? '已启用管理员邮箱投递' : '已停用管理员邮箱投递（新邮件仅留网页邮箱）');
      } else if (kind === 'smtp-config') {
        const body = {
          host: String(values.get('host') || '').trim(),
          port: Number(values.get('port')),
          username: String(values.get('username') || '').trim(),
          default_from: String(values.get('default_from') || '').trim(),
          default_name: String(values.get('default_name') || '').trim()
        };
        const pw = values.get('password');
        const pwInputBefore = form.querySelector('input[name="password"]');
        const onlyRevealed = pwInputBefore && pwInputBefore.dataset.revealed === '1';
        if (pw !== null && String(pw) !== '' && !onlyRevealed) body.password = String(pw);
        await request('/api/smtp', { method: 'PUT', body });
        const pwInput = form.querySelector('input[name="password"]');
        if (pwInput) { pwInput.value = ''; pwInput.type = 'password'; delete pwInput.dataset.revealed; }
        toast('SMTP 配置已保存');
      } else if (kind === 'imap-config') {
        await request('/api/imap', {
          method: 'PUT',
          body: {
            hook_enabled: values.get('hook_enabled') === 'on',
            server: String(values.get('server') || '').trim()
          }
        });
        toast('IMAP 设置已保存');
      } else if (kind === 'cors-config') {
        const rawOrigins = String(values.get('extra_origins') || '').split(/[\s,，]+/).map((x) => x.trim()).filter(Boolean);
        await request('/api/cors', {
          method: 'PUT',
          body: { extra_origins: rawOrigins }
        });
        toast('CORS 来源许可已保存');
      } else if (kind === 'semantic-config') {
        const wlRaw = String(values.get('whitelist_domains') || '');
        const whitelist = wlRaw.split(/[,，\s]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
        await request('/api/filter-semantic/config', {
          method: 'PUT',
          body: {
            enabled: values.get('enabled') === 'on',
            threshold: Number(values.get('threshold')),
            ml_enabled: values.get('ml_enabled') === 'on',
            include_subject: values.get('include_subject') === 'on',
            whitelist_domains: whitelist
          }
        });
        toast('本地智能语义过滤设置已保存');
      } else if (kind === 'add-destination') {
        await request('/api/routing/destinations', {
          method: 'POST',
          body: { email: String(values.get('email') || '').trim() }
        });
        toast('验证邮件已发送');
      }
      await loadRouting();
    } catch (error) {
      showError(error);
      setFormBusy(form, false);
    }
  }

  function buildFilterPayload() {
    const draft = ensureFilterDraft();
    const match = draft.match === 'any' ? 'any' : 'all';
    const conditions = draft.conditions.map((c) => ({
      field: c.field,
      op: c.field === 'has_attachment' ? 'equals' : c.op,
      value: c.field === 'has_attachment' ? (c.value === 'no' ? 'no' : 'yes') : String(c.value || '').trim()
    }));
    if (!conditions.length) throw new Error('至少需要一条匹配条件');
    if (conditions.some((c) => !c.value)) throw new Error('请填写所有条件的内容（或移除空白条件）');
    const body = {
      name: String(draft.name || '').trim(),
      mailbox: String(draft.mailbox || '').trim() || '*',
      match,
      conditions,
      action: draft.action,
      enabled: Boolean(draft.enabled)
    };
    if (!isAdminUser()) body.mailbox = defaultScopeMailbox();
    return body;
  }

  async function submitFilterRule(form) {
    syncFilterDraftFromDom();
    let payload;
    try {
      payload = buildFilterPayload();
    } catch (error) {
      toast(error.message || '条件填写不完整');
      return;
    }
    const editingId = state.filterDraft?.id || null;
    setFormBusy(form, true);
    try {
      if (editingId) {
        await request(`/api/filter-rules/${encodeURIComponent(editingId)}`, { method: 'PUT', body: payload });
      } else {
        await request('/api/filter-rules', { method: 'POST', body: payload });
      }
      state.filterDraft = newFilterDraft();
      state.filterPreview = null;
      toast(editingId ? '过滤规则已保存' : '过滤规则已添加');
      await loadRouting();
    } catch (error) {
      showError(error, '保存失败');
      setFormBusy(form, false);
    }
  }

  async function runFilterPreview(button) {
    syncFilterDraftFromDom();
    let payload;
    try {
      payload = buildFilterPayload();
    } catch (error) {
      toast(error.message || '请先完善条件');
      return;
    }
    button.disabled = true;
    state.filterPreview = { loading: true };
    const box = dom.routingContent.querySelector('#filter-preview-box');
    if (box) box.innerHTML = renderFilterPreview();
    try {
      const body = { match: payload.match, conditions: payload.conditions };
      if (payload.mailbox && payload.mailbox !== '*') body.mailbox = payload.mailbox;
      const data = await request('/api/filter-rules/preview', { method: 'POST', body });
      state.filterPreview = data || {};
    } catch (error) {
      state.filterPreview = { error: error.message || '请求失败' };
    } finally {
      const target = dom.routingContent.querySelector('#filter-preview-box');
      if (target) target.innerHTML = renderFilterPreview();
      const btn = dom.routingContent.querySelector('[data-action="filter-preview"]');
      if (btn) btn.disabled = false;
    }
  }

  async function moveFilterRule(id, direction) {
    syncFilterDraftFromDom();
    const list = state.filterRules.slice();
    const idx = list.findIndex((r) => r.id === id);
    const target = idx + direction;
    if (idx < 0 || target < 0 || target >= list.length) return;
    const [moved] = list.splice(idx, 1);
    list.splice(target, 0, moved);
    const prev = state.filterRules;
    state.filterRules = list;
    renderRouting();
    try {
      await request('/api/filter-rules/reorder', { method: 'PUT', body: { ids: list.map((r) => r.id) } });
    } catch (error) {
      state.filterRules = prev;
      renderRouting();
      showError(error, '调整顺序失败');
    }
  }

  async function toggleFilterRule(button) {
    syncFilterDraftFromDom();
    const id = button.dataset.filterId;
    const enabled = button.dataset.enabled !== '1';
    button.disabled = true;
    try {
      await request(`/api/filter-rules/${encodeURIComponent(id)}`, { method: 'PUT', body: { enabled } });
      await loadRouting();
    } catch (error) {
      showError(error, '操作失败');
      button.disabled = false;
    }
  }

  function editFilterRule(id) {
    const rule = state.filterRules.find((r) => r.id === id);
    if (!rule) return;
    state.filterDraft = {
      id: rule.id,
      name: rule.name || '',
      mailbox: rule.mailbox || '*',
      match: rule.match === 'any' ? 'any' : 'all',
      conditions: (rule.conditions || []).map((c) => ({ field: c.field, op: c.op, value: String(c.value ?? '') })),
      action: rule.action,
      enabled: Boolean(rule.enabled)
    };
    if (!state.filterDraft.conditions.length) state.filterDraft.conditions.push({ field: 'domain', op: 'domain_is', value: '' });
    state.filterPreview = null;
    renderRouting();
    const target = dom.routingContent.querySelector('#filter-editor-section');
    if (target) target.scrollIntoView({ block: 'start' });
  }

  async function deleteFilterRule(button) {
    const id = button.dataset.filterId;
    if (!window.confirm('删除这条过滤规则？')) return;
    button.disabled = true;
    try {
      await request(`/api/filter-rules/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (state.filterDraft?.id === id) state.filterDraft = newFilterDraft();
      toast('已删除过滤规则');
      await loadRouting();
    } catch (error) {
      showError(error, '删除失败');
      button.disabled = false;
    }
  }

  async function smtpReset(button) {
    if (!window.confirm('确定重置为 Worker 默认 SMTP 配置吗？自定义密码也会一并清除。')) return;
    button.disabled = true;
    try {
      await request('/api/smtp', { method: 'DELETE' });
      toast('已恢复为默认 SMTP 配置');
      await loadRouting();
    } catch (error) {
      showError(error, '重置失败');
      button.disabled = false;
    }
  }

  async function smtpUseWorkerPassword(button) {
    if (!window.confirm('恢复使用 Worker Secret 中的密码吗？将清除在网页保存的自定义密码，其他 SMTP 设置保留。')) return;
    button.disabled = true;
    try {
      await request('/api/smtp', { method: 'PUT', body: { use_worker_password: true } });
      toast('已恢复使用 Worker 默认密码');
      await loadRouting();
    } catch (error) {
      showError(error, '操作失败');
      button.disabled = false;
    }
  }

  async function toggleSmtpPassword(button) {
    const form = button.closest('form');
    const input = form && form.querySelector('input[name="password"]');
    if (!input) return;
    if (input.type === 'text') {
      input.type = 'password';
      input.value = '';
      delete input.dataset.revealed;
      button.textContent = '显示';
      return;
    }
    if (input.value && input.dataset.revealed !== '1') {
      input.type = 'text';
      button.textContent = '隐藏';
      return;
    }
    button.disabled = true;
    try {
      const data = await request('/api/smtp/reveal', { method: 'POST' });
      input.value = data && typeof data.password === 'string' ? data.password : '';
      input.dataset.revealed = '1';
      input.type = 'text';
      button.textContent = '隐藏';
      button.title = '当前正在使用的密码（点击隐藏后清空）';
    } catch (error) {
      showError(error, '获取密码失败');
    } finally {
      button.disabled = false;
    }
  }

  async function toggleRule(button) {
    const id = button.dataset.ruleId;
    const enabled = button.dataset.enabled !== '1';
    button.disabled = true;
    try {
      await request(`/api/routing/rules/${encodeURIComponent(id)}`, { method: 'PUT', body: { enabled } });
      toast(enabled ? '已启用' : '已停用');
      await loadRouting();
    } catch (error) {
      showError(error);
      button.disabled = false;
    }
  }

  async function deleteRule(button) {
    if (!window.confirm('删除规则？')) return;
    const id = button.dataset.ruleId;
    button.disabled = true;
    try {
      await request(`/api/routing/rules/${encodeURIComponent(id)}`, { method: 'DELETE' });
      toast('已删除');
      await loadRouting();
    } catch (error) {
      showError(error, '删除失败');
      button.disabled = false;
    }
  }

  async function refreshCurrent() {
    dom.refreshButton.disabled = true;
    try {
      if (state.view === 'routing') {
        await loadRouting();
      } else {
        const tasks = [loadMessages({ silent: true })];
        if (state.selectedId) tasks.push(openMessage(state.selectedId));
        await Promise.all(tasks);
      }
    } finally {
      dom.refreshButton.disabled = false;
    }
  }

  function changeFolder(folder) {
    if (!FOLDER_LABELS[folder]) return;
    state.folder = folder;
    state.messages = [];
    clearDetail();
    setView('mail');
    updateFolderNav();
    loadMessages();
  }

  dom.loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const key = dom.apiKey.value.trim();
    if (!key) { toast('请输入 API Key'); return; }
    try {
      state.apiBase = normalizeBase(dom.apiBase.value);
    } catch {
      dom.loginError.textContent = 'API 地址无效';
      dom.loginError.hidden = false;
      return;
    }
    storageSet(BASE_STORAGE, state.apiBase);
    storageSet(KEY_STORAGE, key);
    state.key = key;
    dom.loginError.hidden = true;
    dom.loginView.hidden = true;
    dom.app.hidden = false;
    setView('mail');
    updateFolderNav();
    clearDetail();
    await initializeMailbox();
  });

  dom.apiBase.addEventListener('change', () => {
    try {
      const base = normalizeBase(dom.apiBase.value);
      dom.apiBase.value = base;
      storageSet(BASE_STORAGE, base);
    } catch {
      dom.loginError.textContent = 'API 地址无效';
      dom.loginError.hidden = false;
    }
  });

  dom.logoutButton.addEventListener('click', () => {
    storageRemove(KEY_STORAGE);
    state.key = '';
    resetSession();
    closeCompose(true);
    dom.app.hidden = true;
    dom.loginView.hidden = false;
    updateFunctionLabel();
    dom.loginError.hidden = true;
    dom.apiKey.value = '';
    dom.apiKey.focus();
  });

  dom.searchForm.addEventListener('submit', (event) => {
    event.preventDefault();
    window.clearTimeout(searchTimer);
    state.query = dom.searchInput.value.trim();
    loadMessages();
  });

  dom.searchInput.addEventListener('input', () => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
      state.query = dom.searchInput.value.trim();
      loadMessages();
    }, 350);
  });

  dom.refreshButton.addEventListener('click', refreshCurrent);
  dom.mobileFolderSelect.addEventListener('change', (event) => changeFolder(event.target.value));
  dom.composeFiles.addEventListener('change', addFiles);
  dom.composeForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!dom.composeForm.reportValidity()) return;
    sendMessage();
  });

  dom.composeModal.addEventListener('click', (event) => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    if (button.dataset.action === 'close-compose') closeCompose();
    if (button.dataset.action === 'remove-file') {
      state.composeFiles.splice(Number(button.dataset.fileIndex), 1);
      renderComposeFiles();
    }
  });

  dom.app.addEventListener('submit', (event) => {
    const form = event.target.closest('form[data-form]');
    if (!form) return;
    event.preventDefault();
    if (!form.reportValidity()) return;
    submitRoutingForm(form);
  });

  dom.app.addEventListener('change', (event) => {
    const select = event.target.closest('[data-action-select]');
    if (select) {
      const form = select.closest('form');
      const field = form.querySelector('[data-destination-field]');
      const input = field.querySelector('input');
      const forward = select.value === 'forward';
      field.hidden = !forward;
      input.required = forward;
    }
    const editorTarget = event.target.closest('[data-filter-editor]');
    if (editorTarget) {
      const fieldEl = event.target.closest('[data-cond-key="field"]');
      const rowEl = event.target.closest('[data-cond-row]');
      if (fieldEl && rowEl && state.filterDraft) {
        const idx = Number(rowEl.dataset.condRow);
        const oldVal = state.filterDraft.conditions[idx]?.value;
        syncFilterDraftFromDom();
        if (state.filterDraft.conditions[idx]) {
          const f = state.filterDraft.conditions[idx].field;
          state.filterDraft.conditions[idx].op = opsForField(f)[0];
          if (f === 'has_attachment') state.filterDraft.conditions[idx].value = 'yes';
          else if (oldVal === 'yes' || oldVal === 'no') state.filterDraft.conditions[idx].value = '';
        }
      } else {
        syncFilterDraftFromDom();
      }
      if (fieldEl && rowEl) {
        renderRouting();
        const nextRow = dom.routingContent.querySelector(`[data-cond-row="${rowEl.dataset.condRow}"] [data-cond-key="field"]`);
        if (nextRow) nextRow.focus();
      }
    }
  });

  dom.app.addEventListener('input', (event) => {
    if (event.target.closest('[data-filter-editor]')) syncFilterDraftFromDom();
    if (event.target.matches('form[data-form="smtp-config"] input[name="password"]')) delete event.target.dataset.revealed;
  });

  dom.app.addEventListener('click', (event) => {
    const messageButton = event.target.closest('[data-message-id]');
    if (messageButton) {
      openMessage(messageButton.dataset.messageId);
      return;
    }
    const folderButton = event.target.closest('[data-folder]');
    if (folderButton) {
      changeFolder(folderButton.dataset.folder);
      return;
    }
    const button = event.target.closest('[data-action]');
    if (!button) return;
    switch (button.dataset.action) {
      case 'mail':
        setView('mail');
        dom.app.classList.remove('detail-open');
        updateFunctionLabel();
        break;
      case 'routing':
        state.rulesListOpen = false;
        state.semanticLogOpen = false;
        clearDetail();
        setView('routing');
        loadRouting();
        break;
      case 'compose': openCompose(); break;
      case 'back':
        dom.app.classList.remove('detail-open');
        updateFunctionLabel();
        break;
      case 'reply': openCompose('reply'); break;
      case 'forward': openCompose('forward'); break;
      case 'toggle-read': toggleRead(); break;
      case 'delete': removeMessage(false); break;
      case 'delete-permanent': removeMessage(true); break;
      case 'restore': restoreMessage(); break;
      case 'body-text': state.detailMode = 'text'; renderDetail(); break;
      case 'body-html': state.detailMode = 'html'; renderDetail(); break;
      case 'mark-junk': markAsJunk(); break;
      case 'rule-for-sender': openSenderFilter(); break;
      case 'semantic-retrain': retrainSemanticModel(); break;
      case 'filter-new': syncFilterDraftFromDom(); state.filterDraft = newFilterDraft(); state.filterPreview = null; renderRouting(); dom.routingContent.querySelector('#filter-editor-section')?.scrollIntoView({ block: 'start' }); break;
      case 'filter-cancel-edit': state.filterDraft = newFilterDraft(); state.filterPreview = null; renderRouting(); break;
      case 'cond-add': {
        syncFilterDraftFromDom();
        if (state.filterDraft.conditions.length < 10) {
          const lastField = state.filterDraft.conditions[state.filterDraft.conditions.length - 1]?.field || 'domain';
          state.filterDraft.conditions.push(lastField === 'domain' ? { field: 'from', op: 'contains', value: '' } : { field: 'domain', op: 'domain_is', value: '' });
        }
        renderRouting();
        break;
      }
      case 'cond-remove': {
        syncFilterDraftFromDom();
        const idx = Number(button.dataset.condIndex);
        if (Number.isInteger(idx) && state.filterDraft.conditions.length > 1) {
          state.filterDraft.conditions.splice(idx, 1);
          renderRouting();
        } else {
          toast('每条规则至少保留一个条件');
        }
        break;
      }
      case 'filter-up': moveFilterRule(button.dataset.filterId, -1); break;
      case 'filter-down': moveFilterRule(button.dataset.filterId, 1); break;
      case 'filter-toggle': toggleFilterRule(button); break;
      case 'filter-edit': syncFilterDraftFromDom(); editFilterRule(button.dataset.filterId); break;
      case 'filter-delete': deleteFilterRule(button); break;
      case 'filter-preview': runFilterPreview(button); break;
      case 'smtp-reset': smtpReset(button); break;
      case 'smtp-use-worker-pw': smtpUseWorkerPassword(button); break;
      case 'smtp-show-pw': toggleSmtpPassword(button); break;
      case 'download': downloadAttachment(button.dataset.attachmentId, button); break;
      case 'load-more': loadMoreMessages(); break;
      case 'retry-list': loadMessages(); break;
      case 'retry-routing': loadRouting(); break;
      case 'rule-toggle': toggleRule(button); break;
      case 'rule-delete': deleteRule(button); break;
      default: break;
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !dom.composeModal.hidden) {
      closeCompose();
      return;
    }
    if (event.key === 'Tab' && !dom.composeModal.hidden) {
      const focusable = Array.from(dom.composeModal.querySelectorAll('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])')).filter((element) => !element.hidden && element.getClientRects().length);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  });

  const rotatorItems = Array.from(document.querySelectorAll('.function-rotator-text'));
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let composeMode = null;
  let lastFunctionLabel = '';

  function currentFunctionLabel() {
    if (composeMode) return { reply: 'REPLY', forward: 'FORWARD' }[composeMode] || 'COMPOSE';
    if (!dom.loginView.hidden) return 'SIGN IN';
    if (state.view === 'routing') return 'SETTINGS';
    if (dom.app.classList.contains('detail-open')) return 'MESSAGE';
    return FOLDER_LABELS_EN[state.folder] || 'MAIL';
  }

  function updateFunctionLabel() {
    const label = currentFunctionLabel();
    if (label === lastFunctionLabel) return;
    lastFunctionLabel = label;
    rotatorItems.forEach((item) => {
      item.textContent = label;
      item.classList.remove('swap');
      if (!reducedMotion.matches) {
        void item.offsetWidth;
        item.classList.add('swap');
      }
    });
  }

  dom.apiBase.value = state.apiBase;
  updateFolderNav();
  state.loadingList = Boolean(state.key);
  renderList();
  renderDetail();
  if (state.key) {
    dom.loginView.hidden = true;
    dom.app.hidden = false;
    setView('mail');
    initializeMailbox();
  } else {
    dom.loginView.hidden = false;
    dom.app.hidden = true;
  }
  updateFunctionLabel();
})();
