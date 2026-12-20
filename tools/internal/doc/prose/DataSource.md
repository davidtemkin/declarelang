A `Dataset` whose value arrives over HTTP — a reactive remote resource. The one thing to
know: **`fetch()` is explicit — a DataSource does not auto-load** (`autoFetch = true` is a
deliberate opt-in for reactive addresses, not the default). Call it when the data
should load (typically `onInit`, or on a user action); value and flags then settle
*together*, a frame ahead, so a constraint reading `.loaded` and one reading `.value`
never disagree. Read the lifecycle through constraints — `.loaded` for the value, `.loading`
and `.failed` for the request, `.value`, `.error` — none are settable attributes;
`clear()` returns it to never-fetched. The
response is parsed JSON by default; `format = "text"` fetches textual material instead —
a Markdown article, a source file — as one string (see `format`).

```declare
weather: DataSource [ url = { `/api/weather?zip=${zip}` } ],
onInit() { this.weather.fetch() },                       // nothing loads until you ask
report: View [ visible = { weather.loaded },
    datapath = { weather.value?.rss?.channel } ]         // :paths below read the response
```

## format
What the fetched bytes **are**: `"json"` (the default) parses the response and tags it for
`:path` navigation; `"text"` delivers the raw bytes as **one string** in `.value`. Text is
a first-class material, not a detail — it is how an authored Markdown file is loaded
*directly*, with no JSON wrapping beside it: consume it whole, `text = { article.value || "" }`.
A string has nothing to navigate into, so the structural machinery — `datapath`, `:path`,
`schema`, `<->` — does not apply to a text source; the lifecycle (`fetch()`, `.loading`,
`.loaded`, `.failed`) is identical. Loaded text renders clean through `Markdown`: HTML
comments in the file are annotation, and annotation never renders.

```declare-fragment
article: DataSource [ url = "guide.md", format = "text" ],
doc: Markdown [ visible = { article.loaded }, text = { article.value || "" } ]
```

`"bytes"` delivers the body as a `Uint8Array` — data the program reads itself, a level
file or a recording's samples. Pictures, sounds and video are not this: `Image`, `Audio`
and `Video` load their own.

## url
The resource's address (`ResourcePath`): a path relative to the app's folder
(`"data/events.json"`), or a full address; `ResourcePath(path, true)` names a file beside
the source file it is written in. A program in an island resolves it in its own folder, as it
does alone. A literal or a `{ }` constraint, so the source **re-points reactively**:
change a dependency (a zip, a filter) and the *next* `fetch()` hits the new URL. Setting
`url` does not load on its own — fetching stays explicit unless you opt into `autoFetch`.

## fetch()
Loads (or reloads) the resource from the current `url`, then settles `value` and the
flags **together**, a frame ahead. Loading is a verb you call, not something that happens
to you, so you decide *when* (usually in `onInit`, or on a user action). Calling it again
re-fetches — `loading` for the duration, `loaded` and `value` untouched until the new
data lands. It settles before it sends, so a handler that changes what `url` or `body`
derives from and then calls `fetch()` sends the new request. A later call supersedes an
earlier one, whose reply never arrives: a read is stopped, but a write (`POST`, `PUT`,
`PATCH`, `DELETE`) is not — it was sent, so it may still be carried out, and the runtime
says so. To send writes one after another, call the next from `onLoad`, or wait while
`loading`. It returns a `Promise` that never rejects — a failure
lands in `failed` and `error` — but the flags and `onLoad` are the idiomatic path.

## autoFetch
Fetch unprompted whenever a non-empty `url` arrives or changes, instead of waiting for
`fetch()`. An empty `url` fetches nothing: `url = { app.slug == "" ? "" : … }` waits for
the address.
**Off by default, and the default is the discipline** — explicit loading is what stops a
source firing requests nobody asked for as unrelated dependencies settle. Turn it on when
the address *is* the reactive thing: a detail pane whose `url` derives from the current
selection, where "the URL changed" and "load it" are the same event. With `autoFetch` off,
changing `url` arms the next `fetch()` and does nothing else.

```declare-fragment
detail: DataSource [ autoFetch = true, url = { "/api/issue/" + app.selectedId } ]
```

## method
The HTTP verb — `"GET"` by default; one of `"GET" | "POST" | "PUT" | "PATCH" | "DELETE"`,
checked at compile as a bare value and in a `{ }` body alike. A body-carrying verb (`"POST"`,
`"PUT"`, `"PATCH"`) sends `body` with the request. A DataSource stays a *source* either way: the response lands
in `value` and the flags exactly as a GET's would, so a POST that returns the created
record leaves you reading it like anything else.

## body
The payload for a non-GET `method` — an object or array (JSON-encoded on the way out), or a
string (sent as-is). Ignored on a GET. Like `url` it can be a `{ }` constraint, so the
payload re-derives from live state; also like `url`, changing it sends nothing until the
next `fetch()`.

## headers
Request headers, as a plain record: `headers = { { "x-api-key": app.key } }`. They merge
*over* the ones the source sets for itself, so a JSON `body`'s `Content-Type` is there by
default and an explicit entry overrides it. Like `url` and `body` this is an ordinary
reactive attribute, which is what keeps an authenticated endpoint declarative rather than
imperative — the header re-derives when what it reads changes:

```declare-fragment
api: DataSource [ url = "/graphql", method = "POST", autoFetch = true,
    headers = { { "x-api-key": app.key,
                   Authorization: app.token != "" ? "Bearer " + app.token : "" } },
    body = { { query: app.query } } ]
```

A header whose value is empty (or null) is **not sent**, so that ternary is the whole
"only when signed in" story: no branch, no second source, no imperative re-plumbing when
the token lands. (Changing a header, like changing `body`, sends nothing until the next
`fetch()` — or immediately, if `autoFetch` is on and the `url` changed with it.)

## credentials
How to handle cookies, TLS client certificates, and authentication headers — the
Fetch API's three modes, spelled as tokens.
- `sameOrigin` — the default, send only when `url` shares the page's origin
- `omit` — never send credentials or cookies with the request
- `include` — send cross-origin too, so an app can carry a session
  cookie/header/cert to a separately-hosted authenticated API. This only takes
  effect if that origin's CORS response allows credentials explicitly — a
  wildcard `Access-Control-Allow-Origin: *` cannot combine with it; the response
  must echo back the specific requesting origin instead.

`sameOrigin` is the camelCase spelling of the wire's `same-origin` (a hyphen is
subtraction, so it cannot be a token) — the same translation `blendMode` makes for
CSS's `color-dodge`. Since `url` may be a `{ }` constraint, `include` sends
credentials wherever that expression resolves: keep the address under your own
control.

```declare-fragment
notes: DataSource [ url = "https://api.example.com/notes", credentials = include ]
```

## onLoad
Fires when a fetch settles successfully, after `value` and the flags are consistent — a
handler reading `value` sees the arrived data, never the previous one. Failures do not fire
it; they set `failed` and `error`, and fire `onError`. **You usually do not need this**: any constraint reading
`.value` or a `:path` beneath it already updates on arrival, which is the entire reactive
point. Reach for `onLoad` only when arrival must cause something a constraint cannot express —
focusing the first result, chaining a follow-up fetch, announcing to a screen reader.

A source removed while its write is in flight — inside a sheet that closed, a screen the
person left — hears no answer: the write may still be carried out, but neither `onLoad` nor
`onError` runs. Keep a write's source where it outlives what sends from it.


## onError
`onLoad`'s mirror: fires once each time a fetch fails, after `failed`, `failure`, `error`,
`statusCode` and `errorBody` are set. Read `failure` to choose: try a read again after
`timedOut` or `networkError`, report a `rejected` one. **Showing the failure is not this:** a constraint on `failed` does
that. Reach for it when a failure must cause something, such as sending the next write of a
queue, retrying, or moving focus, so that work following a reply has a handler for each
outcome: `onLoad` for success, `onError` for failure.
## clear()
Returns the source to never-fetched — drops `value` (so `loaded` falls), `error`, and the
request flags, and stops a request in flight. For resetting a search field's results,
cancelling a load the person no longer wants, or releasing a large response you no longer
need.

## loaded
Data is present: `value` is not null. True from the first arrival on and **stays
true through every later fetch** — a refetch (a changed `url` under `autoFetch`, or `fetch()`
again) keeps the last good data in `value` until the new data lands — until `clear()`
empties the source. It is about the value, not the request: `visible = { data.loaded }`
is the screen that shows once there is something to show, and it stays put while the
data refreshes.

## loading
A request is in flight — the attribute to hang a spinner on. Independent of `loaded`: a
source is `loaded && loading` for the whole of a refresh, the old data showing and
the new on its way.

## failed
The last request, or its schema check, refused. Read `error` for the one-line reason,
`statusCode` and `errorBody` for what the server actually said. `value` is untouched, so
a failed refresh leaves the source `loaded && failed` — the last good data still
showing, with a reason beside it. The next `fetch()` clears it.

`onLoad` answers success, and `failed` answers the rest. Show a failure with a constraint
on it (`visible = { app.save.failed }`, `text = { app.save.error }`); to act once when a
request is refused — move focus to the field the server named, put back what it turned
down — declare `trackChanges = ["failed"]` and an `onChange` on the source, and act when
`failed` is true. Each refusal is a change, a second one included, since every `fetch()`
clears it first.

## failure
Why the last request failed, as one of a closed set — what to do next differs by kind, and
for a write (`method` other than GET), so does whether it was carried out:

| `failure` | what happened | a write was |
|---|---|---|
| `none` | nothing failed | — |
| `unsent` | the request could not be made: a malformed address, a header or method the platform refuses | not carried out |
| `rejected` | the server said no: a 4xx, with `statusCode` and `errorBody` saying why | not carried out |
| `serverError` | the server failed: a 5xx, a gateway's 502, 503 or 504 among them | **unknown** |
| `networkError` | no answer came: the address could not be reached, the connection broke, a secure connection could not be made, or the browser blocked it (a cross-origin reply without the headers that allow it, mixed content) | **unknown** |
| `offline` | as `networkError`, while the platform says it is offline | **unknown** |
| `timedOut` | nothing arrived for `timeout` seconds | **unknown** |
| `unreadable` | the server said yes (a 2xx), but the reply could not be used: not JSON when JSON was asked for — an HTML page served with 200 — or not matching `schema`, or it stopped arriving | **carried out** |

An unknown outcome is said as one: don't send a write again blindly, check first, since the
server may already have done it — unless it is safe to repeat. A browser hides why a
network error happened, and hides a refusal's status from a cross-origin reply that does not
allow it, so a server's no can arrive as `networkError`. A reply of 200 that carries an error
list (a GraphQL server's `errors`) is a success here: catch it with `schema` or in `onLoad`.
A 202 means the server accepted the work, not that it is done.

## timeout
How many seconds a request may go with **nothing arriving** before it is given up as
`timedOut` — no connection, no reply, or a gap while the reply streams in. It is silence,
not total time: a large reply that keeps arriving never times out. 60 by default; `0` waits
without limit, for a long poll. A page can't see an upload's progress, so for a write the
wait includes sending the body and the server's work: a large upload or a slow operation
sets a longer `timeout`.

## error
Why the last fetch failed, as one line for a developer — an HTTP status, a transport message,
or the schema mismatch with its pointed path. `null` when nothing has gone wrong. In a
production build it is a code with its values (`declare-help` gives the sentence back), so it
is never words to show a person: show the program's own, chosen by `failure`. The server's
own account is `errorBody`.

## statusCode
The HTTP status of the last reply — `404`, `422`, `200`. **`0` means no reply arrived**:
nothing asked yet, or the request never reached a server at all. That distinction is the
point of the attribute, since it separates "retry" from "report" without parsing `error`.

## errorBody
What the server said when it refused — parsed if it was JSON, the raw text otherwise,
`null` if the body was empty. This is the part that names *which* field failed or *when*
the rate limit resets; a refusal reported as a status number alone throws it away.
`value` is untouched by a failure, so the last good data is still there. With `errorSchema`
it is typed as that shape, so a handler reads `errorBody.message` with no cast.

## errorSchema
The shape a refusal's body is declared to have, as `schema` declares the value's:
`errorSchema = Problem` with `schema Problem [ message: string, problems[]: [ field: string, message: string ] ]`.
`errorBody` is then typed as `Problem`, read with no cast, and checked when it arrives: a
body that does not match is not handed over (`errorBody` is `null`), and `error` says where
it differs. Declare it once on a class every request to the service extends.

## responseHeaders
The headers of the last reply, as a record with lowercased names —
`data.responseHeaders["etag"]`, `["link"]` for the next page, `["retry-after"]` on a refusal.
Set with `statusCode` on every reply, a refusal's included; `null` before one, and after
`clear()`. Which headers a browser lets a page read from another origin is that server's
to say (its `Access-Control-Expose-Headers`).
