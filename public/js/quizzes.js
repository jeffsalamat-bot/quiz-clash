/* Quiz storage: localStorage persistence + export/import + starter quizzes */
(function () {
  'use strict';

  const STORAGE_KEY = 'quizclash.quizzes.v1';
  const TIME_LIMITS = [10, 15, 20, 30, 45, 60];

  const STARTER_QUIZZES = [
    {
      id: 'starter-birthday-bash',
      title: 'Birthday Bash Trivia',
      starter: true,
      background: { type: 'preset', id: 'confetti-fiesta' },
      questions: [
        { type: 'mc', text: 'What is the tradition of blowing out candles on a birthday cake believed to have started with?', options: ['Ancient Greeks honoring Artemis', 'Roman soldiers', 'Medieval bakers', 'Victorian parties'], correctIndex: 0, timeLimit: 20, pointsMode: 'standard' },
        { type: 'tf', text: 'The song "Happy Birthday to You" was originally called "Good Morning to All".', options: ['True', 'False'], correctIndex: 0, timeLimit: 15, pointsMode: 'standard' },
        { type: 'mc', text: 'Which country is famous for the birthday tradition of pulling the birthday person\'s earlobes?', options: ['Denmark', 'Brazil', 'Canada', 'Japan'], correctIndex: 0, timeLimit: 20, pointsMode: 'standard' },
        { type: 'mc', text: 'How many months are there in a year?', options: ['10', '11', '12', '13'], correctIndex: 2, timeLimit: 10, pointsMode: 'standard' },
        { type: 'tf', text: 'A leap year birthday (February 29) happens only once every 4 years.', options: ['True', 'False'], correctIndex: 0, timeLimit: 15, pointsMode: 'standard' },
        { type: 'mc', text: 'Which of these is a traditional birthday party game?', options: ['Pin the tail on the donkey', 'Musical chairs', 'Pass the parcel', 'All of these'], correctIndex: 3, timeLimit: 20, pointsMode: 'double' },
        { type: 'mc', text: 'What gas makes balloons float?', options: ['Oxygen', 'Helium', 'Nitrogen', 'Carbon dioxide'], correctIndex: 1, timeLimit: 20, pointsMode: 'standard' },
        { type: 'tf', text: 'The largest birthday cake ever made weighed more than a car.', options: ['True', 'False'], correctIndex: 0, timeLimit: 15, pointsMode: 'double' },
      ],
    },
    {
      id: 'starter-party-icebreaker',
      title: 'Party Icebreaker',
      starter: true,
      background: { type: 'preset', id: 'neon-arcade' },
      questions: [
        { type: 'mc', text: 'Which party snack disappears first?', options: ['Chips & dip', 'Pizza', 'Cake', 'Veggie tray (nobody believes this)'], correctIndex: 1, timeLimit: 15, pointsMode: 'standard' },
        { type: 'tf', text: 'Pineapple belongs on pizza.', options: ['True', 'False'], correctIndex: 0, timeLimit: 15, pointsMode: 'standard' },
        { type: 'mc', text: 'Pick the best karaoke song for a party:', options: ['Bohemian Rhapsody', 'Dancing Queen', 'Don\'t Stop Believin\'', 'Any of them, if you\'re loud enough'], correctIndex: 3, timeLimit: 20, pointsMode: 'standard' },
        { type: 'mc', text: 'How many planets are in our solar system?', options: ['7', '8', '9', '10'], correctIndex: 1, timeLimit: 15, pointsMode: 'standard' },
        { type: 'tf', text: 'Octopuses have three hearts.', options: ['True', 'False'], correctIndex: 0, timeLimit: 15, pointsMode: 'standard' },
        { type: 'mc', text: 'Which animal is known as the "king of the jungle"?', options: ['Tiger', 'Elephant', 'Lion', 'Gorilla'], correctIndex: 2, timeLimit: 10, pointsMode: 'standard' },
        { type: 'tf', text: 'Bananas are berries, but strawberries are not.', options: ['True', 'False'], correctIndex: 0, timeLimit: 20, pointsMode: 'double' },
      ],
    },
  ];

  function uid() {
    return 'q-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function normalizeQuestion(q) {
    if (!q || typeof q !== 'object') return null;
    const type = q.type === 'tf' || q.type === 'truefalse' || q.type === 'true_false' ? 'tf' : 'mc';
    const text = typeof q.text === 'string' ? q.text : (typeof q.question === 'string' ? q.question : '');
    let options;
    if (type === 'tf') {
      options = ['True', 'False'];
    } else {
      options = Array.isArray(q.options) ? q.options.map((o) => (typeof o === 'string' ? o : (o && typeof o.text === 'string' ? o.text : String(o ?? '')))) : ['', ''];
      options = options.slice(0, 4);
      while (options.length < 2) options.push('');
    }
    let correctIndex = Number(q.correctIndex);
    if (!Number.isInteger(correctIndex) && Array.isArray(q.options)) {
      const idx = q.options.findIndex((o) => o && typeof o === 'object' && o.correct);
      if (idx >= 0) correctIndex = idx;
    }
    if (type === 'tf' && typeof q.correct === 'boolean') correctIndex = q.correct ? 0 : 1;
    if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex >= options.length) correctIndex = 0;
    const timeLimit = TIME_LIMITS.includes(Number(q.timeLimit)) ? Number(q.timeLimit) : 20;
    const pointsMode = q.pointsMode === 'double' || Number(q.points) === 2000 ? 'double' : 'standard';
    return { type, text, options, correctIndex, timeLimit, pointsMode, image: normalizeImage(q.image != null ? q.image : q.imageUrl) };
  }

  /** Optional per-question photo: '' (none), http(s) URL, or data:image/... data URL. Anything else is dropped. */
  function normalizeImage(src) {
    if (typeof src !== 'string') return '';
    const v = src.trim();
    if (!v) return '';
    if (/^https?:\/\/[^\s"'<>]+$/i.test(v) && v.length <= 2048) return v;
    if (/^data:image\/(png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(v) && v.length <= 600 * 1024) return v;
    return '';
  }

  function normalizeBackground(bg) {
    if (!bg || typeof bg !== 'object') return { type: 'preset', id: 'confetti-fiesta' };
    if (bg.type === 'preset' && typeof bg.id === 'string') return { type: 'preset', id: bg.id };
    if (bg.type === 'gradient' && typeof bg.color1 === 'string' && typeof bg.color2 === 'string') {
      return { type: 'gradient', color1: bg.color1, color2: bg.color2, angle: Number.isFinite(bg.angle) ? bg.angle : 135 };
    }
    if (bg.type === 'image' && typeof bg.src === 'string') return { type: 'image', src: bg.src };
    return { type: 'preset', id: 'confetti-fiesta' };
  }

  function normalizeQuiz(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const questions = Array.isArray(raw.questions) ? raw.questions.map(normalizeQuestion).filter(Boolean) : [];
    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : uid(),
      title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim().slice(0, 60) : 'Untitled Quiz',
      starter: !!raw.starter,
      background: normalizeBackground(raw.background),
      questions,
      updatedAt: Number(raw.updatedAt) || Date.now(),
    };
  }

  function load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        const seeded = STARTER_QUIZZES.map((q) => normalizeQuiz(clone(q)));
        save(seeded);
        return seeded;
      }
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) throw new Error('bad data');
      return parsed.map(normalizeQuiz).filter(Boolean);
    } catch (err) {
      console.warn('Could not load quizzes, restoring starters', err);
      const seeded = STARTER_QUIZZES.map((q) => normalizeQuiz(clone(q)));
      return seeded;
    }
  }

  let lastSaveError = null; // null | 'quota' | 'error'

  function isQuotaError(err) {
    return !!err && (err.name === 'QuotaExceededError' || err.name === 'NS_ERROR_DOM_QUOTA_REACHED' || err.code === 22 || err.code === 1014);
  }

  function save(quizzes) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(quizzes));
      lastSaveError = null;
      return true;
    } catch (err) {
      console.warn('Could not save quizzes', err);
      lastSaveError = isQuotaError(err) ? 'quota' : 'error';
      return false;
    }
  }

  function getLastSaveError() { return lastSaveError; }

  function newQuiz() {
    return normalizeQuiz({
      id: uid(),
      title: 'My New Quiz',
      background: { type: 'preset', id: 'confetti-fiesta' },
      questions: [newQuestion('mc')],
    });
  }

  function newQuestion(type) {
    if (type === 'tf') {
      return { type: 'tf', text: '', options: ['True', 'False'], correctIndex: 0, timeLimit: 20, pointsMode: 'standard', image: '' };
    }
    return { type: 'mc', text: '', options: ['', '', '', ''], correctIndex: 0, timeLimit: 20, pointsMode: 'standard', image: '' };
  }

  function validateForPlay(quiz) {
    const errors = [];
    if (!quiz.title || !quiz.title.trim()) errors.push('Give your quiz a title.');
    if (!quiz.questions.length) errors.push('Add at least one question.');
    quiz.questions.forEach((q, i) => {
      const n = i + 1;
      if (!q.text || !q.text.trim()) errors.push('Question ' + n + ' needs question text.');
      if (q.type === 'mc') {
        if (q.options.length < 2 || q.options.length > 4) errors.push('Question ' + n + ' must have 2 to 4 answers.');
        if (q.options.some((o) => !o || !o.trim())) errors.push('Question ' + n + ' has an empty answer.');
      }
      if (q.correctIndex < 0 || q.correctIndex >= q.options.length) errors.push('Question ' + n + ' needs a correct answer.');
    });
    return errors;
  }

  function exportPayload(quizzes) {
    return {
      app: 'quiz-clash',
      version: 1,
      exportedAt: new Date().toISOString(),
      quizzes: quizzes.map((q) => ({
        id: q.id, title: q.title, background: q.background, questions: q.questions,
      })),
    };
  }

  function parseImport(text) {
    let data;
    try {
      data = JSON.parse(text);
    } catch (err) {
      throw new Error('That file is not valid JSON.');
    }
    let list;
    if (Array.isArray(data)) list = data;
    else if (data && Array.isArray(data.quizzes)) list = data.quizzes;
    else if (data && Array.isArray(data.questions)) list = [data];
    else throw new Error('No quizzes found in that file.');
    const quizzes = list.map(normalizeQuiz).filter((q) => q && q.questions.length);
    if (!quizzes.length) throw new Error('No valid quizzes found in that file.');
    return quizzes;
  }

  function restoreStarters(quizzes) {
    const out = quizzes.slice();
    for (const s of STARTER_QUIZZES) {
      if (!out.some((q) => q.id === s.id)) out.push(normalizeQuiz(clone(s)));
    }
    return out;
  }

  window.QuizStore = {
    TIME_LIMITS, STARTER_QUIZZES, load, save, getLastSaveError, uid, clone, newQuiz, newQuestion,
    normalizeQuiz, normalizeImage, validateForPlay, exportPayload, parseImport, restoreStarters,
  };
})();
