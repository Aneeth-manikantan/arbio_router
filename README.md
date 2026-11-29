# Arbio Router — guests ask, teams solve it

**A working prototype for the Arbio track at Big Berlin Hack 2026.**
It runs on your laptop with one command, uses Arbio's real data pack, and you can try it yourself as a guest and as the Arbio team.

---

## The problem

When a guest writes "the shower is ice cold", many people at Arbio get involved: someone answers the guest, someone checks if it's the flat or the whole building, someone calls a technician, someone handles a refund. Each team has its own part, and messages bounce between them. Guests wait, and people spend their day passing work around.

## What we built

We turned each Arbio team into a **node** in a network:

```
                        ┌── Central Ops (calendars, moving guests)
                        │
Guest ──► Guest Communication ──► Property Management ──► technician / owner / building manager
                        │
                        ├── Guest Experience (compensation)
                        ├── FinOps (payments, refunds)
                        └── Cleaning partner
```

When a guest writes, the system:

1. **Understands** the message — in any language, even with several problems in one message.
2. **Checks the facts** for that flat: its building, its repairs, its emails, its bookings.
3. **Decides** with a rulebook which teams have work to do, and writes down *why*.
4. **Each team does its part automatically** and hands work to the next team when needed.
5. **Replies to the guest** in their own language, honestly, without promising things nobody agreed to.
6. **Asks a person only when it's really needed** — for example someone must go to the flat, an owner must decide, or nothing in the data answers the question. The person gets a short brief, not the whole history.
7. **Learns from that person.** Next time the same thing happens, it's handled automatically.

## What it catches that a normal chatbot wouldn't

These all come from Arbio's data pack. **None of them is written into the code** — the system finds them by connecting the data:

- **The building, not the flat.** An email says the building's heating is being repaired today. So a guest's cold shower becomes a building issue: no technician is sent, and a guest arriving tonight in the same building is warned too.
- **Problems before the guest notices:** a door lock battery at 9% before a late arrival, an auto-reply that wrongly told a guest the washing machine works, a door code that changes on the 1st, a double booking.
- **Outdated information:** a how-to still names the old router, but a newer repair record shows a new one. The guest gets the right wifi password, and the team is asked to fix the how-to.
- **Repeat problems:** the same boiler failing again, with a repair above the owner's spending limit, so the owner is asked first.

---

## Try it

Put this repo next to the hackathon data repo, add your keys, and start:

```bash
git clone https://github.com/Namainchick/arbio-bbh-2026.git
git clone https://github.com/Aneeth-manikantan/arbio_router.git
cd arbio_router
cp .env.example .env   # then fill in the keys
npm start              # → http://localhost:3000
```

No installs needed: it runs on plain Node.js 20 with no extra packages. Each partner feature switches itself off if its key is missing.

Open two tabs side by side:

| Tab | Who | What you can do |
|---|---|---|
| http://localhost:3000/guest | **A guest** | Sign in with a booking number and last name, or click a demo guest (it sends that guest's real question from the data). Chat in any language, **send a photo**, or **send a voice message**. See the status of your requests. |
| http://localhost:3000/team | **The Arbio team** | Watch the team network work live. See every case and why it was decided that way. Handle the few tasks that need a person. See what the network learned. Switch to one team to see only its work. |

The app starts empty, so the team view only shows what you do as a guest. A step-by-step guide with guests and questions to try is in **[TESTING.md](TESTING.md)**.

### What the team sees

- **Console:** the team network with tasks moving between teams, live numbers (how much was solved automatically), and a feed of what happened and why.
- **Cases:** each case in plain words — what the guest said, how it was understood, which teams did what, and why a person is needed if one is.
- **Human queue:** only the tasks that truly need a person, each with the reason and a brief. Filter by urgency or kind of problem. When you resolve one, tick "Do this automatically next time" and the network learns it.
- **Learned:** the answers and steps the network learned from people. Anything involving money, owners, safety or public statements waits for a supervisor's approval.

---

## Technology partners

| Partner | What it does in our app |
|---|---|
| **Tavily** | When a guest asks about something outside the flat — *"Is there a pharmacy open on Saturday nearby?"* — and Arbio's data has no answer, the network searches the web and replies with real places nearby, instead of passing it to a person. It never uses the web for anything about the flat, money or access codes. |
| **Google Gemini** | Guests can send a photo. Gemini describes what it sees (mould, a leak, an error code on a boiler) and how serious it is. That becomes part of the message, so a photo of mould makes the case urgent. The team sees the photo and what Gemini saw. |
| **Gradium** | Guests can send a **voice message**: it's turned into text and handled like any message. Any reply can be **read aloud** in English, German, French, Spanish or Portuguese. |
| **Aikido** | The repository is connected to Aikido for security scanning. Result: **1 medium issue, no high or critical issues, and no vulnerable packages** (the app has none). Details below. |

### Aikido security scan

![Aikido scan of arbio_router](docs/aikido-scan.webp)

The one finding: our team pages build their content as HTML text, a pattern that can be risky. In our app, everything that comes from a guest, the data or the AI is cleaned first, so it is shown as text and can't run as code. We left the finding visible on purpose; the fix is to build those two pages a different way.

---

## Results from our live tests

Tested with the live AI model (Qwen3-235B on AWS Bedrock) on 28 Nov 2026:

| Test | Result |
|---|---|
| All 14 situations from Arbio's data pack, replayed through the system | **85% of team tasks done automatically**; every task that went to a person had a stated reason; **11 of 11** key checks passed |
| 8 new conversations we wrote ourselves (not in the data) | **88% automatic**; replies in Spanish, Italian and German; one message with three problems split into three cases |
| Learning | A question answered once by a person was answered automatically for the next guest in the same building, but **not** for a guest in another city. A step taught once removed the next escalation. A risky lesson waited for approval. |

These numbers are from runs made before the partner features were added. To run the tests again: `npm test`.

---

## What's real and what isn't (yet)

We want to be clear about what this prototype is:

**Real and working:**
- Everything above runs end to end with the live AI model and Arbio's data.
- Guest replies, team tasks, hand-offs, the human queue, learning, photos, voice and web search all work in the app.
- No guest, flat or situation from the data pack is hardcoded. The rules are general (for example "a building-wide heating outage means no technician"), and they were tested on new conversations.

**Simplified for the hackathon:**
- **Sign-in is a demo.** No real accounts or passwords.
- **Outside partners don't reply.** Technicians, owners and building managers aren't real, so tasks that wait for them stay on "waiting for a partner".
- **The facts from Arbio's emails and notes were extracted once,** in the same format the AI produces, and saved. The app uses them, but doesn't re-read the emails each time it starts.
- **Cases live in memory** and are cleared when the server restarts. What the network learned is saved to a file.
- **Money amounts and limits are placeholders** (for example compensation percentages and the owner's limit). They would need to be confirmed with Arbio.
- **Replies take 5–15 seconds**, because each message goes through the AI model several times.

---

## More documentation

| File | What's in it |
|---|---|
| [TESTING.md](TESTING.md) | How to test, which guests to use, questions to try, and a 5-minute demo script |
| [DATA_PROCESSING.md](DATA_PROCESSING.md) | How Arbio's raw data files become something the system can use |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | The technical details: architecture diagrams, rules, prompts, learning, full test results, maintenance and scaling |
