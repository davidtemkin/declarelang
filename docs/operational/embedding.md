# Embedding Declare in a project

`my-apps/` is fine for a first program, but it puts your code inside Declare's tree.
Real work is the other way around: the app lives in *your* project, next to the back end
it talks to, in your git — and Declare is a tool the project uses, updated on your
schedule. This page is how.

The whole thing is one idea: the server serves **two directories**, and which one answers
a URL is decided by the front of the URL. Your project is one; the Declare installation is
the other. Nothing merges, nothing is copied.

## The two directories

Run the dev server from inside your project and it prints exactly what it is serving:

```
Declare dev server → http://127.0.0.1:8200/

  mounts
    /          →  .                                   (your project)
    /declare/  →  node_modules/declarelang            (platform)
  proxy
    /intent  /data   →  http://127.0.0.1:8000
  build cache
    declare-cache/cache/builds

  config: declare.json
```

Read the mounts top to bottom. A URL that starts with `/declare/` is served from the
Declare installation; everything else is served from your project. That is the entire
rule — a URL belongs to exactly one line, and the banner shows you which.

- **Your app** is at its own path. `frontend/shop.declare` is `/shop.declare`, and a
  program in a subdirectory, `frontend/admin/admin.declare`, is `/admin/admin.declare`
  (or `/admin/`). Take the file's path in your project, put a slash in front.
- **The platform** — the runtime, the class library, the boot bundle — is under
  `/declare/`, served straight from the installation. Your app boots it from there without
  your project holding a copy. The distro's own example apps are there too, so
  `/declare/apps/calendar/` runs the calendar for reference.

There is no separate URL syntax for "my code" versus "the platform." Both are ordinary
program URLs; the prefix is the only difference, and it names a directory, nothing more.
Every request type — [`?viewer=`, `?extract`, `?build`](declare-docs:operational:dev-server) —
works the same in either.

## `declare.json` — its location is your project

The config file marks the project root the way `tsconfig.json` or a `vite.config` does: you
do not tell the server where your project is, you put a file in it. The server walks up
from where you run it, finds `declare.json`, and mounts that directory at `/`.

```json
{
  "proxy": {
    "/intent": "http://127.0.0.1:8000",
    "/data":   "http://127.0.0.1:8000"
  }
}
```

That is a complete, useful config. With no `declare.json` anywhere above you, the server
runs in **distro mode** — the root and the platform are both the Declare installation,
which is what `npm start` in the distro has always done. Embedding is the same server with
the root pointed somewhere else.

Fields, all optional:

| field | default | what |
|---|---|---|
| `proxy` | none | `{ "/prefix": "http://host:port" }` — forward these prefixes to a back end |
| `root` | the config's own directory | serve a subdirectory as the root instead |
| `platformPrefix` | `/declare/` | rename the platform prefix if your project already uses `declare/` |
| `mounts` | none | extra `{ "/prefix": "dir" }` mounts, e.g. a shared design system |
| `port` | `8200` | the port |

Flags override the file, so `--root`, `--proxy /p=URL` (repeatable), and `--port` work for a
one-off without editing anything.

## What Declare writes, and where

Everything Declare's tools write for themselves goes in one folder, `declare-cache/`,
in your project beside `node_modules`: the dev server's `?build` output, the checking
tools' compile cache, the Chrome profiles `declare-verify` drives, and each run's scratch.
Delete your project and it all goes with it. Delete the folder and nothing is lost but
some recompiling. The folder carries its own `.gitignore`, so git never sees it.

- **`cache/`** is kept between runs and held to 256 MB in all. Past that, the least
  recently used entries go. Entries made by an earlier version of Declare go as soon as
  the new version is in use. To set another limit, give `DECLARE_CACHE_LIMIT_MB`.
- **`tmp/`** holds each run's scratch, removed when the run ends. If a run is killed
  outright, the next tool to start removes what it left. What a tool keeps there between
  runs goes after a week unused.

Outside the project, three things are the machine's: Chrome for Testing, which the
checking tools drive, is installed once in `~/.cache/puppeteer`; on a Mac it keeps a crash
database for the whole machine (`~/Library/Application Support/Google/Chrome for
Testing/Crashpad`), which no flag moves or turns off; and npm keeps its own download cache.

## Getting the platform into your project

The installation under `/declare/` is an ordinary dependency — the Declare distribution,
fetched, not copied by hand. Because the distro ships its build outputs committed, there is
no build step on install.

```json
{
  "devDependencies": { "declarelang": "github:davidtemkin/declarelang" },
  "scripts": {
    "dev":   "declare-dev",
    "build": "declarec shop.declare -o ../server/static/shop"
  }
}
```

`npm install` pulls it into `node_modules/declarelang`; `npm run dev` starts the server.
To hold a release rather than the newest commit, end the line with its tag, `#v` and the
version; the current release is v<!--stat:version-->0.7.2<!--/stat-->.
With pnpm, approve esbuild's install script when it asks (`pnpm approve-builds`).
Either way the version is pinned per project: your project decides when to update, and a
teammate gets the same version from the lockfile. To update, name the new release in one
command, which moves the line and the lockfile together (`<version>` is the release, such as
the current one above):

```bash
npm install -D "declarelang@github:davidtemkin/declarelang#v<version>"
```

Editing the line by hand and running `npm install` is not enough: the lockfile still holds the
old commit, so the old release stays installed, with no warning. The command writes the line
in npm's own spelling (`github:…#v<version>`, whatever spelling it had) and formats
`package.json` as npm does. After an update, `npx
declare-changes` lists what to change in a program written for the release before. The
installed copy is never edited; treat it exactly like any other dependency.

The package installs one command per job: `declare-dev` runs the dev server, `declarec`
packages a program for production, and `declare-verify`, `declare-format` and `declare-help`
check, format and explain. Each runs from npm scripts, from `npx`, or from a shell.

## Running it — two processes

The standard back-end-plus-front-end local stack. Your API on its own port, the Declare
server proxying to it:

```bash
# terminal 1 — your back end
uvicorn server.app:app --port 8000

# terminal 2 — the front end, from your project dir
npx declare-dev
```

Edit a `.declare` file, reload, the change is live — [the dev loop](declare-docs:operational:dev-server)
is identical to the distro's. `declare-dev` is `node_modules/declarelang`'s dev-server command; the plain
form that never depends on PATH is `node node_modules/declarelang/server/index.mjs`.

## The proxy, and why it is not about CORS

The proxy forwards chosen URL prefixes to your back end, so `/intent` and `/data` are served
by uvicorn while everything else is served by Declare. A back end can already send CORS
headers, so this is not what the proxy is for. The point is that **your app's source holds
relative URLs**:

```
data: DataSource [ url = "/data/v8/catalog.jsonl" ]
```

In dev the proxy forwards that to the back end; in production, where the UI and the API
really are one origin, the identical compiled app fetches the identical URL. No
environment-specific addresses in source, no build-time rewriting. It also keeps
[static extraction](declare-docs:operational:dev-server) working — the crawl path refuses an
absolute cross-origin `DataSource` by design, so same-origin data is what an app can be
extracted from.

The forward is a stream, so Server-Sent Events and other streaming responses pass through
untouched — relevant when an endpoint grows a streaming variant. WebSocket upgrades are
proxied too.

## Building for production

The dev server compiles on request; for deployment you ship a build instead, so no compiler
is on the critical path. [`declare build`](declare-docs:operational:building) precompiles one
app to a self-contained static directory — an `index.html`, a content-hashed `app.<hash>.js`,
and your data assets — with the runtime bundled in and everything else tree-shaken out.

```bash
declare build shop.declare -o ../server/static/shop
```

Nothing named `declarelang` appears in that output: Declare is a build-time tool, like a
compiler, and the deployable is just static bytes. A small deployment mounts the directory
with the back end's own static file serving; a larger one moves it to nginx or a CDN with no
change to the app or the API. The `?build` request serves the same artifact live during dev,
addressed by the program's own URL (`shop.declare?build` → `/build/shop/`), cached per source
so a rebuild only pays for what changed.

## In a larger page

Everything above serves an app as its own page. To put one **inside** a page —
a live widget between paragraphs of ordinary HTML — give it a sized element
marked `data-declare-embed` and boot into it:

```html
<div id="host" data-declare-embed style="width: 420px; height: 240px"></div>
<script type="module">
  import boot from "/declare/bundles/declare-boot.js";
  boot({ main: "/widgets/configurator.declare" });
</script>
```

The marker is the contract: the app fills the element instead of the window
and leaves the page's background, scroll, title, URL, and history alone — and
an untouched page books no animation frames (the host is notified on writes;
nothing polls). For **several apps on one page**, pass each boot its element
(`boot({ main, host: element })`); each tenant keeps its own input and asset
directory. `boot()` resolves to the page's handle on the app (also on
`element.__declareTenant`), and the page hosts the app in an island's words:
`boot({ provides })` and `tenant.provide(name, value)` feed values in,
`tenant.exposed(name, default)` reads what it exposes (watch it with
`observe(() => tenant.exposed(…), cb)`), `boot({ onPost })` and `tenant.post`
carry messages, and `boot({ onNavigate })` takes over the app's `openURL` /
`openWindow` for your own router. The guide's
[Embedding](declare-docs:guide:embedding) chapter walks all three
embedding directions — app-in-page, web content in an app (`DOMIsland`), and
app-in-app (`AppIsland`).

## Where next

- [The dev server](declare-docs:operational:dev-server) — the full request surface, the same
  in embedded mode.
- [Building for production](declare-docs:operational:building) — `declarec` flags and the
  deploy shapes.
- [Getting started](declare-docs:operational:getting-started) — if you have not run the
  distro itself yet, start there.
