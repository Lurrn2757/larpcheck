# LarpCheck

**Is that repo real, or a film set?** Paste a public GitHub repo. AI agents read its code and check whether it does what its README claims. Then they can build the fake parts for real, and prove it by running the app in front of you.

The repo becomes a 3D city where every building is a file. Agents fly over it as drones, and their searchlights follow the files they are reading. When a feature turns out to be fake, the building's walls fall over and show the cardboard and props behind it.

## What it does

- **Finds the claims.** A planner agent reads the README and picks up to six claims that code could prove or disprove.
- **Investigates them in parallel.** Each claim gets its own agent, which decides what to search for and which files to read.
- **Challenges accusations.** When an agent says a feature is fake or missing, a second AI model argues the project's side and can overrule it.
- **Checks the proof without AI.** Every quoted line is looked up in the real file. Wrong line numbers are corrected, and invented quotes are thrown out.
- **Shows the work live.** Each search and file read is streamed to the page as it happens.
- **Makes fakes real.** One AI writes a test from the README's promise. The original app has to fail it. A different AI then writes the feature without seeing the test, and the rebuilt app has to pass, along with every test from earlier rebuilds.
- **Refuses to fake it.** If a feature needs a server or other people, it says so and leaves it as cardboard.
- **Hands over the fix.** Rebuilt features download as one Git patch.
- **Remembers finished checks.** Results are saved per commit and labelled as saved when shown again.

## Verdicts

| Verdict | Meaning |
| --- | --- |
| Real | Working code does this |
| Partly real | Some of it works, but an important part doesn't |
| Cardboard | Code pretends to do this |
| Never built | Several searches found no code for it |
| Can't prove | The code can't settle it, or the proof didn't hold up |

The LARP score is the share of settled claims that don't hold up. A partly real claim counts as half, and "Can't prove" doesn't count.

## How it works

```
README ─▶ planner ─▶ up to 6 claims
                          │ one request each, in parallel
                          ▼
                     investigator ⇄ read_file, search_code
                          │
                          ▼
                     citation check (plain code, no AI)
                          │ if fake or missing
                          ▼
                     reviewer (a different model) ─▶ verdict
```

| Role | Gemini and Claude | Only Gemini | Only Claude |
| --- | --- | --- | --- |
| Planner | Gemini 3.8 Flash | Gemini 3.8 Flash | Claude Sonnet 5.5 |
| Investigator | Gemini 3.8 Flash | Gemini 3.8 Flash | Claude Haiku 5.5 |
| Reviewer | Claude Haiku 5.5 | Gemini 3.6 Flash | Claude Sonnet 5.5 |
| Tester | Claude Sonnet 5.5 | Gemini 3.6 Flash | Claude Haiku 5.5 |
| Builder | Gemini 3.8 Flash | Gemini 3.8 Flash | Claude Sonnet 5.5 |

If a model is busy or refuses, the next one steps in, even in the middle of an investigation. No model may review its own accusation or build against its own test. Results name the models that did the work.

### Making a fake real

```
claim ─▶ tester writes a test ─▶ original app must FAIL it
                                        │
                                        ▼
        ┌─ failure message ─▶ builder writes the feature (never sees the test)
        │                               │
        │                               ▼
        └──── fails (3 tries) ◀── rebuilt app runs the test ──▶ passes ─▶ patch
```

The app runs in your browser, in an iframe with its own origin. A content policy blocks its network requests, because neither the repo's code nor the AI's code is trusted.

- `src/repo.ts` downloads and unpacks the repo in memory. The server never runs the repo's code.
- `src/agents.ts` holds the planner, investigator and reviewer.
- `src/gemini.ts` lets Gemini run the same agents.
- `src/evidence.ts` checks citations.
- `src/makers.ts` holds the tester and the builder.
- `web/sandbox.ts` runs a project and its test in the sealed iframe.
- `web/workshop.ts` runs the fail, build, pass loop.
- `netlify/functions/` has the endpoints, with rate limits.
- `web/city.ts` draws the city with Three.js.

## Run it

```sh
npm install
npm test
npm run build
```

Deploy by importing the repo into Netlify. Claude runs through Netlify AI Gateway, so it needs no key. To use Gemini as well, set `LARPCHECK_GEMINI_KEY` in Netlify's environment variables.

## Limits

- Checking reads the code without running it, so it can miss bugs that only show up at runtime.
- Rebuilding works for projects made of plain HTML, CSS and JavaScript with an `index.html`. Projects that need a build step or a server are checked but not rebuilt.
- A passing test proves what the test covers. Read the patch before you use it.
- Repos over 30 MB are refused. Lockfiles, build output and files over 400 KB are skipped.
- AI can be wrong. Follow the linked lines before you accuse anyone.

Built for LARPATHON on 22 December 2026, with Claude as a coding partner.
