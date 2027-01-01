const $ = s => document.querySelector(s);
const feed = $('#feed'), picker = $('#images'), previews = $('#previews');
let selectedFiles = [];
let previewUrls = [];

function addMessage(name, text, kind = '') {
  const card = document.createElement('article');
  card.className = 'msg ' + kind;
  const head = document.createElement('div');
  head.className = 'msghead';
  const label = document.createElement('span');
  label.textContent = name;
  const time = document.createElement('small');
  time.textContent = new Date().toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
  head.append(label, time);
  card.append(head);
  if (text) {
    const body = document.createElement('div');
    body.textContent = text;
    card.append(body);
  }
  feed.append(card);
  feed.scrollTop = feed.scrollHeight;
  return card;
}

function clearPreviewUrls() {
  previewUrls.forEach(url => URL.revokeObjectURL(url));
  previewUrls = [];
}

function renderPreviews() {
  clearPreviewUrls();
  previews.replaceChildren();
  selectedFiles.forEach(file => {
    const img = document.createElement('img');
    const url = URL.createObjectURL(file);
    previewUrls.push(url);
    img.src = url;
    img.alt = file.name;
    previews.append(img);
  });
}

picker.addEventListener('change', () => {
  selectedFiles = [...picker.files].slice(0, 4);
  renderPreviews();
});

async function checkHealth() {
  try {
    const response = await fetch('/api/health');
    if (!response.ok) throw new Error('health check failed');
    const data = await response.json();
    const ready = Object.values(data.configured).filter(Boolean).length;
    $('#status').textContent = ready + '/3 نماذج مهيأة';
    $('#status').style.color = ready ? '#8ce2bd' : '#f5c66b';
  } catch {
    $('#status').textContent = 'الخادم غير متصل';
  }
}

$('#composer').addEventListener('submit', async event => {
  event.preventDefault();
  const message = $('#message').value.trim();
  if (!message && !selectedFiles.length) return;

  const chosen = [...document.querySelectorAll('.agent input:checked')].map(input => input.value);
  if (!chosen.length) {
    alert('اختر عضوًا واحدًا على الأقل.');
    return;
  }

  const filesToSend = [...selectedFiles];
  const userCard = addMessage('أنت', message, 'user');
  filesToSend.forEach(file => {
    const img = document.createElement('img');
    const url = URL.createObjectURL(file);
    img.src = url;
    img.alt = file.name;
    img.onload = img.onerror = () => URL.revokeObjectURL(url);
    userCard.append(img);
  });

  const form = new FormData();
  form.append('message', message);
  form.append('room', 'solaria-main');
  form.append('agents', chosen.join(','));
  filesToSend.forEach(file => form.append('images', file));

  $('#message').value = '';
  selectedFiles = [];
  picker.value = '';
  renderPreviews();

  const button = $('#send');
  button.disabled = true;
  button.textContent = 'جاري الإرسال…';
  const waiting = addMessage('الفريق', 'جاري انتظار ردود النماذج…');

  try {
    const response = await fetch('/api/chat', { method: 'POST', body: form });
    const data = await response.json().catch(() => ({}));
    waiting.remove();
    if (!response.ok) throw new Error(data.error || 'تعذر إرسال الرسالة');
    const names = { chatgpt: 'ChatGPT', gemini: 'Gemini', deepseek: 'DeepSeek' };
    data.results.forEach(result => {
      addMessage(names[result.agent] || result.agent, result.ok ? result.text : result.error, result.ok ? '' : 'error');
    });
  } catch (error) {
    waiting.remove();
    addMessage('النظام', error.message || 'حدث خطأ غير متوقع.', 'error');
  } finally {
    button.disabled = false;
    button.textContent = 'إرسال للفريق ↑';
  }
});

checkHealth();