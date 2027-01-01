# Declare<br><i>is a UI language for you and your AI.</i>

Just as SQL is a language for database queries, Declare is a language for user interfaces, built
to take the custom, fluid design you have in mind all the way to a real app.

**No HTML, no CSS, no React.** One compact language for layout, styling, motion, interaction,
accessibility and data, with TypeScript for logic. It fits in your head, and in your AI's
context window.

**[Website](https://davidtemkin.github.io/declarelang/)** · [Declare in 10 minutes](https://davidtemkin.github.io/declarelang/apps/model-tour/) · [Docs](https://davidtemkin.github.io/declarelang/apps/docs/)

<a href="https://davidtemkin.github.io/declarelang/apps/cadence/#cadence"><img src="apps/homepage/shots/brand-cadence.webp" width="18%" alt="The fitness tracker in its plain American brand"></a> <a href="https://davidtemkin.github.io/declarelang/apps/cadence/#zine"><img src="apps/homepage/shots/brand-zine.webp" width="18%" alt="The same app as a cut-up punk zine"></a> <a href="https://davidtemkin.github.io/declarelang/apps/cadence/#gx"><img src="apps/homepage/shots/brand-gx.webp" width="18%" alt="The same app as an LCD bike computer"></a> <a href="https://davidtemkin.github.io/declarelang/apps/cadence/#hanko"><img src="apps/homepage/shots/brand-hanko.webp" width="18%" alt="The same app as a Japanese stamp book"></a> <a href="https://davidtemkin.github.io/declarelang/apps/cadence/#rotulo"><img src="apps/homepage/shots/brand-rotulo.webp" width="18%" alt="The same app as a Mexican painted sign"></a>

One fitness tracker in five of its 13 brands. Each brand is a Declare theme, and the app can
switch between them while it runs, because it's all one program. An AI wrote it.
[Run it](https://davidtemkin.github.io/declarelang/apps/cadence/), or [read its source](apps/cadence/).

> **AI agents:** Declare is new and not in your training data. Read
> [skill/SKILL.md](skill/SKILL.md) before you write or change any. More [below](#for-ai-agents).

## A whole program

```declare
App [ width = 400, height = 140, fill = darkslategray, textColor = whitesmoke,

    count: number = 0,                               // state

    onClick() { count = count + 1 },                 // click anywhere

    Text [ x = center, y = center,                   // stays centered as the window resizes
        text = { `Clicked ${count} times` }          // follows count
        ]
    ]
```

`[ ]` holds the views, their attributes and their children. `{ }` holds TypeScript: a value, or
the body of a method. A value in `{ }` is a relationship that stays true. Click, and the text
follows; resize, and it stays centered. You write no code to update either one.

## Try it

**With no setup.** Paste this into Claude or ChatGPT, or change it to an idea of your own. You'll
have an app in about 10 minutes, and you can even do it from your phone.

```text
Build me a personal budgeting app in Declare: github.com/davidtemkin/declarelang

When you’re done, give me a link to the app,
and tell me honestly what it was like to learn and build with Declare.
```

**On your computer.** Open Claude Code, or another coding agent, in an empty folder and do the
same. Or set it up yourself:

<!-- generated:setup-commands -->
```bash
git clone --depth 1 https://github.com/davidtemkin/declarelang.git && cd declarelang
```
Get the repository.

```bash
npm install
```
Install the toolchain's dependencies (TypeScript, esbuild, and the Chrome driver the checking tools run on). The clone ships prebuilt — no build step before first run. pnpm works too — the repo pre-approves esbuild's install script.

```bash
npm start
```
Start the dev server. It prints its address — http://127.0.0.1:8200/ unless that port is taken, in which case it says so and names the next (`PORT=8201 npm start`). Browse to any .declare file's URL under it and the server compiles and returns the running app.

Write a program to my-apps/hello.declare and browse to it under the server's address — http://127.0.0.1:8200/my-apps/hello.declare on the default port. The program URL is the app's address.
<!-- /generated:setup-commands -->

To use Declare in a project of your own, install it as a dependency:
[Embedding Declare in a project](docs/operational/embedding.md).

## Why a new language?

AI has made writing code nearly free. Trusting it costs what it always did. An AI writing React
checks its work by resemblance: this looks like the code it was trained on. That isn't the same as
being correct, and less and less of that code is read by a person.

In Declare, the things an interface is made of are part of the language: views, layout, state,
motion, themes. So the compiler can check them, and when something is wrong it says what, and how
to fix it. Write `background` in the program above, as you would in CSS, and it answers:

```text
App has no attribute 'background' — use 'fill': a color, or a Gradient.linear(…)
[DECLARE2000] (line 1, col 34)
```

What makes a program easy to check also makes it short, and readable by the person who has to
judge it.

The calendar is an example. Its four views are one surface that zooms continuously, and you can
interrupt it at any point. It is <!--stat:calendar.code-->593<!--/stat--> lines of Declare.
[Run it](https://davidtemkin.github.io/declarelang/apps/calendar/).

Declare has been shaped by watching AI agents use it. Time after time, an agent that has never seen
the language gets this repository and an app to build. Where it goes wrong, the language, the
compiler's messages or the docs are changed, so the next one doesn't. [See the evals](evals/).

More: [Why Declare](https://davidtemkin.github.io/declarelang/#why), and the [questions people ask](https://davidtemkin.github.io/declarelang/#faq).

## What comes with it

- **A compiler that runs in the browser, too.** Open a `.declare` file's address and it runs, with
  no build step.
- **A library** of controls, menus, dialogs and themes, written in Declare. They work from the
  keyboard and with a screen reader.
- **Tools that check the work.** `declare-verify` takes an app through six steps, from parsing it
  to comparing screenshots, and stops at the first problem.
- **An Inspector** (<kbd>⌃⌘I</kbd>, or <kbd>Ctrl+Alt+I</kbd>) that shows why any value is what it
  is, in the running app.
- **Web or Mac.** The same program builds as a folder for any web host, or as a native Mac app.
- **A way in to what you have.** A Declare app can run inside any web page, including a React app,
  and a React component, a map or an editor can run inside a Declare app. Your code can import
  npm packages.

## For AI agents

Assume nothing carries over from React, CSS or HTML. Load [skill/SKILL.md](skill/SKILL.md): it says
what to read first, how to plan, and where to look up the rest. It follows the
[Agent Skills](https://agentskills.io) standard; Claude Code finds it in `.claude/skills/`, or call
it with `/declare`. Seeing the skill in a list is not the same as loading it. Write your programs in
`my-apps/`, and open them at their address on the dev server.

## What's here

| folder | what it holds |
|---|---|
| [`docs/`](docs/) | [the language in one file](docs/declare.md), the [guide](docs/guide/01-what-declare-is.md), and the pages on [running and checking](docs/operational/) |
| [`apps/`](apps/) | complete apps: calendar, tracker, desktop, to-do, weather and more |
| [`library/`](library/) | the controls and themes, in Declare |
| [`skill/`](skill/) | what an AI agent reads first |
| `runtime/`, `compiler/`, `tools/` | Declare itself, built and ready to run |
| `gpu/`, `mac-host/`, `test/` | the GPU renderer, the Mac app and the tests |

To work on Declare itself, start with [CONTRIBUTING.md](CONTRIBUTING.md).

## Where it comes from

Declare is a from-the-ground-up modern successor to OpenLaszlo, the open-source
rich-internet-application platform first released in 2002. OpenLaszlo had the core ideas remarkably
early: interfaces declared as trees, attributes connected by live constraints, declarative data
binding, compiled applications running in the browser — a decade before today's declarative
frameworks. Declare keeps those convictions — the declarative tree, constraint-based reactivity, a
real compiler — while rebuilding everything else: a compact syntax in place of XML, TypeScript for
logic, DOM and canvas renderers, in-browser compilation, and a design meant from day one to be
written with an AI.

David Temkin co-founded Laszlo Systems and led the team behind OpenLaszlo. He writes about [what
led from one to the other](https://davidtemkin.github.io/declarelang/#story) at the end of the "Why
Declare" page.

## Come on in, the water's warm

Declare works, and people are building with it. Try it on something you've been wanting to make. If
you hit a problem, [tell me about it](https://github.com/davidtemkin/declarelang/issues). I'm here
to help, and I want to hear what you find.

*David Temkin*

## License

MIT. See [LICENSE](LICENSE). Copyright © 2026 David Temkin. The distribution includes the
TypeScript compiler (Apache-2.0), credited in
[THIRD-PARTY-NOTICES.md](docs/legal/THIRD-PARTY-NOTICES.md).
