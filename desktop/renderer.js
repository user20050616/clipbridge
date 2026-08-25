(function () {
  const api = window.clipbridge;
  const $ = (sel) => document.querySelector(sel);

  function render(data) {
    const { state, lastReceived } = data;
    const status = $('#status');
    status.textContent = state.connected ? '已连接' : '未连接';
    status.classList.toggle('online', state.connected);
    $('#roomUrl').value = state.roomUrl || '';
    $('#autoApply').checked = state.autoApply;
    $('#unpairBtn').classList.toggle('hidden', !state.roomId);

    const last = $('#lastReceived');
    if (lastReceived) {
      last.textContent = lastReceived.kind === 'text'
        ? `最近收到：${lastReceived.preview}`
        : '最近收到：图片';
      last.classList.remove('hidden');
    } else {
      last.classList.add('hidden');
    }
  }

  api.onStatus(render);

  $('#pairBtn').addEventListener('click', async () => {
    try {
      const data = await api.pair($('#roomUrl').value.trim());
      render(data);
    } catch (err) {
      $('#status').textContent = err.message;
    }
  });

  $('#unpairBtn').addEventListener('click', async () => {
    const data = await api.unpair();
    render(data);
  });

  $('#autoApply').addEventListener('change', async (event) => {
    const data = await api.setAutoApply(event.target.checked);
    render(data);
  });

  $('#openWebBtn').addEventListener('click', async () => {
    await api.openWeb();
  });

  api.getState().then(render).catch(() => {});
})();
