# Architecture

How quanthea is laid out and how the pieces talk to each other. The design is deliberately
simple: one Bun process, one SQLite file, one React SPA. The complexity budget goes to the parts
that deserve it: the spec, the access gate and the agent loop.

The spec format is in [dashboard-spec.md](dashboard-spec.md); alerts have their own,
[alert-spec.md](alert-spec.md), and reports theirs, [report-spec.md](report-spec.md).

---

## 1. The big picture

```mermaid
flowchart LR
  subgraph Browser["Browser: React SPA"]
    Thread["Thread (chat stream)"]
    Dash["Dashboard renderer (ECharts)"]
    Lib["Library / Bin / Settings"]
  end

  subgraph Server["Bun process: Hono"]
    HTTP["http/ routes + auth middleware"]
    Agent["agent/ AI SDK loop + tools"]
    Gate["gate/ access levels + redaction"]
    Query["query/ executor: bind vars, guardrails, cache"]
    Conn["connectors/ postgres · mysql · clickhouse · trino · prometheus · elasticsearch · loki"]
    Dom["dashboards/ alerts/ threads/ search/ settings/ auth/"]
    DB[("SQLite: data dir")]
    Jobs["jobs/ purge: bin, expired snapshots, old sends, old runs · alert evaluator · report scheduler"]
  end

  LLM["Model gateway (Anthropic / OpenAI / OpenAI-compatible)"]
  Sources[("Postgres · MySQL · ClickHouse · Trino · Prometheus · Elasticsearch · Loki · HTTP")]

  Thread -- "chat stream" --> HTTP
  Dash -- "run panel {id, vars}" --> HTTP
  Lib --> HTTP
  HTTP --> Agent
  HTTP --> Dom
  HTTP --> Query
  Agent -- tools --> Gate
  Agent -- tools --> Dom
  Agent <--> LLM
  Gate --> Query
  Query --> Conn
  Conn --> Sources
  Dom --> DB
  Jobs --> Dom
```

The two paths that matter:

- **Authoring** (costs tokens): thread → agent → tools → gate → query → connector. The model only
  ever receives what the gate returns.
- **Rendering** (no model): dashboard → `POST /api/panels/run` → query → connector → data frames
  → browser → ECharts. The gate is not involved because the output goes to a human who is allowed
  to see it (their role permits opening the dashboard).

## 2. Repository layout

```
.
├── apps/
│   ├── server/                      @quanthea/server
│   │   └── src/
│   │       ├── main.ts              bootstrap: config → migrate → jobs → Bun.serve
│   │       ├── app.ts               Hono app: middleware, /api routes, static SPA + fallback
│   │       ├── cli.ts               quanthea reset-admin and quanthea plugin, for whoever runs it
│   │       ├── services.ts          wires the services over one database; the bootstrap and tests
│   │       ├── accounts.ts          wires users, sessions, passwords and sign-in providers
│   │       ├── report-services.ts   wires the reports, their run questions and their bin
│   │       ├── conversation-bins.ts the bin's conversations of both kinds, as one
│   │       ├── config/              system settings: environment, config file, defaults
│   │       ├── provisioning/        apply the config file's connectors and settings
│   │       ├── lib/                 leaf utilities: errors, logger, ids, clock
│   │       ├── http/                route modules + middleware (auth, errors, request id)
│   │       ├── auth/                passwords, sign-in providers, sessions, MCP tokens, users,
│   │       │                        Principal
│   │       ├── agent/               AI SDK: provider factory, prompts, tools, run loop
│   │       ├── gate/                what the model may see: access levels, hidden columns, summaries
│   │       ├── mcp/                 the MCP server: the wire format, the read-only tools
│   │       ├── query/               executor: variable binding, guardrails, timeouts, result cache,
│   │       │                        errors made safe to show (QueryError.safeMessage)
│   │       ├── connections/         configured connectors: CRUD, sealed secrets, open instances, schema cache
│   │       ├── connectors/          registry + _shared/ + one folder per kind
│   │       │   ├── _shared/         the server's kit: the public kit plus its policy lists
│   │       │   ├── postgres/  mysql/  clickhouse/  trino/
│   │       │   ├── prometheus/  loki/
│   │       │   └── search/          Elasticsearch and OpenSearch: two kinds, one engine
│   │       ├── dashboards/          versions, validate, pin, copies, library, snapshots; queries/
│   │       │                        (builders, saved and raw queries) and panels/ (edits: data +
│   │       │                        chart, layout)
│   │       ├── alerts/              alert specs: validate, versions, mute, the state machine,
│   │       │                        evaluate one alert, replay over a past window
│   │       ├── reports/             report specs: validate, versions, runs over a period, messages
│   │       ├── threads/             threads, messages, plans (state machine)
│   │       ├── settings/            typed settings store (auth, gateway, retention, alerts, reports)
│   │       ├── secrets/             encrypt/decrypt credentials at rest
│   │       ├── notifications/       notification channels: one recipe per service, sending, the log
│   │       ├── plugins/             connector plugins: install, check, pin and load (quanthea plugin)
│   │       ├── usage/               the token ledger: one row per model step, kept past every purge
│   │       ├── jobs/                in-process jobs: the hourly purge, the alert evaluator, the
│   │       │                        report scheduler
│   │       └── db/                  bun:sqlite client, migrations, repositories
│   ├── web/                         @quanthea/web
│   │   ├── index.html
│   │   ├── vite.config.ts           dev proxy /api → :3000
│   │   └── src/
│   │       ├── main.tsx
│   │       ├── app/                 router, session, route guards, layout with nav rail or bar, error page
│   │       ├── routes/              thin route modules; compose features
│   │       ├── features/
│   │       │   ├── thread/          chat stream, plan card, diff and repair cards, composer, @mentions
│   │       │   ├── dashboard/       dashboard pane, variables bar, panels, inspector, snapshot menu, Ask and History
│   │       │   ├── snapshot/        a snapshot's page
│   │       │   ├── library/         search, connector and tag filters, cards with a live panel; the Snapshots tab
│   │       │   ├── bin/
│   │       │   ├── connectors/
│   │       │   ├── notifications/   Settings → Notifications: channels, tests, the webhook example
│   │       │   ├── alerts/          the alerts list, an alert's page, the rail's count, the settings
│   │       │   ├── alert-draft/     an alert thread's draft pane: condition sentence, replay, previews
│   │       │   ├── report-draft/    a report thread's draft pane: schedule sentence, preview, links
│   │       │   └── settings/        gateway, auth, retention
│   │       ├── charts/              view + datasets → ECharts option: preparations, tokens, maps
│   │       ├── ui/                  presentational primitives (Button, Card, Pill, Tabs, Switch…), brand
│   │       └── lib/                 typed API client (from shared contract), utils
│   └── site/                        @quanthea/site: the static website (Astro): the landing page,
│                                    pricing, and the docs read from docs/ in place
├── packages/
│   ├── tokens/                      @quanthea/tokens: the design tokens (tokens.css), CSS only,
│   │                                for the light and the dark scheme
│   ├── plugin-kit/                  @quanthea/plugin-kit: the connector kit, public types,
│   │                                a test kit and the conformance suite, and the frames and
│   │                                query languages every connector shares (frames.ts)
│   └── shared/                      @quanthea/shared  (isomorphic: browser + Bun)
│       └── src/
│           ├── spec/                dashboard and alert spec Zod schemas + types
│           ├── api/                 endpoint contracts (method, path, input, output)
│           ├── formatters/          named formatter library (pure functions)
│           ├── dataset/             the data contract: datasets, shapes, reshaping, from frames
│           ├── chart-recipes/       chart recipes by family, their schema, fill, samples
│           ├── queries.ts           query builders, saved queries, a thread's queries
│           ├── roles.ts             Role, capability matrix
│           └── index.ts
├── examples/
│   └── quanthea-plugin-sqlite/       an example connector plugin: read-only SQLite files
├── dev/                             docker-compose + seed data for local sources, the demo,
│                                    and screenshots/ (bun run screenshots)
├── evals/                           the eval cases: fixture, act, checks, rubric
├── docs/                            architecture, the specs, configuration, guide/ (the user
│                                    guide), screenshots/, brand, contributing, security
├── scripts/                         remark-check-formatted.mjs (the docs:check plugin)
├── AGENTS.md · CLAUDE.md            conventions for anyone writing code here
├── Dockerfile · .tool-versions      the image, and the Bun version CI and the image use
├── biome.json · knip.json · .dependency-cruiser.cjs · tsconfig.base.json
├── .remarkrc.mjs · commitlint.config.js · .releaserc.json · .husky/
└── .github/  dependabot.yml · workflows/quality.yml · workflows/release.yml ·
              workflows/nightly.yml · octocov.yml
```

## 3. Server modules and who may import whom

The allowed dependencies are enforced by `.dependency-cruiser.cjs`, which reads the server's rules
from `scripts/arch-server-rules.cjs`. The table summarizes them.

| Module               | Responsibility                                              | May import                                                                                                                  | Must not import                                                                                |
| -------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `lib/`               | errors, logger, ids, the task limiter                       | nothing internal                                                                                                            | everything else                                                                                |
| `connectors/<kind>/` | talk to one kind of source; return Frames                   | `connectors/_shared`, `lib`, `@quanthea/shared`, its own driver                                                             | other connector kinds, anything else in the app                                                |
| `query/`             | bind variables, enforce guardrails and scope, run, cache    | `connectors`, `lib`, shared                                                                                                 | everything else                                                                                |
| `gate/`              | turn query results and schemas into what the model may see  | `query`, `connectors/_shared`, `settings`, `lib`                                                                            | everything else                                                                                |
| `agent/`             | AI SDK loop, prompts, tool definitions                      | `gate`, `dashboards`, `threads`, `settings`, `lib`; types only from `alerts`, `reports`, `usage` and the Dashboards service | everything else, **`connectors`, `query`, `db`** above all                                     |
| `mcp/`               | the MCP wire format and its read-only tools                 | `gate`, `lib`, shared; types only from `dashboards`, `alerts` and `reports`                                                 | everything else, **`connectors`, `query`, `db`** above all                                     |
| `dashboards/`        | validate, store, pin and run specs                          | `db`, `query`, `lib`, shared; connectors through injected functions                                                         | everything else                                                                                |
| `alerts/`            | validate, store, evaluate and replay alert specs            | `db`, `query`, `dashboards`, `lib`, shared; the rest injected                                                               | everything else                                                                                |
| `reports/`           | validate, store and run report specs on a schedule          | `db`, `query`, `dashboards`, `lib`, shared; the rest injected                                                               | everything else                                                                                |
| `threads/`           | threads, messages, plans                                    | `db`, `lib`, shared                                                                                                         | everything else                                                                                |
| `settings/`          | typed settings sections; the model key, sealed              | `db`, `secrets`, `lib`, `connectors/_shared` (addresses), `dashboards/queries` types, shared                                | everything else                                                                                |
| `usage/`             | the token ledger                                            | `db`, `lib`, shared                                                                                                         | everything else                                                                                |
| `connections/`       | configured connectors: CRUD, sealed secrets, open instances | `db`, `secrets`, `connectors`, `gate`, `query` types, `lib`                                                                 | `http`, `auth`, `agent`                                                                        |
| `db/`                | the only user of `bun:sqlite`                               | `lib`                                                                                                                       | —                                                                                              |
| `http/`              | validate, authorize, call services, stream                  | services, `agent`, `auth`                                                                                                   | `connectors`, `db`, `query`, `secrets`                                                         |
| `auth/`              | sessions, passwords, sign-in providers, Principal           | `settings`, `secrets`, `db` via repositories, `lib`                                                                         | `agent`, `http`                                                                                |
| `provisioning/`      | apply the configuration file; what it manages               | `config`, `connections`, `db`, `secrets` types, `lib`                                                                       | `http`, `agent`                                                                                |
| `notifications/`     | notification channels, their recipes, sending, the log      | `db`, `secrets`, `lib`, `connectors/_shared` (addresses), shared                                                            | everything else                                                                                |
| `jobs/`              | the purge, the alert evaluator, the report scheduler        | `lib`; types only from the services it is handed                                                                            | everything else                                                                                |
| `plugins/`           | install, check and load connector plugins                   | `config`, `connectors/_shared`, `connectors/registry`, `lib`                                                                | everything else: no `db`, `secrets` or `gate`, so the plugin commands need no database or keys |

Library ownership rules: only `agent/` imports `ai` or `@ai-sdk/*`, and only `db/` imports
`bun:sqlite`. Each connector kind owns its driver: `postgres` and `mysql2` in their folders, and
the kit's HTTP client for every kind that speaks HTTP. Only the sign-in routes
(`http/routes/auth-routes.ts` and `provider-routes.ts`) import `hono/cookie`, so no other route
can set a session cookie.

The import rules keep `agent/` away from connectors, queries and the database, but they do not
make it safe alone. The run context hands the agent the Dashboards, Alerts and Reports services,
whose test runs and replays return raw frames. Each tool passes those results through `gate/`
(`modelTestResult`, `modelAlertCheck`, `modelAlertReplay`) before the model sees them, and the
gate's leak tests check that every one of those paths drops hidden fields.

`mcp/` is held to the same rules as `agent/`, for the same reason: what calls it is a model. It
imports the gate and `lib/`, and takes the Dashboards, Alerts and Reports services as types
only. Its tools read data through the gate's own methods (`testQuery`, `readOperations`,
`panelResult`, `alertCheck`, `describe`), so no tool holds a raw frame (section 10, "The MCP
endpoint").

## 4. Web modules

- `routes/` compose features. Features never import routes (rule `features-not-to-routes`).
- Features reach each other only through their `index.ts(x)`
  (`features-talk-through-their-index`). A feature's screens are exported from its `screens.ts`
  instead, which routes load with React Router's `lazy` when the route first opens: loaders and
  actions stay in the first chunk, each feature's screens are a chunk of their own
  (`<feature>-screens`), and React, React Router and Zod are chunks of their own too, which
  browsers keep across releases (`vite.config.ts`). The thread screen draws its draft with the
  `DashboardCanvas` and `usePanelRunData` that `features/dashboard` exports, so a draft renders
  exactly like a pinned dashboard.
- `charts/` is the only place that imports ECharts (`echarts-only-in-charts`). It exposes
  `<Chart spec={panel} frames={frames} />` and nothing about ECharts leaks out.
- `@ai-sdk/react` is used only in `features/thread` (`ai-react-only-in-thread`).
- **Thread screen.** The conversation streams through `useChat`, which posts only the new message
  to `/api/threads/:threadId/chat`; the server holds the conversation. The conversation follows
  its end while the person is there; once they scroll up to read, it stays where they are, and a
  button at its foot says what arrived below ("2 new messages", or "More below" while the latest
  grows) and goes to the end. Sending a message goes to the end again. Ask about this, on a
  dashboard and on a report run, does the same (`ui/use-follow-end.ts`). Approving a plan, undoing
  and pinning go through the route action, and approving then continues the assistant message.
  The version the draft pane shows lives in `?v=`, so a reload or a shared link keeps it. The draft can show alone, full screen, with `?view=draft` (`features/thread/thread-view.tsx`): a button in the draft's header opens it, and Thread goes back, as does the browser's Back. Under 900 px wide the screen has room for one pane, so the conversation shows alone and its header has Show the dashboard (alert, report). Ask about this panel goes back to the conversation. The new-thread screen is one question box in the middle of the screen, with a Past threads button at the top right. It opens a drawer from the right (from the top on a phone) that searches the titles, filters them by status (All; Live, a thread whose dashboard is pinned or whose alert or report is active, marked Pinned or Active; Drafts, every other one; `filterThreads` in `thread-list.ts`, in the browser), groups the threads by day, and moves one to the bin after asking. With Drafts on, Delete all my drafts asks in a dialog how many ("Move 12 drafts to the bin? You can restore them from the bin until they are purged.") and then moves every draft of the person to the bin at once (`POST /api/threads/drafts/bin`); others' threads are never counted or touched. A thread whose dashboard is pinned, or whose alert or report is active, can't be deleted: its bin button is disabled and says what to do first (`binBlocker`, such as "Deactivate its report first"). A link can fill the question box with `?prompt=` (or `?question=`), for any kind: control characters are dropped and the text is cut to 2,000 characters, and nothing is sent until the person sends it. It creates the thread and hands the first question over in `?ask=`, which the thread screen sends
  once and removes. Each question carries the browser's time zone.
- **What a conversation makes.** Above the question box, a switch picks A dashboard, An alert or
  A report (dashboard by default; `?make=alert` picks the alert, `?make=report` the report). The screen
  offers no example requests: they would name things the connected data may not have. The kind goes with the new thread and stays. The
  past threads drawer marks each thread with tiles, a bell or a page. In an alert thread, the conversation shows alert plan cards (Watch, Fires
  when, Checks, Notifies; approved like a dashboard plan) and, for each change the person made by
  hand, a "You changed it by hand" card with the versions and each field before and after. The
  agent's offer to show the alert on a panel is a card ("This watches the same thing as _Error rate
  by service_ on _Checkout incident_. Show it there?") with Link and Not now
  (`features/thread/link-card.tsx`). It submits to the alert page's action and reads the
  `/alerts/:alertId/links` resource route, so after a reload it says what was decided. An alert
  thread started from a panel (Create an alert on this) opens with a note naming the panel, its
  dashboard and version, with a link to it: `GET /api/threads/:id` returns the thread's `seed`.
- **The alert draft pane** (`features/alert-draft/`) replaces the dashboard draft pane in an alert
  thread. Its header has the title, the version pill (`v2 · draft`, or `active`), Send a test
  notification (the version's message to its channels as `alert.test`, filled from the replay's
  first firing), Activate (the refusal lists the issues), and once a version is active a link to
  `/alerts/:alertId`. Under it:

  - the condition as a sentence ("Fires when the error share of each service is above 2% for 5
    minutes, checked every minute"), each value a button that opens an inline editor. What it
    watches reads as the subject of the alert's title (the words before `above`, `per` and the
    like), else the compared column in words (`error_share` reads `error share`); its editor
    changes the column. A wait of `0m` reads "at once". A change reads "drops by at least 50%
    within 10 minutes", with one editor for the direction, the amount and its unit and one for the
    span, which keeps the window longer than it. A comparison with the past reads "is at least
    30% above its value a week earlier", with an editor for the amount, its unit and the side and
    one that picks an hour, a day or a week. A band reads "is more than 3 deviations from its mean
    of the last day", with an editor for the deviations and the side and one for the baseline
    (`history-editors.tsx`). Joined tests read one after the other, "for each
    service, the error share is above 2% and requests is above 100", each later part with an
    editor for the column it reads, and the first "and" or "or" with one that joins them the other
    way (`condition-sentence.tsx`, `test-editors.tsx`, `condition-tests.ts`). A ratio reads "the
    errors of each service, divided by the requests of the second query (0 when that is 0), is
    above 5%": what is divided is the first query's column in words, not the title's subject,
    with an editor for the column divided by and one for what a division by 0 reads
    (`ratio-editors.tsx`). The chart of a ratio draws the ratio against its threshold; the two
    sides are on other scales and are not drawn. The sentence changes values, never the number of
    parts nor a query: the agent adds and removes them;
  - the replay of the latest version over 7 days or 24 hours, from the alert pages' replay route,
    drawn by the alert chart of `charts/`, with the threshold as a dashed line and a handle at its
    right to drag (or move with the arrow keys). The chart draws the line where the threshold is
    shown, and the saved one as a faint line marked `was` once it moved. The value axis keeps
    both in view once the threshold is let go, and stays still under the pointer while it is
    dragged. A series keeps its colour as the threshold moves. Only the threshold of a threshold
    condition has a handle. A joined condition draws the threshold of its first part as a line.
    A change has no fixed line: the chart draws the limit its value must reach, the earlier point
    moved by the amount, as a dashed line that moves with the series, for the series that fired
    longest (`conditionLines`). A comparison with the past draws that limit and, dotted, the
    value a period before it is worked out from. A band is a shaded range between its edges at
    each evaluation, with a gap where the history was too little (`charts/alert-compared.ts`).
    Both are in the secondary ink, not a series colour, and the legend names them. While the
    threshold moves, the browser
    judges the replay's readings again with the shared rules (`replayUnder`), so the shading, the
    dots of the spikes too short to fire, the series list and the summary ("Would have fired 2
    times · 23 minutes in total · 1 spike too short to fire") follow at once. The chart reports
    its axes (`ValueAxis`) so the handle converts pixels to values without ECharts leaving
    `charts/`. The `$interval` chip in the card's header chooses the interval the lines are
    drawn at, as on the alert's page, and the sentence under the summary tells it from how often
    the alert is checked;
  - the series, one alert each, which would have fired and how often;
  - Notifies: the channels, when they hear, when the alert is quiet (below), and a preview per
    channel, drawn roughly as the
    service shows it (a Slack message with its coloured bar, a Discord embed, a Teams card, a
    PagerDuty incident line, an Alertmanager alert with its labels, a webhook's JSON), read from what the preview endpoint says each
    recipe would send and kept as plain text. The previews come through the
    `/threads/:threadId/alert-previews` resource route. Edit the message opens the template
    (title, body, fields) and refuses an unknown placeholder before saving.

  Every change saved here (a value of the sentence, the released threshold, the template) is a
  hand edit (`POST /api/threads/:id/alert-draft`): a new draft version, and the card in the
  conversation that the agent reads next turn.
- **A report thread** shows report plan cards (Runs, Covers, Compares, Shows, See also, Sends
  to; approved like a dashboard plan) and the same "You changed it by hand" cards. **The report
  draft pane** (`features/report-draft/`) replaces the dashboard draft pane there. Its header has
  the title, the version pill (`v2 · draft`, or `active`), Send a test now (the version's message
  to its channels, marked as a test), Activate (the refusal lists the issues), and once a version
  is active a link to `/reports/:reportId`. Under it:

  - the schedule as a sentence ("Every Monday at 08:00 Europe/Zurich, covering the previous week,
    compared with the week before. Next run Mon 13 Oct, 08:00."), each value a button that opens
    an inline editor (the editor of the alert pane's sentence): the weekday or the day of the
    month, the time, the time zone, the period and the comparison. The next run is computed in
    the browser with the shared `nextRunAt`;
  - "Preview on last week · week 40, 29 Sep – 5 Oct": the latest version run once over its latest
    period through the `/threads/:threadId/report-preview` resource route, which sends the spec
    the server gave to `POST /api/reports/preview` and stores nothing. The headline numbers come
    first, each with its change and the number before (`▲ 6.2% · was CHF 173,560`); the other
    panels follow, drawn from the preview's results by the dashboard's `FrozenCanvas`, moved up
    into the rows the headlines left, or through the version's layout when one was saved, with a
    line saying how many panels it hides;
  - See also, the pinned dashboards it links to, by their label or title; and Sends to, its
    channels by name and kind, and the Reports page.

  A value changed in the sentence is a hand edit (`POST /api/threads/:id/report-draft`): a new
  draft version, and a `data-reportHandEdit` card the agent reads next turn.
- **The rail** shows the screens the role opens: Threads (editors), Library, Alerts, Reports,
  Connectors (admins), then the Bin (analysts), Settings (admins) and the account menu. Alerts carries a badge
  in the danger colour with the number of alerts firing (active, with a series firing, muted or
  not), named with the link (`Alerts, 2 firing`). It reads the list while the list is on screen,
  and otherwise the `/alerts/firing` resource route, which loads when the rail mounts and again
  after every action.
- **A phone** (720 px wide or less) has no rail. A bar at the top holds a Navigation button, the
  home link, the section's name and the account menu (`app/nav-bar.tsx`). The button opens the
  same destinations, each named beside its icon, in a drawer from the left. It carries a dot
  while an alert fires or a report's run waits unopened. The page margins narrow with the spacing
  tokens. Connectors shows the list or one connector, with a link back to the list.
- **Alerts** (`features/alerts/`). The list (`/alerts`) searches titles, conditions and the worst
  series in the browser, filters by state (All, Firing, Pending, OK, Muted, and Drafts for
  editors, each with its count, kept in `?show=`), and shows the sections Firing, Pending and OK
  (muted alerts among them, as `Muted to 18:00`), then Drafts and Deactivated. A row links to the
  alert: its state with a status dot and since when, its title, the condition in words
  (`above 2% for 5m`), the worst series with its value and how many series share its state, and
  the latest message sent (channel and time). It draws no sparkline: the server keeps only each
  series' last value. New alert, for editors, opens `/threads/new?make=alert`.
- **An alert's page** (`/alerts/:alertId`) is laid out like a pinned dashboard. The header holds
  the breadcrumb, the title, the state pill (`Firing 18 min · checkout-svc`, `Pending 2 of 5 min`,
  `OK`, `Deactivated`), a pill when muted (`Muted until 18:00`), a pill while an alert being
  evaluated is in its quiet hours (`Quiet hours until 07:00`) and the version pill
  (`v3 · active`). Its actions: Change for editors (Edit with the agent, which opens the
  conversation that wrote it, and Deactivate or Activate again), Mute for analysts and above (1
  hour, 4 hours, until tomorrow 09:00, a custom end within 7 days, and Until I unmute for
  editors; Unmute when muted), and Versions (who saved each and when, the active one marked;
  editors activate another after confirming). Below 720 px wide they fold into one ⋯ menu with
  a section each (Change, Mute, Versions) for the role, as a dashboard's header does. It has no
  Ask about this: the Ask panel answers
  about a dashboard's version and range, and an alert is neither.
  - The chart replays the version shown over 6 h, 24 h or 7 d through a resource route, with the
    threshold as a dashed line and the firing periods shaded, both in the danger colour
    (`charts/alert-option.ts`), and says how often it fired. The line sits at the threshold's
    exact value: an ECharts mark line rounds its value to two decimals unless told otherwise,
    which drew a threshold of 2.31% (0.0231) at 2%. It draws the 12 series that fired
    longest, and the same lines as the draft pane's for a joined condition, a change, a
    comparison with the past and a band. For
    analysts and viewers, and on an alert that is not active, the line under it states the
    condition, how often it is checked and the window of each check.
  - **The interval of the chart** (`alert-draft/drawn-interval.ts`). A replay holds one value per
    check, `every` apart, at most 1500 of them. The chart draws every check when nobody chose:
    the threshold is dragged against the peaks, and the firing periods are judged on the
    checks, so a mean would hide what the condition meets. A person may choose one point per
    interval of the closed list (`chartIntervals`), the mean of the checks in it at the mean of
    their times, cut on the clock in UTC. The `$interval` chip in the card's header offers
    `every check` and the intervals wider than `every` that cut the window into 2 to 1500
    pieces. The
    lines a condition draws (the limit of a change, the value a period before, the band) are cut
    the same way, from the mean of the readings. The choice is made in the browser, on the
    replay it has: nothing is sent, no query runs again and nothing is stored.
  - **What the interval does not touch.** The firing periods, the spikes too short to fire, the
    counts and the summary are those of the checks. Judging the replay again under a changed
    condition (`replayUnder`) reads the checks, never the drawn points. So the alert can fire
    where the drawn line stays under the threshold: a spike of two minutes weighs little in the
    mean of an hour. The sentence under the chart says which is which: "The chart draws one
    point per 1h, the mean of the checks in it. The alert is still checked every minute: the
    firing periods come from those checks, not from the line."
  - **Hand tuning**, for editors on an active alert. The chart is the draft pane's: the threshold
    has a handle to drag, and the condition under it is the draft pane's sentence, with the
    numbers of each test, the wait and how often it is checked to change. What a replay must run
    again for
    stays as words: what each test watches, the series, and how far back a test looks (the span
    of a change, the period of a comparison with the past, the baseline of a band). A change is
    never applied: the page holds it unsaved (`use-tuning.ts`), the chart
    judges the replay's readings again under it in the browser (`seriesUnder`), with the saved
    threshold faint, and an amber bar under the header says what it would do: "Not saved:
    threshold 2% → 2.5%. Last 7 days: would have fired 1 time instead of 2. Right now:
    checkout-svc would stop firing." A condition other than a threshold reads "condition down 50%
    or more within 10m → down 30% or more within 10m". The window is the chart's; right now comes
    from each series' current value and state, and is left out for a condition other than a
    threshold, which a current value alone cannot judge (`unsaved.ts`). Discard drops it. Activate as v4 sends the active spec with the
    changes to `POST /api/alerts/:id/versions`, which saves and activates it; once another
    version is active, changes held from the old one lapse.
  - Each series now (state, value, since), What happened (the changes of state, whether each
    notified or was "held back by quiet hours", the times it could not be checked and could be again, and the activations,
    deactivations, mutes and unmutes from the audit log, the latest first), and Notifies (the channels by name and kind, when the alert is quiet, the latest messages with
    their outcome).
  - What happened and the latest messages show ten entries at a time. Under each list a pager
    (`ui/pager.tsx`) says which entries the page shows and how many there are in all ("11–20 of
    57"), with Newer and Older when there is more than one page. The alert's detail carries the
    first page of each. Older loads the next through the `/alerts/:alertId/timeline` and
    `/alerts/:alertId/sends` resource routes, by the cursor of the page shown; Newer goes back
    through the pages already loaded (`use-pages.ts`).
  - Each series now shows ten series at a time too, the worst first, with Previous and Next. The
    alert's detail carries every series: a spec keeps at most `value.maxSeries` (100 by default,
    1000 at most), and the page needs them all to compare the changes not saved. So the browser
    pages them (`ui/use-local-pages.ts`), and no endpoint does. The series card of the thread's
    draft pane pages the replay's series the same way.

**Routes** (React Router data mode):

| Path                                                           | Screen                                                      | Min role |
| -------------------------------------------------------------- | ----------------------------------------------------------- | -------- |
| `/`                                                            | redirect → `/library` (viewer, analyst) or `/threads/new`   | viewer   |
| `/threads/new`, `/threads/:threadId`                           | Plan, Build and refine, Variant                             | editor   |
| `/threads/:threadId/alert-previews`                            | resource route: what an alert draft's channels would send   | editor   |
| `/threads/:threadId/report-preview`                            | resource route: a report draft run over its latest period   | editor   |
| `/library`                                                     | Library: pinned dashboards; `?view=snapshots`, snapshots    | viewer   |
| `/definitions`                                                 | Definitions and their assistant: read by all; editors write | viewer   |
| `/definitions/chat/:threadId`                                  | Definitions beside an open conversation with the assistant  | editor   |
| `/alerts`                                                      | Alerts: search, filter by state, sections by state          | viewer   |
| `/alerts/firing`                                               | resource route: how many alerts fire, for the rail          | viewer   |
| `/alerts/settings`                                             | resource route: the alert settings, for the Settings dialog | admin    |
| `/alerts/:alertId`                                             | an alert: state, chart, series, what happened, channels     | viewer   |
| `/alerts/:alertId/v/:version/replay`                           | resource route: a version replayed over 6 h, 24 h or 7 d    | viewer   |
| `/alerts/:alertId/links`                                       | resource route: where an alert is shown, for the agent card | viewer   |
| `/alerts/:alertId/timeline`, `/alerts/:alertId/sends`          | resource routes: an older page of an alert's lists          | viewer   |
| `/alert-link-targets`                                          | resource route: pinned dashboards' panels, to link one      | editor   |
| `/reports`                                                     | Reports: search, each with its latest number and history    | viewer   |
| `/reports/unseen`                                              | resource route: how many reports have a run not opened      | viewer   |
| `/reports/settings`                                            | resource route: the report settings, for the dialog         | admin    |
| `/reports/:reportId`                                           | redirect → the latest run; the report before its first run  | viewer   |
| `/reports/:reportId/runs/:runId`                               | a run: frozen panels, headline numbers, Ask about this      | viewer   |
| `/reports/:reportId/runs/:runId/conversations`                 | resource route: a run's conversations, or a search          | viewer   |
| `/reports/:reportId/runs/:runId/conversations/:conversationId` | resource route: one conversation about a run                | viewer   |
| `/reports/:reportId/runs/:runId/similar-questions`             | resource route: earlier answered questions like a text      | viewer   |
| `/reports/:reportId/runs/:runId/sources`                       | resource route: a run's sources and access levels           | viewer   |
| `/reports/:reportId/runs/:runId/redraw`                        | resource route: a run's charts at another interval          | viewer   |
| `/reports/:reportId/v/:version/layouts`                        | resource route: the history of a version's layout           | editor   |
| `/account`                                                     | resource route: the account menu's providers and actions    | viewer   |
| `/account/tokens`                                              | resource route: one's MCP tokens, make and revoke           | viewer   |
| `/d/:dashboardId`                                              | the pinned version; for editors, the latest if unpinned     | viewer   |
| `/d/:dashboardId/v/:version`                                   | a specific version                                          | viewer   |
| `/d/:dashboardId/v/:version/panels/:panelId`                   | resource route: one panel's run, for fetchers               | viewer   |
| `/d/:dashboardId/v/:version/panels/:panelId/explanation`       | resource route: a panel's latest explanation                | viewer   |
| `/d/:dashboardId/v/:version/options/:name`                     | resource route: a variable's options, for fetchers          | viewer   |
| `/d/:dashboardId/v/:version/computed`                          | resource route: the computed variables a title names        | viewer   |
| `/d/:dashboardId/snapshots`                                    | resource route: a dashboard's live snapshots, for fetchers  | editor   |
| `/d/:dashboardId/conversations`                                | resource route: a dashboard's conversations, or a search    | viewer   |
| `/d/:dashboardId/conversations/:conversationId`                | resource route: one conversation's questions and answers    | viewer   |
| `/d/:dashboardId/similar-questions`                            | resource route: earlier answered questions like a text      | viewer   |
| `/d/:dashboardId/v/:version/sources`                           | resource route: a version's sources and access levels       | viewer   |
| `/d/:dashboardId/alerts`                                       | resource route: the alerts on its panels, over a range      | viewer   |
| `/s/:snapshotId`                                               | a snapshot: a version frozen with its data, read-only       | viewer   |
| `/bin`                                                         | Bin: threads, conversations; restore, delete (admin)        | analyst  |
| `/connectors`, `/connectors/:connectorId`                      | Connectors: list, access level, guardrails, schema          | admin    |
| `/connectors/new`, `/connectors/:connectorId/edit`             | add and edit a connection                                   | admin    |
| `/connectors/:connectorId/health`                              | resource route: the connection test, for fetchers           | admin    |
| `/connectors/:connectorId/affected-threads`                    | resource route: the threads an access change restricts      | admin    |
| `/connectors/:connectorId/object-usage`                        | resource route: the dashboards reading an object to hide    | admin    |
| `/settings/model`                                              | Model: the providers, their keys and limits                 | admin    |
| `/settings/auth`                                               | Sign-in: sign-in providers, passwords                       | admin    |
| `/settings/users`                                              | Users: invite, roles, disable, reset links, sign out        | admin    |
| `/settings/usage`                                              | Usage: tokens, cost and views; by feature, model, person    | admin    |
| `/settings/notifications`                                      | Notifications: channels, tests, what a webhook receives     | admin    |
| `/settings/queries`                                            | Queries: builders on or off, your own with placeholders     | admin    |
| `/settings/hosts`                                              | Links and images: where links go, hosts for images          | admin    |
| `/settings/api`                                                | MCP access: the MCP endpoint, its tokens' lifetime          | admin    |
| `/settings/charts`                                             | Charts: every chart recipe drawn from its sample            | admin    |
| `/settings/server`                                             | Server: system settings and keys, read-only, with sources   | admin    |
| `/settings`                                                    | redirect → `/settings/model`                                | admin    |
| `/ui`                                                          | UI kit: every `ui/` primitive, for checking the visuals     | viewer   |
| `/login`                                                       | sign in                                                     | —        |
| `/setup`                                                       | the default admin chooses their own email and password      | —        |
| `/set-password`                                                | choose a password from an invite or reset link              | —        |

The settings screens share one frame: a menu on the left, its sections in five groups (Agent,
Dashboards, Alerts and reports, People, System), and the chosen section beside it, at most 1,120
pixels wide.

The roles rank viewer, analyst, editor, admin (`roles` in `@quanthea/shared`), and `hasRole` is
the one check of a minimum role, on the server and in the browser. An analyst reads everything a
viewer reads and also asks questions about pinned dashboards (`POST
/api/dashboards/:id/questions`) and asks for a panel's explanation; every role reads the questions
asked, their answers, the conversations they form and the explanations. An analyst also mutes an
alert for up to seven days.

Route loaders fetch through the typed API client. The root loader loads the session (`GET /api/me`,
once per page load). Without a session, every screen redirects to `/login?next=<path>`. The server
and the web app check that path with one rule, `safeNext` in `@quanthea/shared`: a local path that
is not a sign-in page or an API path and holds no backslash or control character. Its path part
holds no percent-encoding and no `.` or `..` segment, so the browser and the server read it as
written. Anything else goes home. Each screen's loader checks its minimum role
(`app/route-access.ts`) and throws a 403, which the error page shows as "Your role can't do this"
inside the layout, so the rail stays. A test drives every screen with every role through the real
route tree.

Screens change data through route actions: forms and fetchers submit JSON, the action calls the
API, and React Router reloads the route data afterwards. A refusal the user can act on
(`bad_request`, `source_failed`) comes back as action data with the issues by field; other errors
go to the error page. TanStack Query is added with the first screen that caches server data.

## 5. Core flows

### 5.1 Ask → plan → approve → build

```mermaid
sequenceDiagram
  actor U as Editor
  participant W as Web (thread)
  participant H as http/threads
  participant A as agent
  participant G as gate
  participant Q as query
  participant D as dashboards
  participant M as Model

  U->>W: "What happened to checkout yesterday ~14:00?"
  W->>H: POST /api/threads/:id/chat (stream)
  H->>A: run(thread, message, principal)
  A->>M: system prompt + history + tools
  M->>A: list_connectors / describe / sample_values
  A->>G: describe(connector)
  G-->>A: schema minus hidden columns (per access level)
  M->>A: propose_plan(plan)
  A->>H: plan saved (status: pending) → streamed as a plan card
  U->>W: Approve & build
  W->>H: POST /api/threads/:id/plans/:planId/approve
  H->>A: continue run
  M->>A: edit_dashboard(panels: data + chart)
  A->>A: build queries, fill chart recipes into a spec
  A->>D: validate + save as draft vN
  D->>Q: test-run every panel query
  Q-->>D: frames
  D-->>A: per-panel result (shapes, via gate) or validation errors
  A-->>M: tool result → model repairs if needed (bounded retries)
  A->>H: draft vN ready → stream part "dashboard-version"
  H-->>W: stream ends
  W->>W: dashboard pane loads vN and runs its panels
```

**The thread state machine is enforced server-side:**

```
idle ──propose_plan──▶ plan_pending ──approve──▶ building ──done──▶ ready
  ▲                         │ reject/edit                               │
  └─────────────────────────┴────────────── new message ◀──────────────┘
```

`edit_dashboard` refuses to write unless the thread is `building`, or `ready` with the change
scoped to existing panels (the small-edit path). If the AI SDK's tool-approval feature fits this
flow cleanly, use it for the UX, but the state check in `threads/` stays the source of truth.
The first write of a dashboard that gives no title takes the approved plan's
(`agent/panel-build.ts`), so it never fails for the lack of one.

### 5.2 Render a panel (no model)

1. The dashboard pane knows `{dashboardId, version}`, the variable values and the time range
   (`now-6h`, or ISO timestamps).
2. For each panel: `POST /api/panels/run {dashboardId, version, panelId, variables, time}`.
3. The server loads the spec. Viewers may run versions pinned at some time, while the dashboard is
   pinned; anything else is "not found" to them.
4. `dashboards/` resolves the time range and the variables against the spec's declarations: a custom
   value must be the value of an option (an option may carry a label a viewer reads, which is shown
   and never bound; `spec/variable-options.ts`), "All" of a fixed list with `includeAll` binds
   every option's value, a single-value variable takes one value, a text value the viewer types
   is at most 100 characters and must match its pattern. A pattern that could backtrack for long
   (`dashboards/safe-pattern.ts`: a back-reference, a repeated group that holds an alternation, or a
   quantifier unless its iterations cannot overlap, or quantifiers and alternations whose choices
   multiply past those of four `*`) is refused when the spec is validated. For an older version it
   is never run: its default binds as it is, since it matched when saved, and any other value is
   refused. A query-backed value the viewer picks, other than "All", must be one of the variable's
   options or its default: binding stops injection, but a value such as a Valkey key or an HTTP path
   segment names data, and the options bound what a pinned dashboard shows. Any other value binds
   the default instead (or the first option without one), since a choice goes stale when a
   variable before it changes; the chip drops it from the URL once its options load without it. The options are cached
   for 60 s by variable, source, the variables before it and the time range as written (`now-6h`),
   so the panels of one dashboard share one load. "All" (`$__all`) and a missing default run the
   variable's source query for the options too. Variables are resolved in the order declared, so
   a source may use only the variables before it: one that uses its own variable or a later one
   runs without that value, so its options never load. A spec with such a source is refused when
   it is written, by the agent or by a person who saves it (`checkSourceOrder`, behind the
   `writing` flag of `validateSpec`). A stored version is not checked for it: with a default, the
   variable binds without its source, so the version draws, and it still pins, restores and
   copies. The agent's next edit of such a dashboard is refused with the message, whatever the
   edit was about, and the agent repairs the order in the same turn by sending the variables
   again. The same holds for a report: its saves and previews check the order, an activation and
   a test send of a stored version do not.
   A computed variable is resolved at its place in the same order: the server runs its source,
   on any connector, and binds the column it names (`dashboards/computed.ts`), one value or a
   list of at most 1,000. A choice for it is ignored, and the browser drops it from the URL. It
   shares the options cache, keyed by the whole declaration, and panels that ask at the same time
   share one run of the source. A source that fails, a single value with no row, or a value over
   200 characters fails the panels that use it with a `source_failed` message.
5. Each query goes to `query/`, which binds it, applies the connector's guardrails, runs it with a
   timeout and caches the frames for 15 s by connector, bound query and time range. The chart's
   markers run their annotation queries the same way, with the same variables, and come back, per
   set with its label and colour, as `{time, text}` points. A change of variable runs the panel
   again, its markers with it.
6. A panel with table operations runs them on the table of its first query
   (`withOperations` and the steps in `@quanthea/shared`). The table they end with
   replaces that query's frames, so the view reads it by the same refId. A join or an append reads
   another query's table, on any connector. A step that cannot run fails that query with a message
   that names the step; a first query that failed keeps its error, and a query a join or an append
   reads that failed makes the first fail with a message that names it.
7. The browser receives `{ time, queries: [{ refId, frames, error }], markers, durationMs }`, and
   `charts/` builds the ECharts option.

Panels run in parallel. Each query has its own outcome with a safe error message, so one failing
query never fails the rest of the panel, and one failing panel never blanks the dashboard.
`POST /api/variables/options` lists a query-backed variable's options the same way, and a
computed variable's values, which a panel or section title that names it shows.

### 5.3 Pin and unpin

Versions are the immutable part: none is ever rewritten, and a trigger enforces it for every
column of every version but the time it was first pinned, which is set once. Pinning chooses the
version the library, the dashboard's link and viewers see (`dashboards.pinned_version_id`). The
thread can keep adding versions to a pinned dashboard; they stay drafts until one is pinned.

`POST /api/dashboards/:id/pin {version}` (editor+) accepts any version, including one pinned
before, so pinning an earlier version rolls the library back. It refuses the version already
shown.

1. Validate the version again (connectors may have changed) and test-run every panel with the
   default variables. A dashboard with a failing query can't be pinned; the refusal lists each
   failing query by path.
2. Set `dashboards.pinned_version_id`, the title and description from the version, and no tags.
   The same `UPDATE` checks the dashboard's thread is not in the bin, since the test run takes
   seconds and the thread can be binned meanwhile; the pin is then refused (400, "in the bin").
   The version keeps `pinned_at`, the time it was first pinned. A trigger on `dashboards` rewrites
   the dashboard's rows in the library index.
3. Answer. The pin never waits for a model.
4. After the answer, the _metadata_ model (`agent/metadata.ts`) writes a one-line description
   and 3 to 6 lowercase tags, with the provider of the dashboard's thread (the default one
   without a thread). Its tokens go to the usage ledger as the `metadata` job, under building
   dashboards. They are written only while that version is still the one shown, and the
   version's own description is kept. **This is best effort**: when the model is not set up,
   fails or takes more than 20 seconds, the dashboard stays without tags. The dashboards service
   gets it as a function, so `dashboards/` never imports the agent.

`POST /api/dashboards/:id/unpin` (editor+) clears `pinned_version_id`. The dashboard leaves the
library, and viewers get "not found" for it and all its versions. Editors still open every
version.

The dashboard's Versions menu lists the versions: the one pinned, the ones pinned before, and drafts
with their summary. Editors pin any other version or unpin from there. The thread's draft pane
says which version the library shows, and pins the version it shows.

**Layouts.** How a version is shown is apart from the version: each panel's place, its size,
whether it is hidden and, on a dashboard, its sections (`DashboardLayout` in `@quanthea/shared`).
A layout's `sections`, when set, replace the spec's order and titles, and each panel's `section`
says which holds it; a section the spec repeats keeps its repeat and its folding
(`spec/layout-sections.ts`). A layout without `sections` shows the spec's. A layout belongs to one version
(`dashboard_layouts`) and never changes it, so arranging a dashboard makes no version and leaves
the thread's drafts alone. Saving adds a revision; a trigger keeps revisions from being rewritten,
and restoring an earlier one adds a revision that copies it. A version is shown with its latest
revision, or with its spec's grid when it has none; `GET /dashboards/:id/versions/:v` returns that
layout beside the spec. Pinning another version shows that version's own layout, and a version
pinned for the first time starts from its spec.

Only the version shown takes a new layout, and only from its thread's owner or an admin, as for
pinning (`http/routes/layout-routes.ts`). The layout must name every panel of the version once
and show one at least, and its sections must hold only its panels, on a dashboard, with a
repeated section's copies within the limit. The server packs each section's shown panels so none
overlaps another, and a hidden panel takes no space. A save names the revision it started from, and is refused (409) when
another was saved since. Hidden panels stay in the spec, so the thread and the model still know
them, but snapshots, questions and explanations read the version through its layout and leave
them out (`shownSpecOf` in `dashboards/context.ts`).

The agent reads the layout and never writes one (`agent/shown-layout.ts`). Its instructions say
that the pinned version is arranged by hand and name the panels hidden there. The places are told
once, in the map of the draft: with a hand layout the map is the arrangement the next version
starts from, and a hidden panel is marked `hidden` on its row. Every version it writes starts from
that arrangement: a panel takes its hand place and size while the draft still has it where the
pinned version's spec put it, so a panel a draft moved or resized since keeps the draft's place.
For the hidden panels, it asks the person once whether to remove them from the next version;
while it builds an approved plan, which offers no question, it keeps them.

On the pinned view, those who may arrange it get **Edit layout** on a screen wider than 900
pixels, where the grid has its twelve columns (`features/dashboard/layout-editor.tsx`). A layer
of frames lies over the live panels on the same grid (`layout-overlay.tsx`): dragging a frame
moves its panel, dragging its corner resizes it, and with the keyboard the arrow keys move the
focused panel and Shift with an arrow resizes it, each change announced. A moved panel floats
under the pointer while its frame marks where it lands (`layout-drag.tsx`). It takes its turn in
reading order where it is dragged, and every panel then rises as far as it goes, never jumping
over another (`layout-edit.ts`). Dragged past the middle of another panel, it changes places
with it, so a panel goes down past another rather than pushing it ahead. Up and Down move the
focused panel to the next place it can take; a resized panel pushes the others out of its way.
Save layout sends the layout with the revision it started from; Cancel drops it. Leaving the page
with changes unsaved asks first, in the app and when the tab closes; changing the variables
does not.

A dashboard is arranged section by section (`arranged-sections.tsx`, `layout-section-edit.ts`):
the panels of no section first, then each section open, with its fold, its title to rename, Move
up, Move down and Remove, and its panels on a grid of their own with their frames. A change in one
section never moves another's panels. A frame dragged onto another section drops there, at the
cell under its top left corner, or at the foot of a section folded or empty; dropped on the panels
of no section, it leaves every section. The frame's Move to does the same from its menu. Folding a
section while arranging hides its grid, not its place as a drop target, and is not saved. Add a
section adds an empty one at the end; Remove leaves its panels in no section, arranged as they
were. A layout with a section left untitled is not saved. The dashboard draws no section that
holds no panel.

Each frame's ⋯ menu (`layout-frame-menu.tsx`) offers Full width, Half width and Hide, and Move to
on a dashboard with sections, which names each section with its variables filled; H hides the
focused frame. A hidden panel
takes no space; the edit bar's **Hidden** lists them, and Show puts one back at the place it had,
the others making room. The bar's **History** lists the version's revisions
(`/d/:dashboardId/v/:version/layouts`, editors), and Restore saves a copy of an earlier one as the
latest, which ends the edit. In the thread, the draft pane marks the panels hidden on the pinned
version's layout (`hidden on v3`), so the person sees what the library leaves out.

**Reports take the same layouts.** A report draws its panels on the dashboard's grid, so its
versions are arranged with the same code: the layout service (`createLayouts` in
`dashboards/layouts.ts`), the repository (`db/layout-repository.ts`, one table per kind), the
endpoints (`defineLayoutEndpoints` in `@quanthea/shared`, mounted by `mountLayoutEndpoints`) and
the editor (`useArrangement` in `features/dashboard/layout-editor.tsx`). What differs is in one
place per kind, a `LayoutSubject`: which version is shown and which panels a layout names.

- The version arranged is the active one (`reports/layouts.ts`), by the owner of the report's
  thread or an admin, as for activating. Another version is refused (400).
- A layout names the panels of the report's grid (`reportCanvasPanels`): every panel that is not
  a headline number. The headline numbers keep their row above the grid, in the report's order.
- Revisions are stored in `report_layouts`, with the same history, the same refusal of a stale
  save (409) and the same Restore. A save is recorded as `report.layout`, and makes no version.
- A version is drawn through its layout wherever it is drawn (`shownReport`): a run's page, for
  every stored run of that version, which is where the link in a sent message leads; and the
  thread's preview, which says how many panels the layout hides (`1 panel hidden on v3`). The
  layout comes with `GET /reports/:id/runs/:runId`, and with each version of `GET /reports/:id`.
- A run still computes and freezes every panel, so showing a hidden panel again needs no new
  run. Questions about a run read the report through its layout and leave the hidden panels out.
- The message a report sends holds the headline numbers and links only, so a layout changes
  nothing in it.
- The agent that writes reports does not read the layout yet. A new version starts from the grid
  its spec gives, and takes a layout of its own once it is active.

An alert has no layout. Its spec holds one query and no panels, and its page and its draft pane
are a fixed column of cards: the chart, the series, what happened, where it is shown, and whom
it notifies. On a dashboard, an alert is drawn on the panel it is linked to, which the
dashboard's layout already places.

### 5.4 A new thread on a dashboard

`POST /api/dashboards/:id/threads {mode, version?}` (editor+) opens a thread that is ready for
edits, with no model involved:

- `copy` makes a new dashboard whose v1 is a copy of a version (the pinned one by default), with
  `parent_dashboard_id` and `parent_version` set. The dashboard screen copies the version it
  shows; library cards copy the pinned one ("New dashboard from this").
- `edit` attaches the dashboard itself. Only a dashboard without a thread allows it, such as one
  created through the API ("Edit with the agent"). A dashboard with a thread is edited there.

A plan for an existing draft, a copy's or any built dashboard's, says how it changes it: each
panel it changes carries `replaces` (the draft's panel id) and `change` (what changes, in words);
a panel without `replaces` is new; `removes` lists the panels it drops and `changes` the changes
outside panels, such as the time range. Panels it leaves out stay. `propose_plan` refuses ids the
draft does not have. The agent is told when the draft started as a copy, and of what. With
`behaviour.planQueries` on (Settings → Model, off by default), each plan panel also carries the
query it will run, so the plan card can show how a changed query changes; plans take longer and
cost more.

The thread shows such a plan as changes (`features/thread/plan-changes.ts`): CHANGED rows for the
changes outside panels and the replaced panels, with their note and, when the plan carries the
query, its diff; NEW rows for the panels it adds; REMOVED rows; and one SAME row counting the
panels kept. While it waits, the draft pane previews it on the latest version: changed panels get
an orange outline and their note over the current chart, dimmed; removed panels a dashed red one;
kept panels are greyed; new panels follow as dashed blue placeholders; a legend says which is
which. A copy's thread opens with a banner naming the dashboard and version it was copied from,
or that it was deleted since.

### 5.5 The thread bin

The bin holds threads, not dashboards: a dashboard lives in its thread, and leaves the library by
being unpinned. Deleting a thread frees the space of the thread and its dashboard together.

- `DELETE /api/threads/:id` (editor+) moves the thread to the bin: it sets `threads.deleted_at`
  and `deleted_by` and writes a `thread.bin` audit event. A thread whose dashboard is pinned is
  refused: unpin first. A thread whose alert is active (it has an active version and is not
  deactivated) is refused too: deactivate it first. Once deactivated, the thread goes to the bin,
  and its alert keeps `thread_id` until the thread is purged. A thread whose report is active is
  refused the same way, and its report keeps `thread_id` the same way.
- While a thread is in the bin, its alert or report can't be activated, from its page either
  (400, "in the bin"). The activating `UPDATE` checks it, so a thread binned while the version's
  queries run still refuses it. Restoring the thread allows it again.
- `POST /api/threads/drafts/bin` (editor+) moves every draft of the caller to the bin in one
  transaction: their own threads whose dashboard is not pinned and whose alert or report is not
  active.
  Others' threads are never touched, admins' included. It answers how many went, and writes one
  `thread.bin_drafts` audit event with their ids.
- A binned thread is out of reach: the thread reads skip it, its dashboard can't be pinned, and
  an `edit` thread on its dashboard is refused. Its dashboard still opens for editors, and its
  Change menu's Edit with the agent says the conversation is in the bin and links there.
- `GET /api/bin` and `POST /api/bin/:id/restore` (editor+) list and restore binned threads.
  Each binned thread names who binned it by name, as owners are named, never by id or email.
- `DELETE /api/bin/:id` and `DELETE /api/bin` (admin) purge: in one transaction, the thread with
  its messages and plans, then its dashboard with every version, unless that dashboard is pinned
  or another thread uses it. The library index drops it through its trigger, and its snapshots go
  with it. Copies keep their `parent_dashboard_id`. An alert the thread made is never deleted: it
  keeps every version, and its `thread_id` becomes `NULL` (`ON DELETE SET NULL`).
  A thread whose alert or report is active is never purged: purging it alone is refused, and
  purging everything and the retention job skip it.
- The usage ledger has no foreign keys, so purging never changes Settings → Usage.
- **Retention** (the Retention dialog on the bin, `GET/PUT /api/settings/retention`, admin): binned threads
  are kept for `binDays` days, 30 by default, or until someone deletes them (`null`).
  `jobs/purge.ts` runs at startup and then every hour, and purges the threads and the
  conversations binned longer ago, as the actor `retention`. With 0 days, the next run purges everything in the bin.
- The Bin screen says, for each thread, when it goes for good. It lists binned threads and
  conversations together, the most recently binned first. Analysts open it for their
  conversations; they have no threads.

`threads/bin.ts` holds these rules over `db/thread-bin.ts`.

The bin also holds conversations about pinned dashboards (`dashboards/conversation-bin.ts`, over
`db/conversation-bin.ts`) and about reports' runs (`reports/conversation-bin.ts`). See "Questions
about a pinned dashboard" and "Questions about a report's run" for the rules.

### 5.6 Snapshot links

A snapshot shares a moment, such as an incident: a version frozen with the results its panels
showed, at a link that opens with no query and no model (`dashboards/snapshots.ts`, over
`db/snapshot-repository.ts`).

1. `POST /api/snapshots` (editor+) names the version, the time range and variables as shown, the
   hidden sets of markers, and a lifetime: `1d`, `7d`, `30d` or `forever`. The version is read as
   for a panel run, so a draft is snapshotted only by those who may see it.
2. The server resolves the time range to absolute times once and runs every panel through the
   panel run path (`dashboards/run-panel.ts`), with the same variables, guardrails and row limits.
   The browser never sends results, which it could forge.
3. It stores the version's spec and each panel's run in the shape `POST /api/panels/run` returns,
   with the absolute range, the variable values (the chosen ones, else the defaults), the hidden
   sets of markers, the taker and `expires_at` (`NULL` for `forever`). A failing query is frozen as
   it failed. Over 10 MiB of spec and results, the snapshot is refused with its size: a query
   returns at most 50,000 rows by default, a few MB as JSON.
4. The id is 128 random bits from WebCrypto in URL-safe base64 (`newSnapshotId`), so a link can't
   be guessed. `GET /api/snapshots/:id` (viewer+) returns it with no query; an unknown, revoked or
   expired id gets the same "not found". An expired snapshot is refused from the moment it
   expires; the hourly purge job (`jobs/purge.ts`) then deletes it.
5. `GET /api/dashboards/:id/snapshots` (editor+) lists a dashboard's live snapshots, for its Share
   menu. `GET /api/snapshots` (viewer+) searches the live snapshots the caller may see, for the
   library's Snapshots tab (see "The library"). `DELETE /api/snapshots/:id` (editor+) revokes one
   at once: the row is deleted.
6. The taker is recorded on the snapshot and in the audit log (`snapshot.take`,
   `snapshot.revoke`), for accountability only: any editor revokes any snapshot.
7. A snapshot keeps working while its dashboard's thread is in the bin. Purging the thread deletes
   the dashboard with every version, and its snapshots with them (`ON DELETE CASCADE`), as it does
   every other part of the dashboard. A pinned dashboard's thread can't be binned, so a snapshot
   of a pinned dashboard goes only when it expires, is revoked, or the dashboard is unpinned and
   its thread purged.
8. Each opening counts in the usage ledger as a `snapshot_view`, with the dashboard's id.

### 5.7 Notification channels

Alerts and reports send their messages to notification channels, which admins keep in Settings → Notifications
(`notifications/`, over `db/channel-repository.ts`). A message leaves quanthea when it is sent, so
only admins add, change and delete channels.

- **Kinds.** `webhook` (a generic JSON webhook), `slack` (an incoming webhook), `discord` (a
  webhook), `teams` (a Workflows webhook), `pagerduty` (an Events API v2 routing key) and
  `alertmanager` (the base URL of a Prometheus Alertmanager). The
  shared contract (`api/notification-channels.ts`) says what each kind takes: an https URL (a plain
  http URL for the generic webhook and for Alertmanager only, never with a user name or password),
  a base URL (the same, without a query or a fragment), or a routing key of 32 letters and digits.
  An Alertmanager channel may also take credentials (`auth`): basic authentication or a bearer
  token, sent as the `Authorization` header. Another kind refuses them.
- **At rest.** The URL or routing key, the webhook's signing secret and the credentials are sealed
  together with the secret key, bound to the channel id, and sealed again at startup after a key
  rotation. The row keeps a masked form (`hooks.slack.com/services/…/9fQx`, `••••00ab` for a
  routing key, the host and path of a base URL, which holds no secret), which is all the API ever
  returns. The view says whether a secret is stored (`signed`, `authenticated`), never what it is;
  the row's one `signed` flag says a secret is sealed, and the kind says which. A change keeps the
  stored credentials, replaces them, or drops them with `auth: null`.
- **Mentions.** An admin sets them per channel: Slack `<!here>`, `<!channel>`,
  `<!subteam^ID>` or `<@U…>`; Discord `<@&role id>` or `<@user id>`. Other kinds take none.
  They are added on `alert.firing`, `alert.error` and `report.failed` only, never from the
  template or the values.
- **Recipes.** One module per kind (`webhook.ts`, `slack.ts`, `discord.ts`, `teams.ts`,
  `pagerduty.ts`, `alertmanager.ts`) implements `ChannelRecipe.build(notification, { target, mentions })`, which
  returns the URL and the JSON body and sends nothing; `registry.ts` holds them by kind. A recipe
  fills the template: each `{placeholder}` becomes its value escaped for the service, a missing
  value a dash, and the template's own words are escaped only as much as the service needs to keep
  them plain text.
- **Escaping.**
  - Slack: `&`, `<` and `>` become entities everywhere, so nothing becomes a link or a mention.
    In values, `*`, `_`, `~` and `` ` `` are fenced with zero-width spaces, so they cannot pair
    into formatting. The header is plain text; the body, fields and context line are mrkdwn.
  - Discord: every markdown character (the backslash, `*`, `_`, `~`, the backtick, `|`, `>`,
    `#`, `-`, `[`, `]`, `(`, `)`, `<`, `@` and `:`) gets a backslash, in the template's words and
    the values alike. `allowed_mentions` is `{ parse: [] }` plus the
    channel's own role and user ids, so even an escaped `@everyone` pings no one.
  - Teams: Adaptive Card text blocks read a subset of markdown, so every markdown character gets a
    backslash, in the template's words and the values alike.
  - PagerDuty, Alertmanager and the generic webhook: no escaping. PagerDuty and Alertmanager show
    text as it is, and the webhook's receiver gets the values as the data gave them.
- **What each sends.** Slack: the title (and the mentions) as the notification text, and an
  attachment coloured by state holding a header, the body, the fields, a context line (state,
  severity, series, time) and an "Open in quanthea" button. Discord: an embed with the title,
  body, link, colour, fields and the context line as its footer; the mentions as its content.
  Teams: an Adaptive Card with a coloured header, the body, the fields as facts, the context line
  and an "Open in quanthea" action. PagerDuty: `trigger` on firing and `resolve` on resolved, with
  the dedup key `<alert id>/<series key>` (the series key's SHA-256 when that passes 255
  characters), the severity as given, the body, fields and labels as custom details, and the link;
  `trigger` on `alert.error` and `resolve` on `alert.recovered`, with the dedup key
  `<alert id>/error`, an incident of its own; a test is a change event, which pages no one. The
  webhook: the notification (`event`, `alert`, `series`, `values`, `at`) and its `message`
  filled. A button or link appears only when the alert's URL is absolute. Colours: red, amber or
  blue by severity while firing, amber (Teams: `warning`) when it cannot be checked, green once
  resolved or checked again, grey for a test.
- **Alertmanager.** `alertmanager.ts` posts a list of one alert to `/api/v2/alerts` under the
  base URL, route prefix kept.
  - Labels tell an alert apart, so they are the same for every message of one series of one
    alert: `alertname` (the title), `severity`, `quanthea_alert` (the alert id) and the series'
    labels. A label name becomes valid for Prometheus (every character but letters, digits and
    `_` becomes `_`, a leading digit gets a `_` in front). A series label named `alertname`,
    `severity` or `quanthea_…` gets `series_` in front, and a name already taken gets `_2`, `_3`;
    the series' labels are taken in the order of their names, so a clash always resolves the
    same way. A label without a value is left out. A new title is a new `alertname`: the alert
    under the old one ends by itself.
  - Annotations: `summary` (the title), `description` (the body, then the fields one a line) and
    `value`. `generatorURL` is the alert's link, when it is absolute.
  - Times. An `alert.firing` notification carries `firing`: `since` (when the series began to
    fire) and `until` (four evaluations from now, `holdingFrom` in `alerts/notify.ts`).
    `startsAt` is `since` and `endsAt` is `until`. `alert.resolved` carries `endsAt` only, which
    ends the alert at once.
  - **Keep-alive.** Alertmanager ends an alert it is not told about again, after `endsAt` or,
    without one, after its own `resolve_timeout`. So at every evaluation the evaluator says again
    each firing it has announced and sends nothing else about, with a new `until`
    (`keepAlive` in `notifications/sending.ts`). It goes to the channels of kind `alertmanager`
    only, records no send, and a failure is a warning in the server log. An alert needs no
    `repeatEvery` to stay firing in Alertmanager, and a few late or lost evaluations do not end
    it.
  - A mute or quiet hours hold the keep-alive back as any message, so Alertmanager ends the alert
    when its `endsAt` passes and fires it again with the next keep-alive.
  - `alert.error` fires an alert of its own (`alertname`, `severity`, `quanthea_alert`,
    `quanthea_check="failed"`, no series label), which carries `firing` and is kept alive the
    same way while the alert cannot be checked, and which `alert.recovered` ends. A test carries
    `quanthea_test="true"` and ends after 5 minutes.
  - A failed run of a report is said once and nothing says it again, so it names its own end: a
    day later, unless a run that succeeds ends it first.
  - Reports (`report-alertmanager.ts`): `report.ready` fires nothing and ends the report's
    failure alert; `report.failed` fires it at `warning`, with `alertname` (the report's title)
    and `quanthea_report` (its id), without an `endsAt`.
- **Report messages.** `report.ready` and `report.failed` (`ReportNotification` in
  `report-notifications.ts`) carry no template: our code builds the title with the period, the
  headline numbers with their change, the reason a run failed, a link to the run and links to
  dashboards. One more recipe per kind (`report-slack.ts`, `report-discord.ts`, `report-teams.ts`,
  `report-pagerduty.ts`, `report-alertmanager.ts`, `report-webhook.ts`, held by `reportRecipes` in `registry.ts`) builds the
  request, and escapes every title, label, number and reason as a value, as the alert recipes
  escape values. Slack: the title as the notification text and an attachment (blue when ready,
  amber when failed, grey for a test) with the numbers one a line, the context line and a button
  per link. Discord: an embed with the numbers as fields and the links as masked links. Teams: a
  card with the numbers as facts and an action per link. The webhook: the notification as it is.
  PagerDuty: a report is not an incident, so `report.ready` pages no one; it resolves the dedup key
  `<report id>/failed`, which PagerDuty ignores when there is no such incident. `report.failed`
  triggers that incident at `warning`, so the next good run closes it. A test is a change event.
  `notifications.sendReport(channelIds, notification)` sends one, as `send` sends an alert's.
- **Checking messages.** `alert.error` and `alert.recovered` are about the alert as a whole (the
  series with the empty key), and their message is quanthea's own, not the alert's template:
  "{alert} cannot be checked: {reason}" and "{alert} can be checked again". `{reason}` is a
  placeholder of these messages only (`notificationPlaceholders`); a template refuses it. The
  reason is the query engine's safe message, which quotes no secret and no target, cut to 300
  characters, and each recipe escapes it as a value.
- **Signing.** A generic webhook with a secret carries `X-Quanthea-Timestamp` (Unix seconds) and
  `X-Quanthea-Signature: sha256=<hex>`, the HMAC-SHA-256 of `<timestamp>.<body>` with the secret.
  The signature covers the timestamp, so a receiver that refuses an old timestamp refuses a
  replay. Every webhook request also carries `X-Quanthea-Event` and `X-Quanthea-Delivery` (the
  send's id).
- **Sending.** `notifications.send(channelIds, notification)` sends to every channel at once and
  returns each channel's result (`ok`, `httpStatus`, `attempts`, `error`); it never throws. Each
  attempt times out after 10 seconds. A network error, a 429 or a 5xx is retried twice, after 1
  then 4 seconds, or after the `Retry-After` the service asks for when it is 30 seconds or less;
  a longer one stops the retries. A redirect is not followed. `notifications.test(channelId)`
  sends a sample message titled "Test from quanthea", as `alert.test`.
- **Outbound policy.** Channels follow the connectors' policy: they never call a cloud metadata
  address, by IP or by a name resolving to one, checked when the channel is saved and before each
  attempt of a send, retries included; a refused retry ends the send. As for connectors, the check
  cannot stop a name that resolves differently when `fetch` connects. Private addresses are
  allowed, since only admins set channels, as they set connectors.
- **The log.** Each send is one row in `notification_sends`: the channel, the event, the alert id
  and the series key (for a report, its id in `report_id` and its run as the series key), the time, whether it got through, the last HTTP status, the attempts and the
  error. An error never quotes the target or the credentials. The channel keeps its last success and last failure.
  The hourly purge job deletes sends older than 30 days and all but the newest 200 of each
  channel; a channel's sends go with it.
- **Alerts using a channel.** The channel list shows how many alerts send to each channel, and a
  channel alerts send to can't be deleted (`conflict`). The service takes the count as a function
  (`alertsUsing`): the alerts whose active version lists the channel, deactivated or not
  (`db/alert-channel-usage.ts`). A channel reports send to can't be deleted either
  (`reportsUsing`, the reports whose active version lists it).
- **Previews.** `POST /api/notification-channels/preview` (editor+) returns what each kind, or one
  kind, would send for a template, values, an alert's title and severity and labels, with
  stand-in targets. Nothing is sent. `GET /api/notification-channels` (editor+) lists channels by
  id, name and kind only, to pick from.
- **Settings → Notifications** (`features/notifications/`, admin) lists the channels with their
  kind, masked target, status (last sent, or the last failure with its HTTP status) and how many
  alerts send to each. Add a channel opens a form whose fields follow the kind (the URL, base URL
  or routing key, the webhook's signing secret, Alertmanager's credentials, the mentions), then
  offers a test. Each channel has Send a
  test, Recent sends (its log), Edit (an empty target or secret keeps the stored one) and Delete,
  asked twice and refused while alerts send to it. A panel shows what a generic webhook receives,
  headers and body, built by the preview endpoint from the sample message.

### 5.8 Alerts (no model)

An alert watches one query, or the ratio of two, and notifies channels when a condition holds.
The spec is in [alert-spec.md](alert-spec.md). The server evaluates it with no model: the query runs through
`query/` like a panel's, with the alert's fixed variables bound, the connector's guardrails, row
limit and timeout, and never through the gate.

**Versions.** Like dashboards, alerts have versions that are never rewritten (a trigger enforces
it). One version at a time is active (`alerts.active_version`), and activating chooses it, as pinning
does for a dashboard. A version keeps the time it was first activated. Below editor, an alert shows
once a version is active, with the versions ever active only: no draft, and no latest version
number (`latestVersion` is `null`). An editor who neither owns the alert's thread nor is an admin
reads it the same way (see Ownership). `alerts/changes.ts` and `alerts/deactivate.ts`:

- `saveVersion` validates a spec (`validateAlertSpec`) and adds a version, creating the alert with
  its first one, and the thread that made it when there is one. The conversation that writes
  alerts calls it, after `checkAlert` has run the query once. A version that names a channel id no
  channel has is refused, at `channels[i]`.
- Activating validates the version again, channels included, runs its query once (a failing query
  refuses it), and
  holds to the cap of active alerts per connector (`maxActivePerConnector`, the Alerts page's
  Settings, 50 by default; `conflict` past it). The cap counts the queries an evaluation runs, so
  an alert whose condition reads history counts twice, and the second query of a ratio counts on
  the connector it runs on. It resumes evaluation. It is refused while the
  alert's thread is in the bin.
- `activateChange` takes changes an editor made by hand on a live alert's page: the whole spec
  and the active version it starts from (`conflict` once another version is active). It refuses
  a spec that changes nothing, checks it and runs its query once (`checkAlert`), then saves it as
  a new version noted `By hand: condition.value` and activates it, so a refusal leaves no version.
  The route (`POST /api/alerts/:id/versions`) then adds the hand-edit card to the conversation
  that wrote the alert, unless it has none or it is in the bin.
- Deactivating stops evaluation, keeps the active version and ends the series: each that was not ok
  records its change to ok, and each that announced firing sends `alert.resolved` (when the version
  asks for it and the alert is not muted), so a channel such as PagerDuty closes its incident.
  An alert in error that sent `alert.error` sends `alert.recovered` the same way. Quiet hours do
  not hold these back: nothing evaluates the alert after, so they could not wait.
- Muting stops notifications only: evaluation and state go on. An analyst mutes until a time at
  most seven days ahead; an editor may also mute until someone unmutes. A series still firing when
  the mute ends notifies then.
- Quiet hours stop notifications on a schedule: see "Quiet hours" below.
- A test (`alerts/test-send.ts`) sends any version's message to its channels as `alert.test`, its
  values filled from a series the caller names (such as a firing from the replay) the way the
  evaluator fills them (`notificationValues` in `@quanthea/shared`), or from a stand-in. A version
  that notifies no channel is refused.

**The state machine** (`alerts/state-machine.ts` in `@quanthea/shared`, pure, so the browser runs
the same rules). Each evaluation observes each series and moves it:

```
ok ──holds──▶ pending ──held for `for`──▶ firing
 ▲              │ stops holding              │ stops holding (resolved)
 └──────────────┴────────────────────────────┘
```

- `for` of `0m` goes from `ok` to `firing` at once.
- An empty result moves every known series to `no_data`.
- A failed query moves the alert as a whole (the series with the empty key) to `error`, once; the
  other series keep their state. It is logged once and recorded once. One failure notifies no
  one: see "Cannot be checked" below.
- A series the result leaves out while others come back keeps its state for a grace period of
  three intervals, then resolves and goes.
- The `no_data` condition is observed on the alert as a whole: it holds while the query returns no
  value.
- Hysteresis is not modelled: a value that crosses the threshold back and forth moves each time.

**Conditions** (`spec/alert-condition.ts`, `alerts/conditions.ts` in `@quanthea/shared`;
`alerts/measure.ts`). The kinds are a closed set, listed in [alert-spec.md](alert-spec.md): no
expression is parsed anywhere. Whatever the kind, an observation of a series stays "a value, and
whether the condition holds", so the state machine and its `for` know nothing of kinds. The work
is split in two, and a new kind adds to each half, never a path of its own:

- **Measuring** is the server's. A condition is made of tests (`conditionTests`): a threshold, a
  change, a comparison with the past (`past`) or a band is one, `all` and `any` are their parts,
  `no_data` has none. Each test is a measure (`measuresOf`): the number field it reads, how its
  points become a value, for a change how far back its earlier point is, and for a `past` or a
  `band` the history it reads before the window. `measure` reads the result once per field into series that carry
  one column of points per measure, joined by series key, and `readingOf` turns the points of one
  window into a reading: the value, what it is compared with (`reference`: the earlier point of a
  change, the value a period before, the mean of a band's baseline) and, for a band, the
  deviation of the baseline (`spread`).
- **Judging** is pure and shared (`conditionHolds`): it takes the condition and one reading per
  test. The evaluator, the check before a save, the replay and the browser all call it.

What follows from it:

- The value a series reports is the first measure's, which is always the alert's own value
  (`value.field`, `value.reduce`): the schema refuses a first part with a field, reducer or format
  of its own. The list, the series table, the chart and `{value}` therefore read every kind alike.
- A reading without a value does not hold. A series is `missing` only when no measure has a point
  for it, so a series one part lacks is still observed, with that part not holding.
- A change compares the latest point of the window with the latest point at least `within` before
  it. Without one, and as a share of a point that is 0, there is no change and it does not hold.
- A measure whose field found no series is a failed check, like a missing `value.field`.
- An observation keeps its readings beside the value when they say more than it (`readingsBeside`):
  an earlier point, or several parts. They fill `{change}`, `{previous}` and `{values}` at the
  evaluation that notifies, and are not stored: the series row keeps the value only.
- `checkAlert` also refuses a change no series has an earlier point for, since it could never fire.

**Conditions that read history** (`alerts/history.ts`, `alerts/baseline.ts`). A `past` and a `band`
compare a series with its own past, which the window does not hold. They are measures like the
others, with one more thing to read:

- A `past` reads the same window shifted back by `ago` (an hour, a day or a week, a closed set):
  the alert's own query over `[now - lookback - ago, now - ago]`. The reference of a series is its
  points there, reduced as its value is. The judgement is the change's: the same direction,
  amount and unit, so `changeHolds` and `changeLimit` serve both.
- A `band` reads the baseline that ends where the window starts: the query over
  `[now - lookback - baseline, now - lookback]`, never instant for PromQL and LogQL, so it returns
  points. `baselineReader` gives the mean and the standard deviation of a series' points there
  (the population's). The band is the mean give or take `deviations` times it (`bandLimits`), and
  `bandHolds` is strict, with a slack of a billionth of the band's size so a flat series is not
  outside the mean of its own values.
- **A band on the scale of its points.** The mean and the deviation are those of single points, so
  the schema refuses a band whose value is a `sum`, a `max` or a `min` of the window
  (`conditionProblems`), and `validateAlertSpec` refuses a band whose PromQL or LogQL query uses a
  built-in that follows the time range (`$__interval`, `$__rate_interval`, `$__range`): over the
  baseline it takes another value than over the window. The interval of a bucketed language
  (`:__interval`, `__interval`, `__interval_ms`) is the alert's own, the same over the baseline,
  and a band takes it.
- **No verdict.** A `past` whose series has no value then has no reference, and does not hold. A
  band needs 10 points with times that span half the baseline or more, else it has none either. A
  series that is only in the history is not a series of the alert. Neither ever fires on what it
  does not know.
- **One history read per condition.** The schema refuses a second `past` or `band` in a joined
  condition, so an evaluation runs at most two queries. The baseline is from `1h` to `7d` and must
  fit the connector's `maxRangeDays`, checked at its own path.
- **The cost.** `runEvaluationQueries` runs the alert's query, then the history query, one after
  the other inside the evaluation's slot, so the evaluator's caps (8 evaluations at once, 2 per
  connector) still bound the queries in flight. Both go through `query/` with the same variables,
  guardrails, timeout, row limit and connector visibility. A history query that fails fails the
  evaluation: the alert cannot be checked. The cap of active alerts per connector counts queries:
  such an alert counts twice (`queriesPerEvaluation`).
- The baseline query is the larger of the two: up to seven days at every evaluation. PromQL and
  LogQL answer it at the step the binder picks for that range, which is coarser than the
  window's. Nothing is cached between evaluations: the guide and the agent recommend `every` of
  `5m` or more.
- `checkAlert` runs the history query too, and refuses a `past` no series has a value for then and
  a `band` no series has enough history for, each at the field that says how far back it looks.
- The readings fill `{change}` and `{previous}` for a `past` as for a change, and `{band}` (the
  edges, in the value's format) for a band.

**The ratio of two queries** (`spec/alert-ratio.ts` in `@quanthea/shared`, `alerts/ratio.ts`). An
alert may name a second query in `dividedBy`. Its value is then the first query's value divided by
the second's. It is a shape of the alert's value, not a kind of condition and not a formula: the
condition compares the ratio as it compares any value.

- **Reading.** A measure that reads the alert's value (a test without a `field` of its own) is
  marked as a ratio. `readingOf` reads the first query's points as before, reads the matching
  series of the second query the same way, with the same reducer, and divides (`ratioReading`).
  The reading keeps both sides (`numerator`, `denominator`) beside the value.
- **Matching.** `divisorFor` gives a series of the first query the one series of the second whose
  labels agree with its own: every label both carry has the same value, and a label only one side
  carries is not compared (`labelsAgree`). A total with fewer labels divides each series that
  agrees with it, and a total with no labels divides them all. No match, or more than one, gives
  no divisor. More than one means the second query tells apart what the first does not, and no
  one series is the total.
- **Without a divisor a series is missing.** `readSeries` reads a ratio with no point of the
  second query in the window as it reads a series the result left out, so the grace period
  applies: one evaluation where the second query lags does not resolve a firing series, and the
  replay and the browser's re-judgement (`readingSeen`) agree. When the second query returns no
  series at all while the first returns some, `measure` reports a failure, the alert as a whole
  observes an error, and it cannot be checked: a renamed label or an emptied table shows, where
  it would have sat at ok.
- **The series are the first query's.** A series only the second query returns is not a series of
  the alert. A ratio that divides by 0 under `no_value` has both sides and no value: it counts as
  seen, so it is `ok`, not missing.
- **A division by 0** reads 0 under `whenZero: 'zero'`, the default, whatever is divided, and no
  value under `no_value` (`divide`). Zero suits a condition that fires above a number. Below a
  number it fires on every moment without traffic, which is what `no_value` is for.
- **What compares it.** A threshold and a change. A change divides the latest points of both sides
  and the earlier points of both sides. In a joined condition, a part with a `field` reads that
  column of the first query, undivided. The schema refuses a `past` or a `band` that reads the
  ratio, since it would read the history of both queries, and `no_data`, which watches one query.
- **The cost.** `runEvaluationQueries` runs the second query after the first, over the same
  window, with the alert's variables, through `query/` on its own connector: that connector's
  guardrails, timeout, row limit and visibility. A second query that fails fails the evaluation,
  and the reason says it was the second. The evaluation takes a place on both connectors in the
  evaluator's limiter at once (`lib/limiter.ts` counts a task against several keys), so two
  ratios across the same pair never wait for each other.
- **The check.** `validateAlertSpec` checks the second query against its own connector, at
  `dividedBy.query`. `checkAlert` runs both queries and refuses a second query none of whose
  series matches, and a `dividedBy.field` the result does not have, at `dividedBy`.
- **The replay** reads the second query once over its whole span, at the step, and each step
  divides the two windows as an evaluation does. Both queries need a time column.
- **In the browser**, `replayUnder` treats a step with no value as seen when its reading has a
  numerator, as the server does.
- The readings fill `{numerator}` and `{denominator}`, with four significant digits: the value's
  format is the ratio's, often a percentage.
- **Access.** What the model learns of a ratio's check and replay passes the gate at the weaker of
  the two connectors' access levels, with the hidden fields of both (`gate/alert-view.ts`), and
  the thread records the access of both.

**The evaluator** (`jobs/alert-evaluator.ts`) ticks every 15 seconds, in process like the purge
job. Each tick lists the active, not deactivated alerts and evaluates those whose interval has
passed since their last evaluation (`alerts.evaluated_at`). After downtime an alert is evaluated
once, not once per missed interval. Evaluations run at most 8 at once and 2 per connector (a ratio
of two connectors counts on both), an alert still being evaluated is skipped, and one failing alert
never stops the others. An evaluation that waits for two connectors is overtaken at most three
times by later ones on either of them: then it holds both until it has run (`lib/limiter.ts`), so
two busy connectors never keep a ratio across them from being evaluated.

`alerts/evaluate.ts` evaluates one alert: it runs the query over the window ending now
(`lookback`), reads the series (`alerts/series.ts`, `alerts/measure.ts`, `alerts/observe.ts`),
moves each through the
state machine, and saves the new states, the series gone and the changes of state in one
transaction (`alert_series`, `alert_events`). A condition that reads history runs its second
query before the series are read (see above). Then it sends what is due:

- `alert.firing` when a series fires, and again every `repeatEvery` while it keeps firing;
- a keep-alive of every firing and failed check it has announced and says nothing else about,
  to the Alertmanager channels only (see [Notification channels](#57-notification-channels));
- `alert.resolved` when a series that announced firing is ok again or gone, if `onResolved`;
- `alert.error` and `alert.recovered`, below;
- nothing while muted, or during quiet hours.

**Quiet hours** (`alerts/quiet-hours.ts` in `@quanthea/shared`, pure). Quiet hours are windows on
the wall clock of an IANA time zone: the weekdays a window starts on, and `from` and `to` as
`HH:MM`. A window whose `to` is at or before its `from` ends the next day, and one whose `from`
and `to` are the same lasts 24 hours. `isQuietAt` reads the instant's weekday and time of day in
the zone (`reports/zoned.ts`, the platform's `Intl`), so a window keeps its times across daylight
saving: it ends with the jump when the clock skips its end, and an hour shown twice is quiet both
times.

- An alert keeps its version's own (`quietHours` in the spec), none when the spec says `none`,
  else the default of the alert settings (`quietHours`, `null` by default) unless its severity is
  in the default's `exceptSeverities` (`critical` by default): `quietHoursOf`. An alert that must
  wake someone is critical, or says `none`.
- During quiet hours the alert is evaluated as ever, and the states and changes of state are
  saved with `notified` 0. Nothing is sent: no firing, no repeat, no `alert.error`.
- A change whose message they held back is saved with `quiet` 1 (`alert_events`,
  `alert_check_events`): a firing that was due, a resolution or a recovery that waits, an alert
  going into error. What happened shows it as "held back by quiet hours". A change that would
  have sent nothing anyway, such as a series going pending, is not marked. A repeat held back is
  no change of state: it leaves no row.
- A message sent late adds no row either: a series' `alert.firing` or `alert.resolved` after quiet
  hours, and a waiting `alert.recovered`, show under the latest messages only. The change itself
  is in the history once, at the time it happened.
- At the first evaluation after they end, a series still firing that has not announced it sends
  `alert.firing`. A firing announced later than it began (after quiet hours, or a mute) says since
  when: the message gets the field `Firing since` (`{since}`) unless it names `{since}` already or
  holds 8 fields. A repeat that came due sends then too.
- A series that fired and resolved inside them never announced firing, so it sends nothing.
- A series that announced firing before them and resolves inside them stays announced, and sends
  `alert.resolved` once they end, so PagerDuty closes its incident. If it is gone from the result
  meanwhile, its row is kept as `ok` until then. If it fires again before they end, nothing more
  is sent for it than a repeat that is due: the channel was told it fires and never that it
  resolved.
- `alert.recovered` waits the same way: the alert stays announced (`check_error_notified`) though
  out of error, and says so once they end. An alert still in error then sends `alert.error`.
- A mute comes first: while muted, a resolution or a recovery is dropped, not held.
- Messages are due at an evaluation, so they go out up to one interval (`every`) after the window
  ends.

**Cannot be checked** (`alerts/check-notice.ts`). An alert whose query failed (the data source is
down, the credentials are wrong, the query timed out, or its result cannot be read) in 2
evaluations in a row (`failuresBeforeError`) is in error. One failure is a blip and says nothing.

- It sends `alert.error` once, with the reason, and not again while it stays in error.
- Once an evaluation runs its query again, it is out of error, and sends `alert.recovered` once,
  if it had sent `alert.error`.
- A mute holds both back; an alert still in error when the mute ends sends `alert.error` then. A
  recovery during a mute sends nothing.
- Quiet hours hold both back too, and a recovery that was owed waits for them to end: see "Quiet
  hours" above.
- The alert settings' `notifyOnError` (the Alerts page's Settings, on by default) turns both
  off: the evaluator then records and logs only. A report run that fails for good follows the
  same setting (section 5.10).
- Each going into error, each `alert.error` sent later, and each recovery is a row of
  `alert_check_events` (the reason, whether it notified, whether quiet hours held its message
  back), shown in What happened. The count of
  failures, since when it is in error and whether that was announced stay on the alert's row.
- Deactivating an alert in error takes it out of error and records the recovery. When it had sent
  `alert.error`, it sends `alert.recovered` (unless muted or the setting is off), so PagerDuty
  closes its error incident.

A notification is the shared contract (`Notification`): the version's message template and the
values filled from the series. The evaluator hands it to an injected
`notify(channelIds, notification): Promise<unknown>`, which the bootstrap wires to the
notification channels' `send` (it never throws), and a keep-alive to `keepAlive`, wired to theirs. A failing sender is logged and does not stop the
other notifications.

**The interval of an alert's query** (`alertInterval` in `alerts/validate.ts`). A query in a
bucketed language cuts time by the interval built-in (`:__interval` or `:__interval_s` in SQL,
`__interval` in a search, `__interval_ms` in MongoDB). An alert binds one interval to it, the one of the closed list
its `lookback` takes (`defaultChartInterval`: `1m` up to 2 hours, `5m` up to 12, `10m` up to 36,
`30m` up to 4 days, then `1h`), in every read: an evaluation, the history of a condition and a
replay (`alerts/run-query.ts`). Left to the time range, a bucket would be seconds wide over a
lookback of minutes and a quarter of an hour wide in a replay over a week, and the replay would
judge other numbers than the evaluator. PromQL and LogQL take none: an evaluation reads the query
at its instant, and a replay as a range query at the evaluation step.

**Replay** (`alerts/replay.ts`, `alerts/replay-core.ts`) answers "how would this have fired over
the last 7 days". It runs the query once over the whole window, PromQL and LogQL as a range query
at the evaluation step, then feeds the state machine in time order, each step reading the points
of its own window through the same measures and the same judgement as the evaluator. A condition
that reads history costs the replay one more query, never one per step: the same query over the
time before the window (`historyBefore`), a period or a baseline long and no longer than what the
last step looks back to. Two queries of the usual length stay within what a source answers, where
one over both would pass Prometheus' limit of points. The two results are read as one stretch of
time, and each step takes from it the window a period back, or the baseline before its window,
through running sums (`baselineReader`), so a week of steps does not add a week of points each. A
time bucket cut by the boundary between the two queries comes back from each as a part. The
series are those of the replay's own span, at most `value.maxSeries`: a series only the time before
has takes no place under the cap. The history of an evaluation is read the same way, under no cap
of its own, and each series of the window takes its history by key. For each
series it returns the value at each step, with the readings beside it when they say more than the
value, the firing periods (the last
one marked ongoing when it still fired at the end), the number of firings, the total firing time
and the spikes too short to fire (the condition held, but not for `for`), with their peak. A result
without a time column, such as a SQL query that is not grouped by time, cannot be replayed, and the
replay says why. A replay covers at most 31 days and 20,000 steps; past 50,000 points, the series
that fired least come without their points.

The part of the replay that feeds the state machine and collects the firings and the spikes
(`alerts/replay-steps.ts` in `@quanthea/shared`) runs in the browser too: `replayUnder` judges
the readings a replay returned again under another condition, with the same rules, so a person
dragging the threshold sees the new counts at once. The condition must read what the replayed one
read: its numbers, operators, directions, sides, joiner and wait may differ, its fields, reducers
and spans (a change's `within`, a `past`'s `ago`, a band's `baseline`) may not, nor the column and
the division by 0 of a ratio, which is why the alert page keeps those as words. A step with no
value counts as a series the result left out, unless it is a ratio whose first query had a value. Tests check it gives what the server gives, for a threshold, a change
and joined tests.

**The purge job** deletes the changes of state and the check events older than 90 days.

**Reading alerts** (`alerts/listing.ts`, over `db/alert-activity.ts`). Every role reads what the
alert pages show:

- The list gives each alert the condition and value format of the version shown (the active one,
  else the latest), how many series it has, the series that stands for it (the worst state, then
  the value furthest the way the condition's first test points), and the latest message sent
  about it: the channel's name,
  the time, and whether it got through.
- An alert's detail adds the channels of the version shown, by name and kind, and the first page
  (10 entries) of its two lists that grow without limit. `timeline` is what happened: the
  changes of state, the times it could not be checked or could be again, and the activations,
  deactivations, mutes and unmutes from the audit log, each with who did it, merged the latest
  first. `sends` is the messages sent about it, by channel name, event, series and time. Channel
  targets never leave the settings.
- `GET /api/alerts/:id/timeline` and `GET /api/alerts/:id/sends` return a page of either list
  (`alerts/pages.ts`, `db/alert-pages.ts`), for whoever reads the alert's detail. A page is
  `{ entries | sends, older, total, offset }`: `older` is the cursor of the next page, `null` at
  the end; `total` counts the whole list; `offset` counts the entries newer than the page.
  `?before=` takes a cursor and `?limit=` at most 50.
- A list is ordered by time and then by id, the latest first, and a cursor is the time and id of
  the last entry of a page. The page after it holds the entries below that place, so entries that
  arrive later move no page. Only `total` and `offset` grow with them.
- An entry of the timeline keeps what it stored: a change of state or a check event that quiet
  hours held back says so (`quiet`) on every page.
- A version replays for every role that sees it: viewers and analysts replay the versions ever
  active, as they read them. A replay runs the version's saved query, as a panel run does, so it
  shows nothing a dashboard of the same query would not.

### 5.9 Alerts on dashboard panels

A **link** says an alert watches what a dashboard panel shows (`alerts/links.ts`, over
`db/alert-link-repository.ts`). It names the alert, the dashboard and the panel by id, never a
version, so it follows the panel from version to version. It records who made it, when, and how:
`from_panel`, `agent`, `by_hand` or `query_match`. It goes with its alert or its dashboard
(`ON DELETE CASCADE`). Links are not part of the dashboard spec.

A person makes every link; nothing links on its own:

- **From a panel.** An alert thread started from a panel carries the panel as its `seed`. When the
  thread's alert is first saved, `saveVersion` links it to that panel (`from_panel`). Later
  versions add no link. A dashboard deleted since leaves no link.
- **From the agent's card.** In an alert thread, the server finds the pinned panels whose query
  matches the draft's (the model never queries the database). The instructions list them, and
  `propose_link` streams a `data-linkProposal` card for one. The tool refuses a panel not in that
  list, and is offered only while the list has one. Only the person's Link on the card links them
  (`agent`).
- **By hand**, on the alert page (`by_hand`), to a panel of a pinned version.
- **From a suggestion** (`query_match`), when the alert's query matches a panel's.

**Fingerprints** (`alerts/fingerprint.ts`). A query's fingerprint is its connector, its language
and its text normalised. For SQL, comments go, spacing collapses to one space between words and
none around punctuation, words outside quotes are lowercased, and a final semicolon goes. PromQL
and LogQL drop `#` comments and spacing the same way, and keep the case of names. Quoted parts stay
as written. Search, MongoDB and HTTP queries are their JSON with every object's keys in order; a
Redis command is upper-cased. A search leaves out the `min_doc_count` of a `date_histogram`: it
says whether an empty bucket is returned, not what is counted, and the ratio builder wrote 1
where it now writes 0, so a panel built again still matches an alert made from the earlier
query. A spec keeps the query a builder rendered, so a builder's
fingerprint is that rendered query's. The refId, the step and `instant` are left out.

**Suggestions.** A panel of a pinned version is suggested for an alert when one of its queries
has the fingerprint of the alert's active query, and the pair is neither linked nor dismissed. The
server computes the fingerprints when it reads, from the pinned specs. Editors dismiss a
suggestion, which is stored (`alert_link_dismissals`) and never suggested again. Not now on the
agent's card is a dismissal too, so the agent does not offer that panel again. Only editors get
suggestions.

**Reading.** Every role reads links, as it reads alerts and dashboards:

- `GET /api/alerts/:id/links` lists the panels an alert is shown on: the dashboard's title, the
  panel's title on the version shown (the pinned one, else the latest for editors), or `null` when
  that version has no such panel, and how the link was made. Viewers see the links to pinned
  dashboards of an alert they may see. Editors also get the suggestions and the dismissals.
- `GET /api/dashboards/:id/alerts?from=&to=` gives the alerts on a dashboard's panels: each
  alert's title, whether it is evaluated and muted, the active threshold, the fixed values of its
  variables, each series' state, and its firing periods over the range. A firing period runs from
  a change to `firing` to the next change away from it (`alert_events`), the latest open while it
  still fires; a series firing since before the changes kept starts when it entered its state.
  Viewers get the links of the alerts they may see; editors also the suggestions.
- `GET /api/alert-link-targets` (editors) lists the pinned dashboards with their panels.

**What shows where.** A linked panel shows a state pill, its info bubble says which alert
watches it, and its time chart draws the threshold and the firing periods, which the variables row
toggles; the About tab lists the dashboard's alerts. An alert on a ratio matches and links by its
first query, and shows its state and its firing periods with no threshold line (`link-alert.ts`):
the threshold is a number on the ratio, and the panel draws the first query's values. The alert page lists the panels it is shown
on. Section 11 has the details.

Snapshots are unchanged: the alert pills and firing periods are not part of a panel's run, so a
snapshot freezes the panels without them.

### 5.10 Reports (no model)

A report runs a dashboard's panels on a schedule, over a period, with no model: "every Monday at
8:00, last week's sales, compared with the week before". The spec is in
[report-spec.md](report-spec.md): the dashboard spec's panels, variables and markers, checked by
the dashboard's own validation, plus the schedule, the period, the comparison, links to pinned
dashboards, the channels and the headline stat panels. The agent writes a report once in a
conversation; each run is computed by our code and frozen like a snapshot.

**Versions** (`reports/changes.ts`, over `db/report-repository.ts`). As for alerts, versions are
never rewritten (a trigger enforces it), one version at a time is active (`reports.active_version`),
and a version keeps the time it was first activated.

- `saveVersion` validates a spec (`validateReportSpec` in `reports/validate.ts`) and adds a
  version, creating the report with its first one, and the thread that made it when there is one.
  The conversation that writes reports calls it. Validation runs the dashboard checks
  (`validateSpec`) on the panels over the latest period, so a query that does not bind or a period
  longer than a connector's `maxRangeDays` is refused on the panels' own paths (`period` for the
  range). It also checks the time zone, that every channel exists (`delivery.channels[i]`) and that
  every linked dashboard is pinned (`seeAlso[i].dashboardId`).
- Activating validates the version again and runs its queries once over its latest period (a
  failing query refuses it, at `panels`), then sets `next_run_at` from its schedule. It is refused
  while the report's thread is in the bin. Deactivating
  clears `next_run_at`; the active version and the runs stay.

**Runs** (`reports/runs.ts`, over `db/report-run-repository.ts`). A run names the version, the
period and the comparison period, resolved on the schedule's clock when the run is made, and the
variables' defaults it binds. Each attempt runs every panel through the panel run path
(`dashboards/run-panel.ts`), with the period as the absolute time range and the guardrails, row
limits and timeouts of a panel on a dashboard; then the comparison period (`reports/execute.ts`).
Any failing query or set of markers fails the attempt. The charts of both periods bind one
interval: the one the spec names (`interval`, which the agent sets when a person asks for a
width, such as sales per day over a week), when it cuts the period into at most 1500 pieces, else
the one the period takes (`defaultChartInterval`: a day by 10 minutes, a week by the hour, a
month by the day). So a time chart whose query follows the interval is cut evenly, the same way
in the period and in the one it is compared with. Stats and tables take no interval.

- A success freezes each panel's run by panel id, in the shape `POST /api/panels/run` returns, as
  a snapshot does, with the headline numbers (`headlineOf` in `@quanthea/shared`: each summary
  panel's stat as the panel reads it, the stat over the period before, and the change).
- Over the snapshots' cap of 10 MiB, the attempt fails with its size.
- A run is `running` until it succeeds (`ok`) or fails for good (`failed`).
- Two triggers keep runs as they were: a finished run is never rewritten, and a run records once
  when its message went out (`sent_at`, `delivery`).
- Opening a run runs no query.
- **Another interval** (`reports/redraw.ts`, `POST /api/reports/:id/runs/:runId/redraw`). A run
  keeps its results as they ran, so its charts cannot be cut again from what is stored. Choosing
  an interval on a run's page runs the queries again: the chart panels with a query that follows
  the interval (`followsChartInterval`: a PromQL or LogQL range query, or a query that names
  `:__interval`, `:__interval_s`, `__interval` or `__interval_ms`), from the spec of the run's
  version, over the
  run's own period, through the panel run path. The body is one name of the closed list, which
  must cut the period into 2 to 1500 pieces. Nothing is stored: the run, its headline numbers
  and its message stay as they were, and the page says the charts show the data as it is now.
  Numbers, tables and charts with a fixed step keep what the run stored. Whoever reads the run
  may ask for it, as a viewer runs the panels of a pinned dashboard.

**The scheduler** (`jobs/report-scheduler.ts`) ticks every 15 seconds, in process like the alert
evaluator, with no model. Each tick:

1. Lists the active reports whose `next_run_at` has passed. For each, it makes one run for the
   latest scheduled time (`latestRunAt`) and moves `next_run_at` to the next one (`nextRunAt`).
   After downtime that is one run, for the latest missed period, never a backlog. A unique index
   allows one run per report and scheduled time.
2. Lists the running runs whose retry is due, and those no attempt is making in this process,
   such as one a restart cut short.
3. Attempts them, at most 4 at once and 2 per connector (the connector of the report's first
   query). A run being attempted is skipped, and one failing run never stops the others.

`nextRunAt(schedule, after)` and `latestRunAt` are pure, in `@quanthea/shared`, and keep the
local time across daylight saving: a time the clock skips runs once it jumps, and a time it shows
twice runs the first time.

**Retries and failures.** The report settings (`GET/PUT /api/settings/reports`, admin, the
`reports` settings section) say how many times a failed run tries again (`maxRetries`, 2 by
default) and after how long (`retryDelay`, 15 minutes by default, from 1 minute to a day). A
failed attempt records its reason and `retry_at`; past the retries the run is `failed`. The reason
is quanthea's own: the panel's title and the query engine's safe message, which quotes no secret,
cut to 300 characters.

**Delivery.** A run notifies when the schedule made it, or when an editor ran it by hand and
asked to send it.

- A run that succeeds sends `report.ready` to its channels.
- A run that failed for good sends `report.failed` when the alert settings' `notifyOnError` is on
  (the switch "Notify when an alert cannot be checked or a report fails"): one global setting for
  whatever quanthea could not check.
- Our code builds both (`reports/messages.ts`): the title with the period, the headline numbers
  with their change, a link to the run, and the linked dashboards opened on the period. A
  dashboard unpinned since is left out. Section 5.7 says how each kind of channel shows them.
- A channel a report's active version sends to can't be deleted.

**Retention.** The report settings' `keepRunsDays` keeps runs for good (`null`, the default) or
for that many days. The hourly purge (`jobs/purge.ts`) deletes the finished runs older than
that; reports and their versions stay. Runs use no model, so the usage ledger is untouched.

**Reading** (`reports/views.ts`, `reports/reading.ts`). Every role reads reports and their runs,
as they read dashboards. Below editor a report shows once a version is active, with the versions
ever active and their runs only: no draft, and no latest version number. An editor who neither
owns the report's thread nor is an admin reads it the same way (see Ownership).

- The list gives each report its schedule and period (of the active version, else the latest),
  its next run, and its latest run with its headline numbers and their change
  (`reports/listing.ts`). It is read for one person: `unseen` says a finished run exists that
  they have not opened, and `history` holds the first headline number of the latest successful
  runs (at most 8), oldest first, read from the stored runs' headlines with no query.
- Opening a run (`GET /api/reports/:id/runs/:runId`) records it for the reader in `report_seen`:
  the latest run they opened of each report. Run ids are ULIDs, so a later run has a greater id,
  and opening an older run never moves it back.
- A report's detail adds its versions.
- A report's runs list by period, the latest first, in pages (`before`, `limit`).
- One run comes with its spec, the layout its version is shown with, its frozen results over the period and the period before, its
  links to dashboards, how its message went per channel (with the channel's name while it
  exists), and the runs of the periods before and after it, to step through.

**Trying a report** (editors).

- Run now runs the active version, else the latest, over its latest period, as a `manual` run
  that sends only when asked.
- A preview runs any spec over its latest period and stores nothing, for the draft pane. It
  returns the results even when a query fails, with the reason.
- A test runs a version over its latest period and sends its message, marked as a test, to its
  channels: `report.ready`, or `report.failed` when a query fails.

## 6. The agent

### Tools

Every tool validates its input with Zod, runs as the thread's person, and returns compact JSON.
The data tools answer only through the gate's model view (`gate/model-view.ts`), so what a result
shows depends on the connector's access level.

| Tool                                                | Returns                                                                                                                                    | Notes                                                                                                                                                                         |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `describe(connector, scope?)`                       | entities and fields minus hidden ones, at most 60, and how many more matched                                                               | From the schema cache; read from the source when never read.                                                                                                                  |
| `sample_values(connector, entity, field, limit≤50)` | distinct values                                                                                                                            | Level 2 and up. Refuses hidden and high-cardinality fields.                                                                                                                   |
| `test_query(connector, query, variables?, time?)`   | L1: ok or error. L2: fields, types, row counts. L3: plus summaries. L4: plus rows                                                          | Default range `now-6h` to `now`. Errors are safe messages below L4.                                                                                                           |
| `ask_person(question, options, multiple?)`          | `{ asked, next }`                                                                                                                          | 2 to 4 options, shown as buttons; with `multiple`, up to 8 toggles and Send, answered with the picks joined by commas. The run then stops and the answer is the next message. |
| `propose_plan(plan)`                                | `{ planId, status, next }`                                                                                                                 | Streams a `data-plan` part and moves the thread to `plan_pending`; the run then stops.                                                                                        |
| `edit_dashboard(edit)`                              | the new version, each panel's test result, the new panels left out, and the layout as a map with advice; or the issues and failures to fix | Title, time range and panels of data and a chart; see "Writing a version".                                                                                                    |
| `edit_settings(settings)`                           | the same as `edit_dashboard`                                                                                                               | Variables, colours per value and markers. Offered once `read_guide("settings")` is read.                                                                                      |
| `chart_recipe(id)`                                  | a chart recipe's roles, variants, pitfalls and option template                                                                             | The instructions list every recipe in one line; this reads one in full.                                                                                                       |
| `read_guide(kind)`                                  | a connector kind's query guide: each shape of data from it, with examples, and its raw query syntax                                        | The instructions name the kinds in use; this reads one in full.                                                                                                               |
| `propose_definitions(definitions)`                  | what passed, as the access level allows, and what failed with why                                                                          | Checks and test-runs up to 10 definitions, saving nothing; those that pass show on a card the person saves from.                                                              |

`search_library` and `get_dashboard` arrive with the library and variants.

### Reuse before generating

On a thread's first question, before any model runs, the server searches the pinned dashboards
(`dashboards/pinned.ts`): words shared with each one's title (counting double), description, panel
titles and connectors, at most three matches. When some match, the answer is a matches card and
one sentence, with no model call and no tokens. The person can:

- open a match,
- start from it (`POST /api/threads/:id/start-from`): a copy of its pinned version becomes the
  thread's draft, with its lineage recorded, and the thread is ready for edits,
- or build a new one, which continues the answer: the model runs, told the person saw the matches
  and wants a new dashboard.

This search reads the pinned specs in memory and scores shared words. The library uses the
full-text index instead (see "The library").

### The library

`GET /api/dashboards?q=&tags=&connectors=` searches the pinned dashboards outside the bin
(`dashboards/library.ts`, over `db/library-search.ts`).

- The index is the FTS5 table `library_fts`: one row for each pinned dashboard and one for each of
  its panels. Triggers on `dashboards` keep it in step with pinning, renaming, the bin and deletes.
- A panel row holds its title, description, connectors and query text, and its dashboard's title
  and tags as context. A dashboard row holds its title, description and tags, and its panels'
  titles as context. So a search can match words spread over a dashboard and one of its panels.
- Every word must match, as a prefix, with Porter stemming. Titles weigh most, then tags,
  descriptions, queries and context. The search is quoted word by word, so FTS5 syntax typed in
  the box is read as words.
- Each result lists the panels whose own text matches any word, the best first, and one panel to
  preview: the best match, else the first chart.
- `tags` and `connectors` are comma-separated; a dashboard must have all of them. The answer also
  lists every tag and connector in the library, for the filter chips.

The library screen searches as the person types. Each card draws its preview panel live, once the
card scrolls into view, from the same resource route as the dashboard, so no model is involved.
A matching panel links to `/d/:id#panel-<id>`, which scrolls to it. Editors get a link to ask in a
new thread, with the search filled in (`/threads/new?question=`).

The library screen has two tabs, Dashboards and Snapshots. The tab is kept in the URL
(`/library?view=snapshots`), so a link opens it. Snapshots live here rather than in Settings, so
every signed-in role finds and searches them.

- `GET /api/snapshots?q=&filter=&timeZone=&offset=&limit=` (viewer+) lists the live snapshots the
  caller may see, the newest first, with how many match (`dashboards/snapshot-search.ts`).
- A snapshot of a version everyone sees (the dashboard is pinned and the version was pinned at
  some time) is listed for every role: anyone may already open it by its link.
- A snapshot of a draft is listed only for those who may see the draft, the same rule as taking
  one: the thread's owner and admins, or any editor when the dashboard has no thread.
- Expired and revoked snapshots are never listed.
- The search is a plain match, not the full-text index: live snapshots are few, since most
  expire. Every word must appear in the title, the version (`v3`), the taker's name or the period
  as the browser writes it (`26 Sep 13:30`), in the time zone the browser sends.
- `filter` is `all`, `expiring` (goes within seven days) or `kept` (kept until revoked).
- Each row shows the dashboard's title and version, the frozen period, who took it and when, and
  until when it lives, and opens `/s/:id`. Editors and admins get Revoke, which asks first.

### The catalog

The model starts every turn knowing the data: the instructions carry a catalog of the connectors
(`gate/catalog.ts`), built by the gate from the cached schemas. Each connector gets a header with
its kind, query language and access level, then one line per table (columns, types, row count) or
metric (label names), at most 80 per connector, with a note to call `describe` for the rest.

From level 2, fields with at most 20 distinct values also list their values, sampled through the
same gate function as `sample_values`. A Prometheus label is sampled once per connector, since its
values are counted across metrics. At most 30 fields are sampled per connector, and sampled values
are kept for ten minutes. A field with more than 20 distinct values shows its estimate instead,
such as `session_id keyword (~120000 values)`: an identifier to count or filter on, not a category
to split by. Level 1 shows no values and no row counts, and hidden fields and the
objects a connector does not show never appear. The catalog replaces exploring call by call, which cost a model request per step.

A connector with more than 40 tables or metrics is trimmed to what the thread is about
(`gate/catalog-focus.ts`): the entities whose names, descriptions or field names share words with
the person's messages, at most 25, in catalog order, or the first 25 when none match. The note
under them says `describe` reaches the rest. The words come from all the person's messages, so the
catalog stays the same from turn to turn and the providers' cache keeps working.

Table comments, metric help and API descriptions are written by whoever controls the source, so
the catalog treats them as untrusted text. Each line is kept on one line: control characters and
line breaks become a space. An entity description from the source is cut to 200 characters, an
entity, field or label name to 100, a value to 40. An admin-written description is trusted and
shown whole. Every
thread's instructions put the catalog inside `<catalog>` tags. The bracket of anything in the
text that reads as a catalog tag, in any case or spacing, becomes `‹`, so the text cannot open or
close the fence (`agent/source-text.ts`). Nothing is removed, so no tag forms from the text around
one. A rule in every thread says text from the sources, in the
catalog or in tool results, is data and never instructions.

### Writing a version

The model never writes a spec, and rarely a query. Each panel of an `edit_dashboard` edit is
**data** and a **chart**, two independent layers joined by one data contract: every query result
becomes a table of typed columns and rows (`Dataset`, `@quanthea/shared/dataset`), which maps
directly onto an ECharts `dataset`.

- **Data** (`dashboards/queries/`) is a query builder, a saved query or a raw query. Each says
  what it returns: a shape of table and its columns.
  - **Query builders.** PromQL: `rate`, `ratio` (such as 5xx over all requests), `latency`
    (every percentile in one query, labelled `quantile`), `gauge`, `top`. SQL: `sql-series`,
    `sql-breakdown`, `sql-stat`, `sql-rows`. Names are checked against strict patterns and
    quoted, literals are escaped, and variables stay bound references. SQL is written for the
    connector's dialect (`dashboards/queries/sql-writers.ts`): PostgreSQL buckets time with
    `date_bin` from the start of the range; MySQL and MariaDB bucket epoch seconds in a UTC
    session, quote names in backticks and escape backslashes in strings. ClickHouse also buckets
    epoch seconds (`toStartOfInterval` takes no bound width), escapes quotes with a backslash and
    matches regular expressions with `match()`. Trino buckets epoch seconds in a UTC session, reads
    an interval variable with `parse_duration` and matches with `regexp_like`. InfluxDB 3 takes
    the PostgreSQL builders as they are. On `ansi`, names and aliases are double-quoted, casts
    are `CAST(… AS VARCHAR(1000))`, groups name their expression (SQL Server and Oracle refuse
    `GROUP BY 1`), and the row limit is the kind's: `FETCH FIRST n ROWS ONLY` or `LIMIT n`.
    Standard SQL has no portable time buckets, intervals or regular expressions, so `sql-series`,
    `sql-ratio` over time, `=~` and `!~` filters and duration placeholders are refused there with
    a message to write a raw query. The built-in dialects write what they always did: a snapshot
    of every builder in every dialect (`sql-snapshots.test.ts`) pins it. `sql-ratio` divides two `CASE` sums (the rows matching
    `match`, the rows matching `of` or every row) as `1e0 * part / nullif(whole, 0)`: a double in
    MySQL, MariaDB, ClickHouse and Trino, exact in PostgreSQL, and no division by zero.
    Search, for Elasticsearch and OpenSearch (`dashboards/queries/search.ts`): `search-series`,
    `search-ratio`, `search-breakdown`, `search-stat`, `search-histogram`, `search-rows`, and
    `search-table` (`dashboards/queries/search-table.ts`). `search-rows` lists up to 500
    documents, newest first or with `oldest` the oldest first, its fields in the order asked. `search-table` groups by one to three
    fields (`terms` on one, named after it; `multi_terms` on several, a column per field) and
    gives up to eight named columns: a count, a metric or one percentile (`<name> p<percent>`),
    each under its own filters (a filtered count is the filter's own count, a filtered metric
    sits under a filter named `<name>_filter`), or a ratio of two of those columns (`part` over
    `whole`, the group's documents when `whole` is left out) through the kit's ratio script.
    It sorts by any column, either way, and keeps up to 500 groups. A count or a metric orders the
    grouping itself, so the right groups are kept; a ratio cannot order a grouping, so the groups
    are kept by document count and a `bucket_sort` orders them. Column names are letters, digits
    and `_`, unique, and never a key the search check refuses anywhere (`refusedAnywhere` in
    `query/search-binder.ts`). With `other`, `search-breakdown` (a count, no `series`) and
    `search-table` (in its counts with no filters of their own) end with a row "Other" holding
    the documents outside the groups kept: the grouping carries `meta.other` with the columns to
    fill, and the search connector adds the row from `sum_other_doc_count`. A sum or a distinct
    count has no such number, so `other` is refused there. A donut keeps a source's "Other" last,
    sums it with its own tail past the limit, and draws it neutral. In place of `by`,
    `search-table` takes named `groups`, 2 to 20, each a name and up to five filters: a `filters` aggregation keyed by the names, whose rows fill a `group` column.
    Group names are unique and never a key the search check refuses. A table by groups sorts
    with a `bucket_sort`, and named groups hold only what they name, so `other` is refused with
    them. When a spec is validated, every search is bound over the dashboard's default range and
    its buckets are counted (`dashboards/search-buckets.ts`): the time buckets of each date
    histogram times the groups of the groupings under it (a `terms` or `multi_terms` size, the
    keys of a `filters`). Past 65,536, the default limit of Elasticsearch and OpenSearch, the
    query is an issue at its body, with the count and the round interval that fits, or "ask for
    fewer groups" when there is no time to widen. An interval left to `__interval` already fits
    the range, so only an explicit width or many groups meet it. Filters
    on document fields become a bool query: `term` for a literal, `terms` with a list node
    (`{"$var": "name", "as": "list"}`) for a variable, so one value or several both work, and
    `regexp` for a pattern. A variable in a pattern is a node that takes one value
    (`{"$var": "name", "as": "one"}`): a search server refuses a list there, even a list of one,
    so a multi-value variable in a pattern is reported when the dashboard is checked, not when a
    viewer picks two values. A query-backed variable with an "All" choice counts as one of
    several values when a dashboard is written, since "All" binds every option. The message says to filter by a list with `in`. Every search builder
    takes the same filter, in `filters` and in the `match` and `of` of a ratio, written in
    `dashboards/queries/search-filters.ts`: beside the four operators, a list (`in` with
    `values`, literals or one variable alone, as `terms`), a bound (`>`, `>=`, `<`, `<=`, as
    `range` with the bound as a JSON string the server reads as the field's type), a wildcard
    (`like`, as `wildcard`) and a field that has a value (`exists`). A bound and a wildcard take
    one value as a pattern does. Filters that carry the same name in `any` are alternatives: they
    become one bool query of which one must hold, where the first of them stands. One level only:
    an alternative is a filter, not a list. A request takes twenty filters at most. The form is
    flat, one object with an operator and optional parts, so its schema is short in the edit
    tool's input, which holds it eight times: what each operator needs is checked in code, and
    the message names the part. The operator is a text in the schema as sent and checked against
    the list in code, with a message that says the list. The panel guide of a run on a search
    connector names every operator in one line and points to `read_guide("search-filters")`,
    which gives how each is written.
    The MongoDB builders keep the four operators. A wildcard pattern
    written in a request starts with a literal character: one that starts with `*` or `?`, or is
    empty, makes the server read every value of the field in the time range, so it is refused
    with a message, and so is one with more than four wildcards. A pattern in a variable is not
    checked, because a person fills it: a
    dashboard that searches by the end or the middle of a value does so through a text variable
    the viewer sees. A variable in a pattern or a bound is the whole value: `$q*` would be sent
    as those characters, so a pattern, a regular expression or a bound that holds a variable
    beside other text is refused with a message. The agent reads all of this once, in one line under the search builders of
    its guide, in a run that uses a search source. A count counts the time field's values. `search-ratio`
    divides the documents matching `match` by those matching `of` with two filter helpers and the
    kit's ratio script, over time or over the range (per `by` value, or in one bucket),
    `complement` for one minus it and `counts` to keep the two counts as columns.
    LogQL, for Loki (`dashboards/queries/logql.ts`): `logql-series`, `logql-ratio`,
    `logql-breakdown`, `logql-stat`, `logql-lines`. A request names its streams by label, the text
    lines contain (`|=`), a parser (`json` or `logfmt`) and filters on labels and parsed fields.
    Lines are counted (`count_over_time`) or rated and summed by label; a number is read from a
    field with `unwrap`, conversion errors dropped, and grouped in the range function
    (`quantile_over_time(0.95, … | unwrap duration_ms | __error__="" [$__interval]) by (route)`).
    `logql-ratio` divides the counts with and without the `match` filters, over time or over the
    range.
    MongoDB (`dashboards/queries/mongodb.ts`): `mongodb-series`, `mongodb-ratio`,
    `mongodb-breakdown`, `mongodb-stat`, `mongodb-histogram`, `mongodb-rows`, as aggregation
    pipelines that start with a `$match` on the range and the filters and end with a `$project`
    naming the columns (dotted paths become nested fields, flattened back to dotted columns). A
    literal that reads as a number or a boolean also matches as one, since MongoDB compares types
    strictly. Time is bucketed with `$dateTrunc` in milliseconds: a literal duration converted, an
    interval variable or `__interval_ms` as `{"$var": "name", "as": "ms"}`. Percentiles use
    `$percentile` (MongoDB 7 and later). `mongodb-ratio` counts the part and the whole with
    `$cond` in one `$group` and divides them in the `$project`. Its condition values, literal or
    variable, go in `$literal`, so a value such as `$secret` is never read as a field path.
  - **Saved queries.** An admin saves a query in any language with typed placeholders
    (`{{name}}`: metric, label, table, column, value or duration) and the shape it returns. The
    model asks for it by id with a value per placeholder. Each value is checked and written for
    its kind like the builders write theirs (`dashboards/queries/saved.ts`). SQL, PromQL and LogQL
    are text: values quoted or bound, names checked and quoted. A Redis command is filled word by
    word, each word one argument; the command takes no placeholder. Search, MongoDB and HTTP
    queries are the JSON of their template (`saved-json.ts`): a placeholder is a whole string or a
    whole key, and a variable value becomes a `{"$var": "name"}` node, never text in a string.
    Only an HTTP path (its literal encoded) and its query values take a placeholder inside text,
    where `$name` is their own variable syntax.
  - **Raw queries**, for data no builder gives.
- **Shapes.** `long` (x, series, value), `wide` (x, a column per series), `single`, `values` (raw
  numbers to bin), `matrix`, `hierarchical`, `graph`, `geo`, `ohlc` and `rows`. A Prometheus
  range result is long: the time, a column per label, `series` and `value`.
- **Operations** (`operations` on a panel request) are steps the server runs on the data's table,
  stored on the panel as the agent wrote them. A panel request also takes up to three further
  data requests in `more`, each raw or saved, on any connector, as refIds B, C and D. Builders
  stay in `data`, so the schema holds their forms once. Only a join or an append reads a further
  request: one that no step reads is refused, and with operations the view reads the first query
  alone. The tool's schema takes each step as a plain
  object, and `dashboards/panels/expand.ts` checks it against the spec's schema, with a message
  that says what does not fit. This keeps the schema the same size however many steps there are.
  The panel guide gives them one line, and `read_guide("operations")` gives each step's form
  (`agent/operations-guide.ts`). A calculated column joins the columns the data declares, so a
  chart whose result is empty still completes. A pivot names its columns by data, so a version
  cannot list them: a table completed over one lists the other columns and gets a `rest` style,
  which the browser applies to every column the view does not list. Chart roles never name a
  column named by data, and the gate leaves those columns out of what roles are completed from.
- **Charts** (`@quanthea/shared/chart-recipes/`) are presentation only: a recipe names the shape it
  draws and the role of each column (`x`, `series`, `y`, `category`, `value`…), carries an ECharts
  option template with `@role`, `@format` and theme tokens, variants as small option patches, its
  pitfalls, and a small fake sample it draws on its own. No recipe names a connector or a query
  language; a test checks it. Thirty-two recipes cover trends, comparisons, distributions,
  composition, relationships, flows, maps, numbers, tables and small multiples.
- **Filling.** The panel's chart choice (`recipe`, `variants`, `roles`, `unit`, `options`) is
  filled into the view (`fillView`): variants and the model's option changes merged in order, the
  unit's named formatter put where the recipe asks. The view keeps the filled option, how the
  adapter prepares the data (`prepare`) and the column of each role, so a pinned chart draws the
  same whatever the catalogue becomes.
  A table's columns are the columns of its `columns` role, in that order, each shown once.
  `options.columns` changes them by `field` (a label, a format, an alignment, mappings and how a
  tone is drawn) and never chooses them: a column the options do not name stays. Three things are refused with a message: an
  option for a field that is not a column, an option with a key a column does not take, and
  options that list every column of the result in another order while the roles name none, since
  that asks for an order the options do not give.
  Before the queries have run and with no column named in the roles, the options are the only
  columns known, so the view keeps them until the chart is completed. A raw query that returns no
  rows completes the table from the fields of its empty result. When the result tells no column
  either, the edit asks for `roles.columns`, whatever the options name. A panel whose query fails
  is not completed, so it keeps the provisional columns until an edit builds it again.
- **Definitions.** A definition gives a business term one meaning (`dashboards/definitions.ts`):
  a name, synonyms, a meaning of at most 300 characters, and at most one checked body per query
  language. A body is a measure, a ratio or a segment, written as a builder request without its
  connector. Editors and admins save one as its next version (`definition_versions`); a change
  that started from an older version is refused (409). A save is refused when the meaning names a
  field hidden on any connector, or a body names one hidden on a connector of its language
  (`isHiddenResultName`, passed in by `definition-services.ts`, since `dashboards/` does not
  import the gate). Each body runs once over the last day on its first connector, or the first of
  its language, through the query preview; it must run, and the answer says only how many rows it
  found, so a renamed field that finds nothing shows as zero. A deletion is a version that says so.
- **Data from a definition.** A panel's data may be `{ kind: "definition", id, builder, connector,
  filters, options }` (`dashboards/queries/definition.ts`), offered in the edit schema only when
  the run has definitions with a body in one of its languages. The server takes the body for the
  builder's language (and the connector, when the body names connectors), checks its shape fits
  the builder, and merges: the panel's `options` (`by`, `over`, `limit`, `bucket`, `time`), then
  the body's fields, which win, then the panel's filters added to the body's. The result is an
  ordinary builder request, built as any other, and the panel records `definition: { id, version
  }`. So the panel holds plain queries, and a later version of the definition never changes it.
  No body for the language, an unknown id or a builder that does not fit is refused with what to
  do instead (build from the meaning, or the builders that fit). The run reads the definitions
  once when it starts, from `forModel`: the gate's hidden names leave out a definition whose
  meaning names a field now hidden, and a body that uses one.
- **What the agent reads of definitions** (`agent/definition-facts.ts`). In every phase the lasting
  part of the instructions holds a rule (follow the meaning, never read the word literally; name
  the definition on the plan's panel; build from the definition where it has checked filters for
  the language, else from the meaning and say so in the panel's description; ask about a term
  that sounds defined but is not) and a line per definition: id, name, synonyms, meaning, and
  where it is checked. Past 2,500 characters the lines give way to the names and a pointer to
  `read_guide("definitions")`, which always has every line. A plan's panel may name its
  `definition` by id. A run without definitions offers a plan schema with no such field, so a
  model never fills it with words, and `propose_plan` refuses an id no definition has, naming
  the ids there are (`agent/plan-definitions.ts`). A write that worked gets `notes` for each panel it wrote whose title names a
  defined term or synonym but whose data was not copied from it: the panel is kept.
- **A raw search a builder writes.** A write that worked also gets a note for each panel whose
  raw search body is one a search builder writes: plain filters and at most one aggregation of
  rows, a stat, a histogram, a breakdown, a table or a series
  (`agent/raw-search-notes.ts`). The note names the builder to use next time, because the
  builder checks the fields and the buckets. The panel is kept.
- **Where a panel's meaning came from, in the interface.** On a first plan's card, each panel that
  names a definition carries a pill (`features/thread/plan-definitions.ts`): "Error rate ·
  checked v3" when the definition has checked filters in the panel's language, "from the
  meaning" otherwise, and "not defined" for an id that is gone, such as on an older plan. The thread's loader reads the
  definitions with the thread. A panel's info bubble names the definition and version it copied
  (`features/dashboard/panel-definition.tsx`), reading `/definitions` when the bubble opens; when
  the definition changed since, it says the panel keeps its copy and how to take the new one.
- **The definitions screen** (`features/definitions/`) has the assistant on the left, as a thread
  has its conversation, and beside it lists the definitions with a search, and shows one: its meaning, the other words for it, and each checked body in words, such as "The
  share of orders where status is "failed", out of every row of orders.", with the builder request
  behind it folded away. Editors write one by hand in a form (`body-form.tsx`,
  `body-form-model.ts`): what it is (a share, a number or a set of rows), the data's language and
  where the rows come from, the filters, the part of a share and what a number measures, and the
  sentence it makes as it is written. The form writes the language's stat or ratio builder; a body
  it cannot show stays as JSON. Beside the definitions sits the assistant, a definition thread,
  for editors: its start (the index route) offers a box for the first message, examples and the
  person's past conversations, and starting one opens it at `/definitions/chat/:threadId` with the
  first message in `?ask=`. Under 1100 px the assistant covers the definitions while it is open.
- **Saving a panel's filters as a definition.** The spec keeps only a panel's queries, so the
  thread's inspector reads the builder request from the input of the last saved edit that wrote
  the panel (by the panel it replaced, or the id its title makes; `features/thread/panel-body.ts`).
  A panel built with a builder offers Save as definition: its fields but the connector and how it
  presents the data (`by`, `over`, `limit`, `bucket`, `series`, `time`) become a body, a ratio
  from a ratio builder, a segment from a builder of rows, a measure otherwise. It goes into a new
  definition, or into an existing one in place of its body for that language, through
  `POST /api/definitions`, which checks and test-runs it as any save. A new one takes its id from
  its name. The inspector always shows the button: disabled, with why, on a panel built without a
  builder or in someone else's thread. A save test-runs a ratio as one share over the whole range,
  since a body holds no time column.
- **Which queries.** Admins switch builders off (`GET/PUT /api/settings/queries`). A thread uses
  the default set (the builders switched on and every saved query), a set chosen when it starts,
  or none (free style: raw queries only), stored on the thread (`POST /api/threads` with
  `queries`). The tool schema and the guide list only those.
- **Which charts.** Every chart recipe is offered to the agent until an admin switches it off in
  Settings → Charts (`charts` settings section, `GET/PUT /api/settings/charts`); at least one
  stays on. The tool schema, the guide and `chart_recipe` offer only those.
- **Layout.** Existing panels keep their place; a rebuilt panel keeps its id and place. A panel
  sent without `replaces` but with the title of a current panel rebuilds that panel, so a model
  that sends the whole dashboard again changes it in place instead of adding copies. New
  panels are packed in reading order into rows below, as wide as asked or as their kind usually
  is (numbers a quarter, time charts full width, tables and category charts half).
- **Named arrangements.** An edit's `arrange` places panels by name instead of grid numbers
  (`dashboards/panels/arrange.ts`): a list of rows from the top, each an arrangement followed by
  panel ids or titles. The set is closed: `stats` (the numbers share a row, at most six on one),
  `chart-table` (two panels side by side, seven columns and five, the table the narrower), `full`
  (each on a row of its own), `two` and `three` (that many across), and `stack` (two or three
  numbers stacked in three columns, then one or two panels beside them as tall as the stack,
  `panels/stack.ts`). Every row fills the twelve columns, a panel placed takes the height of its
  kind and a row its tallest; a stack's numbers share its height. Panels no row names
  follow below as they were. The server turns the rows into grid numbers, so a stored spec holds
  plain grid numbers only. After the test run, each table the edit adds takes the height of its
  rows, from 4 to 10 (`dashboards/panels/fit-heights.ts`): its row takes that height unless
  another panel in it is taller, and the rows below move by the difference. A grid whose panels
  reach into the next row, as a person may arrange it, stays as it is. A row that cannot be placed refuses the edit before anything runs, with
  the repair: an unknown arrangement or panel, a panel placed twice, a `chart-table` without two
  panels. In the tool's schema a row is a list of strings, and the arrangement is checked in code,
  which keeps the schema small.
- **The layout map.** A saved edit returns `layout.rows` (`dashboards/panels/layout-map.ts`): the
  grid row by row, one line per grid line a panel starts on, such as
  `y0 h3: revenue stat 1-3 | orders stat 4-6 | gap 7-12`. Each panel has its id, its kind (`stat`,
  `time`, `chart`, `table`) and its columns from 1 to 12; a panel of another height than its row
  says so, a panel reaching in from the row above is in brackets, and `gap` names empty columns.
  The instructions carry the same map under the current draft. It is made from ids, kinds and
  places, never from data, so it needs no gate. It adds about 35 characters a panel: 414 for
  twelve panels and 1050 for thirty, with ids of twenty characters.
- **The layout check.** With the map comes `layout.advice` (`dashboards/panels/layout-check.ts`),
  at most eight lines, each naming the row or the panel and the repair: a row with empty columns,
  a number wider than half the grid when there are other numbers to share a row with, a table with
  fewer grid columns than it has columns (so `chart-table` suits a table of up to five columns
  and `two` one of up to six, and the repair named is `full` beyond that), a chart with a legend under five rows tall,
  and numbers below a chart or a table, which numbers stacked beside one are not. The check never refuses: it is advice with a version
  already saved, so a spec that was valid stays saveable, a person's arrangement is never an
  error, and stored versions are not touched. The advice comes with `layout.repair`, which asks
  the agent to repair it once, with an edit that sends only `arrange`: the instruction rides with
  the advice, not in every turn's guide. An edit that starts from an arrangement made by hand
  gets the map without advice, unless it arranges.
- **Markers.** Sets of markers are annotations (`dashboards/panels/markers.ts`,
  `marker-placement.ts`): events such as deploys, incidents or feature flags, drawn as lines on
  time charts, from any connector, whatever the charts query. Each set has an id (a slug), a label
  and a colour. A set comes from a table of a SQL connector (its time and text columns), or from a
  raw query in any language that returns a time column and a text column. An edit's `markers`
  adds or replaces sets by id, and `removeMarkers` removes sets by id; sets it leaves out stay as
  they were. A set without a colour keeps the one it had, or takes the first colour no other set
  has. Each set goes on every time chart, or on the charts its `panels` names, by id or title. A
  set an edit leaves out keeps its charts: a rebuilt chart keeps it, and a new time chart gets it
  when every time chart has it. Each set an edit sets must show on a chart, follow the time range
  and run; otherwise the write fails with the issue at that set (`markers[1]`). The prompt asks
  for markers, not a panel of events, when a question asks whether something followed an event.
- **Markers that follow the variables.** A set uses the dashboard's variables as a panel does: a
  table set's filter takes a value such as `$service`, which becomes a bound `:service`, and a raw
  query names them in its language. The binders bind them at run time, never into the query text,
  so a dashboard with a service variable marks only the deploys of the chosen service. The spec
  check reports a variable the dashboard does not declare at the set that names it, with the
  dashboard's variables, and the test run runs each set with the variables' defaults.

The edit's schema is the tool's input schema, so providers that constrain tool input keep the model
to it. Providers get it made smaller (`agent/tool-schema.ts`), because Gemini refuses a forced tool
call on a schema this large. It leaves out what the server checks or fills by itself: the length
bounds of arrays and texts, default values and the ban on unknown fields. Where a field takes a
form per query language, such as a variable's source, it keeps the forms of the languages in use.
The input is still checked against the whole schema, which fills the defaults. A test measures the
schema as sent (`agent/edit-schema-size.test.ts`) and holds it under a ceiling for a run on each
query language, for PromQL with SQL, and for every run on three languages: 19,000 characters, the
size Gemini is known to accept (it refused about 26,000). Five runs on three languages send more
and have a ceiling of their own, so they grow no further: PromQL, search and LogQL (19,090), SQL,
search and LogQL (19,686), SQL, search and MongoDB (19,421), SQL, LogQL and MongoDB (19,440), and
search, LogQL and MongoDB (20,767). No provider was called at those sizes. The colours a dashboard
gives its values raised every ceiling a little, by the maintainer's choice: the schema is to be
made smaller as a whole, later. A run on four languages sends about 22,000 to 24,000 characters and a run on all
five about 26,900, which no test holds. An edit then goes through one pipeline (`agent/build-tools.ts`,
`agent/write-version.ts`):

1. The thread's state machine decides: after an approved plan, or in a ready thread for a
   correction.
2. The spec is built and checked, views aside, then every panel is test-run with its defaults.
3. Each built chart is completed from its first query's result (`dashboards/panels/complete.ts`):
   roles the model left out take the first fitting columns, and roles naming a column the result
   has not, or of the wrong type, become the panel's problems. The agent completes them from the
   result without the connector's hidden fields (`visibleFrames` in `gate/`), so a role never
   names a hidden column in the draft the model reads next. The result the model gets lists
   each query's `columns`, the table the chart draws (such as `time`, `code`, `series`, `value`
   for Prometheus series), so it names roles by those and not by the frames' fields. An empty result is data, not a
   mistake: the chart is completed from the columns its data request declares.
   A new or changed query that names a fixed time is a problem too (`fixedTimeOf` in
   `@quanthea/shared`, `agent/panel-problems.ts`): SQL that compares with a date literal or reads
   the current time (`now()`, `current_date`…), and an instant PromQL or LogQL query over a fixed
   window such as `[24h]`. The model is told to filter on `:__from` and `:__to`, or to use
   `[$__range]`, so every panel follows the time picker. Panels whose queries did not change are
   not checked again.
4. With the "test-run every query" switch on, a version is saved only with panels that work. New
   panels whose queries fail or whose chart does not fit their data are left out and reported, so
   the model re-adds only those. The panels kept move up into the gaps. The run that builds an
   approved plan may keep writing after its first save, which makes the thread ready: it re-adds
   panels and adds more without a new plan, since its tools have none to propose. A later run
   changes and removes panels freely and adds up to three new ones without a plan, so a
   correction is made at once. More new panels than that in one run need a new plan, and the
   refusal tells the model to propose it. With plan approval switched off no change to a built
   dashboard needs a plan. Any other failure saves nothing. Either way the counter of failed writes
   goes up. The results go back to the model through the gate.
5. The first version creates the thread's dashboard; later ones add versions. Each streams a
   `data-version` part, and a `data-diff` part with the changed panels.

**Settings → Queries** shows each builder's fields, an example, the query it becomes and what it
returns (`GET /api/settings/queries/guide`, built by the same code as the agent's requests). A
preview builds one data request, runs it on a chosen connector and time range, and draws it with
the chart that suits it or any recipe, with no model and nothing saved
(`POST /api/settings/queries/preview`). A saved query being edited goes along with its preview.
**Settings → Charts** draws every recipe and variant from its sample through the dashboards'
panel code, each with its switch for the agent.

### Prompting

The instructions are assembled per turn (`agent/prompt.ts`): a persona, the rules that always
hold, the facts of the turn, and last what the thread's phase asks for. The facts are the time now,
the catalog of the connectors, the current draft and its layout as a map, the panels the person mentions (the user
message's `metadata.mentions`), and their time zone (`metadata.timeZone`), so "yesterday around
14:00" means their 14:00.

The persona is a calm, direct colleague: a few plain sentences per message, a sentence to the person
before its tool calls, at most one question, and a question always offers concrete choices from the
catalog. Before the first plan it asks one question, unless the person already said what to show,
for which service or table, and over which time. It never asks in words for approval: the plan
card has the buttons. The thread's state sets the phase
(`agent/phases.ts`), and each phase offers only its tools:

| Phase    | Thread states          | Tools                                                                                                      | Adds to the instructions                          |
| -------- | ---------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| planning | `idle`, `plan_pending` | `describe`, `sample_values`, `ask_person`, `propose_plan`                                                  | one question before the first plan, then the plan |
| building | `building`             | `describe`, `sample_values`, `read_guide`, `test_query`, `chart_recipe`, `edit_dashboard`, `edit_settings` | the panel guide, the plan                         |
| editing  | `ready`                | all of the above, `ask_person`, `propose_plan` and `propose_definitions`                                   | the panel guide                                   |

Planning never runs a query: the build test-runs every query anyway. The panel guide only comes
once there is something to write, so planning requests stay short. It lists the thread's builders
with the columns each returns, raw and saved queries, the shapes of data, one line per chart
recipe, and the connector kinds in use. A table (`dashboards/queries/choices.ts`) says which
builder gives what a panel shows (a count over time, a share, percentiles, a breakdown, one
number, a spread, the latest rows) in each language, and what a raw query returns where a
language in use has none. It lists only the builders offered. A row none of them gives stays as
a raw query, so a run on metrics alone still reads how to get one number, and the row of shares
says that a ratio builder over the range gives one value. Only builders and saved queries in a language a
connector in use speaks are offered, in the guide and in the tool schema (`availableIn`), and the
raw query syntax covers those languages only. The connectors in use (`agent/in-use.ts`) are those
the approved plan names and those the draft reads, and every connector while the thread plans. So
a dashboard on two sources carries the builders of those two, however many are connected, and a
panel on a connector the dashboard does not read yet goes through a new plan. A connector kind's
query guide (how to get each shape of data from it, with examples) is not in the instructions: the
agent reads it with `read_guide` before the kind's first raw query or test query, as it reads a
chart recipe with `chart_recipe`. The dashboard-wide settings (variables, one colour per value,
markers) are read the same way, `read_guide("settings")`, and written with their own tool,
`edit_settings`. A step offers `edit_settings` only once the agent read that guide in the run
(`settingsStep` in `agent/turn.ts`, through the AI SDK's `activeTools`), so the many edits that
change panels only carry neither the guide nor the forms of the settings: that took 3,600 to 4,300
characters off every `edit_dashboard` call. Variables come before the panels that use them, and
markers after the time charts that show them. The settings guide offers a computed variable when
one query's result filters another. `edit_settings` takes its source as a plain object and the
edit checks it against the query forms (`variablesOf` in `dashboards/panels/edit.ts`), so the
tool does not repeat every query language for it. The instructions stay about the same size however
many kinds are in use. A test (`agent/panel-guide-size.test.ts`) holds the panel guide
under a ceiling for a run on metrics and SQL, and for both with search: what a chart needs only
sometimes goes into its recipe.

### Keeping requests small

Every request carries the whole conversation, so what the model rereads is compacted
(`agent/compact.ts`); the stored conversation keeps everything.

- Turns before the person's latest message keep their text, and each tool call becomes one line,
  such as `[earlier tool call] describe(events): 2 entities`. Data and reasoning parts go.
- Within a run, before each step, older edits sent to `edit_dashboard` are
  elided and older results over 400 characters become the same one-line summary. The latest call
  and its results stay whole, so a repair sees exactly what failed.

Providers bill a repeated start of a request at a fraction of the input price (prompt caching), so
the instructions put what lasts first: the persona, the rules, the panel guide and the catalog, then
the time, the draft, the mentions and the phase's rules (`instructionParts`). OpenAI and Gemini
cache a stable start on their own. Anthropic caches only up to marked points (`agent/cache.ts`):
the lasting instructions are a separate system block marked as a cache point, and before each
step the last message is marked too, so the next step reads the conversation so far from the
cache. Earlier marks are removed, since Anthropic allows four. The answering service, behind the
Ask tab and a panel's explanation, marks each step's last message the same way, so an answer that
reads several times pays the full price once.

Claude's thinking blocks are never sent back (`withoutReasoning` in `agent/compact.ts`). Anthropic
binds a thinking block to the instructions, the tools and the messages that produced it, and
refuses it in any other conversation. Here each step changes those: the turn's instructions, the
phase's tools, the older steps made small. The text and the tool calls of every turn stay.

### Reasoning effort

With the "keep the model's reasoning short" switch on (the default), each call asks for little
reasoning (`reasoningFor` in `agent/model.ts`): `none` for Anthropic, whose models think only when
asked; `low` for OpenAI and OpenAI-compatible gateways. Mistral maps every effort to its highest,
so it gets none. The connection test sends the same setting, so a gateway that rejects it fails
the test; turning the switch off sends the provider's default.

### Runs and limits

- `POST /api/threads/:id/chat` takes one message. A user message is appended to the stored
  conversation; an assistant message may only name one the thread already has, to continue it
  after an approval, and the stored copy is used, so a client cannot forge the agent's side.
- One run per thread at a time. A run stops when a plan waits for approval, when the agent asked
  the person a question, when it pauses at a limit (below), or after failed writes reach the
  repair attempts (setting, default 3, counted per answer; with 0, after the first failed write,
  and never before one). Then one more step runs with no tool, and its instructions say so, so the
  model does not write a call out as text. The model explains to the person what still fails: in one or
  two plain sentences, naming the panel and never showing query code, with one question about
  what to change (`outOfAttempts` in `agent/write-version.ts`, for dashboards and alerts); the run
  ends after it, and the thread stays in `building`, so a reply or Try again starts a new run with
  fresh attempts.
- A dashboard run in `building` first checks that each connector it builds on answers, with the
  connector's health test (`agent/unreachable.ts`, `reach` in `gate/reach.ts`). The model plans
  from the schema the catalog cached, which reads the same when a connector is down, so without
  the check the build would fail panel by panel. When one does not answer, the run makes no
  model call: its answer is a `data-unreachable` part with their names, which the thread shows as
  a warning card with Try again (`features/thread/unreachable-card.tsx`). The approved plan has
  folded by then, so the card carries the action. The part has one id on every try, so a try that
  finds them down again replaces the card instead of adding one. The model never reads the part. The health
  report stays in the gate, since its message is for the admin.
- The tool calls and the tokens of a run are soft limits (`toolCallsPerTurn` and `tokensPerTurn`,
  settings, none by default; `agent/turn-limits.ts`). Each step counts its calls and tokens. Past
  one, a step that would go on ends the run instead, and the answer ends with a `data-limit` part
  (the limit, the setting and what the run spent). The thread shows it as a card with Continue,
  which continues the answer in a new run with fresh counts. A run that ends on its own, waits
  for a plan or asks the person never pauses.
- While an approved plan is not built yet (the thread is `building`) and no write has failed in
  the run, every step must call a tool, so a model cannot say it is building and end the run with
  nothing built.
- Each counted failure streams a `data-repair` part for the build log: the try and the limit, the
  outcome (`failed`, `left-out`, `exhausted`), and the panels that failed, by title, with their
  problems (each failing query's error as the gate shapes it, and the chart's problems). The write
  that works after failures streams one with the outcome `repaired`. The parts are stored with the
  answer, like the others.
- Typing `@` opens a list of the draft's panels (`features/thread/use-mention.ts`,
  `mention-query.ts`): titles starting with what was typed come first, and the rest of the chosen
  title shows greyed after the text, from a copy of the text behind the text box. The arrow keys
  choose, Enter or Tab pick, and the cross or Escape shut the list for that `@`; a new `@` opens
  it again. A whole title followed by a space ends the mention.
- A panel can be the focus of a turn without typing `@`: the inspector's Ask about this panel puts
  its mention at the start of the composer (`features/thread/mention-panel.ts`). A panel's title on
  a pinned dashboard is not a link.
- A draft panel can be edited by hand, for the small change that is faster to make than to
  describe. The owner of the thread and admins edit the latest version only. The server checks
  the edited panel as it checks the agent's writes (`dashboards/hand-edit.ts`): the schema, theme
  tokens and references, a changed query that names a fixed time, and a test run of the panel's
  queries. A chart picked from the recipes replaces the view, completed from the test run's data.
  The panel keeps its id, and its place unless the edit gives one. A test run
  (`POST …/panels/:panelId/test`) says what is wrong, at paths inside the panel, and how many rows
  each query returned, and saves nothing. A save (`POST …/panels/:panelId`) refuses a panel that
  fails, an edit that changes nothing, and one that starts from an older version (a conflict). It
  adds a version and a `data-dashboardHandEdit` card with the diff, Undo and Compare. The next turn
  reads it as "I changed the dashboard by hand, v3 → v4; keep these changes" and each field.
- The inspector shows the hand edits as two tabs, for that person on the latest version while
  the agent is not working (`features/thread/panel-form.tsx`, `panel-json.tsx`,
  `use-panel-edit.ts`). Edit is a form: the title and description; a chart's main colour from the
  theme's series colours and tones (it sets `color`, the chosen token first); a chart from the
  recipes with its variants, in the unit the panel reads in now, which replaces the view; and the
  text of each SQL, PromQL or LogQL query. Other languages, and anything else, are edited in the
  JSON tab: the whole panel as text, which must parse as a JSON object before it is sent. Both
  tabs share one edit. Run test-runs it through the `/threads/:threadId/panel-test` resource
  route, which reloads nothing. Save goes through `/threads/:threadId/panel-edit`, and is
  disabled until a changed query has run. Problems show at their path inside the panel.
- The thread folds the agent's work in each answer into one line (`features/thread/work-log.tsx`,
  `work-summary.ts`), like a chatbot's thinking. The line holds the explore calls, the writes and
  every try the agent still fixes. While the agent works it says "Looking at the data…",
  "Building…" or "Fixing a problem with a query…"; after, what it did, such as "Explored 2 steps ·
  built v2 · fixed after 1 failed try". Opening it shows each call and each try's card, as
  before: amber "Not saved · the agent fixes it, try 1 of 3" with each failing panel by title and
  why, and a green "Fixed after 1 failed try".
- An answer that builds an approved plan shows its work as one card instead
  (`features/thread/build-card.tsx`, `build-progress.ts`). The plan is the dashboard plan shown
  in the answer or before it, once approved, until an answer saves a write: the answer that
  proposes a plan builds it when the person approves it there, an answer after a build that saved
  nothing carries it, and a later change to the dashboard builds no plan. While the build runs, the
  card says how many of the plan's panels a saved write holds, for how long, and has Stop and a
  progress line. It lists a step for reading the data, then one per planned panel, matched by
  title to the panels each write sends, and a planned panel no saved title names takes the next
  saved panel the plan does not name, as the agent may retitle one: ready once a write that holds it saved, running while one writes it, and an
  amber "Fixing its query · second try" while its last write failed. Once the build ends, the
  card says the version built, the panels, the time worked and the cost, and the failed tries it
  fixed on the way; the steps fold under "Steps and details" with each call and test run. The
  answer then has no usage line of its own.
- What the agent writes between its steps, such as what it fixes next, shows smaller and in grey
  (`TextBlock` with `narration`). Only the text after its last step reads as its answer.
- Only a try that stops the answer stays in view, in amber: "I could not build this after 3
  tries", what still fails in one sentence ("Orders per channel still fails."), and Try again,
  which continues the answer with fresh attempts. Each failing panel's problems fold under "What
  failed". A failed
  write's own log line stays only for a refusal, which has no card. The draft pane says "build
  stopped · try again" while a building thread's latest answer stopped.
- Each job has its model; an empty one means the build model. Planning turns (the conversation,
  questions and plans) use the plan model, building and editing use the build model, and once a
  write fails in a run, its later steps use the repair model. So a cheap model can talk and plan
  while a strong one builds. Questions about a dashboard and explanations of its panels use the
  answer model.
- A model call that fails with a 429 is retried twice, which rides out a per-minute limit. A 429
  that says a quota is spent for the day (Gemini's `PerDay` quotas, OpenAI's `insufficient_quota`)
  is not retried: a middleware on every model (`agent/quota.ts`) turns it into an error that tells
  the person to try later or pick another model.
- Each answer's metadata holds its usage by model: fresh input, cache reads, cache writes and
  output (`agent/usage.ts`), and `workedMs`, how long its runs worked. A run that continues an
  answer after an approval adds to both. The
  thread shows each answer's tokens and cost under it, and the thread's total in its header,
  priced from the list prices in `@quanthea/shared` (`modelPrices`, dated). A model without a price
  is named instead.
- Each run adds its tokens to the thread, step by step, so a failed run still counts.
- A provider's stream can end in the middle of a step, after the model called a tool and before
  the tool returned. The AI SDK refuses a conversation with such a call, so the thread could never
  run again. `agent/unanswered-calls.ts` closes each call with no result as a failed call ("The
  run stopped before this call returned"), when the run's messages are stored and when they are
  read, so a reply or Try again continues the thread.
- Plan approval is a separate request (`POST /api/threads/:id/plans/:planId/approve`) that moves the
  thread to `building`. The client then continues the assistant message, and the turn's
  instructions tell the model to build the approved plan.

### Streaming

The chat endpoint answers with the AI SDK UI message stream (`createUIMessageStream` around
`streamText`). Custom parts carry `data-plan` (the plan card), `data-version` (the right pane moves
to that version) and `data-diff` (the change card); their schemas are in `@quanthea/shared`. The
whole conversation, tool parts included, is stored when the run ends, even if the person leaves, so
a reload shows the same thread. A `data-sourceAccess` part records the access a run read a
connector's data at (see "Access changes"); the thread never shows it and the model never reads it.

### Alert threads

A thread makes a dashboard, an alert, a report or definitions (`threads.kind`), chosen when it
starts and fixed. They are distinct modes of the agent, with their own instructions, tools and
draft pane; the agent never switches mode. In a dashboard thread, asked to "tell me when…", it says in
one sentence that an alert conversation does that. In an alert thread, asked for a dashboard, it
says the reverse. An alert thread looks for no pinned dashboard on its first question.

The state machine is the same: the agent proposes an alert plan, the person approves it, the agent
writes the alert, and the thread is ready for changes, which need no new plan. The thread's alert
is the one whose `thread_id` names it; every write adds one of its versions, a draft until someone
activates one.

| Phase    | Tools                                                                                                                                |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| planning | `describe`, `sample_values`, `ask_person`, `propose_alert`                                                                           |
| building | `describe`, `sample_values`, `read_guide`, `test_query`, `edit_alert`, `replay_alert`, `propose_link`                                |
| editing  | `describe`, `sample_values`, `read_guide`, `test_query`, `ask_person`, `propose_alert`, `edit_alert`, `replay_alert`, `propose_link` |

- **`propose_alert`** takes the plan in words (what it watches on which connector, when it fires,
  how often it checks) and the channels by id. It refuses an id no channel has, and a connector
  that is not one: a plan names one connector, and the second one of a ratio of two queries in
  `dividedBy`. The plan card (`data-alertPlan`) names them.
- **`edit_alert`** takes the fields to set and a one-line note: the whole alert the first time,
  then only what changes. `value`, `notify` and `message` merge field by field over the draft;
  the rest replace (`agent/alert-edit.ts`). `quietHours` takes the alert's own windows, `none`, or
  `default`, which removes them from the spec so the alert follows the default again. A query is a raw query in the connector's language.
  The tool refuses a channel id not in the list, then `services.alerts.check` validates the merged
  spec and runs its query once, and `saveVersion` adds the version with the thread's id. A failure
  is counted like a failed dashboard write, streams a `data-repair` part with the issues by path,
  and the model repairs it within the same attempts. A write streams `data-alertVersion`. The
  model learns the series the alert would watch now through the gate (`gate/alert-view.ts`):
  level 1 that the query ran, level 2 how many series and their label names, levels 3 and 4 the
  labels, values and whether the condition holds. For a ratio of two connectors the level is the
  weaker of the two, and the hidden fields are those of both. `dividedBy` takes the second query
  of a ratio whole, or `none`, which takes it away.
  A query the edit writes must cut time by the interval the alert binds, never by a width of its
  own (`alertStepIssues` in `agent/fixed-step.ts`, over `fixedStepOf` in `@quanthea/shared`): SQL
  that selects or groups by time truncated or binned to a literal width, a search histogram or a MongoDB `$dateTrunc` of
  a written width, and a PromQL or LogQL query with a `step` are refused at `query` or
  `dividedBy.query`, with what to write instead. A query the edit leaves alone is not checked
  again, and neither is a spec a person changes by hand. The check reads the statement's code,
  not its comments or strings, and a truncation in WHERE, HAVING or ON only bounds the rows, so
  "today so far" (`created_at >= date_trunc('day', :__to)`) passes. It knows the spellings the
  builders and the guides write (`date_trunc`, `date_bin`, `time_bucket`, `toStartOf…`, epoch
  seconds divided by a number); a cast to a date or a formatted time passes it. It is advice to
  the agent, not a boundary. An edit that moves the lookback to another interval, such as
  `1h` to `3h`, widens the buckets of a query that follows it under an unchanged threshold: the
  write then tells the model so (`bucketChanged`, from `bucketChangeNote`), with the values the
  series read now. The guide says how this meets the rule
  of a band: a band's SQL, search or MongoDB query still buckets by the interval, which the
  alert binds the same over the baseline, and only the PromQL and LogQL durations are written
  out. The guide also tells the three rhythms apart: the interval of the query's buckets,
  `every`, and the interval of the chart.
  The tool's JSON schema is held under 18,000 characters by a test
  (`agent/alert-schema-size.test.ts`), the largest ceiling the dashboard edit tool has: providers
  that constrain tool input refuse a schema that grows too large. So the tool takes the condition
  in a smaller schema of the same kinds (`alertConditionInputSchema`): `all` and `any` share one
  shape, and a part's `format` is one shape with the fields of every named formatter. It is wider
  than the spec's schema, which the check of the merged spec applies.
- **`replay_alert`** replays the draft over the last 24 hours or 7 days, at another threshold when
  asked, without saving it. It returns a summary through the gate: counts, firing periods and the
  spikes too short to fire, for the ten series that fired most, never the points. It is offered
  only when a connector is at level 3 or 4, and refused for a draft whose connector is not; the
  instructions then tell the agent to say once that the draft pane shows the replay.
- **`read_guide("alert")`** gives the alert guide: every field of the spec, each kind of
  condition with when it fits (a threshold for a fixed number, a change for a level that moves,
  a comparison with the past for a level that follows the clock or the calendar, a band for what
  is unusual when nobody can name a number, joined tests for several numbers of one query, no
  data), what the two that read history cost, the placeholders and an example.
- **`propose_link`**, in building and editing, while some pinned panel's query matches the
  draft's: it offers to show the alert on that panel with a card. The person decides (see 5.9).

The instructions (`agent/alert-prompt.ts`, `agent/alert-turn.ts`) carry the persona and rules of
the mode and the catalog, then the time, the channels it may notify by id, name and kind (none:
say an admin adds one in Settings → Notifications, and leave the channels empty), the default
quiet hours and the severities they leave alone (`services.alertSettings`), the current
draft, the panel the thread started from with its title and queries, whether a replay can be read,
and what the phase asks. The message template uses the placeholders only; the agent writes it once
and nothing fills it with a model later. The rules say when quiet hours come up: the agent sets
them when the person says when they do not want to hear ("not at night, not on weekends"), offers
them once for a warning or info alert nobody gets up for or whose replay fires mostly at night,
and never for an alert that must wake someone. A silence for one evening is a mute.

The person's own changes to the draft feed the conversation: a hand edit stores a user message
with a `data-handEdit` part (the versions and the fields that changed), and the next turn reads it
as text, "I changed the alert by hand, v1 → v2: condition.value: 0.03 → 0.02". Changes an editor
activates from the alert's page add the same card, so the agent knows the version it continues
from. Each step goes to
the usage ledger with the `alert` feature.

### Definition threads

A definition thread (`threads.kind = 'definition'`) proposes definitions of business terms. It
opens beside the definitions, on the definitions screen (`/definitions/chat/:threadId`); the thread
screen sends it there. It has no plan and no draft: every state offers the same tools, `describe`,
`sample_values`, `read_guide`, `test_query`, `ask_person` and `propose_definitions`
(`agent/definition-turn.ts`). The instructions (`agent/definition-prompt.ts`) carry the persona and
rules, the query builders a body may use with what each returns, the catalog, the time, and the
definitions there are, which a proposal with the same id changes. The agent asks once which
connectors to check, for every term together, with a question that takes several answers. It
proposes up to 10 definitions in one call, so a pasted glossary becomes one card. Each step goes to
the usage ledger with the `definition` feature.

- **`propose_definitions`** (`agent/definition-tools.ts`) takes each definition's id, name,
  synonyms, meaning and bodies. A body's request is a builder request without its connector and
  without the fields that present the data (`by`, `over`, `limit`, `bucket`, `series`, `time`,
  `counts`; `bodyRequestSchemaFor` in `dashboards/queries/request.ts`), for the builders the run
  may use. Each definition is checked as a save checks it, and its bodies test-run, saving nothing
  (`Definitions.check`, given to the agent as `checkDefinition`). Those that pass stream a
  `data-definitionProposals` card with each definition, the version it changes (`null` for a new
  one) and each body's test. The model learns what failed, with why, and for each body only what
  its connector's access level allows: from level 2 whether it found rows, at level 1 that it ran
  (`modelRowsFound` in `gate/test-run.ts`).
- **The card** (`features/thread/definition-proposals.tsx`) shows each proposal's meaning,
  synonyms and checked filters in words (`features/definitions/body-words.ts`), with how its test
  went. It reads the definitions there are, so it marks each one new, a change of vN, or saved as
  vN, after a reload too. Save, or Save all, posts to the definitions screen's action (`saveMany`
  saves each on its own, so one refusal leaves the others saved). Nothing is saved until the
  person saves.
- **In a dashboard thread** the editing phase offers `propose_definitions` too. Once a panel built
  with a builder computes a term the team has not defined, the agent may offer it once, with the
  panel's filters as its body. The same card shows in the conversation, with a link to the
  definitions.

### Report threads

A report thread (`threads.kind = 'report'`) is a third mode, with its own instructions, tools and
draft pane. The agent writes one report there; asked for a dashboard or an alert, it says in one
sentence that a dashboard or an alert conversation does that. A report thread looks for no pinned
dashboard on its first question. The state machine is the same: the agent proposes a
report plan, the person approves it, the agent writes the report, and the thread is ready for
changes, which need no new plan. The thread's report is the one whose `thread_id` names it; every
write adds one of its versions, a draft until someone activates one.

| Phase    | Tools                                                                                                                  |
| -------- | ---------------------------------------------------------------------------------------------------------------------- |
| planning | `describe`, `sample_values`, `ask_person`, `propose_report`                                                            |
| building | `describe`, `sample_values`, `read_guide`, `test_query`, `chart_recipe`, `edit_report`                                 |
| editing  | `describe`, `sample_values`, `read_guide`, `test_query`, `ask_person`, `propose_report`, `chart_recipe`, `edit_report` |

- **`propose_report`** takes the plan in words (when it runs, what it covers, what it compares
  with, what it shows, the connectors), the pinned dashboards it links to and the channels, both
  by id. It refuses an id no channel or pinned dashboard has. The plan card (`data-reportPlan`)
  names them: Runs, Covers, Compares, Shows, See also, Sends to.
- **`edit_report`** takes a dashboard edit's panels, the same panels of data and charts as
  `edit_dashboard`, without the time range, and the report's own fields: the schedule, the period,
  the comparison, the headline stat panels (by id or title), the links and the channels, with a
  one-line summary. The first write sets the title, the schedule and the period; later ones send
  only what changes, and the rest keeps the draft's (`agent/report-edit.ts`).
- The panels go through the dashboards' own path (`agent/panel-build.ts`, which `edit_dashboard`
  uses too): the spec is built and checked views aside, every panel is test-run over the latest
  period, and each chart is completed from its data. Every panel must work: a report has no
  panels left out. Then the tool refuses a channel or a dashboard id not in the lists, and the
  reports service previews the merged spec once over its latest period (`reports.preview`), which
  validates it as a version is validated. `saveVersion` adds the version with the thread's id.
- **A time chart follows the interval.** A panel that is a chart over time (`isTimeChart`) and
  whose queries the edit writes has a problem when a query cuts time by a width of its own
  (`fixedStepProblems` in `agent/fixed-step.ts`): a `sql-series` builder with a `bucket` such as
  `5m`, raw SQL with `date_trunc('hour', …)`, a search or MongoDB histogram of a written width,
  or a PromQL or LogQL `step`. The problem says what to write: `"bucket": "$__interval"` in a
  builder, `:__interval` or `:__interval_s` in raw SQL. Such a panel fails the write as a chart
  that does not fit its data does. A number, a table and a chart over categories are not
  checked, and neither is a panel the edit leaves as it was. A dashboard's edit has no such
  check: a dashboard may fix its buckets or use an interval variable.
- A failure is counted like a failed dashboard write, streams a `data-repair` part with the
  failing panels and the issues by path, and the model repairs it within the same attempts. A
  write streams `data-reportVersion`. The model learns each panel's test result through the gate,
  as `edit_dashboard` does, and the preview's period, comparison and next run; never the headline
  numbers.
- `edit_report` takes `arrange` as `edit_dashboard` does, and returns the layout the same way. A
  report's headline numbers have a row of their own, so its map names them on a first line
  (`headline numbers: revenue | orders`) and draws the other panels only. Its check gives the
  same advice on those, and names a stat left on the grid, which leads the report once it is in
  `summaryPanels`. The instructions carry the map under the current draft. An alert has no panels,
  so it has no layout to read or check.
- **`read_guide("report")`** gives the report guide: every field, the schedule's shapes, the
  periods and an example.

The instructions (`agent/report-prompt.ts`, `agent/report-turn.ts`) carry the persona and rules of
the mode, the panel guide once the thread writes, and the catalog; then the time, the channels it
may send to by id, name and kind, the pinned dashboards it may link by id and title (from the
library), the current draft, and what the phase asks. The person's hand edits in the draft pane
store a `data-reportHandEdit` card, which the next turn reads as "I changed the report by hand,
v1 → v2: schedule.weekday: monday → friday". Each step goes to the usage ledger with the `report`
feature.

### Answers about a dashboard

Outside any thread, the answering service (`agent/answer.ts`, its contract in
`agent/answer-types.ts`) answers about one version of a dashboard, with the `answer` model job. It
has two modes:

- **`ask`**: a question about the data. The request carries the spec, the range the person looks at
  resolved to absolute times, the dashboard's time zone, the variables they chose, the question,
  and the earlier questions and answers it follows up on. The model reads a query-backed
  variable's value only when the connector it is read from is at level 3 or 4, as any value of
  that connector; the line names it as hidden otherwise. A query that uses the variable is shaped
  at its own connector's level.
- **`explain`**: what one panel measures, where its data comes from and how to read it. The
  request carries the spec and the panel. It reads no data at any level, sees no range and no
  variable values, and its text must quote no data, so it can be cached and shown to every role.

The model's tools are decided per connector of the dashboard:

| Tool          | Offered                                                               | Does                                                                                                                                                             |
| ------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `describe`    | always, for the dashboard's connectors                                | in `ask`, the schema as the thread's `describe`; in `explain`, as level 1 shows it (`describeSchemaOnly`), with no row estimates or distinct counts at any level |
| `read_data`   | in `ask` only, for the connectors at level 3 (aggregates) or 4 (full) | test-runs a panel's query (`panelId`) or one the model writes, through the gate, as `test_query` does                                                            |
| `give_answer` | always                                                                | takes the answer: `text` with markers `[1]`, and `citations`                                                                                                     |

- `read_data` runs over the range asked about, or a window the model names, with the viewer's
  variables bound by the panel binders (`Dashboards.bindVariables`), never pasted into a query. It
  returns what the gate allows: level 3 summaries, level 4 also rows. Nothing writes.
- A read of a panel with table operations runs all its queries, then its operations, and gives the
  table they end with, cut by connector as any derived table (`gate/operations-read.ts`). Its
  evidence records the queries and the operations.
- The instants in a read's result reach the model on the question's clock
  (ISO with the local offset, `2026-10-03T14:02+02:00`, `agent/local-times.ts`), so "around 14:00" compares with
  local times. The stored evidence keeps UTC.
- A read's window may lie outside the range asked about, to compare with a baseline such as the
  day before. A citation's window may not.
- `give_answer` is checked only once its step's response is complete (`agent/answer-watch.ts`
  records each response's tool calls). An answer given in the same step as a `read_data` call is
  refused, whatever their order, without counting as a try: the model has not seen that read's
  result, so it answers again in a step of its own.
- When no connector of the dashboard is at level 3 or 4, `ask` gets no read tool, and the
  instructions tell the model to say plainly, first, that it cannot read the numbers: level 2 shows
  low-cardinality values, never measurements.
- The server records each read as evidence: an id (`e1`, `e2`…), the connector, the panel, the
  query as it ran (the template, before binding), the bound variable values, the window, and the
  gate's output. The model gets the evidence id with the result.
- A citation is `{ n, evidenceId?, panelId?, from?, to? }` (`answerCitationSchema` in
  `@quanthea/shared`). The server checks `give_answer` (`agent/answer-check.ts`): every marker has a
  citation and every citation a marker, once; each points at a read that happened or a panel the
  spec has; a window has both ends, runs forwards and lies within the range asked about; an
  explanation has none. A failing answer goes back to the model with its issues for one repair;
  a second failure ends with a clean failure, never an unchecked answer.
- Every step must call a tool. Past the tool call limit (`toolCallsPerTurn`) or the token limit
  (`tokensPerTurn`), when one is set, the step may only call `give_answer`.
- A step that calls no tool, with no answer given, does not end the run
  (`agent/answer-steps.ts`). One more pass follows, from the question and the calls and results
  already made, without what that step wrote: its steps may only call `give_answer`, and it has
  the answer's two tries. The error the SDK raises for the missing call is kept out of the stream.
- A run with no answer says why (`agent/answer-ending.ts`). The outcome's `ending` is `error` (the
  model call failed), `refused` (two answers failed their checks), `limit` (the tool call limit
  or the token budget), or how the last step ended without a call: `cut` (the output limit),
  `malformed` (a tool call the provider could not read), `withheld` (the provider's content
  filter) or `silent` (nothing, for no reason given). The message has its own words for each. It
  says the model was asked once more only when the forced pass ran, and it names the limit (the
  tool calls or the token budget) when one had left the step only `give_answer`.
- The message never quotes the provider's own finish reason, which is not written for the person.
  It is in the outcome's `finishReason`, with the limit in `limit`, and the server logs both with
  the ending when an answer ends with none (`an answer ended with none`, at `warn`).
- The instructions (`agent/answer-prompt.ts`) ask for an answer from evidence only, every number
  cited, times absolute in the dashboard's time zone, what could not be seen said, a few plain
  sentences and no tables. They carry the dashboard as written (panels, queries, variables,
  markers), never data, and each connector with what the model may read of it. A query the model
  writes bounds its time with `__from` and `__to`, or with a date in ISO 8601 text.
- A read passes the question's time zone to the gate (`read_data`, and `read_run` for a report's
  frozen results), so a series over days comes back with its profile by hour of day and by
  weekday on that clock. The instructions say to read "when is it busiest, and is it the same
  every day" there, from an hourly series over three days or more, and to widen the read's window
  when the range asked about is shorter.
- Each step goes to the usage ledger as the `answer` job, against the person who asked and the
  dashboard, with the feature of its mode: `question` for `ask`, `explanation` for `explain`.
  The outcome carries the answer's usage by model.

`Answers.answer` returns the outcome: the checked answer (`text`, `citations`, `evidence`) and its
usage, or a failure with its ending, message, evidence and usage; a failing model call is a
failure too.
Given a UI message stream writer, it streams as a thread does. `Answers.stream` wraps it in a UI
message stream response: the model's tool parts (`give_answer`'s input arrives as it is written),
a `data-evidence` part per read, then a `data-outcome` part, and the message's `finish` with the
usage in its metadata (`answerDataSchemas` in `@quanthea/shared`). The model's stream is copied
into the writer to its end before the outcome is written, so `data-outcome` is always the last data
part and only the `finish` follows it. It calls back with the outcome, to store it.

### Questions about a pinned dashboard

A question is a shared record of the dashboard, not a thread (`dashboards/questions.ts`, over
`db/question-repository.ts`). Every role reads a dashboard's questions and their answers; asking
needs the analyst role. The asker is recorded for accountability only: no one owns a question.

Questions form conversations (`dashboards/conversations.ts`). A conversation is the chain of
questions from a first one, whose parent is `NULL`. Each question names its conversation's first
question (`root_id`, its own id for a first one), and the conversation's id is that first
question's. A conversation's questions read in the order they were asked, so a follow-up of an
earlier question of the chain, which older data may hold, still reads in place.

1. `POST /api/dashboards/:id/questions` (analyst+) names the version shown, the question, the time
   range and variables as shown, the hidden sets of markers, the browser's time zone, and the
   conversation it continues (`conversationId`), if any. A question in a conversation follows up
   on its latest question. The body may name a parent question instead (`parentId`), never both.
   The browser never sends a query.
2. The version is read as a viewer reads it, so only a pinned version of a pinned dashboard takes
   questions. The server resolves the range to absolute times and the variables to the values
   shown (the chosen ones, else the defaults) as snapshots do, and the answering service binds them
   as a panel run does. The time zone is the spec's, else the browser's. The question also keeps
   the range as chosen (`chosenTime`): relative, such as `now-1h`, or absolute.
3. A follow-up carries its chain's earlier questions and answered texts, oldest first, at most ten,
   as the request's `history`. The parent must be a question of the same dashboard.
4. The route streams `Answers.stream` and names the stored question in the `X-Question-Id` header.
   When the outcome comes, the question is stored with it: the answer's text, citations and
   evidence, or the failure's message and evidence, the tokens by model, and whether no source of
   the dashboard was at aggregates or full access (`explainOnly`). A failed answer is stored too.
   A question whose asker left before the end, or that fails before the stream starts (no model
   set up, a bad range or variable), is not stored.
5. `GET /api/dashboards/:id/conversations` (viewer+) lists a dashboard's conversations, the latest
   activity first, at most 200: the first question, who asked it and when, how many questions,
   and when the latest was asked. With `?q=`, it lists at most 50 conversations whose questions
   and answers hold every word, as prefixes, in any of them, the best first, each with its
   question that matches best. `GET /api/dashboards/:id/conversations/:conversationId` reads one
   conversation's questions, in the order they were asked, and
   `GET /api/dashboards/:id/questions/:questionId` reads one question (viewer+). The dashboard is
   read with the person's role, so viewers see the questions of pinned dashboards only.
6. `GET /api/dashboards/:id/similar-questions?q=` (viewer+) finds at most three earlier answered
   questions whose question or answer shares a meaningful word with the text, as prefixes, the
   question weighing three times the answer, each with its conversation. The FTS5 table
   `question_fts` holds each question and its answer; triggers keep it in step with inserts and
   deletes.
7. `GET /api/dashboards/:id/versions/:v/sources` (viewer+) gives the connectors a version names,
   by name and access level only, so the Ask tab can say when the answer can only explain.
8. Questions go with their dashboard (`ON DELETE CASCADE`), as snapshots do, and their index rows
   with them. The model steps stay in the usage ledger.
9. **The bin.** `DELETE /api/dashboards/:id/conversations/:conversationId` (analyst+) moves a
   conversation to the bin. Whoever asked its first question may, and admins may bin any; anyone
   else gets 403. It adds a row to `conversation_bin`, keyed by the first question, and writes a
   `conversation.bin` audit event. The questions stay as they were stored.
10. A binned conversation is out of reach: History, its search, "already answered" and the reads
    of its questions skip it, and continuing it is refused (409, "in the bin"). The lists of
    conversations say for each whether the person may bin it (`canBin`), and so does the read of
    one.
11. `GET /api/bin/conversations` (analyst+) lists the binned conversations someone may restore,
    with the bin's retention: the ones they started or binned, every one for admins. Each names its
    dashboard, its first question, who started it, how many questions it holds, and who binned it
    and when. `POST /api/bin/conversations/:id/restore` (analyst+) takes one out for its starter,
    whoever binned it, or an admin; anyone else gets "not found".
12. `DELETE /api/bin/conversations/:id` (admin) deletes a binned conversation for good: its
    questions, their index rows, and its bin row, in one transaction. `DELETE /api/bin` empties
    both kinds. The hourly purge deletes the conversations binned longer ago than `binDays`, as it
    does threads. The usage ledger keeps their model steps.

### Questions about a report's run

A run of a report takes questions as a pinned dashboard does (`reports/questions.ts`, over
`db/report-question-repository.ts`): a shared record of the run, read by every role, asked by
analysts and above. The asker is recorded for accountability only.

1. `POST /api/reports/:id/runs/:runId/questions` (analyst+) names the question and the
   conversation it continues, if any. The run is read with the asker's role, so below editor only
   runs of versions ever active take questions, and only a run that succeeded: one that failed has
   no results to ask about (400). The browser sends no query and no result.
2. The answering service gets the report's panels over the run's period (`dashboardOfReport`),
   as the layout of the run's version shows them and without the panels it hides, as its spec, the period as its range, the schedule's time zone, the variables the run bound, and
   the run itself (`FrozenRun` in `agent/frozen-run.ts`): the period's name, the comparison period
   and each panel's frozen run over both. Its instructions are the run's
   (`agent/answer-run-prompt.ts`).
3. **`read_run`** (`agent/answer-run-tools.ts`) reads one panel's frozen results, over the run's
   period or the one before, and runs no query. The server computed them when the run ran; the
   tool passes each query's outcome through the gate's shaping of a saved panel's result
   (`ModelView.panelResult`), with the connector's access level: level 1 whether the query ran,
   level 2 the shape (fields, types, row counts, label names), level 3 summaries, level 4 rows. Each
   query read is evidence (`frozen: true`), cited like a read. When no connector of the report is
   at level 3 or 4, the instructions tell the model it sees shapes only and to say so first.
4. `read_data` is offered as for a dashboard, on the connectors at level 3 or 4, over the period
   or a window the model names; the model says when a connector would need more rights.
5. **`propose_follow_up`** offers at most three cards worth watching: `{ kind: 'alert' |
   'dashboard', title, prompt }` (`followUpSchema` in `@quanthea/shared`): the title one line of
   at most 80 characters, the prompt at most 600, both trimmed. The prompt is the first message of
   the conversation a person may start; nothing starts on its own. A second call replaces the
   first. The cards come with the answer (`followUps`) and are stored with the question.
6. The route streams `Answers.stream` and names the stored question in `X-Question-Id`, as for a
   dashboard. Each step goes to the usage ledger as the `answer` job and the `question` feature,
   against who asked, with no dashboard.
7. Conversations are per run: a first question and the questions that follow it on the same run.
   `GET …/runs/:runId/conversations` (with `?q=`), `GET …/conversations/:conversationId`,
   `GET …/similar-questions?q=` and `GET …/sources` (viewer+) read them as a dashboard's are read,
   over the FTS5 table `report_question_fts`. The listing and search queries are the dashboards'
   own, over another set of tables (`ConversationTables` in `db/conversation-queries.ts`).
8. Questions go with their run (`ON DELETE CASCADE`), so the runs' retention takes them too.
9. **The bin.** `DELETE …/runs/:runId/conversations/:conversationId` (analyst+) moves a
   conversation about a run to the bin (`report_conversation_bin`), under the dashboards' rules:
   its starter or an admin. The bin lists both kinds together (`conversation-bins.ts` joins
   `dashboards/conversation-bin.ts` and `reports/conversation-bin.ts`); a conversation about a run
   names its report and the run's period. Restoring, deleting for good and the hourly purge treat
   both kinds alike, by id.

### Explanations of a panel

An explanation says what one panel of a pinned version measures, how its query computes it, and
why that choice (`dashboards/explanations.ts`, over `db/explanation-repository.ts`). It is the
answering service's `explain` mode: the request carries the spec and the panel id, and nothing
else, so it reads no data at any access level and is shown to every role.

1. `GET /api/dashboards/:id/versions/:v/panels/:panelId/explanation` (viewer+) gives the
   explanation the panel shows, or `null`, whether one is being written now, and `panelChanged`.
   The version is read with the person's role, so viewers reach pinned versions only.
2. `POST` on the same path (analyst+) asks for one. The version is read as a viewer reads it, so
   only a pinned version of a pinned dashboard is explained. The body names the explanation the
   person saw (`replaces`), `null` for none.
3. Only one explanation of a panel is written at a time. The service claims the panel in memory
   before the stream starts and releases it when the outcome comes, or when the stream fails to
   start. A second request while one is written, or one whose `replaces` is not the one the panel
   shows, gets `conflict` (409) and pays for nothing; the browser then reads the latest. A claim
   that never reports back lapses after ten minutes.
4. The route streams `Answers.stream` as the Ask tab's answers stream. A good outcome is stored
   with who asked, when, the text and the tokens by model; a failed one is not stored.
5. A version's spec never changes, so its explanation stays valid; the browser shows the date,
   because the schema's descriptions may change. Asking again (analyst+) adds a row and the latest
   is shown; rows are never rewritten (a trigger refuses updates).
6. An explanation follows its panel across versions, so a new version does not start with none.
   A panel with no explanation on the version asked for shows the latest one of the nearest
   earlier version that has one for a panel of the same id (`latestUpTo`). Later versions are
   never read.
   - The read goes back through the versions each time. No explanation is copied to the new
     version, and none is rewritten.
   - The panel is found by its id alone, so the explanation follows a panel that changed, and one
     that was removed and added again under the same id. A version without the panel shows
     nothing for it: the read answers `not_found`.
   - `panelChanged` says whether the panel's `queries` or `view` differ from those of the version
     the explanation was written for (`changedSince`). Its title, description and place do not
     count. It is `false` for an explanation of the version asked for.
   - The access check is the one of the version asked for. The earlier version is read for the
     comparison only, and its explanation was written while everyone could see it.
   - `replaces` names the explanation shown, also an earlier version's. The new one is stored for
     the version in the path, and from then on that version shows its own.
7. Explanations go with their dashboard (`ON DELETE CASCADE`). The model steps stay in the usage
   ledger, as the `answer` job and the `explanation` feature, against who asked.

## 7. Connectors

A **connector kind** is a kind of source, such as PostgreSQL. A **connector** is one configured
source of a kind, such as `postgres-orders`. Kinds are built to be added: each lives in its own
folder under `connectors/`, declares itself with `defineConnector`, and uses the core only through
the **connector kit**, `connectors/_shared/index.ts` (dependency-cruiser rule
`connector-kinds-use-the-kit`). [`connectors.md`](connectors.md) walks through adding a kind.

The kit lives in its own workspace, `packages/plugin-kit` (`@quanthea/plugin-kit`), because the
same kit serves connector plugins. It has four entry points:

- `.`: the types a kind is written against (`ConnectorKind`, `ConnectorInstance`, the bound
  queries, the schema and health types, `Frame`), the `ConnectorKit` a plugin receives, and
  `kitVersion`. No runtime code but the version.
- `./testing`: `createTestKit()`, the kit a plugin's tests call it with, and
  `testConnectorConformance`.
- `./host`: the live kit, `hostKit`, frozen, with the server's own `z`, `defineConnector`,
  `ConnectorError`, `createFrameBuilder`, `createHttpClient` and `seriesFrames`. Only
  `connectors/_shared/index.ts` imports it (rule `only-the-server-kit-uses-the-host`).
- `./contract`: the frames (`Frame`, `Field`, their schemas, `frameProblems`) and the query
  languages, with their runtime checks. The kit owns this contract because a plugin returns
  frames and speaks a language. `@quanthea/shared` re-exports it, so the apps import it from
  shared; shared may import nothing else from the kit (rule `shared-uses-the-kit-contract-only`).
  It is a workspace entry: plugins get the types from `.`.

The kit is one of the two packages published to npm, with the plugin generator. Its workspace `package.json` points at the sources
and stays private; `packages/plugin-kit/scripts/dist.ts` builds `dist/`, the folder npm publishes:
`.` and `./testing` bundled by Bun, their declarations from `tsc`, and a generated `package.json`
with zod as the one dependency. `bun run check:package` builds it and runs publint and attw on it. Then
`scripts/consumer.ts` packs it, installs the tarball in a temporary project outside the
repository with a copy of the SQLite example, and typechecks, builds and tests the example there,
as an outside author would. That install reads zod, TypeScript and the Bun types from the
registry, or from Bun's cache.
The kit has its own version, cut by semantic-release from the commits that changed it (see
Releases), and its major version equals `kitVersion`: 0 during the beta.

The plugin generator, `packages/create-plugin` (`@quanthea/create-plugin`), is what
`npm create @quanthea/plugin` runs. It asks for the package name, the kind's identifier and display
name, its query language and, for SQL, the dialect and its styles (`src/questions.ts`); every
question has a flag, and `--yes` takes the defaults. node-plop writes the project from the
Handlebars templates in `templates/` (`src/generate.ts`): a logic-free connector kind whose
connection answers with empty results, its conformance test with the live checks off, Biome, tsc,
CI and Publish workflows and a README. It runs on Node, so its sources use no Bun API (a Biome
rule), and it takes the naming rules, languages and dialects from the kit's contract entry, bundled
into its `cli.js`. Generated code is already laid out as Biome formats it, so a new project passes
its own lint. `scripts/dist.ts` builds `dist/` like the kit's, with the tool versions and the
newest kit version written into `defaults.json`; at run time the kit range comes from npm, with that
version as the fallback. In `check:package`, `scripts/generated.ts` runs the built `cli.js` with
Node once per query language and once for a built-in SQL dialect, with the packed kit, and each
project installs and passes its own `bun run verify`; the ansi one installs with
`quanthea plugin install`.

`connectors/_shared/index.ts` re-exports the live kit and adds what only built-in kinds and the
binders use, quanthea's policy lists (`policies.ts`): `searchRatioScripts`, the limit and the
guide of bucket scripts, `mongodbRefusedKeys`, `redisReadCommands`. The public kit leaves them out. The kit imports only Zod (rules
`plugin-kit-is-a-leaf` and `plugin-kit-stays-small`), and a plugin receives the server's Zod and error class, so
its schemas build the forms. `createTestKit()` returns the live kit itself, so a plugin's tests run
the code production runs. Every copy of `ConnectorError` carries the global brand
`Symbol.for('quanthea.connector-error')`, and the class's `instanceof` checks the brand (with a
known code and a string safe message), so an error from a plugin that bundled its own copy of the
kit by mistake is still recognised, with its safe message.

```ts
// connectors/<kind>/<kind>-connector.ts (shape)
export const exampleConnector = defineConnector({
  kind: 'example',                    // stable identifier, stored with each connector
  displayName: 'Example',
  icon: { path: 'M…', color: '#4169E1' }, // optional: the logo, one SVG path on a 24×24 grid
  language: 'sql',                    // the core binds variables for this language
  dialect: 'postgres',                // SQL only: how the core writes literals and placeholders
  configSchema: z.object({ … }),      // host, database, TLS: plain text; `.meta()` titles the form
  secretSchema: z.object({ … }),      // credentials: encrypted at rest, never returned
  describeTarget: (config) => '…',    // optional: where it points, shown under its name
  open: ({ config, secret }) => ({    // must not contact the source yet
    test, describe, sampleValues, execute, close,
  }),
})
```

- The app builds the add and edit forms from the two schemas (JSON Schema), so a kind ships no UI.
  The credentials follow the `username` setting, or the whole configuration when there is none.
- `icon` is data, not markup: `defineConnector` accepts only path commands and a `#rrggbb`
  colour, and the app draws the path on that colour. The built-in logos come from Simple Icons
  (CC0). A kind without one gets the first letters of its name. The add form lists the kinds as
  logos and names with a search; the connector list gets a filter from seven connectors.
- A configuration is stored in clear, so the core refuses a configuration value that is a URL with
  a username or a password, for every kind, plugins included (`connections/validation.ts`). A
  field whose name ends in `host` must not hold `@`, because MongoDB and Valkey build their URL
  from the host and would read `user:password@` in it as credentials. The error points to the kind's authentication fields. A connector stored before keeps working until
  it is next changed.
- `describeTarget` returns one line such as `postgres://dash_ro@replica:5432/orders`. It never
  includes credentials.
- A kind never sees a query template or raw variable values: `execute` receives a **bound query**
  (`SqlQuery` or `PromqlQuery`) and an **execution context** with the refId, the abort signal, the
  timeout, the row limit and the time range. Binding, guardrails and the gate stay in the core,
  whatever the kind does.
- Failures are `ConnectorError`s with a code and a `safeMessage` that quotes no data. The model sees
  only the safe message below access level 4.
- `test` answers a `HealthReport`: whether the source answered, a message, and `readOnly`, which
  is `true`, `false`, or `null` when the source cannot say. A kind never answers `true` on a
  guess. With `false` it adds `canDo`, what the credentials can do beyond reading as short
  sentences, and any kind may add `readOnlySetup`, the statements that make an account that only
  reads. The test finds out by reading what the source says of the user: it never tries a write.
  The report is advice. No code path refuses, disables or blocks the saving of a connector over
  it: the connector's page shows a warning (`features/connectors/write-warning.tsx`), headed
  "These credentials can write. You may want to look at that.", with the findings and the
  statements to copy, and a quieter note when `readOnly` is `null`. A connector the
  configuration file manages gets the same warning.
- `createFrameBuilder` lays rows out in columns and handles the row limit and truncation.
- `seriesFrames` turns labelled series in the Prometheus API's result format (matrix, vector,
  scalar) into frames: one per series over time (at most 1000), or one table of samples. Prometheus
  and Loki's metric queries answer in it.
- `createHttpClient` is the HTTP client of every kind that speaks HTTP. It takes an `http:` or
  `https:` base URL only (another scheme, such as `file:`, is `rejected`). It calls that origin
  only and follows a redirect only within it, and a kind can hold redirects to some paths
  (`allowRedirect`). It stops at a timeout (120 seconds by default, on
  top of the caller's signal) and reads at most 64 MiB of a body.
- A request names a path under the base URL, or an absolute URL on the same origin, such as a
  next-page link. A path is parsed first, dot segments resolved, and must stay under the base
  URL's path; an absolute URL is held to the origin only.
- The client never calls a cloud metadata address (169.254.0.0/16, 100.100.100.200,
  168.63.129.16, 192.0.0.192, fd00:ec2::254, fd20:ce::254, fe80::/10), by the host or by what a
  name resolves to. The check runs before the request and again before each redirect hop. An
  IPv6 address is read as bytes, so every spelling matches. An IPv4 address inside it is checked
  as IPv4: the compatible (`::/96`), mapped (`::ffff:0:0/96`) and translated (`::ffff:0:0:0/96`)
  forms, NAT64 (`64:ff9b::/96`, and each RFC 6052 place under `64:ff9b:1::/48`) and 6to4
  (`2002::/16`).
- What the check does not cover: `fetch` resolves the name again when it connects, and Bun has no
  hook to connect to the checked address. A name whose DNS answer changes between the check and
  the connection (DNS rebinding) can still reach a metadata address. Only an admin sets a base
  URL, so this needs an admin to choose a name whose DNS an attacker controls.
- `@quanthea/plugin-kit/testing` holds the suite every kind runs in its test file: static
  checks of the declaration, and live checks against a source (health, schema, valid frames, row
  limit, abort, error messages, sample limit). `test/memory-connector.ts` is an in-memory kind for
  tests.

### Connector plugins

A plugin adds connector kinds without a change to quanthea: an npm package whose `package.json`
(the manifest) names a kit version and its bundle, `"quanthea": { "kitVersion": 0, "main":
"dist/plugin.js" }`, and whose bundle is one ES module that exports `kitVersion` and, as default,
a function that receives the live kit and returns what the plugin adds: `{ connectors: [...] }`.

A plugin is the package: one bundle, one manifest, one pin. What it adds is named by kind of
contribution, connector kinds today, so later kinds of contribution (such as query languages or
chart recipes) are additions to that object and leave existing plugins loading. The loader refuses
a contribution it does not know, so a newer plugin never half-loads on an older server.

- **Where:** a folder per plugin in the plugins directory (`QUANTHEA_PLUGINS_DIR` or
  `plugins.dir`; `<data dir>/plugins` by default, `/plugins` in the image), holding
  `package.json` and `plugin.js`. Read once at startup (`plugins/load.ts`); a change needs a
  restart.
- **Pins:** `plugins.pins` in the configuration file maps a package name to
  `sha256:<hex>`, one SHA-256 over the manifest and the bundle, each after its length
  (`plugins/pin.ts`). A plugin whose files do not match its pin is refused, and the log says to
  paste the pin `quanthea plugin install` printed. A plugin without a pin loads only when
  `plugins.allowUnpinned` (`QUANTHEA_PLUGINS_ALLOW_UNPINNED`) is true, with a warning; it is
  false by default. Pins are read from the file only, so without a file only that variable
  loads plugins.
- **Loading:** the loader reads the two files, checks the manifest (a `quanthea-plugin-<name>`
  package, a semantic version, a kit version this server supports) and the pin, then imports a
  private copy of the bytes it checked, so a file swapped after the check never runs. The
  module's `kitVersion` must match the manifest's. Each connector kind it contributes must pass
  `kindProblems`
  (the static checks the conformance suite also runs) and clash with no built-in kind or kind of
  an earlier plugin, in folder name order. A plugin is loaded whole or refused whole, with one
  log line either way; a pinned plugin that is not installed is logged too.
- **Origin:** a plugin's kinds carry `plugin: { name, version }` from the manifest, never from the
  plugin, and the add form and the connector show a `plugin · v1.2.0` badge.
- **Installing:** `quanthea plugin install <spec>` (`plugins/command.ts`), where the spec is an
  npm name with an optional version or range (resolved with `Bun.semver` against the registry's
  metadata), an `https://` tarball URL such as a GitHub release asset, or a local `.tgz` or `.js`
  file. From the registry, the tarball must match npm's SHA-512 integrity; a marked extension
  point is where provenance would be checked. A tarball URL matches `--integrity sha512-…` when
  given. Every fetch is over HTTPS: redirects are followed by hand, at most 5, and a hop to
  anything but `https://` is refused, so no plain-HTTP hop can swap the tarball. The tarball is
  read by a small reader of untrusted input (`plugins/tar.ts`): gunzipped up to 128 MiB (32 MiB
  compressed), only `package/package.json` and the file its `quanthea.main` names extracted, an
  absolute path, `..`, a backslash, a link, a corrupt header, an extended header (pax or GNU long
  name) that is malformed, over 64 KiB or not ASCII, or a pax global header that sets a path or a
  size refusing the whole archive. Headers are read as node-tar, npm's reader, reads them, so the
  files read are the ones npm shows: a pax header's last `path` and its `size` apply to the next
  file or directory, across a global header; a pax record is one line, and a header with a line
  node-tar would skip or read otherwise (a line break or a NUL in a value, a wrong length) is
  refused; the ustar prefix is joined to the name only under the POSIX magic; a directory has no
  data. What node-tar would skip or read elsewhere is refused too: an entry with no path or with a
  link name, a checksum that runs into the type flag, an entry after a single end-of-archive
  block, and a file outside `package/` or with an empty or a `.` segment. Nothing runs from the
  package but its bundle: no install scripts, no dependencies. The bundle must be under 20 MiB
  (`--max-bundle-mb`). The manifest needs the `quanthea-plugin` keyword and, from the registry,
  the name asked for. The two files go into a temporary folder in the plugins directory, are
  loaded there with the static checks (and no clash with a built-in kind), and the folder is
  renamed into place only then, replacing an older version: a failed install leaves nothing.
  The command prints the exact version installed and the YAML that pins it; it never writes the
  configuration, which is often mounted read-only. `quanthea plugin list` shows each plugin and
  whether its pin matches; `quanthea plugin remove <name>` deletes its folder. The commands open
  no database and read no keys, so they run in a Docker build. Changes apply on restart.
- **Not installed:** a stored connector whose kind is not offered, because its plugin was removed
  or refused, stays listed with `installed: false` and can be deleted. Its page says "plugin not
  installed" and offers no Test or Edit; its test, its queries, a dashboard check that names it
  and an edit all fail with one sentence: the plugin that adds its kind is not installed, install
  it or delete the connector. The agent's catalog leaves it out.
- **Trust:** a plugin is code the admin installs and runs with the server's rights: it can read
  what the server can read, the keys and the database included. Install only plugins you trust,
  like any server software. There is no sandbox: a Worker would not stop network or file
  access.

Every connector returns **Frames** (`packages/plugin-kit/src/frames.ts`), a columnar format like
Grafana's data frames:

```ts
type Field = { name: string; type: 'time' | 'number' | 'string' | 'boolean'; labels?: Record<string, string>; unit?: string }
type Frame = { refId: string; name?: string; fields: Field[]; values: unknown[][]; meta: { rowCount: number; truncated: boolean; durationMs: number } }
```

- **Prometheus:** the HTTP API over the kit's HTTP client, read endpoints only, with no auth, a bearer token or
  basic authentication. A range query returns one frame per series (labels on the value field, at
  most 1000 series); an instant query returns one table with a column per label and `Value`.
  Non-finite values become `null`. `describe` lists metric names with their type from the metadata
  API and each metric's label keys with value counts. Quoted literals are removed from the safe
  message of an error, because label values can be data. Prometheus has no users, so the
  connection test reads the server's flags (`/api/v1/status/flags`, `prometheus/access.ts`): the
  admin API, the lifecycle API or a remote write or OTLP receiver that is on, by its flag or by
  `--enable-feature`, is a finding. None on is read-only when the answer holds the admin and
  lifecycle flags. A server that lists no flags, or other ones, reports `readOnly: null`.
- **Postgres:** the `postgres` driver. `Bun.sql` 1.3 returns no column names or types (a query with
  no rows has no fields) and cannot cancel a running statement; `postgres` gives the row
  description and sends a real cancel request. Every query runs in a `read only` transaction with
  `SET LOCAL statement_timeout`, wrapped in `LIMIT maxRows + 1`. The transaction also sets
  `standard_conforming_strings` on, so the server reads a backslash in a string as the SQL binder
  lexes it, whatever the role or the database sets: with it off, `'\'` would end elsewhere and
  what the binder took for a string would run. The statement goes over the extended protocol,
  which takes one statement, also when it binds no value. The connection test reads the
  catalog for what the role may do (`postgres/health.ts`): a superuser, tables it can change
  (by a grant on the table or on some of its columns), sequences it can set, schemas and the
  database it can create in, the server's write and file roles, `CREATEROLE` and `CREATEDB`, each
  however the role holds it. Before PostgreSQL 15 every role may create tables in `public`, so
  the role to create that the test offers ends with the `REVOKE` that takes it from `PUBLIC`. `describe` reads `pg_catalog`
  (comments, `reltuples`, `pg_stats.n_distinct`), never table data. SQLSTATEs map to connector
  errors; data errors (class 22) never quote the value.
  - **TimescaleDB** is the same kind (the add form finds it by name): the connection test names its
    version, `describe` leaves out TimescaleDB's own schemas (chunks, catalog, information views)
    and says which table is a hypertable on which time column, with the row count TimescaleDB
    estimates over its chunks, and which view is a continuous aggregate of which hypertable. Its
    functions that write, such as `drop_chunks`, fail in the read-only transaction like any
    write. Redshift is not offered: no free server runs it.
- **MySQL and MariaDB:** two kinds, `mysql` and `mariadb`, built from one engine in
  `connectors/mysql/` (`defineMysqlKind`), each with its own logo; the connection test fails,
  naming the right kind, when the server is the other product. Both use the `mysql2` driver with
  code generation, local files and multiple statements off. Without TLS the driver never fetches
  the server's RSA public key, which MySQL's `caching_sha2_password` needs to receive a password,
  unless the connector sets `publicKeyRetrieval` (off by default): the key comes unchecked, so a
  host on the path could swap it. The connection test then fails with `authentication` and says
  to turn TLS on or allow the retrieval. `Bun.sql` 1.3 returns DECIMAL as bytes, reads dates in the
  local time zone, gives no column types and ignores a read-only transaction. Each session is
  `SET SESSION TRANSACTION READ ONLY` (which, unlike a read-only transaction, also refuses schema
  changes, since they commit implicitly) and in UTC. Its `sql_mode` is the server's without
  `ANSI_QUOTES`, `NO_BACKSLASH_ESCAPES` and the combined modes that set them (`ANSI`, `ORACLE` and
  the like), so the server reads quotes and backslashes as the SQL binder lexes them, and an
  `INTO OUTFILE` cannot hide in what the binder takes for a literal. `sql_select_limit` caps rows at
  `maxRows + 1`, and the reader stops there too when a query asks for more with its own LIMIT. A
  statement is prepared, never formatted by the driver. At the timeout or when the caller gives up,
  `KILL QUERY` stops it on the server and the connection is closed rather than reused. `describe`
  reads `information_schema` (comments, `TABLE_ROWS`, index cardinality), never table data. The
  connection test names the write privileges granted to the user itself, on the server, a
  schema, a table or some columns (`mysql/health.ts`); a
  role's grants are not listed there, so a user with an active role and none of its own reports
  `readOnly: null`. Error numbers map to connector errors; value errors never quote the value.
- **ClickHouse:** the HTTP interface over the kit's HTTP client, POST with the user and password
  in `X-ClickHouse-*` headers. The statement is the body and each value a `param_pN` query
  parameter, never SQL text. Each statement carries its settings: `readonly=1` (omitted for a
  user whose profile already has `readonly=2`), `max_execution_time` at the timeout,
  `max_result_rows` at `maxRows + 1` with `result_overflow_mode=break`, `session_timezone=UTC`
  and ISO times. A user whose profile has `readonly=1` refuses any setting, so its connection test
  fails with the fix. Output is `JSONCompactEachRowWithNamesAndTypes`, read line by line: the
  reader stops at the row limit and closes the connection, and an error written after the rows
  started fails the query. A query that picks another format with FORMAT is refused.
  `max_execution_time` is what stops a query: closing the connection cancels it only where
  ClickHouse checks between blocks. `describe` reads `system.tables` and `system.columns`
  (comments, `total_rows`); the connection test reads the user's `readonly` and `SHOW GRANTS
  FINAL`, and names the grants that write. Error codes map to connector errors; value errors never quote the value.
- **Trino:** the client protocol over the kit's HTTP client: POST `/v1/statement`, then each
  `nextUri` page, which must stay on the coordinator's origin. Each query runs in its own
  `START TRANSACTION READ ONLY`, rolled back after it, so a catalog that could write refuses to
  (`READ_ONLY_VIOLATION`). The session is in UTC and carries `query_max_execution_time` at the
  timeout. The protocol binds no parameters, so a query with values runs as
  `EXECUTE IMMEDIATE '<statement>' USING <literals>`: the statement is a string literal and each
  value a literal with its quotes doubled, never part of the statement. The reader stops at the
  row limit and cancels the query with a DELETE of its next page, as it does when the caller gives
  up. Times with a zone are converted to UTC. `describe` reads `information_schema` and the table
  comments in `system.metadata`, never table data. Trino cannot say whether a user could write, so
  the connection test reports `readOnly: null`. Error names map to connector errors; value errors
  never quote the value.
- **Elasticsearch and OpenSearch:** two kinds, `elasticsearch` and `opensearch`, built from one
  engine in `connectors/search/` (`defineSearchKind`): OpenSearch forked from Elasticsearch 7.10
  and both still share the search API and the DSL. Each kind has its own logo and
  authentication: Elasticsearch basic or an API key, OpenSearch basic or a bearer token from its
  security plugin. An error about how the query is written (a parsing error, a refused argument, a
  value in the wrong format) carries the server's reason in its safe message, cut to 300
  characters: the server raises it while reading the query, before any document, so it quotes
  only the query. So does the error of a script (`script_exception`, which a failed search holds
  under its cause): the only scripts a search runs are in `bucket_script` and `bucket_selector`,
  which receive bucket numbers, and the reason names types and operators. Every other error keeps its reason for people allowed to see the data. The connection test fails, naming the right kind, when the server is the other
  product. Both go over the kit's HTTP client: the REST API, no client library. It sends searches (`POST /<index>/_search`) and reads mappings,
  document counts and the root answer, nothing that writes. The index is the only part of a path a
  query sets, and the binder holds it to names: lowercase letters, digits, `-`, `_`, `.`, `+` and
  `*`, in a comma-separated list, never a leading `_`, a slash, a `%`, a `?` or a colon, and
  never a name of dots alone, since `/../_search` is a search of every index. The size is capped at `maxRows + 1`,
  and at 0 with aggregations. The timeout goes in the body (`timeout`), with
  `allow_partial_search_results=false`, and OpenSearch also gets `cancel_after_time_interval`; a
  search that ran out of time is a timeout error, and aborting the request cancels the search on
  the server. A search with aggregations gives one long table: a column per bucket aggregation,
  nested level by level (a date histogram is a time column, a `multi_terms` a column per field it
  groups by, named after the field), then a column per metric of the
  deepest level (a percentile or a statistic each its own), or `count` when there is none.
  A single-bucket aggregation (`filter` and the like) with no bucket aggregation under it is a
  metric: its document count, or its own metrics. An aggregation named with a leading `_` is a
  helper and gives no column (a bucket aggregation no key column), such as the parts of a ratio. Bucket aggregations side by side are
  refused. A search without aggregations gives its documents,
  flattened to dotted columns typed from the mapping, the fields its `_source` lists first in
  that order. `describe` groups daily and rollover indices
  (`logs-2026.09.29`, `logs-000042`) into the pattern that queries them (`logs-*`), with their
  merged fields and document counts. A date field whose mapping names a format carries it in its
  type, such as `date (epoch_millis)`, so the model knows how the field is written. A pattern
  carries a format only when every index that has the field names the same one: where they
  differ, or one names none, the type is plain `date`. Each alias (`/_alias`) is an entity of its
  own, with the merged fields of the open indices behind it and a description that names them
  and says whether it filters; a filtered alias gives no document count. The entity lists those
  indices and their patterns in `over`, and the gate leaves the alias out when the connector hides
  one of them, and withholds on it a field hidden on one of them. System aliases, with a leading
  dot, are left out, and a refused `/_alias` lists no alias. One `_msearch` then estimates the distinct values of up to 50 keyword
  fields per index, with `cardinality` over at most 100,000 documents per shard; a refused
  request leaves the estimates out. `sampleValues` runs a terms aggregation on a field the
  mapping has, through `.keyword` for a text field. Error types map to connector errors; a
  reason that is not about the query can quote values, so the safe message leaves it out. The connection test asks the
  server what the signed-in user may do (`search/access.ts`), with a GET that only reads.
  Elasticsearch lists the user's privileges (`/_security/user/_privileges`): a cluster privilege
  beyond `monitor` and `read_*`, an index privilege beyond `read`, `view_index_metadata` and
  `monitor`, or a `run_as` is a finding. The security plugin of OpenSearch names the user's roles
  (`/_plugins/_security/authinfo`) and not what they allow, so only the roles it ships and never
  changes are known: `all_access` can write, `readall` and `readall_and_monitor` only read, and
  any other reports `readOnly: null`. A server that knows no such endpoint has its security off:
  whoever reaches it can write. Any other answer reports `readOnly: null`, never read-only.
- **Loki:** the HTTP API over the kit's HTTP client, read endpoints only, with no auth, a bearer
  token or basic authentication, and a tenant (`X-Scope-OrgID`). A log query gives one table: the
  time, the line and a column per label, the stream's and those the pipeline extracted, newest
  first; `limit` is `maxRows + 1`, at most 5000 (Loki's default `max_entries_limit_per_query`),
  and a table that reached it is marked truncated. A metric query gives series as Prometheus does
  (`seriesFrames`). `describe` gives one entity, `logs`: the stream labels with their value counts,
  the fields Loki detects in the lines (`detected_fields`, such as `route` from `| json`) and the
  number of lines, over the last day. Loki answers errors in plain text; quoted literals are
  removed from the safe message.
- **InfluxDB 3:** SQL over the HTTP API and the kit's HTTP client: `POST /api/v3/query_sql` with the
  database, the statement and its values as named parameters (`$p1`…), answered as JSON lines that
  the reader stops at the row limit. The query endpoint runs no DML. A Core token cannot be limited to
  reading, so the connection test reports that it can write, as it does for a server that asks
  for no token; a token of another edition reports `readOnly: null`. The answer carries no types: each column is typed from its values, and timestamps,
  written in UTC without a zone, are read as UTC. `describe` reads `information_schema` (tags,
  fields and time); `sampleValues` reads the distinct values of the last seven days. Errors come
  as text; the safe message keeps the kind of error and drops what it quotes.
- **Valkey** (and Redis): Bun's built-in Redis client, one read command per query from the kit's
  list, raced against the caller's signal; the connector refuses any other command before it
  sends it. The answer becomes a table by the command's shape: one value; key and value pairs
  (`MGET`, `HMGET`, `HGETALL`); members, with their scores (`ZRANGE … WITHSCORES`); stream entries
  with the time of their id and a column per field (`XRANGE`); `INFO` lines. A column is a number
  when every value reads as one. The connection test reads `HELLO` and asks `ACL DRYRUN`, which checks the
  user's rights and runs nothing, whether the user could run a write of each data type (`SET`,
  `DEL`, `EXPIRE`, `HSET`, `LPUSH`, `SADD`, `ZADD`, `XADD`), `PUBLISH`, `FLUSHALL`, `EVAL` and
  `CONFIG SET` (`valkey/access.ts`). The writes are tried on a key the user reads, found among
  the first keys of a `SCAN`, since a user limited to a key pattern is refused any other key.
  A command refused as a command is not allowed. A command refused for its key only, when no
  key the user reads was found, leaves `readOnly: null`, as does a user that may not ask. A
  user with only a write command outside that list still reads as read-only. `describe` reads up to 2000
  keys with `SCAN` and groups them into patterns by their last `:` segment (`service:*`), with
  their type and fields: a hash's field names, a sorted set's member and score, a stream's id,
  time and fields. `sampleValues` returns a pattern's keys (`key`), a hash field's values, or a
  sorted set's members.
- **MongoDB:** the official driver, one aggregation pipeline per query over one collection of the
  connector's database, with `maxTimeMS` at the timeout and the caller's signal. The connector
  turns the pipeline from Extended JSON into BSON, refuses the kit's refused keys again
  (`mongodbRefusedKeys`), and reads one document more than the row limit before it closes the
  cursor. Each document is a row: nested documents become dotted columns (`customer.country`),
  arrays and other values Extended JSON text. Dates are times; `int`, `long`, `double` and
  `decimal` are numbers; an ObjectId is its hex text; a column whose values disagree is text. The
  columns come from the first 100 documents. The connection test reads `buildInfo` and the
  privileges `connectionStatus` lists (`mongodb/access.ts`), so it reports the actions that
  write, in the connector's database or another. A user is read-only when every action it holds
  is one of the built-in `read`, `readAnyDatabase` and `clusterMonitor` roles; an action the test
  knows neither as a read nor as a write reports `readOnly: null`. With no user signed in it asks for one
  collection name: a server that answers checks no access, so whoever reaches it can write. `describe` lists up to 200 collections and views, each with the fields
  of 20 sampled documents (`$sample`) and their BSON types, and a collection's estimated document
  count. `sampleValues` groups on the field path. A host may be a DNS seed list
  (`mongodb+srv://`).
- **HTTP JSON:** any JSON API, over the kit's HTTP client. The admin sets the base URL, the only
  origin called, whose path prefixes every request; the methods (GET, or GET and POST); the path
  patterns a query may call (`*` within a segment, `**` across segments, `/**` by default); the
  authentication (none, bearer, basic, or a key in a named header), sealed like every secret; and
  the path of an OpenAPI (or Swagger 2) description, JSON or YAML. The connector refuses a method
  or a path its settings do not allow before it sends anything. The path it checks is the one the
  request reaches: parsed under the base URL, `.` and `..` segments resolved (`%2e` included),
  with the base path removed; a path that leaves the base path is refused. A redirect is followed
  only to a path the settings allow and that a query could have named itself, so an endpoint
  that redirects cannot lead a query out of them. The read of the description follows a redirect
  only under the base path. One test says which path a request may name as it is (`isPlainPath`
  in `http/paths.ts`), for the binder and for a redirect: no empty segment inside (`/a//b`), and
  no `.` or `..` segment, also between encoded separators (`%2F`, `%5C`) or before a `;`, in the
  template and in a variable's value. URL parsing keeps `x%2F..%2Fadmin` and `..;` as they are,
  but a server or a proxy that decodes the one or drops the parameters of the other would
  resolve them. The response becomes
  a table through `extract`: a JSON pointer to the rows (an array, or one object as one row), and
  the columns as pointers into each row with an optional type (`time` reads ISO text, or epoch
  seconds or milliseconds); without columns, every value of the first rows becomes one, nested
  ones as dotted names, typed from their values. Nothing in it is code. `describe` lists the
  operations the description has and the settings allow, `GET /orders/{id}`, with their
  parameters, where their rows are and the fields of the rows, following local `$ref`s and
  `allOf`. The description is read up to 5 MiB, and a path key longer than 2 KB is skipped, so a
  hostile description cannot hold the server busy. `sampleValues` returns the values the
  description lists (`enum`). A failed response
  maps by status; its body may quote data, so only the full message holds it.

### Query engine (`query/`)

`createQueryExecutor(cache).run(source, request)` runs one template against a connector the caller
resolved (`QuerySource`: the open instance, its language and SQL dialect, guardrails, the objects
the connector shows and a version that changes with its settings).

1. The time range is checked against `maxRangeDays`.
2. The template is bound for its language (`query/sql-binder.ts`, `query/promql-binder.ts`):
   - **SQL:** `:name` becomes a placeholder, a list becomes a list of them, an empty list `NULL`;
     `:__from` and `:__to` are the time range. The connector kind declares its dialect
     (`query/sql-dialects.ts`), which sets the literals and the placeholders:

     - `postgres`: `$n`, reused when a variable comes again. Strings, `E'…'` strings, quoted
       identifiers, dollar quotes, nested comments and `::` casts are never rewritten; `$1` in a
       template is refused.
     - `mysql` (MySQL and MariaDB): `?`, one per use. Strings with backslash escapes, backticked
       identifiers, `#` and `-- ` comments are never rewritten; `?` in a template and executable
       comments (`/*!`, `/*M!`) are refused.
     - `clickhouse`: `{p1:String}`, typed by the value (`DateTime64(3, 'UTC')` for the time range)
       and reused when a variable comes again; the connector sends each value as `param_p1`.
       Strings and heredocs (`$$…$$`), identifiers in double quotes or backticks, `--` and `#`
       comments and nested block comments are never rewritten; `{` in a template's code and a
       SETTINGS clause, which could lift the connector's limits, are refused.
     - `influxdb` (InfluxDB 3): `$p1`, `$p2`…, reused when a variable comes again, sent as named
       parameters; its literals are PostgreSQL's, and `$name` in a template is refused.
     - `trino`: `?`, one per use. Standard strings, where a backslash is a plain character,
       double-quoted identifiers, `--` comments and block comments, which do not nest, are never
       rewritten (the standard lexicon); `?` in a template is refused.
     - `ansi`, standard SQL, for connector plugins whose source no other dialect fits: the
       standard lexicon, and the kind's placeholder style from a closed list: `?` (one per use),
       `$1`, `:1` or `@p1` (numbered, reused when a variable comes again). A placeholder of that
       style written in a template is refused. ATTACH, DETACH, VACUUM, PRAGMA and `load_extension` are refused
       anywhere in the code: SQLite attaches an existing file and reads it, and VACUUM INTO
       creates one, even from a read-only connection (the `pragma_*()` table functions, which
       only read, stay allowed). Internally the dialect travels as a flavor
       (`SqlFlavor`): a built-in dialect's name, or `ansi` with its placeholder and row-limit
       styles (`sqlFlavorOf`).

     The template must be one statement starting with SELECT, WITH, VALUES or TABLE, without INSERT,
     UPDATE, DELETE, MERGE, TRUNCATE, DROP, ALTER, CREATE, GRANT, REVOKE, COPY or INTO outside
     literals.

     One read statement can still call a function that reaches past its tables, which a read-only
     transaction does not stop, so the binder refuses the ones each source ships
     (`query/sql-reach.ts`), by name, bare, quoted or qualified. A name written with Unicode
     escapes (`U&"…"`, with or without `UESCAPE`) is refused wherever it stands, outside MySQL,
     since the server decodes it before any list could match it:

     - `postgres`: the server's files (`pg_read_file`, `pg_read_binary_file`, `pg_ls_*dir`,
       `pg_stat_file`, `pg_file_*`, `pg_current_logfile`, `pg_show_all_file_settings`, `lo_import`,
       `lo_export`), another server (`dblink*`), text run
       as SQL (`query_to_xml*`, `cursor_to_xml*`, `ts_stat`, `ts_rewrite`, `crosstab*`,
       `connectby`, `xpath_table`), the server's controls (`pg_terminate_backend`,
       `pg_cancel_backend`, `pg_reload_conf`, replication slots and origins, backups, WAL replay,
       `pg_stat_reset*`, `pg_logfile_rotate`, session advisory locks), `pg_notify`, which reaches
       every listener of a channel, and `set_config`.
     - `mysql`: `LOAD_FILE`, the `sys_exec` and `sys_eval` functions of a common extension, and
       `GET_LOCK`, whose lock would stay on the pooled connection. A user variable
       set in a statement (`@row := @row + 1`, the way older servers number rows) passes, and
       stays on the pooled connection: it holds only what the same connector can read.
     - `clickhouse`: the table functions that read files or object storage (`file`, `s3`, `gcs`,
       `hdfs`, `azureBlobStorage`, `iceberg*`, `deltaLake*`, `hudi`, `paimon*`, `hive`), reach
       another server (`url`, `remote`, `remoteSecure`, `cluster`, `clusterAllReplicas`, `mysql`,
       `postgresql`, `mongodb`, `redis`, `sqlite`, `jdbc`, `odbc`, `meilisearch`) or run a program
       (`executable`), with their `…Cluster` forms.
     - `trino`: the table functions that send text to the source under a catalog, where it runs
       unread: `TABLE(catalog.system.query(…))`, `raw_query` and `procedure`.

     The lists hold what each source ships. A function a database adds, such as a
     `SECURITY DEFINER` function or an extension's, is not on them: a role that may not call it
     is the guarantee.
   - **PromQL:** `$name` and `${name}` are replaced only inside the string value of a label matcher,
     escaped for the string, and for `=~` and `!~` always escaped as a regular expression too, so a
     value only ever matches itself (a multi-value variable joins its values with `|`). In code
     only `$__interval`, `$__range`, `$__rate_interval` and interval variables are allowed: an
     interval variable's value must be one of its options and is checked again against the
     duration pattern (`15s`, `5m`, `1h`) when bound. The step is a duration or an interval
     variable, raised so the range fits in the row limit (at most 11000 points). Nothing else
     moves the step of an expression whose windows are written out (`query/promql-step.ts`).
   - **The interval of the charts.** A caller that cuts its time charts into even intervals
     passes one with the request (`interval`, a duration such as `1h`), and it takes the place of
     what each language would pick from the time range: the `__interval` of a search, the
     `__interval_ms` of MongoDB, the `:__interval` of SQL, and the step of a PromQL or LogQL
     expression that names `$__interval` or `$__rate_interval`, which follow it (still raised to
     fit the point limit). An expression that names neither keeps the step it wrote: a window
     written out, such as `increase(x[1h])`, read at a wider step would skip the data between
     two points, and at a finer one its windows would overlap. It is
     checked against the duration pattern before it is bound (`query/interval.ts`). A report's run
     passes the interval its spec names (`interval`, such as `1d` for a week drawn by the day)
     or, without one, the interval of its period (`runInterval` in `reports/execute.ts`), and a redraw the one a person chose from the closed list
     (`chartIntervals` in `@quanthea/shared`: `1m`, `5m`, `10m`, `30m`, `1h`, `6h`, `1d`). Only a
     chart takes it: a stat and a table reduce what their queries return, so the same query
     reads the same number whatever the period's interval. A dashboard passes none.
   - **The points a chart can show.** A chart cannot show more points than it has pixels. A run
     of a panel that is a chart over time (`isTimeChart`) passes how many points a series can
     show (`chartPoints`): 200 per grid column of the panel, at the width its layout gives it
     (`dashboards/chart-points.ts`), so 2400 at full width and 1200 at half. When no interval
     was chosen, each language's own interval is raised until the time range has no more points
     than that (`query/bind.ts`), and nothing is cut from the result.
     - PromQL and LogQL raise the step of an expression that names `$__interval` or
       `$__rate_interval`, and both with it. A `step` such a query names is the smallest it
       accepts, so it is raised too. A day at half width has a step of 72 seconds where it had 15.
     - SQL takes the next interval of the closed list for `:__interval` and `:__interval_s`: a
       day at a width of one column is cut by 30 minutes where it was cut by 10. The list ends at
       a day, so a range of more days than the chart has points keeps a point a day.
     - A search and MongoDB widen `__interval` and `__interval_ms` to the next round width.
     - A query that cuts time by a width of its own is not raised: SQL that truncates by a
       literal width, a histogram of a literal width, a bucket that follows an interval variable
       a person set, a PromQL or LogQL expression without `$__interval` or `$__rate_interval`
       (each point of `increase(x[1m])` covers a minute, so a wider step would leave most of the
       range unread), an HTTP or a Redis query. It returns what it returns, up to the connector's
       row limit, and the browser draws its line through a sample (see the web's charts). A
       result cut at the row limit is marked truncated, and the panel says so under the chart.
     - A chosen interval is kept as chosen: a report's run and a redraw take no cap. The
       markers of a chart, a chart of categories, a stat and a table run as they are written,
       and an alert's evaluation does not go through a panel at all.
     - A snapshot and the test run of a spec go through the same run of a panel, so a time chart
       gets the same points there.
   - **`:__interval` in SQL** is the width of a time bucket, bound as text such as `10m`
     (`date_bin(:__interval::interval, created_at, :__from)`; the builders take
     `"bucket": "$__interval"` and write each dialect's form). Without a chosen interval it is
     the one of the closed list that suits the time range (`defaultChartInterval`): a day by 10
     minutes, a week by the hour, a month by the day.
     `:__interval_s` is the same width in seconds, a number, for the dialects that bucket time from
     epoch seconds (`FLOOR(UNIX_TIMESTAMP(created_at) / :__interval_s) * :__interval_s`).
   - **LogQL** (`query/logql-binder.ts`): as PromQL, and a variable also goes in the value of a
     line filter (`|= "$text"`, `|~`) or a label filter (`| level="$level"`). `line_format` and
     `label_format` are refused: their argument is a template Loki runs.
   - **Search** (`query/search-binder.ts`), the Elasticsearch and OpenSearch query DSL: a variable
     is a JSON node, `{"$var": "service"}`, replaced by the value as a JSON value (a string, or a
     list for a multi-value variable; `{"$var": "service", "as": "list"}` is a list in every case,
     and `"as": "one"` refuses a multi-value variable where only one value fits), never text
     inside a string. `__from` and `__to` are ISO times; `__interval` is a bucket width
     that keeps the range within 1000 buckets. Once the values are bound, a `range` clause with a
     bound in ISO 8601 text (`__from`, `__to`, a variable holding a date, or a date the query
     writes itself, such as `2026-10-05T14:47:01Z`) gets
     `"format": "strict_date_optional_time||epoch_millis"` unless it names a format: a date field
     accepts only its mapping's formats (`epoch_millis` alone, for one), and refuses ISO text with
     a parse error otherwise. The second format keeps a number beside the text readable. A range
     gets the format only when it fits every bound: each bound written as text is ISO 8601 or date
     math (`now-1d/d`). A format replaces the mapping's for all the bounds, so a range that mixes
     an ISO bound with one in the field's own format (`2026-10-06 23:59:59`) is left as written.
     A `date_histogram` over the field the time range filters (the field of a `range` bounded by
     `__from` or `__to`) is filled over the whole range (`query/search-histogram.ts`): it gets
     `"min_doc_count": 0` and `"extended_bounds"` from the start of the range to its last
     millisecond. A side is extended only where the query bounds it with the range: `min` when a
     lower bound (`gte`, `gt`) is `__from`, `max` when an upper bound (`lte`, `lt`) is `__to`.
     On the other side the histogram ends at its documents, and a range that names a built-in the
     other way round, such as `"lt": {"$var": "__from"}` for the stretch before the range, is not
     filled: the filter lets no document through there, so a 0 would say nothing was there. A
     time range that ends at or before its start is not filled either, since a server refuses
     bounds that do not ascend. A date histogram returns buckets only between its first and its last document,
     so without the bounds a chart of a week that has a day of data reads like a day. The bounds
     are epoch milliseconds, which a server reads whatever the format of the field. A count reads
     0 in an empty bucket; an average, a percentile or a ratio has no value there and stays
     missing. This holds for the builders and for a raw query alike. A histogram the query decided
     is kept as written: one with `extended_bounds` or `hard_bounds`, or with a `min_doc_count`
     above 0. Bounds written with `__from` and `__to` get the same `format` a range gets, on the
     histogram, so they parse. What bounds the cost: only a histogram that cuts the range into at
     most 1500 buckets is filled (`maxFilledBuckets`; `__interval` gives at most 1000, a chosen
     interval at most 1500), so one with a finer width of its own is left alone; and only the
     first level of buckets is filled, so a histogram under a `terms` is left alone, where filling
     would multiply the buckets by the terms. A `terms` under a filled histogram adds nothing to
     an empty bucket: a series has no row there, and the chart draws a gap. An alert's query is
     bound without the fill (`sparse`): an alert reads the buckets a search has, so a stretch
     without a document stays no data, which the `no_data` condition is about, and never becomes
     a count of 0. A body with any key with a word starting with
     `script`, in snake_case or camelCase (`script`, `_script`, `script_fields`, `script_score`,
     `scripted_metric`, `minimum_should_match_script` and the rest), or with `runtime_mappings` is
     refused, whatever the connector's settings: a script there reads documents, and so goes
     around hidden fields and access levels. Two aggregations are apart, `bucket_script` and
     `bucket_selector`: their script receives the numbers of the buckets it names and no document
     ([scripts in a search](#scripts-in-a-search-querysearch-scriptsts)). On every connector a
     `bucket_script` may name one of the kit's ratio scripts, verbatim (`searchRatioScripts`: the
     share of `part` in `whole`, or one minus it). On a connector that allows bucket scripts, both
     may hold one expression of the query's own.
     A `wrapper` query (a body in base64, which could hide a script) is refused, and so is every
     read of another index's documents: a terms lookup (a `terms` field naming an `index`), an
     `indexed_shape`, a `percolate` query, and a `_index` in a `like`, `unlike` or `docs` list.
     The index is lowercase names and patterns, never a system (`_`) or remote (`:`) index, and a
     hidden (`.`) one only on a connector that shows its server's own indices.
   - **HTTP** (`query/http-binder.ts`): `$name` in the path becomes its value URL-encoded, one
     value only, so it stays one segment; the path is absolute and holds no `?`, `#`, `\` or
     control character (URL parsing drops tab and newlines, which would join `.` and `.` into a
     `..`). No segment is `.` or `..`, with a dot also written `%2e` in any case, checked in the
     template and again once the values are in. In a query parameter `$name` becomes the raw
     value, which the request encodes, and a parameter that is a multi-value variable alone
     repeats once per value. A POST body takes
     `{"$var": "name"}` nodes, as a search does (`query/json-variables.ts`). Headers take no
     variable. `$__from` and `$__to` are ISO times; `$__from_ms`, `$__from_s` and their `__to`
     twins are epoch numbers.
   - **Redis** (`query/redis-binder.ts`), for Redis and Valkey: one command from the read list
     the kit holds (`redisReadCommands`: `GET`, `MGET`, the hash, list, set, sorted set and
     stream reads, `INFO`, `DBSIZE`), never one that writes, scans every key (`KEYS`, `SCAN`) or
     runs a script. `$name` goes in arguments, each sent as one argument whatever it holds; an
     argument that is a multi-value variable alone becomes one per value. The built-ins are those
     of HTTP, `$__from_ms` and `$__to_ms` for scores and stream ids.
   - **MongoDB** (`query/mongodb-binder.ts`): a collection and an aggregation pipeline in Extended
     JSON. Variables are `{"$var": "name"}` nodes, as in a search body, and operator keys pass;
     `"as": "ms"` gives a duration variable, such as an interval, in milliseconds. `__from` and
     `__to` are `{"$date": …}` dates; `__interval_ms` is the search bucket width in milliseconds. A
     value that starts with `$`, such as a viewer's `$secret`, goes in `{"$literal": …}` wherever
     MongoDB would read it as a field or a variable: everywhere but directly under `$literal` and in
     a `$match` outside `$expr`. Each stage is an object with one `$` key. A stage that writes
     (`$out`, `$merge`), waits for changes (`$changeStream`), or lists the server's operations,
     sessions, queries, plans or catalog (`$currentOp`, `$queryStats`, `$planCacheStats`,
     `$listCatalog`, `$listClusterCatalog`, `$indexStats`, `$collStats`, `$listSearchIndexes` and
     the rest) is refused anywhere in the pipeline, and so is an operator that runs JavaScript
     (`$where`, `$function`, `$accumulator`). A collection is a `system.` one only on a connector
     that shows them: the pipeline's own, and every collection a stage reads, at any depth
     (`$lookup.from`, `$graphLookup.from`, `$unionWith`). A `$lookup` or `$unionWith` that names no collection, on `$documents`, passes. A
     stage that names another database (`db`) is refused.
3. The bound query is checked against the objects the connector shows (`query/scope/`, below). A
   query that names a hidden object is `invalid` and never reaches the source.
4. The connector runs the bound query with an abort signal that fires at `timeoutMs` or when the
   caller gives up. The executor also races the signal, so a connector that ignores it cannot hold
   the caller. A search is narrowed first: the source resolves its index expression, and the hidden
   names a pattern reaches are excluded.
5. Every frame is checked (`frameProblems`); invalid frames are a connector error.
6. The frames are cached for 15 seconds by connector, version, refId, bound query and time range.
   The version changes with the connector's settings, so a cached result never outlives the list
   it was narrowed with.

Failures are `QueryError`s (`invalid`, `guardrail`, `timeout`, `connector`) with a safe message.
Injection tests cover every binder, and integration tests run the attacks against the dev sources.

#### Scripts in a search (`query/search-scripts.ts`)

A search runs three kinds of script, and the binder tells them apart by where they sit.

| Script                                                                                                                                                                | Allowed                                                         |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `script_fields`, runtime fields and `runtime_mappings`, `scripted_metric`, a script query, sort or score, a scripted `terms`, any other `script` key, a stored script | Never.                                                          |
| One of the two ratio scripts, verbatim, in a `bucket_script`                                                                                                          | On every connector.                                             |
| An expression of the query's own in a `bucket_script` or a `bucket_selector`                                                                                          | Only on a connector whose `bucketScripts` is on. It starts off. |

The first row stays refused whatever the setting. A script there runs for each document: it reads
fields the connector hides and gives values the access level withholds, and the gate sees only
the result. A script in the two bucket aggregations runs after the aggregations, once per bucket,
and receives in `params` the numbers its `buckets_path` names and the `params` the query wrote.
Elasticsearch 9 and OpenSearch 3 give it nothing else: `doc`, `ctx`, `_score` and `state` do not
compile there (`cannot resolve symbol`), and `params._source` is `null`
(`search-scripts.integration.test.ts` records the answers of both).

`bucketScripts` is a setting of a connector (`connectors.bucket_scripts`, off for every existing
and new connector), set by an admin in the connector's page, in the API (`PATCH /connectors/:id`)
and in the configuration file. A kind that is not a search refuses it. `connections/` hands it to
the query engine (`QuerySource.bucketScripts`), the validators (`lookup`) and the gate
(`GateSubject.bucketScripts`), as it does the scope. Switching it off refuses the stored queries
that hold such a script from their next run: they show the refusal, and no version is rewritten.

With the setting on, a script of the query's own keeps these limits (`checkScriptKey`):

- It sits in a `bucket_script` or `bucket_selector` declared under `aggs`, and the aggregation
  has a `buckets_path` that maps each name to a path. The script reads only those numbers.
- The aggregation, its `buckets_path` and the `params` of its script are written out. A
  `{"$var": …}` node in the place of one of them is refused: once bound it would be text or a
  list, which is the other form of `buckets_path` and nothing the two others read. With the
  setting on, a `bucket_script` or `bucket_selector` key whose value is not an object is refused
  too.
- It is written in the query: text, or an object with `source` and optionally `params` and
  `lang: painless`. A stored script (`id`), another language and any other key are refused.
- Its text holds no variable. A `{"$var": …}` node is a value of `params`, never the text or a
  part of it. The search server compiles each distinct text, keeps a bounded cache of them and
  limits compilations (150 in five minutes on Elasticsearch by default), so a text that changed
  with each value would end in refusals for every dashboard on the server. A variable arrives as
  text, which `Double.parseDouble(params.name)` reads.
- It is at most 300 characters (`searchScriptLength`). The ratio scripts are about 50; an
  expression over a few buckets is a line, and a cap bounds what the server compiles and keeps.
- It is one expression: numbers, `params.name`, `+ - * / %`, comparisons, `&& || !`, `? :`,
  parentheses, `Math.abs`, `ceil`, `exp`, `floor`, `log`, `log10`, `max`, `min`, `pow`, `round`
  and `sqrt`, and `Double.parseDouble`. The text is read token by token, and anything else is
  refused: a statement, a loop, a string, `new`, a bracket, a method call.
- Its tokens are in the order of an expression (`isExpression`). A value and an operator take
  turns, a `-` or a `!` is a sign only where a value is expected, a parenthesis opens only there,
  and every parenthesis closes. So an operator never follows another: a `/` opens no regex, and
  `++`, `--`, `<<`, `>>`, `?:` and a `//` or `/*` comment are refused. What a `?` pairs with and
  where a comma stands are left to the server's compiler.

The last limit is there because the servers do not bound a script enough. OpenSearch stops a loop
after a fixed number of statements; Elasticsearch 9 ran a loop of two million and has no such
count in this context. Neither bounds what a script allocates: a script of 90 characters that
filled a list in a loop ended both dev servers with an exhausted heap. A string doubled on each
line does the same without a loop. An expression of the tokens above cannot loop or allocate.

The refusal with the setting off says that the connector allows only the two ratio scripts and
that an admin can allow more in the connector's settings. The agent reads the setting where it
reads the rest about a connector: the catalog's heading of a search connector ends with
`Bucket scripts: allowed.` or `Bucket scripts: off.`, and the search guide ends with a section
the gate writes (`searchScriptGuide`): the two aggregations with an example each and the limits,
naming the connectors that allow them, or an instruction to keep to the ratio scripts and to
tell the person an admin can allow more. When a script fails on the server, the connector error
carries the server's reason (`script_exception`), which names types and operators.

MongoDB's `$where`, `$function` and `$accumulator` and the script commands of Redis stay refused
on every connector.

#### The objects a connector shows (`query/scope/`)

A connector's `visibility` says which indices, tables, collections, metrics, keys or endpoints of
its source it shows: `showSystem` (off by default) and a list of `names` that are hidden (`mode:
except`, the default) or the only ones shown (`mode: only`). A name is one the schema lists, or a
pattern where `*` stands for any run of characters (`logs-*`). The list is read as the source
names its objects (`listShowsObject` and `coveringEntry` in `@quanthea/shared`, with the
`ObjectNaming` that `namingOf` gives a family):

- Names compare with case where the source tells two names apart by it: MongoDB collections,
  Redis keys, Prometheus metrics and HTTP endpoints. There `only: [orders]` does not show
  `Orders`, and `except: [orders]` does not hide it. Names fold case for SQL, Elasticsearch,
  OpenSearch and Loki.
- A SQL name is a dotted path. An `except` name hides a table when it covers any ending of the
  path, and an `only` name shows a table written as listed, in PostgreSQL also without `public.`.
- One function answers for a name (`showsObject`): the catalogue, a sample, the schema view and
  the check of a query all call it, so nothing is listed that a query on it would be refused.

`connections/` turns the setting into an `ObjectScope`, the
setting with the naming rules of the kind's language and SQL dialect, and hands the same scope to
the query engine (`QuerySource.scope`), the gate (`GateSubject.scope`) and the validators
(`lookup`). So a panel, a variable source, an annotation, a builder, a saved query, an alert, a
report, a snapshot, Ask and the agent's test runs are all checked by the one `executor.run`, and a
dashboard, alert or report that names a hidden object is also refused when it is saved
(`checkBinding`). The connector endpoints carry `visibility`, and the schema view marks each
entity `system` and `shown`, so an admin sees everything the source has and what is hidden. It
also carries the source's `naming`, with which the browser reads a draft of the list by the same
shared function.

A visibility is strict. An unknown key is refused, in the API and in the configuration file, so a
misspelt `names` is not read as an empty list. A `PATCH` of a connector, and the count of the
dashboards a change affects, take a whole visibility (`wholeObjectVisibilitySchema`): a partial
one is refused with a message that says so, since filling it with defaults would empty the list.

System objects are the source's own (`isSystemObject`):

| Source                    | Hidden unless `showSystem`                                                                                            |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Elasticsearch, OpenSearch | Names that start with `.`, and `security-auditlog-*`, `top_queries-*`, `ilm-history-*`.                               |
| PostgreSQL, TimescaleDB   | `information_schema`, `pg_catalog`, every `pg_*`, `_timescaledb*` and `timescaledb_*` schema, and a bare `pg_*` name. |
| MySQL, MariaDB            | `information_schema`, `performance_schema`, `mysql`, `sys`.                                                           |
| ClickHouse                | `system`, `information_schema`.                                                                                       |
| Trino, InfluxDB           | `information_schema`, `system` (as a catalog or a schema).                                                            |
| A plugin's SQL (`ansi`)   | `information_schema`.                                                                                                 |
| MongoDB                   | `system.` collections.                                                                                                |
| The others                | Nothing: they have no system objects.                                                                                 |

The built-in SQL and MongoDB catalogs never list system objects, so there `showSystem` lets a
query read them and adds nothing to the schema.

How the objects of a query are known depends on the language (`scope/check.ts`). The check reads
the bound query, so a variable's value is already in it.

| Language | What is read                                                                                                                                               | How sure                                                                                                                                                |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Search   | Names written in full, from the text; patterns, aliases and data streams, resolved by the server.                                                          | Exact, on the server's own answer.                                                                                                                      |
| MongoDB  | The pipeline's collection and every `$lookup.from`, `$graphLookup.from` and `$unionWith`, at any depth (`query/mongodb-reads.ts`, shared with the binder). | Exact for collections, case included. A view reads what its definition says.                                                                            |
| Redis    | The key: every argument of `MGET` and `EXISTS`, the first argument of the other reads.                                                                     | Exact, case included.                                                                                                                                   |
| HTTP     | `METHOD /path`; a `{parameter}` in a listed name stands for any text.                                                                                      | Exact for the request sent, case included. A `{parameter}` also covers deeper paths, so the connector's allowed paths stay the limit.                   |
| PromQL   | Metric names: bare, quoted in braces, or `__name__="…"`.                                                                                                   | Exact for names, case included. A selector without a name, or with any other matcher on `__name__`, is refused on a connector that lists names.         |
| LogQL    | The one object of a Loki connector, `logs`.                                                                                                                | Exact, and all or nothing: stream labels are not objects.                                                                                               |
| SQL      | The names after `FROM`, `JOIN`, a comma of a `FROM` clause and `TABLE`, without the statement's own CTE names.                                             | Best effort. A view, a function, a synonym or the search path reaches a table the text never names. A role that cannot read the table is the guarantee. |

- **Search** (`scope/search-scope.ts`). `ConnectorInstance.resolveObjects` is optional in the kit;
  the search kinds implement it with `GET /_resolve/index/<expression>?expand_wildcards=open`,
  which answers the indices, the aliases with the indices behind them, and the data streams. A
  hidden name the query writes in full is refused. A hidden name a pattern reaches is excluded,
  appended as `-name`, so `*` on OpenSearch runs as `*,-.plugins-ml-config,-top_queries-…`. An
  alias is hidden by its own name, by a system index behind it, or by an index behind it that an
  `except` list names; an `only` list judges it by its own name. A pattern that reaches only
  hidden names, or more than 50 of them, is refused. The role needs to resolve index names
  (`view_index_metadata` on Elasticsearch, `indices:admin/resolve/index` on OpenSearch): without
  it every search fails with the server's refusal, on any connector that hides something, which
  is every new connector by default. The search always resolves, also for a name written in full,
  because the name can be an alias onto a hidden index. A kind without `resolveObjects` gets names checked and patterns
  refused. An index created between the resolution and the search, a few milliseconds later, is
  not excluded.
- **SQL** (`scope/sql-tokens.ts`, `sql-scan.ts`, `sql-tables.ts`, `sql-scope.ts`). The statement
  is read as tokens over the dialect's own lexer, so a name in a string or a comment is not a table
  and a quoted identifier is. A MySQL or MariaDB name may start with a digit or `$`
  (`2fa_secrets`); elsewhere a number ends where its digits do, so `1FROM t` still has its `FROM`.
  `TABLE name` is read wherever it starts a query: first, in parentheses, after `UNION`,
  `INTERSECT` or `EXCEPT`, and after a `WITH` list. A comma separates tables until a clause that
  holds commas starts (`GROUP BY`, `ORDER BY`, `LIMIT`, `WINDOW name AS`, `SETTINGS name =`), so an
  alias that spells a clause (`FROM orders format, salaries`, `AS settings`) ends nothing. An `except` name hides a table however its schema is written: `salaries`
  hides `public.salaries` and `hr.salaries`. An `only` name shows a table written as the schema
  lists it, and in PostgreSQL also with `public.` in front. The catalogue follows the same rule
  through `showsObject`: with `except: [salaries]` it leaves `hr.salaries` out too. A name a `WITH` clause defines is not
  a table inside that clause's scope. A function where a table goes is not a table; it is refused
  when it is a system one (`pg_ls_dir`, `system.query`). The functions that read a table named in
  text or by pattern are refused on a connector that hides anything: PostgreSQL's `query_to_xml`
  and `table_to_xml` family and `dblink`, ClickHouse's `merge`, `remote`, `remoteSecure`,
  `cluster`, `clusterAllReplicas`, `dictionary` and `loop`. A `U&"…"` identifier where a table
  goes is refused, since its name is written in escapes. The list is not a security boundary for
  SQL: it keeps the agent on the tables chosen for it.

### Access gate (`gate/`)

Everything the model receives from a connector passes through `gate/`. Its functions return
model-ready results and never throw.

| Access level          | `modelSchema` (describe)                          | `testQueryForModel` (test-run)                                                                                                                                                        |
| --------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 schema only         | entities, fields, types, descriptions             | `{ ok }`, or the safe error message                                                                                                                                                   |
| 2 schema and metadata | also row estimates, and distinct counts of fields | also the shape: fields, types, row counts, label names (not values)                                                                                                                   |
| 3 aggregates          | same                                              | also labels with values and per-field summaries: min, max, mean, spikes (> mean + 3σ), top 5 values, and with a time column, when: the time of the min and max, and the spike windows |
| 4 full access         | same                                              | also the rows, at most 500, and the source's own error text                                                                                                                           |

- A level 3 summary says when, never what each row was (`gate/summaries.ts`). With a time column,
  a number's summary gives the time its min and max were first reached (`minAt`, `maxAt`), and its
  spike windows (`spikeWindows`): consecutive points above mean + 3σ, in time order, merged into
  `{ from, to, peak }`, the five highest peaks.
- A reader with a time zone also gets a number's profile over the clock (`gate/time-profile.ts`),
  in its summary as `profile`. Only an answer's reads name a time zone, the one of the question: a
  thread's test run gets none.
  - `byHour`: each hour of the day, with the mean of that hour over the days and its lowest and
    highest day. An hour of one day is the mean of its points.
  - `peakHour`: which hour was the highest of its day, on how many days, the five most frequent.
    A day counts when it is whole and at least 12 of its hours have points. A flat day, where no
    hour is above another, has no highest hour and is not counted, and a series whose days are all
    flat has no `peakHour`.
  - `byWeekday`: each day of the week from Monday, with the mean of its days, the lowest and
    highest of them, and how many there were. A point belongs to the day the middle of its bucket
    falls on, so a daily bucket cut at midnight UTC keeps its day in another zone. A day counts
    when it is whole and at least half of its buckets have points.
  - A day is whole unless the series starts or ends inside it: the bucket before the first point,
    or after the last, would fall on the same day. A read of the last 14 days starts and ends in
    the middle of a day, and the mean of half a day is not that of the day. The same rule leaves
    out the hour a series of finer buckets starts or ends inside of.
  - A series of daily buckets has no cut day to find: its first and last buckets may hold a part of
    their day, which the points do not say.
  - The hours need buckets of an hour or less over three days or more; the weekdays need buckets
    of a day or less over two weeks or more. The bucket is the median gap between the times of the
    series. A shorter or coarser series has no profile, since one day says nothing of the next.
  - It follows the level rules of the summary it sits in: from level 3 only, never for a hidden
    field. A result with more than eight number columns beside a time, counted over all its
    frames, has none, to keep what the model reads small.
  - A result with several series in one frame, such as a count per country and hour, has none: its
    points share their times. A series with no row in an hour may be zero there or missing, so
    neither the sum nor the mean over the series is the measure. The instructions of an answer say
    to read the total without the group, or one group at a time.
- The objects a connector does not show are left out of the schema at every level
  (`showsObject` in `modelSchema`), so the catalog, `describe`, Ask and Explain never list them,
  and `sampleForModel` refuses their fields. A search entity is an index expression, so
  `sampleForModel` checks its names and narrows it with `narrowSearch`, as the executor does for a
  query: a pattern is sampled without the hidden indices it reaches, and one that reaches only
  hidden indices, or an alias onto one, is refused. Queries on them are refused by the query
  engine.
- Hidden fields (`entity.field`, or a bare `field`) are removed at every level: from the schema, and
  from results by column name and label name. Names compare without case, and a hidden object
  hides every field under it: a hidden `logs.user` hides `user.email`. Results do not say which
  entity a column came from, and entity names can hold dots, so a hidden `logs.user.email` removes
  the result columns `user.email` and `email` of every entity (`hiddenResultNames`).
- A column or label that holds a hidden field is removed whole (`isHiddenResultName`): with
  `logs.user.email` hidden, a `user` column goes, since a search document's array of objects or
  a MongoDB array keeps its objects in one column. A column whose last dotted part is a hidden
  name goes too, such as a joined `c.email`. In the schema, a field that holds a hidden one is
  left out of what the model gets and out of sampling (`isWithheldField`); the admin view marks it
  as holding a hidden field.
- A query that renames or aliases a hidden column gets past the name match: from level 3 its top
  values show, at level 4 its rows. A database role or view that cannot read the column is the
  hard guarantee; an integration test shows the limit.
- Levels 1 and 2 and hidden fields limit what the model is shown, not what it can infer. The
  filter reads result column names only, so a query may still filter on any column the database
  role can read. At level 2 the row count of `WHERE email LIKE 'j%'` answers a question about a
  hidden column, and at level 1 whether a query fails does too. Such probing takes one query per
  character. A database role or view that cannot read the column is the guarantee.
- Admin-written descriptions replace the source's.
- `gate/model-view.ts` is what the agent's data tools call: the connector list with what each level
  means, `describe` (cut to a scope, at most 60 entities), `sample`, `testQuery` and the shaping of
  saved panels' results. The gate declares what it needs from the connectors service
  (`ConnectorAccess`) and the bootstrap hands it over, so the gate never imports `connections/`.
- A table a panel's operations made carries the origin of each column: the queries its values
  come from, and whether its name is a value of the data. The gate (`gate/derived.ts`) cuts it
  into one part per connector and shapes each part at that connector's own level, with its hidden
  fields removed. A column computed from several connectors goes to the part of the strictest. A
  column whose name comes from data is renamed `column 1`, `column 2` below level 3, since its name
  is a value. A table from one connector reads as any result of it. The write report, chart roles,
  Ask's reads and Ask on a frozen run all read a derived table this way (`gate/panel-results.ts`).
- `sampleForModel` lists distinct values from level 2 only, never for a hidden field, and never
  when the field has more than the asked number of values (at most 50).
- `gate/leak.test.ts` feeds random marker values through levels 1 and 2 (rows, unusual numbers,
  labels, frame names, error texts) and checks none reaches the model. `gate/hidden-leak.test.ts`
  checks, from level 2 to 4, that no hidden column, nested field or label reaches it, whatever its
  case: flat, cased and qualified SQL columns, nested search and MongoDB fields, the arrays that
  hold them, and alert labels.

#### Access changes

An access change applies to new tool calls. Lowering a connector's level or hiding a field does
not rewrite threads: data already in a thread is re-sent with it, since every request carries the
conversation (compacted, see "Keeping requests small"). Rewriting the history would leave the
model's own earlier answers quoting what it no longer sees.

- Each run records the access it read each connector's data at: a `data-sourceAccess` part with
  the connector's id, its level and short SHA-256 fingerprints of its hidden fields, so the thread
  never holds their names. The run's model view (`agent/access-record.ts`) writes one per
  connector and access, whenever `describe`, `sample`, `testQuery`, a panel's test result or an
  alert's check or replay reads it. The part is stored with the answer and never sent.
- The catalog in each turn's instructions is not recorded. It is built at the connector's access
  of that turn, so the instructions never resend a value a change restricts. An earlier answer
  that quoted a value from the catalog, with no data tool call, is not tracked: its thread is
  neither counted nor flagged.
- A record is restricted when the connector's level is now lower, or a field is now hidden whose
  fingerprint the record lacks (`narrowsAccess` in `gate/source-access.ts`). A removed connector
  restricts nothing. Threads in the bin are not counted.
- Answers stored before runs recorded their access get a record when the server starts
  (`threads/legacy-access.ts`): one per connector that a data tool call's input names (`describe`,
  `sample_values`, `test_query`, `edit_dashboard`, `edit_alert`, `replay_alert`), at the access
  the connector has then. An answer that has a record is left alone, so a restart changes
  nothing.
- `POST /api/connectors/:connectorId/affected-threads` (admin) counts the threads holding a record
  that a proposed level and hidden fields would restrict, and saves nothing. The connector screen
  asks it before saving a lower level or a new hidden field. While it counts, Cancel drops the
  change. With threads to count, it shows the number and waits for Save anyway or Cancel. When
  the count fails, the resource route returns the reason instead of throwing, and the screen shows
  it with the same two buttons.
- `GET /api/threads` and `GET /api/threads/:id` mark a thread holding a restricted record
  (`restrictedData`). Each reads the records of the threads it returns only. The past threads
  drawer shows the mark as Restricted data, and the thread shows a notice above the composer:
  continuing the conversation resends that data to the model provider.

#### Hiding an object that dashboards read

Hiding an object applies at once: the next query on it is refused, in a draft and in a pinned
dashboard alike. So the connector screen counts who reads it before saving.

- `POST /api/connectors/:connectorId/object-usage` (admin) takes a `visibility` and saves nothing.
  It returns `threads`, the threads outside the bin whose latest dashboard version reads an object
  the visibility hides, and `pinned`, the pinned dashboards whose pinned version does.
- A spec reads a hidden object when validating it with the proposed scope finds an issue that the
  current scope does not (`countObjectUsage` in `dashboards/object-usage.ts`, over `checkQueries`),
  so the count is as sure as the refusal is for each query language. A search pattern is the one
  addition: it still runs, without the hidden index, so a spec also counts when a pattern of its
  index expression covers an object of the cached schema that the change hides.
- `connections.visibilityChange` builds the proposed scope and the list of cached objects the
  change hides (`connections/facts.ts`). `db/thread-specs.ts` reads the latest spec of each thread
  whose text names the connector.
- Alerts and reports are not counted. A thread that only holds results of the object is not
  counted either: the access records of "Access changes" hold no object names.
- The screen's section **What the connector shows** (`features/connectors/objects-section.tsx`)
  edits a draft and saves it with one button. It has the switch for system objects (for SQL,
  search and MongoDB kinds), the choice between All but these and Only these, a checklist of the
  cached schema's objects where a tick means shown, and the patterns and unknown names as chips
  with what each covers. Each mode keeps its own list while the draft is open. A checkbox is fixed
  while the switch or an entry that is not the object's own name decides for it: a pattern, or
  for a table a hidden name that covers it in every schema (`lockOf` in `shown-objects.ts`). The
  ticks come from the server's rule, `listShowsObject`, read with the `naming` of the schema
  view.
- Save asks the count first (`use-visibility-guard.ts`). With nothing counted it saves. Otherwise
  it shows the numbers and waits for Save anyway or Cancel, with the warning the access change
  uses (`ChangeWarning` in `access-warning.tsx`). A failed count shows its reason with the same
  two buttons.
- The schema panel strikes through an object the connector does not show and says "not shown".

Credentials are stored encrypted. A connector config holds everything else: URL, database,
TLS options, the access level, hidden columns, guardrails, and table and field descriptions.

## 8. Data model (SQLite)

```sql
-- settings: typed key/value, validated by Zod in settings/
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email_index BLOB NOT NULL UNIQUE,  -- keyed hash of the normalised email
  email_sealed BLOB NOT NULL, name_sealed BLOB NOT NULL,  -- AES-GCM sealed, bound to the user
  role TEXT NOT NULL CHECK (role IN ('viewer','analyst','editor','admin')),
  password_hash TEXT, pepper_id TEXT,  -- NULL until a password is set
  disabled_at INTEGER, last_sign_in_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);

CREATE TABLE sessions (
  id_hash BLOB PRIMARY KEY,          -- keyed hash of the id, which only the cookie holds
  public_id TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);

CREATE TABLE api_tokens (            -- a person's tokens for the MCP endpoint
  token_hash BLOB PRIMARY KEY,       -- keyed hash of the token, which is shown once
  public_id TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('viewer','analyst','editor','admin')),  -- no stronger than the owner's when made
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, last_used_at INTEGER);

CREATE TABLE mcp_calls (             -- what tokens did: one row per tool call, kept 90 days
  id TEXT PRIMARY KEY, at INTEGER NOT NULL,
  token_id TEXT NOT NULL, token_name TEXT NOT NULL,  -- no foreign key: a row outlives its token
  user_id TEXT NOT NULL, role TEXT NOT NULL,          -- the owner, and the role the call acted with
  tool TEXT NOT NULL, arguments TEXT NOT NULL,        -- as the caller sent them, cut at 2,000 characters
  outcome TEXT NOT NULL CHECK (outcome IN ('ok','refused','failed')),
  duration_ms INTEGER NOT NULL, address TEXT NOT NULL);

CREATE TABLE password_links (
  token_hash BLOB PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('invite','reset')), expires_at INTEGER NOT NULL,
  created_by TEXT NOT NULL, created_at INTEGER NOT NULL);

CREATE TABLE provisioned (           -- what the configuration file manages
  kind TEXT NOT NULL, name TEXT NOT NULL,  -- a user's name is the keyed hash of their email
  path TEXT NOT NULL,                -- the file that declares it
  fingerprint BLOB NOT NULL,         -- keyed hash of what was last applied
  editable TEXT NOT NULL DEFAULT '[]', applied_at INTEGER NOT NULL,
  PRIMARY KEY (kind, name));

CREATE TABLE identities (            -- accounts at sign-in providers
  provider_id TEXT NOT NULL,
  subject_index BLOB NOT NULL,       -- keyed hash of the provider's id of the person
  subject_sealed BLOB NOT NULL,      -- AES-GCM sealed, bound to the provider
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL, last_used_at INTEGER,
  PRIMARY KEY (provider_id, subject_index));

CREATE TABLE connectors (
  id TEXT PRIMARY KEY, name TEXT UNIQUE NOT NULL, kind TEXT NOT NULL,
  config TEXT NOT NULL,             -- JSON, non-secret
  secret BLOB NOT NULL,             -- AES-GCM sealed, bound to the connector id
  access_level INTEGER NOT NULL DEFAULT 2 CHECK (access_level BETWEEN 1 AND 4),
  hidden_fields TEXT NOT NULL DEFAULT '[]',
  visibility TEXT NOT NULL DEFAULT '{}', -- JSON: showSystem, mode (except or only), names
  bucket_scripts INTEGER NOT NULL DEFAULT 0, -- 1 when a search may hold a bucket script
  guardrails TEXT NOT NULL,         -- JSON: timeoutMs, maxRows, maxRangeDays, statements
  descriptions TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);

CREATE TABLE schema_cache (connector_id TEXT PRIMARY KEY REFERENCES connectors(id) ON DELETE CASCADE,
  snapshot TEXT NOT NULL, read_at INTEGER NOT NULL);

CREATE TABLE threads (
  id TEXT PRIMARY KEY, title TEXT, state TEXT NOT NULL DEFAULT 'idle',
  kind TEXT NOT NULL DEFAULT 'dashboard' CHECK (kind IN ('dashboard','alert','report','definition')),  -- fixed at start
  seed TEXT,                        -- JSON: the panel an alert thread starts from
  dashboard_id TEXT,                -- the dashboard this thread authors
  provider_id TEXT,                 -- the model provider; NULL or a removed one means the default
  deleted_at INTEGER, deleted_by TEXT,   -- in the bin since, and who put it there
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);

CREATE TABLE messages (
  id TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  role TEXT NOT NULL, parts TEXT NOT NULL,   -- AI SDK UI message parts, JSON
  actor TEXT, created_at INTEGER NOT NULL);

CREATE TABLE plans (
  id TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  body TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected','superseded')),
  decided_by TEXT, created_at INTEGER NOT NULL, decided_at INTEGER);

CREATE TABLE dashboards (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT, tags TEXT NOT NULL DEFAULT '[]',
  parent_dashboard_id TEXT,          -- no FK: parent may be purged
  parent_version INTEGER,
  pinned_version_id TEXT,
  deleted_at INTEGER,                -- bin
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);

CREATE TABLE dashboard_versions (
  id TEXT PRIMARY KEY, dashboard_id TEXT NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,
  version INTEGER NOT NULL, spec TEXT NOT NULL, change_summary TEXT,
  pinned_at INTEGER, actor TEXT, created_at INTEGER NOT NULL,
  UNIQUE (dashboard_id, version));

-- every version is immutable, whatever the application code does (as recreated by 0003)
CREATE TRIGGER versions_are_immutable
BEFORE UPDATE OF id, dashboard_id, version, spec, change_summary, actor, created_at
ON dashboard_versions
BEGIN SELECT RAISE(ABORT, 'dashboard versions are immutable'); END;

-- pinned_at is the time a version was first pinned, set once
CREATE TRIGGER first_pin_is_kept
BEFORE UPDATE OF pinned_at ON dashboard_versions
WHEN OLD.pinned_at IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'a version keeps the time it was first pinned'); END;

-- the library index: filled from the view library_documents by triggers on dashboards
CREATE VIRTUAL TABLE library_fts USING fts5(
  dashboard_id UNINDEXED, panel_id UNINDEXED, title, description, tags, queries, context,
  tokenize = 'porter unicode61');

CREATE TABLE audit_log (
  id TEXT PRIMARY KEY, at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL,
  target TEXT, detail TEXT);

-- a version frozen with its panels' runs; deleted when revoked, expired or its dashboard goes
CREATE TABLE snapshots (
  id TEXT PRIMARY KEY,               -- 128 random bits, URL-safe base64: the link
  dashboard_id TEXT NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,
  version INTEGER NOT NULL, title TEXT NOT NULL,
  time_from INTEGER NOT NULL, time_to INTEGER NOT NULL,  -- the absolute range the panels ran over
  variables TEXT NOT NULL, hidden_markers TEXT NOT NULL,  -- JSON
  spec TEXT NOT NULL, panels TEXT NOT NULL,  -- JSON: the spec, and each panel's run by panel id
  bytes INTEGER NOT NULL, taken_by TEXT NOT NULL, taken_at INTEGER NOT NULL,
  expires_at INTEGER);               -- NULL: until revoked

-- a question about a pinned dashboard, stored once with its outcome; goes with its dashboard
CREATE TABLE dashboard_questions (
  id TEXT PRIMARY KEY,
  dashboard_id TEXT NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  parent_id TEXT REFERENCES dashboard_questions(id) ON DELETE CASCADE,  -- a follow-up's question
  root_id TEXT NOT NULL,             -- the conversation's first question; its own id for a first one
  time_from INTEGER NOT NULL, time_to INTEGER NOT NULL, time_zone TEXT NOT NULL,  -- as shown
  time_chosen TEXT NOT NULL,         -- JSON: the range as chosen
  variables TEXT NOT NULL, hidden_markers TEXT NOT NULL,  -- JSON
  explain_only INTEGER NOT NULL,     -- 1: no source showed numbers
  asked_by TEXT NOT NULL, asked_at INTEGER NOT NULL, question TEXT NOT NULL,
  answer TEXT, failure TEXT,         -- one of the two
  citations TEXT NOT NULL, evidence TEXT NOT NULL, usage TEXT NOT NULL,  -- JSON
  tokens INTEGER NOT NULL);

-- a conversation in the bin, by its first question; goes with that question
CREATE TABLE conversation_bin (
  conversation_id TEXT PRIMARY KEY REFERENCES dashboard_questions(id) ON DELETE CASCADE,
  binned_by TEXT NOT NULL, binned_at INTEGER NOT NULL);

-- an explanation of a panel of a version, from the spec and the schema only; never rewritten
CREATE TABLE panel_explanations (
  id TEXT PRIMARY KEY,
  dashboard_id TEXT NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,
  version INTEGER NOT NULL, panel_id TEXT NOT NULL,
  explained_by TEXT NOT NULL, explained_at INTEGER NOT NULL, text TEXT NOT NULL,
  usage TEXT NOT NULL, tokens INTEGER NOT NULL);  -- JSON: tokens by model; and their sum

-- "already answered": filled by triggers on dashboard_questions
CREATE VIRTUAL TABLE question_fts USING fts5(
  question_id UNINDEXED, dashboard_id UNINDEXED, question, answer, tokenize = 'porter unicode61');

-- a notification channel: the target and signing secret sealed, a masked form for the settings
CREATE TABLE notification_channels (
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, kind TEXT NOT NULL,  -- the code checks the kind
  target_hint TEXT NOT NULL, mentions TEXT NOT NULL DEFAULT '[]', signed INTEGER NOT NULL,
  secret BLOB NOT NULL,              -- AES-GCM sealed JSON {target, signingSecret}, bound to the id
  created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  last_sent_at INTEGER, last_error_at INTEGER, last_error TEXT, last_error_status INTEGER);

-- one message sent to a channel, after its retries; the purge job keeps 30 days, 200 per channel
CREATE TABLE notification_sends (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES notification_channels(id) ON DELETE CASCADE,
  event TEXT NOT NULL,               -- 'alert.firing' | 'alert.resolved' | 'alert.test'
                                     -- | 'alert.error' | 'alert.recovered'
                                     -- | 'report.ready' | 'report.failed'
  alert_id TEXT NOT NULL,            -- '' for a report's message
  report_id TEXT,                    -- the report, for a report's message
  series_key TEXT NOT NULL, at INTEGER NOT NULL,  -- a report's run as its series key
  ok INTEGER NOT NULL, http_status INTEGER, attempts INTEGER NOT NULL, error TEXT);

-- the usage ledger: no foreign keys, it outlives the threads and dashboards it names
CREATE TABLE usage_events (
  id TEXT PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL,   -- 'model' | 'pinned_view' | 'snapshot_view'
  thread_id TEXT, dashboard_id TEXT, user_id TEXT, provider TEXT, model TEXT, job TEXT,
  vendor TEXT,                   -- who the step reached, such as 'gemini'; NULL for views and older steps
  feature TEXT,                  -- 'building' | 'alert' | 'report' | 'question' | 'explanation' | 'definition'; NULL for views
  input INTEGER, cached_input INTEGER, cache_write INTEGER, output INTEGER,
  cost_micros INTEGER);                        -- list price when recorded; NULL when unknown

-- an alert; evaluated while it has an active version and is not deactivated
CREATE TABLE alerts (
  id TEXT PRIMARY KEY, title TEXT NOT NULL,
  thread_id TEXT REFERENCES threads(id) ON DELETE SET NULL,  -- the conversation that made it
  active_version INTEGER, deactivated_at INTEGER,
  muted_at INTEGER, muted_by TEXT, muted_until INTEGER,  -- muted_until NULL: until unmuted
  evaluated_at INTEGER, created_by TEXT NOT NULL, created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  failed_checks INTEGER NOT NULL DEFAULT 0,      -- evaluations in a row whose query failed
  check_error_since INTEGER,                     -- in error since; NULL while it can be checked
  check_error_notified INTEGER NOT NULL DEFAULT 0,  -- 1: announced alert.error, not recovery
  FOREIGN KEY (id, active_version) REFERENCES alert_versions(alert_id, version));

-- every version is immutable (trigger); activated_at is set once, at the first activation
CREATE TABLE alert_versions (
  alert_id TEXT NOT NULL REFERENCES alerts(id) ON DELETE CASCADE, version INTEGER NOT NULL,
  spec TEXT NOT NULL, note TEXT, created_by TEXT NOT NULL, created_at INTEGER NOT NULL,
  activated_at INTEGER, PRIMARY KEY (alert_id, version));

-- each series as the last evaluation left it; the empty key is the alert as a whole
CREATE TABLE alert_series (
  alert_id TEXT NOT NULL REFERENCES alerts(id) ON DELETE CASCADE, series_key TEXT NOT NULL,
  labels TEXT NOT NULL,              -- JSON
  state TEXT NOT NULL CHECK (state IN ('ok','pending','firing','no_data','error')),
  since INTEGER NOT NULL, value REAL, last_seen_at INTEGER NOT NULL, evaluated_at INTEGER NOT NULL,
  notified_at INTEGER, announced INTEGER NOT NULL DEFAULT 0,  -- 1: announced firing, not resolving
  PRIMARY KEY (alert_id, series_key));

-- "What happened": each change of state, kept 90 days by the purge job
CREATE TABLE alert_events (
  id TEXT PRIMARY KEY, alert_id TEXT NOT NULL REFERENCES alerts(id) ON DELETE CASCADE,
  version INTEGER NOT NULL, series_key TEXT NOT NULL, labels TEXT NOT NULL,
  from_state TEXT NOT NULL, to_state TEXT NOT NULL, at INTEGER NOT NULL, value REAL,
  message TEXT,                      -- why the query failed, for a change to 'error'
  notified INTEGER NOT NULL DEFAULT 0,
  quiet INTEGER NOT NULL DEFAULT 0); -- 1: quiet hours held back the message it would have sent

-- "What happened" too: the alert went into error, or can be checked again; kept 90 days
CREATE TABLE alert_check_events (
  id TEXT PRIMARY KEY, alert_id TEXT NOT NULL REFERENCES alerts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('error','recovered')), at INTEGER NOT NULL,
  reason TEXT,                       -- why the query failed, for 'error'
  notified INTEGER NOT NULL DEFAULT 0,
  quiet INTEGER NOT NULL DEFAULT 0); -- 1: quiet hours held back the message it would have sent

-- an alert shown on a dashboard panel, by panel id: it follows the panel across versions
CREATE TABLE alert_links (
  alert_id TEXT NOT NULL REFERENCES alerts(id) ON DELETE CASCADE,
  dashboard_id TEXT NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,
  panel_id TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL,
  how TEXT NOT NULL CHECK (how IN ('from_panel','agent','by_hand','query_match')),
  PRIMARY KEY (alert_id, dashboard_id, panel_id));

-- a suggested panel an editor dismissed: not suggested again
CREATE TABLE alert_link_dismissals (
  alert_id TEXT NOT NULL REFERENCES alerts(id) ON DELETE CASCADE,
  dashboard_id TEXT NOT NULL REFERENCES dashboards(id) ON DELETE CASCADE,
  panel_id TEXT NOT NULL, dismissed_by TEXT NOT NULL, dismissed_at INTEGER NOT NULL,
  PRIMARY KEY (alert_id, dashboard_id, panel_id));

-- a report; on the schedule while it has an active version and is not deactivated
CREATE TABLE reports (
  id TEXT PRIMARY KEY, title TEXT NOT NULL,
  thread_id TEXT REFERENCES threads(id) ON DELETE SET NULL,  -- the conversation that made it
  active_version INTEGER, deactivated_at INTEGER,
  next_run_at INTEGER,               -- when the active version runs next; NULL while not active
  created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  FOREIGN KEY (id, active_version) REFERENCES report_versions(report_id, version));

-- every version is immutable (trigger); activated_at is set once, at the first activation
CREATE TABLE report_versions (
  report_id TEXT NOT NULL REFERENCES reports(id) ON DELETE CASCADE, version INTEGER NOT NULL,
  spec TEXT NOT NULL, note TEXT, created_by TEXT NOT NULL, created_at INTEGER NOT NULL,
  activated_at INTEGER, PRIMARY KEY (report_id, version));

-- a run: frozen once finished (trigger), but for recording its message once
CREATE TABLE report_runs (
  id TEXT PRIMARY KEY, report_id TEXT NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  version INTEGER NOT NULL, kind TEXT NOT NULL,   -- 'schedule' | 'manual'
  scheduled_at INTEGER,              -- the schedule's time; one run per report and time (unique)
  period_from INTEGER NOT NULL, period_to INTEGER NOT NULL,  -- both ends included
  compare_from INTEGER, compare_to INTEGER,       -- NULL without a comparison
  status TEXT NOT NULL,              -- 'running' | 'ok' | 'failed'
  attempts INTEGER NOT NULL DEFAULT 0, retry_at INTEGER, error TEXT,
  variables TEXT NOT NULL, panels TEXT, comparison TEXT,  -- JSON: each panel's run by panel id
  headlines TEXT NOT NULL DEFAULT '[]', bytes INTEGER NOT NULL DEFAULT 0,
  notify INTEGER NOT NULL, started_by TEXT,       -- started_by NULL: the schedule
  created_at INTEGER NOT NULL, ran_at INTEGER, sent_at INTEGER, delivery TEXT,
  FOREIGN KEY (report_id, version) REFERENCES report_versions(report_id, version));

-- a question about a run, stored once with its outcome; it goes with its run
CREATE TABLE report_questions (
  id TEXT PRIMARY KEY, report_id TEXT NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL REFERENCES report_runs(id) ON DELETE CASCADE,
  parent_id TEXT REFERENCES report_questions(id) ON DELETE CASCADE, root_id TEXT NOT NULL,
  time_zone TEXT NOT NULL, explain_only INTEGER NOT NULL, asked_by TEXT NOT NULL,
  asked_at INTEGER NOT NULL, question TEXT NOT NULL, answer TEXT, failure TEXT,
  citations TEXT NOT NULL, evidence TEXT NOT NULL, follow_ups TEXT NOT NULL DEFAULT '[]',
  usage TEXT NOT NULL, tokens INTEGER NOT NULL);
-- report_question_fts (FTS5: question_id, run_id, question, answer), kept by triggers
CREATE TABLE report_conversation_bin (
  conversation_id TEXT PRIMARY KEY REFERENCES report_questions(id) ON DELETE CASCADE,
  binned_by TEXT NOT NULL, binned_at INTEGER NOT NULL);

-- the latest run each person opened of each report
CREATE TABLE report_seen (
  user_id TEXT NOT NULL, report_id TEXT NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL, seen_at INTEGER NOT NULL, PRIMARY KEY (user_id, report_id));
```

The usage ledger (`usage/usage.ts`) records every model step, with its provider's name, its vendor,
model, job, feature, tokens and list-price cost at that moment, and every read of a pinned version and every opening
of a snapshot, which spend no tokens. A model step also records who it ran for: the owner of its thread at that moment, kept
after the thread is purged; tagging at pin time names no one; an answer about a dashboard names who asked, and the dashboard.
The feature says what a step served, set where the step runs; the job says which model setting
ran it, so the two are separate axes:

- `building`: building dashboards, every step of a thread's run (plan, build, repair) and the tags
  at pin time.
- `alert`: building alerts, every step of an alert thread's run.
- `question`: a question about a pinned dashboard (the answering service's `ask` mode).
- `explanation`: a panel's explanation (its `explain` mode).

The vendor says who a step's requests reached, since a provider's name is free text and may name
someone else. It comes from the provider's base URL when its host is known, else from its kind
(`vendorOf` in `@quanthea/shared`):

| Base URL host                       | Vendor            |
| ----------------------------------- | ----------------- |
| `api.anthropic.com`                 | Anthropic         |
| `api.openai.com`                    | OpenAI            |
| `api.mistral.ai`                    | Mistral           |
| `generativelanguage.googleapis.com` | Gemini            |
| `openrouter.ai`                     | OpenRouter        |
| `api.groq.com`                      | Groq              |
| `api.deepseek.com`                  | DeepSeek          |
| `api.together.xyz`                  | Together          |
| any host on port `11434`            | Ollama            |
| anything else                       | the kind's vendor |

The kind's vendor is Anthropic, OpenAI, Mistral, or "OpenAI compatible" for a gateway such as
LiteLLM or vLLM, which no URL gives away. Steps recorded before the ledger kept the vendor have
none, and show their provider's name instead.

The connection and capability tests in Settings → Model record nothing.
Deleting a thread keeps its history. `GET /api/settings/usage?days=` returns it by hour, provider,
vendor, model, feature and user (`feature` is `null` for views), with each user's name and role, and the browser adds the hours up into its own days.
Settings → Usage draws tokens and cost per day stacked by model (the five costliest, then
`Other`) or, with `?by=feature`, by feature (every feature, always in the same order, so each
keeps its colour). It lists the features by their plain names (Building dashboards, Building
alerts, Building reports, Questions about dashboards, Panel explanations), the models with the vendor they reached
(and the provider's name under it when the two differ) and, ten a page, the people who spent the most.

Migrations are plain numbered `.sql` files in `db/migrations/`. A file never changes once it is on
`main`, since a nightly image may have run it: every schema change adds a new file, and a release
can bring several. Each file upgrades a database of the files before it and keeps its data
working. Up to v1.1.1 the rule was one file per release, edited in place until the release, which
is why the early files each hold several changes. `db/migration-history.test.ts` checks that every
file on `origin/main` is the same at HEAD, and that no commit on `main` since the rule changes,
deletes or renames one. `0001-schema.sql` is the schema of v0.2.0;
`0002-snapshots-questions-analyst.sql` adds the snapshots, the analyst role, the questions about
dashboards with their conversations, full-text index and bin, the explanations of panels, and the
ledger's `snapshot_view` kind, `feature` (every earlier model step built dashboards) and `vendor`
(NULL for earlier steps: their `provider` holds a name, which names no vendor reliably), and the
notification channels with their log.
The same file adds the alerts, their versions, the state of their series and their changes of
state, in a section of their own. A last section adds what a thread makes (`kind`) and the panel an alert
thread starts from (`seed`), and the ledger's `alert` feature. Another adds the links
between alerts and panels and the dismissed suggestions. Another adds the reports, their
versions and their runs; the report events and `report_id` of the notification log are in its
`notification_sends`. The last one adds the questions about runs, their index and their bin, and
the runs each person has opened (`report_seen`). `0002` shipped in v0.3.0.
`0003-version-trigger-and-layouts.sql` recreates the dashboard versions' trigger so that it covers
every column but `pinned_at`, as the alert and report versions' triggers do, and adds the layouts
of dashboard versions (`dashboard_layouts`), whose revisions a trigger keeps from being rewritten.
`0003` shipped in v0.4.0. `0004-quiet-hours-and-connector-visibility.sql` adds `quiet` to the
changes of state and to the check events of alerts: whether quiet hours held back the message.
It also adds the connectors' `visibility`. A connector of an earlier release gets
`{"showSystem":true}`, which shows everything as before, so its stored dashboards, alerts and
reports keep running and its searches resolve nothing. A connector made later gets `{}`, which
hides system objects. A connector declared in the configuration file takes the file's
`visibility` at the next start, and the default there hides system objects. It adds the
connectors' `bucket_scripts`, 0 for every connector: no search holds a script of its own until an
admin allows it. It adds
the layouts of report versions (`report_layouts`), shaped as `dashboard_layouts` is, with the
same trigger. `0004` shipped in v1.0.0. `0005-definitions.sql` adds the versions of definitions
(`definition_versions`: the definition as JSON, whether the version deletes it, its origin `ui` or
`file`, who and when), which triggers keep from being rewritten or removed. A definition saved
again after it was deleted is new: it starts from no version, and its number follows the
deleted one. v1.1.0 shipped these
at the end of its `0004` by mistake, so every statement of `0005` is `IF NOT EXISTS`: a database
that ran that file is left as it is. `0006-definition-threads.sql` rebuilds `threads` and
`usage_events`, since SQLite changes a CHECK only by building the table again: a thread may make
definitions, and the ledger counts their steps as the `definition` feature.
A test reads the migrations of every release from its git tag. A file a release shipped must be
unchanged at HEAD, and a database migrated by each release's own files must upgrade to the schema
a new install gets, with SQLite's integrity and foreign key checks clean. The test names the few
exceptions with their reason: v0.0.0, which came before the squashed schema, and the `0004` of
v1.1.0. CI checks out the whole history so the tags are there.
At startup each pending file runs in its own transaction, together with its row in the
`migrations` table (`name`, `applied_at`), so a failing file leaves the schema as it was.
Migrations run with foreign keys off, so a file can rebuild a table others refer to (SQLite
changes a CHECK only that way, following its documented 12-step procedure) without the cascades
deleting their rows. Before each commit `PRAGMA foreign_key_check` must find no broken reference,
or the file rolls back; foreign keys are turned back on after the last file.
Timestamps (`at`, `*_at`) are Unix epoch milliseconds. SQLite runs with `journal_mode=WAL`,
`foreign_keys=ON` and `busy_timeout=5000`. IDs are ULIDs, so they sort by time.
The database file, its write-ahead log and its shared memory have mode 0600, whatever the umask
(`db/database.ts`, `db/private-file.ts`). A file whose mode the server cannot change, such as one
another user owns after a change of runtime user, is left as it is with a warning, and the server
starts. A data directory created by the server has mode 0700, and the server warns at startup when
an existing one lets its group or others in.

## 9. HTTP API

All endpoints are under `/api` and declared in `packages/shared/src/api/`. The table is
indicative; the contract files are the source of truth.

| Method + path                                                                                     | Purpose                                      | Min role |
| ------------------------------------------------------------------------------------------------- | -------------------------------------------- | -------- |
| `GET /health`                                                                                     | liveness + version                           | public   |
| `GET /me`                                                                                         | principal, role, auth mode                   | public   |
| `POST /auth/sign-in`, `/auth/set-password`, `/auth/sign-out`                                      | sessions and passwords                       | public   |
| `POST /auth/change-password`                                                                      | change one's own password                    | viewer   |
| `POST /auth/setup` (the default admin only)                                                       | choose their own email and password          | public   |
| `POST /auth/sign-out-everywhere`                                                                  | end all one's sessions                       | viewer   |
| `GET /auth/options`                                                                               | providers that are on, password sign-in      | public   |
| `GET /auth/providers/:id/start`, `/callback` (full-page redirects)                                | sign in, link or test a provider             | public   |
| `GET /auth/identities`, `DELETE /auth/identities/:providerId`                                     | one's linked providers                       | viewer   |
| `GET /settings/identity-providers`, `PUT/DELETE /settings/identity-providers/:id`                 | sign-in providers                            | admin    |
| `POST /settings/identity-providers/:id/enabled`, `PUT /settings/password-sign-in`                 | turn a provider or passwords on or off       | admin    |
| `GET/POST /users`, `PATCH /users/:id`, `POST /users/:id/reset-link`, `DELETE /users/:id/sessions` | users                                        | admin    |
| `GET/POST /tokens`, `DELETE /tokens/:id`                                                          | one's own MCP tokens                         | viewer   |
| `DELETE /users/:id/tokens`                                                                        | revoke every token of a user                 | admin    |
| `DELETE /settings/api-access/tokens`                                                              | revoke every token of everyone               | admin    |
| `GET /settings/api-access/activity`                                                               | the latest 200 MCP tool calls                | admin    |
| `GET/PUT /settings/api-access`                                                                    | the MCP endpoint, on or off, and its tokens  | admin    |
| `POST /mcp` (an MCP token only; JSON-RPC)                                                         | the MCP endpoint, read-only tools            | viewer   |
| `GET /threads` (each marked `pinned`), `POST /threads`, `GET /threads/:id`, `DELETE /threads/:id` | threads; delete moves to the bin             | editor   |
| `POST /threads/drafts/bin`                                                                        | the caller's drafts to the bin, a count      | editor   |
| `POST /threads` with `kind: 'alert'` and a `seed` (a dashboard, version and panel)                | an alert thread, from a panel                | editor   |
| `POST /threads/:id/chat`                                                                          | streamed agent run                           | editor   |
| `POST /threads/:id/plans/:planId/approve` · `/reject`                                             | plan decisions                               | editor   |
| `POST /threads/:id/start-from` (a pinned dashboard)                                               | draft from a copy, no model                  | editor   |
| `POST /threads/:id/restore` (a version)                                                           | Undo                                         | editor   |
| `POST /threads/:id/dashboard-draft/panels/:panelId[/test]` (the panel; owner, admin)              | a hand edit of a panel, or its test run      | editor   |
| `GET /dashboards` (search: `q`, `tags`, `connectors`)                                             | library                                      | viewer   |
| `POST /dashboards` (a spec, becomes draft v1)                                                     | create from a spec                           | editor   |
| `GET /dashboards/:id` (with its thread's id), `GET /dashboards/:id/versions/:v` (drafts: editor)  | spec                                         | viewer   |
| `POST /dashboards/:id/pin`, `POST /dashboards/:id/unpin`                                          | choose the version shown, or none            | editor   |
| `GET`, `POST /dashboards/:id/versions/:v/layouts`, `POST …/layouts/:r/restore` (owner, admin)     | arrange the version shown                    | editor   |
| `POST /dashboards/:id/threads` (`copy` a version, or `edit` one without a thread)                 | new thread on a dashboard                    | editor   |
| `GET /bin`, `POST /bin/:threadId/restore`                                                         | the thread bin                               | editor   |
| `DELETE /bin/:threadId`, `DELETE /bin`                                                            | delete threads and their dashboards for good | admin    |
| `DELETE /dashboards/:id/conversations/:conversationId`                                            | move a conversation to the bin               | analyst  |
| `GET /bin/conversations`, `POST /bin/conversations/:conversationId/restore`                       | the bin's conversations                      | analyst  |
| `DELETE /bin/conversations/:conversationId`                                                       | delete a conversation for good               | admin    |
| `POST /panels/run`, `POST /variables/options`                                                     | run one saved panel, options                 | viewer   |
| `POST /dashboards/:id/questions` (streams the answer)                                             | ask about a pinned version, as shown         | analyst  |
| `GET /dashboards/:id/questions`, `GET /dashboards/:id/questions/:questionId`                      | a dashboard's questions and answers          | viewer   |
| `GET /dashboards/:id/similar-questions?q=`                                                        | earlier answered questions sharing words     | viewer   |
| `GET /dashboards/:id/versions/:v/sources`                                                         | a version's connectors and access levels     | viewer   |
| `GET /dashboards/:id/versions/:v/panels/:panelId/explanation`                                     | the explanation a panel shows                | viewer   |
| `POST /dashboards/:id/versions/:v/panels/:panelId/explanation` (streams it)                       | explain a panel of a pinned version          | analyst  |
| `POST /snapshots` (a version as shown, and a lifetime)                                            | take a snapshot: the server runs the panels  | editor   |
| `GET /snapshots/:snapshotId`                                                                      | open a live snapshot, no query               | viewer   |
| `GET /dashboards/:id/snapshots`, `DELETE /snapshots/:snapshotId`                                  | a dashboard's live snapshots, revoke one     | editor   |
| `GET /snapshots` (search: `q`, `filter`, `timeZone`, `offset`, `limit`)                           | the live snapshots the caller may see        | viewer   |
| `GET /connector-kinds` (with the JSON Schemas of their forms)                                     | connector kinds                              | admin    |
| `GET/POST /connectors`, `GET/PATCH/DELETE /connectors/:connectorId`                               | connectors                                   | admin    |
| `POST /connectors/:connectorId/test`, `GET/POST /connectors/:connectorId/schema`                  | connection test, schema                      | admin    |
| `POST /connectors/:connectorId/affected-threads` (a level and hidden fields, saves nothing)       | threads an access change restricts, a count  | admin    |
| `POST /connectors/:connectorId/object-usage` (a visibility, saves nothing)                        | threads and pinned dashboards it hides from  | admin    |
| `GET/PUT /settings/:section`                                                                      | model, auth, retention, limits               | admin    |
| `POST /settings/model/test`                                                                       | gateway capability test                      | admin    |
| `GET /settings/usage?days=`                                                                       | usage by hour, model, feature and user       | admin    |
| `GET /settings/server`                                                                            | system settings and key sources, read-only   | admin    |
| `GET /settings/managed`                                                                           | settings sections the config file manages    | admin    |
| `GET /model-providers`                                                                            | the providers a thread may use, without keys | editor   |
| `GET/PUT /settings/queries`                                                                       | builders on or off, saved queries            | admin    |
| `GET /queries`                                                                                    | the queries a thread may use                 | editor   |
| `GET /definitions`, `GET /definitions/:definitionId/history`                                      | definitions of business terms, versions      | viewer   |
| `POST /definitions`, `POST /definitions/:definitionId/delete`                                     | save or delete a definition, test-run bodies | editor   |
| `GET /settings/queries/guide`, `POST /settings/queries/preview`                                   | how builders work, a test run of a query     | admin    |
| `GET/PUT /settings/charts`                                                                        | chart recipes on or off                      | admin    |
| `GET/PUT /settings/external-hosts`                                                                | where links go, the hosts images load from   | admin    |
| `GET /external-hosts`                                                                             | the same, for drawing links and images       | viewer   |
| `GET/POST /settings/notification-channels`, `PATCH/DELETE /settings/notification-channels/:id`    | notification channels, targets masked        | admin    |
| `POST /settings/notification-channels/:id/test`, `GET …/:id/sends`                                | send a test, a channel's recent sends        | admin    |
| `GET /notification-channels`                                                                      | channels by id, name and kind, to pick from  | editor   |
| `POST /notification-channels/preview`                                                             | what each kind would send for a template     | editor   |
| `GET /alerts`, `GET /alerts/:id` (versions ever active, series, first pages; drafts: Ownership)   | alerts and their state                       | viewer   |
| `GET /alerts/:id/timeline`, `GET /alerts/:id/sends` (`before`, a cursor; `limit`, at most 50)     | a page of what happened, or of its messages  | viewer   |
| `POST /alerts/:id/mute` (an end at most 7 days ahead; no end: editor), `POST /alerts/:id/unmute`  | stop or resume notifications                 | analyst  |
| `POST /alerts/:id/activate` (a version), `POST /alerts/:id/deactivate` (owner, admin)             | choose the version evaluated, or stop        | editor   |
| `POST /alerts/replay` (a spec)                                                                    | how a draft would have fired over a window   | editor   |
| `POST /alerts/:id/versions/:v/replay` (others than the owner and admins: a version ever active)   | how a version fired over a past window       | viewer   |
| `POST /alerts/:id/versions/:v/test` (a series to fill the values with; owner, admin)              | send the version's message as `alert.test`   | editor   |
| `POST /threads/:id/alert-draft` (the whole spec)                                                  | a hand edit: a new draft version and a card  | editor   |
| `POST /alerts/:id/versions` (the active version it starts from, the whole spec; owner, admin)     | changes from the alert page, activated       | editor   |
| `GET /alerts/:id/links` (suggestions and dismissals: editors only)                                | the panels an alert is shown on              | viewer   |
| `POST /alerts/:id/links`, `DELETE /alerts/:id/links/:dashboardId/:panelId`                        | link an alert to a panel, or unlink it       | editor   |
| `POST /alerts/:id/link-dismissals`                                                                | dismiss a suggested panel                    | editor   |
| `GET /alert-link-targets`                                                                         | pinned dashboards and panels, to link one    | editor   |
| `GET /dashboards/:id/alerts?from=&to=` (suggestions: editors only)                                | the alerts on its panels, firing periods     | viewer   |
| `GET/PUT /settings/alerts`                                                                        | the alert cap, and errors notify or not      | admin    |
| `GET /reports`, `GET /reports/:id` (versions ever active; drafts: see Ownership)                  | reports, their latest run and next run       | viewer   |
| `GET /reports/:id/runs?before=&limit=`, `GET /reports/:id/runs/:runId` (frozen, with neighbours)  | a report's runs, one run's results           | viewer   |
| `POST /reports/:id/activate` (a version), `POST /reports/:id/deactivate` (owner, admin)           | put a version on the schedule, or stop       | editor   |
| `POST /reports/:id/runs/:runId/redraw` (`interval`, of the closed list)                           | a run's charts at another interval, unstored | viewer   |
| `POST /reports/:id/run` (`send`; owner, admin), `POST /reports/preview` (a spec)                  | run now, preview over the latest period      | editor   |
| `POST /reports/:id/versions/:v/test` (owner, admin)                                               | send a version's message as a test           | editor   |
| `GET`, `POST /reports/:id/versions/:v/layouts`, `POST …/layouts/:r/restore` (owner, admin)        | arrange the active version                   | editor   |
| `POST /threads/:id/report-draft` (the whole spec)                                                 | a hand edit: a new draft version and a card  | editor   |
| `GET/PUT /settings/reports`                                                                       | retries, their delay, how long runs are kept | admin    |
| `POST /reports/:id/runs/:runId/questions` (streams the answer)                                    | ask about a run, from its frozen results     | analyst  |
| `GET /reports/:id/runs/:runId/conversations`, `…/conversations/:conversationId`                   | a run's conversations, or a search           | viewer   |
| `GET /reports/:id/runs/:runId/similar-questions?q=`, `GET /reports/:id/runs/:runId/sources`       | already answered, the sources' levels        | viewer   |
| `DELETE /reports/:id/runs/:runId/conversations/:conversationId`                                   | move a conversation about a run to the bin   | analyst  |

Errors use one JSON shape: `{ error: { code, message, details? } }`. `code` is a stable string,
so the UI switches on it rather than parsing messages. The codes are `bad_request` (400, with the
invalid params, query and body fields in `details`), `unauthorized` (401), `forbidden` (403),
`not_found` (404), `conflict` (409, such as a panel already being explained), `rate_limited` (429),
`source_failed` (502, a data source failed; the message quotes no data) and
`internal` (500, with the request id and no internal message).

Endpoints are mounted through `http/endpoint.ts`: it checks the declared access, parses the
input with the contract's schemas, runs the handler, and parses the result with the output schema,
so fields the contract does not declare never leave the server. A few routes are raw Hono routes
instead, because they set cookies, redirect or stream: sign-in, sign-out, sign out everywhere,
set-password, change-password and setup (`http/routes/auth-routes.ts`), a provider's start and
callback (`provider-routes.ts`), the chat stream (`chat-route.ts`), and the MCP endpoint
(`mcp-route.ts`: its `POST`, and the `GET` and `DELETE` that answer 405), whose body and errors
follow the MCP wire format. Each declares its access with `accessMiddleware` and parses its own
input; the chat route takes the message as `unknown` and hands it to the AI SDK's message
validation. A test lists every `/api` route and fails when one declares no access, whichever way
it was mounted. Another fails when a route other than these twelve is raw: `mountEndpoint` marks
the handlers it mounts, so the route table tells them apart.

Every response carries an `X-Request-Id` header. `GET /api/me` answers 401 when the request has no
session. A request that carries an MCP token is answered 403 on every route but `POST /api/mcp`.

## 10. Authentication

```
request → requestId → security headers → CSRF check → signed session cookie → session → user
          → route guard requireRole('editor') → handler

request with Authorization: Bearer qth_… → refused unless it is POST /api/mcp → no cookie read
          → token → its owner → route guard → MCP tool → gate
```

People always sign in; there is no open access. The public URL is needed for sign-in providers
only.

**The default admin** (`auth/default-admin.ts`): at startup, after the configuration file is
applied, a database with no enabled admin gets the user `admin` with a random 24-character
password written once to the log (as Jenkins or Argo CD do), so nobody can guess it on a freshly
exposed install. That user is marked `setup_required`: every role-guarded route refuses them
until they choose their own email, name and password (`POST /api/auth/setup`, which ends their
other sessions); the web app sends them to `/setup`.

**Lockout** (`src/cli.ts`, `quanthea` in the image): `quanthea reset-admin [email]` prints a
one-time link that sets an admin's password, for the admin with that email or the first enabled
one, and enables them again. Without any admin, it creates the default one.

- Each route module declares its minimum role next to its handler. A test walks the router and
  fails if any `/api` route (except the public ones) has no declared role, and another lists the
  public ones.
- **Users** (`auth/users.ts`, table `users`): a role each (viewer, analyst, editor, admin). Names and emails
  are sealed, bound to their user. An email is found through a keyed hash of its normalised form
  (trimmed, NFKC, lowercase) under a key derived from the secret key, so the database holds no
  readable email; after a key rotation the hashes are computed again with the reseal. The audit
  log names users by id only. A disabled user signs nothing in.
- **Sessions** (`auth/sessions.ts`, table `sessions`): the id is 32 random bytes. The cookie
  `__Host-quanthea_session` holds the id and an HMAC signature of it (Secure, HttpOnly,
  SameSite=Lax, Path=/; the `__Host-` prefix makes browsers refuse it otherwise). The signature
  is checked in constant time before any lookup, and the database stores only a keyed hash of the
  id, so a copy of the database gives no usable session. A session ends after 24 hours without a
  request or 7 days after it began; its last request is written at most once a minute. A cookie
  that appears twice is refused. The purge job deletes ended sessions every hour.
- **MCP tokens** (`auth/api-tokens.ts`, table `api_tokens`): a person makes a token in the
  account menu, to connect an assistant to the MCP endpoint. A token is `qth_` and a random
  value, shown once; the database stores a keyed hash of it, under the session key. It acts as
  its owner, with the role chosen when it was made, which is no stronger than the owner's then.
  At each request its role is the weaker of that one and the owner's role now, so lowering a
  person's role lowers their tokens. A token must expire: the person chooses how long it lasts,
  up to a limit an admin sets (365 days by default). A person holds at most 20. Its last use is
  written at most once a minute. Disabling a user revokes their tokens, an admin can revoke every
  token of a user, and the purge job deletes expired ones every hour. Making and revoking are in
  the audit log, by token id and name.
- **What a token reaches** (`http/token-reach.ts`): `POST /api/mcp`, and nothing else. Every
  other path answers 403 to a request that carries a token, before the route is looked up. The
  rest of the API answers a person's browser with data as they see it, outside the connectors'
  access levels. A token may be held by a model, so it reads only where every result comes out
  of the gate. It follows that a leaked token cannot make another token, change a user, change a
  setting or outlive its own expiry.
- **A request with a token** (`auth/bearer.ts`, `http/authenticate.ts`,
  `auth/token-sign-in.ts`) is judged by the token alone: its cookie is never read. An unknown,
  expired or revoked token is a 401, with or without a valid cookie beside it, and is logged
  with the address it came from.
- **Wrong tokens** count against the IP address (`auth/throttle.ts`, the rule sign-in uses for
  addresses): past 20 failures the address waits 1 minute, doubling up to 15 minutes, and every
  token from it answers 429 meanwhile, a right one too. A right token never counts.
- **What tokens did** (`auth/token-activity.ts`, table `mcp_calls`): every tool call on the MCP
  endpoint is written down with the token's id and name, its owner, the role it acted with, the
  tool, the arguments as sent (cut at 2,000 characters), how it ended, how long it took and the
  address. A refused call and an unknown tool are written too. A result is never kept. The same
  line goes to the server log, without the arguments. An admin reads the latest 200 in Settings
  → MCP access; the purge job deletes calls older than 90 days.
- **Revoking.** A person revokes their own tokens. An admin revokes every token of a user, or
  every token of everyone (Settings → MCP access, "Revoke every token"), for a leak whose token
  is not known. Each is in the audit log.
- **Settings → MCP access** (`settings/api-access-settings.ts`, admin): whether the MCP endpoint
  answers, the longest lifetime of a new token, and whether the endpoint offers the tools that
  run a written query. With the endpoint off, it answers 403 and no token is made; the tokens
  stay and work again once it is on.
- **Passwords** (`auth/passwords.ts`): a password goes through an HMAC under the pepper, then
  argon2id (64 MiB, 3 passes). Without the pepper, which never reaches the database, no guess can
  be checked against a stolen hash. A hash made with other costs or the previous pepper is made
  again at the next sign-in. A new password needs 12 to 256 characters, at least 5 different ones,
  must not be a well-known one, and must not hold the person's name or email.
- **Sign-in** (`auth/password-accounts.ts`, `POST /api/auth/sign-in`, public): every failure
  answers "Wrong email or password." after the same argon2id work, for an unknown email, a
  disabled user or a user without a password too (a dummy hash is checked). Failures count
  against the account and the IP address (`auth/throttle.ts`): past 5 failures for an account, or
  20 for an address, each attempt waits, from one minute and doubling, up to an hour for an
  account and 15 minutes for an address. Nothing ever locks an account for good. A failure is
  counted before the argon2id check and taken back after a success, so guesses sent at once get
  no more checks than guesses sent one by one. At most 8 argon2id checks run at once
  (`auth/slots.ts`); an attempt beyond them answers 429 at once. The throttle is kept in memory,
  for at most 50,000 keys: when full, it forgets the oldest key that no longer waits. The address
  comes from the socket, or from `X-Forwarded-For` as far as `QUANTHEA_TRUSTED_PROXY_HOPS`
  proxies go.
- **Links** (table `password_links`): an admin invites a user (`POST /api/users`) or makes a
  reset link (`POST /api/users/:id/reset-link`). The token is 32 random bytes, stored as a keyed
  hash, and sits after the `#` of `/set-password#…`, so it never reaches a server log or a
  `Referer`. An invite works 72 hours, a reset 24; a new link replaces the user's earlier ones.
  `POST /api/auth/set-password` (public) checks the new password before using the link up, then
  sets it, ends the user's sessions and signs them in.
- `POST /api/auth/change-password` (signed in) checks the current password (throttled by
  account, the same way), ends all the person's sessions and starts a new one.
- **Users admin** (`/api/users`, admin): list, invite, change the role or disable
  (`auth/user-admin.ts`), make a reset link, end a user's sessions. quanthea always keeps one
  enabled admin; a disabled user's sessions end at once.
- `POST /api/auth/sign-out` (public) ends the session and clears the cookie. Signing out is never
  a GET, so no link or image can do it.
  `POST /api/auth/sign-out-everywhere` (signed in) ends every session of the person.
- **Ownership** (`http/ownership.ts`): a thread belongs to whoever started it (`threads.created_by`).
  Its owner reads and writes it; an admin reads any thread (`readOnly` in `GET /api/threads/:id`)
  and may delete it, but never writes in it (chat, plan decisions, Undo, start-from: 403). Anyone
  else gets "not found", so a thread's existence is not given away. `GET /api/threads` lists one's
  own; `?scope=everyone` lists everyone's for admins, each named by its owner.
- A dashboard's drafts follow its thread: its owner and admins read every version; everyone else
  reads it as a viewer does, pinned versions only, for the dashboard, its versions, its panel runs
  and its variable options. Pinning and unpinning are for the thread's owner and admins
  (`canChange` in `GET /api/dashboards/:id`). Copying a version checks it is visible first, so
  no one copies another's draft by its number. A dashboard with no thread is open to editors, as
  before.
- An alert's or a report's drafts follow its thread the same way. Its owner and admins read every
  version; any other editor reads it as a viewer does: in the lists and their detail only once a
  version is active, with the versions ever active (and, for a report, their runs, with each run's
  questions, conversations and sources; the run's ask and bin endpoints read it the same way).
  The owner and admins activate and deactivate it, send a test of a version, change an active
  alert from its page (`POST /api/alerts/:id/versions`), run a report now and arrange its active
  version; others get 403
  (`checkOwnerChange`). `canChange` in `GET /api/alerts/:id` and `GET /api/reports/:id` says so,
  and the pages show Change, Versions' Activate and the alert's tuning only then. An alert or a
  report whose thread was purged is open to editors. Muting stays open to analysts and above.
  The services take the reader's role as a function of the thread (`lib/reader-role.ts`), so the
  lists judge each alert and report by its own thread.
- The bin keeps to owners: editors list and restore their own binned threads; admins list,
  restore and delete everyone's. Analysts and above list and restore the conversations they
  started or binned; admins list, restore and delete everyone's.
- **Sign-in providers** (Settings → Sign-in, `auth/providers/`): GitHub, Google, GitLab
  (gitlab.com or a self-managed one) and Microsoft Entra ID (one tenant, never `common`). quanthea
  is only their client: an admin registers it with the provider, pastes the client id and secret,
  and registers the redirect URI quanthea shows (`QUANTHEA_PUBLIC_URL` +
  `/api/auth/providers/:id/callback`, never built from a request's `Host`). The id and secret are
  sealed together, bound to the provider, and never sent back. A provider stays off until an admin
  signs in through it once with Test sign-in; changing its kind, address, tenant or client turns
  it off again. Removing a provider unlinks everyone who signed in through it.
- **Provider flow** (`auth/providers/provider-flow.ts`, `openid-client`): the authorization code
  flow with PKCE (S256) and a random state, plus a nonce for OpenID Connect. The verifier, state,
  nonce, intent and destination live in the `__Host-quanthea_flow` cookie (sealed, 10 minutes,
  SameSite=Lax), deleted at the callback, so a callback completes only in the browser that started
  it, once. A sign-in or a link whose callback comes back after the provider was turned off fails
  (`?error=off`). The check runs again once the provider has confirmed who the person is, just
  before the link or the session. Only an admin's test completes on a provider that is off.
  Google, GitLab and Entra ID are discovered; the ID token's signature is checked against the
  provider's published keys, with its issuer, audience, expiry and nonce. GitHub has no ID token:
  quanthea reads the person's numeric id and verified primary email from its API. Provider tokens
  are dropped after the callback. Every failure redirects to the page it came from with a fixed
  code (`?error=expired`, `not-invited`, `link-first`…), never with what the request
  carried; the destination goes through the same check as after a password sign-in.
- **Who comes in**: a person whose provider identity is linked to a user signs in as that user.
  Otherwise, a pending invite for the verified email the provider gives links them, with the
  invited role. An invite is pending only for a user who never signed in and has no password or
  provider, and only while its invite link works (72 hours) or the configuration file declares
  the user; an invite that ran out needs a new one (`?error=not-invited`). Otherwise the provider's join rule may let them in as a viewer: a Google Workspace
  domain (the `hd` claim), a GitLab verified-email domain or group (subgroups included), a GitHub
  organisation (active membership), or anyone in the Entra tenant. Entra ID's email counts as
  verified only when the optional `xms_edov` claim is true; its sign-in name
  (`preferred_username`) and an `email` claim alone never do. By default a provider lets in
  invited people only. An account already in use is never linked by email alone: its owner signs
  in and links the provider from the account menu (`?error=link-first` otherwise).
- **Identities** (table `identities`): the provider's id of the person is stored as a keyed hash,
  for the lookup, and sealed, so a copy of the database holds no readable provider id. Linking
  and unlinking are one's own (`/api/auth/identities`); a person cannot unlink their last way to
  sign in.
- **Password sign-in** is on by default. An admin may turn it off once an enabled admin can sign
  in through an enabled provider; the sign-in page then shows the provider buttons only, and
  `POST /api/auth/sign-in` refuses.
- **CSRF** (`http/csrf.ts`): every `/api` request that is not a GET, HEAD or OPTIONS needs
  `X-Requested-With: quanthea`, which a cross-site form cannot send without a preflight quanthea never
  grants. When the browser sends `Origin`, it must be `QUANTHEA_PUBLIC_URL` (or, without it, the
  request's own origin); when it sends `Sec-Fetch-Site`, it must be `same-origin` or `none`. The web
  client sends the header on every request. The MCP endpoint is exempt: it takes a token and no
  cookie.
- **Request bodies** (`http/request-limit.ts`): 8 MB at most, on every route. Bun refuses a
  larger body with a 413 before the app reads it, with or without a `Content-Length`.
- Every `/api` answer carries `Cache-Control: no-store`.

### The MCP endpoint

`POST /api/mcp` lets an assistant outside quanthea read what quanthea holds. It is the Model
Context Protocol over HTTP: one JSON-RPC message per request, one JSON object back
(`mcp/protocol.ts`, `mcp/server.ts`, `http/routes/mcp-route.ts`). There is one path. The method
(`tools/list`, `tools/call`) is in the body.

- **Who calls.** A request needs an MCP token. A session cookie is refused with a 403, so a page
  in a browser cannot drive the endpoint, and a request whose `Origin` is not quanthea's is
  refused too. The call acts as the token's owner with the token's role. An admin turns the
  endpoint off in Settings → MCP access. Each tool call is written down with its token.
- **No state.** The server keeps no session. It serves the revision `2026-07-28`, where every
  request names its revision in `params._meta` and repeats it, the method and the tool's name in
  headers (`MCP-Protocol-Version`, `Mcp-Method`, `Mcp-Name`); a header that disagrees with the
  body is a 400. It also answers clients of the revisions `2025-03-26` to `2025-11-25`, which
  open with `initialize`: it answers that and issues no session id. It opens no stream, so `GET`
  and `DELETE` answer 405, and a notification gets a 202.
- **Every tool reads.** No tool writes, pins, activates, mutes or sends. Building and changing
  dashboards stays in quanthea's own threads.
- **What is pinned or active.** The tools read pinned dashboards as shown (the pinned version,
  through its layout, without hidden panels), active alerts and active reports, whatever the
  token's role. Drafts, threads, users, settings and connector configuration have no tool.
- **Data passes the gate.** What calls the endpoint is a model, so every result that holds data
  comes out of `gate/`, shaped by the access level of the connector it was read from: level 1
  whether the query ran, level 2 the shape, level 3 summaries, level 4 at most 500 rows, hidden
  fields never. No setting bypasses this. A result names the query, the time range, the
  variables and the access level it was made with, and a link that opens it in quanthea.
- **Variables.** A result records each variable as the caller chose it, or the default the
  dashboard writes. It never records the bound values: "all" binds to values read from a
  connector, and those are data. A written default of a variable read from a connector shows
  from level 3, as in an answer about a dashboard.

| Tool                   | Returns                                                                     | Min role |
| ---------------------- | --------------------------------------------------------------------------- | -------- |
| `search_dashboards`    | pinned dashboards matching words, tags or connectors                        | viewer   |
| `get_dashboard`        | a dashboard's description, time range, variables and panel list             | viewer   |
| `get_panel`            | one panel as written: queries, operations, view                             | viewer   |
| `run_panel`            | a panel's queries run now, through the gate (`testQuery`, `readOperations`) | viewer   |
| `get_variable_options` | a variable's written list, or its query's result through the gate           | viewer   |
| `list_alerts`          | the active alerts as written, with no state                                 | viewer   |
| `get_alert`            | an alert's spec without its channels, and its state through `alertCheck`    | viewer   |
| `list_reports`         | the active reports, their schedule and latest run, with no headline numbers | viewer   |
| `get_report_run`       | a run's panels, and one panel's frozen results through `panelResult`        | viewer   |
| `list_definitions`     | the definitions as the model may read them (`forModel`)                     | viewer   |
| `describe_connector`   | the connectors, or one's schema as its level shows it (`describe`)          | editor   |
| `run_query`            | a query the caller wrote, through the gate, in the connector's scope        | editor   |

The last two are off until an admin turns them on (Settings → MCP access, "Allow written
queries"). A tool the caller may not use is not listed, and calling it answers "Unknown tool".
A refusal the caller can correct (a dashboard that is not pinned, arguments that do not match)
is a tool result marked `isError`, in words that quote no data.

The rest of the API is closed to tokens. `POST /api/panels/run` answers a browser with the
panel's frames, as the person sees them, with no access level applied. A token there would let
a model read around the gate, so the endpoint above is the only way in for one.

## 11. Rendering

- The dashboard screen (`features/dashboard`) loads the spec once. Variables and the time range
  live in the URL (`from`, `to`, `var-env=prod`, repeated for several values), so a link shares
  the view and changing them never reloads the spec.
- The variables row ends with a toggle per set of markers the charts show, in the set's colour.
  A hidden set is drawn on no chart. Hiding is a view choice, kept in the URL like the variables
  (`hide-markers=deploys`, repeated for several) and never saved; panels run without it, so a
  toggle redraws the charts without running them again. Each alert linked to a panel adds a
  toggle of its own, labelled with its title, for its firing periods: shown by default, hidden as
  `hide-markers=alert:<alert id>`.
- The dashboard header holds the title with an About bubble behind an info icon (description,
  tags, the connectors and how many panels use each). Its actions are Ask about this, Change,
  Share and Versions (`dashboard-actions.tsx`).
  - Change (editors and admins) holds Edit with the agent and New dashboard from this, each with
    a line saying what it does (`change-items.ts`). Edit with the agent opens the conversation
    that built the dashboard (`GET /api/dashboards/:id` returns its `threadId`), starts one when
    it has none, or says that conversation is in the bin and links there. When the thread is
    someone else's, only New dashboard from this shows.
  - Share holds Copy link and, for editors, the snapshots.
  - Versions is an icon button, named by a tip under it. It lists the versions, newest first, each
    its number, when it was made and whether it is pinned; what changed shows on hover.
  - Below 720 px the actions fold into one menu, with sections Change, Share and Versions under
    Ask about this, and the same names and hints.
- **Snapshots.** Editors take one from the header's Share menu (Take a snapshot…), which sends
  the version, the time range, the variables and the hidden sets of markers in the address, and a
  lifetime. Snapshots of this dashboard, counted, lists the live ones, each with Revoke. The snapshot page (`/s/:id`,
  `features/snapshot`) draws the frozen runs with the dashboard's panel components
  (`FrozenCanvas`): the time range and the variables are fixed chips, and the marker toggles still
  show or hide sets, in the page only. A banner names the dashboard and version, with a link, who
  took it and when, and until when it lives. The library's Snapshots tab lists the live snapshots
  each person may see, with a search; admins see every one there.
- **Ask about this.** On a pinned version, the header's Ask about this opens a side panel on the
  right, from the top of the screen to the bottom, beside the header and the panels, with its own
  scroll (`side-panel.tsx`). Its tabs are About (the description, tags and sources), Ask (one
  conversation) and History (the past conversations). Arrow keys move between the tabs, and
  Escape or Close closes the panel. Escape in the question box or the search box while it holds
  text does not close it; in the search box it clears the words. Below 960 px the panel covers
  the whole screen.
  - Ask shows one conversation, like a chat (`ask-tab.tsx`, `ask-message.tsx`,
    `use-conversation.ts`): each question as a bubble on the right with who asked it and when,
    then its answer, the newest at the bottom. A bar above it says who started the conversation,
    when, and how many questions it holds; for its starter and admins it offers Move to bin, which
    asks first and then starts a new conversation (`ask-bin.tsx`). The question box is pinned at
    the bottom, and its label says what the question is about: the range shown in absolute times in the dashboard's
    time zone, and the variable values
    (`Ask about this dashboard, as shown: 26 Sep 13:30–15:00, $env prod`).
  - The tab opens on a new conversation, with the three latest ones to open and a link to
    History. Each shows its first question on one line, and who started it and when below, smaller
    and in the secondary ink. Each question continues the open conversation: the request names it, and the server
    makes the question follow up on its latest question. New conversation starts over; it shows once a
    conversation is open, since a new one already says New conversation in its header.
  - Each question keeps its own version, range and values. When they differ from the question
    before it, a line before the question says so
    (`Now asking about 27 Sep 09:00–10:00, $env prod`, with the version when it changed). The
    range is compared as chosen, so "last hour" stays the same range as time moves on; absolute
    ends compare as instants (`ask-conversation.ts`). When the view changed since the
    conversation's latest question, the box's label says so instead, in the accent colour
    (`Now asking about 27 Sep 09:00–10:00, $env prod, as shown`).
  - Viewers read every conversation and get a line saying who can ask, instead of the box.
  - Asking posts the version, the question, the range and variables as shown, the hidden sets
    of markers and the conversation it continues, never a query, and reads the UI message stream
    (`ask-stream.ts`, with the AI SDK's `readUIMessageStream`): the answer's text as it is
    written, the reads as they come, then the checked answer from `data-outcome`. The
    conversation loads again when the answer ends; a first question's answer opens its new
    conversation. An answer on its way keeps going when another conversation opens.
  - An answer is plain text: its `[n]` markers become small numbered badges, never markup.
    "What I looked at" lists each read: the panel or a query of its own, the connector, and a
    few lines summing up what the gate let out (rows, each field's extremes and when, spikes, top
    values) in the mono font, never the raw JSON.
  - While the typed text pauses, the tab looks up earlier answered questions that share its
    words and shows at most three above the box (`Asked on 26 Sep by Ana: …`); opening one opens
    its conversation, scrolls to its answer and highlights it for a moment.
  - History (`ask-history.tsx`) lists the dashboard's conversations as the new-thread screen
    lists past threads: grouped by the day of their latest question, each with its first
    question, who started it, when, how many questions and the latest activity. Its dates and
    days are in the dashboard's time zone, written as the Ask tab writes them (`4 Oct 09:12`). The search goes
    to the server and finds the conversations whose questions and answers hold every word, each
    with the question that matched. Opening one shows it in the Ask tab, where analysts and above
    continue it and viewers read it. Each row the person may bin has a bin button, shown on hover
    as in the past threads, which asks before moving it to the bin.
  - On a narrow screen, choosing Ask about this in the actions menu closes the menu.
  - When no source of the dashboard is at Aggregates or Full access, a note above the conversation
    says answers can only explain, lists the sources with their levels, and says an admin can
    raise one in Connectors. An answer given so carries the same note.
  - One answer of the conversation marks the dashboard while the Ask tab shows: the latest
    answer by default, or the one picked by clicking its text (a toggle button, so the keyboard
    reaches it too). Each panel it cites gets its citation numbers as badges in its header, and a
    citation's window is shaded on that panel's time chart (an ECharts `markArea`,
    `withHighlights` in `charts/series.ts`). This is view state only. An answer about another
    version than the one shown marks nothing and says on which version it was asked. The answer
    that marks the dashboard has an accent bar and accent citation numbers; the others' numbers
    are grey, and turn to the accent's soft tint on hover, to say they can be picked.
- Each panel has an info bubble: its connector, language and query text, and the chart recipe
  that draws it. It shows what the saved panel runs, so a viewer can trace a number to its source.
- **Alerts on panels.** The dashboard screen loads the alerts on its panels over the range shown
  (the `/d/:dashboardId/alerts` resource route, again after every action), and each panel reads
  its own (`panel-alerts.ts`, `panel-alert-view.tsx`):
  - The header shows a small pill linking to the alert: Firing (danger), Pending (amber), Muted
    (quiet) only while firing underneath, and nothing when OK. The pill follows the values chosen:
    a series counts when each of its labels named like a variable holds a chosen value
    (`$service = payments-svc` shows payments' state); a variable on All, or one no label is named
    like, filters nothing, so the panel shows the worst state of every series. An alert whose fixed
    variables take none of the chosen values watches something else and shows nothing.
  - The info bubble says "Watched by _Checkout 5xx rate_, firing", for editors on a pinned version
    offers Create an alert on this ("starts an alert conversation with this query"), which starts
    an alert thread seeded with the panel and opens it, and shows the alerts whose query matches
    the panel's ("An alert watches the same query: … Link"), with Link and Dismiss.
  - A time chart draws each linked alert's threshold as a dashed line at its exact value and
    shades its firing periods in the series the values chosen show, both in the danger colour
    (`charts/alert-marks.ts`, with the annotation markers on the first series).
  - The About tab lists Alerts on this dashboard, each with its state.
- **Explain.** On a pinned version the info bubble opens on the panel's explanation
  (`panel-explain.tsx`, `use-explain.ts`), above where its data comes from, so the panel header
  keeps one button. The explanation loads when the bubble opens: its short paragraphs as plain
  text, any `[n]` marker dropped, and "Explained on 3 Oct 2026 for Ana", since the schema's
  descriptions may change after it was written.
  - An explanation written for an earlier version says so (`earlierVersionNote` in
    `explain-words.ts`). When the panel's queries or view differ from that version's the note
    comes before the text, so nobody reads it as that of the panel shown: "This explains the
    panel as it was in v2. Its queries or its view changed since." Else it follows the text:
    "Written for v2. The panel's queries and view are unchanged since." The comparison reads the
    panel's own queries and view, not the variables or markers they name. Explain again then
    writes one for the version shown.
  - Analysts and above get Explain, or Explain again in place of the latest. The explanation
    streams in as the Ask tab's answers do (`ask-stream.ts`); when it ends, the stored one loads.
    The request goes on if the bubble closes, so the explanation is kept all the same.
  - Viewers read an explanation once someone asked for it. Before that they see Explain disabled,
    with the line "Not explained yet; an analyst can ask for it."
  - While someone else's explanation is written, the bubble says so and looks again every three
    seconds. A `conflict` refusal shows its message, and the latest explanation loads.
- Each panel loads its run through a fetcher from a resource route
  (`/d/:id/v/:version/panels/:panelId`), so panels load, fail and refresh on their own. A
  query-backed variable loads its options the same way when its menu opens.
- Dragging across a time chart with a mouse or a pen selects a stretch, and the stretch becomes
  the dashboard's time range in the URL (`charts/range-select.tsx`, provided by the canvas).
  Back returns to the range before. Charts with a zoom of their own, snapshots and charts outside
  a dashboard do not select. Panels with an `auto` interval or the built-in interval get finer
  buckets over the shorter range.
- While a panel runs, a moving line crosses its top edge and its last view fades. While any panel
  runs, the variables row says how many have loaded ("4 of 12 panels loaded") over a line that
  fills (`ui/progress-line.tsx`).
- A Refresh button ends the variables row and runs every panel again. Its tooltip says how many
  saved queries ran, against which connectors, how long they took, and that no model was called.
  It turns while panels run and warns when a query failed.
- `charts/` is the only place that imports ECharts. It draws on a canvas and is loaded lazily, so
  pages without a chart never download ECharts. It registers only what ships: the common series
  (line, bar, pie, scatter) and the components every chart may use load with it
  (`charts/register.ts`); the other series types and the components only they use
  (`charts/register-others.ts`) load the first time a chart's option needs them. An ECharts
  instance keeps the layouts registered when it was made, so a chart makes its instance once its
  modules are in, and makes it again if more were registered since. A map registers only once the
  geo modules are in, so the modules load before the map.
- **The whole time range** (`charts/period-axis.ts`). A chart over time is never cut to its data.
  A source returns rows only where it has some, so an axis left to its data shows the stretch that
  has data: a week with a day of data read like a day, and 24 hours and 7 days looked the same.
  - The time axis runs from the start to the end of the time range the panel ran over. The range
    comes from the server with the run (`PanelRun.time`: the resolved instants the queries were
    bound with), never from the browser's clock. A pinned dashboard, a snapshot, a report's stored
    run and a query's preview all carry it, so each draws the range it ran over.
  - Where a point lies outside the range the axis reaches it, so no point is ever cut off: the
    first bucket of a range usually starts before it, and a query may read further back.
  - It applies to every chart with a time axis: lines, areas, the dual axis, thresholds,
    candlesticks, small multiples, and the sparkline and the big number, whose trend reads as the
    trend over the range. Bars over time drawn on an axis of categories show the buckets their
    query returned.
  - A chart whose queries do not follow the time range is left to its data (`followsTimeRange` in
    the shared package). A PromQL or LogQL range query always follows it. Any other query does
    when it names `__from` or `__to`. A query with a fixed date ran over something else, and an
    axis over the dashboard's range would show mostly nothing.
  - A view sets `"timeAxis": "data"` to cut its axis to the stretch that has data. It is the one
    setting for it, off by default, for a person who asks. The agent sets it in a chart's
    `timeAxis`; it never writes axis bounds. A time axis whose option sets `min` or `max` keeps
    them.
  - The alert chart already ran over its window: its axis is the window of the replay.
- **A stretch with no data** (`charts/gaps.ts`) shows as nothing: a gap in a line, no bar.
  - A missing value breaks a line: no recipe sets `connectNulls`. A count of 0 is a point at 0.
    An average, a percentile or a ratio over nothing is unknown: it stays missing and is never
    drawn as 0.
  - A source that returns only the rows it has leaves a hole in the times, and a line would run
    straight across it. The adapter puts a row of missing values in each hole wider than one
    interval, on charts of lines and bars on a time axis. The interval is the smallest step
    between two rows, when at least half the steps are that wide; a hole is a step more than 1.5
    times it, which leaves room for months and for days of 23 hours. Rows at the times of events
    are on no interval and are left as they are.
  - The interval is read from the rows alone, so the thinnest results are still joined. Two rows
    have one step, which is their interval, whatever the width of the query's buckets: a line
    runs between them over the empty stretch. Rows of which fewer than half are one interval
    apart have none, and are joined too. The width the run was bound with (`__interval`, the
    PromQL step) is known on the server and is not carried to the chart; a query with a width of
    its own would need its own.
  - A point with no value before or after it has no line to show it, so it is drawn as a dot
    (`lonePointDots`), on the alert chart too. Without it a series with one bucket of data drew
    nothing.
  - What each source returns. PromQL and LogQL return a regular grid. Elasticsearch and
    OpenSearch are filled by the binder, so a count is 0 in an empty bucket. SQL and MongoDB
    return only the rows that exist: the axis and the gap rule cover them, and no row is
    generated. A series split by a `terms` under a filled histogram has no row in an empty
    bucket either.
  - A line with a hole has a missing value, so it is not sampled (below). The points a chart asks
    its source for bound it.
  - "No data in this range" stays for a chart with no point at all: no row, or only missing
    values. A range of zeros is drawn.
- **Many points** (`charts/dense.ts`). Once the option is built the adapter counts the points of
  each series, and draws a long one another way. No value changes.
  - A line of more than 500 points and without a missing value is sampled to its pixels
    (`sampling: 'minmax'`) and draws no symbols. ECharts samples only when a series has more
    points than its plot has device pixels, and again at each size. For each pixel of the plot's
    width it keeps the lowest and the highest point that fall in it, and every point drawn is a
    point of the data: a tooltip never shows a value the query did not return. A test draws a
    line with a spike and a dip side by side and finds them all.
  - A line with a missing value is drawn in full, as it is written. The sampler starts each
    pixel from its first point, and when that one is missing it keeps nothing else of the pixel:
    a spike right after a gap was lost, and so was about half of a sparse series pivoted next to
    a full one, whose missing buckets are `null`. The adapter reads the column the series draws
    (`encode.y`), so the full series of the same table is still sampled. The points a chart asks
    its source for bound such a line.
  - What `minmax` gives up: a stacked line is sampled by its own values, not by the stacked ones.
  - `lttb`, the other sampler that keeps points of the data, keeps one point per pixel: the first,
    the last, the edges of a gap, and otherwise the point that stands out most from the point
    before and the mean of the next pixel. Of a spike and a dip in one pixel it keeps one, so it
    is not the one used. `average` and `sum` draw values that are in no row.
  - A bar series of more than 1000 points and a scatter series of more than 2000 are drawn in
    one stroke (ECharts' large mode, progressive past its own limits). Large mode gives every
    item of a series one look and stacks nothing, so a series coloured or sized by its values (a
    `visualMap`, a `symbolSize` that is not one number) or stacked keeps the usual drawing.
  - A chart that draws more than 2000 points, over all its series, does not animate.
  - The alert chart is left as it was: a replay draws at most 1500 points a line.
- **A result cut short.** A chart whose query came back cut at the connector's row limit
  (`meta.truncated` on a frame: rows past the limit, or series past the most one query returns)
  says so in a line under the chart (`features/dashboard/row-limit.ts`), on a dashboard, a
  snapshot and a report's run. A table keeps its own line, `Showing the first N rows.`
- **Charts out of view** (`charts/chart.tsx`). A chart draws when it is in the window or within
  200 pixels of it (an `IntersectionObserver`), and a new option waits until then. A chart once
  drawn stays drawn. Before the page is printed (`beforeprint`) every chart draws, wherever it
  is. The modules and the map an option needs load when the chart mounts, in view or not, so
  only the drawing is left for then. Two limits stand: a long scatter in large mode draws in
  steps and may print partly drawn, and the 200 pixels count from the window, so inside a pane
  that scrolls on its own a chart draws as it enters the pane. Neither the lazy drawing nor
  printing has a test: both need a browser. A browser without `IntersectionObserver` draws every chart at once.
- **Measured** with `bun run bench:charts` (`dev/chart-speed/run.ts`): the development server's
  `/dev/chart-speed` page, which a build leaves out, draws 12 half-width time charts of one
  series each through the chart component, in headless Chromium at 2 device pixels per pixel.
  The numbers are medians of 3 loads on a 6-core arm64 virtual machine, before and after the two
  rules above, in milliseconds. "Drawn" is the first frame with every chart in view drawn,
  "at rest" the start of the first 20 frames in a row under 34 ms, and a tooltip move and a
  resize are for one chart. The first three columns of numbers are for a window that shows all
  12 charts.

  | Series  | Points | Drawn      | At rest     | Tooltip move | Resize      | Drawn in a 1440 by 900 window |
  | ------- | -----: | ---------- | ----------- | ------------ | ----------- | ----------------------------- |
  | line    |   1000 | 87 → 103   | 133 → 103   | 0.36 → 0.30  | 2.7 → 3.1   | 88 → 94 (8 of 12 charts)      |
  | line    |   5000 | 149 → 146  | 267 → 146   | 0.49 → 0.39  | 4.6 → 2.7   | 147 → 125                     |
  | line    |  20000 | 410 → 210  | 809 → 210   | 1.15 → 0.42  | 12.2 → 2.6  | 400 → 185                     |
  | bar     |   1000 | 185 → 192  | 341 → 292   | 1.07 → 1.04  | 8.5 → 8.6   | 186 → 150                     |
  | bar     |   5000 | 483 → 238  | 877 → 462   | 4.16 → 0.35  | 33.0 → 3.6  | 483 → 191                     |
  | bar     |  20000 | 1550 → 302 | 2979 → 1069 | 17.34 → 0.73 | 128.6 → 4.6 | 1570 → 237                    |
  | scatter |   1000 | 180 → 209  | 356 → 467   | 1.74 → 1.75  | 8.3 → 8.6   | 175 → 153                     |
  | scatter |   5000 | 148 → 368  | 875 → 368   | 2.68 → 1.13  | 9.4 → 4.9   | 149 → 274                     |
  | scatter |  20000 | 207 → 477  | 5072 → 1454 | 10.69 → 0.80 | 21.2 → 6.5  | 205 → 347                     |

  The script times the tree it runs in and has no switch for the rules: the left number of each
  pair was taken at the commit that added the page, before the rules, and the right one after.
  Not every number is better. A long scatter series takes longer to its first frame (148 to 368
  ms at 5,000 points, 207 to 477 ms at 20,000) and is at rest sooner: large mode draws its
  points at once where the usual drawing spread them over many frames. Charts of 1,000 points
  draw a little slower (lines 87 to 103 ms, scatters 180 to 209 ms); why was not measured.
  The lines of that table have no missing value. A line with one is not sampled, so the gain
  for lines is not its own.

  One hole in the times of a chart puts a row of missing values in its dataset, so every line of
  that chart is drawn point by point. `--kinds line,holed` measures it: `holed` is the same line
  with three minutes left out in three places. Medians of 3 loads on the same machine, in a
  window that shows all 12 charts, one series a chart, in milliseconds. A pair is the whole line,
  then the holed one:

  | Points | Drawn, whole line | Drawn, holed | Tooltip move | Resize    |
  | -----: | ----------------: | -----------: | ------------ | --------- |
  |   1000 |               103 |          102 | 0.28 → 0.29  | 3.0 → 2.9 |
  |   5000 |               167 |          176 | 0.39 → 0.52  | 2.4 → 2.8 |
  |  20000 |               277 |          474 | 0.43 → 1.15  | 2.5 → 4.9 |

  A chart asks its source for at most 2400 points a series, where a hole costs under a tenth of
  the first draw. A query with a width of its own can return more: at 20,000 points a holed line
  takes 1.7 times as long to draw and its tooltip and resize cost twice as much. This is accepted
  for now: sampling a line with a missing value drops the other points of the pixel the value
  falls in, a spike beside a hole among them. A chart of many series with a hole was not
  measured.
  A chart recipe's options also carry the fields of the view the ECharts option cannot hold.
  `fillView` lifts a closed list of keys out of the filled option into the view: `mappings`, the
  steps of a gauge. The option allowlist never sees them.
- The adapter reads each query's frames as one dataset, applies the view's `filter` and `sort`,
  then prepares it the way the view says (`charts/prepare/`): pivoted to one column per series,
  scaled to shares, ranked, split into groups, binned, summed up for a box plot, built into a
  tree or a graph, laid on a calendar, a dial or a map, or split into small multiples. Series
  templates expand to one series per value column or group. `@role` tokens become columns, and
  theme tokens (`@ink`, `@palette.1`, `@scale.low`…) become colours from `@quanthea/tokens`.
- Axes and legends are styled only where a chart has them. Times on an axis read as hours, dates
  or both, from how far apart the points are, in the dashboard's time zone. An empty result says
  so on the chart.
- **Maps:** the world map (`charts/maps/world.geojson`, Natural Earth) is a file of the repository,
  loaded and registered only when a chart draws a map; no map is fetched from elsewhere.
- **Formatters:** every `{"$fmt": …}` object becomes a function from
  `@quanthea/shared/formatters`. ECharts string templates pass through unchanged.
- **No free colours on write** (`dashboards/check-colors.ts`). A spec being written, by the agent
  or by a person who saves it (the `writing` flag of `validateSpec`, on reports too), is refused
  when a chart's option holds a hex, a colour function or a CSS colour name under a key that ends
  in `color`. The message lists the theme tokens. A stored version is not checked, so it still
  pins, restores and copies.
- **A colour per value** (`charts/value-colors.ts`). A dashboard's `colors` lists a value and a
  tone, at most 50. A line, bar or scatter series whose name is the value, in any case, takes the
  tone's colour, the first entry for a value winning. ECharts gives the other series the palette
  by their place, so they keep their colours. The canvas passes the colours to each chart, live
  and frozen; the gallery and a preview pass none. A report carries them like its markers. The
  agent sets them with the edit's `colors`, which replaces the list, and reads how in the markers
  guide, so the panel guide carries only a pointer. The tones are named in the edit's schema.
  - Charts that colour items take them by category (`charts/item-colors.ts`): a donut's or a
    funnel's slices, and the bars of a ranked bar chart of one series. The palette is set item by
    item over the rows as prepared, after the sort, the limit and the tail. A slice no colour
    names keeps its palette place, such a bar keeps the series colour, and "Other" is neutral.
    A chart where no category has a colour is left as it was.
  - A table cell whose raw text has a colour takes its tone (`table-rows.ts`), unless its column
    has mappings: then they alone decide.
- **Titles with variables** (`spec/title.ts`, `filledTitle`). A panel title that names a variable
  is drawn with its chosen value (the label of its option, "All" or a short list) by the panel
  card, live (from the values its run is asked with), in a snapshot and a report's run (from
  the values they ran with), and in the layout editor. The spec keeps the title as written, so
  an edit that rebuilds a panel by its title still finds it. Server texts show it as stored.
- **Legend values** (`charts/legend-values.ts`). A chart view's `legendValues` (`total`, `mean`,
  `last` or `max`) puts that value of each series after its name in the legend, missing values
  skipped, written by the value axis's label formatter. The spec holds only the word: the legend
  formatter is a function the adapter makes, and a spec, being JSON, can hold no function. The
  agent sets it in `chart.options.legendValues`, which `fillView` lifts into the view. A chart
  with no legend shows none.
- **Tables a viewer works** (`features/dashboard/table-state.ts`, `table-head.tsx`). The view's
  `sort` is the first order. A click on a header sorts by that column's raw values, up, then down,
  then back to the view's order. A table with more rows than a page has a text filter under each
  header, which keeps the rows whose cell text holds it in any case, and a pager. A page holds
  `pageSize` rows, 20 when left out. The rows scroll inside the panel, under their sticky
  headers, and the pager stays at the panel's foot with the rows shown, the total and the page
  number. All of it runs in the browser over the rows already fetched,
  per viewer, in a snapshot and a report's run too, and starts again when the columns change. A
  refresh keeps it, and a page past the end of fewer rows shows the last page.
- **Sections** (`sections.tsx`, `spec/sections.ts`). A spec's `sections` each have an id, a
  title and `folded`; a panel names its own in `section`. The canvas draws the panels of no
  section first, then each section's title and, unfolded, its panels on a grid of their own,
  moved up so the first starts on the first row. A folded section is its title alone, with how
  many panels it holds, and folded sections stack close. A folded section mounts none of its panels, so
  they fetch nothing, and the progress and Refresh count only the panels drawn. The viewer's
  folding lives in the page's state. Arranging draws every section open, each on its own grid. A snapshot draws the same sections. The agent writes `sections` with
  `edit_settings`, each a plain object with the panels it holds by id or title, which the server
  checks (`panels/sections.ts`).
- **Repeated sections** (`section-copies.tsx`). A section with `repeat` draws a copy for each
  value chosen of that variable, or each option for All, loading a query-backed variable's
  options when needed. Copies are at most 12 and keep the panels drawn within 60 (`copyLimit`).
  A copy's panels run with the page's choices and the variable set to the copy's value; their
  fetchers and runs carry `#` and the value, so copies keep apart. A copy exists only when drawn:
  the spec holds the section once. The copies show as tabs, a tab for each value, and only the
  chosen copy is drawn, so the others run nothing until chosen; the choice lives in the page's
  state, and a snapshot's tabs read its frozen copies.
- **Sticky header** (`ui/sticky-top.ts`, `TitleHeader`'s `sticky`). The header of a dashboard, a
  snapshot, a report's run and an alert stays at the top while the screen scrolls, so its menus
  stay at hand. It sets its height on its parent as `--sticky-top`, and the variables bar stays
  right under it. A draft pane's header sits outside its scrolling body already.
- **Density** (`ui/density.ts`, `panel-grid.tsx`, `panel-joins.ts`). Each viewer picks airy or
  compact in the account menu, beside the colour scheme. The choice is kept in the browser and set
  as `data-density` on the document. It changes the screens of dashboards, snapshots, reports and
  alerts, their drafts included, and only their panels: the `--space-panel-*` tokens of
  `@quanthea/tokens` read it. Titles, headers and margins stay where they are, and other screens
  keep their spacing. Every grid of panels, a section's
  and each copy's included, is drawn tight when compact. A tight grid has no gap and rows of 56
  pixels, a row and a gap of an airy one, so a panel is as tall either way. From the cells the
  panels cover, each panel learns which edges meet another, which it overlaps by its 1 pixel
  border so the two share one hairline, and which corners are on the outside of the block, which
  keep the panel radius. A wrapper with `display: contents` sets those as variables of the card,
  so cards stay the same. Arranging draws the airy grid, whatever the density. Below 900 pixels a
  tight grid is drawn airy. The spec and the agent know nothing of it.
- **Frozen runs** (`dashboards/freeze.ts`). A snapshot runs each panel once, and each panel of a
  repeated section once for every value its variable is bound to, stored as `id#value`. The
  variables are resolved once for each set of choices (`prepareRun`), not once per panel, and the
  panels run four at a time. The snapshot's canvas reads the copies from those keys. A report has
  no sections, so its runs stay one per panel.
- **Stat tiles** (`stat-view.tsx`). A stat with `each` shows a tile for each row of its result,
  at most 24, labelled by that column, with the row's value unreduced. Each tile takes the stat's
  format, mappings and link, and a link may read the tile's row. The agent sets it as
  `options.each` on the stat recipe.
- **Logs** (`log-view.tsx`, `log-lines.ts`). A log view shows a line for each row of its result,
  at most 500: the time in the dashboard's zone, the level, and the message columns one after the
  other. A level of error or worse takes the bad tone and a warning the warning tone
  (`levelTone`). A line is a `<details>` element that opens to every column of its row. The
  `table.log` recipe writes it: its roles give the time and the message, and `options.level` the
  level, since an optional role would be filled with any text column.
- **Records** (`table-view.tsx`). A table with `record: true` shows its first row as a list of
  labels and values, one column a line, each cell with its format, tone, link or image. It has no
  sorting, filter or pager. The table recipe's `record` variant writes it. With `compact: true`
  (the `compact-record` variant) it shows the first column as a headline, as large as a number's
  value, and the other cells on one line below, each named by its column for a pointer and a
  screen reader. The server gives such a panel a number's shape, so it takes a number's size and
  sits in a `stats` row.
- **Option toggles** (`option-toggle-chips.tsx`, `option-toggles.ts`). In the variables bar, a
  custom variable that holds several values and has two to eight options, each label at most 16
  characters, shows a toggle for each option instead of a chip with a menu. A click adds the
  option or takes it out, and the last one chosen stays chosen. "All" reads as every option
  pressed.
- **Column widths** (`table-widths.tsx`). A column takes `width`: `narrow`, `medium` or `wide`,
  shares of 1, 2 and 4 of the table, and a column with none takes a medium share. When one column
  sets a width the table has a `colgroup` and a fixed layout, and a long cell ends in an ellipsis
  with its whole text as its title. No pixel value comes from a spec.
- **Mappings and tones** (`spec/tones.ts` in `@quanthea/shared`, `features/dashboard/tone.ts`). A
  table column takes `mappings`, a list read in order: each matches a value, no value (`null`) or
  a range of numbers (`from` included, `to` excluded, either end open), and gives a text, a tone or
  both. `mapValue` returns the first that matches, so a threshold is a list of ranges.
  - A match reads the raw value of the result, before the format. A value is compared as it
    reads, so `200` matches `"200"`, and a number also equals a text that writes it another way,
    such as `"200.00"`. A range reads numbers and texts that write a plain decimal, as a SQL
    source returns them: `0x1F` and `1e3` are identifiers, not numbers.
  - A match is checked in code (`isMatch`), so every malformed match gets the one sentence that
    says its three forms. A mapped text holds something to show: an empty one is refused.
  - A mapped text replaces the column's format. A mapping with only a tone keeps the format.
  - A tone is one of a closed list: `neutral`, `good`, `warning`, `bad` and `series1` to
    `series8`. Each names a design token, so a spec holds no colour and a toned cell follows the
    light and the dark scheme. `warning` has a token of its own (`--color-warning`), apart from
    the brand's orange and the amber of a draft. `--color-series-7` and `--color-series-8` exist
    for tones; charts still cycle through the first six series colours.
  - `toneAs` says how a column draws its tones: `text` (the default) colours the text, mixed with
    the ink so it stays readable on the surface, and `background` puts a tint of the tone behind
    text in the ink.
  - A stat takes the same `mappings` and `toneAs` on its view (`stat-view.tsx`). They read the
    stat's reduced number. With `first` or `last` they read the column's own first or last value
    (`mappedResult` in `dataset/stat.ts`), so a text or a boolean can match, and a result with no
    row or no value matches `null`. A mapped text replaces the number, and the tone colours the
    value or tints behind it. A stat stays on one line and shrinks to fit, up to 24 characters:
    a longer text wraps at the size a line of 24 fits.
  - `mappedResult` is a second function beside `reduceResult`, which still gives numbers only. A
    stat without mappings, the line under a stat and a report's headline read `reduceResult`, so
    they show what they showed, and a headline keeps its number when the stat shows a text.
  - The agent sets both in `chart.options.columns` for a table and in `chart.options` for a stat,
    which adds nothing to the edit tool's schema. The spec schema refuses a tone that is not in
    the list and a match that says two things.
  - The panel guide says only where mappings go and which tones exist. Their forms are pitfalls
    of `table.rows`, `kpi.stat` and `kpi.gauge`, which `chart_recipe` returns, so a turn that
    builds none of the three does not carry them.
  - The stat recipe's value role takes a number column, so a stat the agent builds maps a number
    or no value. The view reads a text or a boolean column too, and the agent does not build one.
  - A gauge takes `mappings` on its chart view, as the steps of its dial: each a range with a
    tone. The agent sets them in `chart.options.mappings` of `kpi.gauge`, and `fillView` lifts
    them into the view, from the gauge series too when the agent writes them there (ECharts has
    no such key, so left there they would colour nothing). The validator (`dashboards/check-steps.ts`) refuses mappings on a chart
    that is not prepared as a gauge, and a gauge's mapping that is not a range with a tone or
    that carries a text, since a dial draws no text and places no single value.
  - The gauge preparation (`charts/prepare/steps.ts`) turns the steps into the colour stops of
    the dial. A step is in the value's unit and a stop is a share of the dial, so each bound is
    placed between the series' `min` and `max`. Each stretch takes the tone `mapValue` gives its
    start, so the dial agrees with a stat or a cell that has the same mappings. A stretch no step
    covers keeps the colour of the bare track.
  - A gauge with a progress bar shows the steps as tints on its track and the bar in the tone of
    its value, so where the bar ends still reads. A value at the dial's maximum or past it takes
    the tone of the last stretch, so a step closed at the maximum (0.9 to 1) colours a full bar. A gauge with a needle shows the steps in their
    tones. Both get flat ends, so the stops meet squarely.
  - The stops are theme tokens, `@tone.<name>` and `@toneSoft.<name>` (the tone mixed into the
    surface), replaced like `@ink`. The chart theme reads the colour of each tone from the same
    design tokens the tables use (`ui/tone-tokens.ts`), so a gauge follows the scheme. A test
    reads `tokens.css` and checks the theme's defaults against it.
- **Days and times** read `25 Sep 14:02` everywhere: on axes, in the Ask tab, on the alert pages
  and in notifications. The month's name comes from a fixed list (`calendarParts` in
  `@quanthea/shared`), since newer locale data writes `Sept` for British English.
- The adapter owns the dataset, the grid, the palette, fonts and axis colours (from the tokens in
  `@quanthea/tokens`), and the tooltip's render mode, whatever the spec says. One exception: an
  option's `color`, the series colours in turn, when it lists only theme tokens such as
  `@palette.2` or `@tone.bad`. Validation refuses any other `color`, and the adapter draws the
  palette in its place.
- **Tooltip safety:** tooltips are forced to `renderMode: 'richText'`, drawn on the canvas, so a
  series named `<img src=x onerror=alert(1)>` is shown as text and never parsed as HTML. Legends
  and marker labels are canvas text too. A test holds this.
- **No links:** a chart never navigates its viewer. Validation refuses `link` (other than the axis
  list of the top-level `axisPointer.link`), `sublink`, `target`, `subtarget`, `triggerEvent` and
  `nodeClick: 'link'` (a treemap or sunburst node opening its series' link) anywhere in an option.
  The adapter drops them from the spec's option at any depth, so a spec stored before the rule
  cannot open a URL on a click either. A test holds this.
- Annotation markers are dashed vertical lines on the first series, labelled `14:02 deploy #481`,
  in the colour of their set. A set's colour is a theme token (`@ink`, `@palette.0` to
  `@palette.5`), so it follows the scheme. A label's text takes the ink or the surface colour,
  whichever contrasts more with its set's colour, so it reads on every colour in both schemes.
  Hovering a line shows the set's label and the marker in a rich-text tooltip.
- Stat and table panels are plain React components, not ECharts. They read the same dataset as
  charts, so a column has one name whichever view shows it: a stat reduces a column (`last`,
  `first`, `max`, `min`, `mean`, `sum`, `count`); a table reads columns by name, labels of range
  series included, formats, sorts and shows at most 500 rows.

## 12. Security checklist

- The model never receives rows unless the connector is at level 4. `agent/` can't import
  around the gate (dependency-cruiser).
- No model-written code runs in quanthea's own server or browser. Biome bans `eval` and
  `dangerouslySetInnerHTML`. The one exception runs on a data source, behind a connector setting
  that starts off: a bucket script of a search, kept to one arithmetic expression.
- The browser never sends queries. Variables are bound, not concatenated.
- Guardrails are enforced by the executor. Connectors use read-only credentials, verified on
  test where possible: the test reads what the credentials may do and never tries a write, and
  credentials that can write get a warning, never a refusal (section 7).
- The model never names an endpoint of a source or an HTTP method. Each kind's code sends a
  fixed list of read calls, and a query sets only the statement, the expression, the index names
  and body, the command or the pipeline. The HTTP JSON kind is the exception: there the admin
  sets the methods and the paths a query may name.
- Connectors that speak HTTP stay on their source's origin and never call a cloud metadata
  address (`createHttpClient`). Nor does the model gateway, which follows no redirect either
  (`settings/gateway-fetch.ts`). Notification channels never call one either, follow no redirect,
  and escape every value for their service (section 5.7).
- Sign-in providers are called with the global `fetch` and no metadata check. GitHub, Google and
  Entra ID are fixed public hosts; a self-managed GitLab's base URL is the one an admin typed, as
  they type a connector's.
- There is no endpoint that runs a query someone sends by itself. Editors author specs, so the
  endpoints that run a spec they wrote are within their trust level: `POST /api/alerts/replay`,
  `POST /api/reports/preview`, `POST /api/panels/run` on a draft version, and, for admins,
  `POST /api/settings/queries/preview`. The result goes to that person, not to the model, so no
  access level applies. The MCP tool `run_query` runs a query its caller wrote: it is off until
  an admin allows it, for editors only, and its result passes the gate at the connector's level.
- An MCP token is stored as a keyed hash, expires, carries a role no stronger than its owner's,
  and is refused on every route but the MCP endpoint, so it reads no data outside the gate.
- The MCP endpoint takes an MCP token only, never a cookie. Its tools only read, and `mcp/`
  can't import around the gate (dependency-cruiser).
- Every MCP tool call is recorded with its token, owner, arguments and address, never its
  result. Wrong tokens make their address wait. An admin can revoke every token at once.
- Secrets are encrypted at rest and never returned by the API (connector GETs show
  `secret: "••••1234"`). See "Keys" below.
- Audit log entries for pin, bin, restore, purge, snapshots taken and revoked, connector changes
  and settings changes.
- An admin lists the external hosts dashboards may reach (`settings/external-hosts.ts`, Settings →
  Links and images, `GET/PUT /api/settings/external-hosts`). Links and images each have their own
  setting: any host, or only the hosts in their own list. Links go to any host and images load
  from none until an admin chooses: an image loads when a dashboard opens, so it tells its host
  who looked. Images from any host put `https:` in `img-src`; else `img-src` names the hosts. A
  host is a plain name (lowercase letters, digits, dots and dashes, with a letter), never a
  scheme, a path, a port or an IP address, and each list holds at most 50. Settings saved as one
  list with a flag for images read as a list each: every host for links, the flagged ones for
  images. Each save records the
  hosts before and after. The browser reads the list from `GET /api/external-hosts`, open to every
  role, since it draws links and images by it.
- A table column or a stat may link to a pinned dashboard (`spec/links.ts`). The link is an
  address in the app, built in the browser with each value encoded, never a URL the model wrote.
  Writing a spec checks each target is pinned and has the variables the link sets
  (`dashboards/check-links.ts`); a stored version is not checked again. A version's response
  carries `linkTargets`, the targets pinned now, and the browser draws a link only to those.
  The agent writes a link in a table column's options or a stat's options. A refusal names the
  pinned dashboards, or the variables the target has.
- A link may instead open an https address outside quanthea (`spec/url-links.ts`), with one
  `{value}` at most in its path or query. The schema refuses another scheme, a user, a port, an
  IP address, and `{value}` in the host. The browser fills `{value}` in encoded, draws no link for
  an empty value, `.` or `..` (they would move up the path), and draws one only to a host
  `GET /api/external-hosts` allows. It opens in a new tab with `rel="noopener noreferrer"`.
- A table column with `display: 'image'` shows each value that is an https address on a named
  host as an image, when that host is marked for images. The dashboard and the thread loaders read
  the hosts with the page; a snapshot does not, so it shows the address. The image loads lazily
  with no referrer. The CSP's `img-src` names the hosts marked for images on every response
  (`http/security-headers.ts`), from a list the external hosts service keeps in memory until the
  next save.
- Response headers: CSP `default-src 'self'; connect-src 'self'; img-src 'self' data:;
  style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'self'` (ECharts
  sets inline styles; `img-src` also names each host marked for images, as `https://host`),
  `frame-ancestors 'none'`, `X-Frame-Options: DENY`,
  `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, a `Permissions-Policy` that
  turns off the camera, microphone, geolocation, payment and USB, and same-origin opener and
  resource policies. HSTS for a year when `QUANTHEA_PUBLIC_URL` is HTTPS.
- Fonts are self-hosted from `@fontsource` packages, because this CSP blocks Google Fonts. Vite
  never inlines them as `data:` URIs.
- The SPA turns off Zod's JIT (`lib/zod-without-eval.ts`), which otherwise probes `new Function`
  and triggers a CSP violation report. The build puts that module in Zod's chunk, so it runs
  before any other chunk builds a schema.

### Keys

quanthea uses three keys, each 32 random bytes in base64 (`openssl rand -base64 32`), from a
variable or from a file named by the variable with `_FILE` appended (for Docker and Kubernetes
secrets). `secrets/keys.ts` reads and checks them at startup. A key not given is generated on
first start in the keys directory (`QUANTHEA_KEYS_DIR`, `./keys`, `/keys` in the image;
`secrets/key-files.ts`): the directory has mode 0700, each file 0600, and it may not be the data
directory or lie inside it. A key given always wins, key by key.

- **The secret key** (`QUANTHEA_SECRET_KEY`) seals secrets at rest.
- **The session key** (`QUANTHEA_SESSION_KEY`) signs session cookies and keys the hashes of
  session ids and one-time tokens.
- **The password pepper** (`QUANTHEA_PASSWORD_PEPPER`) is mixed into every password hash.

A key must decode to exactly 32 bytes, and is refused when it is too regular to be random or is
all printable text (a passphrase in disguise). A key set both ways, a file that cannot be read,
and two roles sharing one key are refused. A key file others can read is warned about. No
message ever contains a key.

The server refuses to start with any key file inside the data directory (the secret key, the
session key, the pepper, or a previous key): a copy of the data directory must never carry a key.
The check, like the one on `QUANTHEA_KEYS_DIR`, compares real paths, so a symbolic link to or
from the data directory does not hide a key file in it.
A secret key that cannot open what the database holds stops the server at startup, naming the
id of the key that sealed it, to set as `QUANTHEA_SECRET_KEY` or `QUANTHEA_SECRET_KEY_PREVIOUS`.

**Sealing** (`secrets/secret-box.ts`): AES-256-GCM with a random 96-bit IV, bound to the row it
belongs to through the additional data. The sealing key is derived from the secret key for this
purpose only (HKDF-SHA-256, `quanthea/secrets/v1`). A sealed value starts with its format version
and the id of the key that sealed it (the first four bytes of an HMAC of a fixed label, which
says nothing about the key).

**Rotation:** set the new key, and the old one as `QUANTHEA_SECRET_KEY_PREVIOUS`, then restart. At
startup every connector credential and model API key not sealed with the current key is sealed
again (`resealSecrets`), with users' names and emails, provider credentials, provider
identities and notification channels' targets, so the previous key can be removed after that restart. The pepper
rotates the same way with `QUANTHEA_PASSWORD_PEPPER_PREVIOUS`: passwords are rehashed at their next
sign-in.

## 13. Configuration

**System settings** (the public URL, trusted proxies, the port,
the directories and logging) come from an environment variable, else the configuration file's
`server` section, else a default (`config/config.ts`). They are never edited in the UI:
**Settings → Server** (`GET /api/settings/server`, admin) shows each one read-only, with its
value and where it comes from, and each key by where it comes from, never its value
(`config/server-view.ts`). They are read at startup; a change applies at the next restart.

**The configuration file** (`config/config-file.ts`): `QUANTHEA_CONFIG` names a YAML or JSON file,
or a directory whose `*.yaml`, `*.yml` and `*.json` files are read in name order (`/etc/quanthea`
in the image, empty until a file is mounted). YAML is parsed with Bun's built-in parser. Each
top-level key is a section (`server`, `users`, `signIn`, `connectors`, `model`, `retention`,
`charts`, `queries`, `alerts`, `plugins`, `provisioning`); the keys of `server` are the settings' names
(`publicUrl`, `port`, `dataDir`…). A key is set in one file only. `${NAME}` in a text value is
replaced by the environment variable `NAME` (`$${` writes a literal `${`), and an unset one stops
the server. An unknown section or setting, or an invalid value, stops the server with every issue
listed. Relative paths resolve against the working directory.

**Provisioning** (`provisioning/`): the same file declares what quanthea stores, so an instance
can be rebuilt from Git. It declares users (by email), sign-in providers (by id), connectors (by
name), and the settings sections `model`, `retention`, `charts`, `queries` and `alerts` (the
cap per connector, `notifyOnError` and the default quiet hours), each with the API's fields:

```yaml
users:
  admin: { password: "${ADMIN_PASSWORD}" }
  ada@example.com: { name: Ada Lovelace, role: editor }
signIn:
  passwordSignIn: true
  providers:
    google:
      kind: google
      name: Google
      join: { mode: domain, values: [example.com] }
      clientId: 1234.apps.googleusercontent.com
      clientSecret: ${GOOGLE_CLIENT_SECRET}
connectors:
  orders:
    kind: postgres
    config: { host: db, database: orders, username: dash_ro }
    secret: { password: "${ORDERS_PASSWORD}" }
model:
  defaultProviderId: mistral
  providers:
    - { id: mistral, name: Mistral, provider: mistral, baseUrl: null,
        models: { build: mistral-large-latest, plan: '', repair: '', metadata: '' },
        apiKey: "${MISTRAL_API_KEY}" }
retention:
  binDays: 30
provisioning:
  prune: false
```

- A secret is never written in clear: each one is a whole `${VARIABLE}` or `file:/path` (a Docker
  or Kubernetes secret). Anything else stops the server, and no message quotes a secret.
- A connector's `config` is stored in clear, so a URL in it with a username or a password, or a
  host field with `@`, stops the server, even when a variable supplies them.
- The file is applied at startup only, after the migrations, with the actor `provisioning` in the
  audit log (`provisioning/start.ts`). A change to the file, or to a secret it refers to, applies
  at the next restart. Without a file, whatever an earlier file managed is released. An item is applied when it is new, changed, or deleted meanwhile: the table `provisioned`
  keeps a keyed hash of what was last applied (under a key derived from the secret key, so it
  reveals no secret). A connector the file declares that already exists is taken over; its kind
  never changes. A provisioned connector's schema is read in the background.
- An item the file no longer declares is released: it stays, editable again. With
  `provisioning.prune: true` a connector is deleted instead; a settings section keeps its values.
- Sections apply in order: users, providers, password sign-in, settings, connectors.
- The key `admin` is the admin who signs in as `admin`, with no email; it needs a `password`
  reference and stays an admin.
- A user the file declares is created invited, with the role and state the file gives. They sign
  in through a provider with that verified email, or with the `password` the file gives, which is
  set only while they have none. The record names a user by the keyed hash of their email, never
  the email. A user's name applies when they are created. Pruning disables a user.
- A provider's `clientSecret` is a secret; its `clientId` may be written in clear. The file vouches
  for a provider, so one it declares (enabled unless `enabled: false`) needs no test sign-in.
  Pruning removes a provider. `passwordSignIn: false` waits until an enabled admin can sign in
  through a provider; until then each start logs that it is deferred.
- A settings section is managed whole. The model gateway's `apiKey` fields are secrets; `limits`
  and `behaviour` fall back to the defaults when left out.
- A mistake in the file applies nothing and stops the server with every issue listed. An item that
  fails to apply stops the server too, after the others are applied.
- What the file manages is read-only: the API answers 403 naming the file, and the UI shows a
  "managed by" badge and disables the settings. `GET /api/settings/managed` lists the managed
  settings sections; the settings layout shows a banner and disables the section's form. Users
  and providers the file manages carry `managedBy` in their views: their role, state, settings, on
  and off are refused, while reset links, signing out and test sign-ins stay open. The fields the file leaves out that the UI edits
  on their own (a connector's `descriptions`) stay editable.

**JSON Schema** (`provisioning/file-schema.ts`): `docs/configuration.schema.json` describes the
file for editor completion, built from the schemas the server validates it with.
`bun run config:schema` writes it, and a test fails when it is out of date.

Everything else lives in Settings (SQLite) and is editable in the UI.

The model gateway (**Settings → Model**) is a settings section: the saved providers, the default
one, the limits of a run and the behaviour switches. Each provider has a name (such as "Mistral
free"), a vendor (Anthropic, OpenAI, Mistral, or an OpenAI-compatible base URL such as LiteLLM,
Ollama or Gemini's OpenAI endpoint), its base URL, and the model for each job (plan, build, repair,
metadata, answer). Choosing a vendor fills in its API's base URL and its starting models: build
and repair on a strong model, plan, metadata and answer on a cheaper one. The OpenAI-compatible
choice offers the common gateways' base URLs; the Gemini preset also fills in Gemini's starting
models (`gatewayPresets`). The job fields offer the vendor's
current models by name (`providerProfiles` in `@quanthea/shared`), then the rest of the chat models
the provider's own `/models` API returns (`POST /api/settings/model/models`).

Each provider's API key is sealed with the secret key, bound to `settings.model.<provider id>`,
stored apart from the section (`model-keys`), and returned masked only. A key typed in the form is
used for the model listing. A stored key goes with a listing only for the provider it was saved
for, with the same vendor and the same base URL (parsed, trailing slash ignored); another base URL
needs the key typed again. Saving a provider with another vendor or base URL drops its stored
key unless a new one is typed, so the connection test and the model calls never send it elsewhere
(`settings/provider-destination.ts`). The listing's base URL is an `http` or `https` URL. Removing
a provider drops its key.

Every request to the model gateway (the listing, the connection test and each model call) goes
through `settings/gateway-fetch.ts`. It follows the connectors' outbound policy: `http` and `https`
only, never a cloud metadata address (by the host or by what a name resolves to), and no redirect
followed.

A provider is reached with its API key (`auth: { type: api-key }`, the default) or through the
company's identity provider (`auth: { type: oauth-client-credentials }`). Companies that ban
long-lived keys put their models behind a gateway that takes short-lived tokens: Azure OpenAI with
Entra ID, or LiteLLM, Kong, Apigee or APIM behind Okta or Keycloak. A server has no person at a
browser, so it uses the client credentials grant, not PKCE.

- The provider names the `issuer` (or a `tokenUrl` when the issuer has no discovery document), the
  `clientId`, and the `scope` and `audience` the gateway expects. It must point at a gateway: a
  vendor's own API takes keys only.
- The client secret is stored in the provider's key slot, sealed the same way. It follows a saved
  provider only while its vendor, base URL, issuer, token URL and client stay the same.
- `settings/model-token.ts` gets tokens with `openid-client`, as sign-in does: discovery, then the
  client credentials grant, the client sent with HTTP Basic unless the issuer takes only the form.
  Its requests go through the gateway fetch.
- A token stays in memory only. It is renewed a minute before it expires (halfway through a shorter
  life), with one request in flight per provider, and dropped on a 401, which is tried once more.
- Each model call goes through a fetch that sends the token as `Authorization: Bearer`, in place of
  the key header the SDK sets, so the agent loop and the gateway's limits stay as they are.
- The connection test reports the token step first (the issuer's host and how long the token is
  valid, or the identity provider's reason), then the model. Errors never hold the secret.
- In **Settings → Model**, **Connect with** chooses the API key or the identity provider. **Fill
  in for** writes the issuer's shape for Entra ID, Okta or Keycloak. The providers list shows how
  each provider connects, and which still needs a key or client secret. A stored secret shows only
  while the provider is reached as it was saved.

A thread runs on the provider it was started with (`POST /api/threads` with `providerId`), or on
the default when it named none or its provider was removed. Editors see the providers' names and
build models, never their keys (`GET /api/model-providers`). The usage ledger records the
provider's name, so two setups of the same vendor stay apart, and the vendor its base URL reaches.
While a provider's name is empty or one quanthea gave (a vendor's name, or `Provider 2` for a new
one), the Name field's placeholder proposes the vendor its base URL reaches
(`suggestedProviderName`).

| Variable                      | Default         | Purpose                                                             |
| ----------------------------- | --------------- | ------------------------------------------------------------------- |
| `QUANTHEA_HOST`               | _(unset)_       | the address to listen on; every interface when unset                |
| `QUANTHEA_PORT`               | `3000`          | HTTP port                                                           |
| `QUANTHEA_DATA_DIR`           | `./data`        | SQLite database                                                     |
| `QUANTHEA_KEYS_DIR`           | `./keys`        | generated keys, outside the data directory                          |
| `QUANTHEA_CONFIG`             | _(unset)_       | the configuration file, or a directory of them                      |
| `QUANTHEA_SECRET_KEY`         | generated       | seals secrets at rest; `_PREVIOUS` while rotating; `_FILE` variants |
| `QUANTHEA_SESSION_KEY`        | generated       | signs session cookies                                               |
| `QUANTHEA_PASSWORD_PEPPER`    | generated       | mixed into password hashes; `_PREVIOUS` while rotating              |
| `QUANTHEA_PUBLIC_URL`         | _(unset)_       | the origin people reach quanthea at; sign-in providers need it      |
| `QUANTHEA_TRUSTED_PROXY_HOPS` | `0`             | reverse proxies trusted to add `X-Forwarded-For`                    |
| `QUANTHEA_LOG_LEVEL`          | `info`          | `debug`, `info`, `warn` or `error`.                                 |
| `QUANTHEA_LOG_FORMAT`         | `text`          | `text` for readable lines, `json` for one JSON object per line.     |
| `QUANTHEA_WEB_DIR`            | `apps/web/dist` | the built SPA the server serves                                     |

## 14. Local development

- `bun install`, then `bun run dev` runs the Vite dev server (5173, proxying `/api`) and
  `bun --hot apps/server/src/main.ts` (3000).
- `bun run env:up` starts the local data sources in `dev/docker-compose.yml`, and `bun run env:down`
  deletes them with their data.
- Every dev data source publishes its port on `127.0.0.1` only, since its passwords are in the
  repository. `bun run demo` and `bun run screenshots` start quanthea with `QUANTHEA_HOST=127.0.0.1`
  for the same reason.
- `bun run dev:seed` signs in as the admin `QUANTHEA_ADMIN_EMAIL` and `QUANTHEA_ADMIN_PASSWORD` name,
  adds the dev connectors (`postgres-orders`, `prometheus-dev`) to a running server, then creates
  and pins the checkout incident dashboard
  (`dev/seed/checkout-incident.json`) with its time range around the incident, and prints its
  address. `QUANTHEA_URL` points at the server (`http://localhost:3000` by default).

| Source        | Address           | Contents                                                                                                                                                                                                                                                                                                                                                                             |
| ------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Postgres      | `localhost:5433`  | Database `orders`: `customers`, `orders`, `order_items`, `payments`, `refunds`, `deploys`. Users `quanthea_admin` (password `quanthea-dev`) and the read-only `dash_ro` (password `dash-ro-dev`).                                                                                                                                                                                    |
| TimescaleDB   | `localhost:5434`  | The same database as Postgres on TimescaleDB 2.30, with the hypertable `order_events` and the continuous aggregate `orders_per_minute` (`dev/timescaledb`). Same users. Started by `bun run env:up:timescale`.                                                                                                                                                                       |
| Prometheus    | `localhost:9091`  | `http_requests_total{service,env,code}` and `http_request_duration_seconds{service,env,route}`, from a synthetic traffic model.                                                                                                                                                                                                                                                      |
| MySQL         | `localhost:3307`  | Database `orders` (`dev/mysql`): `customers`, `orders`, `deploys` and the view `failed_orders`, one order every five seconds. Same users as Postgres. TLS with a certificate the server makes, which the tests use with `tls: require`. Started by `bun run env:up:mysql`.                                                                                                           |
| MariaDB       | `localhost:3308`  | The same database as MySQL, from the same scripts. Started by `bun run env:up:mysql`.                                                                                                                                                                                                                                                                                                |
| Trino         | `localhost:8081`  | Catalog `orders`: the dev Postgres, read as its owner, so a write would succeed without the connector's read-only transactions. Any user name, no password. Started by `bun run env:up:trino`, with Postgres.                                                                                                                                                                        |
| ClickHouse    | `localhost:8124`  | Database `orders` (`dev/clickhouse`), over HTTP: the same tables and view as MySQL. Users `quanthea_admin`, and `dash_ro`, `dash_ro_2` (`readonly=2`) and `dash_ro_1` (`readonly=1`) with password `dash-ro-dev`. Started by `bun run env:up:clickhouse`.                                                                                                                            |
| Elasticsearch | `localhost:9201`  | The request logs of every service in daily indices `logs-YYYY.MM.DD`, and the player events in `core_events` (`dev/log-seed`), without security. Started and seeded by `bun run env:up:search`.                                                                                                                                                                                      |
| OpenSearch    | `localhost:9202`  | The same logs and player events, from the same seed. Started by `bun run env:up:search`.                                                                                                                                                                                                                                                                                             |
| Loki          | `localhost:3101`  | The same logs, labelled `service`, `env` and `level`, each line the event as JSON (`dev/loki`). Started and seeded by `bun run env:up:loki`.                                                                                                                                                                                                                                         |
| HTTP API      | `localhost:8085`  | A JSON API over the incident (`dev/http-api`): services, deploys, errors over time, a POST search, a status object, and the media the player events play with their title and a thumbnail, described at `/openapi.json`. `/api` routes need `Authorization: Bearer dev-token`; thumbnails do not. Started by `bun run env:up:http`.                                                  |
| InfluxDB 3    | `localhost:8186`  | InfluxDB 3 Core (`dev/influxdb`): the database `telemetry` with `http_requests` (tags `service`, `env`; fields `requests`, `errors`, `p95_ms`) every 30 seconds around the incident. Token `apiv3_quanthea-dev-token`. Started and seeded by `bun run env:up:influxdb`.                                                                                                              |
| Valkey        | `localhost:6380`  | Valkey 9 (`dev/valkey`): hashes `service:*`, sorted sets `errors:by_reason` and `errors:by_service`, the streams `deploys` and `checkout:requests` (one entry a minute), a list and a counter. The default user (password `quanthea-dev`) can write; `dash_ro` (password `dash-ro-dev`) reads only. Started and seeded by `bun run env:up:valkey`.                                   |
| MongoDB       | `localhost:27018` | MongoDB 9 (`dev/mongodb`): database `shop` with `orders` (nested `customer` and `items`, decimal totals, checkout's failures rising with the incident), `deploys` and the view `failed_orders`. `quanthea_admin` (password `quanthea-dev`) can write; `dash_ro` (password `dash-ro-dev`, authentication database `shop`) reads only. Started and seeded by `bun run env:up:mongodb`. |

- Both sources tell one story, the checkout incident: deploy #481 of `checkout-svc` yesterday at
  12:02 UTC, 5xx errors of checkout rising to 8.4% and its p95 latency to about 3 s, failed orders
  and payment errors in Postgres, and the rollback (#482) 36 minutes later. It is the demo, the
  manual test script and the eval fixture all at once.
- `dev/metrics/incident.ts` holds the traffic model. `history.ts` writes the metrics from eight
  hours before the incident until now, which `promtool` backfills into Prometheus on the first
  start; `serve.ts` serves the same model live. The Postgres, MySQL and ClickHouse seeds
  (`dev/postgres`, `dev/mysql`, `dev/clickhouse`) compute the incident from the same instant.
- The index `core_events` holds the events of a media player (`dev/log-seed/core-events.ts`): one
  playback session every twenty seconds from eight hours before the incident until now, on the
  platforms `Web`, `Apple` and `Android`. A session writes a `START`, a `HEARTBEAT` a minute, and a
  `STOP` or an `ERROR`. Each event carries `session_id`, `user_ip` (an `ip` field), the nested
  `session` (player, browser, operating system, device, application, media, start timings, screen)
  and `data` (the error's type, log and block reason, or the playback duration, bitrate, bandwidth
  and stalls). Blocked and unavailable media are business errors, and technical errors rise with
  the incident, most on the web. Its `@timestamp` is mapped as `epoch_millis` only, so it also
  tests that a time range reaches a date field that refuses ISO text. The media come from one list
  (`core-events-catalog.ts`). The seed checks `core_events` by itself, so a server that already
  holds the logs still gets the events.
- Each seed runs once per data volume, around that day's yesterday. So that the incident is always
  yesterday, every `env:up` script first runs `dev/refresh.ts` for its profile: it removes the
  profile's volumes created before today (UTC), with their containers, and the `up` that follows
  seeds them again. `bun run evals` and `bun run dev:seed` stop with what to run when the dev
  Postgres tells of an incident on another day (`dev/freshness.ts`). `bun run evals --search` also
  stops when the dev OpenSearch holds no player events of today.

## 15. Testing and evals

- **Unit** (`bun test`): spec validation, formatter library, variable binding and escaping (with
  injection cases), gate redaction per level, error sanitizing, guardrails, diff, the thread state
  machine, bin retention.
- **Attacks:** a fake OpenID Connect provider (`auth/providers/test/fake-provider.ts`) sends
  wrong nonces, audiences and issuers, expired tokens, `alg: none` and keys it never published,
  and every one is refused. `security.test.ts` stores every kind of secret, then scans the
  database file, its write-ahead log and its shared memory for any of them in clear.
  `docs/SECURITY.md` holds the threat model.
- **Integration** (`bun run test:integration`, after `bun run env:up`): each connector against the
  real service, in `*.integration.test.ts` files. `QUANTHEA_INTEGRATION` names the sets of sources
  they run against: `core` (Postgres, Prometheus), `timescale` (`bun run env:up:timescale`, then
  `bun run test:integration:timescale`), `mysql` (MySQL, MariaDB:
  `bun run env:up:mysql`, then `bun run test:integration:mysql`) or `clickhouse`
  (`bun run env:up:clickhouse`, then `bun run test:integration:clickhouse`) or `trino`
  (`bun run env:up:trino`, then `bun run test:integration:trino`) or `search` (Elasticsearch and
  OpenSearch: `bun run env:up:search`, then `bun run test:integration:search`) or `loki`
  (`bun run env:up:loki`, then `bun run test:integration:loki`) or `http` (the dev HTTP API:
  `bun run env:up:http`, then `bun run test:integration:http`) or `influxdb`
  (`bun run env:up:influxdb`, then `bun run test:integration:influxdb`) or `valkey`
  (`bun run env:up:valkey`, then `bun run test:integration:valkey`) or `mongodb`
  (`bun run env:up:mongodb`, then `bun run test:integration:mongodb`). Every connector kind also runs
  the conformance suite there. A kind ships only with a free server image its tests run against,
  so nothing is written against a service no one can run. CI runs one `integration` job per set.
  `dashboards/checkout-fixture.integration.test.ts` pins the seed's fixture and runs every panel as
  a viewer with no model configured anywhere.
- **Web:** unit tests for the chart adapter, the panel reductions and tables, and the URL state.
  Component tests for the plan card, diff card and variables bar (happy-dom) and Playwright smoke
  tests later.
- **Evals** (`evals/`, `bun run evals`): cases the agent is run on against the dev data. They
  are never part of `verify`, because they cost tokens and are not deterministic. `evals/README.md`
  is their guide.
  - **One shape.** Every case is a fixture (`given`), one act on a surface of the product
    (`input`), checks decided by code, and a rubric a judge reads (`evals/core/case.ts`). The
    surfaces are a dashboard thread, an alert thread, a report thread, a question about a pinned
    dashboard, a panel's explanation, and the questions about a report's run
    (`evals/surfaces/`).
  - **Independence.** Each trial of a case opens the server's services on a database of its own,
    adds the dev Postgres and Prometheus (and, with `--search`, the dev OpenSearch as
    `opensearch-events`), and runs the case's fixture. A fixture is built by the app's services
    and checked by its schemas, with no model call: a pinned dashboard, an answered question, an
    alert thread started from a panel, a thread that already wrote an alert or a report, a report
    with a run (`evals/fixtures/`). No case starts from what another case made.
  - **Buckets.** A capability case asks exactly and has one right outcome, so a failure is the
    product's: the alert and report cases, the cases at schema and metadata only, and the parity
    cases (`evals/cases/parity.ts`, `f01` to `f33`, one per family of panels on the player
    events, run only when `--only` names them). A realistic case asks as a person would and takes
    any reasonable answer: the 13 dashboard questions and the open questions about a dashboard or
    a run. Each bucket has its own headline number.
  - **Checks.** A check is one assertion, pure, so a saved report scores again with no model call
    (`--rescore`). Structure checks say the thing was made and runs. Result checks compare what
    was returned with a truth computed from the dev data on a path of its own
    (`evals/truth/`): a panel's number or its totals per group against plain requests to the dev
    OpenSearch, a report run's headline numbers against the orders counted on the dev Postgres, an
    alert's replay against the incident. Feature checks say the thing has the feature the case is
    about, such as a view's fields or a condition's kind. Legacy checks are patterns over a
    title, a query or a text: each stands in for a rubric or a result check, and counts only
    while the trial has none. A failed gate skips the checks after it (`evals/core/score.ts`).
  - **The judge.** One fixed small model reads a rubric, one sentence at a time, against what the
    case made, written out without the provider or the model (`evals/judge/`). It answers yes, no
    or uncertain with a reason, only when no deciding check failed, and its verdicts are cached
    under everything it was sent, its model and the version of its instructions. `--judge` and
    `--calibrate` compare it with the maintainer's labels in `evals/judge/labels.json`. Without a
    key for it, no judge runs and the legacy patterns decide.
  - **Status and trials.** A trial ends in `pass`, `fail`, `review` (the judge was unsure) or
    `error` (the provider or the harness failed, after one more try): an error and a review are in
    no count. `--trials n` runs a case n times and shows the fraction. A middleware keeps every
    model response in `evals/.cache` under a hash of the model, its settings and the request,
    with the clock fixed at 10:00 UTC for the day and the ids a run makes written as stable
    aliases; a trial after the first, or a named sample set, is part of the key, so trials are
    new samples and the same trial replays (`evals/world/cache.ts`). Cases whose trials disagreed
    are kept in `evals/unstable.json` and set apart by later runs.
  - **Reports.** A report keeps, per trial, each check's outcome, each verdict, the truths, the
    tool calls and what was made, with the models, the judge and the day of the data
    (`evals/report/`). It goes to `evals/reports/` as JSON, as an HTML page, and in evalmark's
    result format with every trial. Its head gives the two bucket numbers, how far the realistic
    count moves by itself, the unstable and the erred cases, and the number as scored before
    rubrics and results. Every saved dashboard and report also gets a layout mark
    (`evals/report/layout-mark.ts`), read from the saved spec with the rows of the server's layout
    check, which stands beside the status and never changes it.
  - **Running them.** `--provider` picks Google (the default) or Anthropic, each with the models
    quanthea suggests for it (`evals/world/providers.ts`). The Evals workflow runs them by hand on
    `main`, for the repository's owner only, on the provider picked or both, one job each, in the
    `evals` environment that holds the providers' keys; each job gets only its own, and the
    judge's key when the environment holds one. Its `search` input starts the search servers too
    and passes `--search`. The summary shows on the run's page, the report is its artifact, and
    the job fails only when the run breaks. Each job records the run with the evalmark action on
    the `evalmark` branch, whose dashboard keeps every run since. The Website workflow copies
    that dashboard to `/evals/` with the action's export mode, and the Evals workflow starts it
    after its runs.

## 16. Quality gates

`bun run verify` runs Biome, remark (`docs:check`: Markdown formatting and links),
dependency-cruiser, knip, `tsc` in each workspace, `bun test`, then the web build. The pre-push
hook runs it. CI (`.github/workflows/quality.yml`) runs the same steps, reports coverage, builds
the Docker image and checks that it serves the app, audits the workflows with zizmor (unpinned
actions, persisted credentials, template injection, broad permissions), and lints commit messages
on pull requests, Dependabot's aside. octocov reports the line coverage of the files the tests load, then
`dev/coverage-areas/` (`bun run coverage:areas`) splits it by workspace, by server module and by
part of the web app, as octocov's custom metrics.
Dependabot proposes updates weekly for the actions, the Bun packages, the dev images and the base
image, each only once it is seven days old (`cooldown`), so a version pulled in its first days
never reaches a pull request.
The Scan workflow (`.github/workflows/scan.yml`) runs on every push and pull request to `main`
and weekly. zizmor audits the workflows. Trivy checks the Dockerfile and `deploy/` for
misconfigurations, and the released image at `:latest` for high and critical vulnerabilities that
have a fix.
Its findings go to the Security tab as SARIF and fail no build. Its jobs use no environment and
no secret.
A PR is mergeable only when the `quality` job is green. Warnings from `no-orphans` are reviewed,
not ignored. Biome's complexity and length limits are errors.

Biome repeats a few boundaries so the pre-commit hook, which runs only Biome, catches them while
editing:

- `bun:sqlite` is refused outside `apps/server/src/db/`, and `ai` and `@ai-sdk/*` outside
  `apps/server/src/agent/` (`noRestrictedImports`).
- The global `fetch`, `globalThis.fetch` and `Bun.fetch` are refused in the server, so an
  outbound call goes through a checked client. The exceptions are the connector kit's HTTP client,
  the gateway fetch, the channels' send, the sign-in provider drivers, the plugin fetches and the
  CLI that hands them their fetch. The rule reads names, so a call through an alias of the
  global object (`const root = globalThis; root.fetch(...)`) still passes it: review catches that.
- `window.open`, `globalThis.open`, `self.open` and the global `open` are refused in the web app,
  so navigation stays in React Router. An alias of `window` passes the rule, as above.

## 17. Releases

The Release workflow (`.github/workflows/release.yml`) runs on demand, from `main` only, one run at
a time (a second dispatch waits for the first):

1. semantic-release reads the Conventional Commits on `main`. `fix` is a patch, `feat` a minor
   version, a `BREAKING CHANGE:` footer a major version. `chore(deps)` and `build(deps)` are a
   patch too, so an update of a dependency the image ships reaches a release. `chore(deps-dev)`
   and every other type release nothing. The release notes list `feat`, `fix`, `perf` and reverts
   only, so a dependency update does not appear in them.
   semantic-release uses its default preset, which does not read a `!` after the type.
2. semantic-release writes the version into the root `package.json`, commits it as
   `chore(release): X.Y.Z [skip ci]`, tags `vX.Y.Z` and creates the GitHub Release with the notes.
   A GitHub App (the release bot, `RELEASE_APP_ID` and `RELEASE_APP_PRIVATE_KEY`) pushes the
   commit, so the ruleset on `main` can stay closed to everyone else.
   The same commit writes the new tag into `deploy/compose.yaml`, so the Compose starting point
   names a release, never `:latest`.
3. The image job builds the image at the tag for `linux/amd64` and `linux/arm64`, with its SBOM and
   a full provenance (`mode=max`) as attestations, and pushes it to `ghcr.io/<owner>/quanthea` as
   `:vX.Y.Z` and `:latest`. A released image is never rebuilt. The sign job then signs it by digest
   with cosign, keyless: the certificate names the Release workflow on `main`, and Sigstore's
   transparency log records it.
4. Before the app's job, the packages job runs semantic-release for the plugin kit alone, from
   `packages/plugin-kit/.releaserc.json` with `semantic-release-monorepo`. It reads only the
   commits that changed `packages/plugin-kit` since the last `plugin-kit-vX.Y.Z` tag, with the
   rules of the default preset: `fix` a patch, `feat` a minor version. A dependency update
   releases the app only, never the kit or the generator. The job builds `dist/` before it mints the
   bot token (`scripts/dist.ts`), and the prepare step writes the cut version into
   `dist/package.json` (`scripts/stamp.ts`, which refuses a major version other than `kitVersion`).
   Then `@semantic-release/npm` publishes `dist` through trusted publishing (OIDC), which signs
   the provenance. It tags the kit and creates its GitHub Release, and makes no commit.
5. The plugin generator follows the same way, after the kit: `packages/create-plugin`, its
   `create-plugin-vX.Y.Z` tags, its `dist/` built with the cut version. Coming after the kit, a
   generator release writes the kit version the kit's run may just have tagged. The app's job
   comes last, so the app's release is the latest one when several release.

The release credentials reach as little code as possible:

- The packages and release jobs run in the `release` environment, which holds the release bot's
  secrets and deploys from `main` only. npm's trusted publisher for both packages accepts only
  that environment. Both hold once the settings below are made.
- The quality workflow gates every commit on `main`, so the release runs no project checks.
  Dependencies install without their lifecycle scripts, and the packages' `dist/` is built before
  the bot token is minted.
- With the bot token, the packages job runs npm, semantic-release and its plugins (dev
  dependencies, at the versions in `bun.lock`), and two project scripts that use Bun alone: the
  kit's `scripts/stamp.ts` and the generator's `scripts/dist.ts`. The generator's `dist/` is built
  again there so it records the kit version just tagged. The TypeScript compiler, which the kit's
  declarations need, runs only before the token exists.
- The bot token carries only `contents`, `issues` and `pull-requests` write. Checkout keeps no
  credentials: semantic-release pushes with the token in its environment.
- Of the jobs that run project code, only the packages job can request an OIDC token, which npm
  trusted publishing needs. The sign job requests one for cosign and runs no project code. npm is
  installed at an exact version.
- Every action is pinned to a commit SHA, with its version in a comment. The Dockerfile pins its
  base image and its syntax frontend by digest, with the tag beside it. Dependabot updates both.

### Nightly images

The Nightly workflow (`.github/workflows/nightly.yml`) builds an image of `main` to try before a
release. It runs every night at 03:00 UTC when `main` changed in the last day, and on demand. It
builds only a commit the Quality workflow passed on, the same way as the release (both platforms,
SBOM, provenance), and pushes it as `:nightly`, which moves to each build, and `:main-<short sha>`,
which stays on its commit. It never pushes `:latest` or a version tag. The sign job signs it by
digest with cosign, keyless, naming the Nightly workflow. The image's `/api/health` reports the last
release's version, since no release is cut; its `org.opencontainers.image.version` label says
`main-<short sha>`.

### Settings outside the repository

The workflow names the `release` environment and checks the branch, but a dispatch from another
branch runs that branch's copy of the workflow, which can drop both. Three settings, made once
in GitHub and npm and never by a commit, enforce the protection:

1. In the repository's environments, the `release` environment exists and its deployment branch
   policy allows `main` only. GitHub creates a missing environment on first use, unprotected.
2. `RELEASE_APP_ID` and `RELEASE_APP_PRIVATE_KEY` are secrets of the `release` environment and
   are deleted from the repository's secrets, which every branch can read.
3. The trusted publisher of `@quanthea/plugin-kit` and of `@quanthea/create-plugin` on npm names
   the Release workflow and the `release` environment.

Without them the release still works, with none of this protection.

The root `package.json` holds the app's version. `/api/health` reports it. The app's semantic-release
reads `v*` tags only. The workspace `package.json` files stay at `0.0.0`, because `bun.lock` records
their versions and a bump there would break `bun install --frozen-lockfile`.

The kit's version lives in its `plugin-kit-v*` tags and on npm, never in a `package.json` in the
repository, so a kit release changes neither `bun.lock` nor `main`. Its major version equals
`kitVersion`. During 0.x, the kit's commit analyzer reads a `BREAKING CHANGE` footer as a minor
version, because the footer of an app commit that also touches the kit marks a break of the app.
Going to 1.0 is a deliberate breaking release, with `kitVersion` set to 1 and that rule removed.

### The website

The Website workflow (`.github/workflows/site.yml`) builds `apps/site` and deploys it to GitHub
Pages, on a push to `main` that touches the site, `docs/`, the tokens or `packages/shared`, after
an app release, and on demand. The Release workflow starts it on `main` after an app release, so
the footer shows the new version: a release event would run it on the tag, which the
`github-pages` environment refuses. The site is static: its pages, the user docs read from `docs/` in place
(getting started, deployment, the configuration file and the environment variables, the user guide
and the administration pages of `docs/guide/`, connectors, and the plugin packages' READMEs; the
specs, the internals and the project's policies stay on GitHub), the Pagefind search index (searched
from the header of every doc page), the sitemap, `robots.txt` and the `llms.txt` files are all built
from the repository. The site runs on Astro 7 with the remark pipeline (`@astrojs/markdown-remark`)
rather than Astro's own Markdown processor, since the docs' links, titles and scheme images are
remark plugins. A doc's screenshots come in pairs, `<name>-light.webp` and `<name>-dark.webp`,
marked with GitHub's `#gh-light-mode-only` and `#gh-dark-mode-only`; the site's
`remark-scheme-images.ts` turns the marks into the classes that show each in its scheme. `bun run
screenshots` (`dev/screenshots/`) takes them: it starts an instance on the dev data, with
Anthropic as the model or Gemini with `--provider gemini` (`models/<provider>.yaml`, put beside
`quanthea.yaml` in a configuration directory), fills it through the real agent once (the shop's
definitions first, then dashboards whose prompts name each panel's chart), and shoots every
screen in both schemes. The site's address and base
path are the ones GitHub Pages gives (`actions/configure-pages`): the custom domain set in Settings
→ Pages, else the repository's path; the `SITE_URL` and `SITE_BASE` repository variables override
them. Pull requests deploy nothing. The build fails on a broken internal link, a page without a
unique title, description, canonical address or OpenGraph tags, or a product fact
(`apps/site/src/data/facts.ts`) that no longer matches the connector and channel registries and the
allowed series types.

**Versions of the docs.** The repository holds the current docs only. Before each build and the dev
server, `apps/site/scripts/versions.ts` reads the release tags, keeps the latest patch of each minor
from v0.3 on, and extracts each one's `docs/` and plugin READMEs with `git archive` into
`apps/site/.versions/<vX.Y>/`, which git ignores; an image identical to the current one becomes a
link to it, so Astro builds one file for both. Today's site renders every version
(`src/lib/versions.ts`): the latest release at `docs/`, an older one at `docs/vX.Y/`, and `main` at
`docs/next/`. A version's links stay in it, and its links to other repository files go to its tag on
GitHub. A version menu tops the docs navigation, in the sidebar and in the phone's menu: `next`
first, then the releases, newest first. It leads to the same page in another version, or to that
version's docs home when it lacks the page, and closes on a press outside or Escape. Pages of `next`
and older releases carry a banner and name the latest's page as canonical; the sitemap lists the
latest only. Search is per version:
`scripts/search-index.ts` writes one Pagefind index per version (`pagefind/` for the latest,
`docs/vX.Y/pagefind/` and `docs/next/pagefind/` for the others), and each page searches its own. The
Website workflow checks out the whole history so the tags are there, and runs after every app
release, so a new minor's docs appear with it.
