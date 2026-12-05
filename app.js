(function () {
  'use strict';

  const API_ENDPOINT = '/api/chat';
  const EMPTY_REPLY = 'Give me something to answer!';
  const DEFAULT_MODEL = 'automatic';
  const MODEL_LABELS = {
    automatic: 'Automatic',
    'gpt-oss-120b': 'gpt-oss-120b',
    'gpt-oss-20b': 'gpt-oss-20b',
    'qwen3.8-27b': 'qwen3.8-27b'
  };

  const KEYS = {
    chats: 'aramgpt.chats.v1',
    active: 'aramgpt.active.v1',
    settings: 'aramgpt.settings.v1',
    privacy: 'aramgpt.privacy.v1',
    legacyModel: 'aramgpt.model.v1'
  };

  const DEFAULT_SETTINGS = {
    model: 'automatic',
    enterToSend: true,
    streamReplies: true
  };

  const SUGGESTIONS = [
    { tag: 'Create', text: 'Give me a weird indie game idea I could build in Godot this weekend.' },
    { tag: 'Explain', text: 'Why do you prefer Arch Linux over Windows? Be honest.' },
    { tag: 'Opinion', text: 'What games have you been thinking about lately?' },
    { tag: 'Help', text: 'Help me write a short, funny description of my new pixel art project.' }
  ];

  const COMMANDS = [
    { name: 'clearmemory', description: 'Clear memory for this chat only' },
    { name: 'aiprivacypolicy', description: 'Open the privacy policy' }
  ];

  const ICONS = {
    copy: '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a1 1 0 01-1-1V4a1 1 0 011-1h10a1 1 0 011 1v1"/></svg>',
    redo: '<svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 10-2.3 6.7M20 5v6h-6"/></svg>',
    pencil: '<svg viewBox="0 0 24 24"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z"/></svg>',
    trash: '<svg viewBox="0 0 24 24"><path d="M3 6h18M8 6V4h8v2M19 6l-1 15H6L5 6"/></svg>'
  };

  const LOGO = '<img src="icon-192.png" alt="">';

  const $ = (id) => document.getElementById(id);
  const ui = {
    sidebar: $('sidebar'),
    scrim: $('scrim'),
    openSidebar: $('openSidebar'),
    closeSidebar: $('closeSidebar'),
    newChat: $('newChatBtn'),
    chatSearch: $('chatSearch'),
    chatList: $('chatList'),
    currentTitle: $('currentTitle'),
    thread: $('thread'),
    threadInner: $('threadInner'),
    composer: $('composer'),
    input: $('input'),
    commandMenu: $('commandMenu'),
    sendBtn: $('sendBtn'),
    composerHint: $('composerHint'),
    modelSelect: $('modelSelect'),
    modelTrigger: $('modelTrigger'),
    modelLabel: $('modelLabel'),
    modelMenu: $('modelMenu'),
    modelOptions: Array.from(document.querySelectorAll('.model-option')),
    settingsBtn: $('settingsBtn'),
    settingsModal: $('settingsModal'),
    closeSettings: $('closeSettings'),
    settingModel: $('settingModel'),
    settingEnter: $('settingEnter'),
    settingStream: $('settingStream'),
    privacyBtn: $('privacyBtn'),
    exportBtn: $('exportBtn'),
    clearBtn: $('clearBtn'),
    privacyOverlay: $('privacyOverlay'),
    privacyAccept: $('privacyAccept'),
    privacyClose: $('privacyClose'),
    promoSlot: $('promoSlot'),
    confirmModal: $('confirmModal'),
    confirmTitle: $('confirmTitle'),
    confirmMessage: $('confirmMessage'),
    confirmClose: $('confirmClose'),
    confirmCancel: $('confirmCancel'),
    confirmOk: $('confirmOk'),
    promptModal: $('promptModal'),
    promptTitle: $('promptTitle'),
    promptMessage: $('promptMessage'),
    promptLabel: $('promptLabel'),
    promptInput: $('promptInput'),
    promptClose: $('promptClose'),
    promptCancel: $('promptCancel'),
    promptOk: $('promptOk'),
    app: $('app'),
    toast: $('toast')
  };

  let chats = loadJSON(KEYS.chats, []);
  let activeId = readStore(KEYS.active);
  let settings = Object.assign({}, DEFAULT_SETTINGS, loadJSON(KEYS.settings, {}));
  let selectedModel = settings.model || readStore(KEYS.legacyModel) || DEFAULT_MODEL;
  if (!MODEL_LABELS[selectedModel]) selectedModel = DEFAULT_MODEL;
  settings.model = selectedModel;
  let privacyMode = 'gate';

  let generating = false;
  let abortController = null;
  let streamTarget = null;
  let streamText = '';
  let renderPending = false;
  let toastTimer = null;
  let privacyReturnFocus = null;
  let commandMatches = [];
  let commandIndex = 0;
  let promo = null;
  let promoDismissed = false;
  let confirmResolver = null;
  let promptResolver = null;

  // ---------- storage ----------

  function readStore(key) {
    try { return localStorage.getItem(key); } catch { return null; }
  }

  function writeStore(key, value) {
    try { localStorage.setItem(key, value); } catch { /* private mode / full storage */ }
  }

  function loadJSON(key, fallback) {
    try {
      const value = JSON.parse(localStorage.getItem(key));
      return value == null ? fallback : value;
    } catch { return fallback; }
  }

  function saveChats() {
    writeStore(KEYS.chats, JSON.stringify(chats));
  }

  function saveSettings() {
    settings.model = selectedModel;
    writeStore(KEYS.settings, JSON.stringify(settings));
  }

  function removeStore(key) {
    try { localStorage.removeItem(key); } catch { /* ignore */ }
  }

  // ---------- tiny, safe markdown ----------

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function renderMarkdown(source) {
    const text = String(source == null ? '' : source);
    if (!text) return '';

    const blocks = [];
    let work = text.replace(/```([\w+#.-]*)\n?([\s\S]*?)```/g, (_, lang, code) => {
      const i = blocks.push({ lang: lang || 'code', code: code.replace(/\n$/, '') }) - 1;
      return '\n\u0000CODE' + i + '\u0000\n';
    });

    // While a reply is streaming, the closing fence may not have arrived yet.
    // Treat the unfinished block as code immediately instead of showing raw ```.
    work = work.replace(/```([\w+#.-]*)\n?([\s\S]*)$/g, (_, lang, code) => {
      const i = blocks.push({ lang: lang || 'code', code: code.replace(/\n$/, '') }) - 1;
      return '\n\u0000CODE' + i + '\u0000\n';
    });

    const inline = [];
    work = work.replace(/`([^`\n]+)`/g, (_, code) => {
      const i = inline.push(code) - 1;
      return '\u0000INLINE' + i + '\u0000';
    });

    work = escapeHtml(work);

    work = work.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => {
      const safe = /^(https?:\/\/|mailto:|\/|#)/i.test(url) ? url : '#';
      return '<a href="' + safe + '" target="_blank" rel="noopener noreferrer">' + label + '</a>';
    });
    work = work.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    work = work.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
    work = work.replace(/~~([^~]+)~~/g, '<del>$1</del>');
    work = work.replace(/\u0000INLINE(\d+)\u0000/g, (_, i) =>
      '<code class="inline-code">' + escapeHtml(inline[Number(i)]) + '</code>');

    const lines = work.split('\n');
    let html = '';
    let paragraph = [];
    let listType = null;
    let items = [];

    function flushParagraph() {
      if (!paragraph.length) return;
      html += '<p>' + paragraph.join('<br>') + '</p>';
      paragraph = [];
    }

    function flushList() {
      if (!listType) return;
      html += '<' + listType + '>' + items.map((item) => '<li>' + item + '</li>').join('') + '</' + listType + '>';
      listType = null;
      items = [];
    }

    for (const line of lines) {
      const codeMatch = line.match(/^\u0000CODE(\d+)\u0000$/);
      if (codeMatch) {
        flushParagraph();
        flushList();
        const block = blocks[Number(codeMatch[1])];
        html += '<div class="code-block"><div class="code-head"><span>' + escapeHtml(block.lang) +
          '</span><button type="button" class="copy-code" data-code="' + escapeHtml(block.code) +
          '">Copy</button></div><pre><code>' + escapeHtml(block.code) + '</code></pre></div>';
        continue;
      }

      if (!line.trim()) {
        flushParagraph();
        flushList();
        continue;
      }

      const heading = line.match(/^\s*(#{1,6})\s+(.*)$/);
      if (heading) {
        flushParagraph(); flushList();
        const level = heading[1].length;
        html += '<h' + level + '>' + heading[2] + '</h' + level + '>';
        continue;
      }

      const quote = line.match(/^\s*&gt;\s?(.*)$/);
      if (quote) {
        flushParagraph(); flushList();
        html += '<blockquote>' + quote[1] + '</blockquote>';
        continue;
      }

      const bullet = line.match(/^\s*[-*+]\s+(.*)$/);
      const numbered = line.match(/^\s*\d+\.\s+(.*)$/);
      if (bullet || numbered) {
        flushParagraph();
        const type = bullet ? 'ul' : 'ol';
        if (listType && listType !== type) flushList();
        listType = type;
        items.push((bullet || numbered)[1]);
        continue;
      }

      if (/^\s*(---|\*\*\*)\s*$/.test(line)) {
        flushParagraph(); flushList();
        html += '<hr>';
        continue;
      }

      flushList();
      paragraph.push(line);
    }

    flushParagraph();
    flushList();
    return html;
  }

  // ---------- chats ----------

  function getActiveChat() {
    return chats.find((chat) => chat.id === activeId) || null;
  }

  function newId() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return Date.now().toString(36) + Math.random().toString(36).slice(2);
  }

  function makeTitle(text) {
    const flat = text.replace(/\s+/g, ' ').trim();
    return flat.length > 42 ? flat.slice(0, 42).trimEnd() + '…' : flat;
  }

  function createChat() {
    const chat = {
      id: newId(),
      title: 'New chat',
      messages: [],
      createdAt: Date.now(),
      updatedAt: Date.now()
    };
    chats.push(chat);
    activeId = chat.id;
    writeStore(KEYS.active, chat.id);
    saveChats();
    return chat;
  }

  function selectChat(id) {
    if (generating) {
      toast('Let the current reply finish first.');
      return;
    }
    promo = null;
    activeId = id;
    writeStore(KEYS.active, id);
    updateHeader();
    renderChatList();
    renderThread();
    renderPromo();
    closeSidebar();
  }

  function startNewChat() {
    if (generating) {
      toast('Let the current reply finish first.');
      return;
    }
    promo = null;
    activeId = null;
    writeStore(KEYS.active, '');
    updateHeader();
    renderChatList();
    renderThread();
    renderPromo();
    ui.input.focus();
    closeSidebar();
  }

  function groupLabel(timestamp) {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const day = new Date(timestamp);
    const messageDay = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
    const diff = Math.round((today - messageDay) / 86400000);
    if (diff <= 0) return 'Today';
    if (diff === 1) return 'Yesterday';
    if (diff < 7) return 'Previous 7 days';
    if (diff < 30) return 'Previous 30 days';
    return 'Older';
  }

  function renderChatList() {
    const query = ui.chatSearch.value.trim().toLowerCase();
    const list = chats
      .filter((chat) => !query || chat.title.toLowerCase().includes(query) ||
        chat.messages.some((message) => message.content.toLowerCase().includes(query)))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

    ui.chatList.replaceChildren();

    if (!list.length) {
      const empty = document.createElement('p');
      empty.className = 'no-chats';
      empty.textContent = chats.length ? 'No chats match that search.' : 'Your chats will show up here.';
      ui.chatList.appendChild(empty);
      return;
    }

    let currentGroup = '';
    for (const chat of list) {
      const group = groupLabel(chat.updatedAt || Date.now());
      if (group !== currentGroup) {
        currentGroup = group;
        const label = document.createElement('div');
        label.className = 'chat-group-label';
        label.textContent = group;
        ui.chatList.appendChild(label);
      }

      const row = document.createElement('div');
      row.className = 'chat-row' + (chat.id === activeId ? ' active' : '');

      const title = document.createElement('button');
      title.type = 'button';
      title.className = 'chat-title';
      title.textContent = chat.title || 'New chat';
      title.title = title.textContent;
      title.addEventListener('click', () => selectChat(chat.id));

      const actions = document.createElement('div');
      actions.className = 'chat-actions';
      actions.innerHTML =
        '<button class="chat-action" type="button" data-act="rename" title="Rename">' + ICONS.pencil + '</button>' +
        '<button class="chat-action delete" type="button" data-act="delete" title="Delete">' + ICONS.trash + '</button>';
      actions.querySelector('[data-act="rename"]').addEventListener('click', async () => {
        const name = await askPrompt({
          title: 'Rename chat',
          message: 'Give this chat a new name.',
          label: 'Chat name',
          value: chat.title,
          ok: 'Save'
        });
        if (name && name.trim()) {
          chat.title = name.trim().slice(0, 80);
          chat.updatedAt = Date.now();
          saveChats();
          updateHeader();
          renderChatList();
        }
      });
      actions.querySelector('[data-act="delete"]').addEventListener('click', async () => {
        const ok = await askConfirm({
          title: 'Delete chat?',
          message: 'This deletes only this chat. It cannot be undone.',
          ok: 'Delete chat',
          danger: true
        });
        if (!ok) return;
        chats = chats.filter((c) => c.id !== chat.id);
        if (activeId === chat.id) {
          activeId = null;
          promo = null;
        }
        saveChats();
        writeStore(KEYS.active, activeId || '');
        updateHeader();
        renderChatList();
        renderThread();
        renderPromo();
      });

      row.append(title, actions);
      ui.chatList.appendChild(row);
    }
  }

  // ---------- messages ----------

  function buildEmptyState() {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.innerHTML =
      '<div class="empty-logo">' + LOGO + '</div>' +
      '<h2>What’s up? I’m AramGPT.</h2>' +
      '<p>Casual, chaotic and always around. No sign-in, no subscription — pick a model and start talking.</p>' +
      '<div class="suggestions"></div>';

    const suggestions = empty.querySelector('.suggestions');
    for (const item of SUGGESTIONS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'suggestion';
      button.innerHTML = '<span>' + item.tag + '</span>' + escapeHtml(item.text);
      button.addEventListener('click', () => setInput(item.text));
      suggestions.appendChild(button);
    }
    return empty;
  }

  function beginEditMessage(index, body) {
    if (generating) {
      toast('Wait for the current reply to finish.');
      return;
    }

    const chat = getActiveChat();
    const message = chat && chat.messages[index];
    if (!message || message.role !== 'user') return;

    const form = document.createElement('form');
    form.className = 'message-edit';

    const textarea = document.createElement('textarea');
    textarea.className = 'message-edit-input';
    textarea.rows = 2;
    textarea.value = message.content;
    textarea.setAttribute('aria-label', 'Edit your message');

    const controls = document.createElement('div');
    controls.className = 'message-edit-actions';
    controls.innerHTML =
      '<button class="ghost-btn" type="button" data-act="cancel-edit">Cancel</button>' +
      '<button class="primary-btn" type="submit">Save &amp; regenerate</button>';

    form.append(textarea, controls);
    body.replaceChildren(form);
    body.classList.add('editing');
    if (body.parentElement) body.parentElement.classList.add('editing');
    const oldActions = body.parentElement && body.parentElement.querySelector('.msg-actions');
    if (oldActions) oldActions.remove();

    const autoGrowEdit = () => {
      textarea.style.height = 'auto';
      textarea.style.height = Math.min(textarea.scrollHeight, 300) + 'px';
    };
    autoGrowEdit();
    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);

    textarea.addEventListener('input', autoGrowEdit);
    textarea.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        renderThread(false);
      } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        form.requestSubmit();
      }
    });

    controls.querySelector('[data-act="cancel-edit"]').addEventListener('click', () => renderThread(false));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const text = textarea.value.trim();
      if (!text) {
        toast('Give me something to answer!');
        textarea.focus();
        return;
      }
      saveEditedMessage(index, message, text);
    });
  }

  function saveEditedMessage(index, message, text) {
    if (generating) {
      toast('Wait for the current reply to finish.');
      return;
    }

    const chat = getActiveChat();
    if (!chat) return;

    const oldText = message.content;
    const wasFirstUserMessage = chat.messages.slice(0, index).every((item) => item.role !== 'user');
    message.content = text;
    chat.messages = chat.messages.slice(0, index + 1);
    if (wasFirstUserMessage && chat.title === makeTitle(oldText)) {
      chat.title = makeTitle(text);
    }
    chat.updatedAt = Date.now();
    saveChats();

    updateHeader();
    renderChatList();
    renderThread();
    runCompletion(chat);
  }

  function buildMessage(message, index, total) {
    const wrap = document.createElement('div');
    wrap.className = 'message ' + message.role;

    const body = document.createElement('div');
    body.className = 'message-body';

    const md = document.createElement('div');
    md.className = 'md';
    md.innerHTML = renderMarkdown(message.content) ||
      (message.role === 'assistant' ? '<span class="cursor"></span>' : '');
    body.appendChild(md);

    if (message.role === 'assistant') {
      const avatar = document.createElement('div');
      avatar.className = 'msg-avatar';
      avatar.innerHTML = LOGO;
      wrap.appendChild(avatar);
    }

    const actions = document.createElement('div');
    actions.className = 'msg-actions';
    actions.innerHTML =
      '<button class="msg-action" type="button" data-act="copy">' + ICONS.copy + ' Copy</button>' +
      (message.role === 'user'
        ? '<button class="msg-action" type="button" data-act="edit">' + ICONS.pencil + ' Edit</button>'
        : (index === total - 1 && index > 0
          ? '<button class="msg-action" type="button" data-act="retry">' + ICONS.redo + ' Regenerate</button>'
          : ''));
    actions.querySelector('[data-act="copy"]').addEventListener('click', () => copyText(message.content));
    const edit = actions.querySelector('[data-act="edit"]');
    if (edit) edit.addEventListener('click', () => beginEditMessage(index, body));
    const retry = actions.querySelector('[data-act="retry"]');
    if (retry) retry.addEventListener('click', () => regenerate());

    const column = document.createElement('div');
    column.className = 'message-col';
    column.append(body, actions);
    wrap.appendChild(column);
    if (generating && message.role === 'assistant' && index === total - 1) {
      md.dataset.stream = '1';
    }
    return wrap;
  }

  function renderThread(stickToBottom) {
    ui.threadInner.replaceChildren();
    const chat = getActiveChat();
    if (!chat || !chat.messages.length) {
      ui.threadInner.appendChild(buildEmptyState());
      return;
    }

    const total = chat.messages.length;
    chat.messages.forEach((message, index) => {
      ui.threadInner.appendChild(buildMessage(message, index, total));
    });

    if (stickToBottom !== false) {
      requestAnimationFrame(() => {
        ui.thread.scrollTop = ui.thread.scrollHeight;
      });
    }
  }

  function showThreadError(message) {
    const card = document.createElement('div');
    card.className = 'error-card';
    card.innerHTML = '<strong>Request failed.</strong> ' + escapeHtml(message);
    ui.threadInner.appendChild(card);
    ui.thread.scrollTop = ui.thread.scrollHeight;
  }

  function scheduleStreamRender() {
    if (renderPending || !streamTarget) return;
    renderPending = true;
    requestAnimationFrame(() => {
      renderPending = false;
      if (!streamTarget) return;
      const nearBottom = ui.thread.scrollHeight - ui.thread.scrollTop - ui.thread.clientHeight < 180;
      streamTarget.innerHTML = renderMarkdown(streamText) + '<span class="cursor"></span>';
      if (nearBottom) ui.thread.scrollTop = ui.thread.scrollHeight;
    });
  }

  function updateHeader() {
    const chat = getActiveChat();
    ui.currentTitle.textContent = chat ? chat.title : 'New chat';
    document.title = chat && chat.title !== 'New chat' ? chat.title + ' · AramGPT' : 'AramGPT';
  }

  // ---------- Groq proxy ----------

  async function streamCompletion(messages, signal, onDelta) {
    const response = await fetch(API_ENDPOINT, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages, model: selectedModel })
    });

    if (!response.ok) {
      let message = 'Request failed (' + response.status + ')';
      try {
        const body = await response.json();
        const error = body && body.error;
        message = (error && error.message) || (typeof error === 'string' ? error : message);
      } catch { /* keep the generic message */ }
      throw new Error(message);
    }

    if (!response.body) {
      const body = await response.json();
      return (body.choices && body.choices[0] && body.choices[0].message &&
        body.choices[0].message.content) || '';
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let full = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');

      const chunks = buffer.split('\n\n');
      buffer = chunks.pop() || '';

      for (const chunk of chunks) {
        for (const line of chunk.split('\n')) {
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (!data || data === '[DONE]') continue;

          let payload;
          try { payload = JSON.parse(data); } catch { continue; }

          if (payload.error) {
            const error = payload.error;
            throw new Error((error && error.message) || (typeof error === 'string' ? error : 'Stream error'));
          }

          const choice = payload.choices && payload.choices[0];
          const delta = choice && choice.delta && choice.delta.content;
          if (delta) {
            full += delta;
            onDelta(full);
          }
        }
      }
    }
    return full;
  }

  async function runCompletion(chat) {
    generating = true;
    abortController = new AbortController();
    updateSendState();

    const assistant = { role: 'assistant', content: '' };
    chat.messages.push(assistant);
    renderThread();
    streamTarget = ui.threadInner.querySelector('[data-stream="1"]');

    let full = '';
    let aborted = false;

    try {
      const history = chat.messages.filter((m) => m.content).map((m) => ({ role: m.role, content: m.content }));
      full = await streamCompletion(history, abortController.signal, (text) => {
        if (!settings.streamReplies) return;
        streamText = text;
        assistant.content = text;
        scheduleStreamRender();
      });
      streamText = full;
      assistant.content = full || '(No response generated.)';
    } catch (error) {
      if (error && error.name === 'AbortError') {
        aborted = true;
      } else {
        chat.messages.pop();
        saveChats();
        finish();
        renderThread();
        showThreadError((error && error.message) || 'Unknown error');
        return;
      }
    }

    if (aborted && !full) {
      chat.messages.pop();
    } else {
      assistant.content = full || '_Stopped._';
    }
    chat.updatedAt = Date.now();
    saveChats();
    finish();
    renderThread();
    renderChatList();
  }

  async function sendMessage(text) {
    if (generating || !text) return;

    let chat = getActiveChat();
    if (!chat) chat = createChat();

    const firstUserMessage = !chat.messages.some((m) => m.role === 'user');
    chat.messages.push({ role: 'user', content: text });
    if (firstUserMessage && chat.title === 'New chat') chat.title = makeTitle(text);
    chat.updatedAt = Date.now();
    saveChats();

    updateHeader();
    renderChatList();
    renderThread();

    await runCompletion(chat);
  }

  function regenerate() {
    if (generating) return;
    const chat = getActiveChat();
    if (!chat) return;
    const last = chat.messages[chat.messages.length - 1];
    if (!last || last.role !== 'assistant') return;
    chat.messages.pop();
    renderThread();
    runCompletion(chat);
  }

  function stopGeneration() {
    if (abortController) abortController.abort();
  }

  function finish() {
    generating = false;
    abortController = null;
    streamTarget = null;
    streamText = '';
    updateSendState();
    if (ui.privacyOverlay.hidden && ui.settingsModal.hidden) ui.input.focus();
  }

  // ---------- model picker ----------

  function updateModelUI() {
    ui.modelLabel.textContent = MODEL_LABELS[selectedModel] || MODEL_LABELS[DEFAULT_MODEL];
    ui.modelOptions.forEach((button) => {
      const active = button.dataset.model === selectedModel;
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', String(active));
    });
  }

  function openModelMenu() {
    ui.modelMenu.hidden = false;
    ui.modelTrigger.setAttribute('aria-expanded', 'true');
    ui.modelOptions[0].focus();
  }

  function closeModelMenu() {
    if (ui.modelMenu.hidden) return;
    ui.modelMenu.hidden = true;
    ui.modelTrigger.setAttribute('aria-expanded', 'false');
  }

  function chooseModel(model, options) {
    selectedModel = MODEL_LABELS[model] ? model : DEFAULT_MODEL;
    saveSettings();
    updateModelUI();
    if (ui.settingModel) ui.settingModel.value = selectedModel;
    if (options && options.fromMenu) {
      closeModelMenu();
      ui.input.focus();
      toast('Model set to ' + MODEL_LABELS[selectedModel]);
    }
  }

  // ---------- settings & privacy ----------

  function hasAcceptedPrivacy() {
    return readStore(KEYS.privacy) === '1';
  }

  function openSettings() {
    if (!hasAcceptedPrivacy()) {
      openPrivacy('gate');
      return;
    }
    ui.settingModel.value = selectedModel;
    ui.settingEnter.checked = settings.enterToSend;
    ui.settingStream.checked = settings.streamReplies;
    ui.settingsModal.hidden = false;
    ui.closeSettings.focus();
  }

  function closeSettings() {
    ui.settingsModal.hidden = true;
    ui.settingsBtn.focus();
  }

  function openPrivacy(mode) {
    hideCommandMenu();
    privacyMode = mode === 'gate' ? 'gate' : 'view';
    privacyReturnFocus = document.activeElement;
    ui.privacyAccept.hidden = privacyMode === 'view';
    ui.privacyClose.hidden = privacyMode !== 'view';
    ui.privacyOverlay.hidden = false;
    document.body.classList.toggle('gated', privacyMode === 'gate');
    ui.app.setAttribute('aria-hidden', String(privacyMode === 'gate'));
    (privacyMode === 'gate' ? ui.privacyAccept : ui.privacyClose).focus();
  }

  function closePrivacy() {
    ui.privacyOverlay.hidden = true;
    document.body.classList.remove('gated');
    ui.app.setAttribute('aria-hidden', 'false');
    if (privacyMode === 'view' && privacyReturnFocus && privacyReturnFocus.focus) {
      privacyReturnFocus.focus();
    }
  }

  function acceptPrivacy() {
    writeStore(KEYS.privacy, '1');
    closePrivacy();
  }

  function exportChats() {
    const payload = JSON.stringify({
      exportedAt: new Date().toISOString(),
      chats
    }, null, 2);
    const url = URL.createObjectURL(new Blob([payload], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'aramgpt-chats.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('Chats exported');
  }

  async function clearAllChats() {
    const ok = await askConfirm({
      title: 'Clear all chats?',
      message: 'This deletes every chat saved in this browser. It cannot be undone.',
      ok: 'Clear all chats',
      danger: true
    });
    if (!ok) return;
    chats = [];
    activeId = null;
    promo = null;
    removeStore(KEYS.active);
    saveChats();
    updateHeader();
    renderChatList();
    renderThread();
    renderPromo();
    closeSettings();
    toast('All chats cleared');
  }

  function isElectron() {
    const ua = (navigator.userAgent || '').toLowerCase();
    return !!(window.AramGPTDesktop || window.process?.versions?.electron || ua.includes('electron'));
  }

  function maybeShowPromo() {
    if (promoDismissed || promo || Math.random() > 0.3) return;
    const app = {
      kind: 'app',
      label: 'AramGPT app',
      icon: 'icon-192.png?v=2',
      title: 'Get the AramGPT desktop app',
      text: 'A cleaner desktop experience for AramGPT, without keeping a browser tab open.',
      href: 'https://github.com/The-AramGPT-Foundation/AramGPT-App',
      cta: 'Get app'
    };
    const discord = {
      kind: 'discord',
      label: 'AramGPT Discord',
      icon: 'icon-192.png?v=2',
      title: 'Try AramGPT on Discord',
      text: 'The original chaotic AI bot for your Discord server.',
      href: 'discord.html',
      cta: 'View site'
    };

    if (isElectron()) {
      promo = discord;
    } else {
      promo = Math.random() < 0.5 ? app : discord;
    }
    renderPromo();
  }

  function renderPromo() {
    if (!ui.promoSlot) return;
    ui.promoSlot.replaceChildren();
    if (!promo || promoDismissed) return;

    const ad = document.createElement('aside');
    ad.className = 'promo-card promo-' + promo.kind;
    ad.setAttribute('aria-label', promo.label + ' promotion');
    ad.innerHTML =
      '<span class="promo-icon"><img src="' + escapeHtml(promo.icon) + '" alt=""></span>' +
      '<span class="promo-copy">' +
        '<span class="promo-label">' + escapeHtml(promo.label) + '</span>' +
        '<strong>' + escapeHtml(promo.title) + '</strong>' +
        '<small>' + escapeHtml(promo.text) + '</small>' +
      '</span>' +
      '<a class="promo-link" href="' + escapeHtml(promo.href) + '"' + (promo.href.startsWith('http') ? ' target="_blank" rel="noopener noreferrer"' : '') + '>' + escapeHtml(promo.cta) + '</a>' +
      '<button class="promo-close" type="button" data-act="dismiss-promo" aria-label="Dismiss promotion">&times;</button>';
    ui.promoSlot.appendChild(ad);
  }

  function replyEmpty() {
    let chat = getActiveChat();
    if (!chat) chat = createChat();

    chat.messages.push({ role: 'assistant', content: EMPTY_REPLY });
    chat.updatedAt = Date.now();
    saveChats();

    updateHeader();
    renderChatList();
    renderThread();
  }

  function hideCommandMenu() {
    ui.commandMenu.hidden = true;
    ui.commandMenu.innerHTML = '';
    commandMatches = [];
    commandIndex = 0;
  }

  function openConfirmModal() { ui.confirmModal.hidden = false; }
  function closeConfirmModal(result) {
    if (ui.confirmModal.hidden) return;
    ui.confirmModal.hidden = true;
    const resolve = confirmResolver;
    confirmResolver = null;
    if (resolve) resolve(result);
  }
  function askConfirm({ title, message, ok = 'Delete', cancel = 'Cancel', danger = false }) {
    ui.confirmTitle.textContent = title;
    ui.confirmMessage.textContent = message;
    ui.confirmOk.textContent = ok;
    ui.confirmCancel.textContent = cancel;
    ui.confirmOk.classList.toggle('danger-btn', !!danger);
    openConfirmModal();
    ui.confirmOk.focus();
    return new Promise((resolve) => { confirmResolver = resolve; });
  }

  function openPromptModal() { ui.promptModal.hidden = false; }
  function closePromptModal(result) {
    if (ui.promptModal.hidden) return;
    ui.promptModal.hidden = true;
    const resolve = promptResolver;
    promptResolver = null;
    if (resolve) resolve(result);
  }
  function askPrompt({ title, message, label, value = '', ok = 'Save', cancel = 'Cancel' }) {
    ui.promptTitle.textContent = title;
    ui.promptMessage.textContent = message || '';
    ui.promptLabel.textContent = label || 'Name';
    ui.promptInput.value = value;
    ui.promptOk.textContent = ok;
    ui.promptCancel.textContent = cancel;
    openPromptModal();
    ui.promptInput.focus();
    ui.promptInput.select();
    return new Promise((resolve) => { promptResolver = resolve; });
  }

  function getCommandQuery() {
    const match = ui.input.value.match(/^\/([a-z0-9_-]*)$/i);
    return match ? match[1].toLowerCase() : null;
  }

  function isCommand(text) {
    return COMMANDS.some((command) => '/' + command.name === String(text).toLowerCase());
  }

  function highlightCommand() {
    ui.commandMenu.querySelectorAll('.command-option').forEach((button, index) => {
      const active = index === commandIndex;
      button.classList.toggle('active', active);
      button.setAttribute('aria-selected', String(active));
    });
  }

  function renderCommandMenu() {
    const query = getCommandQuery();
    if (query === null || !hasAcceptedPrivacy()) {
      hideCommandMenu();
      return;
    }

    commandMatches = COMMANDS.filter((command) => command.name.startsWith(query));
    if (!commandMatches.length) {
      hideCommandMenu();
      return;
    }

    commandIndex = Math.min(commandIndex, commandMatches.length - 1);
    ui.commandMenu.innerHTML = commandMatches.map((command, index) =>
      '<button class="command-option' + (index === commandIndex ? ' active' : '') + '" type="button" role="option" ' +
      'aria-selected="' + (index === commandIndex) + '" data-index="' + index + '">' +
      '<strong>/' + command.name + '</strong><small>' + command.description + '</small></button>'
    ).join('');
    ui.commandMenu.hidden = false;
    highlightCommand();
  }

  function moveCommand(delta) {
    if (!commandMatches.length) return;
    commandIndex = (commandIndex + delta + commandMatches.length) % commandMatches.length;
    highlightCommand();
  }

  function chooseCommand(index, execute) {
    const command = commandMatches[index];
    if (!command) return;
    setInput('/' + command.name);
    hideCommandMenu();
    if (execute) ui.composer.requestSubmit();
  }

  function handleCommand(raw) {
    const text = String(raw).trim().toLowerCase();

    if (text === '/clearmemory') {
      const chat = getActiveChat();
      if (!chat || !chat.messages.length) {
        toast('This chat has no memory to clear.');
        return true;
      }
      chat.messages = [];
      chat.updatedAt = Date.now();
      saveChats();
      updateHeader();
      renderChatList();
      renderThread();
      toast('Memory cleared for this chat.');
      return true;
    }

    if (text === '/aiprivacypolicy') {
      closeModelMenu();
      hideCommandMenu();
      if (!ui.settingsModal.hidden) ui.settingsModal.hidden = true;
      openPrivacy('view');
      return true;
    }

    return false;
  }

  // ---------- UI helpers ----------

  function setInput(text) {
    ui.input.value = text;
    autoGrow();
    ui.input.focus();
    ui.input.setSelectionRange(text.length, text.length);
  }

  function autoGrow() {
    ui.input.style.height = 'auto';
    ui.input.style.height = Math.min(ui.input.scrollHeight, 190) + 'px';
  }

  function updateSendState() {
    ui.sendBtn.classList.toggle('generating', generating);
    ui.sendBtn.setAttribute('aria-label', generating ? 'Stop generating' : 'Send message');
    ui.composerHint.textContent = generating
      ? 'Generating… click the square to stop'
      : 'Chats stay in this browser';
  }

  function toast(message) {
    clearTimeout(toastTimer);
    ui.toast.textContent = message;
    ui.toast.hidden = false;
    toastTimer = setTimeout(() => { ui.toast.hidden = true; }, 2600);
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast('Copied to clipboard');
    } catch {
      const helper = document.createElement('textarea');
      helper.value = text;
      helper.style.position = 'fixed';
      helper.style.opacity = '0';
      document.body.appendChild(helper);
      helper.select();
      try { document.execCommand('copy'); toast('Copied to clipboard'); } catch { toast('Could not copy'); }
      helper.remove();
    }
  }

  function openSidebar() {
    ui.sidebar.classList.add('open');
    ui.scrim.hidden = false;
  }

  function closeSidebar() {
    ui.sidebar.classList.remove('open');
    ui.scrim.hidden = true;
  }

  // ---------- events ----------

  ui.composer.addEventListener('submit', (event) => {
    event.preventDefault();
    if (generating) {
      if (event.submitter === ui.sendBtn) stopGeneration();
      return;
    }

    const text = ui.input.value.trim();
    if (!text) {
      replyEmpty();
      return;
    }

    ui.input.value = '';
    autoGrow();
    hideCommandMenu();

    if (isCommand(text)) {
      handleCommand(text);
      return;
    }

    maybeShowPromo();
    sendMessage(text);
  });

  ui.input.addEventListener('input', () => {
    autoGrow();
    commandIndex = 0;
    renderCommandMenu();
  });
  ui.input.addEventListener('keydown', (event) => {
    const menuOpen = !ui.commandMenu.hidden && commandMatches.length > 0;

    if (menuOpen && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      moveCommand(event.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if (menuOpen && event.key === 'Escape') {
      event.preventDefault();
      hideCommandMenu();
      return;
    }
    if (menuOpen && event.key === 'Tab') {
      event.preventDefault();
      chooseCommand(commandIndex, false);
      return;
    }
    if (event.key !== 'Enter' || event.isComposing) return;
    if (generating) return;
    if (menuOpen && !event.shiftKey) {
      event.preventDefault();
      chooseCommand(commandIndex, true);
      return;
    }
    if (event.metaKey || event.ctrlKey) {
      event.preventDefault();
      ui.composer.requestSubmit();
      return;
    }
    if (settings.enterToSend && !event.shiftKey) {
      event.preventDefault();
      ui.composer.requestSubmit();
    }
  });

  ui.commandMenu.addEventListener('click', (event) => {
    const button = event.target.closest('.command-option');
    if (!button) return;
    event.preventDefault();
    chooseCommand(Number(button.dataset.index), true);
  });

  ui.newChat.addEventListener('click', startNewChat);
  ui.chatSearch.addEventListener('input', renderChatList);
  ui.openSidebar.addEventListener('click', openSidebar);
  ui.closeSidebar.addEventListener('click', closeSidebar);
  ui.scrim.addEventListener('click', closeSidebar);

  ui.modelTrigger.addEventListener('click', () => {
    if (ui.modelMenu.hidden) openModelMenu();
    else closeModelMenu();
  });
  ui.modelOptions.forEach((button) => {
    button.addEventListener('click', () => chooseModel(button.dataset.model, { fromMenu: true }));
  });
  ui.modelMenu.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const index = ui.modelOptions.indexOf(document.activeElement);
    const step = event.key === 'ArrowDown' ? 1 : -1;
    const next = ui.modelOptions[(index + step + ui.modelOptions.length) % ui.modelOptions.length];
    next.focus();
  });
  document.addEventListener('click', (event) => {
    if (!ui.modelSelect.contains(event.target)) closeModelMenu();
    if (!ui.commandMenu.hidden && !ui.commandMenu.contains(event.target) && event.target !== ui.input) {
      hideCommandMenu();
    }
  });

  ui.settingsBtn.addEventListener('click', openSettings);
  ui.closeSettings.addEventListener('click', closeSettings);
  ui.settingModel.addEventListener('change', () => {
    chooseModel(ui.settingModel.value);
    toast('Default model set to ' + MODEL_LABELS[selectedModel]);
  });
  ui.settingEnter.addEventListener('change', () => {
    settings.enterToSend = ui.settingEnter.checked;
    saveSettings();
    updateSendState();
  });
  ui.settingStream.addEventListener('change', () => {
    settings.streamReplies = ui.settingStream.checked;
    saveSettings();
  });
  ui.privacyBtn.addEventListener('click', () => openPrivacy('view'));
  ui.exportBtn.addEventListener('click', exportChats);
  ui.clearBtn.addEventListener('click', clearAllChats);
  ui.privacyAccept.addEventListener('click', acceptPrivacy);
  ui.privacyClose.addEventListener('click', closePrivacy);
  document.querySelectorAll('[data-close="settings"]').forEach((el) => {
    el.addEventListener('click', closeSettings);
  });
  document.querySelectorAll('[data-close="privacy"]').forEach((el) => {
    el.addEventListener('click', () => {
      if (privacyMode === 'view') closePrivacy();
    });
  });

  ui.confirmClose.addEventListener('click', () => closeConfirmModal(false));
  ui.confirmCancel.addEventListener('click', () => closeConfirmModal(false));
  ui.confirmOk.addEventListener('click', () => closeConfirmModal(true));
  ui.confirmModal.querySelectorAll('[data-close="confirm"]').forEach((el) => {
    el.addEventListener('click', () => closeConfirmModal(false));
  });

  ui.promptClose.addEventListener('click', () => closePromptModal(null));
  ui.promptCancel.addEventListener('click', () => closePromptModal(null));
  ui.promptOk.addEventListener('click', () => closePromptModal(ui.promptInput.value));
  ui.promptInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      closePromptModal(ui.promptInput.value);
    }
  });
  ui.promptModal.querySelectorAll('[data-close="prompt"]').forEach((el) => {
    el.addEventListener('click', () => closePromptModal(null));
  });

  ui.threadInner.addEventListener('click', (event) => {
    const button = event.target.closest('.copy-code');
    if (button) copyText(button.dataset.code || '');
  });

  ui.promoSlot.addEventListener('click', (event) => {
    const dismiss = event.target.closest('[data-act="dismiss-promo"]');
    if (dismiss) {
      promoDismissed = true;
      promo = null;
      renderPromo();
    }
  });

  document.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      startNewChat();
    }
    if (event.key === 'Escape') {
      if (!ui.promptModal.hidden) {
        closePromptModal(null);
      } else if (!ui.confirmModal.hidden) {
        closeConfirmModal(false);
      } else if (!ui.privacyOverlay.hidden) {
        if (privacyMode === 'view') closePrivacy();
      } else if (!ui.settingsModal.hidden) {
        closeSettings();
      } else if (!ui.modelMenu.hidden) {
        closeModelMenu();
        ui.modelTrigger.focus();
      } else if (ui.sidebar.classList.contains('open')) {
        closeSidebar();
      }
    }
  });

  // ---------- init ----------

  if (!Array.isArray(chats)) chats = [];
  if (!chats.some((chat) => chat.id === activeId)) activeId = null;
  if (readStore(KEYS.legacyModel)) removeStore(KEYS.legacyModel);
  if (!/Mac|iPhone|iPad/i.test(navigator.platform || '')) {
    document.querySelector('.new-chat kbd').textContent = 'Ctrl K';
  }
  saveSettings();
  updateModelUI();
  updateHeader();
  updateSendState();
  renderChatList();
  renderThread();
  if (!hasAcceptedPrivacy()) openPrivacy('gate');
})();
