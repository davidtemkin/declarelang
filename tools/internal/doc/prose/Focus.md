The focus service: what a program asks of focus from any `{ }` body — `Focus.focus(this)`,
`Focus.byKeyboard()`. Where focus is, is a state: `app.focusedView` (the focused view, or
`null`), a view's `containsFocus` (focus is on it or inside it), and `app.focusGeometry`
(the focused control's live outline, what a focus ring follows), read in a constraint and
watched with `onChange` like any attribute.

## focus()
Moves keyboard focus to a view — **the only way to move it**; assigning a control's
`focused` does not. The call every control makes on pointer-down, so that the keyboard
picks up where the pointer left off. A view inside a pane is scrolled into view as it
takes focus. Focusing a view that can't take focus leaves focus where it is, and says so once in the console. So does focusing one inside a hidden view, where focus can't stay: focus it once that view is shown. A `quiet` view can take it.

```declare-fragment
onPointerDown() { Focus.focus(this) }
```

## blur()
Clears focus entirely, so nothing holds it.

## next()
Moves focus to the next view in traversal order — what Tab does, callable directly when a
control wants to advance focus itself (a field that moves on Enter). `next(past)` steps
over `past` and everything in it: an overlay closing, still on screen while it animates
away, is no place to move to.

## prev()
Moves focus to the previous view in traversal order — Shift-Tab's action; `prev(past)` steps
over `past` as `next` does.

## byKeyboard()
Whether the current focus **arrived by keyboard** rather than by pointer — the web's
`:focus-visible` rule, as a **reactive read**. This is what lets a clicked control show no
focus edge while a tabbed one does, and what a focus indicator keys off to decide whether
to appear at all.

## getFocus()
The view that currently holds focus, or `null`. A **tracked read**: a constraint that reads
it re-runs when focus moves (`hint = { Focus.getFocus()?.tooltipLabel ?? "" }`), and every
view also carries its own `focused` fact. Also for saving focus before opening a modal
and restoring it after. **Restore on a later turn, not immediately**: an in-flight
keystroke must finish against the old focus, or the key that closed a dialog is delivered
to the opener, which reopens it.

## focusIn()
Moves focus **into** a view that holds focusable views — to what last had focus inside it,
else its first stop — and answers whether anything took it. What an overlay that takes
focus does on opening; a scope remembers where focus was, so reopening returns there.

## holds()
Whether focus is on a view or anywhere inside it — a program hosted in an island inside it
included. A `Window` answers whether it has the keyboard with it.

## _focusBack()
**Internal.** Focus back to what last had focus inside a view, when something did; else
nothing moves and it answers false. What a press on a window does, so it never hands the
keyboard to a control the person did not choose.

## _giveBack()
**Internal.** An overlay closing gives focus back: to what had it when it opened, or, when
that is gone, to the next Tab stop after its place.

## _inMember()
**Internal.** Whether focus is inside a member scope entered within a `stop` — an editor in a
list's or grid's cell. A field's Escape that cancels an edit there hands the key on, so one
press cancels and leaves the cell.

## nextRegion()
Moves focus to the next (`1`) or previous (`-1`) region of the context around the one
focus is in — what F6 and Shift-F6 do. A program's own command for cycling its windows
calls it.
