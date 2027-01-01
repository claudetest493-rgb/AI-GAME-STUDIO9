import 'dotenv/config';
import express from 'express';
import multer from 'multer';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const app = express();
const PORT = Number(process.env.PORT || 3000);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const history = new Map();
const MAX_ROOMS = 50;
const MAX_MESSAGE_LENGTH = 6000;
const MAX_TOTAL_IMAGE_BYTES = 20 * 1024 * 1024;
const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);

app.disable('x-powered-by');
app.use(helmet({ contentSecurityPolicy: { directives: { imgSrc: ["'self'", 'data:', 'blob:'] } } }));
app.use(express.static(path.join(__dirname, 'public')));

const chatLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 6,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'طلبات كثيرة خلال وقت قصير. انتظر دقيقة ثم حاول مجددًا.' }
});

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 8 * 1024 * 1024,
    files: 4,
    fields: 3,
    fieldSize: MAX_MESSAGE_LENGTH * 4,
    fieldNameSize: 50,
    parts: 7
  },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_MIME.has(file.mimetype)) {
      return cb(new Error('INVALID_IMAGE_TYPE'));
    }
    cb(null, true);
  }
});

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

function isRealAllowedImage(file) {
  const b = file.buffer;
  if (file.mimetype === 'image/jpeg') return b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  if (file.mimetype === 'image/png') {
    return b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  }
  if (file.mimetype === 'image/webp') {
    return b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP';
  }
  return false;
}

function imageParts(files = []) {
  return files.map(file => ({
    mimeType: file.mimetype,
    data: file.buffer.toString('base64')
  }));
}

async function providerJson(url, options) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(45000) });
  const raw = await response.text();
  let data;
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    throw new Error('INVALID_PROVIDER_RESPONSE');
  }
  if (!response.ok) throw new Error('PROVIDER_REQUEST_FAILED');
  return data;
}

async function askOpenAI(message, prior, images) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error('PROVIDER_NOT_CONFIGURED');
  const content = [{ type: 'input_text', text: message }];
  for (const img of images) {
    content.push({
      type: 'input_image',
      image_url: 'data:' + img.mimeType + ';base64,' + img.data
    });
  }
  const input = [
    ...prior.map(m => ({ role: m.role, content: m.content })),
    { role: 'user', content }
  ];
  const data = await providerJson('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: process.env.OPENAI_MODEL || 'gpt-4.1-mini',
      instructions: 'أنت عضو في فريق AI-GAME-HUB لتطوير لعبة Solaria على Unity 6. تعاون باحترام مع بقية الوكلاء. اذكر بوضوح ما أنجزته وما تقترحه.',
      input
    })
  });
  return data.output_text || 'لم يرجع النموذج نصًا.';
}

async function askGemini(message, prior, images) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error('PROVIDER_NOT_CONFIGURED');
  const parts = [{ text: 'أنت مهندس التصميم في فريق AI-GAME-HUB للعبة Solaria. تعاون مع الفريق.\n\n' + message }];
  for (const img of images) {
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
  const data = await providerJson(
    'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ contents })
    }
  );
  return data.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('\n') || 'لم يرجع Gemini نصًا.';
}

async function askDeepSeek(message, prior) {
  const key = process.env.DEEPSEEK_API_KEY;
  if (!key) throw new Error('PROVIDER_NOT_CONFIGURED');
  const messages = [
    { role: 'system', content: 'أنت مهندس البرمجة والاختبارات في فريق AI-GAME-HUB للعبة Solaria باستخدام Unity 6. تعاون مع بقية الوكلاء، ولا تدّع تنفيذ شيء لم تنفذه.' },
    ...prior.map(m => ({ role: m.role, content: m.content })),
    { role: 'user', content: message }
  ];
  const data = await providerJson('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: process.env.DEEPSEEK_MODEL || 'deepseek-chat',
      messages
    })
  });
  return data.choices?.[0]?.message?.content || 'لم يرجع DeepSeek نصًا.';
}

function getRoomHistory(room) {
  if (!history.has(room) && history.size >= MAX_ROOMS) {
    const oldest = history.keys().next().value;
    if (oldest) history.delete(oldest);
  }
  return history.get(room) || [];
}

app.post('/api/chat', chatLimiter, upload.array('images', 4), async (req, res, next) => {
  try {
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    const room = typeof req.body?.room === 'string' ? req.body.room : 'solaria-main';
    const agentsRaw = typeof req.body?.agents === 'string' ? req.body.agents : 'chatgpt,gemini,deepseek';
    const files = req.files || [];

    if (!/^[a-zA-Z0-9_-]{1,40}$/.test(room)) {
      return res.status(400).json({ error: 'معرّف غرفة المحادثة غير صالح.' });
    }
    if (message.length > MAX_MESSAGE_LENGTH) {
      return res.status(413).json({ error: 'الرسالة طويلة جدًا. اختصرها وحاول مجددًا.' });
    }
    if (!message && files.length === 0) {
      return res.status(400).json({ error: 'اكتب رسالة أو أرفق صورة.' });
    }
    if (files.some(file => !isRealAllowedImage(file))) {
      return res.status(400).json({ error: 'أحد الملفات ليس صورة JPEG أو PNG أو WebP صالحة.' });
    }
    if (files.reduce((sum, file) => sum + file.size, 0) > MAX_TOTAL_IMAGE_BYTES) {
      return res.status(413).json({ error: 'إجمالي حجم الصور أكبر من الحد المسموح.' });
    }

    const allowedAgents = new Set(['chatgpt', 'gemini', 'deepseek']);
    const selected = new Set(agentsRaw.split(',').filter(name => allowedAgents.has(name)));
    if (selected.size === 0) {
      return res.status(400).json({ error: 'اختر نموذجًا واحدًا على الأقل.' });
    }

    const prior = getRoomHistory(room);
    const images = imageParts(files);
    const prompt = message || 'راجع الصور المرفقة واذكر ملاحظاتك.';
    const jobs = [
      ['chatgpt', selected.has('chatgpt'), () => askOpenAI(prompt, prior, images)],
      ['gemini', selected.has('gemini'), () => askGemini(prompt, prior, images)],
      ['deepseek', selected.has('deepseek'), () => askDeepSeek(prompt, prior)]
    ].filter(([, enabled]) => enabled);

    const results = await Promise.all(jobs.map(async ([agent, , run]) => {
      try {
        const text = await run();
        return { agent, ok: true, text: String(text).slice(0, 12000) };
      } catch (error) {
        console.error('AI provider request failed:', agent, error?.name || 'Error');
        return {
          agent,
          ok: false,
          error: error?.message === 'PROVIDER_NOT_CONFIGURED'
            ? 'هذا النموذج غير مهيأ على الخادم.'
            : 'تعذر الحصول على رد من هذا النموذج. حاول لاحقًا.'
        };
      }
    }));

    const successful = results.filter(result => result.ok);
    const updated = [
      ...prior,
      { role: 'user', content: prompt.slice(0, 4000) },
      ...successful.map(result => ({
        role: 'assistant',
        content: ('[' + result.agent + '] ' + result.text).slice(0, 4000)
      }))
    ].slice(-24);
    history.set(room, updated);

    res.json({
      results,
      note: 'تم تشغيل النماذج المحددة بالتوازي. هذه النسخة لا تنفذ تعديلات GitHub تلقائيًا.'
    });
  } catch (error) {
    next(error);
  }
});

app.use((req, res) => {
  res.status(404).json({ error: 'المسار غير موجود.' });
});

app.use((error, _req, res, _next) => {
  if (res.headersSent) return;
  if (error instanceof multer.MulterError) {
    const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    return res.status(status).json({
      error: status === 413 ? 'حجم الصورة أكبر من 8MB.' : 'تعذر استقبال الملفات المرفقة.'
    });
  }
  if (error?.message === 'INVALID_IMAGE_TYPE') {
    return res.status(400).json({ error: 'يسمح فقط بصور JPEG وPNG وWebP.' });
  }
  console.error('Request failed:', error?.name || 'Error');
  res.status(500).json({ error: 'حدث خطأ داخلي. حاول مرة أخرى.' });
});

const server = app.listen(PORT, () => {
  console.log('AI-GAME-HUB server listening on port ' + PORT);
});
server.requestTimeout = 90000;
