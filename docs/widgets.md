# Widgets of your own

Part of #768, #770 and #993. This page describes the format of a widget, for whoever shows one or lets a model write one. How a widget
is made, saved and changed is in [permissions](permissions.md#widgets-of-the-users-own-768-770).

A widget is a **description**: data that says what to look up and with which parts to show it. It has no code. The computer
turns it into **values**, and whoever shows the widget only draws those. The desktop app does that now. There is no phone app yet, but
the description and its values are made so that one can take them as they are: it needs to know nothing of One DB.

It is the widget of a dashboard (`DashboardWidgetSpec`) with more kinds and a longer query, and is kept in the same table,
`dashboards`. A row with a `version` is a widget, and one without is a dashboard. The types are `WidgetSpec` and `WidgetPart` in
`packages/core/src/types.ts`, and everything else is in `packages/core/src/widgets/`: `readWidget` checks a description,
`widgetValues` looks it up, and `widgetAdds` says in what a changed one goes beyond the one before.

## Asking for a card

Type “Show this week’s usage by model on my dashboard” in Home or its floating chat. You can also choose the same
example under **Add a card**, change the draft and send it. Solum recognizes common requests for usage, a clock or
tasks locally in English, Korean and Japanese. Other requests use the usual Home model and sharing settings.

The preview reads this workspace. **Add to the first screen** saves the card. If an equivalent card is already there,
the preview shows its name and offers to bring it back if it is hidden. For example, “I want to see Usage on my dashboard”
matches the built-in seven-day summary. The card menu lets you edit the name, size, period or grouping of a custom usage card.

## The description

```json
{
  "version": 1,
  "title": "Bills this month",
  "size": "medium",
  "parts": [
    { "kind": "progress", "query": { "types": ["task"], "tags": ["bills"], "when": { "by": "due", "in": "this_month" }, "limit": 1 } },
    { "kind": "check_list", "query": { "types": ["task"], "tags": ["bills"], "when": { "by": "due", "in": "this_month" }, "sort": "due", "limit": 10 } }
  ]
}
```

| Field | What it is |
| --- | --- |
| `version` | `1` |
| `title` | Its name, at most 60 characters |
| `size` | `small`, `medium` or `large`: a quarter, half or all of the width of the first screen, until somebody gives the card another size there. A change of `size` gives it this width again |
| `parts` | 1 to 6 parts, shown one below the other |

Every part has a `kind`. It can have a `title`, and a `tone`: `neutral`, `info`, `success`, `warning` or `destructive`. Those are the states that
the app has colors for, and there is no other color.

| `kind` | Shows | Needs | Can have |
| --- | --- | --- | --- |
| `kpi` | A number: how many there are | `query` | |
| `usage` | Model requests, failures and reported or estimated tokens in Solum | `period`, `groupBy` | |
| `record_list` | A list | `query` | |
| `check_list` | A list of tasks with check boxes | `query` | |
| `progress` | What is done of all | `query`, without `statuses` | |
| `chart` | A count for each day | `query` with `when` | `style`: `bar` or `line` |
| `clock` | The time | | `zone`, such as `Asia/Tokyo` |
| `countdown` | The time until a date | `to`, as `2030-12-24` or `2030-12-24T18:00`, or else a `query`, for what comes next | |
| `text` | A text of the user's own, at most 500 characters. It is plain text. | `text` | |
| `buttons` | 1 to 3 buttons | `buttons` | |

### Usage

```json
{ "version": 1, "title": "Usage by model", "size": "medium", "parts": [
  { "kind": "usage", "period": "this_week", "groupBy": "model" } ] }
```

Choose `today`, `this_week` (from Monday), `this_month`, `last_7_days` or `last_30_days`. Each period includes today
through the current time on this computer. Choose `total`, `model` or `day` to see the summary alone or with a breakdown.
Only days with requests appear. The preview omits prompts, request details and costs. Usage outside Solum is unavailable.

### The query

| Field | What it says |
| --- | --- |
| `limit` | Always needed, 1 to 20: how many lines a list has at most. A number, progress and a chart count all that fits. |
| `types` | Any of `task`, `event`, `note`, `project`, `artifact`. What was on the screen (`capture`) cannot be asked for. |
| `statuses` | Any of `inbox`, `todo`, `in_progress`, `done`, `archived`. Without it, what is open: neither done nor archived. `progress`, `chart` and a `when` by `done`, `created` or `changed` count what is done, too. |
| `priorities` | Any of `low`, `medium`, `high` |
| `tags` | Any of these, whatever the case |
| `words` | All of these are in the title, whatever the case |
| `when` | A span of days, see below |
| `sort` | `due`, `start` (next first), `done`, `created`, `changed` (newest first), `title`, `priority`. Without it, by the time of `when`, or else what was changed last first. |

`when` is `{ "by": …, "in": …, "days": … }`. The days are those of the calendar of the computer, counted from the day on which the widget is looked at.

- `by`: `due` is the day that something is for: its due date, or when it begins if it has none. The others are `start`, `done`, `created` and `changed`.
  When something was done comes from its history. Without one, as after an import, it is when it was changed last.
- `in`: `overdue` (only by `due`), `today`, `tomorrow`, `this_week` (Monday to Sunday), `this_month`, `next_days` and `last_days`. The last two need `days`, 1 to 31, today included.

An event over several days is there on each of them. A chart counts it on its first day.

### The buttons

| `do` | What a press does |
| --- | --- |
| `check_off` | Marks the first open task of the lists in this widget as done. So the widget needs a `record_list` or a `check_list` with tasks. |
| `write_note` | Opens the quick note |
| `ask_home` | Puts its `question`, at most 300 characters, into the field of the chat. Only the user sends it. |

Each can have a `label`, at most 40 characters.

### What is refused

Anything that is not on this page: an unknown kind, field or value, a script or HTML, an address of the web in any text, a color, a query without
a limit, and a day that there is not. Nothing of such a description is taken, not even its good parts. Every reason says where it is and
what would be right, because it goes back to the model that wrote it:

```
parts[0].kind: "weather" is not known. Use one of: kpi, record_list, check_list, progress, usage, chart, clock, countdown, text, buttons.
parts[1].query.limit: every query needs a limit, from 1 to 20.
```

## More examples

The next task, with a button:

```json
{ "version": 1, "title": "Next", "size": "small", "parts": [
  { "kind": "record_list", "query": { "types": ["task"], "sort": "due", "limit": 1 } },
  { "kind": "buttons", "buttons": [{ "do": "check_off", "label": "Done" }] } ] }
```

What was done on each of the last fourteen days:

```json
{ "version": 1, "title": "Two weeks", "size": "medium", "parts": [
  { "kind": "chart", "style": "line", "tone": "success", "query": { "types": ["task"], "when": { "by": "done", "in": "last_days", "days": 14 }, "limit": 1 } } ] }
```

The days until the next exam, and a line of one's own:

```json
{ "version": 1, "title": "Exam", "size": "small", "parts": [
  { "kind": "countdown", "query": { "types": ["event"], "words": "exam", "limit": 1 } },
  { "kind": "text", "text": "Slow is smooth" } ] }
```

## The values

`widgetValues` gives the finished widget, and so do `GET /api/widgets` and `POST /api/widgets/look`:

```json
{
  "version": 1, "title": "Bills this month", "size": "medium",
  "at": "2030-05-15T10:00:00.000Z", "timeZone": "Europe/Stockholm",
  "parts": [
    { "kind": "progress", "done": 1, "total": 3 },
    { "kind": "check_list", "total": 2, "records": [
      { "id": "…", "title": "Electricity", "at": "2030-05-28", "check": true },
      { "id": "…", "title": "Phone", "at": "2030-05-30T09:00:00.000Z", "check": true } ] }
  ]
}
```

- The parts are in the order of the description, with their `title` and `tone`.
- `usage` has a `total` and `rows` labeled by model or local date. Each has `calls`, `failures`, `tokens`, `estimatedCalls` and
  `unknownCalls`. Tokens include input and output, counting cached input once. A missing token report still counts as a
  request. The view marks partial and estimated counts, and shows “Unknown” if all token reports are missing.
- `at` of the whole says when it was looked up, so that whoever shows it later can say how old it is.
- **Of a record there is only `id`, `title`, one time (`at`) and `check`**: whether it can be checked off now. A date without a time stands for the whole day. The text, the tags, the
  place, the people and the files of a record are never in it. A test holds that.
- `kpi` has `value`. `chart` has `days` with `day` and `count`, each day of the span, also those with none, and `total`. `countdown` has `to`, and `record` when it was
  found by a query. Without `to`, nothing comes up. `clock`, `text` and `buttons` have what the description says, and `check_off` has the `record` that it is about, if there is one.
- A part of a kind that whoever shows it does not know is left out, with a line that a newer version shows it.

## What is not there yet

A phone. When there is one, it needs a right of its own to see widgets and to check off in them, sizes for its lock screen, and a rule for values that are old (#768).
How often real models write a good description is not measured: the twenty wishes in `packages/daemon/src/widgetWishes.test.ts` have made-up answers.
