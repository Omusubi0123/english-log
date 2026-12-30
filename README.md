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
| `APP_ORIGIN` | variable | with `AUTH_MODE` | Public origin, e.g. if a proxy changes the host the Worker sees. With `AUTH_MODE`, the only origin served |
| `AUTH_MODE` | variable | no | Leave unset on Sites and locally. `cloudflare-access` turns on the token check below |
| `ACCESS_TEAM_DOMAIN` | variable | with `AUTH_MODE` | `<team>.cloudflareaccess.com`, without `https://` |
| `ACCESS_AUD` | variable | with `AUTH_MODE` | The Access application's audience tag, 64 hexadecimal characters |

The app itself needs no secrets. If the host needs a token for unattended calls, keep it in
the scheduler's secret store, never in this repository.

### Trust boundary

Without `AUTH_MODE`, the Worker has **no authentication of its own**. Anyone who can reach it
can read and write everything, so the host must allow only the owner and the owner's service
calls. A service call may arrive without a user header, so the Worker cannot tell it from an
anonymous one. With `AUTH_MODE`, it also verifies the host's token; see
[Cloudflare deployment](#cloudflare-deployment).

As a second layer, writes with browser headers must be same-origin: `Sec-Fetch-Site` must be
`same-origin`, or, if that header is absent, `Origin` must match the site or `APP_ORIGIN`.
Requests with neither header are treated as service calls. This protects the owner's
browser session from other websites; it does not replace access control.

## Cloudflare deployment

An alternative to Sites: your own Cloudflare account with Workers, D1 and Access, at
`https://english-log.example.com`. The same build runs on both, and Sites ignores the files
used here. The setup is meant for the free plans; check their current limits.

`wrangler.example.jsonc` is the template. It disables the `workers.dev` address, preview URLs
and stored request logs. Your filled-in copy, `wrangler.jsonc`, is ignored by Git.

1. The zone `example.com` must be active in your Cloudflare account, with no existing DNS
   record for `english-log`. Turn on **Always Use HTTPS**; the Worker refuses plain HTTP.
2. In Zero Trust, create the Access application **before the first deployment**: type
   self-hosted, domain `english-log.example.com`, no path, so that it covers everything.
   - Add an **Allow** policy that includes only your own email address.
   - For unattended calls, create a service token and add a separate policy with the action
     **Service Auth** that includes only that token.
   - Do not add a **Bypass** policy.
   - Note the application's audience (AUD) tag and your team domain.
3. Copy the template, sign in and create the database:

   ```sh
   cp wrangler.example.jsonc wrangler.jsonc
   npx wrangler login
   npx wrangler d1 create english-log
   ```

   If Wrangler offers to edit the configuration, decline. Replace every `REPLACE_WITH_` value
   in `wrangler.jsonc` with the account id, database id, team domain and audience tag. These
   are identifiers, not secrets; no credential belongs in the file.
4. Test, create the schema and deploy. Wrangler runs `npm run build` itself.

   ```sh
   npm test
   npx wrangler d1 migrations apply DB --remote
   npx wrangler deploy --dry-run
   npx wrangler deploy
   ```

5. In a private window, check that the site asks you to sign in. Then check that this does
   not return any data:

   ```sh
   curl -i https://english-log.example.com/api/days
   ```

6. Move the data: export it on the old site's データ page and import the file on the new one.
   Compare the totals. Keep the old site until you are satisfied; the two do not synchronise,
   so point scheduled posts at only one of them.

Service calls send the service token to Access, which replaces it with a signed token for the
Worker. Keep both values in the scheduler's secret store:

```sh
curl --fail-with-body -X POST "https://english-log.example.com/api/daily" \
  -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" \
  -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET" \
  -H 'Content-Type: application/json' \
  --data-binary @private/daily.json
```

### What the Worker checks

Access decides who may enter. With `AUTH_MODE=cloudflare-access` the Worker also verifies,
for every page, asset and API call, that Access really handled the request:

- The address is exactly `APP_ORIGIN`.
- `Cf-Access-Jwt-Assertion` holds an RS256 token signed by a key published at
  `https://<ACCESS_TEAM_DOMAIN>/cdn-cgi/access/certs`, for this issuer and audience, and not
  expired. Other identity headers and cookies are ignored.
- No email is required, because service tokens have none. Any identity your Access policies
  admit has full access.

Keys are kept in memory for up to an hour and fetched again if a token names an unknown key,
at most once a minute. A missing or malformed setting, an unknown `AUTH_MODE`, or
unavailable keys refuse the request. Removing `AUTH_MODE` turns the check off, so leave it set.

## Discord and vocabulary

単語集 (`#/vocabulary`) lists English–Japanese pairs taken from the owner's posts in one Discord
channel. It is separate from フレーズ. The same Worker reads Discord over REST from a cron
trigger, so no other machine is needed. This applies to direct Cloudflare deployments only.

Two parts work independently:

- **Import and daily report:** the cron trigger reads one study channel over REST.
- **Replies:** one SQLite-backed Durable Object keeps a Gateway connection and answers messages
  directed at the bot in any channel or thread of the configured server.

### What gets imported

One entry per line. A pair is split at a single colon (`:` or `：`), in either order:

```
- rationale：根拠
- look into：〜を調査する
- これは当然だ：This is natural.
- 互いに足を引っ張り合う：hold each other back
```

- Inline Markdown emphasis is removed.
- Wrong examples (`× …`, `❌ …`, `NG: …`, struck-through text) and supplements (`※`, `補足：`,
  `例：`) are kept only as notes on the entry, or the entry above; never as vocabulary. A note with
  no entry above it is dropped and counted as skipped.
- Japanese annotations such as `permit（動詞）` move to the note.
- A line in one language, or one that cannot be split safely (several colons, two English sides),
  is kept unchanged with the other side empty, to be translated.
- A line with indented list items below it is their heading and is not registered; each item is.
- A line without a list marker is accepted only if it is short (at most 12 English words or 60
  Japanese characters a side), has no more than one sentence and is not a label. Short ordinary
  chatter can therefore be picked up.
- Lines with links or mention markup, headings, quotes, tables and code blocks are not registered.

Only the owner's posts are read; whole messages are not stored. An entry is dated by when it was
first posted, in `TIME_ZONE`. Repeating or re-importing it changes nothing. Edits and deletions
made after a message was imported are not picked up.

### Missing translations

With `DISCORD_VOCAB_AI_ENABLED` set to `true` (if unset, `DISCORD_AI_ENABLED` decides) and the
`AI` binding, each cron run or manual sync fills at most 5 entries using
`@cf/zai-org/glm-4.7-flash`, at most 40 calls of 1,000 output tokens a UTC day. Invalid or missing
answers are retried later; valid ones in the same batch are kept. The model receives only each term and its
note. Filled sides are marked **AI補足**; remarks with no honest translation get an **AI用法メモ**
instead. The source side is never changed. There is no other provider. The call cap is meant to
stay inside the free Workers AI allocation, but that allocation is shared by the account and is not
checked here; confirm current figures. On a paid plan, excess usage is billed.

The daily report waits while translations are progressing. If AI is off, the daily limit is used
up or entries have failed three times, it is sent with the number still missing.

### Direction looked up, and practice

The left side of a pair is the word that was looked up, so `rationale：根拠` is 英→日 and
`根拠：rationale` is 日→英. A one-language line counts as that language; a pair seen both ways is
両方; anything unclear is 未確認. Cards ask in this direction by default (two cards for 両方, 日→英
for 未確認), or in one fixed direction.

### Rereading after the parser change

Apply all migrations (through `0015`) before deploying this version. Then send
`{"reparse": true}` to `/api/discord/sync` once. The cron trigger continues it page by page until
`vocabulary.reparsing` is `false` in the status. Later requests do not restart it. Nothing is
deleted: existing rows gain only a missing note or direction, and a row the old parser made from a
heading line is hidden. Text, translations and "known" checks are kept, even if the new parser
would read the line differently. Rows whose message no longer exists stay 未確認. A translated
one-language entry and a later explicit pair are separate rows.

### How the import runs

Each cron run reads at most one page of 50 messages, newest first, going back.

- **First import:** continues to the start of the channel, without any report.
- **Daily:** after 22:00 in `TIME_ZONE`, it reads back to where the previous import ended, then
  posts counts and a link to the report channel. No report is sent for an unfinished import.
  After an outage it continues from where it stopped.

A report that Discord accepted but the Worker could not record may, rarely, be posted twice.

### How replies work

| Message (from any member, not a bot) | Response |
| --- | --- |
| Mentions the bot in its text | A reply in the same channel or thread |
| Mention only, no text | A greeting |
| Reply to the bot without a mention in its text | A 🐢 reaction |

Forwards, hand-typed `>` quotes, role mentions, `@everyone` and direct messages get no response.
Messages sent while disconnected are answered only if Discord replays them on resume.

With AI on, only the text of that one message is sent to the model: no history, stored data or
tools. The model is `@cf/meta/llama-3.1-8b-instruct-fast` (or `@cf/zai-org/glm-4.7-flash`; other
values fall back to the first), with at most 300 output tokens and 20 calls per UTC day. Beyond
that, or with AI off, the bot says it received the message but cannot answer.

### Free allowances

An open Gateway connection keeps the Durable Object running all day, about 11,000 GB-s at 128 MB.
The Workers Free daily duration allowance (13,000 GB-s at the time of writing) is **shared by
every Durable Object in the account**, so little is left for others. The Workers AI free
allocation is shared by the whole account too. This project checks neither; confirm the current
figures before deploying. On the Free plan usage stops at the limit, which would stop replies;
**on a paid plan, excess usage is billed.** The 20-call cap limits only this bot.

### Setup

1. In the Discord developer portal, under **Bot**, turn on **Message Content Intent**.
2. Give the bot **View Channel** and **Read Message History** in the study channel; **View
   Channel** and **Send Messages** in the report channel; and wherever it should respond, **View
   Channel**, **Send Messages**, **Send Messages in Threads**, **Read Message History** and **Add
   Reactions**.
3. In `wrangler.jsonc`, copy the `vars`, `triggers`, `durable_objects`, `migrations` and `ai`
   entries from `wrangler.example.jsonc` and fill in the ids (Discord's developer mode:
   right-click, Copy ID). Leave `DISCORD_GATEWAY_ENABLED` as `false` for now.
4. Deploy, then add the token as a secret. Never put it in a file.

   ```sh
   npm test
   npx wrangler d1 migrations apply DB --remote
   npx wrangler deploy
   npx wrangler secret put DISCORD_BOT_TOKEN
   ```

5. Optionally answer an older mention in the casual channel (below), **before** the next step.
6. Set `DISCORD_GATEWAY_ENABLED` to `true`, deploy again and check the status.

Stop any other program that answers for the same bot, or mentions get two answers.

```sh
curl --fail-with-body "https://english-log.example.com/api/discord/status" \
  -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" \
  -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET"
```

It reports `vocabulary.backfillComplete`, `total` and `skippedLines`, `lastReportDate` and
`gateway`. Only `"status": "ready"` with `"connected": true` means the connection is live.
`halted` means Discord refused the token or intents: fix the cause, then deploy with a new
`DISCORD_GATEWAY_REVISION` value. Asking for the status never starts a connection.

To drive the import by hand, call the sync endpoint. One call reads at most one page, and it never
posts the daily report.

```sh
curl --fail-with-body -X POST "https://english-log.example.com/api/discord/sync" \
  -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" \
  -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET" \
  -H 'Content-Type: application/json' \
  --data '{}'
```

`POST /api/discord/gateway/start`, with the same headers and no body, starts the Gateway now
instead of waiting for the cron trigger.

`--data '{"messageId":"<id>"}'` also answers that one mention of the bot by the owner in the casual
channel. Do not use it for a message the Gateway has already answered. `status` is `ok`, `error`
(see `errors`), `busy` (try again in a minute), `rate_limited` or `disabled`.

| Name | Kind | Meaning |
| --- | --- | --- |
| `DISCORD_BOT_TOKEN` | secret | Without it nothing contacts Discord |
| `DISCORD_GUILD_ID` | variable | The only server that is served |
| `DISCORD_INFO_CHANNEL_ID` | variable | Study notes to import |
| `DISCORD_REPORT_CHANNEL_ID` | variable | Where the daily summary is posted |
| `DISCORD_MENTION_CHANNEL_ID` | variable | Casual channel, for named or polled replies |
| `DISCORD_OWNER_ID` | variable | The only author whose posts are imported |
| `DISCORD_BOT_ID` | variable | Optional; asked from Discord if unset |
| `DISCORD_GATEWAY_ENABLED` | variable | `true` connects the Gateway. Default off |
| `DISCORD_GATEWAY_REVISION` | variable | Change to retry after `halted` |
| `DISCORD_MENTIONS_ENABLED` | variable | Polled replies, see below. Default on; `false` in the template |
| `DISCORD_AI_ENABLED` | variable | `true` allows AI replies. Default off |
| `DISCORD_AI_MODEL` | variable | See above |
| `DISCORD_AI_DAILY_LIMIT` | variable | Gateway calls a day, at most 20 |
| `DISCORD_GATEWAY` | Durable Object binding | Needed for the Gateway |
| `AI` | Workers AI binding | Needed only for AI replies |

The import needs every channel and owner id; a missing or malformed one stops it
(`discord_misconfigured`). The Gateway needs only the token and server id.

**Polled replies** are the older alternative without the Gateway. Unless
`DISCORD_MENTIONS_ENABLED` is `false`, the cron run answers only the owner's mentions, in the three
configured channels, starting with the last 24 hours of the casual channel. This is ignored while
the Gateway is enabled. Polled and named replies count their 20 AI calls a day separately from the
Gateway's.

The vocabulary is included in `/api/export`, but the データ page does not import it. To rebuild
it, import from Discord into an empty database.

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
| `GET /api/vocabulary` | `{ vocabulary }`, newest post date first |
| `PATCH /api/vocabulary/:id` | Body `{ "learned": true \| false }`, returns `{ entry }` |
| `POST /api/discord/sync` | One bounded Discord run; see [Discord and vocabulary](#discord-and-vocabulary) |
| `GET /api/discord/status` | Import, report and Gateway state, without identifiers |
| `GET /api/export` | Full backup as a download. The データ page can import it, including statuses |

### Errors

```json
{ "error": { "code": "invalid_payload", "message": "...", "details": [{ "path": "$.date", "message": "..." }] } }
```

| Status | Codes |
| --- | --- |
| 400 | `invalid_payload`, `invalid_json`, `invalid_date`, `invalid_id` |
| 401 | `access_token_missing`, `access_token_invalid` (only with `AUTH_MODE`) |
| 403 | `cross_origin`, `unexpected_host` (only with `AUTH_MODE`) |
| 404 | `day_not_found`, `phrase_not_found`, `not_found` |
| 405, 413, 415 | `method_not_allowed`, `body_too_large`, `unsupported_media_type` |
| 409 | `write_conflict` (retry), `phrase_id_conflict` (change the id) |
| 500, 503 | `internal_error`, `database_unavailable`, `schema_missing` |
| 503 | `access_misconfigured`, `access_keys_unavailable` (only with `AUTH_MODE`) |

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
src/server/    Routing, validation, Access token check, D1 queries
src/client/    HTML, CSS and ES modules: views, components, pure logic in lib/
tests/         Node test runner suites and synthetic fixtures
```

`.gitignore` covers `dist/`, `.local/`, `private/`, `data/`, databases, exports and env files.
Nothing is stored in the browser.
