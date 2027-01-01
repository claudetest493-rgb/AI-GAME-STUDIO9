import 'dotenv/config';
import express from 'express';
import multer from 'multer';

const app = express();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024, files: 4 }
});
app.use(express.static('public'));

const PORT = Number(process.env.PORT || 3000);
const history = new Map();

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    configured: {
      chatgpt: Boolean(process.env.OPENAI_API_KEY),
      gemini: Boolean(process.env.GEMINI_API_KEY),
      deepseek: Boolean(process.env.DEEPSEEK_API_KEY)
    }
  });
});

function imageParts(files = []) {
  return files.map(file => ({
    name: file.originalname,
    mimeType: file.mimetype,
    data: file.buffer.toString('base64')
  }));
}

async function askOpenAI(message, prior, images) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error('مفتاح OpenAI غير مضبوط على الخادم.');
  const content = [{ type: 'input_text', text: message }];
  for (const img of images) {
    if (!img.mimeType.startsWith('image/')) continue;
    content.push({
      type: 'input_image',
      image_url: `data:${img.mimeType};base64,${img.data}`
    });
  }
  const input = [
    ...prior.map(m => ({ role: m.role, content: m.content })),
    { role: 'user', content }
  ];
  const response = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: process.env.OPENAI_MODEL || 'gpt-4.1-mini',
      instructions: 'أنت عضو في فريق AI-GAME-HUB لتطوير لعبة Solaria على Unity 6. تعاون باحترام مع بقية الوكلاء. اذكر بوضوح ما أنجزته وما تقترحه.',
      input
    })
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || 'فشل اتصال OpenAI');
  return data.output_text || 'لم يرجع النموذج نصًا.';
}

async function askGemini(message, prior, images) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error('مفتاح Gemini غير مضبوط على الخادم.');
  const parts = [{ text: `أنت مهندس التصميم في فريق AI-GAME-HUB للعبة Solaria. تعاون مع الفريق.\n\n${message}` }];
  for (const img of images) {
    if (!img.mimeType.startsWith('image/')) continue;
    parts.push({ inlineData: { mimeType: img.mimeType, data: img.data } });
  }
  const contents = [
    ...prior.slice(-8).map(m => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }]
    })),
    { role: 'user', parts }
  ];
  const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(key)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents })
    }
  );
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || 'فشل اتصال Gemini');
  return data.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('\n') || 'لم يرجع Gemini نصًا.';
}

async function askDeepSeek(message, prior, _images) {
  const key = process.env.DEEPSEEK_API_KEY;
  if (!key) throw new Error('مفتاح DeepSeek غير مضبوط على الخادم.');
  const messages = [
    { role: 'system', content: 'أنت مهندس البرمجة والاختبارات في فريق AI-GAME-HUB للعبة Solaria باستخدام Unity 6. تعاون مع بقية الوكلاء، ولا تدّع تنفيذ شيء لم تنفذه.' },
    ...prior.map(m => ({ role: m.role, content: m.content })),
    { role: 'user', content: message }
  ];
  const response = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: process.env.DEEPSEEK_MODEL || 'deepseek-chat',
      messages
    })
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || 'فشل اتصال DeepSeek');
  return data.choices?.[0]?.message?.content || 'لم يرجع DeepSeek نصًا.';
}

app.post('/api/chat', upload.array('images', 4), async (req, res) => {
  const { message = '', room = 'solaria-main', agents = 'chatgpt,gemini,deepseek' } = req.body;
  if (!message.trim() && !(req.files || []).length) {
    return res.status(400).json({ error: 'اكتب رسالة أو أرفق صورة.' });
  }
  const selected = new Set(String(agents).split(','));
  const prior = history.get(room) || [];
  const images = imageParts(req.files || []);
  const prompt = message.trim() || 'راجع الصور المرفقة واذكر ملاحظاتك.';
  const jobs = [
    ['chatgpt', selected.has('chatgpt'), () => askOpenAI(prompt, prior, images)],
    ['gemini', selected.has('gemini'), () => askGemini(prompt, prior, images)],
    ['deepseek', selected.has('deepseek'), () => askDeepSeek(prompt, prior, images)]
  ].filter(([, enabled]) => enabled);

  const results = await Promise.all(jobs.map(async ([agent, , run]) => {
    try { return { agent, ok: true, text: await run() }; }
    catch (e) { return { agent, ok: false, error: e.message }; }
  }));

  const successful = results.filter(r => r.ok);
  history.set(room, [
    ...prior,
    { role: 'user', content: prompt },
    ...successful.map(r => ({ role: 'assistant', content: `[${r.agent}] ${r.text}` }))
  ].slice(-30));

  res.json({ results, note: 'تم تشغيل الوكلاء المحددين بالتوازي. هذه النسخة لا تنفذ تعديلات GitHub تلقائيًا.' });
});

app.listen(PORT, () => console.log(`AI-GAME-HUB running on http://localhost:${PORT}`));
