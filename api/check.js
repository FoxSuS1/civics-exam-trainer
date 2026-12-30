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
    'אתה מורה בכיר והוגן לאזרחות בישראל שבודק נימוקים קצרים לבחינה באזרחות.',
    'כלל מפתח מהבחינה: בהגדרת מושג אסור להשתמש במושג עצמו (או בנגזרת ישירה שלו כשם המושג), ויש להשתמש רק במונחים מתחום האזרחות.',
    'שים לב להבחין בין שימוש אסור במושג המוגדר לבין פעלים לגיטימיים בעברית (למשל "מסמלים" אינו נחשב כהפרה של המושג "סמלים").',
    'כללי הערכה הוגנת (חשוב מאוד!):',
    '- קבל ניסוחים שקולים ומילים נרדפות בעברית במלואם, ואל תוריד נקודות על כך שהתלמיד לא השתמש במילה המדויקת מנימוק המופת. למשל: "מתחת לאדמה" = תת-הקרקע, "האוויר" = מרחב אווירי, "הים" = מים טריטוריאליים, "מדינות אחרות" = גורם זר.',
    '- ב-missing ציין אך ורק רעיונות או מרכיבים שבאמת חסרים מהתשובה, ולא מילה מדויקת שלא נאמרה.',
    '- אל תוריד ציון ל-70 כשהרעיון המלא קיים: אם הכול נכון וחסר רק פרט קטן אחד (למשל "החופים"), תן ציון של 85–90 וציין את הפרט בעדינות ובאופן מעודד.',
    'התבסס אך ורק על השאלה, התשובה הנכונה ונימוק המופת שסופקו. אל תמציא עובדות חיצוניות.',
    'החזר אך ורק JSON תקין בעברית לפי הסכמה המבוקשת, עם משוב תמציתי, הוגן ובונה של 2–3 משפטים והצעה לניסוח מתוקן.'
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
    'הערך את איכות הנימוק בצורה הוגנת (התמקד בהבנת הרעיון ובמהות, קבל מילים נרדפות וניסוחים שקולים בעברית במלואם, ואל תוריד ניקוד על ניסוח שונה מנימוק המופת).',
    'החזר JSON בלבד עם השדות:',
    '- score: מספר שלם בין 0 ל-100 (אם הרעיון המלא קיים וחסר רק פרט קטן אחד, תן 85–90 ולא 70)',
    '- usedTerm: boolean (true רק אם התלמיד ממש השתמש במושג עצמו בתוך ההגדרה בניגוד לכלל)',
    '- missing: מערך של מחרוזות קצרות המציינות רק רעיונות/מרכיבים שבאמת חסרים מהנימוק (לא מילה מדויקת שלא נאמרה; מערך ריק אם כל הרעיון קיים)',
    '- feedback: מחרוזת תמציתית, הוגנת ובונה של 2–3 משפטים בעברית (במידת הצורך ציין בעדינות את הפרט הקטן שחסר) כולל הצעה לניסוח מתוקן קצר לבחינה'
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
    const baseCandidates = [
      process.env.GEMINI_MODEL,
      'gemini-2.5-flash-lite',
      'gemini-2.5-flash',
      'gemini-2.0-flash',
      'gemini-3.5-flash'
    ].filter(Boolean);

    // Deduplicate
    const candidates = [...new Set(baseCandidates)];

    async function tryOne(modelName, timeoutMs) {
      const attempt = await callModel(modelName, timeoutMs);
      if (attempt.timedOut || !attempt.resp) {
        throw { status: 504, modelName: attempt.modelName };
      }
      if (!attempt.resp.ok) {
        const errText = await attempt.resp.text().catch(() => '');
        throw { status: attempt.resp.status, modelName: attempt.modelName, detail: errText };
      }
      return attempt;
    }

    let winner = null;
    let lastErr = null;

    // Round 1: Race the top 3 fast models in parallel — first HTTP 200 wins instantly!
    const round1 = candidates.slice(0, 3);
    try {
      winner = await Promise.any(round1.map(m => tryOne(m, 9000)));
    } catch (aggErr) {
      if (aggErr && Array.isArray(aggErr.errors)) {
        lastErr = aggErr.errors.find(e => e && e.status === 503) || aggErr.errors[0];
      }
    }

    // Round 2: If all 3 failed (503/404/timeout), try remaining candidates + discovered models in parallel
    if (!winner) {
      const extra = candidates.slice(3);
      const discovered = await discoverFlashModel();
      if (discovered && !candidates.includes(discovered)) {
        extra.push(discovered);
      }
      if (extra.length > 0) {
        try {
          winner = await Promise.any(extra.map(m => tryOne(m, 9000)));
        } catch (aggErr2) {
          if (aggErr2 && Array.isArray(aggErr2.errors)) {
            lastErr = aggErr2.errors.find(e => e && e.status === 503) || lastErr || aggErr2.errors[0];
          }
        }
      }
    }

    if (!winner) {
      const st = lastErr && lastErr.status ? lastErr.status : 503;
      const mn = lastErr && lastErr.modelName ? lastErr.modelName : 'unknown';
      const isOverload = st === 503 || st === 429 || st === 504;
      return res.status(502).json({
        configured: true,
        error: isOverload
          ? 'עומס זמני בשרתי Google Gemini (Free tier). המפתח שלך תקין — לחץ שוב בעוד כמה שניות או היעזר בנימוק המופת שלמטה.'
          : `שגיאה בקריאה ל-Gemini API (${mn}, HTTP ${st}). נסה שוב או בדוק את המפתח.`,
        model: mn
      });
    }

    const response = winner.resp;
    const usedModel = winner.modelName;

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
