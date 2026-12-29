// Vercel Serverless Function: POST /api/check
// Smart Hebrew civics reasoning checker powered by Gemini API.
// Reads GEMINI_API_KEY strictly from server environment variables.

module.exports = async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(503).json({
      configured: false,
      error: 'מפתח GEMINI_API_KEY עדיין לא הוגדר בשרת Vercel. ניתן להמשיך עם נימוק המופת והבדיקה העצמית.'
    });
  }

  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch (_) {
      return res.status(400).json({ error: 'JSON לא תקין בבקשה.' });
    }
  }
  if (!body || typeof body !== 'object') {
    return res.status(400).json({ error: 'גוף הבקשה חסר או לא תקין.' });
  }

  const question = String(body.question || '').trim().slice(0, 1000);
  const correctAnswer = String(body.correctAnswer || '').trim().slice(0, 600);
  const modelAnswer = String(body.modelAnswer || '').trim().slice(0, 1200);
  const userAnswer = String(body.userAnswer || '').trim().slice(0, 600);
  const userReasoning = String(body.userReasoning || '').trim().slice(0, 1200);
  const concept = String(body.concept || '').trim().slice(0, 120);
  const forbiddenWords = Array.isArray(body.forbiddenWords)
    ? body.forbiddenWords.map(w => String(w).trim()).filter(Boolean).slice(0, 10)
    : [];

  if (!question || !userReasoning) {
    return res.status(400).json({ error: 'חסרה שאלה או נימוק לבדיקה.' });
  }

  const systemInstruction = [
    'אתה מורה בכיר לאזרחות בישראל שבודק נימוקים קצרים לבחינה באזרחות.',
    'כלל מפתח מהבחינה: בהגדרת מושג אסור להשתמש במושג עצמו (או בנגזרת ישירה שלו כשם המושג), ויש להשתמש רק במונחים מתחום האזרחות.',
    'שים לב להבחין בין שימוש אסור במושג המוגדר לבין פעלים לגיטימיים בעברית (למשל "מסמלים" אינו נחשב כהפרה של המושג "סמלים").',
    'התבסס אך ורק על השאלה, התשובה הנכונה ונימוק המופת שסופקו. אל תמציא עובדות חיצוניות.',
    'החזר אך ורק JSON תקין בעברית לפי הסכמה המבוקשת, עם משוב תמציתי ובונה של 2–3 משפטים והצעה לניסוח מתוקן.'
  ].join('\n');

  const userPrompt = [
    `מושג נבדק: ${concept || 'לא צוין'}`,
    `מילים שעלולות להוות שימוש במושג עצמו: ${forbiddenWords.join(', ') || 'אין'}`,
    `שאלה: ${question}`,
    `התשובה הנכונה: ${correctAnswer}`,
    `נימוק מופת לבחינה: ${modelAnswer}`,
    `התשובה שהתלמיד בחר: ${userAnswer || 'לא צוינה'}`,
    `הנימוק שהתלמיד כתב: ${userReasoning}`,
    '',
    'הערך את איכות הנימוק בלבד (עד כמה הוא מדויק ומלא במונחי אזרחות ומציית לכלל לא להשתמש במושג עצמו בהגדרתו).',
    'החזר JSON בלבד עם השדות:',
    '- score: מספר שלם בין 0 ל-100',
    '- usedTerm: boolean (true רק אם התלמיד ממש השתמש במושג עצמו בתוך ההגדרה בניגוד לכלל)',
    '- missing: מערך של מחרוזות קצרות של מונחי אזרחות או נקודות שחסרו בנימוק (מערך ריק אם לא חסר דבר)',
    '- feedback: מחרוזת תמציתית של 2–3 משפטים בעברית כולל הצעה לניסוח מתוקן קצר לבחינה'
  ].join('\n');

  const payload = {
    system_instruction: { parts: [{ text: systemInstruction }] },
    contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
    generationConfig: {
      temperature: 0.2,
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        properties: {
          score: { type: 'INTEGER' },
          usedTerm: { type: 'BOOLEAN' },
          missing: {
            type: 'ARRAY',
            items: { type: 'STRING' }
          },
          feedback: { type: 'STRING' }
        },
        required: ['score', 'usedTerm', 'missing', 'feedback']
      }
    }
  };

  async function callModel(modelName, timeoutMs = 8000) {
    const cleanName = modelName.replace(/^models\//, '');
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cleanName)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal
      });
      return { resp, modelName: cleanName, timedOut: false };
    } catch (e) {
      if (e && e.name === 'AbortError') {
        return { resp: null, modelName: cleanName, timedOut: true };
      }
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }

  async function discoverFlashModel() {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      let listResp;
      try {
        listResp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}`, { signal: controller.signal });
      } finally {
        clearTimeout(timer);
      }
      if (!listResp.ok) return null;
      const listData = await listResp.json();
      const models = Array.isArray(listData.models) ? listData.models : [];
      const usable = models.filter(m =>
        Array.isArray(m.supportedGenerationMethods) &&
        m.supportedGenerationMethods.includes('generateContent') &&
        typeof m.name === 'string' &&
        !/(tts|image|audio|embedding|veo|imagen|robotics)/i.test(m.name)
      );
      const preferred =
        usable.find(m => /flash-lite/i.test(m.name)) ||
        usable.find(m => /flash/i.test(m.name)) ||
        usable.find(m => /gemini/i.test(m.name)) ||
        usable[0];
      return preferred ? preferred.name.replace(/^models\//, '') : null;
    } catch (_) {
      return null;
    }
  }

  try {
    const candidates = [
      process.env.GEMINI_MODEL,
      'gemini-2.5-flash-lite',
      'gemini-2.5-flash',
      'gemini-2.0-flash',
      'gemini-3.5-flash'
    ].filter(Boolean);

    let response = null;
    let usedModel = null;
    let lastErrorStatus = null;
    const tried = new Set();

    for (const candidate of candidates) {
      if (tried.has(candidate)) continue;
      tried.add(candidate);
      const attempt = await callModel(candidate, 9000);
      if (attempt.timedOut) {
        continue;
      }
      if (attempt.resp.ok) {
        response = attempt.resp;
        usedModel = attempt.modelName;
        break;
      }
      lastErrorStatus = attempt.resp.status;
      if (attempt.resp.status === 404 || attempt.resp.status === 503 || attempt.resp.status === 429) {
        response = attempt.resp;
        usedModel = attempt.modelName;
        continue;
      }
      response = attempt.resp;
      usedModel = attempt.modelName;
      break;
    }

    // Dynamic fallback: query available models and retry the best one not yet tried
    if ((!response || !response.ok) && (!lastErrorStatus || lastErrorStatus === 404 || lastErrorStatus === 503 || lastErrorStatus === 429)) {
      const discovered = await discoverFlashModel();
      if (discovered && !tried.has(discovered)) {
        const attempt = await callModel(discovered, 9000);
        if (!attempt.timedOut && attempt.resp) {
          response = attempt.resp;
          usedModel = attempt.modelName;
        }
      }
    }

    if (!response) {
      return res.status(502).json({
        configured: true,
        error: 'כל מודלי ה-Gemini הזמינים כרגע עמוסים או חרגו מזמן התגובה. נסה שוב בעוד כמה שניות או היעזר בנימוק המופת.'
      });
    }

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      return res.status(502).json({
        configured: true,
        error: `שגיאה בקריאה ל-Gemini API (${usedModel}, HTTP ${response.status}). בדוק את המפתח או נסה שוב.`,
        model: usedModel,
        detail: errText ? errText.slice(0, 200) : undefined
      });
    }

    const data = await response.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) {
      return res.status(502).json({
        configured: true,
        error: 'לא התקבלה תשובה תקינה מהמודל. ניתן להיעזר בנימוק המופת.'
      });
    }

    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch (_) {
      const jsonMatch = rawText.match(/\{[\s\S]*\}/);
      if (!jsonMatch) {
        return res.status(502).json({
          configured: true,
          error: 'תשובת ה-AI לא הייתה בפורמט JSON תקין.'
        });
      }
      parsed = JSON.parse(jsonMatch[0]);
    }

    const scoreNum = Math.round(Number(parsed.score));
    const result = {
      score: Number.isFinite(scoreNum) ? Math.max(0, Math.min(100, scoreNum)) : 0,
      usedTerm: Boolean(parsed.usedTerm),
      missing: Array.isArray(parsed.missing)
        ? parsed.missing.map(item => String(item).trim()).filter(Boolean).slice(0, 6)
        : [],
      feedback: String(parsed.feedback || '').trim()
    };

    return res.status(200).json(result);
  } catch (err) {
    return res.status(502).json({
      configured: true,
      error: 'תקלה זמנית בחיבור לשרת ה-AI. ניתן להמשיך עם נימוק המופת והבדיקה העצמית.'
    });
  }
};
