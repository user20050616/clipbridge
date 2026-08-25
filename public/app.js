(function () {
  const $ = (sel) => document.querySelector(sel);
  const state = {
    roomId: null,
    code: null,
    name: '',
    roomUrl: '',
    shortUrl: '',
    host: null,
    clips: [],
    ws: null,
    activeClipId: null,
    pendingFiles: [],
    qr: null,
    ai: { apiKey: '', baseUrl: '', model: '' },
    connected: false,
    networkBound: false
  };

  let lang = localStorage.getItem('clipbridge:lang') || ((navigator.language || 'zh').toLowerCase().startsWith('zh') ? 'zh' : 'en');

  function t(key) {
    const dict = window.CLIPBRIDGE_I18N && window.CLIPBRIDGE_I18N[lang];
    return (dict && dict[key]) || key;
  }

  function defaultName() {
    return `${t('devicePrefix')} ${Math.floor(1000 + Math.random() * 9000)}`;
  }

  async function api(url, options = {}) {
    const res = await fetch(url, options);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  function setStatus(text, online = false) {
    const el = $('#status');
    el.textContent = text;
    el.classList.toggle('online', online);
    el.classList.remove('error');
  }

  function applyLanguage() {
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
    const btn = $('#langBtn');
    if (btn) btn.textContent = lang === 'zh' ? 'EN' : '中文';
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      el.textContent = t(el.dataset.i18n);
    });
    document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
      el.placeholder = t(el.dataset.i18nPlaceholder);
    });
    if ($('#aiProvider') && $('#aiProvider').options.length) {
      populateProviderSelect(state.ai.baseUrl || '');
      renderAiProvider(state.ai.model || '');
    }
    renderClips();
    if (state.roomId) loadNetworkAddresses();
    if (state.connected) setStatus(t('connected'), true);
    else setStatus(t('disconnected'));
  }

    function showHome() {
    $('#home').classList.remove('hidden');
    $('#room').classList.add('hidden');
  }

  function showRoom() {
    $('#home').classList.add('hidden');
    $('#room').classList.remove('hidden');
  }

  function bindHome() {
    $('#createBtn').addEventListener('click', makeNewRoom);

    $('#joinBtn').addEventListener('click', () => {
      const raw = $('#joinUrl').value.trim();
      const code = $('#joinCode').value.trim();
      if (!/^\d{6}$/.test(code)) {
        $('#joinCode').style.borderColor = 'var(--danger)';
        return;
      }
      if (raw) {
        const match = raw.match(/\/r\/([a-zA-Z0-9-]+)/);
        const id = match ? match[1] : /^[a-zA-Z0-9-]{4,16}$/.test(raw) ? raw : '';
        if (!id) {
          $('#joinCode').style.borderColor = 'var(--danger)';
          return;
        }
        location.href = `/r/${id}?code=${code}`;
        return;
      }
      location.href = `/j/${code}`;
    });

    $('#joinCode').addEventListener('input', () => {
      $('#joinCode').style.borderColor = '';
    });
  }

  function send(obj) {
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      state.ws.send(JSON.stringify(obj));
    }
  }

  function connect() {
    if (state.ws) {
      try {
        state.ws.close();
      } catch {
        // ignore
      }
    }

    const params = new URLSearchParams({
      room: state.roomId,
      code: state.code,
      name: state.name
    });
    const ws = new WebSocket(`ws://${location.host}/ws?${params}`);
    state.ws = ws;
    setStatus(t('connecting'));

    ws.onopen = () => { state.connected = true; setStatus(t('connected'), true); };

    ws.onmessage = (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }

      if (msg.type === 'ready') {
        state.clips = (msg.clips || []).slice().reverse();
        renderClips();
        state.connected = true; setStatus(t('connected'), true);
      } else if (msg.type === 'clip') {
        addClip(msg.clip);
      } else if (msg.type === 'clear') {
        state.clips = [];
        renderClips();
      } else if (msg.type === 'ai_result') {
        renderResult(msg);
      } else if (msg.type === 'ai_error') {
        showAiError(msg.text);
      } else if (msg.type === 'system') {
        setStatus(msg.text);
      }
    };

    ws.onclose = () => {
      if (state.ws !== ws) return;
      state.connected = false; setStatus(t('disconnected'));
      setTimeout(() => {
        if (!state.ws || state.ws.readyState === WebSocket.CLOSED) connect();
      }, 2000);
    };
  }

  async function loadRoomInfo() {
    try {
      const hostQuery = state.host ? `&host=${encodeURIComponent(state.host)}` : '';
      const room = await api(`/api/rooms/${state.roomId}?code=${encodeURIComponent(state.code)}${hostQuery}`);
      $('#roomCode').textContent = room.code;
      state.roomUrl = room.url;
      state.shortUrl = `${location.origin}/j/${room.code}`;
      $('#roomUrl').textContent = state.shortUrl.replace(/^https?:\/\//, '');
      $('#roomUrl').title = room.url;
      state.qr = room.qr;
      if (room.qr) $('#qrImg').src = room.qr;
    } catch (err) {
      setStatus(err.message);
    }
  }

  async function loadNetworkAddresses() {
    try {
      const data = await api('/api/network');
      const select = $('#addressSelect');
      select.textContent = '';
      const interfaces = data.interfaces || [];
      if (!interfaces.length) {
        const option = document.createElement('option');
        option.value = data.defaultAddress || location.hostname;
        option.textContent = `${t('defaultAddress')} (${option.value})`;
        select.appendChild(option);
        return;
      }

      const typeLabels = {
        wifi: t('wifiLabel'),
        ethernet: t('ethernetLabel'),
        bluetooth: t('bluetoothLabel'),
        usb: t('usbLabel'),
        hotspot: t('hotspotLabel'),
        virtual: t('virtualLabel'),
        other: t('otherLabel')
      };

      const commonGroup = document.createElement('optgroup');
      commonGroup.label = t('commonConnections');
      const virtualGroup = document.createElement('optgroup');
      virtualGroup.label = t('virtualConnections');
      const missingGroup = document.createElement('optgroup');
      missingGroup.label = t('missingConnections');

      for (const item of interfaces) {
        const option = document.createElement('option');
        option.value = item.address;
        const label = typeLabels[item.type] || t('otherLabel');
        option.title = item.name;
        option.textContent = item.type === 'virtual'
          ? `${label} · ${item.address} · ${t('virtualOnly')}`
          : `${label} · ${item.address}`;
        if (item.type === 'virtual') virtualGroup.appendChild(option);
        else commonGroup.appendChild(option);
      }

      const presentTypes = new Set(interfaces.map((item) => item.type));
      const missingLabels = {
        wifi: t('missingWifi'),
        ethernet: t('missingEthernet'),
        bluetooth: t('missingBluetooth'),
        usb: t('missingUsb'),
        hotspot: t('missingHotspot')
      };
      for (const [type, label] of Object.entries(missingLabels)) {
        if (presentTypes.has(type)) continue;
        const option = document.createElement('option');
        option.disabled = true;
        option.textContent = label;
        missingGroup.appendChild(option);
      }

      if (commonGroup.children.length) select.appendChild(commonGroup);
      if (missingGroup.children.length) select.appendChild(missingGroup);
      if (virtualGroup.children.length) select.appendChild(virtualGroup);

      const preferred = state.host || data.defaultAddress;
      const index = [...select.options].findIndex((option) => option.value === preferred);
      if (index >= 0) select.selectedIndex = index;

      if (!state.networkBound) {
        select.addEventListener('change', () => {
          state.host = select.value;
          loadRoomInfo();
        });
        state.networkBound = true;
      }
    } catch (err) {
      setStatus(err.message);
    }
  }

  const AI_PROVIDERS = [
    { name: 'ChatGPT / OpenAI', baseUrl: 'https://api.openai.com/v1', models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'gpt-4.1'] },
    { name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', models: ['deepseek-chat', 'deepseek-reasoner'] },
    { name: 'Kimi / Moonshot', baseUrl: 'https://api.moonshot.cn/v1', models: ['kimi-k2-0711-preview', 'moonshot-v1-8k', 'moonshot-v1-32k'] },
    { nameEn: 'Alibaba Cloud / Qwen', name: '阿里云百炼 / Qwen', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: ['qwen-max', 'qwen-plus', 'qwen-turbo'] },
    { nameEn: 'Zhipu / GLM', name: '智谱 / GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', models: ['glm-4-plus', 'glm-4-air', 'glm-4-flash'] },
    { nameEn: 'SiliconFlow', name: '硅基流动 / SiliconFlow', baseUrl: 'https://api.siliconflow.cn/v1', models: ['deepseek-ai/DeepSeek-V3', 'Qwen/Qwen2.5-72B-Instruct'] },
    { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', models: ['openai/gpt-4o', 'anthropic/claude-3.7-sonnet', 'google/gemini-2.0-flash'] },
    { name: 'Groq', baseUrl: 'https://api.groq.com/openai/v1', models: ['llama-3.3-70b-versatile'] },
    { name: 'Mistral', baseUrl: 'https://api.mistral.ai/v1', models: ['mistral-large-latest', 'mistral-small-latest'] },
    { name: 'xAI / Grok', baseUrl: 'https://api.x.ai/v1', models: ['grok-3', 'grok-2-latest'] },
    { nameEn: 'Ollama (Local)', name: 'Ollama（本地）', baseUrl: 'http://127.0.0.1:11434/v1', models: ['llama3.1', 'qwen2.5', 'deepseek-r1'] },
    { nameEn: 'LM Studio (Local)', name: 'LM Studio（本地）', baseUrl: 'http://127.0.0.1:1234/v1', models: ['local-model'] },
    { nameEn: 'Custom', name: '自定义', baseUrl: '', models: [], custom: true }
  ];

  function findProviderByBaseUrl(baseUrl) {
    const normalized = (baseUrl || '').replace(/\/+$/, '');
    return AI_PROVIDERS.find(
      (provider) => provider.baseUrl && (normalized === provider.baseUrl || normalized === provider.baseUrl.replace(/\/v1$/, ''))
    ) || AI_PROVIDERS[AI_PROVIDERS.length - 1];
  }

  function populateProviderSelect(baseUrl) {
    const select = $('#aiProvider');
    select.textContent = '';
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = t('selectApiAddress');
    select.appendChild(placeholder);
    for (const provider of AI_PROVIDERS) {
      const option = document.createElement('option');
      option.value = provider.name;
      option.textContent = lang === 'zh' ? provider.name : (provider.nameEn || provider.name);
      select.appendChild(option);
    }
    if (!baseUrl) return null;
    const provider = findProviderByBaseUrl(baseUrl);
    select.value = provider.name;
    return provider;
  }

  function renderAiProvider(selectedModel) {
    const provider = AI_PROVIDERS.find((item) => item.name === $('#aiProvider').value);
    if (!provider) {
      $('#aiBaseUrlWrap').classList.add('hidden');
      $('#aiModelCustomWrap').classList.add('hidden');
      const modelSelect = $('#aiModelSelect');
      modelSelect.disabled = true;
      modelSelect.textContent = '';
      const option = document.createElement('option');
      option.textContent = t('selectApiAddress');
      modelSelect.appendChild(option);
      return;
    }
    const isCustom = provider && provider.custom;
    $('#aiBaseUrlWrap').classList.toggle('hidden', !isCustom);
    $('#aiModelCustomWrap').classList.add('hidden');
    $('#aiModel').value = selectedModel || '';

    const modelSelect = $('#aiModelSelect');
    modelSelect.textContent = '';
    if (isCustom) {
      modelSelect.disabled = true;
      const option = document.createElement('option');
      option.textContent = t('customModelOption');
      modelSelect.appendChild(option);
      $('#aiModelCustomWrap').classList.remove('hidden');
      return;
    }

    modelSelect.disabled = false;
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = t('selectModelOption');
    modelSelect.appendChild(placeholder);
    for (const model of provider.models) {
      const option = document.createElement('option');
      option.value = model;
      option.textContent = model;
      modelSelect.appendChild(option);
    }
    const customOption = document.createElement('option');
    customOption.value = '__custom__';
    customOption.textContent = t('customModelOption');
    modelSelect.appendChild(customOption);

    if (selectedModel && provider.models.includes(selectedModel)) {
      modelSelect.value = selectedModel;
    } else if (selectedModel) {
      modelSelect.value = '__custom__';
      $('#aiModel').value = selectedModel;
      $('#aiModelCustomWrap').classList.remove('hidden');
    }
  }

    async function loadAiSettings() {
    let saved = {};
    try {
      saved = JSON.parse(localStorage.getItem('clipbridge:ai') || '{}');
    } catch {
      saved = {};
    }
    state.ai = {
      apiKey: saved.apiKey || '',
      baseUrl: saved.baseUrl || '',
      model: saved.model || ''
    };
    const keyInput = $('#aiKey');
    const statusEl = $('#aiSettingsStatus');
    const provider = populateProviderSelect(state.ai.baseUrl);
    if (provider && provider.custom) $('#aiBaseUrl').value = state.ai.baseUrl;
    renderAiProvider(state.ai.model);
    keyInput.value = '';
    keyInput.placeholder = state.ai.apiKey ? t('canChange') : t('notConfigured');
    statusEl.textContent = state.ai.apiKey ? t('configured') : t('notConfigured');
    statusEl.classList.remove('error');
    $('#aiProvider').disabled = false;
    $('#aiBaseUrl').disabled = false;
    $('#aiModel').disabled = false;
    keyInput.disabled = false;
  }

  async function loadAgentConfig() {
    try {
      const data = await api('/api/agent-config');
      $('#agentConfig').textContent = data.configToml;
      $('#copyAgentConfigBtn').addEventListener('click', async () => {
        await copyText(data.configToml);
        setStatus(t('configCopied'));
      });
    } catch (err) {
      $('#agentConfig').textContent = `${t('loadFailed')}: ${err.message}`;
    }
  }

  function bindRoom() {
    $('#deviceName').value = state.name;
    $('#deviceName').addEventListener('change', () => {
      const next = $('#deviceName').value.trim() || defaultName();
      localStorage.setItem('clipbridge:name', next);
      state.name = next;
      connect();
    });

    $('#sendBtn').addEventListener('click', sendText);
    $('#fileInput').addEventListener('change', (event) => {
      state.pendingFiles = Array.from(event.target.files || []);
      renderPreview();
    });

    $('#clearBtn').addEventListener('click', () => send({ type: 'clear' }));

    $('#qrBtn').addEventListener('click', () => {
      $('#qrWrap').classList.toggle('hidden');
    });
    $('#qrClose').addEventListener('click', () => {
      $('#qrWrap').classList.add('hidden');
    });

    $('#copyUrlBtn').addEventListener('click', async () => {
      await copyText(state.shortUrl || state.roomUrl || location.href);
      setStatus(t('linkCopied'));
    });

    document.addEventListener('paste', handlePaste);
    $('#input').addEventListener('drop', handleDrop);
    $('#input').addEventListener('dragover', (event) => event.preventDefault());

    $('#clips').addEventListener('click', onClipClick);
    $('#localActions').addEventListener('click', onLocalAction);
    $('#aiActions').addEventListener('click', onAiAction);

    $('#copyResultBtn').addEventListener('click', async () => {
      await copyText($('#resultText').textContent);
      setStatus(t('resultCopied'));
    });

    $('#newRoomBtn').addEventListener('click', makeNewRoom);

    $('#aiProvider').addEventListener('change', () => renderAiProvider(''));
    $('#aiModelSelect').addEventListener('change', () => {
      $('#aiModelCustomWrap').classList.toggle('hidden', $('#aiModelSelect').value !== '__custom__');
    });

    $('#saveAiBtn').addEventListener('click', () => {
      const provider = AI_PROVIDERS.find((item) => item.name === $('#aiProvider').value);
      const isCustom = provider && provider.custom;
      const baseUrl = isCustom ? $('#aiBaseUrl').value.trim() : provider ? provider.baseUrl : '';
      const model = isCustom || $('#aiModelSelect').value === '__custom__'
        ? $('#aiModel').value.trim()
        : $('#aiModelSelect').value;
      const statusEl = $('#aiSettingsStatus');
      if (!baseUrl || !model) {
        statusEl.textContent = t('selectApiAndModel');
        statusEl.classList.add('error');
        return;
      }
      const apiKey = $('#aiKey').value.trim();
      state.ai = { apiKey, baseUrl, model };
      localStorage.setItem('clipbridge:ai', JSON.stringify(state.ai));
      $('#aiKey').value = '';
      $('#aiKey').placeholder = apiKey ? t('canChange') : t('notConfigured');
      statusEl.textContent = apiKey ? t('configured') : t('notConfigured');
      statusEl.classList.remove('error');
    });

        $('#clearAiBtn').addEventListener('click', () => {
      state.ai = { apiKey: '', baseUrl: state.ai.baseUrl || '', model: state.ai.model || '' };
      localStorage.setItem('clipbridge:ai', JSON.stringify(state.ai));
      $('#aiKey').value = '';
      $('#aiKey').placeholder = t('notConfigured');
      $('#aiSettingsStatus').textContent = t('notConfigured');
      $('#aiSettingsStatus').classList.remove('error');
    });
  }

  async function makeNewRoom() {
    try {
      const room = await api('/api/rooms', { method: 'POST' });
      sessionStorage.setItem(`clipbridge:code:${room.id}`, room.code);
      sessionStorage.setItem(`clipbridge:url:${room.id}`, room.url);
      location.href = `/r/${room.id}?code=${room.code}`;
    } catch (err) {
      setStatus(err.message);
    }
  }

  function handlePaste(event) {
    if ($('#room').classList.contains('hidden')) return;
    const items = event.clipboardData && event.clipboardData.items;
    if (!items) return;
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        event.preventDefault();
        const file = item.getAsFile();
        if (file) {
          state.pendingFiles = [file];
          renderPreview();
        }
        return;
      }
    }
  }

  function handleDrop(event) {
    event.preventDefault();
    const files = Array.from(event.dataTransfer.files || []);
    if (files.length) {
      state.pendingFiles = files;
      renderPreview();
    }
  }

  function readFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  async function sendText() {
    const text = $('#input').value.trim();
    if (text) {
      send({ type: 'clip', kind: 'text', text });
      $('#input').value = '';
    }

    const files = state.pendingFiles || [];
    for (const file of files) {
      const dataUrl = await readFile(file);
      const kind = file.type.startsWith('image/') ? 'image' : 'file';
      send({
        type: 'clip',
        kind,
        dataUrl,
        fileName: file.name,
        mime: file.type || 'application/octet-stream'
      });
    }
    state.pendingFiles = [];
    renderPreview();
  }

  function renderPreview() {
    const wrap = $('#preview');
    wrap.textContent = '';
    if (!state.pendingFiles.length) {
      wrap.classList.add('hidden');
      return;
    }
    wrap.classList.remove('hidden');

    state.pendingFiles.slice(0, 4).forEach((file) => {
      const meta = document.createElement('span');
      meta.className = 'meta';
      meta.textContent = `${file.name} · ${formatBytes(file.size)}`;
      wrap.appendChild(meta);
    });

    const clear = document.createElement('button');
    clear.className = 'ghost';
    clear.textContent = t('clearKey');
    clear.addEventListener('click', () => {
      state.pendingFiles = [];
      $('#fileInput').value = '';
      renderPreview();
    });
    wrap.appendChild(clear);
  }

  function addClip(clip) {
    if (state.clips.some((c) => c.id === clip.id)) return;
    state.clips.unshift(clip);
    if (state.clips.length > 100) state.clips.pop();
    renderClips();
  }

  function renderClips() {
    const wrap = $('#clips');
    wrap.textContent = '';
    $('#clipCount').textContent = String(state.clips.length);

    if (!state.clips.length) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = t('noContent');
      wrap.appendChild(empty);
      return;
    }

    for (const clip of state.clips) {
      wrap.appendChild(clipEl(clip));
    }
  }

  function clipEl(clip) {
    const el = document.createElement('article');
    el.className = 'clip' + (state.activeClipId === clip.id ? ' active' : '');
    el.dataset.id = clip.id;

    const head = document.createElement('div');
    head.className = 'clip-head';
    const source = document.createElement('span');
    source.textContent = clip.source || t('devicePrefix');
    const time = document.createElement('span');
    time.textContent = formatTime(clip.ts);
    head.append(source, time);

    const body = document.createElement('div');
    body.className = 'clip-body';
    if (clip.kind === 'text') {
      const pre = document.createElement('pre');
      pre.textContent = clip.text;
      body.appendChild(pre);
    } else if (clip.kind === 'image') {
      const img = document.createElement('img');
      img.src = clip.dataUrl;
      img.alt = '';
      body.appendChild(img);
    } else {
      const meta = document.createElement('div');
      meta.className = 'meta';
      meta.textContent = `${clip.fileName} · ${formatBytes(dataUrlBytes(clip.dataUrl))}`;
      body.appendChild(meta);
    }

    const actions = document.createElement('div');
    actions.className = 'clip-actions';

    if (clip.kind === 'text') {
      const copy = document.createElement('button');
      copy.textContent = t('copy');
      copy.dataset.copy = '1';
      actions.appendChild(copy);
    }

    if (clip.kind === 'image' || clip.kind === 'file') {
      const download = document.createElement('button');
      download.textContent = t('download');
      download.dataset.download = '1';
      actions.appendChild(download);
    }

    const use = document.createElement('button');
    use.textContent = t('process');
    use.dataset.use = '1';
    actions.appendChild(use);

    el.append(head, body, actions);
    return el;
  }

  function onClipClick(event) {
    const item = event.target.closest('.clip');
    if (!item) return;
    const clip = state.clips.find((c) => c.id === item.dataset.id);
    if (!clip) return;

    if (event.target.dataset.copy) {
      copyText(clip.text);
    } else if (event.target.dataset.download) {
      downloadClip(clip);
    } else if (event.target.dataset.use) {
      state.activeClipId = clip.id;
      renderClips();
    }
  }

  function activeClip() {
    return state.clips.find((c) => c.id === state.activeClipId) || state.clips[0] || null;
  }

  function onLocalAction(event) {
    const action = event.target.dataset.action;
    if (!action) return;
    const clip = activeClip();
    if (!clip || clip.kind !== 'text') {
      showAiError(t('chooseText'));
      return;
    }

    let out = clip.text;
    if (action === 'extract_urls') {
      out = [...out.matchAll(/https?:\/\/[^\s<>"']+/g)].map((m) => m[0]).join('\n');
    } else if (action === 'trim') {
      out = out.split('\n').filter((line) => line.trim()).join('\n');
    } else if (action === 'upper') {
      out = out.toUpperCase();
    } else if (action === 'lower') {
      out = out.toLowerCase();
    }

    $('#resultText').textContent = out;
    showAiStatus(t('done'));
  }

  function onAiAction(event) {
    const action = event.target.dataset.action;
    if (!action) return;
    const clip = activeClip();
    if (!clip) {
      showAiError(t('chooseContent'));
      return;
    }
    showAiStatus(t('processing'));
    send({ type: 'ai', action, clipId: clip.id, ai: { apiKey: state.ai.apiKey, baseUrl: state.ai.baseUrl, model: state.ai.model } });
  }

  function renderResult(msg) {
    $('#resultText').textContent = msg.text;
    showAiStatus(t('done'));
  }

  function showAiStatus(text) {
    const el = $('#aiStatus');
    el.textContent = text;
    el.classList.remove('error');
  }

  function showAiError(text) {
    const el = $('#aiStatus');
    el.textContent = text;
    el.classList.add('error');
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // fall through
    }

    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    area.setSelectionRange(0, area.value.length);
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  }

  function downloadClip(clip) {
    const link = document.createElement('a');
    link.href = clip.dataUrl;
    link.download = clip.fileName || 'clip';
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  function dataUrlBytes(dataUrl) {
    const comma = dataUrl.indexOf(',');
    return Math.floor(((dataUrl.length - comma - 1) * 3) / 4);
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function formatTime(ts) {
    return new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  }

  function init() {
    bindHome();
    bindRoom();
    $('#langBtn').addEventListener('click', () => {
      lang = lang === 'zh' ? 'en' : 'zh';
      localStorage.setItem('clipbridge:lang', lang);
      applyLanguage();
    });
    applyLanguage();

    const match = location.pathname.match(/^\/r\/([a-zA-Z0-9-]+)/);
    if (!match) {
      showHome();
      return;
    }

    state.roomId = match[1];
    state.code =
      new URLSearchParams(location.search).get('code') ||
      sessionStorage.getItem(`clipbridge:code:${state.roomId}`) ||
      '';
    state.name = localStorage.getItem('clipbridge:name') || defaultName();

    if (!state.code) {
      $('#joinUrl').value = location.origin + location.pathname;
      showHome();
      return;
    }

    showRoom();
    loadNetworkAddresses();
    loadAiSettings();
    loadAgentConfig();
    loadRoomInfo();
    connect();
  }

  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  init();
})();
