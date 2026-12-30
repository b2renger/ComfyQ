# Lessons, by kind of work

Each one cost something; the story is in [PROJECT-HISTORY.md](../../PROJECT-HISTORY.md). Read the part that matches what you are about to write. ★★★ marks the ones broken most often.

## Tools that delete

Read before touching the prune scan, the model audit, the clone wipe, a cleanup, or a repair script.

- ★★★ In a removal, an observed load proves nothing: the only thing that opened the weight may be the thing being removed. "Nothing else uses it" is a question: read which signal protected the file. `observed during X` is a lead, never a verdict.
- "Only X uses this" must never be said from an observation that cannot see reuse.
- ★★★ A protection that cannot be lifted is a leak, not caution: a signal that guards a file must say what releases it.
- An interlock whose condition comes from the danger it guards is not an interlock. A waiver comes from a deliberate act, and drops when it stops applying.
- A destructive script says whose files it acts on, and checks it. What an operation spares is derived from what defines it, not from a pattern that looks like it.
- A cleanup's job is residue, not tidiness: report anything it did not create, with a size, and leave it.
- An operation that deletes what a cache, a report or a copy describes owns the cleanup of all three.
- A dated snapshot must not overrule a live check. A catch-all reason in a safety tool is a defect.
- A path that repairs itself in three places of four is a trap: the fourth is the one nobody checks.

## Checks, detectors and guards

- ★★★ A refusal beats a confident wrong number.
- ★★★ Silence is information only if the silent path is the one you tested. A check that cannot run looks like a check that found nothing: no discarded error output, a loud failure, a known case run first.
- A detector that fires on correct behaviour gets ignored. ★★★ But exempt the case, never the category: widen what satisfies the check, never who may be accused.
- A guard must be satisfiable by the case it protects, and a conditional diagnostic needs a test that drives its condition.
- ★★★ A control in a measurement is compared with what the failure would look like, not only with the expected result.
- ★★★ A hook on a shared function records every caller, later ones included: record where the call gets its meaning. A guard keyed on when is broken by anything simultaneous: key it on who.
- When one result feeds the next, a guard looking for a foreign token finds the earlier card's. Key ownership on the field that writes it. "Is this the same run?" must follow the chain.
- Noise in a report is often a defect in the product. A matcher over source text matches the shape of the registration, not the word.
- An operation that can change nothing says so. Unknown and up to date are different answers: a failed fetch is unknown.
- The frame where an error is raised is not evidence of which part is wrong; a traceback that names something new gives a suspect, not a cause. Run it again before believing a fix.
- A document that rests on something outside needs a date, a command that checks it again, and something that runs it.
- A reviewer's count is a claim too: check a summary's numbers against the code.

## Tests

- ★★ A test must not be able to reach a real service, and never writes into `server/data`: inject the folder and block the transport.
- A server started by hand for a test: its `config.json` needs `schemaVersion: 2`, or ComfyQ falls back to the defaults and starts the real ComfyUI. Ask `configManager.load()` what it understood first (2026-12-30).
- Run a new check on the old code too, and see it fail there.
- Fixtures carry what production carries: an unrealistic value makes a broken matcher pass.
- A function that looks pure must not write shared state: its own test can replace the real file.
- On NTFS `ftruncate` allocates: fake a file's size through `fs.statSync`, never by extending the file. A "sparse" 60 GB fixture filled C:.

## Processes and Windows

- ★★★ On Windows a child dies with its parent unless it has no live parent. Start a long-lived helper through an intermediary that exits, with its output in files, and find it again by PID.
- A handle an intermediary passes on is a stream you still wait for: read results from a file, and wait for its exit.
- ★★★ When a process outlives its launcher, every launch setting needs a check at reuse, in both directions.
- Ask a process what it has loaded; do not infer it from who started it.
- Python closures bind late: build wrappers in a factory.
