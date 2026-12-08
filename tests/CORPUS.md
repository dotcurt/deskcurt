# The E2E corpus (`tests/corpus/`)

A local-only corpus for the large-library and edge-case specs
(`tests/e2e/40-corpus-scale.e2e.ts`, `tests/e2e/41-corpus-edge.e2e.ts`).
It is **generated, never committed**: `tests/corpus/` is git-ignored, CI runs
without it, and the specs skip themselves unless it is present and
`DESKCURT_E2E_CORPUS=1`.

## Build and run

```sh
# from the repo root. Needs the WildChat sample next to the repo:
#   ../curt-wildchat/work/out-1k-fixed  (1000 .curt files from curt-wildchat)
node scripts/build-corpus.mjs                 # copies the WildChat files
node scripts/build-corpus.mjs --link          # hard-links instead (same volume)
node scripts/build-corpus.mjs --from <dir> --out <dir>

DESKCURT_E2E_CORPUS=1 E2E_RUN=corpus npx playwright test \
  tests/e2e/40-corpus-scale.e2e.ts tests/e2e/41-corpus-edge.e2e.ts
```

The generator wipes and rebuilds its output folder, is seeded, and produces
the same bytes on every run: `manifest.json` carries a `corpusHash` (sha256
over every file's path and content) so two runs can be compared — only
`generatedAt` differs. It reads the WildChat source folder read-only. Without
the source folder it exits 1 and prints how to produce it with
[curt-wildchat](https://github.com/dotcurt/curt-wildchat).

## What is in it

`manifest.json` is the truth for every count below; the specs read it rather
than hard-coding numbers.

| Folder | What | Files (this sample) |
|---|---|---|
| `wildchat-all/` | every source `.curt` | 1,000 |
| `wildchat-by-model/<model>/` | by `conversation.model` | `gpt-4-0314` 598, `gpt-3.5-turbo-0301` 402 |
| `wildchat-by-language/<language>/` | languages with ≥ 10 files, rest in `other/` | English 523, Chinese 232, Russian 63, French 26, Korean 25, Spanish 22, Italian 14, Sotho 10, Nolang 10 |
| `wildchat-long-threads/` | `turns >= 10` | from the source |
| `wildchat-large/` | top 50 by bytes | 50 |
| `wildchat-redacted/` | `redacted: true` | 5 |
| `synthetic/` | generated in code, no real content | 250 conversations + 2 zips |
| `edge/` | generated in code, hand-built edge cases | ~70 files |

### Company and model: what the split can and cannot say

The user's ask was a split by AI company and model. On this sample:

- **Both models are OpenAI.** Every WildChat-1M record is a ChatGPT
  conversation (`provider: "openai"`); the only two models present are
  `gpt-4-0314` and `gpt-3.5-turbo-0301`. There is no second company in the
  real data, so `wildchat-by-model/` is a model split of one company.
- **The synthetic half adds Anthropic.** `synthetic/by-provider/` has
  `openai/` (ChatGPT exports), `anthropic/` (Claude Code transcripts and
  claude.ai exports), `wildchat/` (WildChat-shaped records — OpenAI models,
  kept apart because the app labels them as their own source) and `pasted/`.
  A file counts as Anthropic when its content stands in for a Claude
  conversation and OpenAI when it stands in for a ChatGPT one. It is a split
  on disk, not in the app: the index records the import `source`
  (`chatgpt`, `claude-code`, `claudeai`, `wildchat`, `curt`, `pasted`) and
  never the company or the model.
- **Sources without a file door.** `pasted/` holds `.txt` files that the
  IMPORT button refuses ("plain text — use Paste import"); the specs feed
  them to the PASTE door. `openwebui` is a declared source with no ingest
  path in this build, so it has no population.

### Synthetic half

Deterministic, from fixed word lists and a seeded PRNG; every message says it
is synthetic. 60 ChatGPT exports, 40 WildChat-shaped records, 40 Claude Code
sessions, 40 claude.ai exports, 40 prebuilt `.curt` and 30 pasted texts, with
varied titles, dates (2023–2026) and message counts (1–24). Plus
`zips/chatgpt-300.zip` (300 conversations in one `conversations.json`) and
`zips/mixed.zip` (every unit kind the zip sweep knows, plus two broken
entries and three it must skip).

### Edge half

- **Slug collisions:** same slug from different titles, the same title on
  three dates, two files with one title + message count + createdAt (the
  app's dedup key — the second overwrites the first).
- **Titles:** CJK, Hangul, Japanese, Cyrillic, Arabic and Hebrew
  (right-to-left), bidirectional mixes, accented Latin (NFC and NFD file
  names), emoji-only, symbol-only, a right-to-left override character,
  zero-width characters, whitespace-only, empty, padded, multi-line, and one
  of exactly 300 characters — most of them used as the file name too.
- **Threads and bodies:** a 1-message thread, a 500-message thread (with
  tool and system messages), one 200 KB message, empty-content messages,
  control characters (C0, C1, format, private use).
- **Envelopes:** unknown extra fields, a BOM, minified, `\u`-escaped, and a
  `.curt` body behind a `.json` name.
- **Timestamps:** epoch 0, seconds in a milliseconds field, negative,
  fractional.
- **Windows device names as titles:** `nul`, `con`, `aux`, `com1`.
- `edge/invalid/`: files the doors must refuse (bad magic, wrong version,
  unknown role, missing timestamp, truncated, empty, no messages, a date out
  of range) and two they must skip (`.txt`, a nested zip).

`manifest.json → splits.edge.items` predicts each file's outcome
(`converted` / `failed` / `unsupported`), the reason, and for converted files
the library path the import should produce.

## License and privacy

`wildchat-*` holds **real user conversations** from
[WildChat-1M](https://huggingface.co/datasets/allenai/WildChat-1M), converted
by curt-wildchat.

> Contains information from WildChat-1M which is made available under the
> ODC Attribution License.

ODC-BY (§4.3) asks for that notice on any publicly used produced work;
`tests/corpus/NOTICE.txt` carries it. The license covers the *Database* only:
§2.4 does not clear privacy, data-protection or personality rights in the
individual conversations, and the converted files still carry the dataset's
`hashed_ip`, `header` (user-agent), `country` and `state` metadata. So the
stance is stricter than the license needs:

- generated locally, git-ignored, never committed, published or quoted;
- no conversation text leaves this machine through the specs — they assert on
  counts and on data they read at run time, and their annotations carry
  counts only;
- delete the folder when the work is done (`rm -r tests/corpus`).

`synthetic/` and `edge/` contain no real content.

## What the specs pin about the app

- A non-ASCII **source file name never survives import**: the library file
  is named from the title's ASCII slug. Latin letters with diacritics drop
  out (`Café Crème Brûlée` → `caf-cr-me-br-l-e.curt`); a non-Latin title
  becomes `untitled-<YYYYMMDD>.curt`. The row keeps the exact title.
- **Search** is SQLite FTS5 with the default `unicode61` tokenizer over
  `title` + first 120 characters of the first user message. A run of letters
  is one token in every script: a CJK title is found whole or by a token it
  contains, never by a substring of a token.
