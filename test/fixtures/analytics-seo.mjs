/** Invented search block in the shape a hub analytics answer may carry. Nothing here is a real business. */
export const LAST_RUN_AT = '2026-06-15T22:30:00.000Z';
export const NEXT_RUN_AT = '2026-06-29T22:30:00.000Z';
export const HIDDEN_EMAIL = 'hidden-buyer@example.invalid';
export const HIDDEN_NOTE = 'should-not-show-note';
export const NORWEGIAN_URL = 'https://blåbær.example.invalid/sjal-i-ås';

const keyword = (row) => ({
  google: { position: null, depth: 20, previousPosition: null, url: '', delta: null },
  aiOverview: { shown: null, cited: false, url: '' },
  chatgpt: null,
  googleAiMode: null,
  maps: { position: null },
  ...row,
});

export const SEO = {
  cadenceDays: 14,
  lastRunAt: LAST_RUN_AT,
  nextRunAt: NEXT_RUN_AT,
  locationLabel: 'Månevik',
  keywords: [
    keyword({
      keyword: 'håndstrikket genser',
      google: { position: 4, depth: 20, previousPosition: 2, url: 'https://example.invalid/genser', delta: -2 },
      aiOverview: { shown: true, cited: true, url: 'https://example.invalid/ai' },
      chatgpt: { mentioned: true, cited: false, url: 'https://example.invalid/chat' },
      googleAiMode: { mentioned: false, cited: false, url: '' },
      maps: { position: 2 },
    }),
    keyword({
      keyword: 'genser <img src=x onerror=alert(1)>',
      google: { position: null, depth: 20, previousPosition: null, url: 'javascript:alert(1)', delta: null },
      aiOverview: { shown: false, cited: false, url: 'javascript:alert(1)' },
      chatgpt: null,
      googleAiMode: null,
      maps: { position: null },
    }),
    keyword({
      keyword: 'sjal i ås',
      google: { position: 11, depth: 20, previousPosition: 14, url: '', delta: 3 },
      aiOverview: { shown: null, cited: false, url: '' },
      chatgpt: { mentioned: false, cited: true, url: 'https://example.invalid/cite' },
      googleAiMode: { mentioned: true, cited: true, url: 'https://example.invalid/mode' },
      maps: { position: null },
    }),
    keyword({
      keyword: 'tom treff',
      google: { position: 0, depth: 10, previousPosition: null, url: 'https://user:pass@example.invalid/hemmelig', delta: null },
      aiOverview: { shown: null, cited: false, url: '' },
      chatgpt: null,
      googleAiMode: null,
      maps: { position: null },
    }),
    keyword({
      keyword: 'fast plass',
      google: { position: 5, depth: 20, previousPosition: 5, url: '', delta: 0 },
      maps: { position: null },
    }),
    keyword({
      keyword: 'første gang',
      google: { position: 8, depth: 20, previousPosition: null, url: NORWEGIAN_URL, delta: null },
      maps: { position: null },
    }),
    keyword({
      keyword: 'falt ut',
      google: { position: null, depth: 20, previousPosition: 6, url: '', delta: null },
      maps: { position: null },
    }),
  ],
  reports: [
    {
      id: 'rep-new',
      kind: 'advanced',
      periodFrom: '2026-05-01',
      periodTo: '2026-05-31',
      createdAt: '2026-06-01T10:00:00.000Z',
      summary: ['Flere besøk på gensersiden.', '<script>alert(1)</script>'],
      keywords: [
        keyword({
          keyword: 'håndstrikket genser',
          google: { position: 4, depth: 20, previousPosition: 2, url: 'https://example.invalid/genser', delta: -2 },
          aiOverview: { shown: true, cited: true, url: 'https://example.invalid/ai' },
          chatgpt: { mentioned: true, cited: false, url: '' },
          googleAiMode: null,
          maps: { position: 2 },
        }),
      ],
      traffic: { visits: 40, pageviews: 90, bounceRate: 25, note: HIDDEN_NOTE, secretEmail: HIDDEN_EMAIL },
      commerce: { revenue: 1500, orders: 3, aov: 500, conversionRate: 12.5, customerEmail: HIDDEN_EMAIL },
    },
    {
      id: 'rep-old',
      kind: 'basic',
      periodFrom: '2026-04-01',
      periodTo: '2026-04-30',
      createdAt: '2026-05-01T10:00:00.000Z',
      summary: ['Stille måned.'],
      keywords: [],
      traffic: {},
      commerce: null,
    },
  ],
};
