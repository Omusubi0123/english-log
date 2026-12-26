# English Log

A private, single-owner journal of English corrections, usage statistics and phrases.
It is one dependency-free Worker (`dist/server/index.js`) that serves both the UI and a
JSON API, with all data in a D1 database.

## Requirements and commands

Node.js 22.13 or later (tests and the demo use the built-in `node:sqlite`). There is nothing to install.

| Command | Purpose |
| --- | --- |
| `npm run build` | Writes `dist/server/index.js` and `dist/drizzle/*.sql`. Same source, same bytes. |
| `npm test` | Builds, then runs all tests against the built Worker and in-memory SQLite. |
| `npm run demo` | Local preview with synthetic data at `http://127.0.0.1:8787`. |
| `npm run demo:empty` | The same preview with no data, to see the empty states. |

Set `PORT` to change the demo port. The demo server refuses to start without its `--demo`
flag, listens on loopback only, and discards everything when it stops. Neither the
demo data nor the in-memory database is part of the production bundle.

## Hosting

1. Run `npm test`, then deploy `dist/`. The entry point is `dist/server/index.js`, an ES
   module exporting `default { fetch(request, env, ctx) }`.
2. Bind a D1 database as `DB`.
3. Apply `dist/drizzle/*.sql` in filename order before the first request. Each file holds
   one statement. The Worker never changes the schema; without it the API answers
   `503 schema_missing`.
4. **Restrict the site to its owner before adding data.**

If `.openai/hosting.json` exists, the build copies it to `dist/.openai/hosting.json`. It is
supplied by the host and is not included here.

| Name | Kind | Required | Meaning |
| --- | --- | --- | --- |
| `DB` | D1 binding | yes | The only data store |
| `TIME_ZONE` | variable | no | IANA zone that decides "today". Default `Asia/Singapore` |
| `APP_ORIGIN` | variable | no | Public origin, e.g. if a proxy changes the host the Worker sees |

The app itself needs no secrets. If the host needs a token for unattended calls, keep it in
the scheduler's secret store, never in this repository.

### Trust boundary

The Worker has **no authentication of its own**. Anyone who can reach it can read and write
everything, so the host must allow only the owner and the owner's service calls. A service
call may arrive without a user header, so the Worker cannot tell it from an anonymous one.

As a second layer, writes with browser headers must be same-origin: `Sec-Fetch-Site` must be
`same-origin`, or, if that header is absent, `Origin` must match the site or `APP_ORIGIN`.
Requests with neither header are treated as service calls. This protects the owner's
browser session from other websites; it does not replace access control.

## API

Requests and responses are JSON. Writes need `Content-Type: application/json`.

### `POST /api/daily`

Creates or replaces one day. Returns `201` for a new date and `200` for a replacement.

```json
{
  "date": "2025-01-15",
  "wordCount": 120,
  "reviewedMessages": 8,
  "correctedMessages": 1,
  "summary": "冠詞の抜けが1件ありました。",
  "coverage": "complete",
  "corrections": [
    {
      "id": "2025-01-15-001",
      "original": "I opened issue.",
      "corrected": "I opened an issue.",
      "reason": "数えられる単数名詞には冠詞が必要です。",
      "category": "冠詞"
    }
  ],
  "phrases": [
    {
      "id": "2025-01-15-p001",
      "japanese": "念のため確認させてください",
      "english": "Just to double-check",
      "category": "確認",
      "example": "Just to double-check, is the meeting at three?"
    }
  ]
}
```

```sh
curl --fail-with-body -X POST "$ENGLISH_LOG_URL/api/daily" \
  -H 'Content-Type: application/json' \
  --data-binary @private/daily.json
```

Add whatever authentication header your host requires. `private/` is ignored by Git.

Rules:

- Every property is required except `example`. Unknown properties are rejected.
- `date` is a real date, at most one day after today in `TIME_ZONE`.
- Counts are integers from 0. `correctedMessages` cannot exceed `reviewedMessages`, and must
  be at least 1 if there are corrections. One message may have several corrections.
- `coverage: "partial"` means only some of the day's conversations were counted. The UI
  marks the day and never presents it as a full total.
- Send a day with zeros when nothing was written. A day that is never sent shows as
  "no record", which is not the same as zero.
- Ids are 1-128 characters of `A-Z a-z 0-9 . _ : -`, unique within the request.
- Limits: 1 MB body, 500 corrections, 200 phrases, 4,000 characters per sentence,
  explanation or summary, 500 per phrase, 1,000 per example, 80 per category.
- Use the same category spelling every day; the ranking groups by exact text.

What a repeated or changed post does, all in one transaction:

- The day's numbers, summary and corrections are replaced. Other days are untouched.
- Phrases accumulate. Leaving one out does not delete it, and its status is always kept.
- Phrases are matched by English text, ignoring case, spacing, quote style and end
  punctuation. A match under a different id only fills in a missing example.
- The same phrase id on the same date edits that phrase. On another date with different
  text it is a new phrase, stored as `<id>@<date>`.

### Other endpoints

| Request | Result |
| --- | --- |
| `GET /api/daily?date=YYYY-MM-DD` | `{ day }` with corrections and the phrases added that day, or `404` |
| `GET /api/days` | `{ timeZone, today, days }` with counts per category, without sentences |
| `GET /api/phrases` | `{ phrases }`, newest first |
| `PATCH /api/phrases/:id` | Body `{ "status": "new" \| "learned" \| "later" }`, returns `{ phrase }` |
| `GET /api/export` | Full backup as a download. The データ page can import it, including statuses |

### Errors

```json
{ "error": { "code": "invalid_payload", "message": "...", "details": [{ "path": "$.date", "message": "..." }] } }
```

| Status | Codes |
| --- | --- |
| 400 | `invalid_payload`, `invalid_json`, `invalid_date`, `invalid_id` |
| 403 | `cross_origin` |
| 404 | `day_not_found`, `phrase_not_found`, `not_found` |
| 405, 413, 415 | `method_not_allowed`, `body_too_large`, `unsupported_media_type` |
| 409 | `write_conflict` (retry), `phrase_id_conflict` (change the id) |
| 500, 503 | `internal_error`, `database_unavailable`, `schema_missing` |

Logs contain only the error code, never request content or driver messages.

## How numbers are defined

- **Correction rate** = corrected messages / reviewed messages, summed over the period. With
  no reviewed messages it is "no data", not 0%.
- **Category share** = corrections in the category / all corrections in the period.
- **7 / 30 days** are the most recent calendar days, including today.
- **Heatmap levels** are quartiles of the days with at least one word in the shown range; the
  legend prints the exact ranges.

## Phrases by date

フレーズ has three modes: 一覧, カレンダー and 練習. The calendar shows how many phrases were
added on each date, after the current filters, and selecting a date lists only those. A
phrase belongs to the earliest date it was recorded on, so a repeat adds nothing to later dates.

The selection is part of the URL (`#/phrases?mode=calendar&date=YYYY-MM-DD`), so reloading
and the browser's back button work. Without a usable date, all phrases are listed.

## Keyboard

| Where | Keys |
| --- | --- |
| Journal and phrases | `/` search |
| Calendar | Arrows, `Home` / `End`, `PageUp` / `PageDown`, `Enter` |
| Heatmap | Arrows, `Home` / `End`, `Enter` |
| Charts | `←` `→`, `Home` / `End` |
| Practice | `Space` reveal, `←` `→` move, `L` learned, `P` practice later, `S` shuffle |

## Layout

```
drizzle/       Ordered schema migrations, one statement each
scripts/       Build, demo server, in-memory D1 stand-in
src/shared/    Date helpers used by both sides
src/server/    Routing, validation, D1 queries
src/client/    HTML, CSS and ES modules: views, components, pure logic in lib/
tests/         Node test runner suites and synthetic fixtures
```

`.gitignore` covers `dist/`, `.local/`, `private/`, `data/`, databases, exports and env files.
Nothing is stored in the browser.
