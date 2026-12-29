The type of `Dataset.storage`: what keeps a dataset's data on this device. An abstract base: write
`LocalStorage`.

## storageKey
The name the data is kept under, within this program's folder: a program in another folder can use the
same name and not meet it. Two programs in one folder share what they keep under one name. **A different
key is different data:** when it changes, the dataset takes what is kept under the new one, or its
starting data. Empty keeps nothing, and the dataset holds its starting data. A change is kept under
the key in force when it was made, so signing someone out is changing the key and nothing else:
`storageKey = { app.user ? "budget/" + app.user : "" }`.

## failed
The last read or save did not work. The program goes on, the next change tries again, and a save that
works clears it.

## failure
Why, as a closed set:

| `failure` | what happened | what the dataset holds |
|---|---|---|
| `none` | nothing failed | |
| `full` | there was no room to save | the change, not kept |
| `blocked` | the browser or the person's settings refused | the change, not kept |
| `unreadable` | what was kept could not be used: it is damaged, or does not match the `schema` | its starting data; what was kept is set aside, and saving goes on |

## error
Why the last read or save failed, as one line for a developer; `null` when nothing has. Show a person
words of your own, chosen by `failure`.

## onError()
Runs once each time a read or a save fails, after `failed`, `failure` and `error` are set. To show a
failure, use a constraint on `failed`.

## reset()
Deletes what is kept under this key and puts the dataset back to its starting data, in every open
window. Nothing is kept again until the next change, and then the whole dataset is. For a `DataSource`,
the starting data is no answer, as after `clear()`.
