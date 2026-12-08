#!/usr/bin/env node
/**
 * Builds the local E2E corpus under tests/corpus/ for the specs
 * tests/e2e/40-corpus-scale.e2e.ts and tests/e2e/41-corpus-edge.e2e.ts.
 * See tests/CORPUS.md.
 *
 *   node scripts/build-corpus.mjs [--from <dir with .curt files>] [--out tests/corpus] [--link]
 *
 * Deterministic: seeded, re-runnable, same bytes on every run (manifest.json
 * carries a corpusHash so two runs can be compared). The WildChat source
 * folder is only ever read. The output is never committed: it holds real
 * user conversations under ODC-BY plus their quasi-identifying metadata.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import AdmZip from 'adm-zip'
import { parseCurt } from 'curt-format'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_FROM = path.resolve(ROOT, '../curt-wildchat/work/out-1k-fixed')
const DEFAULT_OUT = path.join(ROOT, 'tests', 'corpus')
const SEED = 20261207
const SCHEMA_VERSION = 1
const LONG_THREAD_MIN_TURNS = 10
const LARGE_COUNT = 50
const LANGUAGE_MIN_FILES = 10
const BIG_ZIP_CONVERSATIONS = 300
const SYNTHETIC_COUNTS = { chatgpt: 60, wildchat: 40, 'claude-code': 40, claudeai: 40, curt: 40, pasted: 30 }
const CORPUS_DIRS = [
  'wildchat-all',
  'wildchat-by-model',
  'wildchat-by-language',
  'wildchat-long-threads',
  'wildchat-large',
  'wildchat-redacted',
  'synthetic',
  'edge'
]
const NOTICE_NAME = 'NOTICE.txt'
const MANIFEST_NAME = 'manifest.json'

function fail(message) {
  console.error(message)
  process.exit(1)
}

function usage() {
  console.log(`build-corpus — generates the local-only E2E corpus for deskcurt

Usage:
  node scripts/build-corpus.mjs [--from <dir with .curt files>] [--out tests/corpus] [--link]

Options:
  --from <dir>  Folder of .curt files converted from WildChat-1M
                (default: ../curt-wildchat/work/out-1k-fixed next to this repo)
  --out <dir>   Output folder (default: tests/corpus). Wiped and rebuilt.
  --link        Hard-link the WildChat files into each split instead of copying.
  -h, --help    Show this help`)
}

function parseArgs(argv) {
  const opts = { from: DEFAULT_FROM, out: DEFAULT_OUT, link: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const value = () => {
      const v = argv[++i]
      if (v == null || v.startsWith('--')) fail(`build-corpus: ${a} needs a value`)
      return v
    }
    if (a === '--from') opts.from = path.resolve(value())
    else if (a === '--out') opts.out = path.resolve(value())
    else if (a === '--link') opts.link = true
    else if (a === '-h' || a === '--help') {
      usage()
      process.exit(0)
    } else fail(`build-corpus: unknown argument ${a} (see --help)`)
  }
  if (opts.out === ROOT || fs.existsSync(path.join(opts.out, 'package.json'))) {
    fail(`build-corpus: --out ${opts.out} is not a corpus folder; refusing to touch it`)
  }
  return opts
}

// ---- small utilities ----

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex')
const uuid = (s) => {
  const h = sha(s)
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`
}
const pad3 = (n) => String(n).padStart(3, '0')
const countBy = (items, keyOf) => {
  const counts = {}
  for (const it of items) {
    const k = keyOf(it)
    counts[k] = (counts[k] ?? 0) + 1
  }
  return counts
}

/** Folder-safe form of a label: lowercase, runs of non-alphanumerics to '-'. */
function folderName(label) {
  return (
    String(label)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'unknown'
  )
}

/** Same as src/main/library.ts slugify. */
function slugify(title, max = 56) {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/, '')
  return slug || 'untitled'
}

const stamp = (iso) => iso.slice(0, 10).replace(/-/g, '')

function distribution(values) {
  if (values.length === 0) return { min: 0, median: 0, p90: 0, max: 0, total: 0 }
  const s = [...values].sort((a, b) => a - b)
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))]
  return { min: s[0], median: q(0.5), p90: q(0.9), max: s[s.length - 1], total: s.reduce((a, b) => a + b, 0) }
}

function listFiles(dir) {
  const out = []
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const abs = path.join(d, e.name)
      if (e.isDirectory()) walk(abs)
      else out.push(path.relative(dir, abs).split(path.sep).join('/'))
    }
  }
  walk(dir)
  return out.sort()
}

function writeText(abs, text) {
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, text)
}

function copyOne(src, dest, link) {
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  if (link) {
    try {
      fs.linkSync(src, dest)
      return
    } catch {
      // Different volume or the filesystem refuses: fall back to a copy.
    }
  }
  fs.copyFileSync(src, dest)
}

function resetOut(out) {
  if (!fs.existsSync(out)) return
  const entries = fs.readdirSync(out)
  const known = entries.every((n) => n === MANIFEST_NAME || n === NOTICE_NAME || CORPUS_DIRS.includes(n))
  if (!known) fail(`build-corpus: --out ${out} holds files that are not corpus output; refusing to delete it`)
  fs.rmSync(out, { recursive: true, force: true })
}

// ---- WildChat-derived half ----

function profileWildchat(from) {
  if (!fs.existsSync(from) || !fs.statSync(from).isDirectory()) {
    fail(`build-corpus: WildChat source folder not found: ${from}

Produce it once with the sibling converter curt-wildchat
(https://github.com/dotcurt/curt-wildchat), then re-run:

  1. Download a WildChat-1M parquet shard and export its first 1000 rows as JSONL
     (https://huggingface.co/datasets/allenai/WildChat-1M — ungated, ODC-BY):
       curl -sL -o work/shard0.parquet \\
         "https://huggingface.co/api/datasets/allenai/WildChat-1M/parquet/default/train/0.parquet"
       python -c "import pyarrow.parquet as pq, json; f=pq.ParquetFile('work/shard0.parquet'); \\
         rows=[r for i in range(f.num_row_groups) for r in f.read_row_group(i).to_pylist()][:1000]; \\
         open('work/sample-1k.jsonl','w',encoding='utf-8').writelines(json.dumps(r, ensure_ascii=False, default=str)+'\\n' for r in rows)"
  2. Convert (the 1.0.2 converter suffixes filename collisions instead of overwriting):
       node dist/cli.js work/sample-1k.jsonl -o work/out-1k-fixed

Or point at any other folder of .curt files: --from <dir>`)
  }
  const names = fs
    .readdirSync(from)
    .filter((n) => n.toLowerCase().endsWith('.curt'))
    .sort()
  if (names.length === 0) fail(`build-corpus: no .curt files in ${from}`)

  const files = names.map((name) => {
    const abs = path.join(from, name)
    const raw = fs.readFileSync(abs, 'utf8')
    let conv = null
    try {
      conv = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw).conversation
    } catch {
      conv = null
    }
    const has = (v) => v != null && typeof v === 'object'
    const messages = has(conv) && Array.isArray(conv.messages) ? conv.messages : []
    const createdAtMs = has(conv) && typeof conv.createdAt === 'number' ? conv.createdAt : NaN
    const valid = conv != null && parseCurt(raw) !== null
    const createdAt = valid ? new Date(createdAtMs).toISOString() : null
    const title = has(conv) && typeof conv.title === 'string' ? conv.title : ''
    const firstUser = messages.find((m) => m && m.role === 'user')
    return {
      name,
      bytes: fs.statSync(abs).size,
      valid,
      title,
      createdAt,
      msgCount: messages.length,
      preview: typeof (firstUser ?? messages[0])?.content === 'string' ? (firstUser ?? messages[0]).content.slice(0, 120) : '',
      model: has(conv) && typeof conv.model === 'string' && conv.model ? conv.model : 'unknown',
      provider: has(conv) && typeof conv.provider === 'string' && conv.provider ? conv.provider : 'unknown',
      language: has(conv) && typeof conv.language === 'string' && conv.language.trim() ? conv.language : 'unknown',
      turns: has(conv) && typeof conv.turns === 'number' ? conv.turns : messages.filter((m) => m && m.role === 'user').length,
      redacted: has(conv) && conv.redacted === true,
      toxic: has(conv) && conv.toxic === true,
      nonAsciiName: /[^\x00-\x7f]/.test(name),
      dedupKey: `${title}\u0000${messages.length}\u0000${createdAt}`
    }
  })
  return { dir: from, files }
}

/**
 * The index rows a sorted import of these files leaves behind, mirroring
 * planAndWrite: untitled-derived slugs never dedup, everything else
 * overwrites on source+title+msgCount+createdAt. Order = file name order,
 * which is the order the specs hand to the import door.
 */
function expectedRows(files) {
  const rows = new Map()
  for (const f of files) {
    if (!f.valid) continue
    // `untitled` and `untitled-…` slugs never dedup (planAndWrite): one row per file.
    const keyed = slugify(f.title).startsWith('untitled') ? `untitled\u0000${f.name}` : f.dedupKey
    rows.set(keyed, { title: f.title, preview: f.preview })
  }
  return [...rows.values()]
}

function placeSplit(files, dir, source, out, link) {
  const target = path.join(out, dir)
  let bytes = 0
  for (const f of files) {
    copyOne(path.join(source, f.name), path.join(target, f.name), link)
    bytes += f.bytes
  }
  return {
    dir,
    license: 'odc-by',
    files: files.length,
    valid: files.filter((f) => f.valid).length,
    rows: expectedRows(files).length,
    bytes
  }
}

function searchProbe(rows) {
  // unicode61 tokens: runs of letters, numbers, marks and private-use chars.
  const tokens = (text) =>
    (text.toLowerCase().match(/[\p{L}\p{N}\p{M}\p{Co}]+/gu) ?? []).filter((t) => /^[a-z]{4,}$/.test(t))
  const df = countBy(rows.flatMap((r) => [...new Set(tokens(`${r.title} ${r.preview}`))]), (t) => t)
  const candidates = Object.entries(df).filter(([, n]) => n >= 5 && n <= 200)
  if (candidates.length === 0) return null
  candidates.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
  const [term, matches] = candidates[0]
  return { term, matches, scope: 'title + preview (first 120 chars of the first user message)' }
}

function buildWildchatSplits(wild, out, link) {
  const { files } = wild
  const byCountDesc = (a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1)
  const group = (keyOf) => {
    const groups = new Map()
    for (const f of files) {
      const k = keyOf(f)
      if (!groups.has(k)) groups.set(k, [])
      groups.get(k).push(f)
    }
    return [...groups.entries()].sort(byCountDesc)
  }
  const place = (list, dir) => placeSplit(list, dir, wild.dir, out, link)

  const models = group((f) => f.model).map(([model, list]) => ({
    model,
    ...place(list, `wildchat-by-model/${/^[a-z0-9][a-z0-9._-]*$/i.test(model) ? model : folderName(model)}`)
  }))

  const languageCounts = countBy(files, (f) => f.language)
  const top = Object.entries(languageCounts)
    .filter(([, n]) => n >= LANGUAGE_MIN_FILES)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .slice(0, 12)
    .map(([language]) => language)
  const byLanguage = group((f) => f.language)
    .map(([language, list]) => ({
      language,
      ...place(top.includes(language) ? list : [], `wildchat-by-language/${folderName(language)}`)
    }))
    .filter((g) => g.files > 0)
  const other = files.filter((f) => !top.includes(f.language))
  if (other.length > 0) {
    place(other, 'wildchat-by-language/other')
    byLanguage.push({ language: null, dir: 'wildchat-by-language/other', license: 'odc-by', ...summary(other) })
  }

  const longThreads = files.filter((f) => f.turns >= LONG_THREAD_MIN_TURNS)
  const large = [...files].sort((a, b) => b.bytes - a.bytes || (a.name < b.name ? -1 : 1)).slice(0, LARGE_COUNT)
  const redacted = files.filter((f) => f.redacted)

  const all = place(files, 'wildchat-all')
  return {
    all,
    byModel: models,
    byLanguage,
    longThreads: { minTurns: LONG_THREAD_MIN_TURNS, ...place(longThreads, 'wildchat-long-threads') },
    large: place(large, 'wildchat-large'),
    redacted: place(redacted, 'wildchat-redacted'),
    stats: {
      models: countBy(files, (f) => f.model),
      providers: countBy(files, (f) => f.provider),
      languages: languageCounts,
      turns: distribution(files.map((f) => f.turns)),
      messages: distribution(files.map((f) => f.msgCount)),
      bytes: distribution(files.map((f) => f.bytes)),
      redacted: redacted.length,
      toxic: files.filter((f) => f.toxic).length,
      nonAsciiFileNames: files.filter((f) => f.nonAsciiName).length,
      nonLatinTitles: files.filter((f) => slugify(f.title) === 'untitled').length,
      sharedTitles: Object.values(countBy(files, (f) => f.title)).filter((n) => n > 1).length
    }
  }
}

function summary(files) {
  return {
    files: files.length,
    valid: files.filter((f) => f.valid).length,
    rows: expectedRows(files).length,
    bytes: files.reduce((n, f) => n + f.bytes, 0)
  }
}

// ---- synthetic half: text material ----

const TOPICS = [
  'sourdough starter feeding schedule',
  'kyoto trip planning for april',
  'rust vs go error handling',
  'explaining recursion to a ten year old',
  'balcony tomato garden in containers',
  'jazz piano chord voicings',
  'debugging a flaky integration test',
  'budgeting for a first apartment',
  'naming things in a design system',
  'marathon training plan for beginners',
  'sourdough versus ciabatta hydration',
  'dialing in a new espresso grinder',
  'typescript generic helper types',
  'reading list for ancient history',
  'fixing a squeaky door hinge',
  'planning a small wedding reception',
  'python virtual environments',
  'watering houseplants while on vacation',
  'choosing a mechanical keyboard',
  'introduction to watercolor washes',
  'sql window functions',
  'a road trip along the coast',
  'bread scoring techniques',
  'linear algebra intuition for matrices',
  'decluttering a garage in a weekend',
  'git rebase versus merge',
  'learning to sketch faces',
  'home coffee roasting basics',
  'explaining interest rates simply',
  'packing list for a hiking trip',
  'regex lookahead in plain words',
  'choosing a laptop for photo editing',
  'a starter guide to birdwatching',
  'making cold brew at home',
  'http caching headers',
  'a tiny balcony compost bin',
  'improving posture at a desk',
  'film photography exposure basics',
  'planning a vegetable bed rotation',
  'introduction to chess endgames',
  'fixing a leaky faucet washer',
  'learning spanish verb tenses',
  'choosing a sewing machine',
  'how a microwave heats food',
  'star identification for beginners',
  'building a daily reading habit',
  'a walking tour of an old town',
  'the greenhouse effect explained',
  'budget meal prep for one'
]

const TITLE_SUFFIXES = [
  '',
  '',
  '',
  ' — follow-up questions',
  ': a second opinion',
  ' (quick notes)',
  ' for a beginner',
  ' with examples',
  ' — the short version',
  ', part 2',
  ': pitfalls to avoid'
]

const OPENERS = [
  'Can you walk me through {topic}?',
  'I keep getting stuck on {topic}. What should I do first?',
  'Give me a short plan for {topic}.',
  'What are the common mistakes with {topic}?',
  'Explain {topic} as if I have one hour to learn it.',
  'I need a checklist for {topic}.',
  'Is {topic} worth the effort for a complete beginner?',
  'Summarize the key ideas behind {topic}.'
]

const FOLLOWUPS = [
  'Thanks. What is the next step?',
  'Could you make that simpler?',
  'What should I avoid here?',
  'Can you give one concrete example?',
  'How long does this usually take?'
]

const SENTENCES = [
  'Start with the smallest useful step and build from there.',
  'Keep short notes on what works so you can repeat it.',
  'A simple checklist helps more than a long plan.',
  'Expect the first attempt to be rough; iterate once, then stop.',
  'Write the goal in one sentence before touching any tools.',
  'Small, boring choices are easier to undo than clever ones.',
  'Test the idea on a tiny example before scaling it up.',
  'If a step is unclear, write down the question and come back to it.',
  'Consistency matters more than intensity for a first month.',
  'Save one reference you trust and ignore the rest for now.',
  'Measure once, change one thing, then measure again.',
  'Take breaks; a fresh look catches obvious mistakes.',
  'Prefer the option with fewer moving parts.',
  'Ask what would make this fail, then prevent that first.',
  'A short daily session beats a long weekend session.'
]

const OPENAI_MODELS = [
  'gpt-4-0314',
  'gpt-4-0613',
  'gpt-4-turbo-2024-04-09',
  'gpt-3.5-turbo-0301',
  'gpt-3.5-turbo-0613',
  'gpt-3.5-turbo-1106'
]

const ANTHROPIC_MODELS = [
  'claude-3-5-sonnet-20241022',
  'claude-3-5-haiku-20241022',
  'claude-sonnet-4-20250514',
  'claude-opus-4-20250514'
]

// Hand-written generic openers, one per language label (all synthetic).
const OPENERS_BY_LANGUAGE = [
  { language: 'English', text: 'Hello, please explain how a greenhouse works.' },
  { language: 'Chinese', text: '你好，请简单介绍一下温室效应的原理。' },
  { language: 'Spanish', text: 'Hola, ¿puedes explicar cómo funciona un invernadero?' },
  { language: 'French', text: 'Bonjour, peux-tu expliquer le fonctionnement d’une serre ?' },
  { language: 'German', text: 'Hallo, kannst du erklären, wie ein Gewächshaus funktioniert?' },
  { language: 'Portuguese', text: 'Olá, você pode explicar como funciona uma estufa?' },
  { language: 'Japanese', text: 'こんにちは。温室効果の仕組みを簡単に説明してください。' },
  { language: 'Korean', text: '안녕하세요. 온실 효과의 원리를 간단히 설명해 주세요.' },
  { language: 'Russian', text: 'Здравствуйте, объясните, пожалуйста, как работает теплица.' },
  { language: 'Arabic', text: 'مرحبا، هل يمكنك شرح كيف يعمل الدفيئة؟' }
]

const DATE_SPAN_MS = Date.UTC(2026, 10, 1) - Date.UTC(2023, 0, 3)
const dateFor = (rand, i, count) =>
  Date.UTC(2023, 0, 3, 9, 15, 0) + Math.floor((i * DATE_SPAN_MS) / count) + Math.floor(rand() * 24) * 3_600_000

function titleFactory(rand) {
  const seen = new Set()
  return () => {
    for (let guard = 0; guard < 1_000_000; guard++) {
      const topic = TOPICS[Math.floor(rand() * TOPICS.length)]
      const title = topic[0].toUpperCase() + topic.slice(1) + TITLE_SUFFIXES[Math.floor(rand() * TITLE_SUFFIXES.length)]
      if (!seen.has(title)) {
        seen.add(title)
        return { title, topic }
      }
    }
    return fail('build-corpus: title factory exhausted')
  }
}

function assistantText(rand, size, i, t) {
  const paragraphs = [1, 2, 3, 5, 9][size]
  const out = []
  for (let p = 0; p < paragraphs; p++) {
    const sentences = [`Synthetic reply (corpus fixture ${i}.${t}.${p}), not real conversation data.`]
    const n = size === 0 ? 1 : 1 + Math.floor(rand() * 4)
    for (let s = 0; s < n; s++) sentences.push(SENTENCES[Math.floor(rand() * SENTENCES.length)])
    out.push(sentences.join(' '))
  }
  return out.join('\n\n')
}

function syntheticThread(rand, i, topic, opener) {
  const turns = 1 + (i % 12)
  const size = i % 5
  const thread = []
  for (let t = 0; t < turns; t++) {
    const user =
      t === 0
        ? opener ?? OPENERS[Math.floor(rand() * OPENERS.length)].replace('{topic}', topic)
        : FOLLOWUPS[Math.floor(rand() * FOLLOWUPS.length)]
    thread.push({ user, assistant: assistantText(rand, size, i, t) })
  }
  return thread
}

// ---- synthetic half: one conversation per export shape ----

function chatgptConversation({ title, createdAtMs, thread }) {
  const create = Math.floor(createdAtMs / 1000)
  const mapping = {}
  thread.forEach((turn, t) => {
    const u = create + t * 97
    mapping[`u-${t}`] = {
      id: `u-${t}`,
      parent_id: t === 0 ? null : `a-${t - 1}`,
      children: [`a-${t}`],
      message: {
        id: `u-${t}`,
        author: { role: 'user' },
        create_time: u,
        content: { content_type: 'text', parts: [turn.user] }
      }
    }
    mapping[`a-${t}`] = {
      id: `a-${t}`,
      parent_id: `u-${t}`,
      children: [],
      message: {
        id: `a-${t}`,
        author: { role: 'assistant' },
        create_time: u + 50,
        content: { content_type: 'text', parts: [turn.assistant] },
        end_turn: null,
        weight: 1.0,
        metadata: {},
        recipient: 'all'
      }
    }
  })
  return {
    title,
    create_time: create,
    update_time: create + thread.length * 97,
    mapping,
    moderation_results: [],
    current_node: `a-${thread.length - 1}`
  }
}

/** Same as curt-wildchat deriveTitle: first user text, one line, capped at 60. */
const deriveTitle = (text) => {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  return oneLine.length <= 60 ? oneLine : `${oneLine.slice(0, 59)}…`
}

function wildchatRecord({ index, model, language, createdAtMs, thread, opener }) {
  const conversation = []
  thread.forEach((turn, t) => {
    conversation.push({
      role: 'user',
      content: t === 0 ? opener : turn.user,
      language,
      country: 'US',
      state: null,
      hashed_ip: 'synthetic',
      header: {},
      timestamp: null,
      toxic: false,
      redacted: false,
      turn_identifier: t + 1
    })
    conversation.push({
      role: 'assistant',
      content: turn.assistant,
      language,
      timestamp: new Date(createdAtMs + (t * 2 + 1) * 60_000).toISOString(),
      toxic: false,
      redacted: false,
      turn_identifier: t + 1
    })
  })
  return {
    conversation_hash: `synthetic-${sha(`wildchat-${index}`).slice(0, 32)}`,
    model,
    timestamp: new Date(createdAtMs + (thread.length * 2 - 1) * 60_000).toISOString(),
    language,
    toxic: false,
    redacted: false,
    state: null,
    country: 'US',
    hashed_ip: 'synthetic',
    header: {},
    openai_moderation: [],
    detoxify_moderation: [],
    conversation,
    turn: thread.length
  }
}

function claudeCodeLines({ index, title, createdAtMs, thread, model, withTools, withReminder }) {
  const sessionId = uuid(`claude-code-${index}`)
  const lines = [
    { type: 'summary', summary: `Synthetic session: ${title}`, leafUuid: uuid(`claude-code-leaf-${index}`) },
    { type: 'ai-title', aiTitle: title, sessionId }
  ]
  const cwd = 'C:\\Users\\synthetic\\demo'
  let clock = 0
  const tick = (advance) => new Date(createdAtMs + (clock += advance) * 1000).toISOString()
  thread.forEach((turn, t) => {
    const text =
      t === 0 && withReminder
        ? `<system-reminder>This is a synthetic harness note.</system-reminder>\n\n${turn.user}`
        : turn.user
    lines.push({
      parentUuid: t === 0 ? null : uuid(`claude-code-${index}-a${t - 1}`),
      isSidechain: false,
      type: 'user',
      message: { role: 'user', content: text },
      uuid: uuid(`claude-code-${index}-u${t}`),
      sessionId,
      timestamp: tick(20),
      version: '2.0.14',
      gitBranch: 'main',
      cwd
    })
    if (withTools && t === 1) {
      const callId = `toolu_${sha(`claude-code-${index}-tool`).slice(0, 12)}`
      lines.push({
        type: 'assistant',
        message: {
          id: `msg_${sha(`claude-code-${index}-toolmsg`).slice(0, 20)}`,
          type: 'message',
          role: 'assistant',
          model,
          content: [{ type: 'tool_use', id: callId, name: 'Read', input: { file_path: 'src/index.ts' } }],
          stop_reason: 'tool_use'
        },
        uuid: uuid(`claude-code-${index}-a${t}-tool`),
        sessionId,
        timestamp: tick(15)
      })
      lines.push({
        type: 'user',
        message: {
          role: 'user',
          content: [{ tool_use_id: callId, type: 'tool_result', content: 'export const synthetic = true\n' }]
        },
        uuid: uuid(`claude-code-${index}-r${t}`),
        sessionId,
        timestamp: tick(5)
      })
    }
    lines.push({
      type: 'assistant',
      message: {
        id: `msg_${sha(`claude-code-${index}-msg-${t}`).slice(0, 20)}`,
        type: 'message',
        role: 'assistant',
        model,
        content: [{ type: 'text', text: turn.assistant }],
        stop_reason: 'end_turn'
      },
      uuid: uuid(`claude-code-${index}-a${t}`),
      sessionId,
      timestamp: tick(30)
    })
  })
  const kept = lines.filter((l) => l.type === 'user' || l.type === 'assistant').length
  return { lines, msgCount: kept, createdAt: new Date(createdAtMs + 20_000).toISOString() }
}

function claudeaiConversation({ index, title, createdAtMs, thread, model, legacy }) {
  const chat_messages = []
  thread.forEach((turn, t) => {
    const pair = [
      {
        uuid: uuid(`claudeai-${index}-u${t}`),
        sender: 'human',
        created_at: new Date(createdAtMs + t * 120_000).toISOString()
      },
      {
        uuid: uuid(`claudeai-${index}-a${t}`),
        sender: 'assistant',
        created_at: new Date(createdAtMs + (t * 2 + 1) * 60_000).toISOString()
      }
    ]
    if (legacy) {
      pair[0].text = turn.user
      pair[1].text = turn.assistant
    } else {
      pair[0].content = [{ type: 'text', text: turn.user }]
      pair[1].content = [{ type: 'text', text: turn.assistant }]
    }
    chat_messages.push(...pair)
  })
  return {
    uuid: uuid(`claudeai-${index}`),
    name: title,
    created_at: new Date(createdAtMs).toISOString(),
    updated_at: new Date(createdAtMs + thread.length * 120_000).toISOString(),
    model,
    summary: '',
    is_starred: false,
    project_uuid: null,
    account: { uuid: 'synthetic-account' },
    chat_messages
  }
}

function curtConversation({ index, title, createdAtMs, thread, provider, model }) {
  const messages = []
  let n = 0
  thread.forEach((turn) => {
    messages.push({ id: `m${++n}`, role: 'user', content: turn.user, timestamp: createdAtMs + n * 1000 })
    messages.push({
      id: `m${++n}`,
      role: 'assistant',
      content: turn.assistant,
      timestamp: createdAtMs + n * 1000,
      ...(model ? { model } : {})
    })
  })
  return {
    id: `synthetic-curt-${index}`,
    title,
    createdAt: createdAtMs,
    updatedAt: createdAtMs + n * 1000,
    messages,
    provider,
    ...(model ? { model } : {}),
    synthetic: true
  }
}

const curtBody = (conversation, top = {}) =>
  JSON.stringify({ curt: 'curtis-conversation', version: 1, generator: 'deskcurt-corpus@1', ...top, conversation }, null, '\t')

const pastedText = (thread) => thread.map((t) => `You: ${t.user}\nAI: ${t.assistant}`).join('\n')

// Zip bytes carry entry mtimes: pin them so two runs produce the same archive.
const ZIP_TIME = new Date(Date.UTC(2025, 0, 2, 3, 4, 6))

function addEntry(zip, name, content) {
  const entry = zip.addFile(name, Buffer.from(content, 'utf8'))
  entry.header.time = ZIP_TIME
}

function zipBuffer(entries) {
  const zip = new AdmZip()
  for (const [name, content] of entries) addEntry(zip, name, content)
  return zip.toBuffer()
}

function buildSynthetic(dir) {
  const rand = mulberry32(SEED)
  const conversations = []
  const models = {}

  // ChatGPT exports, one conversation per file (OpenAI).
  const chatgptTitles = titleFactory(rand)
  for (let i = 0; i < SYNTHETIC_COUNTS.chatgpt; i++) {
    const { title, topic } = chatgptTitles()
    const createdAtMs = dateFor(rand, i, SYNTHETIC_COUNTS.chatgpt)
    const thread = syntheticThread(rand, i, topic)
    const rel = `by-provider/openai/chatgpt-${pad3(i)}.json`
    writeText(path.join(dir, rel), JSON.stringify(chatgptConversation({ title, createdAtMs, thread }), null, 2))
    conversations.push({
      path: rel,
      source: 'chatgpt',
      provider: 'openai',
      title,
      msgCount: thread.length * 2,
      createdAt: new Date(Math.floor(createdAtMs / 1000) * 1000).toISOString()
    })
  }

  // WildChat-shaped records (ChatGPT conversations: every model is OpenAI).
  const wildchatTitles = titleFactory(rand)
  for (let i = 0; i < SYNTHETIC_COUNTS.wildchat; i++) {
    const model = OPENAI_MODELS[i % OPENAI_MODELS.length]
    let { language, text: opener } = OPENERS_BY_LANGUAGE[i % OPENERS_BY_LANGUAGE.length]
    // The title is derived from the first user text, so every session after
    // the first pass through the languages gets a numbered opener.
    if (i >= OPENERS_BY_LANGUAGE.length) opener = `Session ${i}: ${opener}`
    const topic = wildchatTitles().topic
    const createdAtMs = dateFor(rand, i, SYNTHETIC_COUNTS.wildchat)
    const thread = syntheticThread(rand, i, topic, opener)
    const rel = `by-provider/wildchat/wildchat-${pad3(i)}.json`
    writeText(path.join(dir, rel), JSON.stringify(wildchatRecord({ index: i, model, language, createdAtMs, thread, opener }), null, 2))
    models[model] = (models[model] ?? 0) + 1
    conversations.push({
      path: rel,
      source: 'wildchat',
      provider: 'openai',
      title: deriveTitle(opener),
      msgCount: thread.length * 2,
      createdAt: new Date(createdAtMs + 60_000).toISOString()
    })
  }

  // Claude Code session transcripts (Anthropic).
  const codeTitles = titleFactory(rand)
  for (let i = 0; i < SYNTHETIC_COUNTS['claude-code']; i++) {
    const model = ANTHROPIC_MODELS[i % ANTHROPIC_MODELS.length]
    const { title, topic } = codeTitles()
    const createdAtMs = dateFor(rand, i, SYNTHETIC_COUNTS['claude-code'])
    const thread = syntheticThread(rand, i, topic)
    const session = claudeCodeLines({
      index: i,
      title,
      createdAtMs,
      thread,
      model,
      withTools: i % 8 === 3,
      withReminder: i % 6 === 2
    })
    const rel = `by-provider/anthropic/claude-code-${pad3(i)}.jsonl`
    writeText(path.join(dir, rel), session.lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
    models[model] = (models[model] ?? 0) + 1
    conversations.push({
      path: rel,
      source: 'claude-code',
      provider: 'anthropic',
      title,
      msgCount: session.msgCount,
      createdAt: session.createdAt
    })
  }

  // claude.ai exports, one conversation per array (Anthropic).
  const claudeaiTitles = titleFactory(rand)
  for (let i = 0; i < SYNTHETIC_COUNTS.claudeai; i++) {
    const model = ANTHROPIC_MODELS[(i + 1) % ANTHROPIC_MODELS.length]
    const { title, topic } = claudeaiTitles()
    const createdAtMs = dateFor(rand, i, SYNTHETIC_COUNTS.claudeai)
    const thread = syntheticThread(rand, i, topic)
    const rel = `by-provider/anthropic/claudeai-${pad3(i)}.json`
    const conv = claudeaiConversation({ index: i, title, createdAtMs, thread, model, legacy: i % 7 === 5 })
    writeText(path.join(dir, rel), JSON.stringify([conv], null, 2))
    models[model] = (models[model] ?? 0) + 1
    conversations.push({
      path: rel,
      source: 'claudeai',
      provider: 'anthropic',
      title,
      msgCount: conv.chat_messages.length,
      createdAt: new Date(createdAtMs).toISOString()
    })
  }

  // Prebuilt .curt files; the company rides on conversation.provider.
  const curtTitles = titleFactory(rand)
  for (let i = 0; i < SYNTHETIC_COUNTS.curt; i++) {
    const provider = i % 2 === 0 ? 'openai' : 'anthropic'
    const model = i % 2 === 0 ? OPENAI_MODELS[i % OPENAI_MODELS.length] : ANTHROPIC_MODELS[i % ANTHROPIC_MODELS.length]
    const { title, topic } = curtTitles()
    const createdAtMs = dateFor(rand, i, SYNTHETIC_COUNTS.curt)
    const thread = syntheticThread(rand, i, topic)
    const rel = `curt/curt-${pad3(i)}.curt`
    writeText(path.join(dir, rel), curtBody(curtConversation({ index: i, title, createdAtMs, thread, provider, model })))
    models[model] = (models[model] ?? 0) + 1
    conversations.push({
      path: rel,
      source: 'curt',
      provider,
      title,
      msgCount: thread.length * 2,
      createdAt: new Date(createdAtMs).toISOString()
    })
  }

  // Pasted text: no file door, these go through PASTE (title typed by the user).
  // Titles must be unique: two pastes with the same title and message count
  // dedup onto one row.
  const pastedTitles = titleFactory(rand)
  const usedPastedTitles = new Set()
  for (let i = 0; i < SYNTHETIC_COUNTS.pasted; i++) {
    let { topic } = pastedTitles()
    let title = `Pasted notes on ${topic}`
    for (let part = 2; usedPastedTitles.has(title); part++) title = `Pasted notes on ${topic}, part ${part}`
    usedPastedTitles.add(title)
    const thread = syntheticThread(rand, i, topic)
    const rel = `by-provider/pasted/${pad3(i)}-${folderName(title)}.txt`
    writeText(path.join(dir, rel), pastedText(thread) + '\n')
    conversations.push({ path: rel, source: 'pasted', provider: null, title, msgCount: thread.length * 2, createdAt: null })
  }

  // The big ChatGPT zip: one conversations.json, 300 conversations.
  const zipTitles = titleFactory(rand)
  const zipConversations = []
  const bigZip = new AdmZip()
  const bigList = []
  for (let i = 0; i < BIG_ZIP_CONVERSATIONS; i++) {
    const { title, topic } = zipTitles()
    const createdAtMs = dateFor(rand, i, BIG_ZIP_CONVERSATIONS)
    const thread = syntheticThread(rand, i, topic)
    bigList.push(chatgptConversation({ title, createdAtMs, thread }))
    zipConversations.push({
      title,
      msgCount: thread.length * 2,
      createdAt: new Date(Math.floor(createdAtMs / 1000) * 1000).toISOString()
    })
  }
  addEntry(bigZip, 'conversations.json', JSON.stringify(bigList))
  bigZip.writeZip(path.join(dir, 'zips/chatgpt-300.zip'))

  // A mixed zip: every unit kind the sweep knows, plus the ones it must skip or fail.
  const mixedTitles = titleFactory(rand)
  const mixed = new AdmZip()
  const mixedExpected = { converted: 0, failed: 0, unsupported: 0, bySource: {} }
  const expect = (state, source) => {
    mixedExpected[state] += 1
    if (source) mixedExpected.bySource[source] = (mixedExpected.bySource[source] ?? 0) + 1
  }
  const mixedEntries = []
  for (let i = 0; i < 20; i++) {
    const { title, topic } = mixedTitles()
    const createdAtMs = dateFor(rand, i, 60)
    mixedEntries.push(chatgptConversation({ title, createdAtMs, thread: syntheticThread(rand, i, topic) }))
    expect('converted', 'chatgpt')
  }
  for (let i = 20; i < 30; i++) {
    const { title, topic } = mixedTitles()
    const createdAtMs = dateFor(rand, i, 60)
    mixedEntries.push(
      claudeaiConversation({ index: 100 + i, title, createdAtMs, thread: syntheticThread(rand, i, topic), model: ANTHROPIC_MODELS[i % 4] })
    )
    expect('converted', 'claudeai')
  }
  mixedEntries.push({ title: 'Broken entry', mapping: 'not-a-tree' }, { note: 'not a conversation' })
  addEntry(mixed, 'conversations.json', JSON.stringify(mixedEntries))
  expect('failed')
  expect('failed')
  const mixedItems = []
  for (let i = 0; i < 10; i++) {
    const { title, topic } = mixedTitles()
    const createdAtMs = dateFor(rand, i, 10)
    const thread = syntheticThread(rand, i, topic)
    const name = `curt/mixed-${pad3(i)}.curt`
    addEntry(mixed, name, curtBody(curtConversation({ index: 200 + i, title, createdAtMs, thread, provider: 'openai', model: OPENAI_MODELS[0] })))
    mixedItems.push({ entry: name, source: 'curt', title, msgCount: thread.length * 2 })
    expect('converted', 'curt')
  }
  for (let i = 0; i < 5; i++) {
    const { title, topic } = mixedTitles()
    const createdAtMs = dateFor(rand, i, 5)
    const thread = syntheticThread(rand, i, topic)
    const name = `claude/mixed-${pad3(i)}.jsonl`
    const session = claudeCodeLines({ index: 300 + i, title, createdAtMs, thread, model: ANTHROPIC_MODELS[1] })
    addEntry(mixed, name, session.lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
    mixedItems.push({ entry: name, source: 'claude-code', title, msgCount: session.msgCount })
    expect('converted', 'claude-code')
  }
  for (let i = 0; i < 5; i++) {
    const opener = OPENERS_BY_LANGUAGE[0].text
    const createdAtMs = dateFor(rand, i, 5)
    const thread = syntheticThread(rand, i, 'mixed zip records', opener)
    const name = `wildchat/mixed-${pad3(i)}.json`
    addEntry(mixed, name, JSON.stringify(wildchatRecord({ index: 400 + i, model: OPENAI_MODELS[3], language: 'English', createdAtMs, thread, opener })))
    mixedItems.push({ entry: name, source: 'wildchat', title: opener, msgCount: thread.length * 2 })
    expect('converted', 'wildchat')
  }
  addEntry(mixed, 'skip-me.txt', 'Synthetic plain text — the sweep must skip this.\n')
  addEntry(mixed, 'notes.json', JSON.stringify({ note: 'synthetic object, not a conversation' }))
  addEntry(mixed, 'nested.zip', zipBuffer([['inner.txt', 'synthetic nested zip']]))
  expect('unsupported')
  expect('unsupported')
  expect('unsupported')
  mixed.writeZip(path.join(dir, 'zips/mixed.zip'))

  const singleDoor = conversations.filter((c) => c.source !== 'pasted')
  return {
    dir: 'synthetic',
    license: 'synthetic — generated in code, no real content',
    counts: SYNTHETIC_COUNTS,
    bySource: countBy(conversations, (c) => c.source),
    byProvider: {
      openai: { dir: 'synthetic/by-provider/openai', ...counters(conversations, (c) => c.source === 'chatgpt') },
      anthropic: { dir: 'synthetic/by-provider/anthropic', ...counters(conversations, (c) => c.provider === 'anthropic') },
      wildchat: { dir: 'synthetic/by-provider/wildchat', ...counters(conversations, (c) => c.source === 'wildchat') },
      pasted: { dir: 'synthetic/by-provider/pasted', ...counters(conversations, (c) => c.source === 'pasted') }
    },
    byCompany: countBy(conversations, (c) => c.provider ?? 'none'),
    models,
    importableFiles: singleDoor.length,
    conversations,
    zips: {
      'chatgpt-300.zip': { path: 'synthetic/zips/chatgpt-300.zip', conversations: zipConversations },
      'mixed.zip': { path: 'synthetic/zips/mixed.zip', expected: mixedExpected, entries: mixedItems }
    }
  }
}

function counters(list, matches) {
  const hit = list.filter(matches)
  return { files: hit.length, sources: [...new Set(hit.map((c) => c.source))] }
}

// ---- edge half: hand-built .curt files ----

const EDGE_EPOCH = Date.UTC(2025, 5, 15, 10, 0, 0)
const at = (hours) => EDGE_EPOCH + hours * 3_600_000

function buildEdge(dir) {
  let seq = 0
  const msg = (role, content, timestamp, extra = {}) => ({ id: `edge-m${++seq}`, role, content, timestamp, ...extra })
  const conv = (title, messages, createdAt, extra = {}) => ({
    id: `edge-${++seq}`,
    title,
    createdAt,
    updatedAt: Math.max(createdAt, ...messages.map((m) => m.timestamp)),
    messages,
    ...extra
  })
  const doc = (conversation, top = {}) => ({ curt: 'curtis-conversation', version: 1, generator: 'deskcurt-corpus@1', ...top, conversation })
  const tab = (d) => JSON.stringify(d, null, '\t') + '\n'
  const pair = (user, assistant, createdAt) => [msg('user', user, createdAt), msg('assistant', assistant, createdAt + 30_000)]
  const items = []
  const add = (file, expect, content, meta = {}) => items.push({ path: `edge/${file}`, expect, content, ...meta })

  // -- collisions: same slug, different documents --
  add('collision/acme-road-map-a.curt', 'converted', tab(doc(conv('Acme Road Map', [...pair('What is on the acme road map?', 'Three milestones, in order.', at(1)), ...pair('And the risks?', 'Two: time and scope.', at(1) + 60_000)], at(1)))), { title: 'Acme Road Map', msgCount: 4, createdAt: iso(at(1)), note: 'collides with acme-road-map-b on slug acme-road-map' })
  add('collision/acme-road-map-b.curt', 'converted', tab(doc(conv('acme-road-map', pair('Second document, same slug.', 'It still gets its own file.', at(2)), at(2)))), { title: 'acme-road-map', msgCount: 2, createdAt: iso(at(2)), note: 'same slug as acme-road-map-a, different title' })
  const sunset = (n, day) => {
    const t = Date.UTC(2025, 4, day, 18, 0, 0)
    return tab(doc(conv('Sunset walk', pair(`Sunset walk number ${n}.`, `Notes from walk ${n}.`, t), t)))
  }
  for (const [i, day] of [10, 11, 12].entries()) {
    add(`collision/same-title-${i + 1}.curt`, 'converted', sunset(i + 1, day), {
      title: 'Sunset walk',
      msgCount: 2,
      createdAt: new Date(Date.UTC(2025, 4, day, 18, 0, 0)).toISOString(),
      note: 'identical title, different createdAt: three files, three rows'
    })
  }
  const twinMessages = (reply) => [
    msg('user', 'Agenda for the quarterly sync?', at(20)),
    msg('assistant', reply, at(20) + 30_000),
    msg('user', 'Who owns the follow-ups?', at(20) + 60_000),
    msg('assistant', 'The notes owner.', at(20) + 90_000),
    msg('user', 'When is the next one?', at(20) + 120_000),
    msg('assistant', 'In two weeks.', at(20) + 150_000)
  ]
  add('collision/twin-a.curt', 'converted', tab(doc(conv('Quarterly sync notes', twinMessages('First copy of the reply.'), at(20)))), { title: 'Quarterly sync notes', msgCount: 6, createdAt: iso(at(20)), note: 'identical key to twin-b (title, msgCount, createdAt)' })
  add('collision/twin-b.curt', 'converted', tab(doc(conv('Quarterly sync notes', twinMessages('Second copy of the reply.'), at(20)))), { title: 'Quarterly sync notes', msgCount: 6, createdAt: iso(at(20)), note: 'overwrites twin-a: dedup hit' })
  add('collision/hello.curt', 'converted', tab(doc(conv('hello', pair('hello there', 'Hello.', at(21)), at(21)))), { title: 'hello', msgCount: 2, createdAt: iso(at(21)) })
  add('collision/trailing-dot.curt', 'converted', tab(doc(conv('Hello.', pair('Hello with a full stop.', 'Same slug as hello.', at(22)), at(22)))), { title: 'Hello.', msgCount: 2, createdAt: iso(at(22)), note: 'slug hello collides with collision/hello.curt' })

  // -- titles: unicode, emoji, symbols, whitespace, length --
  const titled = (file, title, note, createdAt = at(30)) =>
    add(`unicode/${file}`, 'converted', tab(doc(conv(title, pair('A short question about the title.', 'A short answer.', createdAt), createdAt))), {
      title,
      msgCount: 2,
      createdAt: iso(createdAt),
      note
    })
  titled('你好，世界.curt', '你好，世界', 'CJK title and file name', at(30))
  titled('python-入门教程.curt', 'Python入门教程', 'mixed Latin + CJK: one FTS token', at(31))
  titled('안녕하세요-한국어-제목.curt', '안녕하세요, 한국어 제목', 'Hangul title and file name', at(32))
  titled('こんにちは-世界.curt', 'こんにちは、世界！日本語のタイトル', 'Japanese title and file name', at(33))
  titled('привет-мир.curt', 'Привет мир', 'Cyrillic title and file name', at(34))
  titled('مرحبا-بالعالم.curt', 'مرحبا بالعالم', 'right-to-left Arabic title and file name', at(35))
  titled('שלום-עולם.curt', 'שלום עולם', 'right-to-left Hebrew title and file name', at(36))
  titled('mixed-bidi-sudo-פקודות.curt', 'running sudo פקודות safely', 'bidirectional mix of Latin and Hebrew', at(37))
  titled('café-crème-brûlée.curt', 'Café Crème Brûlée', 'accented Latin: slugify drops the accented letters', at(38))
  titled('café-déjà-vu-nfc.curt'.normalize('NFC'), 'Déjà Vu NFC filename', 'file name in NFC', at(39))
  add('unicode/café-déjà-vu-nfd.curt'.normalize('NFD'), 'converted', tab(doc(conv('Déjà Vu NFD filename', pair('A short question about the title.', 'A short answer.', at(40)), at(40)))), {
    title: 'Déjà Vu NFD filename',
    msgCount: 2,
    createdAt: iso(at(40)),
    note: 'file name in NFD (decomposed) next to the NFC one'
  })
  titled('türkçe-başlık-istanbul.curt', 'Türkçe Başlık İstanbul', 'Turkish dotted and dotless I', at(41))
  titled('grüße-aus-köln.curt', 'Grüße aus Köln', 'German sharp s and umlauts', at(42))
  titled('ελληνικά-τίτλος.curt', 'Ελληνικά Τίτλος', 'Greek title and file name', at(43))
  titled('tiếng-việt.curt', 'Tiếng Việt', 'Vietnamese tone marks', at(44))
  titled('українська-заголовок.curt', 'Українська заголовок', 'Ukrainian Cyrillic', at(45))
  titled('emoji-only-rockets.curt', '🚀🌟✨', 'emoji-only title: no FTS token, slug untitled', at(46))
  titled('emoji-family-zwj.curt', '👨‍👩‍👧‍👦', 'ZWJ sequence title', at(47))
  titled('emoji-flags.curt', '🇯🇵🇰🇷', 'regional-indicator flag title', at(48))
  titled('emoji-variation-selectors.curt', '☃️☀️', 'variation-selector emoji title', at(49))
  titled('emoji-skin-tone.curt', '👍🏽👎🏿', 'skin-tone modifier emoji title', at(50))
  titled('symbol-only.curt', '!!! ??? ###', 'ASCII punctuation only: no FTS token', at(51))
  titled('math-symbols.curt', '∑∆√π ≈ ≠ ∞', 'math symbols only', at(52))
  titled('bidi-override-title.curt', 'sale 50% off \u202Egnp.exe', 'right-to-left override character inside the title', at(53))
  titled('zero-width-title.curt', 'in\u200Bvisible zero\u200Dwidth \uFEFFtitle', 'zero-width space, ZWJ and BOM inside the title', at(54))
  titled('whitespace-title.curt', ' \t ', 'whitespace-only title', at(55))
  titled('empty-title.curt', '', 'empty title', at(56))
  titled('padded-title.curt', '  padded title  ', 'leading and trailing spaces', at(57))
  titled('multiline-title.curt', 'first line\nsecond line\twith tab', 'newline and tab inside the title', at(58))
  const longTitle = 'A three hundred character title that keeps going and going to see how the card, the list row and the file name cope with a very long conversation title in the library view and beyond the sixty character mark '
    .repeat(3)
    .slice(0, 300)
  titled('title-300-chars.curt', longTitle, 'exactly 300 characters', at(59))

  // -- threads and message bodies --
  add('threads/one-message.curt', 'converted', tab(doc(conv('Only one message', [msg('user', 'A thread that never got a reply.', at(60))], at(60)))), { title: 'Only one message', msgCount: 1, createdAt: iso(at(60)), note: 'single-message thread' })
  const thread500 = []
  for (let i = 0; i < 500; i++) {
    const slot = i % 60
    const role = slot >= 57 ? 'tool' : slot === 56 ? 'system' : i % 2 === 0 ? 'user' : 'assistant'
    const content =
      role === 'tool'
        ? `tool result ${i} for the synthetic read call`
        : role === 'system'
          ? `system note ${i}`
          : role === 'user'
            ? `Synthetic question ${i} in the long thread. What comes next?`
            : `Synthetic answer ${i} in the long thread. ${SENTENCES[i % SENTENCES.length]}`
    thread500.push(msg(role, content, at(61) + i * 1000))
  }
  add('threads/thread-500-messages.curt', 'converted', tab(doc(conv('Long thread with 500 messages', thread500, at(61)))), {
    title: 'Long thread with 500 messages',
    msgCount: 500,
    createdAt: iso(at(61)),
    note: '500 messages: 468 user/assistant, 24 tool (8 runs of 3), 8 system'
  })
  const bigMessage = []
  for (let i = 0; bigMessage.join('').length < 204_800; i++) bigMessage.push(`[${i}] ${SENTENCES[i % SENTENCES.length]}\n`)
  add('threads/message-200kb.curt', 'converted', tab(doc(conv('Single 200 KB message', [msg('user', bigMessage.join('').slice(0, 204_800), at(62))], at(62)))), {
    title: 'Single 200 KB message',
    msgCount: 1,
    createdAt: iso(at(62)),
    note: 'one message of exactly 204800 characters'
  })
  add('threads/empty-content-middle.curt', 'converted', tab(doc(conv('Empty reply in the middle', [msg('user', 'Please answer.', at(63)), msg('assistant', '', at(63) + 30_000), msg('assistant', 'Second attempt has text.', at(63) + 60_000)], at(63)))), {
    title: 'Empty reply in the middle',
    msgCount: 3,
    createdAt: iso(at(63)),
    note: 'assistant message with empty content'
  })
  add('threads/only-empty-message.curt', 'converted', tab(doc(conv('Only an empty message', [msg('user', '', at(64))], at(64)))), {
    title: 'Only an empty message',
    msgCount: 1,
    createdAt: iso(at(64)),
    note: 'the only message is empty: empty preview, nothing to read in LITE'
  })
  const controls = 'Controls follow. NUL\u0000 bell\u0007 backspace\b tab\there vertical\u000B formfeed\f carriage\u000D escape\u001B[31mred\u001B[0m delete\u007f C1\u0085 line\u2028 paragraph\u2029 isolate\u2068x\u2069 zwnbsp\ufeff private\ue000 astral\u{10FFFF} end.'
  add('threads/control-characters.curt', 'converted', tab(doc(conv('Control characters in content', [msg('user', controls, at(65)), msg('assistant', 'The reply is plain text.', at(65) + 30_000)], at(65)))), {
    title: 'Control characters in content',
    msgCount: 2,
    createdAt: iso(at(65)),
    note: 'C0, C1, format and private-use characters inside message content'
  })
  add('threads/tool-messages.curt', 'converted', tab(doc(conv('Tool run with linked results', [
    msg('user', 'Read three files for me.', at(66)),
    msg('assistant', 'Reading them now.', at(66) + 10_000, { toolCalls: [{ id: 'c1', name: 'Read', arguments: {} }, { id: 'c2', name: 'Read', arguments: {} }, { id: 'c3', name: 'Read', arguments: {} }] }),
    msg('tool', 'first file', at(66) + 20_000, { toolCallId: 'c1' }),
    msg('tool', 'second file', at(66) + 21_000, { toolCallId: 'c2' }),
    msg('tool', 'third file', at(66) + 22_000, { toolCallId: 'c3' }),
    msg('assistant', 'All three files are short.', at(66) + 30_000)
  ], at(66)))), { title: 'Tool run with linked results', msgCount: 6, createdAt: iso(at(66)), note: 'LITE collapses the three tool messages into one line' })

  // -- envelope variants --
  add('envelope/extra-fields.curt', 'converted', tab(doc(conv('Envelope with unknown extra fields', [
    msg('user', 'Does an unknown field survive import?', at(70), { tokenCount: 12, attachments: [], model: 'synthetic-model' }),
    msg('assistant', 'The spec says readers must not fail on it.', at(70) + 30_000, { thinking: 'synthetic' })
  ], at(70), { model: 'synthetic-model', provider: 'openai', tags: ['a', 'b'], nested: { depth: 1 } }), {
    generator: 'other-writer@9.9.9',
    extensions: ['images-inline', 'made-up-extension'],
    x_custom: { source: 'corpus' }
  })), { title: 'Envelope with unknown extra fields', msgCount: 2, createdAt: iso(at(70)), note: 'unknown top-level, conversation and message fields' })
  const bomDoc = conv('BOM-prefixed file', pair('A file saved with a byte order mark.', 'Readers ignore one leading BOM.', at(71)), at(71))
  add('envelope/bom-prefixed.curt', 'converted', '\uFEFF' + JSON.stringify(doc(bomDoc), null, '\t') + '\n', { title: 'BOM-prefixed file', msgCount: 2, createdAt: iso(at(71)), note: 'UTF-8 BOM before the JSON body' })
  const minDoc = conv('Minified file', pair('A file with no whitespace at all.', 'Still valid JSON.', at(72)), at(72))
  add('envelope/minified.curt', 'converted', JSON.stringify(doc(minDoc)) + '\n', { title: 'Minified file', msgCount: 2, createdAt: iso(at(72)), note: 'no whitespace' })
  const escDoc = conv('Escaped unicode — café 🚀 你好', pair('Every non-ASCII character is a \\u escape.', 'So is this one: ✅', at(73)), at(73))
  add('envelope/escaped-unicode.curt', 'converted', JSON.stringify(doc(escDoc), null, '\t').replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`) + '\n', {
    title: 'Escaped unicode — café 🚀 你好',
    msgCount: 2,
    createdAt: iso(at(73)),
    note: 'pure-ASCII body, non-ASCII only as \\u escapes'
  })
  add('envelope/curt-named-dot-json.json', 'converted', tab(doc(conv('Curt body with a json extension', pair('The extension lies about the content.', 'Detection reads the body.', at(74)), at(74)))), {
    title: 'Curt body with a json extension',
    msgCount: 2,
    createdAt: iso(at(74)),
    note: 'valid .curt body behind a .json name: detected by magic field'
  })

  // -- timestamps --
  add('time/epoch-zero.curt', 'converted', tab(doc(conv('Created at the epoch', [msg('user', 'createdAt is zero.', 0), msg('assistant', 'So this is 1970.', 1000)], 0))), {
    title: 'Created at the epoch',
    msgCount: 2,
    createdAt: '1970-01-01T00:00:00.000Z',
    note: 'createdAt 0'
  })
  const seconds = Math.floor(at(75) / 1000)
  add('time/seconds-instead-of-ms.curt', 'converted', tab(doc(conv('Timestamp in seconds', [msg('user', 'This file carries seconds, not milliseconds.', seconds), msg('assistant', 'It lands in January 1970.', seconds + 1)], seconds))), {
    title: 'Timestamp in seconds',
    msgCount: 2,
    // The app takes the number verbatim, so seconds read as 1970.
    createdAt: iso(seconds),
    note: 'a real export bug: epoch seconds in a milliseconds field'
  })
  add('time/negative-time.curt', 'converted', tab(doc(conv('Negative timestamp', [msg('user', 'Before the epoch.', -3_600_000), msg('assistant', '1969.', -3_599_000)], -86_400_000))), {
    title: 'Negative timestamp',
    msgCount: 2,
    createdAt: '1969-12-31T00:00:00.000Z',
    note: 'negative createdAt: valid per the spec'
  })
  add('time/fractional-time.curt', 'converted', tab(doc(conv('Fractional timestamp', [msg('user', 'Sub-millisecond time.', 1_718_445_600_500.25), msg('assistant', 'Accepted.', 1_718_445_600_999.75)], 1_718_445_600_123.5))), {
    title: 'Fractional timestamp',
    msgCount: 2,
    createdAt: iso(1_718_445_600_123.5),
    note: 'fractional timestamps: valid per the spec'
  })

  // -- Windows reserved device names as titles --
  for (const [i, name] of ['nul', 'con', 'aux', 'com1'].entries()) {
    add(`reserved/reserved-${name}.curt`, 'converted', tab(doc(conv(name, pair(`A conversation titled ${name}.`, 'A reserved word as a title.', at(80 + i)), at(80 + i)))), {
      title: name,
      msgCount: 2,
      createdAt: iso(at(80 + i)),
      note: 'slug is a Windows device name: the library file name is up to the OS'
    })
  }

  // -- invalid and unsupported: the doors must refuse them cleanly --
  const invalid = (file, expect, reason, content) => add(`invalid/${file}`, expect, content, { reason })
  invalid('version-2.curt', 'failed', 'invalid .curt file', tab(doc(conv('Future version', pair('A version 2 file.', 'Not readable.', at(90)), at(90)), { version: 2 })))
  invalid('string-version.curt', 'failed', 'invalid .curt file', tab(doc(conv('String version', pair('Version is a string.', 'Rejected.', at(91)), at(91)), { version: '1' })))
  invalid('wrong-magic.curt', 'failed', 'invalid .curt file', tab({ curt: 'curtis', version: 1, conversation: conv('Wrong magic', pair('Wrong magic field.', 'Rejected.', at(92)), at(92)) }))
  invalid('unknown-role.curt', 'failed', 'invalid .curt file', tab(doc(conv('Unknown role', [msg('user', 'Hello.', at(93)), msg('bot', 'I am not a valid role.', at(93) + 1000)], at(93)))))
  invalid('missing-timestamp.curt', 'failed', 'invalid .curt file', tab(doc(conv('Missing timestamp', [{ id: 'm1', role: 'user', content: 'No timestamp on this message.' }], at(94)))))
  invalid('truncated.curt', 'failed', 'invalid .curt file', tab(doc(conv('Truncated file', pair('This file stops mid-way.', 'Never written.', at(95)), at(95)))).slice(0, 140))
  invalid('empty-file.curt', 'failed', 'invalid .curt file', '')
  invalid('not-json.curt', 'failed', 'invalid .curt file', 'hello there')
  invalid('no-messages.curt', 'failed', 'no messages found — not a conversation export', tab(doc(conv('No messages at all', [], at(96)))))
  // A timestamp outside JavaScript's date range reads as an invalid file,
  // the same as any other unreadable envelope.
  invalid('time-out-of-range.curt', 'failed', 'invalid .curt file', tab(doc(conv('Time out of range', [msg('user', 'A date JavaScript cannot represent.', 1e15)], 1e300))))
  invalid('plain-text.txt', 'unsupported', 'plain text — use Paste import', 'Synthetic plain text: You: hello\nAI: hi\n')
  invalid('nested-archive.zip', 'unsupported', 'ZIPs go through bulk import', zipBuffer([['inner.curt', 'not really a curt']]))

  // Self-check: the expectations agree with the same parser the app uses.
  // One exception: the format accepts any JSON number as a timestamp, but
  // the app cannot represent a date outside JavaScript's range and treats
  // such a file as invalid. That pins an app limitation, not a spec violation.
  const VALID_PER_SPEC = new Set(['edge/invalid/time-out-of-range.curt'])
  for (const it of items) {
    if (!it.path.endsWith('.curt')) continue
    const parsed = parseCurt(it.content)
    if (it.expect === 'converted' && !parsed) fail(`build-corpus: ${it.path} should convert but fails parseCurt`)
    if (it.reason === 'invalid .curt file' && parsed && !VALID_PER_SPEC.has(it.path)) {
      fail(`build-corpus: ${it.path} should be invalid but passes parseCurt`)
    }
  }

  // Expected library paths, mirroring planAndWrite over the whole set in import order.
  const order = [...items].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  const taken = new Set()
  const byKey = new Map()
  for (const it of order) {
    if (it.expect !== 'converted' || it.path.includes('/reserved/')) continue
    let slug = slugify(it.title)
    if (slug === 'untitled') slug = `untitled-${stamp(it.createdAt)}`
    const key = `${it.title}\u0000${it.msgCount}\u0000${it.createdAt}`
    const existing = !slug.startsWith('untitled-') ? byKey.get(key) : undefined
    if (existing) {
      it.relPath = existing.relPath
      it.deduplicated = true
      continue
    }
    let candidate = `${slug}.curt`
    for (let n = 1; taken.has(candidate); ) candidate = `${slug}-${++n}.curt`
    taken.add(candidate)
    it.relPath = `curt/${candidate}`
    byKey.set(key, { relPath: it.relPath })
  }

  for (const it of items) {
    const abs = path.join(dir, it.path.slice('edge/'.length))
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, it.content)
    delete it.content
  }

  const converted = items.filter((it) => it.expect === 'converted')
  return {
    dir: 'edge',
    license: 'synthetic — generated in code, no real content',
    files: items.length,
    expected: {
      converted: converted.length,
      deduplicated: converted.filter((it) => it.deduplicated).length,
      rows: converted.length - converted.filter((it) => it.deduplicated).length,
      failed: items.filter((it) => it.expect === 'failed').length,
      unsupported: items.filter((it) => it.expect === 'unsupported').length
    },
    items,
    unicodeTitles: items.filter((it) => it.title != null && /[^\x00-\x7f]/.test(it.title)).map((it) => it.path),
    longThread: { path: 'edge/threads/thread-500-messages.curt', messages: 500, tools: 24, system: 8 },
    bigMessage: { path: 'edge/threads/message-200kb.curt', chars: 204_800 }
  }
}

const iso = (ms) => new Date(ms).toISOString()

// ---- notice + manifest ----

function notice(wild) {
  return `deskcurt E2E corpus — NOTICE

Generated locally by scripts/build-corpus.mjs. This folder is git-ignored
(tests/corpus/): never commit, publish or share it.

  Contains information from WildChat-1M which is made available under the
  ODC Attribution License. (https://huggingface.co/datasets/allenai/WildChat-1M)

That notice (ODC-BY section 4.3) covers every folder named wildchat-*: they
hold copies of real ChatGPT user conversations converted to .curt. ODC-BY
covers the Database only. Section 2.4 does not clear privacy, data-protection
or personality rights in the individual conversations, and the converted
files still carry the dataset's hashed_ip, header (user-agent), country and
state metadata. Treat them as private, unfiltered user data: do not re-host,
do not quote them, do not commit them.

The other folders are synthetic and contain no real content:
  synthetic/  generated in code from fixed templates (exports for every
              source the app can ingest, plus two zips)
  edge/       generated in code, hand-built edge-case .curt files

Source folder on this machine:
  ${wild.dir}
`
}

function hashTree(root) {
  const h = crypto.createHash('sha256')
  for (const rel of listFiles(root)) {
    if (rel === MANIFEST_NAME) continue
    h.update(rel).update('\0').update(fs.readFileSync(path.join(root, rel))).update('\0')
  }
  return h.digest('hex')
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  const wild = profileWildchat(opts.from)
  resetOut(opts.out)

  const wildchat = buildWildchatSplits(wild, opts.out, opts.link)
  const allRows = expectedRows(wild.files)
  const manifest = {
    kind: 'deskcurt-e2e-corpus',
    schemaVersion: SCHEMA_VERSION,
    seed: SEED,
    generatedAt: new Date().toISOString(),
    source: {
      dataset: 'allenai/WildChat-1M (first 1000 rows of parquet shard 0)',
      converter: 'curt-wildchat',
      dir: wild.dir,
      files: wild.files.length,
      bytes: wild.files.reduce((n, f) => n + f.bytes, 0),
      license: 'ODC-BY — see NOTICE.txt; never committed'
    },
    splits: {
      wildchatAll: wildchat.all,
      wildchatByModel: wildchat.byModel,
      wildchatByLanguage: wildchat.byLanguage,
      wildchatLongThreads: wildchat.longThreads,
      wildchatLarge: wildchat.large,
      wildchatRedacted: wildchat.redacted,
      synthetic: buildSynthetic(path.join(opts.out, 'synthetic')),
      edge: buildEdge(path.join(opts.out, 'edge'))
    },
    stats: wildchat.stats,
    probes: { search: searchProbe(allRows) }
  }
  fs.writeFileSync(path.join(opts.out, NOTICE_NAME), notice(wild))
  manifest.corpusHash = hashTree(opts.out)
  fs.writeFileSync(path.join(opts.out, MANIFEST_NAME), JSON.stringify(manifest, null, 2) + '\n')

  const s = manifest.splits
  const line = (label, v) => console.log(`  ${label.padEnd(34)} ${v}`)
  console.log(`build-corpus: wrote ${opts.out}`)
  line('wildchat-all', `${s.wildchatAll.files} files, ${s.wildchatAll.rows} rows`)
  for (const g of s.wildchatByModel) line(`by-model/${g.model}`, g.files)
  line('by-language', s.wildchatByLanguage.map((g) => `${g.language ?? 'other'}:${g.files}`).join(' '))
  line('long-threads', s.wildchatLongThreads.files)
  line('large', s.wildchatLarge.files)
  line('redacted', s.wildchatRedacted.files)
  line('synthetic', `${Object.values(s.synthetic.bySource).reduce((a, b) => a + b, 0)} conversations + ${Object.keys(s.synthetic.zips).length} zips`)
  line('edge', `${s.edge.files} files (${s.edge.expected.converted} converted, ${s.edge.expected.failed} failed, ${s.edge.expected.unsupported} unsupported)`)
  line('corpusHash', manifest.corpusHash)
}

main()
