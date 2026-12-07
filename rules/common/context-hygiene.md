## Context Hygiene — Keeping a Session Sharp

The context window is finite, and answers degrade as it fills with material
that no longer matters. These habits keep it lean. They cover only what the
agent controls; clearing or compacting a session is the user's call.

### Read narrowly

- Search before opening: locate the relevant lines, then read that range, not
  the whole file.
- Check documentation claims relevant to the task against the corresponding
  code or configuration; do not broaden the investigation beyond the task.
- Do not re-read a file already in context unless it has, or may have, changed
  since (an edit, a failed hook, an editor or another process writing to it).

### Keep output bounded

- Filter command output (`head`, `grep`, a narrower query); never dump a whole
  log or file into the conversation.
- Do not repeat in a reply what the user has already seen.

### Write state down, where it already belongs

Before context is lost, save what must survive — through the existing stores
only, never a new file: durable facts go to memory (`common/memory.md`), session
progress to `remember` when it is installed. When no store is available (no
`remember`, or memory read-only), put a short summary of the state in the reply
instead.

### Suggest a fresh session

Say so in one line, once state is saved, when any of these is observed: the
task changes subject, the session has been compacted, the same error keeps
coming back, or you catch yourself re-reading what you already read. Suggest
it; do not insist.

### No subagents to save context

Do not spawn subagents for context savings alone unless the user asks; the
host's own guidance on delegation applies.
