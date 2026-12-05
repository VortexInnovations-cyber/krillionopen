import { TIERS, PREVIEW_MS, etDate, resetAt, matchAnswer } from './rules.mjs';

const DAY_ZERO = Date.parse('2026-11-27T00:00:00Z');
const clone = value => JSON.parse(JSON.stringify(value));

export function createStaticApi({ read, write }) {
  let todayPromise;
  let reviewPromise;

  async function sample(path) {
    const response = await fetch(new URL(path, import.meta.url), { cache: 'no-store' });
    if (!response.ok) throw new Error('The sample game data could not be loaded.');
    return response.json();
  }

  async function todayData() {
    todayPromise ||= sample('./api/today.html');
    const source = await todayPromise;
    const date = etDate();
    const dayNumber = 135 + Math.round((Date.parse(date + 'T00:00:00Z') - DAY_ZERO) / 86400000);
    return { ...source, date, dayNumber, resetsAt: resetAt(date), sample: true, source: 'OpenKrillion sample bank' };
  }

  async function reviewData() {
    reviewPromise ||= sample('./api/review.html');
    return reviewPromise;
  }

  const save = state => {
    write('ok:static-run:' + state.runId, state);
    return clone(state);
  };

  const load = runId => {
    const state = read('ok:static-run:' + runId, null);
    if (!state) throw new Error('This local dive could not be found. Start a new dive.');
    return state;
  };

  return async function staticApi(path, data) {
    const [endpoint, query = ''] = path.split('?');
    const params = new URLSearchParams(query);

    if (endpoint === 'today') return todayData();
    if (endpoint === 'review') return reviewData();

    if (endpoint === 'start') {
      const today = await todayData();
      const practice = !!data?.practice;
      const dailyKey = 'ok:static-daily:' + today.date;
      const existingId = !practice ? read(dailyKey, null) : null;
      if (existingId) {
        try { return clone(load(existingId)); } catch { /* Start a fresh local dive. */ }
      }

      const runId = crypto.randomUUID();
      const bank = await reviewData();
      const prompts = today.prompts.map((prompt, index) => ({ ...prompt, answers: bank.prompts[index]?.answers || [] }));
      const state = {
        ...today,
        prompts,
        runId,
        mode: practice ? 'practice' : 'daily',
        round: 0,
        roundStart: Date.now() + PREVIEW_MS,
        pausedAt: null,
        serverNow: Date.now(),
        completed: false,
        results: [],
        score: 0
      };
      if (!practice) write(dailyKey, runId);
      return save(state);
    }

    if (endpoint === 'state') return clone(load(params.get('run') || ''));

    if (endpoint === 'pause') {
      const state = load(data?.runId);
      const now = Date.now();
      if (data.paused && state.pausedAt === null) state.pausedAt = now;
      if (!data.paused && state.pausedAt !== null) {
        if (state.roundStart !== null) state.roundStart += now - state.pausedAt;
        state.pausedAt = null;
      }
      state.serverNow = now;
      return save(state);
    }

    if (endpoint === 'answer') {
      const state = load(data?.runId);
      const round = Number(data?.round);
      if (round !== state.round || state.completed) throw new Error('This round is no longer active. Please refresh your dive.');
      const previous = state.results.find(result => result.round === round);
      if (previous) return { alreadyScored: true, state: clone(state) };

      const raw = String(data?.answer || '').trim();
      const accepted = raw ? matchAnswer(raw, state.prompts[round]?.answers || []) : null;
      if (accepted && accepted.correction && data.previewCorrection && !data.confirm) {
        return { correction: accepted.answer };
      }
      if (!accepted && !data.timeout) {
        return { rejected: true, message: raw ? '“' + raw + '”: no echo. try again' : 'No answer yet. try again' };
      }

      const result = {
        round,
        rawAnswer: raw || null,
        answer: accepted?.answer || raw || null,
        tier: accepted?.tier || null,
        score: accepted?.score || 0,
        quip: accepted ? TIERS[accepted.tier]?.blurb : 'never made it onto the reef.'
      };
      state.results.push(result);
      state.score = state.results.reduce((sum, item) => sum + item.score, 0);
      state.roundStart = null;
      state.completed = round === state.prompts.length - 1;
      state.serverNow = Date.now();
      save(state);
      return { state: clone(state), result };
    }

    if (endpoint === 'next') {
      const state = load(data?.runId);
      if (!state.completed) {
        state.round = Math.min(state.round + 1, state.prompts.length - 1);
        state.roundStart = Date.now() + PREVIEW_MS;
        state.pausedAt = null;
        state.serverNow = Date.now();
      }
      return save(state);
    }

    if (endpoint === 'feedback') {
      const entries = read('ok:static-feedback', []);
      entries.push({ ...data, createdAt: Date.now() });
      write('ok:static-feedback', entries.slice(-100));
      return { savedLocally: true };
    }

    throw new Error('This feature is not available in the GitHub Pages demo.');
  };
}
