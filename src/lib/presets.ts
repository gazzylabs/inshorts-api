import type { Filters } from './filters.js'

/**
 * Named, reusable bundles of categories + filters. Any request parameter overrides the preset.
 *   /v1/news?preset=wealth
 *   /v1/news?preset=wealth&exclude_keywords=crypto
 */
export interface Preset {
  label: string
  description: string
  categories: string[]
  filters: Filters
  /** Topic groups (theme → keywords) for balancing a feed, e.g. the Telegram poster's per-theme daily cap. */
  themes?: Record<string, string[]>
}

const NOISE = ['entertainment', 'sports', 'cricket', 'crime', 'celebrities', 'fashion', 'hatke', 'travel', 'lifestyle', 'feel_good_stories']

export const WEALTH_KEYWORDS = [
  // markets & investing
  'invest', 'investor', 'investing', 'investment', 'wealth', 'stock', 'share', 'shareholder', 'equity', 'equities', 'market',
  'sensex', 'nifty', 'nse', 'bse', 'sebi', 'ipo', 'listing', 'mutual fund', 'sip', 'etf', 'index fund', 'portfolio', 'dividend',
  'buyback', 'valuation', 'market cap', 'mcap', 'smallcap', 'midcap', 'largecap', 'bond', 'yield', 'fii', 'fpi', 'dii',
  'nasdaq', 'dow jones', 's&p 500', 'bull', 'bear', 'rally', 'crash',
  // money, rates & macro
  'rbi', 'repo rate', 'interest rate', 'rate cut', 'rate hike', 'inflation', 'gdp', 'economy', 'recession', 'fed', 'rupee',
  'forex', 'budget', 'fiscal', 'tariff',
  // personal finance
  'tax', 'taxpayer', 'gst', 'itr', 'income tax', 'salary', 'savings', 'fixed deposit', 'ppf', 'nps', 'epf', 'pension',
  'retirement', 'insurance', 'loan', 'emi', 'credit card', 'credit score', 'home loan', 'upi', 'personal finance',
  // assets
  'gold', 'silver', 'commodity', 'commodities', 'crude', 'real estate', 'property', 'housing', 'crypto', 'cryptocurrency', 'bitcoin',
  // business outcomes
  'profit', 'revenue', 'earnings', 'quarterly', 'q1', 'q2', 'q3', 'q4', 'fy26', 'fy27', 'funding', 'raise', 'raised', 'unicorn',
  'acquisition', 'acquire', 'merger', 'billionaire', 'net worth', 'richest', 'lakh crore', 'trillion', 'fund', 'bank', 'banking',
  'nbfc', 'fintech', 'lender', 'deposit',
]

/** Daily market-tick stories: useful for investors, noise for a business-and-ideas feed. */
export const MARKET_TICK = ['sensex', 'nifty', 'mcap', 'market cap', 'share price', 'shares', 'stock price', 'stocks', 'smallcap', 'midcap', 'fii', 'fpi', 'dii']
/** Grim or tabloid stories that slip into business/tech sections. */
export const GRIM = ['killed', 'dead', 'death', 'dies', 'died', 'murder', 'suicide', 'rape', 'arrested', 'accident', 'attack']

/** Scams, crime, enforcement and mishaps: news about money, but not useful for building wealth. */
export const INCIDENTS = [
  'fraud', 'fraudster', 'fraudulent', 'scam', 'scammer', 'scammed', 'cyber fraud', 'cybercrime', 'phishing', 'ponzi', 'duped', 'cheating', 'cheated',
  'money laundering', 'laundering', 'arrest', 'arrested', 'police', 'raid', 'searches', 'probe', 'probing', 'chargesheet', 'fir', 'bail', 'jail', 'custody',
  'cbi', 'ed', 'enforcement directorate', 'look out circular', 'absconding', 'fugitive', 'theft', 'stolen', 'robbery', 'hack', 'hacked', 'breach',
  'outage', 'glitch', 'fake', 'counterfeit', 'penalty', 'penalised', 'fined', 'violation',
]
/** Day-to-day market noise (not long-term insight). */
export const DAILY_TICKS = ['sensex', 'nifty', 'intraday', 'closing bell', 'opening bell', 'top gainers', 'top losers', 'stocks to watch', 'stocks to buy', 'target price', 'buy or sell']

export const PRESETS: Record<string, Preset> = {
  'wealth-building': {
    label: 'Wealth building',
    description:
      'Personal finance & wealth building: saving, budgeting, money habits, financial literacy, long-term investing, India finance, wealth management, plus startups, entrepreneurship, business building, opportunities and valuations. No scams, crime, enforcement news, daily market ticks, politics or entertainment.',
    categories: ['finance', 'banking', 'personal_finance', 'business', 'startup'],
    filters: {
      exclude: [...NOISE, 'politics'],
      keywords: [
        // personal finance, saving & budgeting
        'personal finance', 'savings', 'saving', 'save money', 'budget', 'budgeting', 'emergency fund', 'expenses', 'salary', 'income',
        'tax', 'income tax', 'tax saving', 'itr', 'gst', 'ppf', 'nps', 'epf', 'pension', 'retirement', 'retire', 'fixed deposit', 'fd rate',
        'interest rate', 'repo rate', 'rate cut', 'rate hike', 'inflation', 'home loan', 'loan', 'emi', 'credit card', 'credit score', 'cibil',
        'insurance', 'term insurance', 'health insurance', 'financial literacy', 'financial planning', 'money management', 'financial advisor',
        // long-term investing
        'invest', 'investing', 'investment', 'investor', 'mutual fund', 'sip', 'index fund', 'etf', 'portfolio', 'asset allocation',
        'diversification', 'compounding', 'long-term', 'long term', 'returns', 'dividend', 'equity', 'equities', 'bond', 'gold', 'real estate', 'sebi', 'ipo',
        // wealth
        'wealth', 'wealth management', 'wealth creation', 'net worth', 'billionaire', 'richest', 'family office', 'hni',
        // business, India finance, startups & valuations
        'valuation', 'valued', 'unicorn', 'funding', 'raises', 'raised', 'series a', 'series b', 'series c', 'seed round', 'startup', 'founder',
        'acquisition', 'acquires', 'merger', 'listing', 'revenue', 'profit', 'earnings', 'quarterly results', 'economy', 'gdp', 'rbi', 'fiscal',
        // entrepreneurship, business building & opportunities
        'entrepreneur', 'entrepreneurs', 'entrepreneurship', 'small business', 'msme', 'side hustle', 'franchise', 'business idea', 'business model',
        'bootstrapped', 'bootstrap', 'd2c', 'brand', 'exports', 'opportunity', 'opportunities', 'market size', 'expansion', 'expands', 'turnover',
        'profitability', 'profitable', 'incubator', 'accelerator', 'angel investor', 'angel investors', 'venture capital', 'vc', 'pitch', 'shark tank',
        'startup india', 'co-founder', 'cofounder', 'founded', 'scale up', 'growth', 'new business', 'business', 'arr', 'customers', 'self-made',
        // how headlines abbreviate them
        'mf', 'fd', 'epfo', 'pf', 'sif', 'amc', 'nbfc', 'fintech', 'interest', 'post office', 'small savings', 'senior citizen', 'insurer',
        'fund manager', 'fund house', 'vc fund', 'inflows', 'outflows', 'bonds',
      ],
      minRelevance: 6,
      excludeKeywords: [...INCIDENTS, ...DAILY_TICKS, ...GRIM, 'rahul gandhi', 'felicitates', 'backlash', 'scandal', 'controversy', 'slams', 'criticises'],
      dedupe: true,
    },
    themes: {
      'personal-finance': [
        'personal finance', 'savings', 'saving', 'save money', 'budget', 'budgeting', 'emergency fund', 'expenses', 'salary', 'income tax', 'tax saving', 'itr',
        'tax', 'ppf', 'nps', 'epf', 'epfo', 'pf', 'pension', 'retirement', 'retire', 'fixed deposit', 'fd', 'fd rate', 'post office', 'small savings',
        'senior citizen', 'home loan', 'loan', 'emi', 'credit card', 'credit score', 'cibil', 'insurance', 'term insurance', 'health insurance',
        'financial literacy', 'financial planning', 'money management', 'financial advisor',
      ],
      investing: [
        'invest', 'investing', 'investment', 'mutual fund', 'mf', 'sip', 'index fund', 'etf', 'portfolio', 'asset allocation', 'diversification',
        'equity', 'equities', 'bond', 'bonds', 'gold', 'silver', 'real estate', 'returns', 'dividend', 'fund manager', 'fund house', 'amc', 'sif', 'inflows', 'outflows',
      ],
      'india-finance': ['rbi', 'repo rate', 'interest rate', 'rate cut', 'rate hike', 'inflation', 'gdp', 'economy', 'fiscal', 'sebi', 'nbfc', 'bank', 'banks', 'banking', 'gst', 'rupee', 'fed'],
      startups: [
        'startup', 'startups', 'funding', 'raises', 'raised', 'series a', 'series b', 'series c', 'seed round', 'valuation', 'valued', 'unicorn', 'ipo', 'listing',
        'vc', 'vc fund', 'venture capital', 'angel investor', 'fintech', 'incubator', 'accelerator', 'shark tank', 'startup india', 'arr',
      ],
      'business-building': [
        'entrepreneur', 'entrepreneurs', 'entrepreneurship', 'small business', 'msme', 'side hustle', 'franchise', 'business idea', 'business model', 'bootstrapped',
        'founder', 'co-founder', 'cofounder', 'founded', 'd2c', 'brand', 'expansion', 'expands', 'revenue', 'profit', 'profitability', 'earnings', 'turnover',
        'acquisition', 'acquires', 'merger', 'exports', 'opportunity', 'opportunities', 'market size', 'customers', 'new business', 'scale up',
      ],
      wealth: ['wealth', 'wealth management', 'wealth creation', 'net worth', 'billionaire', 'richest', 'family office', 'hni', 'self-made', 'compounding', 'long-term', 'long term', 'crorepati'],
    },
  },
  ideas: {
    label: 'Business, ideas & curiosity',
    description: 'How companies, founders and technology work: business moves, startups, AI, science and explainers. Leaves out daily stock-market ticks, politics, entertainment, sports and crime.',
    categories: ['business', 'startup', 'technology', 'science', 'explainers'],
    filters: {
      exclude: ['politics', 'entertainment', 'sports', 'cricket', 'crime', 'celebrities', 'fashion', 'hatke'],
      excludeKeywords: [...MARKET_TICK, ...GRIM],
      dedupe: true,
    },
  },
  'business-wealth': {
    label: 'Business & wealth',
    description: 'How businesses make and move money: earnings, funding, IPOs, deals, valuations, billionaires and big company moves. No personal-finance how-tos, politics, entertainment or sports.',
    categories: ['business', 'startup'],
    filters: {
      exclude: NOISE,
      keywords: [
        'company', 'companies', 'firm', 'business', 'ceo', 'founder', 'cofounder', 'startup', 'unicorn', 'conglomerate',
        'profit', 'loss', 'revenue', 'earnings', 'quarterly', 'results', 'margin', 'valuation', 'valued', 'market cap', 'mcap',
        'ipo', 'listing', 'listed', 'shares', 'stake', 'shareholder', 'investor', 'investors', 'investment', 'invest', 'funding', 'raise', 'raises', 'raised',
        'series a', 'series b', 'series c', 'seed', 'venture', 'acquisition', 'acquire', 'acquires', 'merger', 'deal', 'buyout', 'buyback', 'dividend',
        'billionaire', 'net worth', 'richest', 'wealth', 'crore', 'lakh crore', 'billion', 'trillion', 'expansion', 'layoffs', 'job cuts', 'brand', 'exports', 'plant', 'factory',
      ],
      excludeKeywords: [...MARKET_TICK, 'mutual fund', 'mutual funds', 'mf', 'sip', 'sips', 'etf', 'etfs', 'ulip', 'fund inflows', 'gold price', 'gold prices', 'silver', 'post office', 'brokerages', 'itr', 'income tax return', 'emi', 'home loan', 'personal loan', 'credit card', 'credit score', 'insurance policy', 'fixed deposit', 'ppf', 'nps', 'epf', 'pension', 'savings account', ...GRIM],
      dedupe: true,
    },
  },
  wealth: {
    label: 'Wealth creation',
    description: 'Markets, investing, personal finance, economy and money-moving business news. No politics/entertainment/sports noise.',
    categories: ['finance', 'banking', 'personal_finance', 'business', 'startup'],
    filters: { exclude: NOISE, keywords: WEALTH_KEYWORDS, dedupe: true },
  },
  markets: {
    label: 'Stock markets',
    description: 'Indian & global stock market moves, IPOs, results and macro.',
    categories: ['finance', 'business', 'world'],
    filters: {
      exclude: NOISE,
      keywords: ['sensex', 'nifty', 'stock', 'share', 'market', 'ipo', 'listing', 'sebi', 'nse', 'bse', 'fii', 'fpi', 'nasdaq', 'dow', 'earnings', 'quarter', 'results', 'rbi', 'fed', 'rate cut', 'inflation', 'rupee', 'gold', 'crude', 'mcap', 'market cap'],
      dedupe: true,
    },
  },
  'personal-finance': {
    label: 'Personal finance',
    description: 'Tax, savings, loans, insurance, mutual funds, gold and rates that affect your wallet.',
    categories: ['personal_finance', 'finance', 'banking', 'business', 'national'],
    filters: {
      exclude: NOISE,
      keywords: ['tax', 'gst', 'itr', 'salary', 'savings', 'fd', 'fixed deposit', 'ppf', 'nps', 'epf', 'pension', 'retire', 'insurance', 'loan', 'emi', 'credit card', 'credit score', 'upi', 'mutual fund', 'sip', 'gold', 'silver', 'repo', 'interest rate', 'rate cut', 'inflation', 'property', 'home loan', 'bank'],
      dedupe: true,
    },
  },
  startups: {
    label: 'Startups & funding',
    description: 'Funding rounds, unicorns, IPOs, acquisitions and founders.',
    categories: ['startup', 'business', 'technology'],
    filters: {
      exclude: ['politics', 'entertainment', 'sports', 'crime'],
      keywords: ['startup', 'funding', 'raises', 'raised', 'series a', 'series b', 'series c', 'seed', 'unicorn', 'valuation', 'ipo', 'acquisition', 'acquire', 'founder', 'investor', 'venture', 'vc'],
      dedupe: true,
    },
  },
  tech: {
    label: 'Technology',
    description: 'Tech, AI, gadgets and science.',
    categories: ['technology', 'science'],
    filters: { exclude: ['politics', 'entertainment', 'sports'], dedupe: true },
  },
  'health-wellness': {
    label: 'Health, wellness & human discovery',
    description:
      'Health, good health discoveries, and health trends: actionable habits, nutrition, fitness, sleep, longevity, mental clarity, and surprising studies about the human body. Excludes policy/schemes, outbreaks, routine hospital case reports, wildlife, and unrelated tech.',
    categories: ['health', 'science', 'technology'],
    filters: {
      exclude: ['politics', 'entertainment', 'sports', 'cricket', 'crime', 'celebrities', 'fashion', 'hatke', 'travel'],
      keywords: [
        // core health, habits, wellness & trends
        'health', 'healthspan', 'wellness', 'fitness', 'exercise', 'workout', 'muscle', 'joint', 'knee', 'spine', 'back pain',
        'arthritis', 'cartilage', 'posture', 'cardio', 'strength', 'strength training', 'mobility', 'recovery', 'fatigue',
        'sleep', 'deep sleep', 'wake up', 'insomnia', 'circadian', 'hydration', 'metabolism', 'hormone', 'ovulation', 'fertility',
        'conceive', 'vitamin', 'vitamin b12', 'iron deficiency', 'protein', 'diet', 'healthy diet', 'dietary', 'dietician', 'dietitian',
        'nutrition', 'vegetable', 'cooking tips', 'indian kitchen', 'spice', 'fiber', 'gut', 'microbiome', 'probiotic', 'fasting',
        'crash diet', 'calorie', 'sugar', 'blood sugar', 'glucose', 'ultra-processed', 'upf', 'upfs', 'junk food', 'obesity',
        'weight loss', 'habit', 'winter habit', 'daily target', 'alcohol', 'drinker', 'light drinker', 'tea vs coffee',
        'yoga', 'yoga pose', 'asana', 'mudra', 'meditation', 'calmness', 'focus', 'mental peace', 'mental wellbeing',
        'screen time', 'using screens', 'using smartphones', 'tech neck', 'eating disorder', 'stiffness', 'heel pain', 'plantar fasciitis',
        'skin barrier', 'glass skin', 'laser treatment', 'thirst', 'rehydration',
        // human biology, discoveries & studies
        'human body', 'human heart', 'brain', 'brain age', 'memory', 'cognitive', 'cognition', 'alzheimer', 'dementia',
        'neurologist', 'neuroscience', 'neuron', 'nerve', 'sciatic', 'heart', 'heart health', 'heart attack', 'heart disease',
        'atrial fibrillation', 'cardiac', 'cardiovascular', 'blood pressure', 'bp', 'cholesterol', 'stroke', 'diabetes', 'insulin',
        'insulin resistance', 'insulin sensitivity', 'cancer', 'ovarian cancer', 'breast cancer', 'prostate cancer', 'tumor', 'tumour',
        'immune', 'immunity', 'inflammation', 'longevity', 'live longer', 'life expectancy', 'expected to live', 'aging', 'ageing',
        'biological ageing', 'lifespan', 'death rate', 'mortality', 'cell', 'stem cell', 'dna', 'gene', 'genetic', 'kidney', 'liver',
        'lung', 'thyroid', 'anaemia', 'anemia', 'bleeding gums', 'heartburn', 'gerd', 'winter cough', 'rhabdomyolysis', 'symptom',
        'warning signs', 'risk factor', 'risk factors', 'silent risk', 'mental health', 'stress', 'anxiety', 'depression', 'feel sad', 'holiday blues',
        'cortisol', 'burnout', 'mindfulness', 'discover', 'discovery', 'study finds', 'risk of death', 'third thumb', 'glp-1',
        // health innovation (excluding routine hospital PR & non-human computing)
        'clinical trial', 'wearable', 'smartwatch', 'biomarker', 'biosensor', 'diagnostic', 'implant', 'implanted',
        'medical implant', 'medical device', 'edible battery', 'b-noodle', 'biotech', 'biomedical', 'therapy', 'facial feature', 'skin tone', 'spot heart attack',
        'multiple cancers', 'blood test to screen', 'bathroom viruses', 'air pollution',
      ],
      minRelevance: 3,
      excludeKeywords: [
        ...GRIM.filter((w) => w !== 'death' && w !== 'attack'),
        // outbreaks, surveillance & public-health scares
        'outbreak', 'death toll', 'quarantined', 'bird flu', 'nipah', 'covid', 'covid-19', 'measles', 'monkey fever',
        'ebola', 'mers', 'dengue', 'malaria', 'leprosy', 'diagnosed with', 'immunisation', 'immunization', 'seasonal pattern',
        'culling', 'hippo',
        // policy, politics, schemes, laws, conferences & budgets
        'bill', 'rajya sabha', 'lok sabha', 'parliament', 'supreme court', 'high court', 'judgment', 'judgement',
        'executive order', 'trump', 'pm modi', 'centre launches', 'ministry explains', 'minister', 'election', 'tariff',
        'sensex', 'nifty', 'stock', 'ipo', 'valuation', 'insurance', 'health cover', 'ayushman bharat', 'niti aayog',
        'card rewards', 'airfare', 'credit card', 'cash reserve', 'banking', 'cybersecurity', 'opd visits', 'consultations',
        'jan aushadhi', 'construction workers', 'yojana', 'summit', 'conclave', 'to host', 'notifies', 'grants',
        'govt approves', 'medical colleges', 'aiims conduct', 'centre of excellence', 'odisha plans', 'medical devices park',
        'brings together', 'ltsicon', 'aroicon', 'disability id', 'disability welfare', 'livelihoods', 'ayush sector',
        'food aid', 'snap', 'bis', 'safety norms', 'legally buy', 'lifetime ban', 'public service', 'fssai', 'asci',
        'cracks down', 'money laundering', 'drug bust', 'trafficking', 'challans', 'out-of-pocket', 'duty-free',
        // routine hospital case reports, corporate PR, controversies & off-topic items
        'recovers from', 'recovers after', 'undergoes', 'underwent', 'masterclass', 'firecracker', 'detected in',
        'replace failing', 'replaces failing', 'organ donation', 'doctors remove', 'doctors treat', 'regains mobility',
        'expansion across', 'brain-inspired computing', 'crop varieties', 'blood in stool', 'piles', 'five yamas',
        'rameshwaram cafe', 'sparks debate', 'plank challenge', 'breast implants', 'fetal skeleton', 'public toilets',
        'fairness cream', 'face creams', 'mercury', 'tannery', 'find your passion',
        // wildlife, space & unrelated science
        'bear', 'bears', 'zoo', 'wildlife', 'dachigam', 'sanctuary', 'tiger', 'elephant', 'paddlefish', 'mithun bulls',
        'zebrafish', 'christmas plant', 'mistletoe', 'christmas tree', 'snow angel', 'hubble', 'nasa', 'apollo', 'isro', 'gaganyaan', 'astronaut', 'zero gravity', 'nuclear',
        'drdo', 'underwater vehicle', 'google earth', 'satellite imagery', 'wedding film', 'mannequin', 'combing',
        'outage', 'glitch', 'scam', 'fraud', 'ponzi', 'raid', 'police', 'chargesheet', 'fir', 'bail', 'jail',
      ],
      hasImage: true,
      dedupe: true,
    },
    themes: {
      'human-discovery': [
        'discover', 'discovery', 'human heart', 'brain', 'brain age', 'memory', 'sleep', 'deep sleep', 'wake up', 'gut',
        'microbiome', 'dna', 'gene', 'heart', 'heart health', 'atrial fibrillation', 'stroke', 'cancer', 'diabetes', 'alzheimer',
        'kidney', 'longevity', 'live longer', 'life expectancy', 'expected to live', 'aging', 'biological ageing', 'lifespan',
        'death rate', 'mortality', 'study finds', 'thirst', 'third thumb', 'air pollution', 'bathroom viruses',
      ],
      'wellness-innovation': [
        'implant', 'implanted', 'edible', 'b-noodle', 'biotech', 'biomedical', 'wearable', 'smartwatch', 'biosensor',
        'biomarker', 'diagnostic', 'clinical trial', 'therapy', 'risk of death', 'facial feature', 'spot heart attack',
        'ai tool', 'multiple cancers', 'blood test to screen', 'glp-1', 'laser treatment',
      ],
      'health-fitness': [
        'fitness', 'exercise', 'workout', 'muscle', 'joint', 'knee', 'spine', 'back pain', 'arthritis', 'cartilage',
        'posture', 'cardio', 'strength', 'strength training', 'mobility', 'recovery', 'fatigue', 'sciatic', 'blood pressure',
        'thyroid', 'anaemia', 'anemia', 'healthspan', 'yoga', 'yoga pose', 'asana', 'stiffness', 'heel pain',
        'plantar fasciitis', 'tech neck', 'rhabdomyolysis', 'winter cough', 'heartburn', 'gerd',
      ],
      'nutrition-mind': [
        'nutrition', 'diet', 'healthy diet', 'dietary', 'dietician', 'dietitian', 'vitamin', 'vitamin b12', 'iron deficiency',
        'protein', 'vegetable', 'cooking tips', 'indian kitchen', 'spice', 'fiber', 'probiotic', 'fasting', 'crash diet',
        'calorie', 'sugar', 'blood sugar', 'glucose', 'ultra-processed', 'upf', 'upfs', 'junk food', 'obesity', 'weight loss',
        'metabolism', 'tea vs coffee', 'mental health', 'stress', 'anxiety', 'depression', 'feel sad', 'mudra', 'meditation',
        'calmness', 'focus', 'cognition', 'mental peace', 'mental wellbeing', 'mindfulness', 'screen time', 'using screens',
        'using smartphones', 'eating disorder', 'fertility', 'ovulation', 'conceive', 'skin barrier', 'glass skin',
      ],
    },
  },
}

export function listPresets() {
  return Object.entries(PRESETS).map(([slug, p]) => ({
    slug,
    label: p.label,
    description: p.description,
    categories: p.categories,
    filters: p.filters,
  }))
}
