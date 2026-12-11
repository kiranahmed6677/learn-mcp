# Bad tool vs good tool: `save` vs `create_note`

The same job, saving a note, written two ways:

- Bad: [`src/bad-examples/bad-create-note.ts`](src/bad-examples/bad-create-note.ts). It is **not registered** on the server, so it is never deployed.
- Good: [`src/tools/create-note.ts`](src/tools/create-note.ts).

The model never sees our code. It sees only a tool's name, description, input schema and annotations, and chooses from those. So that is where the two versions differ.

| | Bad: `save` | Good: `create_note` |
|---|---|---|
| Name | `save`: save what? | `create_note`: a verb and an object, in the user's words |
| Description | None | Says what it does, when to use it ("write down, save, remember, jot down") and what it doesn't do (change existing notes) |
| Input | `data` (any string, no limit) and `type` (any string, then ignored) | `title` (1 to 100 characters), `body` (1 to 5,000), `category` (one of four values, default `general`), each described |
| Bad input | Accepted: an empty note, a 1 MB note, `type: "urgent"` | Refused with a fix-it message, such as "use one of customer, order, supplier or general" |
| Output | `"ok"` | The saved note with its ID, as text and as structured content |
| Annotations | None, so the host assumes the worst | A write that is not destructive and not idempotent |
| Errors | A KV failure throws an opaque error | A recoverable message: check with `list_notes` before retrying |

## Why the good version gets called correctly more often

1. **It gets found.** Some clients, claude.ai among them, show the model only the tools whose name and description match words in the user's request. "Jot down that Ali Traders wants a quote" doesn't contain "save", so `save` may never be shown. `create_note`'s description contains "jot down".
2. **It gets chosen for the right job, and only that job.** With only the name `save`, the model can't tell whether it saves a note, a file or a setting, or whether it overwrites something. The good description answers that, and says it never changes existing notes.
3. **The arguments come out right first time.** Named fields with limits and an enum tell the model exactly what to send. With `data` and `type`, it has to guess the format, and its guesses vary between calls and between Claude and ChatGPT.
4. **Mistakes get fixed instead of saved.** The bad tool stores whatever it's given. The good tool turns bad input into an error the model can fix and retry.
5. **The next call works.** `create_note` returns the note's ID, so the model can read or delete the note later. After `"ok"`, it has nothing to refer to.
6. **The host can handle it safely.** Annotations tell Claude and ChatGPT that this tool writes data but deletes nothing, so they can ask the user the right amount. With no annotations, a host has to treat `save` as possibly destructive.
