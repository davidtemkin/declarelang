The abstract base of the two islands — `DOMIsland` (web content) and `AppIsland` (a Declare
program) extend it. Not instantiable: write the island that says what it holds. An island is a
view whose **box is yours and whose inside is a tenant's**: Declare sizes and positions it like
any view (it obeys constraints and layout), and the tenant fills it, with no coordinate sync to
maintain. What lives here is the boundary between the two.

**What crosses, and which way.** Each name says its direction. DOWN: the island lists
names in `provides = ["volume"]`, and each resolves *at the island* the way `provided()`
does — the island's own attribute of that name first (`volume: number = { app.masterVolume }`),
then its ancestors' provisions. UP: the tenant exposes values, and the program reads them
with `island.exposed("pos", 0)`. Each value has one owner — the tenant cannot write what the
island provides, the program cannot write what the tenant exposes — and only data crosses
(numbers, strings, booleans, arrays, plain objects): a class is an identity in one program's
graph and cannot cross. Verbs cross both ways: `post(topic, payload)` down, `onPost` up.

## provides
The names this island offers DOWN to its tenant — `provides = ["dark", "subject"]`. Each
resolves at the island: its own attribute of that name if it has one, else the nearest
ancestor provision (the same walk as `provided()`). A name not on the list is never
offered, however the island is declared. `[]` (the default) offers nothing.

## exposed()
The program's read of a value the tenant EXPOSES — `island.exposed("docH", 0)`. Reactive like
any attribute read. The default types it: an absent value, or one of another kind (with a
console warning), answers the default. With no default an absent value throws, naming it.

## post()
The verb, program → tenant: `post(topic, payload)` delivers to the tenant. Data-shaped
payloads. Dropped with a console note when no tenant is linked. Verbs are consumed once and
never re-readable — "do this", never "this is so"; continuous state belongs on the
provided and exposed values.

## onPost
The verb's inbound half: the tenant's post lands here as `onPost(m: IslandMessage)`, with
`m.topic` and `m.payload`. Declare it like any event handler.
